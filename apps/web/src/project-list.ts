import { region } from "./i18n/locale.ts";
import { tr } from "./i18n/text.ts";
// The « Projets » page's list: what it shows, in what order. Pure, so it is easy to test.
import type { Project, Thread } from "@moonagentic/protocol";
import { isDiscussionsProject } from "./default-models.ts";
import { waitingCountsByProject } from "./project-threads.ts";
import { fuzzyMatch } from "./quick-actions.ts";

export type ProjectSort = "activity" | "created" | "name";

export const PROJECT_SORTS: { id: ProjectSort; label: string }[] = [
  {
    id: "activity",
    get label() {
      return tr("lastActive");
    },
  },
  {
    id: "created",
    get label() {
      return tr("creationDate");
    },
  },
  {
    id: "name",
    get label() {
      return tr("ascending");
    },
  },
];

/** One index for the entire grid. A resolved conversation still contributes to
 * activity, but never to the number of decisions awaiting the user. */
export function projectIndex(projects: readonly Project[], threads: readonly Thread[]) {
  const activity = new Map(projects.map((p) => [p.id, p.createdAt]));
  const live: Thread[] = [];
  for (const t of threads) {
    const { projectId, updatedAt } = t;
    const at = activity.get(projectId);
    if (at !== undefined && updatedAt > at) activity.set(projectId, updatedAt);
    if (!t.archived) live.push(t);
  }
  const waiting = waitingCountsByProject(live);
  return { activity, waiting };
}

/**
 * The user's projects (never « Discussions »), matching what is searched, sorted: the pinned
 * ones first, then the others with the archived ones last.
 */
export function projectList(
  projects: Project[],
  activity: ReadonlyMap<string, number>,
  sort: ProjectSort,
  query: string,
): { pinned: Project[]; others: Project[] } {
  const q = query.trim();
  const at = (p: Project) => activity.get(p.id) ?? p.createdAt;
  const order = (a: Project, b: Project) =>
    sort === "name"
      ? a.name.localeCompare(b.name, region(), { sensitivity: "base" })
      : sort === "created"
        ? b.createdAt - a.createdAt
        : at(b) - at(a);
  const shown = projects
    .filter((p) => !isDiscussionsProject(p))
    .filter((p) => !q || fuzzyMatch(q, p.name))
    .sort(order);
  return {
    pinned: shown.filter((p) => p.pinned && !p.archived),
    others: [...shown.filter((p) => !p.pinned && !p.archived), ...shown.filter((p) => p.archived)],
  };
}
