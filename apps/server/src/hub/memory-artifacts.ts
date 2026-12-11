// Published artifacts and shared memory helpers extracted from Hub.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Artifact, ArtifactKind, Item, ServerMessage, Thread } from "@moonagentic/protocol";
import { artifactKind, listedPath } from "../artifacts.ts";
import { type Bots, MAIN_BOT } from "../bots.ts";
import type { AgentCatalog } from "../catalog.ts";
import { plainLabel } from "../labels.ts";
import type { ProjectLocks } from "../locks.ts";
import { type MemoryContext, wordsOf } from "../memory.ts";
import { type PageAsset, pageAssets } from "../page-assets.ts";
import {
  ArtifactRefused,
  fileSlug,
  listed,
  type PublishedArtifacts,
} from "../published-artifacts.ts";
import type { Store } from "../store.ts";
import { generatedFolders, insideAny, resolveThreadFile } from "../thread-files.ts";
import { ARCHIVED_PROJECTS } from "./helpers.ts";
import { generatedFileAllowed } from "./visibility.ts";

export interface MemoryAsk {
  threadId: string;
  text: string;
  replace: boolean;
  at: number;
}

export interface MemoryArtifactsHost {
  readonly store: Store;
  readonly catalog: AgentCatalog;
  readonly locks: ProjectLocks;
  readonly bots: Bots;
  readonly published: PublishedArtifacts;
  readonly homeDir: string;
  readonly removingProjects: Set<string>;
  readonly memoryAsks: Map<string, MemoryAsk>;
  readonly pendingPermissions: ReadonlyMap<string, unknown>;
  isDiscussions(projectId: string): boolean;
  lockedThread(threadId: string): boolean;
  requireThread(threadId: string): Thread;
  folderOf(projectId: string, threadId?: string): string;
  items(threadId: string): Item[];
  putItem(threadId: string, item: Item, hold?: boolean): void;
  broadcast(message: ServerMessage): void;
  confirmWithUser(
    threadId: string,
    title: string,
    signal?: AbortSignal,
    onAsk?: (itemId: string) => void,
  ): Promise<boolean>;
}

/**
 * The artifacts published by these threads, as listed, and the real paths of the files
 * they were published from, which the threads' branches then do not list a second time.
 */
export async function publishedOfThreads(
  published: PublishedArtifacts,
  threads: Thread[],
): Promise<{ artifacts: Artifact[]; from: Set<string> }> {
  const artifacts: Artifact[] = [];
  const from = new Set<string>();
  const threadSet = await published.threads();
  for (const thread of threads) {
    if (!threadSet.has(thread.id)) continue;
    for (const artifact of await published.list(thread.id)) {
      artifacts.push(listed(artifact, thread));
      for (const v of artifact.versions) if (v.from) from.add(listedPath(v.from));
    }
  }
  return { artifacts, from };
}

/**
 * `publish_artifact`: keeps a page the agent gave as text, or a page, an image or a PDF it
 * wrote in one of its thread's folders, and shows it as a card in the thread. Called again
 * with the id it gave, it keeps a new version.
 */
export async function publishArtifactForThread(
  host: MemoryArtifactsHost,
  threadId: string,
  input: { title: string; content?: string; path?: string; artifactId?: string },
): Promise<unknown> {
  const thread = host.requireThread(threadId);
  const title = plainLabel(input.title).slice(0, 120) || "Artefact";
  let kind: ArtifactKind;
  let ext: string;
  let name: string;
  let bytes: Buffer;
  let from: string | undefined;
  let assets: PageAsset[] = [];
  if (input.content !== undefined) {
    const svg = /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(input.content);
    kind = svg ? "image" : "html";
    ext = svg ? ".svg" : ".html";
    name = `${fileSlug(title)}${ext}`;
    bytes = Buffer.from(input.content, "utf8");
  } else {
    const folder = host.folderOf(thread.projectId, thread.id);
    const project = host.store.getProject(thread.projectId);
    const roots = [
      folder,
      ...(project ? [project.path] : []),
      ...(thread.workspace?.path ? [thread.workspace.path] : []),
    ];
    const generated = generatedFolders(host.homeDir);
    const found = await resolveThreadFile(input.path ?? "", folder, roots, generated);
    const foundKind = found && artifactKind(found.file);
    if (!found || !foundKind || !(await generatedFileAllowed(host, thread, found.file))) {
      throw new Error(
        "Ce fichier ne peut pas être publié : il n'existe pas, n'est pas une page HTML, une image ou un PDF, ou n'est pas dans ton dossier de travail.",
      );
    }
    kind = foundKind;
    ext = path.extname(found.file).toLowerCase();
    name = found.name;
    bytes = await readFile(found.file);
    from = found.file;
    // What a page loads beside it, kept with it; an image or a PDF loads nothing. Not from
    // a folder agents share between projects: what sits there may be another project's.
    if (kind === "html" && !(await insideAny(found.file, generated))) {
      assets = await pageAssets(found.file, path.dirname(found.file));
    }
  }
  let published;
  try {
    published = await host.published.publish({
      threadId: thread.id,
      id: input.artifactId,
      title,
      kind,
      ext,
      name,
      bytes,
      from,
      assets,
    });
  } catch (error) {
    if (error instanceof ArtifactRefused) throw new Error(error.message);
    throw error;
  }
  const { artifact, version } = published;
  host.putItem(thread.id, {
    id: `artifact:${randomUUID()}`,
    kind: "artifact",
    artifactId: artifact.id,
    title,
    artifactKind: kind,
    version: version.n,
    at: version.at,
  });
  return {
    artifact_id: artifact.id,
    version: version.n,
    kind,
    shown:
      "Publié : l'utilisateur voit une carte dans le fil et l'artefact dans « Artefacts ». Inutile de recopier son contenu dans ta réponse.",
  };
}

