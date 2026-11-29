import { randomUUID } from "node:crypto";
import type {
  PermissionMode,
  Schedule,
  ScheduleRepeat,
  ServerMessage,
} from "@moonagentic/protocol";
import type { ReleaseInfo } from "./issues.ts";
import type { Store } from "./store.ts";

const HOUR = 3_600_000;
/** A one-time task may be planned for the minute that is ending. */
const GRACE = 60_000;
/** After a failure, the next look at the clock waits this long, so it never loops at once. */
const RETRY_MS = 60_000;
const STILL_RUNNING = "Le lancement précédent tournait encore : celui-ci a été sauté.";
/** How often a task started on each release asks GitHub whether a new one is out. */
export const RELEASE_POLL_MS = 10 * 60_000;
const RELEASE_STILL_RUNNING =
  "Une nouvelle release est sortie, mais le lancement précédent tourne encore : elle sera lancée quand il aura fini.";

/**
 * The first time a planned task is due after `now`, on the series that starts at `at`.
 * Days are counted on the server's calendar, each one at the hour and minute of `at`: a
 * daily task keeps its hour when the clocks change, and comes back to it after a night where
 * that hour did not exist. A one-time task has only `at`.
 */
export function nextRun(repeat: ScheduleRepeat, at: number, now: number): number {
  if (repeat === "once") return at;
  // Not a time but a look at GitHub, every few minutes.
  if (repeat === "release") return Math.max(at, now + RELEASE_POLL_MS);
  if (repeat === "hourly") {
    return at > now ? at : at + (Math.floor((now - at) / HOUR) + 1) * HOUR;
  }
  const start = new Date(at);
  // Each day made anew from the date and the hour wanted, never from the day before: a day
  // without that hour (the clocks went forward) does not carry its shift to the next ones.
  const dayAt = (days: number) =>
    new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate() + days,
      start.getHours(),
      start.getMinutes(),
      start.getSeconds(),
      start.getMilliseconds(),
    );
  const step = repeat === "weekly" ? 7 : 1;
  const weekend = (day: Date) =>
    repeat === "weekdays" && (day.getDay() === 0 || day.getDay() === 6);
  let days = 0;
  // Far behind, the days are first skipped at once, then walked one by one.
  if (now - at > 14 * 24 * HOUR) {
    const behind = Math.floor((now - at) / (24 * HOUR)) - 7;
    days = behind - (behind % 7);
  }
  for (let day = dayAt(days); day.getTime() <= now || weekend(day); day = dayAt(days)) days += step;
  return dayAt(days).getTime();
}

export interface ScheduleAdd {
  projectId: string;
  title?: string | undefined;
  text: string;
  agentId: string;
  model?: string | undefined;
  permissionMode: PermissionMode;
  isolated?: boolean | undefined;
  repeat: ScheduleRepeat;
  at: number;
  /** Planned by Hermes from Discord. */
  by?: "hermes" | undefined;
  /** The planner card it starts. */
  cardId?: string | undefined;
}

export interface SchedulePatch {
  title?: string | undefined;
  text?: string | undefined;
  repeat?: ScheduleRepeat | undefined;
  at?: number | undefined;
  enabled?: boolean | undefined;
}

export interface SchedulerHost {
  /**
   * Starts a thread on the task and returns it; throws when it cannot. `release`: the new
   * release a task started on each release was started for.
   */
  start: (schedule: Schedule, release?: ReleaseInfo) => string;
  /** The latest release of the project's repository, null when it has none; throws when unknown. */
  latestRelease?: (projectId: string) => Promise<ReleaseInfo | null>;
  /** True while that thread's agent is at work. */
  running: (threadId: string) => boolean;
  now?: () => number;
}

/** The tasks planned for later: keeps them, and starts each one when its time comes. */
export class Scheduler {
  private readonly store: Store;
  private readonly broadcast: (message: ServerMessage) => void;
  private readonly host: SchedulerHost;
  private timer: NodeJS.Timeout | undefined;
  private started = false;
  /** Closed with the server: a look at GitHub answered afterwards changes nothing. */
  private closed = false;
  /** Bumped on close(), so a release lookup started before a pause never applies after resume. */
  private epoch = 0;
  /** A task started whose new state could not be saved: saved on the next try, not started again. */
  private readonly unsaved = new Map<string, { from: number; next: Schedule }>();
  /** Tasks started on each release whose look at GitHub is under way. */
  private readonly looking = new Map<string, Promise<void>>();
  /** The release each task was last started for, in case saving it failed: never twice for one. */
  private readonly startedFor = new Map<string, string>();

  constructor(store: Store, broadcast: (message: ServerMessage) => void, host: SchedulerHost) {
    this.store = store;
    this.broadcast = broadcast;
    this.host = host;
  }

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  list(): Schedule[] {
    return this.store.listSchedules();
  }

