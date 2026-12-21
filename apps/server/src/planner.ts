// The Planner: what the user wants done later. It keeps the clock. At a task's hour it writes
// the task to its project's coordinator, as the user's own words signed « Planner », and the
// coordinator opens the thread for the work, as it does for any message. From there the
// task follows that thread: at work, waiting for the user, failed, done.
import { randomUUID } from "node:crypto";
import { summaryOf } from "./hub/helpers.ts";
import {
  nextRepeat,
  PLANNER_KEEP_MS,
  PLANNER_TEXT_MAX,
  type ClientMessage,
  PLANNER_LATE_MS,
  PLANNER_MAX_TASKS,
  plannerActive,
  plannerTitle,
  plannerRevision,
  dependencyProblem,
  plannerWaiting,
  prReady,
  RESUME_TEXT,
  type Item,
  type PermissionMode,
  type PlannerInput,
  type PlannerPatch,
  type PlannerTask,
  type Project,
  type Thread,
} from "@moonagentic/protocol";

/** How often the clock looks at what is due. */
export const PLANNER_TICK_MS = 15_000;
/** What a task keeps of the answer it got. */
const RESULT_CLIP = 220;

/** What the Planner needs of the hub. */
export interface PlannerHost {
  tasks(): PlannerTask[];
  put(task: PlannerTask): void;
  putPlan(tasks: readonly PlannerTask[]): void;
  drop(id: string): void;
  project(id: string): Project | undefined;
  /** Why nothing may be written to the project now (locked, being removed), if so. */
  closed(projectId: string): string | undefined;
  thread(id: string): Thread | undefined;
  /** The project's coordinator, when it has one. */
  coordinator(projectId: string): Thread | undefined;
  /** Whether a turn is under way on the thread. */
  running(threadId: string): boolean;
  /** Whether a message can be written to the thread right now: no turn, nothing waiting. */
  free(threadId: string): boolean;
  /** Writes the task to the coordinator as the Planner's; `note` is for the coordinator only. */
  send(threadId: string, text: string, itemId: string, note: string): void;
  items(threadId: string): Item[];
  /** What the thread waits for the user on, if anything. */
  asks(threadId: string): "permission" | "question" | undefined;
  /** The tasks changed: every window is told. */
  changed(tasks: PlannerTask[]): void;
  now(): number;
}

const clip = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, " ").trim();
  const chars = [...line];
  return chars.length > max
    ? `${chars
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`
    : line;
};

