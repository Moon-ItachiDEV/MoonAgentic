import { tr } from "./i18n/text.ts";
import { threadGroup, type Project, type Thread } from "@moonagentic/protocol";
import { isDiscussionsProject } from "./default-models.ts";
import { childThreads, membersByParent } from "./project-threads.ts";

export const PROJECT_FILTERS = [
  {
    id: "all",
    get label() {
      return tr("allProjects");
    },
  },
  {
    id: "answer",
    get label() {
      return tr("waitingResponses");
    },
  },
  {
    id: "fix",
    get label() {
      return tr("errorsConflicts");
    },
  },
  {
    id: "ready",
    get label() {
      return tr("prReady");
    },
  },
] as const;
export type ProjectFilter = (typeof PROJECT_FILTERS)[number]["id"];

export interface FocusRow {
  project: Project;
  thread: Thread;
  reason: string;
}

function reasonFor(
  t: Thread,
  members: Thread[],
  filter: Exclude<ProjectFilter, "all">,
): string | undefined {
  if (threadGroup(t, members) !== "waiting") return;
  if (t.status === "waiting" || members.some((m) => m.status === "waiting")) {
    if (filter !== "answer") return;
    if (t.kind === "coordinator") return tr("coordinator") + " · " + tr("needsAnswer");
    return t.status === "waiting" ? tr("needsAnswer") : tr("reviewResponse");
  }
  if (t.kind === "coordinator") return;
  if (t.status === "error" || t.prReview?.phase === "failed")
    return filter === "fix"
      ? t.status === "error"
        ? tr("threadError")
        : tr("reviewFailed")
      : undefined;
  const pr = t.pr;
  if (pr?.state !== "open") return;
  if (pr.conflicts || pr.checks === "failed")
    return filter === "fix"
      ? `PR #${pr.number} · ${pr.conflicts ? tr("conflictShort") : tr("failedChecks")}`
      : undefined;
  if (filter !== "ready") return;
  return pr.checks === "none"
    ? `PR #${pr.number} · ${tr("unknownChecks")}`
    : tr("inspectPr", pr.number);
}

/** Visible project order from the grid, then oldest update first. Never surface hidden
 * threads, error payloads or pending approvals from a different project through a review. */
export function projectFocus(
  projects: Project[],
  threads: Thread[],
  filter: Exclude<ProjectFilter, "all">,
): FocusRow[] {
  const visible = projects.filter((p) => !p.locked && !p.archived && !isDiscussionsProject(p));
  const groups = new Map(visible.map((p) => [p.id, [] as Thread[]]));
  for (const t of threads) {
    if (!t.archived && !t.bot && !t.held && !t.inLine && t.quota?.state !== "wait")
      groups.get(t.projectId)?.push(t);
  }
  const result: FocusRow[] = [];
  for (const project of visible) {
    const group = groups.get(project.id)!;
    const child = childThreads(group);
    const members = membersByParent(group, child);
    const rows: FocusRow[] = [];
    for (const thread of group) {
      if (child(thread)) continue;
      const reason = reasonFor(thread, members.get(thread.id) ?? [], filter);
      if (reason) rows.push({ project, thread, reason });
    }
    rows.sort((a, b) => a.thread.updatedAt - b.thread.updatedAt);
    result.push(...rows);
  }
  return result;
}
