// The Planner: what the user wants done later. At its hour a task is written to its
// project's coordinator, which opens the thread for the work; the task then follows that
// thread. Kept apart so the server and the page read the same rules.

/** How a task comes back: every day, Monday to Friday, or the same weekday each week. */
export const PLANNER_REPEATS = ["daily", "weekdays", "weekly"] as const;
export type PlannerRepeat = (typeof PLANNER_REPEATS)[number];

/** How much a task without a date matters. */
export const PLANNER_PRIORITIES = ["low", "medium", "high"] as const;
export type PlannerPriority = (typeof PLANNER_PRIORITIES)[number];

/**
 * Where a task is:
 * - `todo`: kept without a date (« À faire »);
 * - `next`: planned, at its hour or after another task;
 * - `paused`: planned, but held by the user;
 * - `sending`: its hour came, it waits for the coordinator to be free;
 * - `coordinator`: the coordinator has it and has not opened a thread yet;
 * - `work`, `wait`, `fail`, `done`: what its thread (or the coordinator) is doing;
 * - `miss`: its hour passed while the app was off, too long ago to start late.
 */
export const PLANNER_STATES = [
  "todo",
  "next",
  "paused",
  "sending",
  "coordinator",
  "work",
  "wait",
  "fail",
  "miss",
  "done",
] as const;
export type PlannerState = (typeof PLANNER_STATES)[number];

/** What the user gives a task's thread: everything, or each change asked first. */
export const PLANNER_ACCESSES = ["full", "ask"] as const;
export type PlannerAccess = (typeof PLANNER_ACCESSES)[number];

export const PLANNER_TEXT_MAX = 4000;
/** A task whose hour passed by less than this still starts, late; past it, it is missed. */
export const PLANNER_LATE_MS = 60 * 60_000;
/** Past this after its hour, a start is called late. */
export const PLANNER_ON_TIME_MS = 2 * 60_000;
/** Tasks kept at most; the oldest finished ones go first. */
export const PLANNER_MAX_TASKS = 400;
/** How long a finished task stays in the agenda. */
export const PLANNER_KEEP_MS = 60 * 24 * 60 * 60_000;

export interface PlannerTask {
  /** Changes on edit so that another screen cannot confirm an old proposal. */
  revision?: string;
  id: string;
  /** What to do, in the user's words: sent as it is to the coordinator. */
  text: string;
  projectId: string;
  state: PlannerState;
  /** When it leaves (ms). None for a task without a date, or one that waits for another. */
  at?: number;
  repeat?: PlannerRepeat;
  /** Sent by the host, never persisted or accepted as scheduling input. */
  calendar?: { zone: string; times: number[] };
  /** The task it waits for: it leaves when that one is done, with what it gave. */
  after?: string;
  /** For a task without a date. */
  priority?: PlannerPriority;
  /** The agent and model asked of the coordinator; none leaves it its own choice. */
  agentId?: string;
  model?: string;
  access: PlannerAccess;
  /** One run of a repeated task: the task it came from. */
  of?: string;
  /** Started by hand (« Lancer maintenant »), not by its hour. */
  manual?: true;
  /** The bot that handed it over. */
  by?: string;
  /** When it was written to the coordinator. */
  startedAt?: number;
  /** When its work ended, as far as the Planner follows it. */
  endedAt?: number;
  /** The coordinator's conversation it was written to, and its message there. */
  coordinatorId?: string;
  itemId?: string;
  /** The thread the coordinator opened for it. */
  threadId?: string;
  /** What it waits for the user on, for `wait`. */
  ask?: "permission" | "question" | "merge" | "checks";
  /** Why, for `fail`, `miss` and `paused`: one short line. */
  why?: string;
  /** What came back, in one line: the start of the last answer. */
  result?: string;
  /** Its pull request was merged. */
  merged?: true;
  /** The title of the task it waited for, kept once that one is gone from `after`. */
  afterTitle?: string;
  /** The one-line result of the task it waited for, captured when the chain fires. */
  afterResult?: string;
  createdAt: number;
}

/** What the user sets when planning a task. */
export interface PlannerInput {
  text: string;
  projectId: string;
  at?: number;
  repeat?: PlannerRepeat;
  after?: string;
  priority?: PlannerPriority;
  agentId?: string;
  model?: string;
  access: PlannerAccess;
}

/** Never duplicate prompt text or include the rolling forecast. */
export function plannerRevision(t: PlannerTask) {
  return JSON.stringify([
    t.id,
    t.projectId,
    t.revision,
    t.state,
    t.at,
    t.repeat,
    t.after,
    t.priority,
  ]);
}

