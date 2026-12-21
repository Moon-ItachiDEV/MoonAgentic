// Project `/lock` visibility filtering, request gating, and path-isolation guards.
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import path from "node:path";
import {
  MEMORY_GLOBAL,
  mcpReaches,
  type ClientMessage,
  type CoordinatorSettings,
  type McpServerInfo,
  type MemoryEntry,
  type Project,
  type ServerMessage,
  type Thread,
} from "@moonagentic/protocol";
import type { Bots } from "../bots.ts";
import type { AgentCatalog } from "../catalog.ts";
import { gitCommonDir, gitRootCommonDir, isSameOrInside, pathsOverlap, samePath } from "../git.ts";
import type { ProjectLocks } from "../locks.ts";
import type { Planner } from "../planner.ts";
import type { PublishedArtifacts } from "../published-artifacts.ts";
import type { SkillRuns } from "../skills.ts";
import type { Store } from "../store.ts";
import { generatedFolders, insideAny, refPath } from "../thread-files.ts";
import { hermesActionShown } from "../widget.ts";
import { LOCKED_PROJECT } from "./helpers.ts";

export interface VisibilityHost {
  readonly store: Store;
  readonly locks: ProjectLocks;
  readonly catalog: AgentCatalog;
  readonly skillRuns: SkillRuns;
  readonly planner: Planner;
  readonly bots: Bots;
  readonly dataDir: string | undefined;
  readonly worktreesDir: string;
  isDiscussions(projectId: string): boolean;
  lockedThread(threadId: string): boolean;
}

export interface GeneratedFileHost {
  readonly store: Store;
  readonly locks: ProjectLocks;
  readonly published: PublishedArtifacts;
  readonly homeDir: string;
}

const filterMcpServers = (
  servers: McpServerInfo[],
  locked: (projectId: string) => boolean,
): McpServerInfo[] =>
  servers.filter((s) => !(s.projectIds?.length && s.projectIds.every((p) => locked(p))));

const filterCoordinatorSettings = (
  settings: CoordinatorSettings,
  locked: (projectId: string) => boolean,
): CoordinatorSettings => {
  if (!settings.projectRoutes) return settings;
  const kept = Object.fromEntries(
    Object.entries(settings.projectRoutes).filter(([projectId]) => !locked(projectId)),
  );
  const { projectRoutes: _dropped, ...rest } = settings;
  return Object.keys(kept).length ? { ...rest, projectRoutes: kept } : rest;
};

/**
 * What a window may see of a message while projects are locked: nothing of a locked
 * project's threads, timelines, requests, files or search hits. Null when
 * nothing of it is left.
 */
