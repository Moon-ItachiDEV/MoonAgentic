// Exhaustive WebSocket ClientMessage router delegating to focused domain dispatchers.
import type {
  AgentChoice,
  Artifact,
  ClientMessage,
  FavoriteRef,
  InstalledSkill,
  Item,
  Mascot,
  PermissionMode,
  Project,
  ProjectQuotaRules,
  PullRequestInfo,
  PullRequestRemark,
  QuestionAnswer,
  ReviewFile,
  ServerMessage,
  Thread,
  ThreadQuota,
  WorkKind,
} from "@moonagentic/protocol";
import type { ActivityLog } from "../activity-log.ts";
import type { Agents } from "../agents.ts";
import type { AppUpdates } from "../app-update.ts";
import type { ArtifactLinks } from "../artifacts.ts";
import type { Bots } from "../bots.ts";
import type { BranchOwner } from "../branches.ts";
import type { AgentCatalog } from "../catalog.ts";
import type { Coordinators } from "../coordinator.ts";
import type { MergeForecast, ShipResult } from "../git.ts";
import type { Hermes } from "../hermes.ts";
import type { Planner } from "../planner.ts";
import type { ProjectLocks } from "../locks.ts";
import type { MemoryBook, MemoryContext } from "../memory.ts";
import type { PrReviews } from "../pr-review.ts";
import type { PublishedArtifacts } from "../published-artifacts.ts";
import type { Push } from "../push.ts";
import type { Quotas } from "../quotas.ts";
import type { RepoCache, SkillPlace, SkillRecords, SkillRuns } from "../skills.ts";
import type { Store } from "../store.ts";
import {
  handleIntegrationMessage,
  type IntegrationClientMessage,
} from "./dispatch-integrations.ts";
import { handleProjectMessage, type ProjectClientMessage } from "./dispatch-projects.ts";
import { handleThreadMessage, type ThreadClientMessage } from "./dispatch-threads.ts";
import type { Client, TextItem } from "./helpers.ts";
import type { HubPullRequests } from "./pull-requests.ts";

