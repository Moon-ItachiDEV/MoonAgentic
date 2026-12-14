// ClientMessage handlers for projects, workspaces, git/GitHub, local files, and artifacts.
import { relayReading } from "./reading.ts";
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Artifact, ClientMessage, ProjectQuotaRules } from "@moonagentic/protocol";
import { artifactUrl, findArtifacts, listedPath } from "../artifacts.ts";
import { deleteMergedBranches, projectBranches } from "../branches.ts";
import { listFiles, resolveInside, searchFiles } from "../files.ts";
import { samePath } from "../git.ts";
import { cloneGithubRepo, githubRepos, githubStatus, parseGithubRepo } from "../github.ts";
import { githubAccount } from "../github-account.ts";
import { findClones } from "../local-clones.ts";
import {
  projectProfile,
  linkClaude,
  readSetup,
  removeCommand,
  removeSkill,
  saveCommand,
  saveRules,
  saveSkill,
} from "../project-setup.ts";
import { describe } from "../session.ts";
import { generatedFolders, resolveThreadFile } from "../thread-files.ts";
import { listedWorktreeFile, readWorktreeFile, worktreeFiles } from "../workspace.ts";
import type { DispatchHost } from "./dispatch.ts";
import { generatedFileAllowed } from "./visibility.ts";
import {
  ARCHIVED_PROJECTS,
  ARTIFACT_LIBRARIES,
  AUTO_REVIEW_PROJECTS,
  HIDDEN_ARTIFACTS,
  KEEP_MERGED_BRANCHES,
  MAX_HIDDEN_ARTIFACTS,
  memberOf,
  NO_AUTO_PULL,
  PINNED_PROJECTS,
  PROJECT_LOOKS,
  PROJECT_QUOTA,
  type Client,
  type ProjectLook,
} from "./helpers.ts";

export type ProjectClientMessage = Extract<
  ClientMessage,
  {
    type:
      | "project.create"
      | "project.discussions"
      | "project.clone"
      | "github.status"
      | "github.login"
      | "github.loginCancel"
      | "github.logout"
      | "local.clones"
      | "workspace.pr"
      | "workspace.mergePr"
      | "github.pr"
      | "workspace.prRemarks"
      | "workspace.settleRemark"
      | "workspace.sendRemarks"
      | "github.repos"
      | "project.markRead"
      | "project.rename"
      | "project.setPinned"
      | "project.setArchived"
      | "project.reorder"
      | "project.setDeleteMerged"
      | "project.setAutoPull"
      | "project.setAutoReview"
      | "project.setPaused"
      | "project.quotaPreview"
      | "project.controlActivity"
      | "project.delivery"
      | "project.profile"
      | "project.setQuotaRules"
      | "project.setLook"
      | "project.setup"
      | "project.saveRules"
      | "project.saveMemory"
      | "project.linkClaude"
      | "project.saveCommand"
      | "project.removeCommand"
      | "project.saveSkill"
      | "project.removeSkill"
      | "artifacts.list"
      | "artifacts.delete"
      | "artifacts.setLibraries"
      | "reading.share"
      | "reading.list"
      | "reading.resume"
      | "artifacts.open"
      | "file.open"
      | "project.branches"
      | "project.deleteBranches"
      | "project.remove"
      | "discussions.setModel"
      | "files.search"
      | "workspace.review"
      | "workspace.rejectFile"
      | "workspace.forecast"
      | "workspace.files"
      | "workspace.readFile"
      | "workspace.sync"
      | "workspace.ship";
  }
>;