export function filterServerMessage(
  host: VisibilityHost,
  message: ServerMessage,
): ServerMessage | null {
  if (!host.locks.any()) return message;
  const locked = (projectId: string) => host.locks.isLocked(projectId);
  const free = (threadId: string) => !host.lockedThread(threadId);
  const discussionsLocked = () =>
    host.store.listProjects().some((p) => host.isDiscussions(p.id) && locked(p.id));
  const botLocked = (botId: string) => {
    if (discussionsLocked()) return true;
    const bot = host.bots.get(botId);
    return !!bot && !free(bot.threadId);
  };
  switch (message.type) {
    case "snapshot": {
      const s = message.snapshot;
      const botsHidden = discussionsLocked();
      const visibleBots = s.bots?.filter((b) => !botsHidden && free(b.threadId));
      return {
        ...message,
        snapshot: {
          ...s,
          coordinator: filterCoordinatorSettings(s.coordinator, locked),
          mcpServers: filterMcpServers(s.mcpServers, locked),
          threads: s.threads.filter((t) => !locked(t.projectId)),
          requests: s.requests.filter((r) => free(r.threadId)),
          questions: s.questions.filter((q) => free(q.threadId)),
          ...(s.bots ? { bots: visibleBots ?? [] } : {}),
          ...(s.planner ? { planner: s.planner.filter((t) => !locked(t.projectId)) } : {}),
        },
      };
    }
    case "coordinatorSettings":
      return {
        ...message,
        settings: filterCoordinatorSettings(message.settings, locked),
      };
    case "mcpServers":
      return { ...message, servers: filterMcpServers(message.servers, locked) };
    case "bots": {
      const botsHidden = discussionsLocked();
      return {
        ...message,
        bots: botsHidden ? [] : message.bots.filter((b) => free(b.threadId)),
      };
    }
    case "botRoutines":
    case "botRoutinesChanged":
    case "botFiles":
    case "botFile":
    case "botSettings":
      return botLocked(message.botId) ? null : message;
    case "botTemplates":
      return discussionsLocked() ? null : message;
    case "localClones": {
      const lockedProjects = host.store.listProjects().filter((p) => locked(p.id));
      return {
        ...message,
        clones: message.clones.filter(
          (c) =>
            (!c.projectId || !locked(c.projectId)) &&
            !lockedProjects.some((p) => pathsOverlap(c.path, p.path)),
        ),
      };
    }
    case "planner":
      return { ...message, tasks: message.tasks.filter((t) => !locked(t.projectId)) };
    case "thread":
      return locked(message.thread.projectId) ? null : message;
    case "requests":
      return { ...message, requests: message.requests.filter((r) => free(r.threadId)) };
    case "questions":
      return { ...message, questions: message.questions.filter((q) => free(q.threadId)) };
    case "artifacts":
      return { ...message, artifacts: message.artifacts.filter((a) => !locked(a.projectId)) };
    case "searched":
      return { ...message, hits: message.hits.filter((h) => free(h.threadId)) };
    case "itemRevisions":
    case "profilePreview":
    case "projectSetup":
      return locked(message.projectId) ? null : message;
    case "skillComparison":
      return message.projectId && locked(message.projectId) ? null : message;
    case "skills":
      return {
        ...message,
        skills: message.skills.filter((s) => !s.projectId || !locked(s.projectId)),
        ...(message.runs
          ? { runs: message.runs.filter((r) => !r.projectId || !locked(r.projectId)) }
          : {}),
      };
    case "projectBranches":
    case "branchesDeleted":
      return locked(message.projectId) ? null : message;
    case "skillRun": {
      const projectId = message.started?.projectId ?? host.skillRuns.projectIdOf(message.runId);
      return projectId && locked(projectId) ? null : message;
    }
    case "hermes": {
      // Its last actions name their project and, often, a thread's title.
      const projects = host.store.listProjects();
      const log = message.hermes.log.filter((a) => hermesActionShown(a, projects, locked));
      return { ...message, hermes: { ...message.hermes, log } };
    }
    case "memory": {
      const scrubEntry = (e: MemoryEntry): MemoryEntry => {
        const { usedIn: origUsed, lastUsed: origLast, learned: origLearned, ...rest } = e;
        const visibleUsed = origUsed?.filter((u) => free(u.threadId));
        const lastUsed = origUsed?.length ? visibleUsed?.[0]?.at : origLast;
        const hiddenOrigin = !!origLearned?.threadId && !free(origLearned.threadId);
        const learned =
          origLearned && hiddenOrigin
            ? {
                by: origLearned.by,
                ...(origLearned.at !== undefined ? { at: origLearned.at } : {}),
                ...(origLearned.agent !== undefined ? { agent: origLearned.agent } : {}),
              }
            : origLearned;
        return {
          ...rest,
          ...(learned ? { learned } : {}),
          ...(lastUsed !== undefined ? { lastUsed } : {}),
          ...(visibleUsed?.length ? { usedIn: visibleUsed } : {}),
        };
      };
      const botsHidden = discussionsLocked();
      const groups = message.memory.groups
        .filter(
          (g) => (!g.projectId || !locked(g.projectId)) && (!botsHidden || g.kind !== "hermes"),
        )
        .map((g) => ({
          ...g,
          entries: g.entries
            .filter(
              (e) =>
                (e.scope === MEMORY_GLOBAL || !locked(e.scope)) &&
                (!botsHidden || e.source !== "hermes"),
            )
            .map(scrubEntry),
        }))
        .filter((g) => g.entries.length > 0);
      const review = message.memory.review.filter((r) => !locked(r.projectId) && free(r.threadId));
      const scopes = message.memory.scopes.filter(
        (s) =>
          (s.id === MEMORY_GLOBAL || !locked(s.id)) && (!botsHidden || !s.id.startsWith("hermes:")),
      );
      return { ...message, memory: { groups, review, scopes } };
    }
    case "usage": {
      const hidden = host.locks.lockedProjects();
      if (!hidden.length) return message;
      const rows = message.rows.filter((r) => !locked(r.projectId) && free(r.threadId));
      const first = host.store.firstUsageAt(hidden);
      return {
        type: "usage",
        requestId: message.requestId,
        rows,
        ...(first !== undefined ? { since: first } : {}),
      };
    }
    default:
      // Whatever names a thread: its timeline, its review, its files, its pull request.
      return "threadId" in message && typeof message.threadId === "string"
        ? free(message.threadId)
          ? message
          : null
        : message;
  }
}

