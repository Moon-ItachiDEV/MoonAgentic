// Thread and project lifecycle operations: archive, delete, remove project, switch agent, and move thread.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { Item, Project, ServerMessage, Thread } from "@moonagentic/protocol";
import type { Agents } from "../agents.ts";
import type { Attachments } from "../attachments.ts";
import type { AgentCatalog } from "../catalog.ts";
import { SHRINK_PAGES } from "../checkpoints.ts";
import type { Coordinators } from "../coordinator.ts";
import { dropRefs, matchesCheckpoint, removeWorktree, saveCheckpoint } from "../git.ts";
import { plainLabel } from "../labels.ts";
import { type PlanCarry, planCarry, planLostError } from "../plan-carry.ts";
import type { ProjectLocks } from "../locks.ts";
import type { PrReviews } from "../pr-review.ts";
import type { PublishedArtifacts } from "../published-artifacts.ts";
import type { Store, ThreadPlace } from "../store.ts";
import {
  archiveRef,
  DELETE_BATCH,
  movedRef,
  nextTurn,
  PROJECT_ORDER,
  REVIEW_AT_WORK,
  type TextItem,
} from "./helpers.ts";
import type { HubPermissions } from "./permissions.ts";
import type { HubPullRequests } from "./pull-requests.ts";
import type { QuotaRelief } from "./quota-relief.ts";
import { setPendingRestore } from "./restore.ts";

export interface HubLifecycleHost {
  readonly store: Store;
  readonly agents: Agents;
  readonly catalog: AgentCatalog;
  readonly reviews: PrReviews;
  readonly coordinators: Coordinators;
  readonly locks: ProjectLocks;
  readonly attachments: Attachments;
  readonly published: PublishedArtifacts;
  readonly prService: HubPullRequests;
  readonly quotaRelief: QuotaRelief;
  readonly permissions: HubPermissions;
  readonly turns: Map<string, Promise<void>>;
  readonly busy: Map<string, string>;
  readonly steps: Set<Promise<unknown>>;
  readonly drafts: Map<string, { item: TextItem; dirty: boolean; timer?: NodeJS.Timeout }>;
  readonly lastTurnIds: Map<string, string>;
  readonly gitProjects: Map<string, boolean>;
  readonly removingProjects: Set<string>;
  readonly deletingThreads: Set<string>;
  readonly unarchiving: Set<string>;
  requireThread(threadId: string): Thread;
  requireLiveThread(threadId: string): Thread;
  isDiscussions(projectId: string): boolean;
  exclusive<T>(
    threadId: string,
    reason: string,
    work: () => Promise<T>,
    allowDuringTurn?: boolean,
  ): Promise<T>;
  prepareWorkspace(threadId: string, project: Project): Promise<string>;
  removeBlankVariant(threadId: string): void;
  releaseFolder(threadId: string, places?: ThreadPlace[]): Promise<void>;
  parkSession(threadId: string): Promise<void>;
  forgetSession(threadId: string): Promise<void>;
  ownFolder(threadId: string, dir: string, places?: ThreadPlace[]): boolean;
  deferWorktreeDelete(trashName: string, done: Promise<void>): void;
  ownWorkspace(title: string, threadId: string): { branch: string; path: string };
  withGit(project: Project): Project;
  updateThread(threadId: string, patch: Parameters<Store["updateThread"]>[1]): void;
  putItem(threadId: string, item: Item, hold?: boolean): void;
  flushText(threadId: string, end?: boolean): void;
  timelineCut(threadId: string): void;
  dropLog(threadId: string): void;
  dropHeld(threadId: string): void;
  forgetWait(threadId: string): void;
  broadcast(message: ServerMessage): void;
}

export class HubLifecycle {
  private readonly host: HubLifecycleHost;

  constructor(host: HubLifecycleHost) {
    this.host = host;
  }

