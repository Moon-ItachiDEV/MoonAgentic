// How the sidebar groups threads: by project, a review on one line. Pure, so it is easy to test.
import type { Thread } from "@moonagentic/protocol";
import { childThreads } from "./project-threads.ts";

/** What a sidebar line shows: at work, in the server's queue, waiting on the user, failed, or nothing. */
export type LineStatus = "running" | "queued" | "waiting" | "error" | undefined;

const own = (t: Thread): LineStatus =>
  t.status === "running" && t.inLine
    ? "queued"
    : t.status === "running" || t.status === "waiting" || t.status === "error"
      ? t.status
      : undefined;

/**
 * A line's status, a folded review's taken from all its reviewers too: waiting on the user
 * first, then at work, then failed.
 */
export function lineStatus(thread: Thread, children: Thread[] = []): LineStatus {
  const all = [thread, ...children].map(own);
  if (all.includes("waiting")) return "waiting";
  if (all.includes("running")) return "running";
  if (all.includes("queued")) return "queued";
  return all.includes("error") ? "error" : undefined;
}

/** The threads listed under another's line: a review's reviewers, under it. */
export function childrenOf(threads: Thread[]): Map<string, Thread[]> {
  const member = childThreads(threads);
  const children = new Map<string, Thread[]>();
  for (const t of threads) {
    if (t.parentId && member(t)) children.set(t.parentId, [...(children.get(t.parentId) ?? []), t]);
  }
  for (const list of children.values()) list.sort((a, b) => a.createdAt - b.createdAt);
  return children;
}

/** The conversations of each project: a review counts once, with its reviewers behind it. */
export function conversationsByProject(threads: Thread[]): Map<string, Thread[]> {
  const member = childThreads(threads);
  const byProject = new Map<string, Thread[]>();
  for (const t of threads) {
    if (member(t)) continue;
    byProject.set(t.projectId, [...(byProject.get(t.projectId) ?? []), t]);
  }
  return byProject;
}

/**
 * Whether a project is unfolded: as the user left it, else when it is the only one (the
 * sidebar would look empty otherwise). Opening a thread unfolds its project once.
 */
export function projectOpen(saved: boolean | undefined, onlyProject: boolean): boolean {
  return saved ?? onlyProject;
}