/** The projects a message names at its top level: by id, by thread or by skill run. */
export function projectsNamedInMessage(
  host: VisibilityHost,
  message: ClientMessage,
): (string | undefined)[] {
  const projects: (string | undefined)[] = [];
  const discussionsId = () => host.store.listProjects().find((p) => host.isDiscussions(p.id))?.id;
  if ("projectId" in message && typeof message.projectId === "string") {
    projects.push(message.projectId);
  }
  if ("threadId" in message && typeof message.threadId === "string") {
    projects.push(host.store.projectOfThread(message.threadId));
  }
  if ("runId" in message && typeof message.runId === "string") {
    projects.push(host.skillRuns.projectIdOf(message.runId));
  }
  if (message.type === "skills.move" && message.to) {
    projects.push(message.to);
  }
  if (message.type === "mcp.add" && message.server.projectIds) {
    projects.push(...message.server.projectIds);
  }
  if (message.type === "mcp.tools") {
    const server = host.catalog.mcpServerInfos().find((s) => s.id === message.id);
    projects.push(...(server?.projectIds ?? []));
  }
  if (message.type === "memory.remember" && message.scope !== MEMORY_GLOBAL) {
    projects.push(message.scope);
  }
  if (message.type === "memory.move") {
    if (message.scope !== MEMORY_GLOBAL) projects.push(message.scope);
    const [source, from] = message.entryId.split(":");
    if (source === "moon" && from && from !== MEMORY_GLOBAL) projects.push(from);
    if (source === "hermes") projects.push(discussionsId());
  }
  if (message.type === "memory.forget") {
    const [source, target] = message.entryId.split(":");
    if ((source === "moon" || source === "claude") && target && target !== MEMORY_GLOBAL) {
      projects.push(target);
    }
    if (source === "hermes") projects.push(discussionsId());
  }
  if (message.type === "planner.add" && message.after) {
    projects.push(host.planner.get(message.after)?.projectId);
  }
  if (
    message.type === "planner.update" ||
    message.type === "planner.run" ||
    message.type === "planner.delete"
  ) {
    projects.push(host.planner.get(message.id)?.projectId);
    if (message.type === "planner.update" && message.after) {
      projects.push(host.planner.get(message.after)?.projectId);
    }
  }
  if (message.type === "artifacts.delete") {
    for (const item of message.items) {
      projects.push(host.store.projectOfThread(item.threadId));
    }
  }
  if ("botId" in message && typeof message.botId === "string") {
    const bot = host.bots.get(message.botId);
    projects.push(bot ? host.store.projectOfThread(bot.threadId) : discussionsId());
  }
  if (
    message.type === "bots.open" ||
    message.type === "bot.create" ||
    message.type === "bot.templates" ||
    message.type === "bot.templateDelete"
  ) {
    projects.push(discussionsId());
  }
  return projects;
}

/**
 * Refuses whatever touches a locked project, but the code that opens it. True when the
 * message is to be left without a word: a window opening again, after a reconnection, a
 * thread it showed before the lock.
 */
