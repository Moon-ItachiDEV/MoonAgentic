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
  waiting: "En attente",
  running: "En cours",
  idle: "Inactif",
  resolved: "Résolu",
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
  const members = membersByParent(threads);
  return THREAD_GROUPS.map((group) => ({
    group,
    threads: mine.filter((t) => threadGroup(t, members.get(t.id)) === group),
  }));
}

/** The threads listed behind each other one, by its id. */
export function membersByParent(threads: Thread[]): Map<string, Thread[]> {
  const member = childThreads(threads);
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
  const members = membersByParent(threads);
  const counts = new Map<string, number>();
  for (const t of threads) {
    if (t.kind === "coordinator") {
      if (!t.archived && t.status === "waiting") {
        counts.set(t.projectId, (counts.get(t.projectId) ?? 0) + 1);
      }
      continue;
    }
    if (member(t)) continue;
    if (threadGroup(t, members.get(t.id)) === "waiting") {
      counts.set(t.projectId, (counts.get(t.projectId) ?? 0) + 1);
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
    return pr?.state === "merged" ? `PR #${pr.number} mergée.` : (thread.summary ?? "");
  }
  if (thread.held) return "En file : démarre dès qu'un autre fil du coordinateur se termine.";
  if (thread.inLine) return "En file : démarre dès qu'une place se libère sur le serveur.";
  if (thread.status === "waiting") return "Attend ta réponse.";
  const asking = members.find((m) => m.status === "waiting" && !m.archived);
  if (asking) return `« ${asking.title} » attend ta réponse.`;
  if (thread.status === "running") return thread.summary ?? "";
  if (thread.status === "error") return `Erreur : ${thread.error ?? "l'agent s'est arrêté."}`;
  if (pr?.state === "open") {
    if (pr.conflicts) return `PR #${pr.number} : conflit avec sa branche de base.`;
    if (pr.checks === "failed") return `PR #${pr.number} : des vérifications ont échoué.`;
    if (prReady(pr)) return `PR #${pr.number} prête : il ne manque que ton merge.`;
  }
  return thread.summary ?? "";
}

/** How long ago, short enough for the end of a line. */
export function shortAgo(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "maintenant";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} j`;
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
  default: "Par défaut",
  question: "Question",
  bug: "Bug",
  fonctionnalite: "Fonctionnalité",
  relecture: "Relecture",
  tests: "Tests",
  redaction: "Rédaction",
};