/** What can change on a task that has not left yet; `null` takes the value out. */
export interface PlannerPatch {
  expected?: string;
  text?: string;
  at?: number | null;
  repeat?: PlannerRepeat | null;
  after?: string | null;
  priority?: PlannerPriority;
  paused?: boolean;
}

/** A task that has left and whose work is still followed. */
export const plannerActive = (task: PlannerTask): boolean =>
  task.startedAt !== undefined && task.endedAt === undefined;

/** A task that waits for its hour, for another task, or for the user to give it a date. */
export const plannerWaiting = (task: PlannerTask): boolean =>
  task.state === "todo" || task.state === "next" || task.state === "paused";

/** The first line of a task's text, as its title in lists. */
export function plannerTitle(text: string, max = 80): string {
  const line =
    text
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  const chars = [...line];
  return chars.length > max
    ? `${chars
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`
    : line;
}

/**
 * When a repeated task leaves next after `after`: the same hour of the clock on a later
 * day, in the zone of the computer that counts (the hour stays the hour when clocks change).
 */
export function nextRepeat(at: number, repeat: PlannerRepeat, after: number): number {
  const d = new Date(at);
  const step = repeat === "weekly" ? 7 : 1;
  const hours = d.getHours();
  const minutes = d.getMinutes();
  // Far enough for a task left alone for years, short enough to always end.
  for (let i = 0; i < 4000; i++) {
    if (d.getTime() > after && (repeat !== "weekdays" || (d.getDay() >= 1 && d.getDay() <= 5))) {
      return d.getTime();
    }
    d.setDate(d.getDate() + step);
    d.setHours(hours, minutes, 0, 0);
  }
  return d.getTime();
}

/** Whether a repeated task leaves on the day that starts at `dayStart` (local midnight). */
export function repeatsOn(task: PlannerTask, dayStart: number): boolean {
  if (!task.repeat || task.at === undefined) return false;
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);
  if (task.at >= dayEnd.getTime()) return false;
  const next = nextRepeat(task.at, task.repeat, Math.max(dayStart - 1, task.at - 1));
  return next >= dayStart && next < dayEnd.getTime();
}

/** Compute instants exactly where tasks run. The operating system resolves
 * missing and repeated local hours as it does when nextRepeat advances a task. */
export function plannerForecast(task: PlannerTask, now: number) {
  if (!task.repeat || task.at === undefined || !plannerWaiting(task)) return;
  const times = [task.at];
  let last = task.at;
  for (let n = 1; n < 40; n++) {
    const at = nextRepeat(last, task.repeat, Math.max(last, now - 1));
    if (!Number.isFinite(at) || at <= last) break;
    times.push(at);
    if (n >= 5 && at >= now + 37 * 86400_000) break;
    last = at;
  }
  return times;
}

export function plannerCalendar(tasks: readonly PlannerTask[], now: number): PlannerTask[] {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return tasks.map((task) => {
    const times = plannerForecast(task, now);
    return times ? { ...task, calendar: { zone, times } } : task;
  });
}

/** Follow a proposed edge all the way to its root. Stop on missing (e.g.
 * hidden) nodes or any earlier cycle, including cycles persisted by older builds. */
export function plannerChain(tasks: ReadonlyMap<string, PlannerTask>, id: string, after?: string) {
  const visited = new Set([id]);
  const parents: PlannerTask[] = [];
  let next = after;
  while (next) {
    if (visited.has(next)) return { parents, cycle: true, missing: false };
    visited.add(next);
    const other = tasks.get(next);
    if (!other) return { parents, cycle: false, missing: true };
    parents.push(other);
    next = other.after;
  }
  return { parents, cycle: false, missing: false };
}

export function dependencyProblem(
  tasks: ReadonlyMap<string, PlannerTask>,
  id: string,
  after: string,
): string | undefined {
  const parent = tasks.get(after);
  if (!parent || parent.endedAt !== undefined || ["done", "miss", "todo"].includes(parent.state))
    return "La tâche à attendre n'est plus en cours.";
  if (parent.repeat) return "Une tâche ne peut pas attendre une tâche répétée.";
  const chain = plannerChain(tasks, id, after);
  if (chain.cycle) return "Deux tâches ne peuvent pas s'attendre l'une l'autre.";
  if (chain.missing) return "Un maillon de la chaîne n’est plus disponible.";
}
