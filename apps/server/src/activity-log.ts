// The history of what happened in MoonAgentic (Réglages › Activité): each fact written down
// once, when it happens, from what the server itself does or sees. Nothing is made up after
// the fact: a line no one saw happen is not written.
import { randomUUID } from "node:crypto";
import {
  ACTIVITY_PAGE,
  type ActivityBy,
  type ActivityEntry,
  type ActivityPage,
  type Item,
  type PermissionOption,
  type Thread,
} from "@moonagentic/protocol";
import { redact } from "./redact.ts";

/** What the history keeps its lines in: the database, or memory in tests. */
export interface ActivityStorage {
  addActivity(entry: ActivityEntry): void;
  listActivity(options: {
    limit: number;
    before?: { at: number; id: string };
    hidden?: readonly string[];
  }): ActivityEntry[];
  pruneActivity(before: number, keep: number): void;
  getSetting<T>(key: string, fallback: T): T;
  setSetting(key: string, value: unknown): void;
}

/** Lines older than this are forgotten. */
const KEEP_MS = 180 * 24 * 60 * 60_000;
/** Lines kept at most, the newest. */
const KEEP_LINES = 20_000;
/** The forgetting runs at most this often. */
const PRUNE_EVERY_MS = 60 * 60_000;
/** How long who asked for a pull request to be opened or merged is remembered. */
const HINT_MS = 5 * 60_000;
/** The longest a command allowed is told, in a line. */
const TEXT_CHARS = 600;

/**
 * Whether a thread's life is told in the history: the work threads, not a project's
 * coordinator, a bot's conversation or a review's reviewer.
 */
export function toldOf(thread: Pick<Thread, "kind" | "bot" | "parentId" | "role">): boolean {
  return !thread.kind && !thread.bot && !thread.parentId && !thread.role;
}

/** A text kept to a few lines, without a secret it may hold (a token in a command). */
const clip = (raw: string) => {
  const text = redact(raw);
  return text.length > TEXT_CHARS ? `${text.slice(0, TEXT_CHARS - 1).trimEnd()}…` : text;
};

/** `https://github.com/o/r/pull/12` → 12. */
const prNumber = (url: string | undefined) => {
  const found = url && /\/pull\/(\d+)/.exec(url);
  return found ? Number(found[1]) : undefined;
};

/** What a line takes from its thread. */
const fromThread = (thread: Thread) => ({
  projectId: thread.projectId,
  threadId: thread.id,
  threadTitle: thread.title,
  agentId: thread.agentId,
  ...(thread.model ? { model: thread.model } : {}),
});

export interface ActivityOptions {
  /** Told of each line written, so open pages ask again. */
  onAdded?: (entry: ActivityEntry) => void;
  onError?: (error: unknown) => void;
  now?: () => number;
}

export class ActivityLog {
  /** Each thread as last seen, to tell what changed. */
  private readonly seen = new Map<string, Thread>();
  /** When each thread's agent started its turn. */
  private readonly turnStart = new Map<string, number>();
  /** Turns the user stopped: their end is that line, not a second one. */
  private readonly stopped = new Set<string>();
  /** Who asked for what comes next on a thread's pull request. */
  private readonly hints = new Map<string, { by: ActivityBy; until: number }>();
  private prunedAt = 0;
  /** The time of the last line written: each new one comes after it, in order. */
  private lastAt = 0;
  private readonly now: () => number;
  private readonly storage: ActivityStorage;
  private readonly options: ActivityOptions;