const clock = (at: number): string => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export class Planner {
  private readonly all = new Map<string, PlannerTask>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private dirty = false;
  /** A look under way: what it changes is told once, at its end. */
  private depth = 0;
  /** Tasks currently inside host.send(), guarded against synchronous onThread() re-entry. */
  private readonly sending = new Set<string>();

  private readonly host: PlannerHost;

  constructor(host: PlannerHost) {
    this.host = host;
    for (const task of host.tasks()) this.all.set(task.id, task);
  }

  /** Starts the clock; what came due while the app was off is handled at once. */
  start(everyMs = PLANNER_TICK_MS): void {
    this.tick();
    this.timer = setInterval(() => this.tick(), everyMs);
    this.timer.unref?.();
  }

  close(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  list(): PlannerTask[] {
    return [...this.all.values()];
  }

  get(id: string): PlannerTask | undefined {
    return this.all.get(id);
  }

  /** Plans a task: at an hour, after another task, or kept without a date. */
  add(input: PlannerInput, by?: string): PlannerTask {
    return this.act(() => {
      if (!this.host.project(input.projectId)) throw new Error("Ce projet n'existe plus.");
      const waiting = this.list().filter((t) => plannerWaiting(t) || plannerActive(t)).length;
      if (waiting >= PLANNER_MAX_TASKS) {
        throw new Error("Le Planner est plein : supprime d'abord des tâches.");
      }
      const text = input.text.trim();
      if (!text) throw new Error("Écris ce qu'il faut faire.");
      const now = this.host.now();
      const base: PlannerTask = {
        id: randomUUID(),
        text,
        projectId: input.projectId,
        state: "next",
        access: input.access,
        ...(input.agentId ? { agentId: input.agentId } : {}),
        ...(input.agentId && input.model ? { model: input.model } : {}),
        ...(by ? { by } : {}),
        createdAt: now,
      };
      let task: PlannerTask;
      if (input.after) {
        this.checkAfter(base.id, input.after);
        task = { ...base, after: input.after };
      } else if (input.at !== undefined) {
        task = { ...base, at: input.at, ...(input.repeat ? { repeat: input.repeat } : {}) };
      } else {
        task = { ...base, state: "todo", priority: input.priority ?? "medium" };
      }
      this.save(task);
      this.due();
      return this.all.get(task.id) ?? task;
    });
  }

  /** Validate all edges before committing. Do not expose a partial plan, even when storage fails. */
  procedure({
    projectId,
    at,
    stages,
  }: Omit<
    Extract<ClientMessage, { type: "planner.procedure" }>,
    "type" | "requestId"
  >): PlannerTask[] {
    return this.act(() => {
      const now = this.host.now();
      if (!this.host.project(projectId) || this.host.closed(projectId))
        throw new Error("Projet indisponible.");
      if (!Number.isSafeInteger(at) || at <= now) throw new Error("Choisis un départ à venir.");
      const waiting = this.list().filter((t) => plannerWaiting(t) || plannerActive(t)).length;
      if (!stages.length || stages.length > 30 || waiting + stages.length > PLANNER_MAX_TASKS)
        throw new Error("Nombre d’étapes incompatible avec la capacité du Planner.");
      const plan: PlannerTask[] = [];
      for (const { text, after, pause, agentId } of stages) {
        if (!text.trim() || text.length > PLANNER_TEXT_MAX)
          throw new Error("Étape vide ou trop longue.");
        const parent = after === undefined ? undefined : plan[after];
        if (after !== undefined && (!Number.isInteger(after) || !parent))
          throw new Error("La dépendance doit viser une étape précédente.");
        plan.push({
          id: randomUUID(),
          projectId,
          text: text.trim(),
          access: "ask",
          state: pause ? "paused" : "next",
          createdAt: now,
          ...(parent ? { after: parent.id } : { at }),
          ...(agentId ? { agentId } : {}),
        });
      }
      this.host.putPlan(plan);
      for (const task of plan) this.all.set(task.id, task);
      this.dirty = true;
      return plan;
    });
  }

  /** Install all selected barriers before processing any due date. Otherwise pausing
   * the first overdue task would inadvertently start the second in the same selection. */
  pauseSelection(projectId: string, ids: string[], paused: boolean): void {
    if (!ids.length) return;
    this.act(() => {
      const now = this.host.now();
      const tasks = ids.map((id): PlannerTask => {
        const current = this.need(id);
        if (current.projectId !== projectId || current.state !== (paused ? "next" : "paused"))
          throw new Error("La sélection du Planner a changé.");
        const task: PlannerTask = { ...current, state: paused ? "paused" : "next" };
        if (!paused) {
          delete task.why;
          if (task.repeat && task.at !== undefined && task.at <= now)
            task.at = nextRepeat(task.at, task.repeat, now);
        }
        return task;
      });
      this.host.putPlan(tasks);
      for (const task of tasks) this.all.set(task.id, task);
      this.dirty = true;
      if (!paused) {
        this.due();
        this.chain();
      }
    });
  }

  /** Changes a task that has not left yet. */
  update(id: string, patch: PlannerPatch): void {
    this.act(() => {
      const task = this.need(id);
      if (!plannerWaiting(task)) throw new Error("Cette tâche est déjà partie.");
      if (patch.expected !== undefined && patch.expected !== plannerRevision(task))
        throw new Error("Cette tâche a changé depuis la simulation. Vérifie le nouvel horaire.");
      let next: PlannerTask = { ...task, revision: randomUUID() };
      if (patch.text !== undefined) {
        const text = patch.text.trim();
        if (!text) throw new Error("Écris ce qu'il faut faire.");
        next.text = text;
      }
      if (patch.after) {
        this.checkAfter(id, patch.after);
        next.after = patch.after;
        delete next.at;
        delete next.repeat;
      } else if (patch.after === null) {
        delete next.after;
      }
      if (typeof patch.at === "number") {
        next.at = patch.at;
        delete next.after;
      } else if (patch.at === null) {
        delete next.at;
        delete next.repeat;
      }
      if (patch.repeat) {
        if (next.at === undefined) throw new Error("Une tâche répétée a besoin d'une heure.");
        if (this.list().some((other) => other.after === id)) {
          throw new Error("Une tâche attend celle-ci : elle ne peut pas être répétée.");
        }
        next.repeat = patch.repeat;
      } else if (patch.repeat === null) {
        delete next.repeat;
      }
      const dated = next.at !== undefined || next.after !== undefined;
      if (!dated) {
        next.state = "todo";
        next.priority = patch.priority ?? next.priority ?? "medium";
      } else {
        delete next.priority;
        if (next.state === "todo") next.state = "next";
      }
      if (patch.paused !== undefined && dated) {
        next.state = patch.paused ? "paused" : "next";
        if (!patch.paused) {
          delete next.why;
          // A repeated task picked up after its hour waits for its next one.
          if (next.repeat && next.at !== undefined && next.at <= this.host.now()) {
            next.at = nextRepeat(next.at, next.repeat, this.host.now());
          }
        }
      }
      this.save(next);
      this.due();
    });
  }

  /** Takes a task out. What waited for it is kept, without a date. */
  remove(id: string): void {
    this.act(() => {
      const task = this.need(id);
      this.all.delete(id);
      this.host.drop(id);
      this.dirty = true;
      for (const other of this.list()) {
        if (other.after !== id) continue;
        const { after: _after, ...rest } = other;
        this.save({
          ...rest,
          state: "todo",
          priority: "medium",
          afterTitle: plannerTitle(task.text),
        });
      }
    });
  }

  /** « Lancer maintenant », « Relancer »: the task leaves now, whatever its hour. */
  run(id: string): PlannerTask {
    return this.act(() => {
      const task = this.need(id);
      if (plannerActive(task) && task.state !== "fail" && task.state !== "done") {
        throw new Error("Cette tâche est déjà partie.");
      }
      const now = this.host.now();
      // A failed one is left as it ended: what leaves is a new try.
      if (plannerActive(task) && task.state === "fail") this.save({ ...task, endedAt: now });
      // One that waited leaves itself; one that already ran, or comes back, leaves as a copy.
      if (plannerWaiting(task) && !task.repeat) return this.leave(task, true);
      const {
        repeat: _repeat,
        after: _after,
        priority: _priority,
        why: _why,
        startedAt: _startedAt,
        endedAt: _endedAt,
        coordinatorId: _coordinatorId,
        itemId: _itemId,
        threadId: _threadId,
        ask: _ask,
        result: _result,
        merged: _merged,
        afterTitle: _afterTitle,
        afterResult: _afterResult,
        ...rest
      } = task;
      const copy: PlannerTask = {
        ...rest,
        id: randomUUID(),
        state: "next",
        at: now,
        ...(task.repeat ? { of: task.id } : {}),
        createdAt: now,
      };
      // Any task still waiting on this non-repeating task (including paused ones) follows the retry.
      if (!task.repeat) {
        for (const other of this.list()) {
          if (other.after === task.id) {
            this.save({ ...other, after: copy.id });
          }
        }
      }
      return this.leave(copy, true);
    });
  }

  /** The clock: what is due leaves, what left is followed. */
  tick(): void {
    this.act(() => {
      // What waited in a project that was deleted goes with it.
      for (const task of this.list()) {
        if (plannerWaiting(task) && !this.host.project(task.projectId)) {
          this.all.delete(task.id);
          this.host.drop(task.id);
          this.dirty = true;
        }
      }
      this.due();
      for (const task of this.list()) if (plannerActive(task)) this.follow(task);
      this.chain();
      this.prune();
    });
  }

  /** A thread changed: the tasks that follow it, or its coordinator, look again. */
  onThread(threadId: string): void {
    // Its own tasks, and those that wait for this coordinator to be free.
    const mine = this.list().filter(
      (t) =>
        plannerActive(t) && (t.threadId ? t.threadId === threadId : t.coordinatorId === threadId),
    );
    if (!mine.length) return;
    this.act(() => {
      for (const task of mine) {
        const now = this.all.get(task.id);
        if (now && plannerActive(now)) this.follow(now);
      }
      this.chain();
    });
  }

  /**
   * The task a coordinator's turn under way answers, if the Planner wrote it: every thread it
   * opens during that turn gets the access the user chose for the task.
   */
  turnOf(coordinatorId: string): PlannerTask | undefined {
    if (!this.host.running(coordinatorId)) return undefined;
    // Read the conversation once: the running turn answers the last real user message (an
    // automatic quota resume continues that same turn rather than starting a new one).
    const asked = this.host
      .items(coordinatorId)
      .findLast((i) => i.kind === "user" && i.text !== RESUME_TEXT);
    if (!asked) return undefined;
    return this.list().find(
      (t) =>
        t.startedAt !== undefined && t.coordinatorId === coordinatorId && t.itemId === asked.id,
    );
  }

  /** The access of the thread a coordinator opens for the Planner's task, if it answers one. */
  accessFor(coordinatorId: string): PermissionMode | undefined {
    const task = this.turnOf(coordinatorId);
    return task ? (task.access === "full" ? "full" : "supervised") : undefined;
  }

  /** The coordinator opened a thread: the task it answers follows it from now. */
  opened(coordinatorId: string, threadId: string): void {
    const task = this.turnOf(coordinatorId);
    if (!task || task.threadId) return;
    if (!plannerActive(task) && task.state !== "fail") return;
    const { endedAt: _endedAt, why: _why, ...rest } = task;
    this.act(() => this.follow({ ...rest, threadId }));
  }

  // --- inside ---

  /** Runs a change and tells every window once, whatever it touched. */
  private act<T>(work: () => T): T {
    this.depth++;
    try {
      return work();
    } finally {
      this.depth--;
      if (this.depth === 0 && this.dirty) {
        this.dirty = false;
        this.host.changed(this.list());
      }
    }
  }

  private need(id: string): PlannerTask {
    const task = this.all.get(id);
    if (!task) throw new Error("Cette tâche n'existe plus.");
    return task;
  }

  private save(task: PlannerTask): void {
    const before = this.all.get(task.id);
    if (before && JSON.stringify(before) === JSON.stringify(task)) return;
    this.all.set(task.id, task);
    this.host.put(task);
    this.dirty = true;
  }

  /** A task may wait for one that has not finished, and never for itself, even far down. */
  private checkAfter(id: string, afterId: string): void {
    const problem = dependencyProblem(this.all, id, afterId);
    if (problem) throw new Error(problem);
    const closed = this.host.closed(this.need(afterId).projectId);
    if (closed) throw new Error(`${closed}.`);
  }

  /** What reached its hour leaves; what passed it for too long is missed. */
  private due(): void {
    const now = this.host.now();
    for (const task of this.list()) {
      if (task.state !== "next" || task.at === undefined || task.at > now) continue;
      if (now - task.at <= PLANNER_LATE_MS) {
        this.leave(task, false);
        continue;
      }
      const why = `L'app était éteinte à ${clock(task.at)}`;
      if (task.repeat) {
        const { repeat: _repeat, ...rest } = task;
        this.save({ ...rest, id: randomUUID(), of: task.id, state: "miss", why, createdAt: now });
        this.save({ ...task, at: nextRepeat(task.at, task.repeat, now) });
      } else this.save({ ...task, state: "miss", why });
    }
  }

  /** The task leaves: a repeated one as a run of its own, its next hour set. */
  private leave(task: PlannerTask, manual: boolean): PlannerTask {
    const now = this.host.now();
    let run = task;
    if (task.repeat && task.at !== undefined) {
      const { repeat, ...rest } = task;
      run = { ...rest, id: randomUUID(), of: task.id, createdAt: now };
      this.save({ ...task, at: nextRepeat(task.at, repeat, Math.max(now, task.at)) });
    }
    const { priority: _priority, why: _why, after: _after, ...kept } = run;
    const left: PlannerTask = {
      ...kept,
      state: "sending",
      at: manual ? now : (run.at ?? now),
      startedAt: now,
      ...(manual ? { manual: true as const } : {}),
    };
    this.save(left);
    this.follow(left);
    return this.all.get(left.id) ?? left;
  }

  /** Ends a task: nothing follows it any more. */
  private end(task: PlannerTask, state: "done" | "fail", more: Partial<PlannerTask> = {}): void {
    const { ask: _ask, ...rest } = task;
    this.save({ ...rest, ...more, state, endedAt: this.host.now() });
  }

  /** Looks at where a task that left is, and writes it down. */
  private follow(task: PlannerTask): void {
    if (task.threadId) return this.followThread(task);
    if (!task.itemId) return this.send(task);
    this.followCoordinator(task);
  }

  private send(task: PlannerTask): void {
    if (!this.host.project(task.projectId)) {
      return this.end(task, "fail", { why: "Ce projet n'existe plus" });
    }
    const closed = this.host.closed(task.projectId);
    if (closed) return this.end(task, "fail", { why: closed });
    const coordinator = this.host.coordinator(task.projectId);
    if (!coordinator) {
      return this.end(task, "fail", {
        why: "Ce projet n'a pas encore de coordinateur : ouvre-le une fois",
      });
    }
    if (this.sending.has(coordinator.id)) {
      if (task.state !== "sending" || task.coordinatorId !== coordinator.id) {
        this.save({ ...task, state: "sending", coordinatorId: coordinator.id });
      }
      return;
    }
    const waited = this.host.now() - (task.startedAt ?? this.host.now());
    if (this.host.free(coordinator.id)) {
      const itemId = `user:planner-${randomUUID()}`;
      this.sending.add(coordinator.id);
      try {
        this.host.send(coordinator.id, task.text, itemId, this.note(task));
        this.save({ ...task, state: "coordinator", coordinatorId: coordinator.id, itemId });
        return;
      } catch (error) {
        // Refused for a moment (a change under way, the disk): tried again at the next look.
        if (waited > PLANNER_LATE_MS) {
          return this.end(task, "fail", {
            why: clip(error instanceof Error ? error.message : String(error), RESULT_CLIP),
          });
        }
      } finally {
        this.sending.delete(coordinator.id);
      }
    } else if (waited > PLANNER_LATE_MS) {
      return this.end(task, "fail", { why: "Le coordinateur est resté occupé plus d'une heure" });
    }
    this.save({ ...task, state: "sending", coordinatorId: coordinator.id });
  }

  /** What the coordinator did with the task's message: what it said, the thread it opened. */
  private answered(task: PlannerTask): {
    found: boolean;
    over: boolean;
    opened?: string;
    answer: string;
  } {
    const items = task.coordinatorId ? this.host.items(task.coordinatorId) : [];
    const index = items.findIndex((i) => i.id === task.itemId);
    if (index < 0) return { found: false, over: true, answer: "" };
    const rest = items.slice(index + 1);
    const next = rest.findIndex((i) => i.kind === "user" && i.text !== RESUME_TEXT);
    const after = next < 0 ? rest : rest.slice(0, next);
    const opened = after.find((i) => i.kind === "opened" && !i.byThread);
    const answer = after
      .flatMap((i) => (i.kind === "agent" ? [i.text] : []))
      .join("\n\n")
      .trim();
    return {
      found: true,
      over: next >= 0 || !this.host.running(task.coordinatorId!),
      ...(opened?.kind === "opened" ? { opened: opened.threadId } : {}),
      answer,
    };
  }

  private followCoordinator(task: PlannerTask): void {
    const coordinator = task.coordinatorId ? this.host.thread(task.coordinatorId) : undefined;
    if (!coordinator) {
      return this.end(task, "fail", { why: "La conversation du coordinateur n'existe plus" });
    }
    const said = this.answered(task);
    if (said.opened) return this.followThread({ ...task, threadId: said.opened });
    if (!said.over) {
      const ask = this.host.asks(coordinator.id);
      const { ask: _ask, ...rest } = task;
      this.save(ask ? { ...rest, state: "wait", ask } : { ...rest, state: "coordinator" });
      return;
    }
    if (!said.found) return this.end(task, "fail", { why: "Le message n'est pas parti" });
    if (!said.answer && coordinator.status === "error") {
      return this.end(task, "fail", {
        why: clip(coordinator.error ?? "Le coordinateur s'est arrêté sur une erreur", RESULT_CLIP),
      });
    }
    // It answered by itself, without a thread: its answer is the result.
    // Kept as one plain line: its Markdown marks and highlighted words read as text on a card.
    const answer = said.answer ? summaryOf(said.answer, RESULT_CLIP) : "";
    this.end(task, "done", answer ? { result: answer } : {});
  }

  private followThread(task: PlannerTask): void {
    const thread = this.host.thread(task.threadId!);
    // Its thread was deleted: what the task knew of it is kept.
    if (!thread) return this.end(task, "done");
    const result = thread.summary ? { result: clip(thread.summary, RESULT_CLIP) } : {};
    const { ask: _ask, why: _why, ...rest } = task;
    const pr = thread.pr;
    if (pr?.state === "merged") return this.end(rest, "done", { ...result, merged: true });
    if (thread.archived) return this.end(rest, "done", result);
    if (thread.status === "running" || thread.held || thread.inLine || thread.helper) {
      return this.save({ ...rest, state: "work" });
    }
    const ask = this.host.asks(thread.id);
    if (ask || thread.status === "waiting") {
      return this.save({ ...rest, state: "wait", ask: ask ?? "question" });
    }
    if (thread.status === "error") {
      return this.save({
        ...rest,
        state: "fail",
        why: clip(thread.error ?? "Le fil s'est arrêté sur une erreur", RESULT_CLIP),
      });
    }
    if (pr && (pr.state === "open" || pr.state === "draft")) {
      // Its checks still run: the work is not over until they say how it went.
      if (pr.checks === "pending") return this.save({ ...rest, state: "work" });
      if (pr.checks === "failed" || pr.conflicts) {
        return this.save({
          ...rest,
          state: "fail",
          why: pr.conflicts
            ? `La PR #${pr.number} est en conflit avec sa base`
            : `Les vérifications de la PR #${pr.number} ont échoué`,
        });
      }
      // Do not release dependent tasks if a required check vanished or the PR is blocked.
      if (pr.state === "open")
        return this.save({
          ...rest,
          ...result,
          state: "wait",
          ask: prReady(pr) ? "merge" : "checks",
        });
    }
    this.save({ ...rest, ...result, state: "done" });
  }

  /** A task that waited for another leaves once that one is done, with what it gave. */
  private chain(): void {
    for (const task of this.list()) {
      if (task.state !== "next" || !task.after) continue;
      const first = this.all.get(task.after);
      if (!first) {
        const { after: _after, ...rest } = task;
        this.save({ ...rest, state: "todo", priority: "medium" });
        continue;
      }
      if (first.repeat) {
        // Legacy chain saved behind a repeating task before #378 forbade it: move it back to
        // todo with an explicit reason so it never stays stuck in `next` forever.
        const { after: _after, ...rest } = task;
        this.save({
          ...rest,
          state: "todo",
          priority: "medium",
          afterTitle: plannerTitle(first.text),
          why: "Une tâche répétée ne peut pas en déclencher une autre",
        });
        continue;
      }
      const ready = first.state === "done" || (first.state === "wait" && first.ask === "merge");
      if (!ready) continue;
      const { after: _after, ...rest } = task;
      this.leave(
        {
          ...rest,
          afterTitle: plannerTitle(first.text),
          ...(first.result ? { afterResult: first.result } : {}),
        },
        false,
      );
    }
  }

  /** What the coordinator is told with the task, and the user does not see. */
  private note(task: PlannerTask): string {
    const lines = [
      task.manual
        ? "Ce message vient du Planner : l'utilisateur l'y avait noté et vient de le lancer."
        : `Ce message vient du Planner : l'utilisateur l'a planifié pour ${clock(task.at ?? this.host.now())}. Il n'est peut-être pas devant l'écran : ouvre un fil pour ce travail sans lui poser de question, sauf s'il manque de quoi le faire.`,
    ];
    if (task.agentId) {
      lines.push(
        `Agent et modèle demandés par l'utilisateur pour ce fil : ${task.agentId}${task.model ? ` · ${task.model}` : ""}. Donne-les à open_thread.`,
      );
    }
    if (task.afterTitle) {
      lines.push(
        `Cette tâche attendait la fin de « ${task.afterTitle} »${task.afterResult ? `, qui a donné : ${task.afterResult}` : ""}.`,
      );
    }
    return lines.join("\n");
  }

  /** The oldest finished tasks go once past what the agenda keeps. */
  private prune(): void {
    const now = this.host.now();
    // Done counts as over even while its thread is still there to be followed.
    const over = (t: PlannerTask) =>
      t.endedAt !== undefined || t.state === "miss" || t.state === "done";
    const when = (t: PlannerTask) => t.endedAt ?? t.startedAt ?? t.at ?? t.createdAt;
    const kept = this.list();
    const old = kept.filter(over).sort((a, b) => when(a) - when(b));
    let extra = kept.length - PLANNER_MAX_TASKS;
    for (const task of old) {
      const age = now - when(task);
      if (age <= PLANNER_KEEP_MS && extra <= 0) break;
      if (this.list().some((t) => t.after === task.id)) continue;
      this.all.delete(task.id);
      this.host.drop(task.id);
      this.dirty = true;
      extra--;
    }
  }
}
