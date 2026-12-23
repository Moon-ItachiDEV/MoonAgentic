import { tr } from "./i18n/text.ts";
// « Artefacts »: how the list of pages, images and PDFs made by the agents is shown.
import type { Artifact, ArtifactKind, Project, Thread } from "@moonagentic/protocol";
import { fileSize } from "./file-tree.ts";
import { seenAgo } from "./remote.ts";

export type ArtifactFilter = "all" | ArtifactKind;

export const FILTERS: { id: ArtifactFilter; label: string }[] = [
  {
    id: "all",
    get label() {
      return tr("everything");
    },
  },
  {
    id: "html",
    get label() {
      return tr("pages");
    },
  },
  {
    id: "image",
    get label() {
      return tr("images");
    },
  },
  {
    id: "pdf",
    get label() {
      return tr("pdf");
    },
  },
];

export const KIND_LABEL: Record<ArtifactKind, string> = {
  get html() {
    return tr("htmlPage");
  },
  get image() {
    return tr("image");
  },
  get pdf() {
    return tr("pdf");
  },
};

/** The file's own name, without its folders. */
export const fileName = (file: string) => file.slice(file.lastIndexOf("/") + 1);

/** What an artifact is called: the name the agent gave it, else its file's. */
export const artifactName = (artifact: Artifact) => artifact.title ?? fileName(artifact.path);

/** One artifact among the others: a published one by its id, else by its file. */
export const artifactKey = (artifact: Artifact) =>
  `${artifact.threadId}:${artifact.id ?? artifact.path}`;

export const filtered = (artifacts: Artifact[], filter: ArtifactFilter) =>
  filter === "all" ? artifacts : artifacts.filter((a) => a.kind === filter);

/** How many there are of each kind, for the filters. */
export function counts(artifacts: Artifact[]): Record<ArtifactFilter, number> {
  const n: Record<ArtifactFilter, number> = { all: artifacts.length, html: 0, image: 0, pdf: 0 };
  for (const a of artifacts) n[a.kind] += 1;
  return n;
}

/** The line under its name: its thread, its project, when it was written and its size. */
export function artifactLine(artifact: Artifact, projects: Project[], now: number): string {
  const project = projects.find((p) => p.id === artifact.projectId)?.name;
  return [artifact.threadTitle, project, seenAgo(artifact.mtime, now), fileSize(artifact.size)]
    .filter(Boolean)
    .join(" · ");
}

/**
 * What changes when an agent may have written new files: the threads whose turn is under way.
 * The list is asked for again each time one of them ends.
 */
export const workingKey = (threads: Thread[]) =>
  threads
    .filter((t) => t.status === "running")
    .map((t) => t.id)
    .sort()
    .join(" ");

/** What the server is asked to delete: a published one by its id, a branch's file by its path. */
export const deleteItems = (artifacts: Artifact[]) =>
  artifacts.map((a) => ({
    threadId: a.threadId,
    path: a.path || a.id || "?",
    ...(a.id ? { artifactId: a.id } : {}),
  }));

/** What the confirmation says before artifacts are deleted. */
export function deleteQuestion(artifacts: Artifact[]): { title: string; text: string } {
  // A file of a thread's branch only leaves the list: the agent's work stays as it is.
  const kept = artifacts.filter((a) => !a.id).length;
  if (artifacts.length === 1) {
    const [one] = artifacts as [Artifact];
    return {
      title: tr("deleteArtifact"),
      text: kept ? tr("keepFile", artifactName(one)) : artifactName(one),
    };
  }
  return {
    title: tr("deleteArtifacts", artifacts.length),
    text: !kept ? "" : kept === 1 ? tr("keepOne") : tr("keepSeveral", kept),
  };
}

/** The selection's count, as the bar says it. */
export const pickedLabel = (n: number) =>
  n === 0 ? tr("select") : n === 1 ? tr("selectedOne") : tr("selectedCount", n);

/** The artifacts of one project, for the general page's sections. */
export interface ArtifactSection {
  projectId: string;
  name: string;
  project: Project | undefined;
  artifacts: Artifact[];
}

/**
 * The general page's sections, one per project, the one with the newest artifact first; each
 * keeps the list's order. Conversations outside any project are their own section.
 */
export function byProject(artifacts: Artifact[], projects: Project[]): ArtifactSection[] {
  const sections = new Map<string, ArtifactSection>();
  for (const a of artifacts) {
    let section = sections.get(a.projectId);
    if (!section) {
      const project = projects.find((p) => p.id === a.projectId);
      section = {
        projectId: a.projectId,
        name: project?.name ?? tr("removedProject"),
        project,
        artifacts: [],
      };
      sections.set(a.projectId, section);
    }
    section.artifacts.push(a);
  }
  const newest = (s: ArtifactSection) => Math.max(...s.artifacts.map((a) => a.mtime));
  return [...sections.values()].sort((a, b) => newest(b) - newest(a));
}
