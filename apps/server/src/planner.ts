import { randomUUID } from "node:crypto";
import {
  MAX_PLAN_AFTER,
  NOT_STARTED,
  type Item,
  type PlanLaunch,
  type PlanStatus,
  type PlanTask,
  type ServerMessage,
  type TeamTask,
  type Thread,
} from "@moonagentic/protocol";
import type { Store } from "./store.ts";

const LAID = "planLaid";
const FOLLOWS_TEAM = "Cette carte suit le travail de l'équipe : son état change avec lui.";
const FOLLOWS_THREAD =
  "Cette carte suit son fil : son état change avec lui. Délie le fil pour la déplacer à la main.";

/** Where a team's piece stands on the board, from what its agents are really doing. */
export function pieceStatus(task: TeamTask, teamDone: boolean): PlanStatus {
  switch (task.status) {
    case "waiting":
      return "todo";
    case "running":
    case "lead":
      return "doing";
    case "reviewing":
    case "judging":
    case "testing":
      return "test";
    case "blocked":
    case "failed":
    case "stopped":
      return "report";
    case "done":
      // Done on its branch is not delivered: it is once merged, or once the team is done.
      return task.merged || teamDone ? "live" : "test";
  }
}

/**
 * Where the card of a thread stands on the board, from what the thread is really doing:
 * at work or asking the user, it is being done; stopped on an error, it is held back; its
 * turn over, it is the user's to check; resolved or its pull request merged, it is delivered.
 */
export function threadStatus(thread: Thread): PlanStatus {
  if (thread.archived || thread.pr?.state === "merged") return "live";
  const team = thread.team?.phase;
  if (thread.status === "error" || team === "failed" || team === "blocked") return "report";
  if (
    thread.status === "running" ||
    thread.status === "waiting" ||
    !!thread.held ||
    team === "planning" ||
    team === "coding" ||
    team === "merging"
  )
    return "doing";
  return "test";
}

/** What a thread started from a card is first told: the card's title, then its description. */
export const cardText = (card: PlanTask): string =>
  card.description ? `${card.title}\n\n${card.description}` : card.title;

/** How much of the last answer of each card waited for its thread is told. */
export const RESULT_CLIP = 6_000;

/** The work of a card it waits for is over: delivered, or the user's to check. */
const over = (card: PlanTask) => card.status === "test" || card.status === "live";

/** « #3 », « #3 et #4 », « #3, #4 et #5 ». */
export function numbersText(numbers: number[]): string {
  const all = numbers.map((n) => `#${n}`);
  return all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} et ${all.at(-1)}`;
}

/** What one card waited for gave: its thread, its pull request, its agent's last answer. */
export function resultText(card: PlanTask, thread: Thread | undefined, items: Item[]): string {
  const lines = [`#${card.number} · ${card.title}`];
  if (thread) {
    lines.push(`Fil : « ${thread.title} »`);
    if (thread.pr?.url) lines.push(`Pull request : ${thread.pr.url}`);
    if (thread.workspace?.branch) lines.push(`Branche : ${thread.workspace.branch}`);
    const last = items.findLast((i) => i.kind === "agent" && i.text.trim());
    if (last?.kind === "agent") {
      const text = last.text.trim();
      lines.push(
        "Dernière réponse de l'agent :",
        text.length > RESULT_CLIP ? `${text.slice(0, RESULT_CLIP)}…` : text,
      );
    }
  } else if (card.description) {
    lines.push(card.description);
  }
  return lines.join("\n");
}

/**
 * Writes down when the card's work really began and ended, from where it now stands: it
 * began when it first left « À faire », and ended when it was delivered.
 */
export function stamped(task: PlanTask, now: number): PlanTask {
  const { startedAt, doneAt, ...rest } = task;
  if (task.status === "todo") return rest;
  const started = startedAt ?? now;
  return task.status === "live"
    ? { ...rest, startedAt: started, doneAt: doneAt ?? now }
    : { ...rest, startedAt: started };
}

export interface PlanAdd {
  projectId: string;
  title: string;
  description?: string | undefined;
  status?: PlanStatus | undefined;
  start?: number | undefined;
  due?: number | undefined;
}