  /**
   * Puts the thread away or brings it back. Going to the archive snapshots the thread's
   * worktree (untracked files included) and removes the folder; coming back makes the folder
   * again from that snapshot, so nothing done in it is lost.
   */
  async setArchived(threadId: string, archived: boolean): Promise<void> {
    if (archived && this.host.requireThread(threadId).kind === "coordinator") {
      throw new Error(
        "Le coordinateur ne se résout pas : archive sa conversation dans Paramètres du projet › Avancée.",
      );
    }
    if (archived) this.refuseGroupAtWork(threadId);
    // A review goes to the archive whole, and comes back whole: never its thread alone.
    // Finished helpers stay archived when their parent comes back.
    const members = this.childThreads(threadId);
    const order = archived
      ? [...members, threadId]
      : [
          threadId,
          ...members.filter((id) => this.host.store.getThread(id)?.role !== "helper").reverse(),
        ];
    await this.wholeGroup(
      order,
      archived ? "Attends que ces fils soient rangés." : "Attends que ces fils reviennent.",
      (id) => this.setOneArchived(id, archived),
    );
  }

  /** Whether the thread runs a review still at work, or is one of its threads. */
  groupActive(threadId: string): boolean {
    return this.host.reviews.isActive(threadId);
  }

  private refuseGroupAtWork(threadId: string): void {
    if (this.host.reviews.isActive(threadId)) throw new Error(REVIEW_AT_WORK);
  }

  /**
   * The threads listed behind this one, such as its review's reviewers, those working in
   * another thread's folder first: they leave it before it goes.
   */
  private childThreads(parentId: string): string[] {
    return this.host.store
      .listThreads()
      .filter((t) => t.parentId === parentId)
      .sort((a, b) => Number(!a.worksIn) - Number(!b.worksIn))
      .map((t) => t.id);
  }

  private async setOneArchived(threadId: string, archived: boolean): Promise<void> {
    const thread = this.host.requireThread(threadId);
    if (!!thread.archived === archived) return;
    const project = this.host.store.getProject(thread.projectId);
    await this.host.exclusive(threadId, "Attends que le fil soit rangé.", async () => {
      if (!archived) {
        const live = this.host.requireThread(threadId);
        if (!live.archived) return;
        // Another thread took the pull request over while this one was in the archive, or is
        // concurrently unarchiving it right now (even if this thread originated the branch).
        const branch = live.workspace?.branch;
        if (branch) {
          const on = this.host.prService.threadOnPullRequest(live.projectId, branch, threadId);
          const prNumber = live.workspace?.pullRequest ?? on?.workspace?.pullRequest;
          if (prNumber) {
            this.host.prService.noThreadOn(live.projectId, { number: prNumber, branch }, threadId);
          }
        }
        this.host.unarchiving.add(threadId);
        try {
          // Its folder comes back first: if that fails, the thread stays in the archive as it was.
          if (live.workspace?.base && project) await this.host.prepareWorkspace(threadId, project);
          this.host.updateThread(threadId, { archived: false });
        } finally {
          this.host.unarchiving.delete(threadId);
        }
        return;
      }
      const places = this.host.store.listThreadPlaces();
      await this.host.releaseFolder(threadId, places);
      await this.host.forgetSession(threadId);
      const workspace = this.host.store.getThread(threadId)?.workspace;
      if (
        workspace?.base &&
        project &&
        this.host.ownFolder(threadId, workspace.path, places) &&
        existsSync(workspace.path)
      ) {
        // Written down before the folder goes: a stop in between loses nothing. The files
        // git ignores one by one go with it (`.env.local`), as the folder is all they had.
        // Not saved again after a removal cut short: what it left is not all the thread had.
        const kept =
          workspace.archivedTree ??
          (await saveCheckpoint(workspace.path, archiveRef(threadId), true));
        this.host.updateThread(threadId, { workspace: { ...workspace, archivedTree: kept } });
        try {
          await removeWorktree(project.path, workspace.path, {
            deferDelete: (trashName, done) => this.host.deferWorktreeDelete(trashName, done),
          });
        } catch (error) {
          // The folder stays in use (Windows): the thread stays out of the archive, its files
          // as they are if none went. Otherwise they are those of the checkpoint from now
          // on, which stays written down and comes back with the thread's next step.
          if (await matchesCheckpoint(workspace.path, kept, true).catch(() => false)) {
            const { archivedTree: _whole, ...asItWas } = workspace;
            this.host.updateThread(threadId, { workspace: asItWas });
          }
          throw error;
        }
      }
      this.host.updateThread(threadId, { archived: true, status: "idle", helper: null });
      this.host.dropLog(threadId);
    });
  }

