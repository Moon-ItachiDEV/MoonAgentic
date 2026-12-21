// ClientMessage handlers for threads, turns, reviews, coordinators, permissions, questions, and search.
import { missionBudget } from "./mission-budget.ts";
import { missionFiles } from "./mission-files.ts";
import { missionCriteria } from "./mission-criteria.ts";
import { missionJournal } from "./mission-journal.ts";
import { createHash } from "node:crypto";
import {
  ROLE_OF_KIND,
  recipientRevision,
  type AgentChoice,
  type ClientMessage,
  type RoleSlot,
  type WorkKind,
} from "@moonagentic/protocol";
import {
  findProjectCommands,
  findSkills,
  calledSkills,
  mentionedFiles,
  promptLinks,
} from "../files.ts";
import { plainLabel } from "../labels.ts";
import { light } from "../timeline.ts";
import type { DispatchHost } from "./dispatch.ts";
import { LOCKED_PROJECT, memberOf, sentItemId, watch, type Client } from "./helpers.ts";

export type ThreadClientMessage = Extract<
  ClientMessage,
  {
    type:
      | "journey"
      | "thread.variant"
      | "thread.create"
      | "thread.leave"
      | "thread.setUnread"
      | "thread.open"
      | "thread.page"
      | "thread.send"
      | "thread.queue"
      | "thread.queueEdit"
      | "thread.queueSend"
      | "thread.watchPr"
      | "coordinator.open"
      | "thread.cancel"
      | "thread.resume"
      | "thread.quotaWait"
      | "thread.quotaCancel"
      | "item.get"
      | "item.revisions"
      | "thread.restorePreview"
      | "thread.restoreFiles"
      | "thread.restore"
      | "thread.switchAgent"
      | "thread.handoff"
      | "thread.missionOrder"
      | "thread.missionJournal"
      | "thread.missionCriteria"
      | "thread.missionFiles"
      | "thread.missionBudget"
      | "thread.reviewProof"
      | "thread.compareAccess"
      | "thread.setPermissionMode"
      | "thread.setModel"
      | "thread.setSetting"
      | "thread.setArchived"
      | "thread.delete"
      | "coordinator.setRoute"
      | "coordinator.setRole"
      | "coordinator.restart"
      | "coordinator.archive"
      | "coordinator.setParallel"
      | "review.start"
      | "review.stop"
      | "review.retry"
      | "review.restart"
      | "review.publish"
      | "thread.setPinned"
      | "thread.move"
      | "thread.rename"
      | "composer.catalog"
      | "composer.context"
      | "search"
      | "permission.respond"
      | "question.respond";
  }
>;

