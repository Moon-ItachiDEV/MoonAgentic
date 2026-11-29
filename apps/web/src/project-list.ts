// The « Projets » page's list: what it shows, in what order. Pure, so it is easy to test.
import type { Project, Thread } from "@moonagentic/protocol";
import { isDiscussionsProject } from "./default-models.ts";
import { fuzzyMatch } from "./quick-actions.ts";

export type ProjectSort = "activity" | "created" | "name";

export const PROJECT_SORTS: { id: ProjectSort; label: string }[] = [
  { id: "activity", label: "Dernière activité" },
  { id: "created", label: "Date de création" },
  { id: "name", label: "A à Z" },
];

/** When something last happened in the project: its latest thread, else its creation. */
export function lastActivity(project: Project, threads: Thread[]): number {
  let at = project.createdAt;
  for (const t of threads) if (t.projectId === project.id && t.updatedAt > at) at = t.updatedAt;
  return at;
}

/**
 * The user's projects (never « Discussions »), matching what is searched, sorted: the pinned
 * ones first, then the others with the archived ones last.
 */
export function projectList(
  projects: Project[],
  threads: Thread[],
  sort: ProjectSort,
  query: string,
): { pinned: Project[]; others: Project[] } {
  const q = query.trim();
  const at = new Map(projects.map((p) => [p.id, lastActivity(p, threads)]));
  const order = (a: Project, b: Project) =>
    sort === "name"
      ? a.name.localeCompare(b.name, "fr", { sensitivity: "base" })
      : sort === "created"
        ? b.createdAt - a.createdAt
        : at.get(b.id)! - at.get(a.id)!;
  const shown = projects
    .filter((p) => !isDiscussionsProject(p))
    .filter((p) => !q || fuzzyMatch(q, p.name))
    .sort(order);
  return {
    pinned: shown.filter((p) => p.pinned && !p.archived),
    others: [...shown.filter((p) => !p.pinned && !p.archived), ...shown.filter((p) => p.archived)],
  };
}
