import { threadGroup, type Project, type Thread } from "@moonagentic/protocol";
import { isDiscussionsProject } from "./default-models.ts";
import { childThreads, membersByParent } from "./project-threads.ts";

export const PROJECT_FILTERS = [
  { id: "all", label: "Tous les projets" },
  { id: "answer", label: "Réponses attendues" },
  { id: "fix", label: "Erreurs et conflits" },
  { id: "ready", label: "PR prêtes" },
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
    if (t.kind === "coordinator") return "Coordinateur";
    return t.status === "waiting" ? "Réponse attendue" : "Réponse en revue";
  }
  if (t.kind === "coordinator") return;
  if (t.status === "error" || t.prReview?.phase === "failed")
    return filter === "fix"
      ? t.status === "error"
        ? "Erreur du fil"
        : "Revue en échec"
      : undefined;
  const pr = t.pr;
  if (pr?.state !== "open") return;
  if (pr.conflicts || pr.checks === "failed")
    return filter === "fix"
      ? `PR #${pr.number} · ${pr.conflicts ? "Conflit" : "Vérifications en échec"}`
      : undefined;
  return filter === "ready" ? `PR #${pr.number} · À examiner` : undefined;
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
    if (!t.archived && !t.bot && t.quota?.state !== "wait") groups.get(t.projectId)?.push(t);
  }
  const result: FocusRow[] = [];
  for (const project of visible) {
    const group = groups.get(project.id)!;
    const child = childThreads(group);
    const members = membersByParent(group);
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
