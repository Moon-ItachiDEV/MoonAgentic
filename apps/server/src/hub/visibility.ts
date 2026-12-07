// Project `/lock` visibility filtering, request gating, and path-isolation guards.
import { existsSync } from "node:fs";
import {
  MEMORY_GLOBAL,
  mcpReaches,
  type ClientMessage,
  type MemoryEntry,
  type Project,
  type ServerMessage,
} from "@moonagentic/protocol";
import type { AgentCatalog } from "../catalog.ts";
import { gitCommonDir, gitRootCommonDir, isSameOrInside, pathsOverlap } from "../git.ts";
import type { ProjectLocks } from "../locks.ts";
import type { Planner } from "../planner.ts";
import type { SkillRuns } from "../skills.ts";
import type { Store } from "../store.ts";
import { hermesActionShown } from "../widget.ts";
import { LOCKED_PROJECT } from "./helpers.ts";

export interface VisibilityHost {
  readonly store: Store;
  readonly locks: ProjectLocks;
  readonly catalog: AgentCatalog;
  readonly skillRuns: SkillRuns;
  readonly planner: Planner;
  readonly dataDir: string | undefined;
  readonly worktreesDir: string;
  isDiscussions(projectId: string): boolean;
  lockedThread(threadId: string): boolean;
}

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
  switch (message.type) {
    case "snapshot": {
      const s = message.snapshot;
      return {
        ...message,
        snapshot: {
          ...s,
          threads: s.threads.filter((t) => !locked(t.projectId)),
          requests: s.requests.filter((r) => free(r.threadId)),
          questions: s.questions.filter((q) => free(q.threadId)),
          ...(s.planner ? { planner: s.planner.filter((t) => !locked(t.projectId)) } : {}),
        },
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
    case "projectSetup":
      return locked(message.projectId) ? null : message;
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
      const groups = message.memory.groups
        .filter((g) => !g.projectId || !locked(g.projectId))
        .map((g) => ({
          ...g,
          entries: g.entries
            .filter((e) => e.scope === MEMORY_GLOBAL || !locked(e.scope))
            .map(scrubEntry),
        }))
        .filter((g) => g.entries.length > 0);
      const review = message.memory.review.filter((r) => !locked(r.projectId) && free(r.threadId));
      const scopes = message.memory.scopes.filter((s) => s.id === MEMORY_GLOBAL || !locked(s.id));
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
  }
  if (message.type === "memory.forget") {
    const [source, target] = message.entryId.split(":");
    if ((source === "moon" || source === "claude") && target && target !== MEMORY_GLOBAL) {
      projects.push(target);
    }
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
  if (message.type === "mcp.setScope") {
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
    // A server named for a locked project stays guarded like it (see below): it may leave or
    // reach open projects, but neither goes to every project nor changes its roles; and one
    // for locked projects alone is theirs, out of the others' reach.
    if (current.projectIds?.some((p) => locked.includes(p))) {
      const others = current.projectIds.filter((p) => !locked.includes(p));
      if (!message.projectIds || !others.length || message.allRoles !== !!current.allRoles) {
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