  /**
   * Deletes the thread, its timeline and its worktree. Its branch stays in the repository,
   * with the commits on it, so no committed work is lost.
   */
  async deleteThread(threadId: string): Promise<void> {
    this.host.requireThread(threadId);
    // A review is deleted whole: its reviewers' threads would be left without it.
    const members = this.childThreads(threadId);
    if ([threadId, ...members].some((id) => this.host.turns.has(id))) {
      throw new Error(
        members.length
          ? "Arrête d'abord les agents de ces fils."
          : "Arrête d'abord l'agent de ce fil.",
      );
    }
    this.refuseGroupAtWork(threadId);
    await this.wholeGroup(
      [...members, threadId],
      "Attends la fin de la suppression de ces fils.",
      (id) => this.deleteOneThread(id),
    );
  }

  /**
   * Does `each` to a group of threads one after the other, all of them held from the start:
   * a message that reaches one meanwhile is refused, and starts no turn that would stop the
   * others and leave the group half done. A thread alone is left to `each`.
   */
  private async wholeGroup(
    ids: string[],
    reason: string,
    each: (id: string) => Promise<void>,
  ): Promise<void> {
    if (ids.length > 1) {
      if (ids.some((id) => this.host.turns.has(id))) {
        throw new Error("Arrête d'abord les agents de ces fils.");
      }
      const held = ids.find((id) => this.host.busy.has(id));
      if (held) throw new Error(this.host.busy.get(held));
      for (const id of ids) this.host.busy.set(id, reason);
    }
    try {
      for (const id of ids) {
        // Its own step holds it from here.
        if (this.host.busy.get(id) === reason) this.host.busy.delete(id);
        await each(id);
      }
    } finally {
      for (const id of ids) if (this.host.busy.get(id) === reason) this.host.busy.delete(id);
    }
  }

  /**
   * `threads`, when given, are all the threads there are: a project's removal reads them
   * once for all of its own, instead of once for each.
   */
  private async deleteOneThread(threadId: string, threads?: ThreadPlace[]): Promise<void> {
    const thread = this.host.requireThread(threadId);
    await this.host.exclusive(threadId, "Attends la fin de la suppression.", async () => {
      this.host.deletingThreads.add(threadId);
      try {
        await this.host.releaseFolder(threadId, threads);
        await this.host.forgetSession(threadId);
        this.host.permissions.settlePermissions(threadId);
        const project = this.host.store.getProject(thread.projectId);
        const workspace = thread.workspace;
        if (workspace && project) {
          if (this.host.ownFolder(threadId, workspace.path, threads)) {
            await removeWorktree(project.path, workspace.path, {
              deferDelete: (trashName, done) => this.host.deferWorktreeDelete(trashName, done),
            });
          }
          await dropRefs(project.path, `refs/moonagentic/${threadId}/`).catch(() => undefined);
        }
        // Drop pending drafts and held writes before yielding across deletion batches so
        // neither flushAll() nor storage recovery writes items back into a deleted thread.
        clearTimeout(this.host.drafts.get(threadId)?.timer);
        this.host.drafts.delete(threadId);
        this.host.dropHeld(threadId);
        this.host.prService.forgetThread(threadId);
        // A long timeline goes a stretch at a time, the latest first, so screens are answered
        // meanwhile: in one go, 20 000 messages held the server half a second.
        // Their room goes back to the disk a stretch at a time too.
        for (;;) {
          const more = this.host.store.deleteSomeItems(threadId, DELETE_BATCH);
          while (this.host.store.shrink(SHRINK_PAGES)) await nextTurn();
          if (!more) break;
          await nextTurn();
        }
        setPendingRestore(this.host.store, threadId, undefined);
        this.host.dropLog(threadId);
        this.host.permissions.clearGrants(threadId);
        this.host.lastTurnIds.delete(threadId);
        this.host.prService.forgetGreenTold(threadId);
        this.host.quotaRelief.forget(threadId);
        this.host.coordinators.forget(threadId);
        this.host.forgetWait(threadId);
        this.host.attachments.forget(threadId);
        await this.host.published.forget(threadId);
        if (thread.variant?.base === "blank") this.host.removeBlankVariant(thread.id);
        const released = this.host.store.deleteThread(threadId);
        this.host.broadcast({ type: "threadRemoved", threadId });
        // A coordinator's threads go on, with no one to report to until the next one.
        for (const releasedThread of released) {
          this.host.broadcast({ type: "thread", thread: releasedThread });
        }
      } finally {
        this.host.deletingThreads.delete(threadId);
      }
    });
  }