/** Builds the MemoryBook overview context filtered for active unlocked projects and Hermes profiles. */
export function buildMemoryContext(host: MemoryArtifactsHost): MemoryContext {
  const archived = new Set(host.store.getSetting<string[]>(ARCHIVED_PROJECTS, []));
  const projects = host.store
    .listProjects()
    .filter(
      (p) =>
        !archived.has(p.id) &&
        !host.locks.isLocked(p.id) &&
        !host.removingProjects.has(p.id) &&
        !host.isDiscussions(p.id),
    );
  const review = [...host.memoryAsks].flatMap(([itemId, ask]) => {
    const thread = host.store.getThread(ask.threadId);
    const project = thread && projects.find((p) => p.id === thread.projectId);
    if (!thread || !project || !host.pendingPermissions.has(itemId)) return [];
    return [
      {
        threadId: thread.id,
        itemId,
        threadTitle: thread.title,
        projectId: project.id,
        projectName: project.name,
        text: ask.text,
        replace: ask.replace,
        at: ask.at,
      },
    ];
  });
  const discussionsLocked = host.store
    .listProjects()
    .some((p) => host.isDiscussions(p.id) && host.locks.isLocked(p.id));
  const hermesThere =
    !discussionsLocked && !!host.catalog.list().find((a) => a.id === "hermes")?.available;
  const hermes = hermesThere
    ? host.bots
        .list()
        .filter((b) => !b.setup)
        .map((b) => ({
          profile: b.profile,
          name: b.name,
          botId: b.id,
          main: !!b.main,
          home: () => host.bots.home(b.profile),
        }))
    : [];
  // Include Hermes's default profile even before the user ever opens the Bots page.
  if (hermesThere && !hermes.some((h) => h.main)) {
    hermes.unshift({
      profile: "default",
      name: "Hermes",
      botId: MAIN_BOT,
      main: true,
      home: () => host.bots.home("default"),
    });
  }
  return {
    projects,
    threadTitle: (id) => host.store.getThread(id)?.title,
    threadHidden: (id) => host.lockedThread(id),
    review,
    hermes,
    claudeHome: process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(host.homeDir, ".claude"),
  };
}

/** Who writes a shared memory from a thread: its agent, and the user's last words there. */
export function buildMemoryAuthor(host: MemoryArtifactsHost, threadId: string) {
  const thread = host.store.getThread(threadId);
  const said = host
    .items(threadId)
    .toReversed()
    .find(
      (i): i is Extract<Item, { kind: "user" }> =>
        i.kind === "user" &&
        !i.byTeam &&
        (i.from === undefined || i.from === "hermes") &&
        !!i.text.trim(),
    );
  const agent = thread && host.catalog.list().find((a) => a.id === thread.agentId)?.name;
  return {
    by: thread?.kind === "coordinator" ? ("coordinator" as const) : ("thread" as const),
    threadId,
    ...(agent ? { agent } : {}),
    ...(said ? { words: { text: wordsOf(said.text), at: said.at } } : {}),
  };
}

/**
 * Asks the user before a thread outside full access writes the project's shared memory:
 * every later session of the project starts with what is written there. Same card and
 * list of requests as an agent's own.
 */
export function confirmMemoryWriteForThread(
  host: MemoryArtifactsHost,
  threadId: string,
  content: string,
  replace: boolean,
  signal?: AbortSignal,
): Promise<boolean> {
  // The words to be written, on one line, with nothing in them that is not seen.
  const flat = content
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const shown = [...flat];
  const preview = shown.length > 80 ? `${shown.slice(0, 79).join("").trimEnd()}…` : flat;
  let asked: string | undefined;
  const answer = host.confirmWithUser(
    threadId,
    !preview
      ? "Vider la mémoire du projet"
      : replace
        ? `Remplacer la mémoire du projet par : ${preview}`
        : `Ajouter à la mémoire du projet : ${preview}`,
    signal,
    (itemId) => {
      // Shown whole in Réglages › Mémoire, under « À revoir ».
      asked = itemId;
      host.memoryAsks.set(itemId, { threadId, text: flat, replace, at: Date.now() });
      if (!host.lockedThread(threadId)) host.broadcast({ type: "memoryChanged" });
    },
  );
  return answer.finally(() => {
    if (asked && host.memoryAsks.delete(asked) && !host.lockedThread(threadId)) {
      host.broadcast({ type: "memoryChanged" });
    }
  });
}