export function refuseLockedMessage(host: VisibilityHost, message: ClientMessage): boolean {
  if (!host.locks.any() || message.type.startsWith("lock.")) return false;
  if (message.type === "ping" || message.type === "thread.leave") return false;
  if (message.type === "thread.open") return host.lockedThread(message.threadId);
  const lockedError = () => {
    throw new Error(LOCKED_PROJECT);
  };
  if (message.type === "mcp.add") {
    if (message.server.projectIds?.some((p) => host.locks.isLocked(p))) lockedError();
    return false;
  }
  if (message.type === "mcp.setScope" || message.type === "mcp.applyScope") {
    const current = host.catalog.mcpServerInfos().find((s) => s.id === message.id);
    if (!current) return false;
    const locked = host.locks.lockedProjects();
    const next = message.projectIds
      ? { projectIds: message.projectIds }
      : { exceptProjectIds: message.exceptProjectIds };
    // A locked project never loses a server, and gains one only as every project does.
    const loses = (p: string) => mcpReaches(current, p) && !mcpReaches(next, p);
    const named = (p: string) => !mcpReaches(current, p) && !!next.projectIds?.includes(p);
    if (locked.some((p) => loses(p) || named(p))) lockedError();
    const sameAgents = (a: string[] | undefined, b: string[] | null) =>
      a === undefined
        ? b === null
        : b !== null &&
          a.length === b.length &&
          JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
    // Any server reaching a locked project stays guarded: neither its roles nor its agents
    // may change behind the lock, regardless of whether it uses projectIds or exclusions.
    if (locked.some((p) => mcpReaches(current, p))) {
      if (message.type === "mcp.applyScope" && !sameAgents(current.agentIds, message.agentIds))
        lockedError();
      if (message.allRoles !== !!current.allRoles) lockedError();
    }
    // A server named for a locked project also may neither widen to every project nor drop its
    // remaining locked reach while open projects leave.
    if (current.projectIds?.some((p) => locked.includes(p))) {
      const others = current.projectIds.filter((p) => !locked.includes(p));
      if (!message.projectIds || !others.length) {
        lockedError();
      }
    }
    return false;
  }
  if (
    message.type === "mcp.setEnabled" ||
    message.type === "mcp.remove" ||
    message.type === "mcp.setAgents" ||
    message.type === "mcp.tools"
  ) {
    const current = host.catalog.mcpServerInfos().find((s) => s.id === message.id);
    if (current?.projectIds?.some((p) => host.locks.isLocked(p))) lockedError();
    return false;
  }
  if (projectsNamedInMessage(host, message).some((p) => host.locks.isLocked(p))) lockedError();
  return false;
}

/**
 * Projects that share a folder or git repository with `projectId`, so locking one locks
 * them together and never leaves an unlocked sibling looking into the same workspace.
 */
export function lockedTogetherIds(host: VisibilityHost, projectId: string): string[] {
  const projects = host.store.listProjects();
  const repositories = new Map<string, { any?: string; root?: string }>();
  const repository = (p: Project) => {
    let known = repositories.get(p.id);
    if (!known) {
      known = existsSync(p.path)
        ? { any: gitCommonDir(p.path), root: gitRootCommonDir(p.path) }
        : {};
      repositories.set(p.id, known);
    }
    return known;
  };
  const linked = (a: Project, b: Project) => {
    if (pathsOverlap(a.path, b.path)) return true;
    const [ra, rb] = [repository(a), repository(b)];
    return (!!ra.root && ra.root === rb.any) || (!!rb.root && rb.root === ra.any);
  };
  const group = projects.filter((p) => p.id === projectId);
  for (let i = 0; i < group.length; i++) {
    for (const other of projects) {
      if (!group.includes(other) && !host.isDiscussions(other.id) && linked(group[i]!, other)) {
        group.push(other);
      }
    }
  }
  return group.length ? group.map((p) => p.id) : [projectId];
}

/**
 * Refuses folders that would expose MoonAgentic's own internal data (`dataDir` / worktrees)
 * or bypass `/lock` via a parent folder, subfolder, symlink, or shared git repository.
 */