export async function handleProjectMessage(
  host: DispatchHost,
  client: Client,
  message: ProjectClientMessage,
): Promise<void> {
  switch (message.type) {
    case "project.create": {
      const id = host.createProject(message.name, message.path);
      client.send({ type: "created", requestId: message.requestId, id });
      return;
    }
    case "project.discussions": {
      const id = host.discussionsProject();
      client.send({ type: "created", requestId: message.requestId, id });
      return;
    }
    case "project.clone": {
      // A project already cloned from this repository opens instead of a second copy.
      const wanted = parseGithubRepo(message.repo);
      const twin =
        wanted &&
        (await findClones([], host.store.listProjects())).find(
          (c) => c.repo?.toLowerCase() === `${wanted.owner}/${wanted.name}`.toLowerCase(),
        );
      if (twin?.projectId) {
        if (host.locks.isLocked(twin.projectId)) {
          throw new Error("Ce projet est verrouillé : saisis le code pour l'ouvrir.");
        }
        client.send({ type: "created", requestId: message.requestId, id: twin.projectId });
        return;
      }
      const folderName = message.name?.trim() || wanted?.name || "";
      if (folderName && !/[\\/]/.test(folderName) && folderName !== "." && folderName !== "..") {
        const parent = path.resolve(message.parent.replace(/^~(?=$|[\\/])/, os.homedir()));
        host.assertProjectPathAllowed(path.join(parent, folderName));
      }
      const { dest, name, existing } = await cloneGithubRepo(message);
      const known = existing
        ? host.store.listProjects().find((p) => {
            try {
              return samePath(p.path, dest);
            } catch {
              return false; // a project whose folder is gone
            }
          })
        : undefined;
      if (known && host.locks.isLocked(known.id)) {
        throw new Error("Ce projet est verrouillé : saisis le code pour l'ouvrir.");
      }
      const id = known?.id ?? host.createProject(name, dest);
      client.send({ type: "created", requestId: message.requestId, id });
      return;
    }
    case "github.status":
      client.send({ type: "github", requestId: message.requestId, status: await githubStatus() });
      return;
    case "github.login": {
      const account = githubAccount();
      if (!account) throw new Error("La connexion GitHub n'est pas disponible ici.");
      const device = await account.startLogin();
      client.send({ type: "githubDevice", requestId: message.requestId, device });
      return;
    }
    case "github.loginCancel":
      githubAccount()?.cancelLogin();
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "github.logout":
      await githubAccount()?.logout();
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "local.clones":
      client.send({
        type: "localClones",
        requestId: message.requestId,
        ...(await host.localClones()),
      });
      return;
    case "workspace.pr":
    case "workspace.mergePr":
    case "github.pr": {
      // Whoever asked waits for this reply, so a failure is sent to it rather than thrown.
      const asked =
        message.type === "workspace.pr"
          ? host.pullRequest(message.threadId)
          : message.type === "workspace.mergePr"
            ? host.mergePullRequest(
                message.threadId,
                message.number,
                message.head,
                message.allowUntested,
              )
            : host.pullRequestAt(message.url);
      client.send(
        await asked.then(
          (pr) => ({ type: "pullRequest", requestId: message.requestId, ...(pr ? { pr } : {}) }),
          (error: unknown) => ({
            type: "pullRequest",
            requestId: message.requestId,
            error: describe(error),
          }),
        ),
      );
      return;
    }
    case "workspace.prRemarks": {
      const reply = await host.pullRequestRemarks(message.threadId).then(
        (found) => ({
          type: "prRemarks" as const,
          requestId: message.requestId,
          remarks: found?.remarks ?? [],
          ...(found ? { number: found.pr.number } : {}),
        }),
        (error: unknown) => ({
          type: "prRemarks" as const,
          requestId: message.requestId,
          remarks: [],
          error: describe(error),
        }),
      );
      client.send(reply);
      return;
    }
    case "workspace.settleRemark": {
      const reply = await host.settleRemark(message.threadId, message.id).then(
        (found) => ({
          type: "prRemarks" as const,
          requestId: message.requestId,
          remarks: found?.remarks ?? [],
          ...(found ? { number: found.pr.number } : {}),
        }),
        (error: unknown) => ({
          type: "prRemarks" as const,
          requestId: message.requestId,
          remarks: [],
          error: describe(error),
        }),
      );
      client.send(reply);
      return;
    }
    case "workspace.sendRemarks":
      await host.sendRemarks(message.threadId, message.ids);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "github.repos":
      client.send({
        type: "githubRepos",
        requestId: message.requestId,
        repos: await githubRepos(),
      });
      return;
    case "project.markRead":
      for (const t of host.store.listThreads()) {
        if (t.projectId === message.projectId && !t.bot && t.unread) {
          host.updateThread(t.id, { unread: false });
        }
      }
      return;
    case "project.rename": {
      if (!host.store.getProject(message.projectId)) throw new Error("Ce projet n'existe plus.");
      if (host.isDiscussions(message.projectId)) throw new Error("Discussions ne se renomme pas.");
      host.store.renameProject(message.projectId, message.name);
      const project = host.store.getProject(message.projectId)!;
      host.broadcast({ type: "project", project: host.withGit(project) });
      return;
    }
    case "project.setPinned": {
      const project = host.store.getProject(message.projectId);
      if (!project) throw new Error("Ce projet n'existe plus.");
      const others = host.store
        .getSetting<string[]>(PINNED_PROJECTS, [])
        // Projects removed since are dropped on the way.
        .filter((p) => p !== project.id && host.store.getProject(p));
      const nextPinned = message.pinned ? [...others, project.id] : others;
      host.store.setSetting(PINNED_PROJECTS, nextPinned);
      host.broadcast({ type: "project", project: host.withGit(project) });
      // When a manual order is active, pinning a project moves it into the top pinned group.
      const currentOrder = host.projectOrder();
      if (message.pinned && currentOrder.length) {
        const pinnedIds = new Set(nextPinned);
        const without = currentOrder.filter((id) => id !== project.id);
        let insertAt = 0;
        while (insertAt < without.length && pinnedIds.has(without[insertAt]!)) insertAt += 1;
        host.reorderProjects([
          ...without.slice(0, insertAt),
          project.id,
          ...without.slice(insertAt),
        ]);
      }
      return;
    }
    case "project.setArchived": {
      const project = host.store.getProject(message.projectId);
      if (!project) throw new Error("Ce projet n'existe plus.");
      if (host.isDiscussions(project.id)) throw new Error("Discussions ne s'archive pas.");
      const others = host.store
        .getSetting<string[]>(ARCHIVED_PROJECTS, [])
        .filter((p) => p !== project.id && host.store.getProject(p));
      host.store.setSetting(ARCHIVED_PROJECTS, message.archived ? [...others, project.id] : others);
      host.broadcast({ type: "project", project: host.withGit(project) });
      return;
    }
    case "project.reorder":
      host.reorderProjects(message.order);
      return;
    case "project.setDeleteMerged": {
      const project = host.store.getProject(message.projectId);
      if (!project) throw new Error("Ce projet n'existe plus.");
      const others = host.store
        .getSetting<string[]>(KEEP_MERGED_BRANCHES, [])
        .filter((p) => p !== project.id && host.store.getProject(p));
      host.store.setSetting(KEEP_MERGED_BRANCHES, message.on ? others : [...others, project.id]);
      host.broadcast({ type: "project", project: host.withGit(project) });
      return;
    }
    case "project.setAutoPull": {
      const project = host.store.getProject(message.projectId);
      if (!project) throw new Error("Ce projet n'existe plus.");
      const others = host.store
        .getSetting<string[]>(NO_AUTO_PULL, [])
        .filter((p) => p !== project.id && host.store.getProject(p));
      host.store.setSetting(NO_AUTO_PULL, message.on ? others : [...others, project.id]);
      host.broadcast({ type: "project", project: host.withGit(project) });
      return;
    }
    case "project.setAutoReview": {
      const project = host.store.getProject(message.projectId);
      if (!project) throw new Error("Ce projet n'existe plus.");
      const others = host.store
        .getSetting<string[]>(AUTO_REVIEW_PROJECTS, [])
        .filter((p) => p !== project.id && host.store.getProject(p));
      host.store.setSetting(AUTO_REVIEW_PROJECTS, message.on ? [...others, project.id] : others);
      host.broadcast({ type: "project", project: host.withGit(project) });
      if (message.on) host.triggerAutoReviewWatch();
      return;
    }
    case "project.setPaused": {
      const project = host.store.getProject(message.projectId);
      if (!project) throw new Error("Ce projet n'existe plus.");
      await host.setPaused(project, message.paused);
      return;
    }
    case "project.quotaPreview": {
      const at = Date.now();
      if (!host.store.getProject(message.projectId)) throw new Error("Projet introuvable.");
      const lines = host.quotaPreview(message.projectId, at, message.threadId, message.unknown);
      client.send({ type: "quotaPreview", requestId: message.requestId, at, lines });
      return;
    }
    case "project.controlActivity": {
      const panel = await host.controlActivity(client, message);
      client.send({ type: "activityControl", requestId: message.requestId, panel });
      return;
    }
    case "project.delivery": {
      const record = await host.prService.delivery(message.projectId, message.query);
      client.send({ type: "deliveryRecord", requestId: message.requestId, record });
      return;
    }
    case "project.profile": {
      const project = host.store.getProject(message.projectId);
      if (!project || host.locks.isLocked(project.id)) throw new Error("Projet indisponible.");
      const settings = host.coordinators.coordinatorSettings();
      const preview = projectProfile(
        project,
        message,
        settings.projectRoutes?.[project.id] ?? {},
        host.catalog.list(),
        (routes) =>
          host.coordinators.setCoordinatorSettings({
            ...settings,
            projectRoutes: { ...settings.projectRoutes, [project.id]: routes },
          }),
      );
      client.send({
        type: "profilePreview",
        requestId: message.requestId,
        projectId: project.id,
        ...preview,
      });
      return;
    }
    case "project.setQuotaRules": {
      const project = host.store.getProject(message.projectId);
      if (!project) throw new Error("Ce projet n'existe plus.");
      const all = Object.fromEntries(
        Object.entries(host.store.getSetting<Record<string, ProjectQuotaRules>>(PROJECT_QUOTA, {}))
          // Projects removed since are dropped on the way.
          .filter(([p]) => p !== project.id && host.store.getProject(p)),
      );
      const current = host.quotaRules(project.id) ?? {};
      const next: ProjectQuotaRules = {
        ...current,
        ...(message.resume !== undefined ? { resume: message.resume } : {}),
        ...(message.fallback ? { fallback: message.fallback } : {}),
      };
      host.store.setSetting(PROJECT_QUOTA, { ...all, [project.id]: next });
      host.broadcast({ type: "project", project: host.withGit(project) });
      return;
    }
    case "project.setLook": {
      const project = host.store.getProject(message.projectId);
      if (!project) throw new Error("Ce projet n'existe plus.");
      const looks = Object.fromEntries(
        Object.entries(host.store.getSetting<Record<string, ProjectLook>>(PROJECT_LOOKS, {}))
          // Projects removed since are dropped on the way.
          .filter(([p]) => p !== project.id && host.store.getProject(p)),
      );
      const look: ProjectLook = {
        ...(message.icon ? { icon: message.icon } : {}),
        ...(message.color ? { color: message.color } : {}),
      };
      host.store.setSetting(
        PROJECT_LOOKS,
        look.icon || look.color ? { ...looks, [project.id]: look } : looks,
      );
      host.broadcast({ type: "project", project: host.withGit(project) });
      return;
    }
    case "project.setup":
    case "project.saveRules":
    case "project.saveMemory":
    case "project.linkClaude":
    case "project.saveCommand":
    case "project.removeCommand":
    case "project.saveSkill":
    case "project.removeSkill": {
      const project = host.store.getProject(message.projectId);
      if (!project) throw new Error("Ce projet n'existe plus.");
      if (host.locks.isLocked(project.id)) {
        throw new Error("Ce projet est verrouillé : saisis le code pour l'ouvrir.");
      }
      const dir = project.path;
      switch (message.type) {
        case "project.saveRules":
          saveRules(dir, message.text, message.expected);
          break;
        case "project.saveMemory": {
          const before = host.memory.text(project.id);
          const saved = host.store.setProjectMemory(project.id, message.text);
          host.memory.written(project.id, before, saved.text, { by: "user" });
          break;
        }
        case "project.linkClaude":
          linkClaude(dir);
          break;
        case "project.saveCommand":
          saveCommand(dir, message);
          break;
        case "project.removeCommand":
          removeCommand(dir, message.name);
          break;
        case "project.saveSkill":
          saveSkill(dir, message);
          break;
        case "project.removeSkill":
          removeSkill(dir, message.path);
          break;
      }
      client.send({
        type: "projectSetup",
        requestId: message.requestId,
        projectId: project.id,
        setup: await readSetup(
          dir,
          !!host.withGit(project).git,
          host.store.getProjectMemory(project.id),
        ),
      });
      return;
    }
    case "artifacts.list":
      client.send({
        type: "artifacts",
        requestId: message.requestId,
        ...(await listArtifacts(host, message.projectId)),
      });
      return;
    case "artifacts.delete":
      await deleteArtifacts(host, message.items);
      client.send({
        type: "artifacts",
        requestId: message.requestId,
        ...(await listArtifacts(host, message.projectId)),
      });
      return;
    case "artifacts.setLibraries":
      host.store.setSetting(ARTIFACT_LIBRARIES, message.on);
      host.broadcast({ type: "artifactLibraries", on: message.on });
      return;
    case "reading.list":
    case "reading.resume":
    case "reading.share":
      await relayReading(host, client, message);
      return;
    case "artifacts.open": {
      if (message.artifactId) {
        const thread = host.requireThread(message.threadId);
        if (host.locks.isLocked(thread.projectId)) throw new Error("Ce projet est verrouillé.");
        const found = await host.published.versionFile(
          thread.id,
          message.artifactId,
          message.version,
        );
        if (!found) throw new Error("Cet artefact n'existe plus.");
        const { ticket, expiresAt } = host.artifactLinks.issuePublished(
          thread.id,
          {
            entry: found.file,
            name: found.version.name,
            ...(found.assets ? { assets: found.assets } : {}),
          },
          client.deviceId,
        );
        client.send({
          type: "artifactLink",
          requestId: message.requestId,
          url: artifactUrl(ticket, found.version.name),
          expiresAt,
          version: found.version.n,
          versions: found.artifact.versions.map(({ n, at, size }) => ({ n, at, size })),
        });
        return;
      }
      const workspace = host.requireLiveThread(message.threadId).workspace;
      if (!(await listedWorktreeFile(workspace, message.path))) {
        throw new Error("Ce fichier n'est plus dans la copie de travail de ce fil.");
      }
      const { ticket, expiresAt } = host.artifactLinks.issue(message.threadId, client.deviceId);
      client.send({
        type: "artifactLink",
        requestId: message.requestId,
        url: artifactUrl(ticket, message.path),
        expiresAt,
      });
      return;
    }
    case "file.open": {
      const thread = host.requireThread(message.threadId);
      // Only a file one of its answers names, or one of its tools says it made: the folders
      // where agents keep what they generate are shared by every project, a locked one's too.
      const draft = host.drafts.get(thread.id)?.item;
      const named =
        (draft?.kind === "agent" && draft.text.includes(message.ref)) ||
        host.store.answerHolds(thread.id, message.ref) ||
        host.store.toolMade(thread.id, message.ref);
      if (!named) throw new Error("Aucune réponse de ce fil ne nomme ce fichier.");
      const folder = host.folderOf(thread.projectId, thread.id);
      const project = host.store.getProject(thread.projectId);
      const roots = [
        folder,
        ...(project ? [project.path] : []),
        ...(thread.workspace?.path ? [thread.workspace.path] : []),
      ];
      const found = await resolveThreadFile(
        message.ref,
        folder,
        roots,
        generatedFolders(host.homeDir),
      );
      if (!found || !(await generatedFileAllowed(host, thread, found.file))) {
        throw new Error(
          "Ce fichier ne peut pas être ouvert d'ici : il n'existe plus, n'est pas une image, un PDF ou une page, ou n'est pas dans les dossiers de ce fil.",
        );
      }
      const { ticket, expiresAt } = host.artifactLinks.issueFile(
        thread.id,
        found.file,
        client.deviceId,
      );
      client.send({
        type: "fileLink",
        requestId: message.requestId,
        url: artifactUrl(ticket, found.name),
        name: found.name,
        mime: found.type,
        size: found.size,
        expiresAt,
      });
      return;
    }
    case "project.branches":
      client.send({
        type: "projectBranches",
        requestId: message.requestId,
        projectId: message.projectId,
        ...(await projectBranches(host.gitProjectPath(message.projectId), host.branchOwners())),
      });
      return;
    case "project.deleteBranches":
      client.send({
        type: "branchesDeleted",
        requestId: message.requestId,
        projectId: message.projectId,
        ...(await deleteMergedBranches(
          host.gitProjectPath(message.projectId),
          host.branchOwners(),
          message.branches,
        )),
      });
      return;
    case "project.remove":
      await host.removeProject(message.projectId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "discussions.setModel": {
      const { loose: _was, ...rest } = host.coordinators.coordinatorSettings();
      const agentId = message.agentId;
      if (agentId) host.agents.launch(agentId);
      host.coordinators.setCoordinatorSettings(
        agentId ? { ...rest, loose: memberOf({ ...message, agentId }) } : rest,
      );
      return;
    }
    case "files.search": {
      const dir = host.folderOf(message.projectId, message.threadId);
      const files = searchFiles(await listFiles(dir), message.query, message.limit);
      client.send({ type: "files", requestId: message.requestId, files });
      return;
    }
    case "workspace.review":
      // The panel waits for this reply, so a failure is sent to it rather than thrown.
      client.send(
        await host.review(message.threadId).then(
          ({ files, omitted, revision }) => ({
            type: "review",
            ...(revision ? { revision } : {}),
            threadId: message.threadId,
            files,
            ...(omitted ? { omitted } : {}),
          }),
          (error: unknown) => ({
            type: "review",
            threadId: message.threadId,
            files: [],
            error: describe(error),
          }),
        ),
      );
      return;
    case "workspace.rejectFile":
      await host.rejectFile(message.threadId, message.path, message.from);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "workspace.forecast":
      client.send({
        type: "forecast",
        requestId: message.requestId,
        threadId: message.threadId,
        ...(await host.forecast(message.threadId)),
      });
      return;
    case "workspace.files":
      client.send({
        type: "worktreeFiles",
        requestId: message.requestId,
        threadId: message.threadId,
        ...(await worktreeFiles(host.requireLiveThread(message.threadId).workspace)),
      });
      return;
    case "workspace.readFile":
      client.send({
        type: "worktreeFile",
        requestId: message.requestId,
        threadId: message.threadId,
        path: message.path,
        ...(await readWorktreeFile(
          host.requireLiveThread(message.threadId).workspace,
          message.path,
        )),
      });
      return;
    case "workspace.sync":
      await host.syncWithBase(message.threadId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "workspace.ship": {
      const result = await host.ship(message.threadId, message.message, message.pr, message.files);
      client.send({
        type: "shipped",
        requestId: message.requestId,
        threadId: message.threadId,
        ...result,
      });
      return;
    }
  }
}

/** The artifacts of every thread, or of one project's, a locked project's left out. */
async function listArtifacts(
  host: DispatchHost,
  projectId?: string,
): Promise<{ artifacts: Artifact[]; capped: boolean }> {
  // A locked project's folders are not even looked at, nor counted in the cap.
  const threads = host.store
    .listThreads()
    .filter((t) => !host.locks.isLocked(t.projectId) && (!projectId || t.projectId === projectId));
  const { artifacts, from } = await host.publishedOf(threads);
  return findArtifacts(threads, artifacts, from, hiddenArtifacts(host));
}

/** The files of threads' branches deleted from the list, with when; see `findArtifacts`. */
function hiddenArtifacts(host: DispatchHost): Record<string, number> {
  return host.store.recordSetting(
    HIDDEN_ARTIFACTS,
    (v): v is number => typeof v === "number" && Number.isFinite(v),
  );
}

/**
 * Deletes artifacts the user picked: a published one with every version, and the file it was
 * published from left out of the list as well, or it would come back as a file of the branch;
 * a file of a branch is only left out of the list, the agent's work stays as it is. Nothing is
 * deleted when one of them is in a locked project.
 */
async function deleteArtifacts(
  host: DispatchHost,
  items: { threadId: string; path: string; artifactId?: string | undefined }[],
): Promise<void> {
  const picked = items.flatMap((item) => {
    // A deleted thread took its artifacts with it.
    const thread = host.store.getThread(item.threadId);
    return thread ? [{ item, thread }] : [];
  });
  if (picked.some(({ thread }) => host.locks.isLocked(thread.projectId))) {
    throw new Error("Ce projet est verrouillé.");
  }
  const newlyHidden = new Map<string, number>();
  const now = Date.now();
  const hide = async (file: string) => {
    const mtime = await stat(file).then(
      (s) => s.mtimeMs,
      () => 0,
    );
    const key = listedPath(file);
    const until = Math.max(now, Math.ceil(mtime));
    newlyHidden.set(key, Math.max(newlyHidden.get(key) ?? 0, until));
  };
  for (const { item, thread } of picked) {
    if (item.artifactId) {
      const gone = await host.published.remove(thread.id, item.artifactId);
      for (const v of gone?.versions ?? []) if (v.from) await hide(v.from);
      continue;
    }
    const folder = thread.workspace?.path;
    const real = folder && resolveInside(folder, item.path);
    if (real) await hide(real);
  }
  if (newlyHidden.size > 0) {
    // Re-read after the awaits so concurrent deletions do not overwrite each other's hidden files.
    const hidden = hiddenArtifacts(host);
    for (const [key, until] of newlyHidden) {
      hidden[key] = Math.max(hidden[key] ?? 0, until);
    }
    // The newest kept: one deleted long ago and never written again is not missed.
    const kept = Object.entries(hidden)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_HIDDEN_ARTIFACTS);
    host.store.setSetting(HIDDEN_ARTIFACTS, Object.fromEntries(kept));
  }
}