  constructor(storage: ActivityStorage, options: ActivityOptions = {}) {
    this.storage = storage;
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  /**
   * Remembers how things are at start, so only what changes from now on is told. The first
   * time, the threads and devices already there are written down as opened and paired when
   * they were: those are known facts, with their real dates.
   */
  start(threads: Thread[], devices: { id: string; name: string; createdAt: number }[]): void {
    const now = this.now();
    for (const thread of threads) {
      this.seen.set(thread.id, thread);
      if (thread.status === "running" || thread.status === "waiting")
        this.turnStart.set(thread.id, now);
    }
    if (this.storage.getSetting("activityFilled", false)) return;
    this.safely(() => {
      for (const thread of threads) {
        if (!toldOf(thread)) continue;
        this.storage.addActivity(this.openedLine(thread));
      }
      for (const device of devices) {
        this.storage.addActivity({
          id: `paired:${device.id}`,
          at: device.createdAt,
          kind: "device",
          by: "toi",
          title: `Appareil associé : ${device.name}`,
        });
      }
      this.storage.setSetting("activityFilled", true);
    });
  }

  /** The version MoonAgentic runs: a line when it changed since the last start. */
  versionSeen(version: string | undefined): void {
    if (!version) return;
    const was = this.storage.getSetting<string | null>("activityVersion", null);
    if (was === version) return;
    this.safely(() => this.storage.setSetting("activityVersion", version));
    if (was === null) return;
    this.add({
      kind: "release",
      by: "seul",
      title: `Mise à jour vers v${version}`,
      text: `Version précédente : v${was}`,
    });
  }

  /** Who asked for what comes next on the thread's pull request: opening it, merging it. */
  hint(threadId: string, by: ActivityBy): void {
    this.hints.set(threadId, { by, until: this.now() + HINT_MS });
  }

  private takeHint(threadId: string): ActivityBy | undefined {
    const hint = this.hints.get(threadId);
    this.hints.delete(threadId);
    return hint && hint.until >= this.now() ? hint.by : undefined;
  }

  /** A thread as it is now: what changed since it was last seen is written down. */
  threadChanged(thread: Thread): void {
    const was = this.seen.get(thread.id);
    this.seen.set(thread.id, thread);
    if (!toldOf(thread)) return;
    if (!was) {
      this.write(this.openedLine(thread));
      if (thread.status === "running") this.turnStart.set(thread.id, this.now());
      return;
    }
    this.turn(was, thread);
    this.pullRequest(was, thread);
    if (!was.archived && thread.archived) {
      this.add({
        kind: "thread",
        by: this.takeArchiver(thread.id),
        title: "Fil résolu",
        ...fromThread(thread),
      });
    } else if (was.archived && !thread.archived) {
      this.add({
        kind: "thread",
        by: this.takeArchiver(thread.id),
        title: "Fil rouvert",
        ...fromThread(thread),
      });
    }
  }

  threadRemoved(threadId: string): void {
    this.seen.delete(threadId);
    this.turnStart.delete(threadId);
    this.stopped.delete(threadId);
    this.hints.delete(threadId);
    this.archivers.delete(threadId);
  }

  /** Who resolves or reopens a thread next: the user from the app, else its coordinator or MoonAgentic. */
  private readonly archivers = new Map<string, ActivityBy>();
  archivedBy(threadId: string, by: ActivityBy): void {
    this.archivers.set(threadId, by);
  }
  private takeArchiver(threadId: string): ActivityBy {
    const by = this.archivers.get(threadId) ?? "seul";
    this.archivers.delete(threadId);
    return by;
  }

  /** The user stopped the turn under way. */
  stoppedByUser(threadId: string): void {
    const thread = this.seen.get(threadId);
    if (!thread || !toldOf(thread)) return;
    if (thread.status !== "running" && thread.status !== "waiting") return;
    this.stopped.add(threadId);
    const since = this.turnStart.get(threadId);
    this.add({
      kind: "run",
      by: "toi",
      undone: true,
      title: "Tour arrêté",
      ...fromThread(thread),
      ...(since ? { ms: this.now() - since } : {}),
    });
  }

  /**
   * A request of an agent answered: by the user (`auto` false), or by MoonAgentic once the
   * thread's new access let it through.
   */
  permission(
    thread: Thread | undefined,
    item: Extract<Item, { kind: "permission" }>,
    option: PermissionOption | undefined,
    auto: boolean,
  ): void {
    if (!thread || !option) return;
    const allowed = option.kind === "allow_once" || option.kind === "allow_always";
    this.add({
      kind: "permission",
      by: auto ? "seul" : allowed ? "approuve" : "toi",
      ...(allowed ? {} : { undone: true as const }),
      title: allowed ? "Autorisé" : "Refusé",
      text: clip(item.title),
      access: thread.permissionMode,
      ...fromThread(thread),
    });
  }

  /** A pull request opened by MoonAgentic for the thread: by the user, or by its agent. */
  pullRequestOpened(thread: Thread, url: string, byItsAgent: boolean): void {
    const number = prNumber(url);
    const hint = this.takeHint(thread.id);
    this.add({
      id: `pr-open:${thread.id}:${number ?? url}`,
      kind: "pr",
      by: byItsAgent ? (hint ?? "seul") : "toi",
      title: number ? `PR #${number} ouverte` : "Pull request ouverte",
      url,
      access: thread.permissionMode,
      ...fromThread(thread),
    });
  }

  /** The GitHub sign-in: made from the app, or lost. */
  github(
    event: { state: "signedIn"; login: string } | { state: "lost"; why: string; byUser: boolean },
  ): void {
    if (event.state === "signedIn") {
      this.add({ kind: "github", by: "toi", title: `Connecté à GitHub : ${event.login}` });
    } else {
      this.add({
        kind: "github",
        by: event.byUser ? "toi" : "seul",
        undone: true,
        title: event.byUser ? "Déconnecté de GitHub" : "Connexion GitHub perdue",
        ...(event.byUser ? {} : { text: clip(event.why) }),
      });
    }
  }

  /** A phone or a tablet paired, or revoked. */
  device(event: { state: "paired" | "revoked"; id: string; name: string }): void {
    this.add({
      ...(event.state === "paired" ? { id: `paired:${event.id}` } : {}),
      kind: "device",
      by: "toi",
      ...(event.state === "revoked" ? { undone: true as const } : {}),
      title:
        event.state === "paired"
          ? `Appareil associé : ${event.name}`
          : `Appareil retiré : ${event.name}`,
    });
  }

  /**
   * A page of the history, newest first, before the line `before` when given. The lines of
   * `hidden` projects (locked) are left out, and so are those of a thread now in one.
   */
  list(options: {
    before?: { at: number; id: string };
    hidden: readonly string[];
    projectOf: (threadId: string) => string | undefined;
  }): ActivityPage {
    const hidden = new Set(options.hidden);
    const lines = this.storage.listActivity({
      limit: ACTIVITY_PAGE + 1,
      ...(options.before ? { before: options.before } : {}),
      hidden: options.hidden,
    });
    const more = lines.length > ACTIVITY_PAGE;
    const entries = lines.slice(0, ACTIVITY_PAGE).filter((entry) => {
      if (!entry.threadId || !hidden.size) return true;
      const now = options.projectOf(entry.threadId);
      return !now || !hidden.has(now);
    });
    return { entries, more };
  }

  /** The start and end of an agent's turn. */
  private turn(was: Thread, thread: Thread): void {
    const busy = (t: Thread) => t.status === "running" || t.status === "waiting";
    if (!busy(was) && busy(thread)) {
      this.turnStart.set(thread.id, this.now());
      return;
    }
    if (!busy(was) || busy(thread)) return;
    const since = this.turnStart.get(thread.id);
    this.turnStart.delete(thread.id);
    if (this.stopped.delete(thread.id)) return;
    const ms = since ? { ms: this.now() - since } : {};
    if (thread.status === "error" || thread.error) {
      this.add({
        kind: "run",
        by: "seul",
        undone: true,
        title: "Tour en échec",
        ...(thread.error ? { text: clip(thread.error) } : {}),
        ...fromThread(thread),
        ...ms,
      });
    } else {
      this.add({ kind: "run", by: "seul", title: "Tour terminé", ...fromThread(thread), ...ms });
    }
  }

  /** What became of the thread's pull request, as GitHub says. */
  private pullRequest(was: Thread, thread: Thread): void {
    const pr = thread.pr;
    if (!pr) return;
    // One the thread took over was opened before it, by someone else.
    const takenOver = thread.workspace?.pullRequest === pr.number;
    if (!was.pr || was.pr.number !== pr.number) {
      if (!takenOver && pr.state !== "merged" && pr.state !== "closed") {
        // Opened from MoonAgentic, its line is already there: this one is then left aside.
        this.add({
          id: `pr-open:${thread.id}:${pr.number}`,
          kind: "pr",
          by: "seul",
          title: `PR #${pr.number} ouverte`,
          url: pr.url,
          access: thread.permissionMode,
          ...fromThread(thread),
        });
      }
      return;
    }
    const before = was.pr.state;
    if (pr.state === "merged" && before !== "merged") {
      this.add({
        id: `pr-merged:${thread.id}:${pr.number}`,
        kind: "pr",
        by: this.takeHint(thread.id) ?? "github",
        title: `PR #${pr.number} fusionnée`,
        url: pr.url,
        ...fromThread(thread),
      });
    } else if (pr.state === "closed" && before !== "closed") {
      this.add({
        id: `pr-closed:${thread.id}:${pr.number}`,
        kind: "pr",
        by: "github",
        undone: true,
        title: `PR #${pr.number} fermée sans fusion`,
        url: pr.url,
        ...fromThread(thread),
      });
    }
  }

  private openedLine(thread: Thread): ActivityEntry {
    return {
      id: `opened:${thread.id}`,
      at: thread.createdAt,
      kind: "thread",
      by: thread.openedBy ? "seul" : "toi",
      title: "Fil ouvert",
      ...fromThread(thread),
    };
  }

  private add(entry: Omit<ActivityEntry, "id" | "at"> & { id?: string }): void {
    // Two lines of the same millisecond keep the order they happened in.
    const at = Math.max(this.now(), this.lastAt + 1);
    this.lastAt = at;
    this.write({ ...entry, id: entry.id ?? `${at}:${randomUUID()}`, at });
  }

  /** Writes a line; the history never stops what it tells of. */
  private write(entry: ActivityEntry): void {
    this.safely(() => {
      this.storage.addActivity(entry);
      const now = this.now();
      if (now - this.prunedAt > PRUNE_EVERY_MS) {
        this.prunedAt = now;
        this.storage.pruneActivity(now - KEEP_MS, KEEP_LINES);
      }
      this.options.onAdded?.(entry);
    });
  }

  private safely(write: () => void): void {
    try {
      write();
    } catch (error) {
      (this.options.onError ?? ((e) => console.error("Historique d'activité :", e)))(error);
    }
  }
}