export interface DispatchHost {
  journey(client: Client, message: Extract<ClientMessage, { type: "journey" }>): void;
  readonly store: Store;
  readonly agents: Agents;
  readonly catalog: AgentCatalog;
  readonly locks: ProjectLocks;
  readonly coordinators: Coordinators;
  readonly reviews: PrReviews;
  readonly quotas: Quotas;
  readonly push: Push;
  readonly activity: ActivityLog;
  readonly hermes: Hermes;
  readonly bots: Bots;
  readonly planner: Planner;
  readonly memory: MemoryBook;
  readonly app: AppUpdates;
  readonly published: PublishedArtifacts;
  readonly artifactLinks: ArtifactLinks;
  readonly prService: HubPullRequests;
  readonly homeDir: string;
  readonly skillRecords: SkillRecords;
  readonly skillRepos: RepoCache;
  readonly skillRuns: SkillRuns;
  readonly skillsEnv: NodeJS.ProcessEnv;
  readonly skillsRemoteCommit: (repo: string, ref?: string) => Promise<string | undefined>;
  readonly removingProjects: Set<string>;
  readonly deletingThreads: Set<string>;
  readonly drafts: Map<string, { item: TextItem; dirty: boolean; timer?: NodeJS.Timeout }>;
  readonly isClosed: () => boolean;
  broadcast(message: ServerMessage): void;
  sendSnapshots(): void;
  lockedTogether(projectId: string): string[];
  assertProjectPathAllowed(resolved: string): void;
  createProject(name: string, rawPath: string): string;
  discussionsProject(): string;
  isDiscussions(projectId: string): boolean;
  skillPlace(projectId: string | undefined): SkillPlace;
  skillsReply(requestId: string): Extract<ServerMessage, { type: "skills" }>;
  allSkills(): InstalledSkill[];
  createVariant(message: Extract<ClientMessage, { type: "thread.variant" }>): Promise<string>;
  createThread(input: {
    projectId: string;
    agentId: string;
    permissionMode: PermissionMode;
    model?: string | undefined;
    settings?: Record<string, string> | undefined;
    isolated?: boolean | undefined;
    text: string;
    title?: string | undefined;
    parentId?: string | undefined;
    role?: Thread["role"] | undefined;
    worksIn?: string | undefined;
    byTeam?: boolean | undefined;
    openedBy?: string | undefined;
    taskKey?: string | undefined;
    work?: WorkKind | undefined;
    plan?: Thread["plan"] | undefined;
    held?: boolean | undefined;
    auto?: boolean | undefined;
    attachments?: string[] | undefined;
    bot?: string | undefined;
    pullRequest?: PullRequestInfo | undefined;
  }): string;
  startPrReview(input: {
    projectId: string;
    pr: string;
    reviewers: AgentChoice[];
    judge?: AgentChoice | undefined;
    supervised?: boolean | undefined;
  }): string;
  restartPrReview(threadId: string): void;
  publishPrReview(threadId: string): Promise<void>;
  triggerAutoReviewWatch(): void;
  openCoordinator(projectId: string, agentId: string, model?: string): string;
  admit(): void;
  sendByUser(
    threadId: string,
    text: string,
    attachments?: readonly string[],
    sentId?: string,
  ): void;
  resume(threadId: string, sentId?: string): void;
  queueMessage(
    threadId: string,
    text: string,
    from?: "coordinator" | "hermes" | "bot",
    fromBot?: string,
    mission?: string,
  ): string | undefined;
  editQueued(
    threadId: string,
    id: string,
    text: string,
    expected?: string,
    position?: number,
  ): void;
  watchPr(threadId: string, on: boolean): void;
  sendQueuedNow(threadId: string, id?: string, expected?: string): void;
  cancel(threadId: string): Promise<void>;
  cancelByUser(threadId: string, client: Client): Promise<void>;
  setModel(threadId: string, model: string): Promise<void>;
  setSetting(threadId: string, settingId: string, value: string): Promise<void>;
  review(threadId: string): Promise<{ files: ReviewFile[]; omitted?: number; revision?: string }>;
  rejectFile(threadId: string, file: string, from?: string): Promise<void>;
  forecast(threadId: string): Promise<MergeForecast>;
  syncWithBase(threadId: string): Promise<void>;
  ship(
    threadId: string,
    message: string,
    pr: boolean,
    files?: string[],
    title?: string,
    body?: string,
    byItsAgent?: boolean,
  ): Promise<ShipResult>;
  pullRequest(threadId: string): Promise<PullRequestInfo | undefined>;
  pullRequestToTakeOver(projectId: string, ref: string): Promise<PullRequestInfo>;
  pullRequestRemarks(
    threadId: string,
  ): Promise<{ pr: PullRequestInfo; remarks: PullRequestRemark[] } | undefined>;
  settleRemark(
    threadId: string,
    remarkId: string,
  ): Promise<{ pr: PullRequestInfo; remarks: PullRequestRemark[] } | undefined>;
  sendRemarks(threadId: string, ids: readonly string[]): Promise<void>;
  mergePullRequest(
    threadId: string,
    number: number,
    head: string,
    allowUntested?: boolean,
  ): Promise<PullRequestInfo | undefined>;
  pullRequestAt(url: string): Promise<PullRequestInfo | undefined>;
  restore(threadId: string, itemId: string, expected: string): Promise<void>;
  restorePreview(
    message: Extract<ClientMessage, { type: "thread.restorePreview" }>,
  ): Promise<import("@moonagentic/protocol").RestorePreview>;
  restoreFiles(message: Extract<ClientMessage, { type: "thread.restoreFiles" }>): Promise<void>;
  setArchived(threadId: string, archived: boolean): Promise<void>;
  deleteThread(threadId: string): Promise<void>;
  removeProject(projectId: string): Promise<void>;
  switchAgent(threadId: string, agentId: string): Promise<void>;
  quotaPreview(
    id: string,
    at: number,
    thread?: string,
    unknown?: boolean,
  ): import("@moonagentic/protocol").QuotaScenario[];
  handoff(
    message: Extract<ClientMessage, { type: "thread.handoff" }>,
  ): Promise<import("@moonagentic/protocol").HandoffReceipt>;
  controlActivity(
    client: Client,
    message: Extract<ClientMessage, { type: "project.controlActivity" }>,
  ): Promise<import("@moonagentic/protocol").ActivityPanel>;
  reviewProof(message: Extract<ClientMessage, { type: "thread.reviewProof" }>): Promise<string>;
  firstCheck(
    message: Extract<ClientMessage, { type: "first.check" }>,
  ): Promise<import("@moonagentic/protocol").FirstRunResult>;
  quotaRules(projectId: string): ProjectQuotaRules | undefined;
  setThreadQuota(threadId: string, quota: ThreadQuota | null): void;
  dropRelief(threadId: string): void;
  waitInsteadOfFallback(threadId: string): Promise<void>;
  moveThread(threadId: string, projectId: string): Promise<void>;
  compareAccess(threadId: string): import("@moonagentic/protocol").AccessComparison[];
  setPermissionMode(threadId: string, permissionMode: PermissionMode): void;
  noteCoordinatorAccess(projectId: string, permissionMode: PermissionMode): void;
  syncCoordinatorsAccess(permissionMode: PermissionMode): void;
  respondToPermission(threadId: string, itemId: string, optionId: string, followUp?: string): void;
  respondToQuestion(threadId: string, itemId: string, answers: QuestionAnswer[]): void;
  discover(agentId: string, projectId?: string): Promise<void>;
  setMascot(agentId: string, mascot: Mascot | null): void;
  reorderFavorites(order: FavoriteRef[]): void;
  projectOrder(): string[];
  reorderProjects(order: readonly string[]): void;
  indexSearchSoon(): void;
  folderOf(projectId: string, threadId?: string): string;
  gitProjectPath(projectId: string): string;
  branchOwners(): BranchOwner[];
  withGit(project: Project): Project;
  setPaused(project: Project, paused: boolean): Promise<void>;
  restartCoordinator(projectId: string): Promise<void>;
  archiveCoordinator(projectId: string): Promise<void>;
  wrote(write: () => void): boolean;
  flushAll(): void;
  opening(threadId: string): ServerMessage;
  changesSince(
    threadId: string,
    since: { epoch: string; rev: number; first: number } | undefined,
  ): ServerMessage | undefined;
  publishedOf(threads: Thread[]): Promise<{ artifacts: Artifact[]; from: Set<string> }>;
  memoryContext(): MemoryContext;
  lockedThread(threadId: string): boolean;
  requireLiveThread(threadId: string): Thread;
  requireThread(threadId: string): Thread;
  itemOf(threadId: string, itemId: string): Item | undefined;
  updateThread(threadId: string, patch: Parameters<Store["updateThread"]>[1]): void;
  localClones(): Promise<{
    parent: string;
    clones: { name: string; path: string; repo?: string; projectId?: string }[];
  }>;
}