/** What the planner needs to start a card's work by itself. */
export interface PlannerHost {
  /** Starts a thread on the card, told `text`, as `launch` says; returns it, or throws. */
  start: (card: PlanTask, launch: PlanLaunch, text: string) => string;
  /** Whether a waiting card may start on its own right now (not stopping, paused, etc.). */
  canStart?: (card: PlanTask) => boolean;
  /** A thread's timeline, with what its agent is still writing: the database gets it later. */
  items?: (threadId: string) => Item[];
}

export interface PlanPatch {
  title?: string | undefined;
  description?: string | null | undefined;
  status?: PlanStatus | undefined;
  start?: number | null | undefined;
  due?: number | null | undefined;
  threadId?: string | null | undefined;
}

/**
 * Each project's planner: cards the user writes, and the cards a team's lead lays down with
 * its plan. A team's card moves only as its piece really does.
 */
export class Planner {
  private readonly store: Store;
  private readonly broadcast: (message: ServerMessage) => void;
  /** The threads some card follows, so that any other thread's change costs nothing here. */
  private followed: Set<string> | undefined;

  private readonly host: PlannerHost | undefined;
  /** Cards to look at again once the current change is saved: a start changes cards too. */
  private chaining: Set<string> | undefined;

  constructor(store: Store, broadcast: (message: ServerMessage) => void, host?: PlannerHost) {
    this.store = store;
    this.broadcast = broadcast;
    this.host = host;
  }

  list(): PlanTask[] {
    return this.store.listPlanTasks();
  }

  add(input: PlanAdd, extra: Pick<PlanTask, "source" | "team"> = { source: "user" }): PlanTask {
    const now = Date.now();
    const task: PlanTask = {
      id: randomUUID(),
      projectId: input.projectId,
      number: this.store.nextPlanNumber(input.projectId),
      title: input.title,
      ...(input.description ? { description: input.description } : {}),
      status: input.status ?? "todo",
      source: extra.source,
      ...(extra.team ? { team: extra.team } : {}),
      ...(input.start ? { start: input.start } : {}),
      ...(input.due ? { due: input.due } : {}),
      createdAt: now,
      updatedAt: now,
    };
    return this.put(task);
  }

  update(id: string, patch: PlanPatch): PlanTask {
    const task = this.store.getPlanTask(id);
    if (!task) throw new Error("Cette carte n'existe plus.");
    const next: PlanTask = { ...task };
    // A card whose thread is gone is free again, whatever it still names.
    const linked = patch.threadId !== undefined ? patch.threadId : this.threadOf(task)?.id;
    if (patch.status !== undefined && patch.status !== task.status) {
      if (task.team) throw new Error(FOLLOWS_TEAM);
      if (linked) throw new Error(FOLLOWS_THREAD);
      next.status = patch.status;
    }
    if (patch.title !== undefined) next.title = patch.title;
    if (patch.description !== undefined) {
      if (patch.description) next.description = patch.description;
      else delete next.description;
    }
    if (patch.start !== undefined) {
      if (patch.start) next.start = patch.start;
      else delete next.start;
    }
    if (patch.due !== undefined) {
      if (patch.due) next.due = patch.due;
      else delete next.due;
    }
    if (patch.threadId !== undefined) {
      if (patch.threadId === null) delete next.threadId;
      else {
        if (task.team) throw new Error("Cette carte est déjà liée à une équipe.");
        const thread = this.store.getThread(patch.threadId);
        if (!thread || thread.projectId !== task.projectId) {
          throw new Error("Ce fil n'est pas dans le projet de la carte.");
        }
        // Linked by hand: it first stops waiting, as a card started by hand does.
        if (task.after?.length) this.unchain(task);
        next.threadId = thread.id;
        // From now on the card stands where its thread does, and waits for nothing.
        next.status = threadStatus(thread);
        delete next.after;
        delete next.launch;
        delete next.held;
      }
    }
    return this.put({ ...next, updatedAt: Date.now() });
  }