  /** Removes the project and its threads from MoonAgentic; its folder is left as it is. */
  async removeProject(projectId: string): Promise<void> {
    if (!this.host.store.getProject(projectId)) throw new Error("Projet introuvable.");
    if (this.host.removingProjects.has(projectId)) {
      throw new Error("Ce projet est déjà en cours de retrait.");
    }
    const all = this.host.store.listThreadPlaces();
    const threads = all.filter((t) => t.projectId === projectId);
    if (
      threads.some(
        (t) => this.host.turns.has(t.id) || this.host.busy.has(t.id) || this.groupActive(t.id),
      )
    ) {
      throw new Error("Un fil de ce projet travaille encore : arrête-le d'abord.");
    }
    // No new thread, message or step starts in the project while it goes, and closing waits.
    const reason = "Attends la fin du retrait du projet.";
    this.host.removingProjects.add(projectId);
    for (const thread of threads) this.host.busy.set(thread.id, reason);
    const step = (async () => {
      // A review's reviewers go before the thread whose folder they work in.
      const order = [...threads].sort((a, b) => Number(!a.worksIn) - Number(!b.worksIn));
      // Read once: each thread's removal reading them all again held the server for
      // seconds with a few thousand threads. A thread made meanwhile is in another project.
      const left = new Map(all.map((t) => [t.id, t]));
      for (const thread of order) {
        this.host.busy.delete(thread.id);
        await this.deleteOneThread(thread.id, [...left.values()]);
        left.delete(thread.id);
        // Screens are answered between two threads.
        await nextTurn();
      }
      this.host.store.deleteProject(projectId);
      const savedOrder = this.host.store.listSetting(
        PROJECT_ORDER,
        (v): v is string => typeof v === "string" && v.length > 0,
      );
      if (savedOrder.includes(projectId)) {
        this.host.store.setSetting(
          PROJECT_ORDER,
          savedOrder.filter((id) => id !== projectId),
        );
      }
      this.host.catalog.projectRemoved(projectId);
      this.host.gitProjects.delete(projectId);
      this.host.prService.forgetProject(projectId);
      this.host.locks.forget(projectId);
      this.host.broadcast({ type: "projectRemoved", projectId });
    })();
    this.host.steps.add(step);
    try {
      await step;
    } finally {
      this.host.steps.delete(step);
      this.host.removingProjects.delete(projectId);
      for (const thread of threads) {
        if (this.host.busy.get(thread.id) === reason) this.host.busy.delete(thread.id);
      }
    }
  }