export async function handleThreadMessage(
  host: DispatchHost,
  client: Client,
  message: ThreadClientMessage,
): Promise<void> {
  if (
    (message.type === "thread.send" || message.type === "thread.queue") &&
    message.expected !== undefined &&
    recipientRevision(host.requireThread(message.threadId)) !== message.expected
  ) {
    throw new Error("Le destinataire ou la file a changé. Vérifie le message à nouveau.");
  }
  switch (message.type) {
    case "thread.variant": {
      const id = await host.createVariant(message);
      client.send({ type: "created", requestId: message.requestId, id });
      return;
    }
    case "thread.create": {
      const { pullRequest: ref, ...rest } = message;
      const pullRequest = ref
        ? await host.pullRequestToTakeOver(message.projectId, ref)
        : undefined;
      // Re-check after awaiting GitHub: the server may have closed or the project been
      // locked or removed while the PR lookup was in flight.
      if (host.isClosed()) throw new Error("MoonAgentic s'arrête.");
      if (host.locks.isLocked(message.projectId)) {
        throw new Error("Ce projet est verrouillé : saisis le code pour l'ouvrir.");
      }
      if (host.removingProjects.has(message.projectId)) {
        throw new Error("Projet introuvable.");
      }
      const id = host.createThread({ ...rest, ...(pullRequest ? { pullRequest } : {}) });
      watch(client, id);
      client.send({ type: "created", requestId: message.requestId, id });
      client.send(host.opening(id));
      return;
    }
    case "thread.leave":
      client.openThreadIds?.delete(message.threadId);
      return;
    case "thread.setUnread":
      host.requireThread(message.threadId);
      host.updateThread(message.threadId, { unread: message.unread });
      return;
    case "thread.open":
      watch(client, message.threadId);
      // Send the timeline immediately before persisting the unread flag so switching threads
      // renders as fast as possible.
      client.send(
        host.changesSince(message.threadId, message.since) ?? host.opening(message.threadId),
      );
      // Opened: read. A refused note of it does not keep the thread from opening.
      if (host.store.getThread(message.threadId)?.unread) {
        host.wrote(() => host.updateThread(message.threadId, { unread: false }));
      }
      return;
    case "thread.page": {
      const thread = host.requireThread(message.threadId);
      if (host.deletingThreads.has(thread.id) || host.removingProjects.has(thread.projectId)) {
        throw new Error("Ce fil est en cours de suppression.");
      }
      // Bigger pages only for a use that is not shown: an export reads all of a long
      // thread by them, where one answer of all of it held the server for 0.7 s.
      if (message.excerpt) {
        const { items, ...range } = host.store.excerptItems(
          thread.id,
          message.before,
          message.excerpt,
          message.size,
        );
        client.send({
          type: "page",
          requestId: message.requestId,
          threadId: thread.id,
          before: message.before,
          ...range,
          items: items.map(light),
          apart: true,
        });
        return;
      }
      const page = host.store.pageItems(
        message.threadId,
        message.before,
        message.reach,
        message.apart ? message.size : undefined,
      );
      client.send({
        type: "page",
        requestId: message.requestId,
        threadId: message.threadId,
        before: message.before,
        items: page.items.map(light),
        first: page.first,
        earlier: page.earlier,
        ...(message.apart ? { apart: true as const } : {}),
      });
      return;
    }
    case "journey":
      host.journey(client, message);
      return;
    case "thread.send":
      host.sendByUser(
        message.threadId,
        message.text,
        message.attachments,
        message.sendId && sentItemId(client, message.sendId),
      );
      if (message.requestId) client.send({ type: "done", requestId: message.requestId });
      return;
    case "thread.queue":
      host.queueMessage(message.threadId, message.text);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "thread.queueEdit":
      host.editQueued(
        message.threadId,
        message.id,
        message.text,
        message.expected,
        message.position,
      );
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "thread.queueSend":
      host.sendQueuedNow(message.threadId, message.id, message.expected);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "thread.watchPr":
      host.watchPr(message.threadId, message.on);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "coordinator.open": {
      const id = host.openCoordinator(message.projectId, message.agentId, message.model);
      watch(client, id);
      client.send({ type: "created", requestId: message.requestId, id });
      client.send(host.opening(id));
      return;
    }
    case "thread.cancel":
      await host.cancelByUser(message.threadId, client);
      return;
    case "thread.resume":
      host.resume(message.threadId, message.sendId && sentItemId(client, message.sendId));
      return;
    case "thread.quotaWait":
      await host.waitInsteadOfFallback(message.threadId);
      return;
    case "thread.quotaCancel": {
      // For a thread that waits for its quota. One on a fallback model is followed until its
      // own model is back: forgotten here, it would stay on the fallback for good.
      const thread = host.requireThread(message.threadId);
      if (thread.quota?.state === "relief") {
        throw new Error("Ce fil est sur un modèle de secours : « Attendre » le remet sur le sien.");
      }
      host.setThreadQuota(message.threadId, null);
      if (thread.openedBy) host.coordinators.drainLine(thread.openedBy);
      return;
    }
    case "item.revisions": {
      // Only identifiers cross the wire. The project is checked by the lock
      // gate on input and reply. Never look up text across project boundaries.
      const { projectId, requestId, refs } = message;
      const revisions = refs.map(({ threadId, itemId }) => {
        try {
          if (host.requireThread(threadId).projectId !== projectId) return null;
          const item = host.itemOf(threadId, itemId);
          return item?.kind === "agent"
            ? createHash("sha256").update(item.text).digest("hex")
            : null;
        } catch {
          return null;
        }
      });
      client.send({ type: "itemRevisions", requestId, projectId, revisions });
      return;
    }
    case "item.get": {
      host.requireThread(message.threadId);
      const item = host.itemOf(message.threadId, message.itemId);
      if (!item) throw new Error("Cet élément n'est plus dans le fil.");
      client.send({
        type: "fullItem",
        requestId: message.requestId,
        threadId: message.threadId,
        item,
      });
      return;
    }
    case "thread.restorePreview":
      client.send({
        type: "restorePreview",
        requestId: message.requestId,
        threadId: message.threadId,
        preview: await host.restorePreview(message),
      });
      return;
    case "thread.restoreFiles":
      await host.restoreFiles(message);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "thread.restore":
      await host.restore(message.threadId, message.itemId, message.expected);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "thread.switchAgent":
      await host.switchAgent(message.threadId, message.agentId);
      host.coordinators.keepChoice(message.threadId);
      // The user's own choice: no fallback to come back from.
      host.dropRelief(message.threadId);
      return;
    case "thread.handoff": {
      const receipt = await host.handoff(message);
      if (host.lockedThread(message.threadId)) throw new Error(LOCKED_PROJECT);
      if (receipt.phase === "done" || receipt.changed) {
        host.coordinators.keepChoice(message.threadId);
        host.dropRelief(message.threadId);
      }
      client.send({ type: "handoffReceipt", requestId: message.requestId, receipt });
      return;
    }
    case "thread.missionOrder": {
      const order = host.coordinators.missionOrder(message.threadId, message.change);
      client.send({ type: "missionOrder", requestId: message.requestId, order });
      return;
    }
    case "thread.missionJournal": {
      client.send({
        type: "missionJournal",
        requestId: message.requestId,
        journal: missionJournal(host.store, message.threadId, message.before, message.reportId),
      });
      return;
    }
    case "thread.missionCriteria": {
      const checklist = await missionCriteria(host, client, message);
      client.send({ type: "missionChecklist", requestId: message.requestId, checklist });
      return;
    }
    case "thread.missionFiles": {
      const comparison = await missionFiles(host, message);
      client.send({ type: "missionFiles", requestId: message.requestId, comparison });
      return;
    }
    case "thread.missionBudget": {
      client.send({
        type: "missionBudget",
        requestId: message.requestId,
        budget: missionBudget(host.store, message.threadId, message.change),
      });
      return;
    }
    case "thread.reviewProof": {
      const threadId = await host.reviewProof(message);
      client.send({ type: "reviewProofSaved", requestId: message.requestId, threadId });
      return;
    }
    case "thread.compareAccess":
      client.send({
        type: "accessComparison",
        requestId: message.requestId,
        ...host.compareAccess(message.threadId),
      });
      return;
    case "thread.setPermissionMode": {
      // Only a choice made from the comparison binds to its preview. Check it
      // synchronously, before any changes to the profile or pending requests.
      if (
        message.revision !== undefined &&
        host.compareAccess(message.threadId).revision !== message.revision
      )
        throw new Error(
          "Les demandes ou les accès ont changé. Relis la comparaison avant d’appliquer le profil.",
        );
      host.setPermissionMode(message.threadId, message.permissionMode);
      const updated = host.store.getThread(message.threadId);
      if (updated?.kind === "coordinator") {
        host.noteCoordinatorAccess(updated.projectId, message.permissionMode);
      }
      return;
    }
    case "thread.setModel":
      await host.setModel(message.threadId, message.model);
      host.coordinators.keepChoice(message.threadId);
      host.dropRelief(message.threadId);
      return;
    case "thread.setSetting":
      await host.setSetting(message.threadId, message.settingId, message.value);
      return;
    case "thread.setArchived":
      host.activity.archivedBy(message.threadId, "toi");
      try {
        await host.setArchived(message.threadId, message.archived);
      } finally {
        host.activity.clearArchiver(message.threadId);
      }
      // Resolved after its pull request was merged: its branch has no more use.
      if (message.archived) await host.prService.deleteMergedBranch(message.threadId);
      if (message.requestId) client.send({ type: "done", requestId: message.requestId });
      return;
    case "thread.delete":
      await host.deleteThread(message.threadId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "coordinator.setRoute": {
      const settings = host.coordinators.coordinatorSettings();
      const projectId = message.projectId;
      if (projectId && !host.store.getProject(projectId)) {
        throw new Error("Ce projet n'existe plus.");
      }
      const routes = { ...(projectId ? settings.projectRoutes?.[projectId] : settings.routes) };
      delete routes[message.kind];
      if (message.agentId) {
        // Refused now rather than at the first thread a coordinator opens with it.
        host.agents.launch(message.agentId);
        routes[message.kind] = memberOf({ ...message, agentId: message.agentId });
      }
      if (!projectId) {
        host.coordinators.setCoordinatorSettings({ ...settings, routes });
        return;
      }
      // Projects removed since are dropped on the way.
      const projectRoutes = Object.fromEntries(
        Object.entries(settings.projectRoutes ?? {}).filter(
          ([p]) => p !== projectId && host.store.getProject(p),
        ),
      );
      if (Object.keys(routes).length) projectRoutes[projectId] = routes;
      const { projectRoutes: _was, ...rest } = settings;
      host.coordinators.setCoordinatorSettings(
        Object.keys(projectRoutes).length ? { ...rest, projectRoutes } : rest,
      );
      return;
    }
    case "coordinator.setRole": {
      const settings = host.coordinators.coordinatorSettings();
      const { [message.role]: was, ...others } = settings.roles ?? {};
      const kept: Partial<Record<RoleSlot, AgentChoice | null>> = { ...was };
      delete kept[message.slot];
      if (message.agentId) {
        // Refused now rather than at the first thread that would start with it.
        host.agents.launch(message.agentId);
        kept[message.slot] = memberOf({ ...message, agentId: message.agentId });
      } else if (message.none) {
        kept[message.slot] = null;
      }
      const roles = Object.keys(kept).length ? { ...others, [message.role]: kept } : others;
      // A role's first model replaces the routes per kind set before the roles.
      const routes = { ...settings.routes };
      if (message.slot === "main") {
        for (const [kind, role] of Object.entries(ROLE_OF_KIND)) {
          if (role === message.role) delete routes[kind as WorkKind];
        }
      }
      const { roles: _was, ...rest } = settings;
      host.coordinators.setCoordinatorSettings({
        ...rest,
        routes,
        ...(Object.keys(roles).length ? { roles } : {}),
      });
      return;
    }
    case "coordinator.restart":
      await host.restartCoordinator(message.projectId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "coordinator.archive":
      await host.archiveCoordinator(message.projectId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "coordinator.setParallel":
      host.coordinators.setCoordinatorSettings({
        ...host.coordinators.coordinatorSettings(),
        parallel: message.parallel,
      });
      // More places: the threads already in line take them now.
      for (const t of host.store.listThreads()) {
        if (t.kind === "coordinator") host.coordinators.drainLine(t.id);
      }
      return;
    case "review.start": {
      const id = host.startPrReview(message);
      host.coordinators.setCoordinatorSettings({
        ...host.coordinators.coordinatorSettings(),
        review: (message.slots ?? message.reviewers).map((r) =>
          r ? { agentId: r.agentId, ...(r.model ? { model: r.model } : {}) } : null,
        ),
        reviewJudge: message.judge
          ? {
              agentId: message.judge.agentId,
              ...(message.judge.model ? { model: message.judge.model } : {}),
            }
          : null,
      });
      watch(client, id);
      client.send({ type: "created", requestId: message.requestId, id });
      client.send(host.opening(id));
      return;
    }
    case "review.stop":
      await host.reviews.stop(message.threadId);
      return;
    case "review.retry":
      host.reviews.retry(message.threadId, message.index);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "review.restart":
      host.restartPrReview(message.threadId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "review.publish":
      await host.publishPrReview(message.threadId);
      client.send({ type: "done", requestId: message.requestId });
      return;
    case "thread.setPinned":
      host.requireThread(message.threadId);
      host.updateThread(message.threadId, { pinned: message.pinned });
      return;
    case "thread.move":
      await host.moveThread(message.threadId, message.projectId);
      return;
    case "thread.rename": {
      host.requireThread(message.threadId);
      // One line: a name pasted with its line breaks would break the lists of threads.
      const title = plainLabel(message.title.replace(/\s+/g, " ")).trim();
      if (title) host.updateThread(message.threadId, { title });
      return;
    }
    case "composer.context": {
      const dir = host.folderOf(message.projectId, message.threadId);
      const text = message.words.join("\n");
      const files = mentionedFiles(text, dir).map((f) => ({
        abs: f.abs,
        name: f.rel,
        inline: false,
      }));
      const skills = text.includes("$")
        ? calledSkills(
            text,
            findSkills(dir, host.homeDir, host.skillsEnv).filter((s) => s.userInvocable !== false),
          ).map((s) => ({
            abs: s.file,
            name: "$" + s.name.toLowerCase(),
            inline: s.modelInvocable === false,
          }))
        : [];
      // Never send the file contents, descriptions or absolute paths in this answer.
      const targets = [...files, ...skills].map((t) => ({
        name: t.name,
        inline: t.inline,
        canEmbed: promptLinks([t], true)[0]?.type === "resource",
      }));
      client.send({ type: "contextTargets", requestId: message.requestId, targets });
      return;
    }
    case "composer.catalog": {
      const dir = host.folderOf(message.projectId, message.threadId);
      client.send({
        type: "catalog",
        requestId: message.requestId,
        skills: findSkills(dir, host.homeDir, host.skillsEnv).map(
          ({ file: _file, ...skill }) => skill,
        ),
        commands: findProjectCommands(dir),
      });
      return;
    }
    case "search":
      client.send({
        type: "searched",
        requestId: message.requestId,
        hits:
          (host.flushAll(),
          message.threadId
            ? host.lockedThread(message.threadId)
              ? []
              : host.store.searchItems(message.query, 50, [], message.threadId)
            : host.store
                .searchItems(message.query, 30, host.locks.lockedProjects())
                // A bot's conversation is found on the bots' page, not here.
                .filter((hit) => !host.store.getThread(hit.threadId)?.bot)),
        ...(host.store.hasUnindexedItems() ? { indexing: true as const } : {}),
      });
      // What the search left unindexed is filled in the background.
      host.indexSearchSoon();
      return;
    case "permission.respond":
      host.respondToPermission(
        message.threadId,
        message.itemId,
        message.optionId,
        message.followUp,
      );
      client.send({
        type: "permission.received",
        threadId: message.threadId,
        itemId: message.itemId,
        optionId: message.optionId,
      });
      return;
    case "question.respond":
      host.respondToQuestion(message.threadId, message.itemId, message.answers);
      return;
  }
}