  /**
   * Starts the card's work in a new thread, made by `start` from the card, and links the two.
   * A card a team does, or one whose thread still exists, is not started again.
   */
  run(
    id: string,
    start: (card: PlanTask, text: string) => string,
    /** `after`: started by itself once the cards it waited for were done. */
    by: "hand" | "after" = "hand",
  ): string {
    const card = this.store.getPlanTask(id);
    if (!card) throw new Error("Cette carte n'existe plus.");
    if (card.team) throw new Error("Cette carte est déjà confiée à une équipe.");
    if (this.threadOf(card)) throw new Error("Cette carte a déjà son fil : ouvre-le.");
    const text = this.textOf(card);
    // Started otherwise, it first stops waiting: seen changing alone, the start is not taken
    // for one after its cards, which the phone is told of (workNoticesFor).
    if (by === "hand" && card.after?.length) this.unchain(card);
    const threadId = start(card, text);
    const thread = this.store.getThread(threadId);
    // Started, by hand or by itself: it waits for nothing any more.
    const { after: _after, launch: _launch, held: _held, ...rest } = card;
    this.put({
      ...rest,
      threadId,
      status: thread ? threadStatus(thread) : "doing",
      updatedAt: Date.now(),
    });
    return threadId;
  }

  /**
   * What the card's thread is first told: the card, then what each card it waits for gave,
   * for a card that sums their work up.
   */
  textOf(card: PlanTask): string {
    const text = cardText(card);
    const before = this.waitsFor(card).filter(over);
    if (!before.length) return text;
    const results = before.map((c) => {
      const thread = this.threadOf(c) ?? (c.team ? this.store.getThread(c.team.leadId) : undefined);
      const items = thread
        ? (this.host?.items ?? ((id) => this.store.listItems(id)))(thread.id)
        : [];
      return resultText(c, thread, items);
    });
    return `${text}\n\n---\nCe qu'ont donné les tâches attendues :\n\n${results.join("\n\n")}`;
  }

  /** The cards this one waits for that still exist, in the order given. */
  private waitsFor(card: PlanTask): PlanTask[] {
    return (card.after ?? []).flatMap((id) => {
      const found = this.store.getPlanTask(id);
      return found ? [found] : [];
    });
  }

  /**
   * Makes the card start by itself once each card of `after` is done, as `launch` says; no
   * cards takes that away. When they are all done already, it starts now.
   */
  chain(id: string, after: string[], launch: PlanLaunch | undefined): PlanTask {
    const card = this.store.getPlanTask(id);
    if (!card) throw new Error("Cette carte n'existe plus.");
    if (!after.length) {
      const { after: _after, launch: _launch, held: _held, ...rest } = card;
      return this.put({ ...rest, updatedAt: Date.now() });
    }
    if (card.team) throw new Error("Cette carte est déjà confiée à une équipe.");
    if (this.threadOf(card)) throw new Error("Cette carte a déjà son fil : elle ne démarre plus.");
    if (!launch) throw new Error("Choisis l'agent qui la lancera.");
    const ids = [...new Set(after)];
    if (ids.length > MAX_PLAN_AFTER) {
      throw new Error(`Une carte attend au plus ${MAX_PLAN_AFTER} cartes.`);
    }
    const cards = this.list();
    for (const other of ids) {
      if (other === card.id) throw new Error("Une carte ne peut pas s'attendre elle-même.");
      const found = cards.find((c) => c.id === other);
      if (!found || found.projectId !== card.projectId) {
        throw new Error("Une carte attendue n'est pas dans le projet de celle-ci.");
      }
    }
    // A card that waits, even from far, for this one would never start, nor would this one.
    const seen = new Set<string>();
    const reaches = (from: string): boolean => {
      if (from === card.id) return true;
      if (seen.has(from)) return false;
      seen.add(from);
      return (cards.find((c) => c.id === from)?.after ?? []).some(reaches);
    };
    const loop = ids.map((i) => cards.find((c) => c.id === i)!).find((c) => reaches(c.id));
    if (loop) {
      throw new Error(`#${loop.number} attend déjà celle-ci : elles s'attendraient l'une l'autre.`);
    }
    const { held: _held, ...rest } = card;
    const next = this.put({ ...rest, after: ids, launch, updatedAt: Date.now() });
    this.startReady([next.id]);
    return this.store.getPlanTask(next.id) ?? next;
  }

