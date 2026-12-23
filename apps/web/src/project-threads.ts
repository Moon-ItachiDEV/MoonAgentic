import { tr } from "./i18n/text.ts";
// A project's threads as its page lists them: grouped by what is really going on. Pure,
// so it is easy to test.
import {
  prReady,
  THREAD_GROUPS,
  threadGroup,
  type Thread,
  type ThreadGroup,
  type RouteKind,
} from "@moonagentic/protocol";

export const GROUP_LABEL: Record<ThreadGroup, string> = {
  get waiting() {
    return tr("pending");
  },
  get running() {
    return tr("ongoing");
  },
  get idle() {
    return tr("inactive");
  },
  get resolved() {
    return tr("resolved");
  },
};

/**
 * Which threads are listed behind another, as a review's reviewers are: those whose parent
 * is among `threads` and has no parent of its own. A parent gone, or two threads naming each
 * other (a database damaged), leaves a thread on its own line rather than on none.
 */
export function childThreads(threads: Thread[]): (thread: Thread) => boolean {
  const byId = new Map(threads.map((t) => [t.id, t]));
  return (t) => {
    const parent = t.parentId ? byId.get(t.parentId) : undefined;
    return !!parent && !parent.parentId;
  };
}

/**
 * The project's conversations by group, in the order the page shows them, each with the
 * latest first. A review counts once: its reviewers stay behind it.
 */
export function groupThreads(
  threads: Thread[],
  projectId: string,
): { group: ThreadGroup; threads: Thread[] }[] {
  const member = childThreads(threads);
  const mine = threads
    .filter((t) => t.projectId === projectId && !member(t) && t.kind !== "coordinator")
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const members = membersByParent(threads, member);
  return THREAD_GROUPS.map((group) => ({
    group,
    threads: mine.filter((t) => threadGroup(t, members.get(t.id)) === group),
  }));
}

/** The threads listed behind each other one, by its id. */
export function membersByParent(
  threads: Thread[],
  member = childThreads(threads),
): Map<string, Thread[]> {
  const members = new Map<string, Thread[]>();
  for (const t of threads) {
    if (!t.parentId || !member(t)) continue;
    const list = members.get(t.parentId);
    if (list) list.push(t);
    else members.set(t.parentId, [t]);
  }
  return members;
}

/**
 * How many of the project's conversations wait on the user, its coordinator's own included
 * when it asks something: the project's line is where the user learns it.
 */
export const waitingCount = (threads: Thread[], projectId: string): number =>
  waitingCountsByProject(threads).get(projectId) ?? 0;

/**
 * Waiting conversation count per project computed in a single O(T) pass instead of rebuilding
 * thread maps for each project in the sidebar.
 */
export function waitingCountsByProject(threads: Thread[]): Map<string, number> {
  const member = childThreads(threads);
  const members = membersByParent(threads, member);
  const counts = new Map<string, number>();
  for (const t of threads) {
    const waiting =
      t.kind === "coordinator"
        ? !t.archived && t.status === "waiting"
        : !member(t) && threadGroup(t, members.get(t.id)) === "waiting";
    if (waiting) {
      const id = t.projectId;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * The line under a thread's title: why it waits on the user when it does (itself, or one of
 * the threads listed behind it), else the start of what its agent last said. Nothing when
 * nothing is known.
 */
export function threadLine(thread: Thread, members: readonly Thread[] = []): string {
  const pr = thread.pr;
  if (thread.archived) {
    return pr?.state === "merged" ? tr("prMerged", pr.number) : (thread.summary ?? "");
  }
  if (thread.held) return tr("waitingSlot");
  if (thread.inLine) return tr("waitingServerSlot");
  if (thread.status === "waiting") return tr("waitingReply");
  const asking = members.find((m) => m.status === "waiting" && !m.archived);
  if (asking) return tr("whoWaits", asking.title);
  if (thread.status === "running") return thread.summary ?? "";
  if (thread.status === "error") return tr("errorWith", thread.error ?? tr("agentStopped"));
  if (pr?.state === "open") {
    if (pr.conflicts) return tr("prConflict", pr.number);
    if (pr.checks === "failed") return tr("prFailed", pr.number);
    if (prReady(pr)) return tr("prMergeNow", pr.number);
    if (pr.checks === "none" || (pr.checks === "passed" && !pr.checkedHead))
      return `PR #${pr.number} · ${tr("unknownChecks")}`;
  }
  return thread.summary ?? "";
}

/** How long ago, short enough for the end of a line. */
export function shortAgo(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return tr("now");
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? tr("hoursShort", hours) : tr("daysShort", Math.floor(hours / 24));
}

/** The project's coordinator, once it has one. */
export const coordinatorOf = (threads: Thread[], projectId: string): Thread | undefined =>
  threads.find((t) => t.projectId === projectId && t.kind === "coordinator");

/** The threads lists show: every one but the coordinators, which live on their project's page. */
export const listedThreads = (threads: Thread[]): Thread[] =>
  threads.some((t) => t.kind === "coordinator" || t.bot)
    ? threads.filter((t) => t.kind !== "coordinator" && !t.bot)
    : threads;

/** Pinned projects first, each group in the order the server keeps. */
export const pinnedFirst = <P extends { pinned?: boolean }>(projects: readonly P[]): P[] => [
  ...projects.filter((p) => p.pinned),
  ...projects.filter((p) => !p.pinned),
];

/** The kinds of work a coordinator sends to an agent, as the user reads them. */
export const KIND_LABEL: Record<RouteKind, string> = {
  get default() {
    return tr("byDefault");
  },
  get question() {
    return tr("question");
  },
  bug: "Bug",
  get fonctionnalite() {
    return tr("feature");
  },
  get relecture() {
    return tr("review");
  },
  tests: "Tests",
  get redaction() {
    return tr("writing");
  },
};