const ROUTES: Record<ClientMessage["type"], "projects" | "threads" | "integrations"> = {
  ping: "integrations",
  "project.create": "projects",
  "project.discussions": "projects",
  "project.clone": "projects",
  "quotas.refresh": "integrations",
  "github.status": "projects",
  "github.login": "projects",
  "github.loginCancel": "projects",
  "github.logout": "projects",
  "local.clones": "projects",
  "workspace.pr": "projects",
  "workspace.mergePr": "projects",
  "github.pr": "projects",
  "workspace.prRemarks": "projects",
  "workspace.settleRemark": "projects",
  "workspace.sendRemarks": "projects",
  "github.repos": "projects",
  "thread.variant": "threads",
  "thread.create": "threads",
  "thread.leave": "threads",
  "thread.setUnread": "threads",
  "project.markRead": "projects",
  "thread.open": "threads",
  "thread.page": "threads",
  journey: "threads",
  "thread.send": "threads",
  "thread.queue": "threads",
  "thread.queueEdit": "threads",
  "thread.queueSend": "threads",
  "thread.watchPr": "threads",
  "coordinator.open": "threads",
  "thread.cancel": "threads",
  "thread.resume": "threads",
  "thread.quotaWait": "threads",
  "thread.quotaCancel": "threads",
  "item.revisions": "threads",
  "item.get": "threads",
  "thread.restorePreview": "threads",
  "thread.restoreFiles": "threads",
  "thread.restore": "threads",
  "thread.switchAgent": "threads",
  "thread.handoff": "threads",
  "thread.missionOrder": "threads",
  "thread.missionJournal": "threads",
  "thread.missionCriteria": "threads",
  "thread.missionFiles": "threads",
  "thread.missionBudget": "threads",
  "thread.reviewProof": "threads",
  "thread.compareAccess": "threads",
  "thread.setPermissionMode": "threads",
  "thread.setModel": "threads",
  "thread.setSetting": "threads",
  "thread.setArchived": "threads",
  "thread.delete": "threads",
  "project.rename": "projects",
  "project.setPinned": "projects",
  "project.setArchived": "projects",
  "project.reorder": "projects",
  "defaults.set": "integrations",
  "roleMascots.set": "integrations",
  "project.setDeleteMerged": "projects",
  "project.setAutoPull": "projects",
  "project.setAutoReview": "projects",
  "project.setPaused": "projects",
  "project.quotaPreview": "projects",
  "project.controlActivity": "projects",
  "project.delivery": "projects",
  "project.profile": "projects",
  "project.setQuotaRules": "projects",
  "project.setLook": "projects",
  "memory.list": "integrations",
  "memory.remember": "integrations",
  "memory.forget": "integrations",
  "memory.move": "integrations",
  "project.setup": "projects",
  "project.saveRules": "projects",
  "project.saveMemory": "projects",
  "project.linkClaude": "projects",
  "project.saveCommand": "projects",
  "project.removeCommand": "projects",
  "project.saveSkill": "projects",
  "project.removeSkill": "projects",
  "lock.setPin": "integrations",
  "lock.project": "integrations",
  "lock.unlock": "integrations",
  "lock.check": "integrations",
  "lock.reset": "integrations",
  "bots.open": "integrations",
  "bot.create": "integrations",
  "bot.update": "integrations",
  "bot.delete": "integrations",
  "bot.retry": "integrations",
  "bot.routines": "integrations",
  "bot.routineActive": "integrations",
  "bot.routineDelete": "integrations",
  "bot.routineRun": "integrations",
  "bot.files": "integrations",
  "bot.readFile": "integrations",
  "bot.settings": "integrations",
  "bot.templates": "integrations",
  "bot.share": "integrations",
  "bot.templateDelete": "integrations",
  "hermes.get": "integrations",
  "hermes.gateway": "integrations",
  "hermes.install": "integrations",
  "hermes.setModel": "integrations",
  "hermes.connect": "integrations",
  "hermes.cut": "integrations",
  "hermes.set": "integrations",
  "hermes.test": "integrations",
  "push.state": "integrations",
  "app.check": "integrations",
  "app.install": "integrations",
  "app.cancel": "integrations",
  "app.settings": "integrations",
  "push.subscribe": "integrations",
  "push.unsubscribe": "integrations",
  "artifacts.list": "projects",
  "artifacts.delete": "projects",
  "artifacts.setLibraries": "projects",
  "notifications.set": "integrations",
  "reading.share": "projects",
  "reading.list": "projects",
  "reading.resume": "projects",
  "artifacts.open": "projects",
  "file.open": "projects",
  "project.branches": "projects",
  "project.deleteBranches": "projects",
  "project.remove": "projects",
  "coordinator.setRoute": "threads",
  "coordinator.setRole": "threads",
  "discussions.setModel": "projects",
  "coordinator.restart": "threads",
  "coordinator.archive": "threads",
  "coordinator.setParallel": "threads",
  "server.setMaxTurns": "integrations",
  "review.start": "threads",
  "review.stop": "threads",
  "review.retry": "threads",
  "review.restart": "threads",
  "review.publish": "threads",
  "thread.setPinned": "threads",
  "thread.move": "threads",
  "thread.rename": "threads",
  "files.search": "projects",
  "skills.list": "integrations",
  "skills.find": "integrations",
  "skills.install": "integrations",
  "skills.previewUpdate": "integrations",
  "first.check": "integrations",
  "mcp.applyScope": "integrations",
  "skills.update": "integrations",
  "skills.checkUpdates": "integrations",
  "skills.setAgents": "integrations",
  "skills.move": "integrations",
  "skills.remove": "integrations",
  "skills.preview": "integrations",
  "skills.run": "integrations",
  "skills.runInput": "integrations",
  "skills.runStop": "integrations",
  "skills.runDismiss": "integrations",
  "skills.setUsage": "integrations",
  "composer.context": "threads",
  "composer.catalog": "threads",
  activity: "integrations",
  usage: "integrations",
  search: "threads",
  "agent.setMascot": "integrations",
  "favorites.toggle": "integrations",
  "favorites.reorder": "integrations",
  "mcp.add": "integrations",
  "mcp.setEnabled": "integrations",
  "mcp.setScope": "integrations",
  "mcp.remove": "integrations",
  "mcp.setAgents": "integrations",
  "mcp.tools": "integrations",
  "workspace.review": "projects",
  "workspace.rejectFile": "projects",
  "workspace.forecast": "projects",
  "workspace.files": "projects",
  "workspace.readFile": "projects",
  "workspace.sync": "projects",
  "workspace.ship": "projects",
  "agent.discover": "integrations",
  "agent.addCustom": "integrations",
  "agent.removeCustom": "integrations",
  "permission.respond": "threads",
  "question.respond": "threads",
  "planner.add": "integrations",
  "planner.procedure": "integrations",
  "planner.update": "integrations",
  "planner.run": "integrations",
  "planner.delete": "integrations",
};

export function dispatchClientMessage(
  host: DispatchHost,
  client: Client,
  message: ClientMessage,
): Promise<void> {
  switch (ROUTES[message.type]) {
    case "projects":
      return handleProjectMessage(host, client, message as ProjectClientMessage);
    case "threads":
      return handleThreadMessage(host, client, message as ThreadClientMessage);
    case "integrations":
      return handleIntegrationMessage(host, client, message as IntegrationClientMessage);
  }
}