  /**
   * Starts each card whose cards it waits for are all done, and says on the others why they
   * wait when one of theirs failed. Called after a card changes, and once at start.
   */
  private startReady(ids: Iterable<string>): void {
    if (this.chaining) {
      for (const id of ids) this.chaining.add(id);
      return;
    }
    this.chaining = new Set(ids);
    try {
      while (this.chaining.size) {
        const [first] = this.chaining;
        this.chaining.delete(first!);
        const card = this.store.getPlanTask(first!);
        if (card?.after?.length && card.launch) this.tryStart(card, card.launch);
      }
    } finally {
      this.chaining = undefined;
    }
  }

  private tryStart(card: PlanTask, launch: PlanLaunch): void {
    // Delivered by hand meanwhile: there is nothing left to start.
    if (card.team || this.threadOf(card) || card.status === "live") return;
    const before = this.waitsFor(card);
    // Every card it waited for was deleted: there is nothing left to wait for, nor to start on.
    if (!before.length) {
      const { after: _after, launch: _launch, held: _held, ...rest } = card;
      this.put({ ...rest, updatedAt: Date.now() });
      return;
    }
    const stuck = before.filter((c) => c.status === "report");
    if (stuck.length) {
      const failed = stuck.some((c) => this.failed(c));
      const held = `${numbersText(stuck.map((c) => c.number))} ${
        stuck.length > 1
          ? failed
            ? "ont échoué"
            : "sont reportées"
          : failed
            ? "a échoué"
            : "est reportée"
      } : elle attend.`;
      if (held !== card.held) this.put({ ...card, held, updatedAt: Date.now() });
      return;
    }
    if (!before.every(over)) {
      if (card.held) {
        const { held: _held, ...rest } = card;
        this.put({ ...rest, updatedAt: Date.now() });
      }
      return;
    }
    if (!this.host || (this.host.canStart && !this.host.canStart(card))) return;
    try {
      this.run(card.id, (c, text) => this.host!.start(c, launch, text), "after");
    } catch (error) {
      const held = `${NOT_STARTED}${error instanceof Error ? error.message : String(error)}`;
      const now = this.store.getPlanTask(card.id);
      if (now && held !== now.held) this.put({ ...now, held, updatedAt: Date.now() });
    }
  }

  /** The card's work stopped on an error, rather than being put back by hand. */
  private failed(card: PlanTask): boolean {
    if (card.team) return true;
    const thread = this.threadOf(card);
    return !!thread && (thread.status === "error" || thread.team?.phase === "failed");
  }

  /** Looks at every card that waits for others: called once the server is ready. */
  startChains(): void {
    this.startReady(this.list().flatMap((c) => (c.after?.length ? [c.id] : [])));
  }

  /** Evaluates cards waiting on any card linked to `threadId`, once the thread's turn is truly over. */
  threadReady(threadId: string): void {
    const doneIds = new Set(
      this.list()
        .filter((c) => c.threadId === threadId && !c.team)
        .map((c) => c.id),
    );
    if (!doneIds.size) return;
    this.startReady(
      this.list().flatMap((c) => (c.after?.some((id) => doneIds.has(id)) ? [c.id] : [])),
    );
  }

  /** Moves the cards that follow this thread to where it now stands. Called as it changes. */
  syncThread(thread: Thread, options?: { stopped?: boolean; deferStart?: boolean }): void {
    this.followed ??= new Set(this.list().flatMap((c) => (c.threadId ? [c.threadId] : [])));
    if (!this.followed.has(thread.id)) return;
    // A turn cut short by the user, a pause, or server shutdown is postponed, not ready for chains.
    const status =
      options?.stopped && !thread.archived && thread.pr?.state !== "merged"
        ? "report"
        : threadStatus(thread);
    for (const card of this.list()) {
      if (card.threadId !== thread.id || card.team || card.status === status) continue;
      this.put({ ...card, status, updatedAt: Date.now() }, options?.deferStart);
    }
  }