  /**
   * Hands the thread to another agent between turns, parking the previous agent's session.
   * A thread in plan mode stays in it when the new agent has one. With `planRequired` (a change
   * the user did not make: a quota fallback, the coordinator), a thread in plan mode does not
   * go to an agent that has none, or whose settings could not be learnt: an error says so and
   * the thread stays as it was.
   */
  async switchAgent(
    threadId: string,
    agentId: string,
    planRequired = false,
    model?: string,
    effort?: Record<string, string>,
  ): Promise<void> {
    const thread = this.host.requireLiveThread(threadId);
    if (thread.agentId === agentId) return;
    this.host.agents.launch(agentId);
    const first = await this.planCarryTo(thread, agentId, model);
    if (planRequired && (first.kind === "lost" || first.kind === "unknown")) {
      throw planLostError(this.agentName(agentId), first.kind === "unknown");
    }
    await this.host.exclusive(threadId, "Attends la fin du changement d'agent.", async () => {
      // Read again: the user may have left plan mode meanwhile.
      const live = this.host.requireLiveThread(threadId);
      const carry = planCarry(
        this.host.catalog.settingsFor(live.agentId, live.model),
        live.settings,
        this.knownSettings(agentId, model),
        live.pendingPlan,
      );
      if (planRequired && (carry.kind === "lost" || carry.kind === "unknown")) {
        throw planLostError(this.agentName(agentId), carry.kind === "unknown");
      }
      await this.host.parkSession(threadId);
      this.host.flushText(threadId);
      // Preserve any legacy acp_session_id for the outgoing agent, then switch the active pointer
      // to the incoming agent's parked session (or null when it has not worked here yet).
      const outgoingSession = this.host.store.getSessionId(threadId);
      if (outgoingSession && !this.host.store.getAgentSession(threadId, thread.agentId)) {
        this.host.store.saveAgentSession(threadId, thread.agentId, outgoingSession, false);
        const lastNonHandoff = this.host.store
          .listItems(threadId)
          .findLast((item) => item.kind !== "handoff");
        if (lastNonHandoff) {
          this.host.store.markAgentSessionSeen(threadId, thread.agentId, lastNonHandoff.id);
        }
      }
      const resumed = this.host.store.getAgentSession(threadId, agentId)?.sessionId ?? null;
      this.host.store.setSessionId(threadId, resumed);
      const settings = carry.kind === "carry" ? carry.settings : undefined;
      this.host.updateThread(threadId, {
        agentId,
        model,
        settings: effort ? { ...settings, ...effort } : settings,
        settingsApplied: settings || effort ? false : undefined,
        pendingPlan: settings ? true : undefined,
        usage: undefined,
        canCompact: undefined,
        commands: undefined,
        status: "idle",
        error: null,
      });
      // Switching again before any message only changes where the last hand-off leads.
      const last = this.host.store.lastItem(threadId);
      if (last?.kind === "handoff" && last.from === agentId) {
        this.host.store.removeItemsFrom(threadId, last.id);
        this.host.timelineCut(threadId);
      } else if (last?.kind === "handoff") {
        this.host.putItem(threadId, { ...last, to: agentId });
      } else {
        this.host.putItem(threadId, {
          id: `handoff:${randomUUID()}`,
          kind: "handoff",
          from: thread.agentId,
          to: agentId,
          at: Date.now(),
        });
      }
    });
  }

  /**
   * What becomes of the thread's plan mode on `agentId`. When the thread is in plan mode and
   * nothing is known yet of that agent's settings, it is started briefly to learn them.
   */
  async planCarryTo(thread: Thread, agentId: string, model?: string): Promise<PlanCarry> {
    const from = this.host.catalog.settingsFor(thread.agentId, thread.model);
    const carry = planCarry(
      from,
      thread.settings,
      this.knownSettings(agentId, model),
      thread.pendingPlan,
    );
    if (carry.kind !== "unknown") return carry;
    await this.host.catalog.discover(agentId, this.host.store.getProject(thread.projectId)?.path);
    return planCarry(from, thread.settings, this.knownSettings(agentId, model), thread.pendingPlan);
  }

  /** The agent's settings, or undefined when it was never started here. */
  private knownSettings(agentId: string, model?: string) {
    return this.host.store.getAgentModels(agentId)
      ? this.host.catalog.settingsFor(agentId, model)
      : undefined;
  }

  private agentName(agentId: string): string {
    return this.host.catalog.list().find((a) => a.id === agentId)?.name ?? agentId;
  }