export function assertProjectPathAllowed(host: VisibilityHost, resolved: string): void {
  if (host.dataDir && pathsOverlap(resolved, host.dataDir)) {
    throw new Error(
      "Ce dossier contient les données internes de MoonAgentic et ne peut pas être ouvert comme projet.",
    );
  }
  if (isSameOrInside(resolved, host.worktreesDir)) {
    throw new Error("Ce dossier appartient à MoonAgentic et ne peut pas être ouvert comme projet.");
  }
  if (!host.locks.any()) return;
  let targetCommonDir: string | undefined | null = null;
  for (const p of host.store.listProjects()) {
    if (!host.locks.isLocked(p.id)) continue;
    if (pathsOverlap(resolved, p.path)) {
      throw new Error("Ce dossier chevauche un projet verrouillé : saisis le code pour l'ouvrir.");
    }
    // Only compare git repositories when the locked project is the root of its own repo,
    // not when it merely sits inside a git-tracked parent (such as a versioned home folder).
    // The target's repository is asked once, and a folder outside git skips the rest.
    if (targetCommonDir === null) {
      targetCommonDir = existsSync(resolved) ? gitCommonDir(resolved) : undefined;
    }
    if (targetCommonDir && existsSync(p.path) && gitRootCommonDir(p.path) === targetCommonDir) {
      throw new Error(
        "Ce dossier partage son dépôt git avec un projet verrouillé : saisis le code pour l'ouvrir.",
      );
    }
  }
}

/**
 * Checks whether `foundFile` inside the agent-shared `generatedFolders` may be served or
 * published from `thread` while any project is locked. Files inside the thread's own folders
 * always pass. Inside shared generated folders while `/lock` is active, any file owned by or
 * referenced in a locked thread is blocked, and only files positively owned by `thread` (its
 * ACP session folder, structured tool image outputs, or already published by it) may pass.
 */
export async function generatedFileAllowed(
  host: GeneratedFileHost,
  thread: Thread,
  foundFile: string,
): Promise<boolean> {
  if (!host.locks.any()) return true;
  const generated = generatedFolders(host.homeDir);
  if (!(await insideAny(foundFile, generated))) return true;

  const generatedRoots = (
    await Promise.all(
      generated.map(async (dir) => {
        try {
          return await realpath(dir);
        } catch {
          return undefined;
        }
      }),
    )
  ).filter((d): d is string => !!d);

  const fileInSessionDir = (sessionId: string | null): boolean =>
    !!sessionId &&
    sessionId !== "." &&
    sessionId !== ".." &&
    !/[\\/]/.test(sessionId) &&
    generatedRoots.some((root) => isSameOrInside(foundFile, path.join(root, sessionId)));

  const base = path.basename(foundFile);
  const lockedThreads = host.store.listThreads().filter((t) => host.locks.isLocked(t.projectId));

  // 1. Refuse anything belonging to any locked thread (session dir, published source, or any ref).
  const publishedThreads = await host.published.threads();
  for (const lockedThread of lockedThreads) {
    if (host.store.getAllSessionIds(lockedThread.id).some(fileInSessionDir)) return false;
    if (host.store.referencesFile(lockedThread.id, base)) return false;
    if (publishedThreads.has(lockedThread.id)) {
      const list = await host.published.list(lockedThread.id);
      if (list.some((a) => a.versions.some((v) => !!v.from && samePath(v.from, foundFile)))) {
        return false;
      }
    }
  }

  // 2. Allow only files positively owned by `thread`: its own ACP session folder(s), a structured
  // image output from one of its tools, or a source it already published. Never trust mtime or
  // free-form answer/user text while another project is locked.
  if (host.store.getAllSessionIds(thread.id).some(fileInSessionDir)) return true;
  for (const rawRef of host.store.toolImageRefs(thread.id, base)) {
    const parsed = refPath(rawRef);
    if (!parsed) continue;
    if (!path.isAbsolute(parsed)) {
      if (path.basename(parsed) === base) return true;
      continue;
    }
    if (samePath(parsed, foundFile)) return true;
    try {
      if (samePath(await realpath(parsed), foundFile)) return true;
    } catch {
      // ignore missing/unresolvable ref
    }
  }
  if (publishedThreads.has(thread.id)) {
    const list = await host.published.list(thread.id);
    if (list.some((a) => a.versions.some((v) => !!v.from && samePath(v.from, foundFile)))) {
      return true;
    }
  }
  return false;
}