  /**
   * Brings every linked card to where its thread stands. Called once at start: a card
   * linked before cards followed their thread is then where its thread really is.
   */
  syncThreads(): void {
    for (const card of this.list()) {
      const thread = card.team ? undefined : this.threadOf(card);
      if (!thread) continue;
      const status = threadStatus(thread);
      // Keep a card previously postponed on a cancelled turn from looking done across a restart.
      if (card.status === "report" && status === "test") continue;
      if (status !== card.status) this.put({ ...card, status, updatedAt: Date.now() }, true);
    }
  }

  /** The card no longer waits for others, nor says why it waits. */
  private unchain(card: PlanTask): PlanTask {
    const { after: _after, launch: _launch, held: _held, ...rest } = card;
    return this.put({ ...rest, updatedAt: Date.now() });
  }

  private threadOf(card: PlanTask): Thread | undefined {
    return card.threadId ? this.store.getThread(card.threadId) : undefined;
  }

  remove(id: string): void {
    if (!this.store.getPlanTask(id)) return;
    this.store.deletePlanTask(id);
    this.broadcast({ type: "planTaskRemoved", id });
    // The cards that waited for it wait for the others only, which may all be done.
    const left: string[] = [];
    for (const card of this.list()) {
      if (!card.after?.includes(id)) continue;
      const after = card.after.filter((a) => a !== id);
      if (after.length) {
        this.put({ ...card, after, updatedAt: Date.now() });
        left.push(card.id);
      } else {
        const { after: _after, launch: _launch, held: _held, ...rest } = card;
        this.put({ ...rest, updatedAt: Date.now() });
      }
    }
    this.startReady(left);
  }

  /**
   * Brings the board in line with a team: a card for each piece of the lead's plan, at the
   * place its piece really is. Called each time the team changes.
   */
  syncTeam(lead: Thread): void {
    const team = lead.team;
    if (!team?.tasks.length) return;
    const cards = this.list().filter((c) => c.team?.leadId === lead.id);
    // A piece gets its card once: one the user deleted since is not laid down again.
    const laid = this.laid();
    const already = laid[lead.id] ?? 0;
    team.tasks.forEach((piece, index) => {
      const status = pieceStatus(piece, team.phase === "done");
      const card = cards.find((c) => c.team?.index === index);
      if (!card) {
        if (index < already) return;
        this.add(
          { projectId: lead.projectId, title: piece.title, description: piece.brief, status },
          { source: "lead", team: { leadId: lead.id, index } },
        );
      } else if (card.status !== status) {
        this.put({ ...card, status, updatedAt: Date.now() });
      }
    });
    if (team.tasks.length > already) {
      this.store.setSetting(LAID, { ...laid, [lead.id]: team.tasks.length });
    }
  }

  /** How many pieces of each team's plan already got their card, by lead thread. */
  private laid(): Record<string, number> {
    return this.store.getSetting<Record<string, number>>(LAID, {});
  }

  /** A deleted thread leaves its cards where they were, no longer linked to it. */
  threadDeleted(threadId: string): void {
    const { [threadId]: wasLead, ...laid } = this.laid();
    if (wasLead !== undefined) this.store.setSetting(LAID, laid);
    for (const card of this.list()) {
      if (card.threadId === threadId) {
        const { threadId: _thread, ...rest } = card;
        this.put(rest);
      } else if (card.team?.leadId === threadId) {
        const { team: _team, ...rest } = card;
        this.put(rest);
      }
    }
  }

  private put(card: PlanTask, deferStart = false): PlanTask {
    if (card.threadId) this.followed?.add(card.threadId);
    const before = this.store.getPlanTask(card.id);
    const task = stamped(card, Date.now());
    this.store.putPlanTask(task);
    this.broadcast({ type: "planTask", task });
    // Its work moved: the cards that wait for it may start now, or have to wait.
    if (!deferStart && before?.status !== task.status) {
      this.startReady(this.list().flatMap((c) => (c.after?.includes(task.id) ? [c.id] : [])));
    }
    return task;
  }
}