  /**
   * Starts watching the clock. A task that was due while the server was off starts now,
   * once, however many of its times were missed.
   */
  start(): void {
    this.closed = false;
    this.started = true;
    this.tick();
  }

  close(): void {
    this.started = false;
    this.closed = true;
    this.epoch++;
    this.looking.clear();
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  add(input: ScheduleAdd): Schedule {
    const now = this.now();
    const schedule: Schedule = {
      id: randomUUID(),
      projectId: input.projectId,
      title: input.title ?? titleOf(input.text),
      text: input.text,
      agentId: input.agentId,
      ...(input.model ? { model: input.model } : {}),
      permissionMode: input.permissionMode,
      ...(input.isolated ? { isolated: true } : {}),
      repeat: input.repeat,
      nextAt: this.firstTime(input.repeat, input.at, now),
      ...(timed(input.repeat) ? { at: input.at } : {}),
      enabled: true,
      runs: 0,
      ...(input.by ? { by: input.by } : {}),
      ...(input.cardId ? { cardId: input.cardId } : {}),
      createdAt: now,
    };
    this.put(schedule);
    this.arm();
    return schedule;
  }

  update(id: string, patch: SchedulePatch): Schedule {
    const before = this.require(id);
    const now = this.now();
    const repeat = patch.repeat ?? before.repeat;
    const moved = patch.at !== undefined || repeat !== before.repeat;
    const on = patch.enabled ?? (moved ? true : before.enabled);
    // Given a new time, or turned back on after its time passed, it goes to its next time.
    // A one-time task takes its next time, never the long-past one a series was set for.
    const at = patch.at ?? (repeat === "once" ? before.nextAt : (before.at ?? before.nextAt));
    const nextAt =
      moved || (on && !before.enabled && before.nextAt <= now)
        ? this.firstTime(repeat, at, now)
        : before.nextAt;
    const { at: _at, release: seen, ...kept } = before;
    const schedule: Schedule = {
      ...kept,
      ...(timed(repeat) ? { at } : {}),
      // A task that becomes one started on each release first takes note of the latest.
      ...(repeat === "release" && before.repeat === "release" && seen !== undefined
        ? { release: seen }
        : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.text !== undefined ? { text: patch.text } : {}),
      repeat,
      nextAt,
      enabled: on,
    };
    this.put(schedule);
    this.arm();
    return schedule;
  }

  remove(id: string): void {
    this.require(id);
    this.store.deleteSchedule(id);
    this.broadcast({ type: "scheduleRemoved", id });
    this.arm();
  }

  /** Starts the task now, whatever its time; its next time stays where it is. */
  runNow(id: string): string {
    const schedule = this.require(id);
    if (schedule.lastThreadId && this.host.running(schedule.lastThreadId)) {
      throw new Error("Son lancement précédent tourne encore.");
    }
    const threadId = this.host.start(schedule);
    const { lastError: _, ...rest } = schedule;
    this.put({
      ...rest,
      runs: schedule.runs + 1,
      lastAt: this.now(),
      lastThreadId: threadId,
      lastBy: "hand",
    });
    return threadId;
  }

  /** A thread deleted is no longer the last run of anything. */
  threadDeleted(threadId: string): void {
    for (const schedule of this.list()) {
      if (schedule.lastThreadId !== threadId) continue;
      const { lastThreadId: _, ...rest } = schedule;
      this.put(rest);
    }
  }

  /** Starts every task that is due, then waits for the next one. */
  tick(): void {
    let failed = false;
    try {
      const now = this.now();
      for (const schedule of this.list()) {
        if (!schedule.enabled || schedule.nextAt > now) continue;
        // One task that cannot be saved does not keep the others from starting.
        try {
          if (schedule.repeat === "release") {
            this.lookForRelease(schedule, now);
            continue;
          }
          const unsaved = this.unsaved.get(schedule.id);
          // Started already, only its new state was not saved: it is saved, not started again.
          if (unsaved?.from === schedule.nextAt) this.put(unsaved.next);
          else this.fire(schedule, now);
          this.unsaved.delete(schedule.id);
        } catch (error) {
          failed = true;
          console.error(`Tâche planifiée « ${schedule.title} » :`, error);
        }
      }
    } catch (error) {
      failed = true;
      console.error("Tâches planifiées :", error);
    } finally {
      // Whatever failed, the clock is watched again; a task still due is tried again in a
      // while, not at once in a loop.
      this.arm(failed ? RETRY_MS : 0);
    }
  }

  private fire(schedule: Schedule, now: number): void {
    const { lastError: _, lastBy: _by, ...rest } = schedule;
    let next: Schedule = { ...rest, lastAt: now };
    if (schedule.lastThreadId && this.host.running(schedule.lastThreadId)) {
      next.lastError = STILL_RUNNING;
    } else {
      try {
        next.lastThreadId = this.host.start(schedule);
        next.runs = schedule.runs + 1;
      } catch (error) {
        next.lastError = error instanceof Error ? error.message : String(error);
      }
    }
    next =
      schedule.repeat === "once"
        ? { ...next, enabled: false }
        : { ...next, nextAt: nextRun(schedule.repeat, schedule.at ?? schedule.nextAt, now) };
    try {
      this.put(next);
    } catch (error) {
      if (next.lastThreadId !== schedule.lastThreadId) {
        this.unsaved.set(schedule.id, { from: schedule.nextAt, next });
      }
      throw error;
    }
  }

  /**
   * Asks GitHub for the project's latest release, in the background: its next look is set
   * first, so the clock moves on whatever GitHub answers and however long it takes. The first
   * look only takes note of the release already out; each one after that starts the task.
   */
  private lookForRelease(schedule: Schedule, now: number): void {
    if (this.looking.has(schedule.id)) return;
    this.put({ ...schedule, nextAt: now + RELEASE_POLL_MS });
    const epoch = this.epoch;
    const task = this.releaseLook(schedule.id, epoch).finally(() => {
      if (this.looking.get(schedule.id) === task) {
        this.looking.delete(schedule.id);
        this.arm();
      }
    });
    this.looking.set(schedule.id, task);
  }

  private async releaseLook(id: string, epoch: number): Promise<void> {
    let latest: ReleaseInfo | null = null;
    let failure: string | undefined;
    try {
      const look = this.host.latestRelease;
      if (!look) throw new Error("MoonAgentic ne sait pas lire les releases ici.");
      const before = this.store.getSchedule(id);
      if (!before) return;
      latest = await look(before.projectId);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    try {
      // Closed, paused, removed or changed while GitHub answered: nothing more to do.
      const schedule = this.closed || this.epoch !== epoch ? undefined : this.store.getSchedule(id);
      if (!schedule || !schedule.enabled || schedule.repeat !== "release") return;
      // A run of its own: the last one by hand, if any, is no longer the last.
      const { lastError: _, lastBy: _by, ...rest } = schedule;
      if (failure !== undefined) return this.put({ ...rest, lastError: failure });
      const tag = latest?.tag ?? "";
      const seen = this.startedFor.get(id) ?? schedule.release;
      if (seen === undefined) return this.put({ ...rest, release: tag });
      if (!tag || tag === seen) {
        if (schedule.lastError || seen !== schedule.release) this.put({ ...rest, release: seen });
        this.startedFor.delete(id);
        return;
      }
      if (schedule.lastThreadId && this.host.running(schedule.lastThreadId)) {
        // Looked at again next time: the release still waits for its run.
        return this.put({ ...schedule, lastError: RELEASE_STILL_RUNNING });
      }
      let threadId: string;
      try {
        threadId = this.host.start(schedule, latest!);
      } catch (error) {
        return this.put({
          ...rest,
          lastAt: this.now(),
          lastError: error instanceof Error ? error.message : String(error),
        });
      }
      this.startedFor.set(id, tag);
      this.put({
        ...rest,
        release: tag,
        lastAt: this.now(),
        lastThreadId: threadId,
        runs: schedule.runs + 1,
      });
      this.startedFor.delete(id);
    } catch (error) {
      console.error("Tâche planifiée sur release :", error);
    }
  }

  private firstTime(repeat: ScheduleRepeat, at: number, now: number): number {
    // Its first look, which only takes note of the latest release, comes at once.
    if (repeat === "release") return now;
    if (repeat !== "once") return nextRun(repeat, at, now - 1);
    if (at < now - GRACE) throw new Error("Ce moment est déjà passé : choisis-en un à venir.");
    return at;
  }

  /** One timer, set for the next task due. Long waits are cut in hours, as timers drift. */
  private arm(atLeast = 0): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.started) return;
    let wait: number;
    try {
      const due = this.list()
        .filter((s) => s.enabled && !this.looking.has(s.id))
        .map((s) => s.nextAt);
      if (due.length === 0) return;
      wait = Math.min(Math.max(atLeast, Math.min(...due) - this.now()), HOUR);
    } catch (error) {
      // The list could not be read: it is read again in a while.
      console.error("Tâches planifiées :", error);
      wait = RETRY_MS;
    }
    this.timer = setTimeout(() => this.tick(), wait);
    this.timer.unref();
  }

  private require(id: string): Schedule {
    const schedule = this.store.getSchedule(id);
    if (!schedule) throw new Error("Tâche planifiée introuvable.");
    return schedule;
  }

  private put(schedule: Schedule): void {
    this.store.putSchedule(schedule);
    this.broadcast({ type: "schedule", schedule });
  }
}

/** Whether the task keeps the time it was set for: one that repeats on the clock. */
const timed = (repeat: ScheduleRepeat) => repeat !== "once" && repeat !== "release";

const titleOf = (text: string): string => {
  const line = text.trim().split("\n")[0]!.trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
};