  /**
   * Takes a conversation started outside any project (« Discussions ») into a project, between
   * two turns. Its agent starts again there, in that project's folder, with the conversation so
   * far and the project's memory. A copy of work it had in « Discussions » is kept in git first.
   */
  async moveThread(threadId: string, projectId: string): Promise<void> {
    const thread = this.host.requireLiveThread(threadId);
    if (thread.projectId === projectId) return;
    if (!this.host.isDiscussions(thread.projectId)) {
      throw new Error("Seule une discussion hors projet se déplace dans un projet.");
    }
    // A project has one coordinator, which leads its own threads only; a review goes whole.
    if (thread.kind === "coordinator") throw new Error("Un coordinateur reste dans son projet.");
    if (thread.parentId) throw new Error("Un relecteur reste dans le projet de sa revue.");
    // Its coordinator gives it its brief when a place frees: it leaves that coordinator.
    if (thread.held) throw new Error("Ce fil attend son tour : déplace-le une fois lancé.");
    const from = this.host.store.getProject(thread.projectId);
    // Asked again after each wait: the project can be removed or locked meanwhile.
    const checkTarget = () => {
      if (!this.host.store.getProject(projectId) || this.host.removingProjects.has(projectId)) {
        throw new Error("Projet introuvable.");
      }
      if (this.host.isDiscussions(projectId)) throw new Error("Choisis un projet.");
      if (this.host.locks.isLocked(projectId)) throw new Error("Ce projet est verrouillé.");
    };
    checkTarget();
    await this.host.exclusive(threadId, "Attends la fin du déplacement.", async () => {
      await this.host.releaseFolder(threadId);
      await this.host.forgetSession(threadId);
      checkTarget();
      const workspace = this.host.store.getThread(threadId)?.workspace;
      if (
        workspace?.base &&
        from &&
        this.host.ownFolder(threadId, workspace.path) &&
        existsSync(workspace.path)
      ) {
        // Written down before the folder goes, as for a resolved thread: should the project
        // go away meanwhile, the conversation stays where it was and gets its files back.
        const kept =
          workspace.archivedTree ??
          (await saveCheckpoint(workspace.path, archiveRef(threadId), true));
        this.host.updateThread(threadId, { workspace: { ...workspace, archivedTree: kept } });
        await removeWorktree(from.path, workspace.path);
      }
      // Nothing waits between this last look and the move itself.
      checkTarget();
      this.host.store.moveThread(threadId, projectId);
      // What was allowed « pour ce fil » outside any project is asked again in the project.
      this.host.permissions.clearGrants(threadId);
      // In a git project the thread gets a branch of its own, like a thread started there:
      // its messages from before can then go back to the files as they were at the move.
      // Elsewhere it works in the project's folder, with no step back, as threads there do.
      const project = this.host.store.getProject(projectId)!;
      const own = this.host.withGit(project).git
        ? this.host.ownWorkspace(this.host.requireThread(threadId).title, threadId)
        : undefined;
      this.host.updateThread(threadId, {
        workspace: own,
        usage: undefined,
        canCompact: undefined,
        commands: undefined,
        status: "idle",
        error: null,
      });
      let tree: string | undefined;
      if (own) {
        try {
          await this.host.prepareWorkspace(threadId, project);
          const made = this.host.store.getThread(threadId)?.workspace;
          if (made) tree = await saveCheckpoint(made.path, movedRef(threadId));
        } catch {
          // Its folder is made at its next message instead; what came before has no way back.
        }
      }
      this.host.flushText(threadId);
      this.host.store.transaction(() => {
        for (const item of this.host.store.listItems(threadId)) {
          if (item.kind !== "user") continue;
          // The checkpoints of before were trees of the other folder's repository.
          const { checkpoint: _other, beforeMove: _was, ...rest } = item;
          this.host.store.putItem(
            threadId,
            tree ? { ...rest, checkpoint: tree, beforeMove: true } : rest,
          );
        }
        // With the rest: a stop in between leaves both or neither, and screens get one timeline.
        this.host.store.putItem(threadId, {
          id: `moved:${randomUUID()}`,
          kind: "moved",
          projectId,
          name: plainLabel(project.name),
          at: Date.now(),
        });
      });
      this.host.timelineCut(threadId);
    });
  }
}
