import { firstCheck } from "./first-run.ts";
import { DesktopActivity } from "./desktop-activity.ts";
import {
  checkReview,
  replaySelection,
  reviewForDisplay,
  withEvidence,
  type ReviewAction,
} from "./review-evidence.ts";
import { activityRows, selectActivity, type Control } from "./hub/control-activity.ts";
import { budgetAlerts } from "./hub/mission-budget.ts";
import { Journeys } from "./hub/journeys.ts";
import { verifyHandoff, type Handoff } from "./hub/handoff.ts";
import { readingProject } from "./hub/reading.ts";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, statSync, lstatSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type * as acp from "@agentclientprotocol/sdk";
import {
  DEFAULT_MAX_TURNS,
  inPlanMode,
  MAX_QUEUED_MESSAGES,
  queueRevision,
  isVideoMime,
  MEMORY_GLOBAL,
  MOONAGENTIC_REVIEW_CONTEXT,
  MOONAGENTIC_REVIEW_MARKER,
  packSnapshot,
  planModes,
  plannerCalendar,
  RESUME_TEXT,
  reviewAtWork,
  threadPullRequest,
  type ActivityPage,
  type Artifact,
  type ClientMessage,
  type ActivityPanel,
  type HandoffReceipt,
  type CoordinatorSettings,
  type CustomAgentInput,
  type Defaults,
  type FavoriteRef,
  type ImageRef,
  type InstalledSkill,
  type Item,
  type Mascot,
  type McpServerInput,
  type PendingQuestion,
  type PendingRequest,
  type PermissionMode,
  type Project,
  type ProjectQuotaRules,
  type PullRequestInfo,
  type PullRequestRemark,
  type QuestionAnswer,
  type QueuedMessage,
  type ReviewFile,
  type RoleMascots,
  type ServerMessage,
  type Snapshot,
  type PlanEntry,
  type Thread,
  type ThreadQuota,
  type WorkKind,
  type Workspace,
} from "@moonagentic/protocol";
import { ActivityLog } from "./activity-log.ts";
import type { AgentLaunch, Agents } from "./agents.ts";
import { AppUpdates } from "./app-update.ts";
import { ArtifactLinks } from "./artifacts.ts";
import { Attachments } from "./attachments.ts";
import { ensureVideoFrames, inspectVideoForThread } from "./video.ts";
import { backupBeforeUpdate } from "./backups.ts";
import { Bots } from "./bots.ts";
import { type BranchOwner, eachAtMost } from "./branches.ts";
import { AgentCatalog, agentCommands, PlanUnavailable } from "./catalog.ts";
import { Coordinators } from "./coordinator.ts";
import type { AgentProcessRef, DiagnosticsMonitor } from "./diagnostics.ts";
import { calledSkills, findSkills, mentionedFiles, promptLinks } from "./files.ts";
import {
  BRANCH_PREFIXES,
  branchExists,
  branchName,
  branchNameFree,
  canonicalPath,
  catchUpBranch,
  deleteBranch,
  dropCheckpoints,
  ensureWorktree,
  fetchPullRequest,
  forkPoint,
  freshStart,
  gitCommonDir,
  githubRemote,
  gitRootCommonDir,
  isGitRepo,
  isGitRepoAsync,
  pathsOverlap,
  removeWorktree,
  restoreCheckpoint,
  nothingPast,
  reviewChanges,
  samePath,
  saveCheckpoint,
  takenBranchNames,
  takeOverBranch,
  worktreeStart,
  type MergeForecast,
  type ShipResult,
} from "./git.ts";
import { remoteCommit } from "./github.ts";
import type { LoginResult } from "./github-account.ts";
import { Hermes } from "./hermes.ts";
import { Planner } from "./planner.ts";
import { HermesCli, hermesRunner } from "./hermes-cli.ts";
import {
  globalMemoryContext,
  historyBefore,
  historyDelta,
  parentPlanContext,
  projectMemoryContext,
} from "./history.ts";
import { plainLabel } from "./labels.ts";
import { defaultParent, findClones, usualRoots } from "./local-clones.ts";
import { ProjectLocks } from "./locks.ts";
import { mcpServersFor, RESERVED_MCP_NAME } from "./mcp.ts";
import { MemoryBook, type MemoryContext } from "./memory.ts";
import type { PlanCarry } from "./plan-carry.ts";
import { mergePlan, noteTool } from "./plan-steps.ts";
import { diffText, PrReviews, reviewPrompt, reviewStatus } from "./pr-review.ts";
import {
  formatGithubReviewComment,
  githubReviewStatus,
  pickAutoReviewTeam,
} from "./pr-review-github.ts";
import { PublishedArtifacts } from "./published-artifacts.ts";
import { localPullRequests, parsePullRequestUrl, type PullRequests } from "./pull-request.ts";
import { Push } from "./push.ts";
import { toolQuestions } from "./questions.ts";
import { Quotas } from "./quotas.ts";
import { redact } from "./redact.ts";
import { AgentSession, describe, needsSignIn, SettingTimeout } from "./session.ts";
import { AgentPool } from "./sessions.ts";
import {
  listSkills,
  RepoCache,
  SkillError,
  SkillRecords,
  SkillRuns,
  type SkillPlace,
} from "./skills.ts";
import { type Store, StorageRefused, storageTrouble, type ThreadPlace } from "./store.ts";
import { madeImages } from "./thread-files.ts";
import { type News, newsLine, WAIT_NOTICE_MS } from "./thread-news.ts";
import { light, TimelineLog } from "./timeline.ts";
import { TurnLine } from "./turn-line.ts";
import { ThreadClock, type WidgetData, widgetData } from "./widget.ts";
import { dropOldOrphans, sweepWorktrees } from "./worktree-sweep.ts";
import { previewRestore, restoreFiles } from "./hub/restore-preview.ts";
import { dispatchClientMessage, type DispatchHost } from "./hub/dispatch.ts";
import {
  ARCHIVED_PROJECTS,
  ARTIFACT_HINT,
  AUTO_REVIEW_PROJECTS,
  AUTO_REVIEWED_PRS,
  HIGHLIGHT_HINT,
  ARTIFACT_LIBRARIES,
  archiveRef,
  checkpointRef,
  cancelLogLine,
  clientSource,
  CLOSE_LIMIT_MS,
  COMPUTER_ONLY_MESSAGES,
  CONNECTION_CLOSED,
  COORDINATOR_ALLOWED,
  COORDINATOR_CUSTOM_ACCESS,
  COORDINATORS_SYNCED_DEFAULTS,
  DEFAULTS,
  defaultPermissionMode,
  DELETE_BATCH,
  FLUSH_MS,
  folderKey,
  FORCE_STOP_MS,
  IMAGES_ONLY,
  INDEX_PAUSE_MS,
  INDEX_STRETCH_MS,
  KEEP_MERGED_BRANCHES,
  leadOf,
  LOCKED_PROJECT,
  LOW_EFFORT,
  MAX_SENDS_KEPT,
  NO_AUTO_PULL,
  NO_GITHUB,
  NO_WORDS_RESULT,
  onceEach,
  ONLY_ON_COMPUTER,
  PAUSED_PROJECTS,
  PINNED_PROJECTS,
  PLAN_HINT,
  PLAN_TOOL,
  PR_IDLE_WATCH_MS,
  PR_WATCH_MS,
  PROJECT_LOOKS,
  PROJECT_ORDER,
  PROJECT_QUOTA,
  PULL_REQUEST_HINT,
  QUOTA_TICK_MS,
  REMOTE_CACHE_MS,
  REPORT_LIMIT,
  RESTART_WAIT_MS,
  RESULT_FILES,
  RESULT_LIMIT,
  resultLead,
  REVIEWER_ALLOWED,
  ROLE_MASCOTS,
  sentItemId,
  settingValues,
  START_TIMEOUT_MS,
  stoppedError,
  STORAGE_RETRY_MS,
  summaryOf,
  SWEEP_EVERY_MS,
  takenPullRequestHint,
  textFlushDelayMs,
  titleFrom,
  toolContent,
  WIDGET_QUOTA_WAIT_MS,
  within,
  workFolder,
  type Client,
  type HubOptions,
  type ProjectLook,
  type TextItem,
  type ToolItem,
  type TurnEnd,
} from "./hub/helpers.ts";
import { HubLifecycle } from "./hub/lifecycle.ts";
import {
  buildMemoryAuthor,
  buildMemoryContext,
  confirmMemoryWriteForThread,
  publishArtifactForThread,
  publishedOfThreads,
  type MemoryArtifactsHost,
  type MemoryAsk,
} from "./hub/memory-artifacts.ts";
import { HubPermissions } from "./hub/permissions.ts";
import { HubPullRequests } from "./hub/pull-requests.ts";
import { quotaStopped } from "./quota-relief.ts";
import { QuotaRelief } from "./hub/quota-relief.ts";
import {
  finishPendingRestores,
  pendingRestores,
  restoreThread,
  setPendingRestore,
  type RestoreHost,
} from "./hub/restore.ts";
import {
  assertProjectPathAllowed as assertProjectPathAllowedFor,
  filterServerMessage,
  lockedTogetherIds,
  projectsNamedInMessage,
  refuseLockedMessage,
  type VisibilityHost,
} from "./hub/visibility.ts";

export {
  ARTIFACT_HINT,
  COORDINATOR_ALLOWED,
  HIGHLIGHT_HINT,
  leadOf,
  PLAN_HINT,
  PULL_REQUEST_HINT,
  resultLead,
  REVIEWER_ALLOWED,
  summaryOf,
  takenPullRequestHint,
  textFlushDelayMs,
  type Client,
  type HubOptions,
};

/** Said to a message sent to a thread while its helper works in its folder. */
const HELPER_BUSY =
  "Un autre agent fait une étape de ce fil : ton message partira quand il aura fini.";
/** Told to a thread's agent before its helper's report, so it knows who speaks. */
const HELPER_CONTEXT =
  "Le message qui suit vient de MoonAgentic, pas de l'utilisateur : c'est le rapport de l'agent à qui tu as confié une étape avec delegate_step.";

export class Hub {
  private readonly store: Store;
  private readonly agents: Agents;
  private readonly clients = new Set<Client>();
  /** The agents running for threads. */
  private readonly pool: AgentPool;
  private readonly turns = new Map<string, Promise<void>>();
  /** Threads whose running turn was asked to stop. */
  private readonly cancelled = new Set<string>();
  /** Threads whose running turn the user explicitly stopped via `thread.cancel`. */
  private readonly userCancelled = new Set<string>();
  /** Threads whose active turn completed `session.prompt()`, ready to advance their session watermark. */
  private readonly promptedTurns = new Set<string>();
  /** Threads whose turn was stopped so that a message that waits goes at once. */
  private readonly sendAfterStop = new Set<string>();
  /** Helpers the user stopped, and whether the thread's first waiting message goes after. */
  private readonly stoppedHelpers = new Map<string, boolean>();
  /** Helper report waiting for its parent's current turn to finish before being sent. */
  private readonly pendingHelperReports = new Map<string, string>();
  private readonly helperSources = new Map<string, { threadId: string; userId: string }[]>();
  /** Turns started by a coordinator, a review or a planned task that wait for a place. */
  private readonly line = new TurnLine();
  /** Kills the agent of each thread asked to stop, if its turn has not ended in time. */
  private readonly forceStops = new Map<string, NodeJS.Timeout>();
  private readonly forceStopMs: number;
  /** Threads waiting on the user, until their coordinator hears of it. */
  private readonly waitNotices = new Map<string, NodeJS.Timeout>();
  /** The turn of each thread whose wait its coordinator already heard of: once a turn. */
  private readonly waitNoticed = new Map<string, string>();
  private readonly waitNoticeMs: number;
  /** Steps under way (a push, a step back, a hand-off), awaited before the server stops. */
  private readonly steps = new Set<Promise<unknown>>();
  /** Identifies the running turn, so a turn's plan and text stay separate from the next. */
  private readonly turnIds = new Map<string, string>();
  /**
   * The latest turn of each thread, kept once it ended: what its agent still sends about a
   * call of it (it may go on after its turn's end) reaches that call's card, and no older one.
   */
  private readonly lastTurnIds = new Map<string, string>();
  /** Threads whose running turn the user started with their own message. */
  private readonly userTurns = new Set<string>();
  /**
   * Coordinators in plan mode that ended a turn of the user's with their plan, and when: the
   * user's next message answers it, and when it says go, the coordinator acts on it. A
   * message written before that moment, kept while the coordinator answered, answers nothing.
   */
  private readonly planShown = new Map<string, number>();
  /** Coordinators the user's go carried past plan mode: they leave it once the turn ends. */
  private readonly planApproved = new Set<string>();
  /** What the user said with a refusal, by thread: their next message, once the turn is over. */
  private readonly followUps = new Map<string, string>();
  /** Archived threads currently restoring their workspace to come back out of the archive. */
  private readonly unarchiving = new Set<string>();

  /** MoonAgentic's own private data folder, when passed by the server. */
  private readonly dataDir: string | undefined;
  /** Where threads with their own branch get their worktree. */
  private readonly worktreesDir: string;
  /** The images sent with messages. */
  readonly attachments: Attachments;
  /** The artifacts agents published, version by version. */
  readonly published: PublishedArtifacts;
  /** The notifications sent to phones while MoonAgentic is closed. */
  readonly push: Push;
  /** The history of what happened, for Réglages › Activité. */
  readonly activity: ActivityLog;
  /** Hermes Agent, driven from Discord. */
  readonly hermes: Hermes;
  /** The bots: Hermes agents made in MoonAgentic, each its own Hermes profile. */
  readonly bots: Bots;
  /** The Planner: what leaves at its hour, written to its project's coordinator. */
  readonly planner: Planner;
  /** Réglages › Mémoire: the shared memories, and what MoonAgentic sees of their notes. */
  readonly memory: MemoryBook;
  /** The permission requests asking to write a project's shared memory, by item id. */
  private readonly memoryAsks = new Map<string, MemoryAsk>();
  /** Since when each thread waits or works, for the iPhone widgets. */
  private readonly threadClock = new ThreadClock();
  /** MoonAgentic's own version and updates. */
  readonly app: AppUpdates;
  /** The projects locked with /lock, and the code that opens them. */
  readonly locks: ProjectLocks;
  /** The addresses artifacts are shown from, each for one thread's folder. */
  readonly artifactLinks = new ArtifactLinks(
    (id) => {
      const thread = this.store.getThread(id);
      // A locked project's files are not shown either, even from an address given before.
      return thread && !thread.archived && !this.locks.isLocked(thread.projectId)
        ? thread.workspace
        : undefined;
    },
    Date.now,
    // The files its answers name stay to be seen in a resolved thread, which is read again.
    (id) => {
      const thread = this.store.getThread(id);
      return !!thread && !this.locks.isLocked(thread.projectId);
    },
  );
  /**
   * Threads busy with their branch or their agent (a push, a step back, a hand-off), with
   * what to answer a message or another such step meanwhile.
   */
  private readonly busy = new Map<string, string>();
  private readonly changing = new Set<string>();
  private readonly verifying = new Set<string>();
  private readonly queuedDuringChange = new Set<string>();
  /** Threads currently mid-Hub.send() before `turns.set()`, guarded against synchronous re-entry. */
  private readonly startingTurns = new Set<string>();
  /** Whether each project's folder is in a git repository, checked once. */
  private readonly gitProjects = new Map<string, boolean>();
  /** Projects being removed, which take no new thread meanwhile. */
  private readonly removingProjects = new Set<string>();
  /** Threads whose items are being deleted in batches: exports/pages fail instead of returning a half-deleted timeline. */
  private readonly deletingThreads = new Set<string>();
  /** Temporary `.removing-*` worktree folders currently being deleted in the background. */
  private readonly deletingWorktrees = new Set<string>();
  /** Review threads currently publishing their verdict/comment to GitHub. */
  private readonly publishingReviews = new Set<string>();
  /** In-flight `pending` GitHub commit status calls, awaited before posting a final status. */
  private readonly pendingReviewStatus = new Map<string, Promise<void>>();
  /** The text each thread's agent is streaming, ahead of what is written down. */
  /** Names this run of the server: a screen's mark from another run means nothing here. */
  private readonly epoch = randomUUID();
  /** What changed in each timeline since the server started. */
  private readonly logs = new Map<string, TimelineLog>();
  /** Above every change number a forgotten log gave: where a new log starts. */
  private logsFrom = 0;
  private readonly drafts = new Map<
    string,
    { item: TextItem; dirty: boolean; timer?: NodeJS.Timeout }
  >();
  private readonly journeys = new Journeys();
  private desktopActivity?: DesktopActivity;
  private closed = false;
  private indexTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Why the database refuses writes right now, in the user's words, while a cause outside
   * the server lasts (a full disk, another program holding the file). The server goes on:
   * stopping would cut every agent, and it could not start again either.
   */
  private storageDown: string | undefined;
  private storageTimer: NodeJS.Timeout | undefined;
  private readonly storageRetryMs: number;
  /**
   * What an agent sent that the database refused (its text, its tools, its questions), by
   * item, in the order it came: written in that order once writes pass again, and shown
   * meanwhile as if it were written.
   */
  private readonly unsaved = new Map<string, { threadId: string; item: Item }>();
  /** How the turns whose end could not be written ended, by thread, to write then too. */
  private readonly unsettled = new Map<string, TurnEnd>();
  /** What a bot's queued message tells its agent first, by queued message id. */
  private readonly botContexts = new Map<string, string>();

  /** The user's home folder, where agents keep their personal skills. */
  private readonly homeDir: string;
  /** Where the skills MoonAgentic installed came from. */
  private readonly skillRecords: SkillRecords;
  private readonly skillRepos: RepoCache;
  private readonly skillRuns: SkillRuns;
  private readonly skillsEnv: NodeJS.ProcessEnv;
  private readonly skillsRemoteCommit: (repo: string, ref?: string) => Promise<string | undefined>;
  private readonly pullRequests: () => PullRequests | undefined | Promise<PullRequests | undefined>;
  private readonly resolveGithubRemote: (dir: string) => Promise<string | undefined>;
  private readonly prIdleWatchMs: number;
  private readonly remoteCacheMs: number;
  /** The tool behind each call of a turn, by thread, for agents that name it. */
  private readonly toolNames = new Map<string, Map<string, string>>();
  /** Optional runtime crash & performance monitor attached by the server. */
  private diagnostics: DiagnosticsMonitor | undefined;
  /** Discreet notice broadcast to clients while RAM Guard sees critically low system memory. */
  private memoryNotice: string | null = null;
  /** The projects' coordinators. */
  readonly coordinators: Coordinators;
  /** Where this server answers a coordinator's bridge, once it listens. */
  get coordinatorUrl(): string | undefined {
    return this.coordinators.url;
  }
  set coordinatorUrl(url: string | undefined) {
    this.coordinators.url = url;
  }
  /** The turns bringing the project's folder up to GitHub: a stop lets each go at once. */
  private readonly catchingUp = new Map<string, () => void>();
  private sweepTimer: NodeJS.Timeout | undefined;
  /** Automatic quota fallback, wait-for-reset, and periodic return controller. */
  private readonly quotaRelief: QuotaRelief;
  /** Git review, shipping, pull-request polling/auto-fix, remarks, and GitHub issues controller. */
  private readonly prService: HubPullRequests;
  /** Permission requests, auto-approval rules, elicitation forms, and user confirmations controller. */
  private readonly permissions: HubPermissions;
  /** Thread and project lifecycle controller (archive, delete, removeProject, switchAgent, moveThread). */
  private readonly lifecycle: HubLifecycle;

  // Thin forwarding accessors preserving internal test hooks on Hub after submodule extraction.
  private get threadGrants() {
    return this.permissions.threadGrants;
  }
  private get prFixing() {
    return this.prService.prFixing;
  }
  private get quotaThreads() {
    return this.quotaRelief.threads;
  }
  private get quotaRetryAt() {
    return this.quotaRelief.retryAt;
  }
  private roleBackupOf(thread: Thread, own: FavoriteRef) {
    return this.quotaRelief.roleBackupOf(thread, own);
  }

  constructor(store: Store, agents: Agents, options: HubOptions) {
    this.store = store;
    this.locks = new ProjectLocks(store, undefined, () => store.listProjects().map((p) => p.id));
    this.agents = agents;
    this.dataDir = options.dataDir;
    this.worktreesDir = options.worktreesDir;
    this.attachments = new Attachments(
      options.attachmentsDir ?? path.join(path.dirname(options.worktreesDir), "attachments"),
    );
    this.published = new PublishedArtifacts(
      options.artifactsDir ?? path.join(path.dirname(options.worktreesDir), "artifacts"),
    );
    this.forceStopMs = options.forceStopMs ?? FORCE_STOP_MS;
    this.waitNoticeMs = options.waitNoticeMs ?? WAIT_NOTICE_MS;
    this.storageRetryMs = options.storageRetryMs ?? STORAGE_RETRY_MS;
    this.pool = new AgentPool({
      idleMs: options.idleMs,
      maxLiveAgents: options.maxLiveAgents,
      busy: (id) =>
        this.turns.has(id) ||
        this.busy.has(id) ||
        this.verifying.has(id) ||
        this.permissions.hasWaiting(id),
      running: (id) => this.turns.has(id),
      closed: () => this.closed,
      steps: this.steps,
    });
    this.homeDir = options.homeDir ?? os.homedir();
    this.skillsEnv = options.skillsEnv ?? process.env;
    this.skillsRemoteCommit =
      options.skillsRemoteCommit ??
      ((repo, ref) => remoteCommit(`https://github.com/${repo}.git`, ref));
    this.skillRecords = new SkillRecords(
      options.dataDir ? path.join(options.dataDir, "skills.json") : undefined,
    );
    this.skillRepos = new RepoCache(options.cloneSkills);
    this.skillRuns = new SkillRuns((runId, part) =>
      this.broadcast({ type: "skillRun", runId, ...part }),
    );
    this.pullRequests = options.pullRequests ?? (() => localPullRequests());
    this.resolveGithubRemote = options.resolveGithubRemote ?? githubRemote;
    this.prIdleWatchMs = options.prIdleWatchMs ?? PR_IDLE_WATCH_MS;
    this.remoteCacheMs = options.remoteCacheMs ?? REMOTE_CACHE_MS;
    const watchMs = options.prWatchMs ?? PR_WATCH_MS;
    this.prService = new HubPullRequests({
      store: this.store,
      activity: () => this.activity,
      locks: this.locks,
      clients: this.clients,
      turns: this.turns,
      busy: this.busy,
      steps: this.steps,
      removingProjects: this.removingProjects,
      deletingThreads: this.deletingThreads,
      unarchiving: this.unarchiving,
      prIdleWatchMs: this.prIdleWatchMs,
      remoteCacheMs: this.remoteCacheMs,
      pullRequests: () => this.pullRequests(),
      resolveGithubRemote: (dir) => this.resolveGithubRemote(dir),
      isClosed: () => this.closed,
      requireThread: (threadId) => this.requireThread(threadId),
      requireLiveThread: (threadId) => this.requireLiveThread(threadId),
      isDiscussions: (projectId) => this.isDiscussions(projectId),
      lockedThread: (threadId) => this.lockedThread(threadId),
      groupActive: (threadId) => this.groupActive(threadId),
      gitProjectPath: (projectId) => this.gitProjectPath(projectId),
      withGit: (project) => this.withGit(project),
      branchOwners: () => this.branchOwners(),
      updateThread: (threadId, patch) => this.updateThread(threadId, patch),
      putItem: (threadId, item, hold) => this.putItem(threadId, item, hold),
      wrote: (write) => this.wrote(write),
      exclusive: (threadId, reason, work, allowDuringTurn) =>
        this.exclusive(threadId, reason, work, allowDuringTurn),
      send: (threadId, msg, context, byTeam, from, auto) =>
        this.send(threadId, msg, context, byTeam, from, auto),
      goOn: (threadId, cancelled, failed, atOnce) => this.goOn(threadId, cancelled, failed, atOnce),
      setArchived: (threadId, archived) => this.setArchived(threadId, archived),
      confirmWithUser: (threadId, title, signal, onAsk) =>
        this.confirmWithUser(threadId, title, signal, onAsk),
      autoReviewProjects: () => this.autoReviewProjects(),
      maybeAutoReview: (projectId, repo, openPrs) => this.maybeAutoReview(projectId, repo, openPrs),
    });
    this.prService.startWatch(watchMs, () => this.watchPullRequests({ scheduled: true }));
    this.catalog = new AgentCatalog(store, agents, (m) => this.broadcast(m), this.homeDir);
    this.permissions = new HubPermissions({
      store: this.store,
      catalog: this.catalog,
      activity: () => this.activity,
      turns: this.turns,
      cancelled: this.cancelled,
      followUps: this.followUps,
      toolNames: this.toolNames,
      coordinatorUrl: () => this.coordinatorUrl,
      requireThread: (threadId) => this.requireThread(threadId),
      isDiscussions: (projectId) => this.isDiscussions(projectId),
      itemOf: (threadId, itemId) => this.itemOf(threadId, itemId),
      putItem: (threadId, item, hold) => this.putItem(threadId, item, hold),
      updateThread: (threadId, patch) => this.updateThread(threadId, patch),
      wrote: (write) => this.wrote(write),
      broadcast: (message) => this.broadcast(message),
      admit: () => this.admit(),
      noticeWaiting: (threadId) => this.noticeWaiting(threadId),
      approvePlan: (coordinatorId) => this.approvePlan(coordinatorId),
      cardTurn: (threadId) => this.cardTurn(threadId),
      upsertTool: (threadId, update) => this.upsertTool(threadId, update),
      noteToolName: (threadId, update) => this.noteToolName(threadId, update),
    });
    this.push = new Push(store, {
      hasPin: () => this.locks.hasPin(),
      // A bot's conversation notifies as its bot asks.
      bots: () => this.bots?.list() ?? [],
      ...(options.pushSend ? { send: options.pushSend } : {}),
      onError: (error) => console.error("Notifications push :", error),
      // A locked project's thread titles stay on this computer.
      quiet: (projectId) => this.locks.isLocked(projectId),
      archived: (projectId) =>
        this.store.getSetting<string[]>(ARCHIVED_PROJECTS, []).includes(projectId),
      cancelled: (threadId) => this.cancelled.has(threadId),
      ...(options.shell
        ? {
            onComputerNotice: (notice, mutedAs) =>
              options.shell?.send({
                moon: "notice.show",
                notice: {
                  title: notice.title,
                  body: notice.body,
                  tag: notice.tag,
                  threadId: notice.threadId,
                },
                mutedAs,
              }),
            onNoticeSettled: (tag) => options.shell?.send({ moon: "notice.close", tag }),
          }
        : {}),
    });
    this.syncCoordinatorsOnStartup();
    const initialThreads = store.listThreads();
    this.push.know(initialThreads);
    this.hermes = new Hermes(
      {
        getSetting: (key, fallback) => store.getSetting(key, fallback),
        setSetting: (key, value) => store.setSetting(key, value),
        // As the app sees them: archived, a git repository.
        projects: () => {
          const settings = this.projectSettings();
          return store.listProjects().map((p) => this.withGit(p, settings));
        },
        threads: () => store.listThreads(),
        thread: (id) => store.getThread(id),
        items: (id) => this.items(id),
        markRelayed: (threadId, itemId) => {
          const thread = this.store.getThread(threadId);
          if (!thread || thread.archived) return;
          const item = this.store.getItem(threadId, itemId);
          if (item?.kind === "user" && !item.relayed) {
            this.putItem(threadId, { ...item, relayed: true });
          }
        },
        running: (id) => this.turns.has(id) || this.busy.has(id),
        whenIdle: (id) => this.whenIdle(id),
        sendFromHermes: (id, text) => this.sendFromHermes(id, text),
        pendingRequests: () => this.pendingRequests(),
        pendingQuestions: () => this.pendingQuestions(),
        respondToPermission: (threadId, itemId, optionId) =>
          this.respondToPermission(threadId, itemId, optionId),
        respondToQuestion: (threadId, itemId, answers) =>
          this.respondToQuestion(threadId, itemId, answers),
        closed: (id) =>
          this.locks.isLocked(id) || this.removingProjects.has(id) || this.isDiscussions(id),
        quiet: (id) => this.locks.isLocked(id),
        broadcast: (m) => this.broadcast(m),
        url: () => this.coordinators.url,
        cli: () => {
          if (options.hermesRunner) return new HermesCli(options.hermesRunner);
          try {
            return new HermesCli(hermesRunner(this.agents.launch("hermes").command));
          } catch {
            return undefined;
          }
        },
      },
      options.dataDir,
      options.webhookSend,
      options.hermesGatewayMs,
      options.hermesPollMs,
    );
    this.hermes.know(initialThreads);
    this.memory = new MemoryBook(store, (info) => {
      if (info?.threadId && this.lockedThread(info.threadId)) return;
      if (
        info?.scopes?.length &&
        info.scopes.every((s) => s !== MEMORY_GLOBAL && this.locks.isLocked(s))
      ) {
        return;
      }
      this.broadcast({ type: "memoryChanged" });
    });
    this.bots = new Bots(
      {
        getSetting: (key, fallback) => store.getSetting(key, fallback),
        setSetting: (key, value) => store.setSetting(key, value),
        broadcast: (m) => this.broadcast(m),
        hermesReady: () => {
          if (options.hermesRunner) return true;
          return !!this.catalog.list().find((a) => a.id === "hermes")?.available;
        },
        runner: () => {
          if (options.hermesRunner) return options.hermesRunner;
          try {
            return hermesRunner(this.agents.launch("hermes").command);
          } catch {
            return undefined;
          }
        },
        discussions: () => {
          const projectId = this.discussionsProject();
          return { projectId, folder: this.store.getProject(projectId)!.path };
        },
        createThread: (input) =>
          this.createThread({
            projectId: input.projectId,
            agentId: "hermes",
            permissionMode: input.permissionMode,
            text: "",
            title: input.title,
            bot: input.botId,
          }),
        deleteThread: async (id) => {
          // A bot at work is stopped first: its deletion was asked for, and confirmed. Its turn
          // ends whatever its agent answers: one that does not stop is killed (`forceStopAfter`).
          const turn = this.turns.get(id);
          if (turn) {
            await this.cancel(id).catch(() => undefined);
            await turn.catch(() => undefined);
          }
          await this.deleteThread(id);
        },
        thread: (id) => this.store.getThread(id),
        rename: (id, title) => this.updateThread(id, { title }),
        setPermission: (id, mode) => this.setPermissionMode(id, mode),
        setModel: (id, model) => this.setModel(id, model),
        setUnread: (id, unread) => this.updateThread(id, { unread }),
        restartAgent: async (id) => {
          if (this.turns.has(id)) return;
          const stopped = this.pool.stop(id);
          this.coordinators.dropCoordinatorAccess(id);
          await stopped;
        },
        items: (id) => this.items(id),
        putItem: (id, item) => this.putItem(id, item),
        deliver: (id, text, fromBot, context, mission) =>
          this.sendFromBot(id, text, fromBot, context, mission),
        lastReply: (id) => this.lastReply(id),
        news: (id, summary) => {
          const thread = this.store.getThread(id);
          if (!thread) return;
          const seen = [...this.clients].some((c) => c.openThreadIds?.has(id));
          this.updateThread(id, {
            summary: summaryOf(summary) ?? summary.slice(0, 200),
            ...(seen ? {} : { unread: true }),
          });
        },
      },
      { pollMs: options.botsPollMs ?? 60_000 },
    );
    this.threadClock.know(initialThreads);
    const backupsDir =
      options.backupsDir ?? path.join(path.dirname(options.worktreesDir), "backups");
    this.app = new AppUpdates({
      settings: store,
      broadcast: (m) => this.broadcast(m),
      working: () => this.turns.size,
      said: () => this.flushed(),
      backup: async (version) => {
        const file = await backupBeforeUpdate(store, backupsDir, version);
        console.log(`Copie de la base avant la mise à jour : ${file}`);
      },
      // Said of no project: a locked one keeps its secrets.
      notify: (title, body) => {
        this.push.tellApp({ tag: "app-update", threadId: "", title, body, kind: "update" });
      },
      ...(options.shell ? { shell: options.shell } : {}),
      ...(options.appGit ? { git: options.appGit } : {}),
    });
    this.quotas = new Quotas({
      readers: options.quotaReaders ?? {},
      available: () =>
        this.catalog
          .list()
          .filter((a) => a.available)
          .map((a) => a.id),
      broadcast: (m) => this.broadcast(m),
      active: () => this.clients.size > 0,
    });
    this.quotas.start(options.quotaEveryMs);
    this.reviews = new PrReviews({
      thread: (id) => this.store.getThread(id),
      threads: () => this.store.listThreads(),
      createThread: (input) => this.createThread({ ...input, byTeam: true }),
      send: (id, text) => this.send(id, text, undefined, true),
      cancel: (id) => this.cancel(id),
      setReview: (id, prReview) => {
        const prev = this.store.getThread(id)?.prReview;
        this.updateThread(id, { prReview });
        if (!prReview.publishToGithub || prev?.phase === prReview.phase) return;
        if (prReview.phase === "done") {
          const step = this.publishPrReview(id, { silent: true });
          this.steps.add(step);
          void step.finally(() => this.steps.delete(step));
        } else if (
          (prReview.phase === "failed" || prReview.phase === "stopped") &&
          prReview.repo &&
          prReview.head
        ) {
          this.markReviewStatusError(
            id,
            prReview.repo,
            prReview.head,
            prReview.phase === "stopped"
              ? "Revue MoonAgentic arrêtée"
              : "Revue MoonAgentic en échec",
          );
        }
      },
      lastReply: (id) => this.lastReply(id),
    });
    this.coordinators = new Coordinators(store, {
      catalog: this.catalog,
      broadcast: (m) => this.broadcast(m),
      checkAgent: (id) => void this.agents.launch(id),
      removing: (id) => this.removingProjects.has(id),
      outsideProjects: (id) => this.isDiscussions(id),
      running: (id) => this.turns.has(id),
      dropRelief: (id) => this.dropRelief(id),
      changing: (id) => this.changing.has(id),
      switchAgent: (...args) => this.switchAgent(...args),
      planCarryTo: (...args) => this.planCarryTo(...args),
      setModel: (...args) => this.setModel(...args),
      setSetting: (id, settingId, value) => this.setSetting(id, settingId, value),
      turnOf: (id) => this.turnIds.get(id),
      approvePlan: (id) => this.approvePlan(id),
      reviewContext: (id) => this.reviewContext(id),
      updateThread: (id, patch) => this.updateThread(id, patch),
      pullRequestToTakeOver: (projectId, ref) => this.pullRequestToTakeOver(projectId, ref),
      threadOnPullRequest: (projectId, branch) => this.threadOnPullRequest(projectId, branch),
      items: (id) => this.items(id),
      putItem: (id, item) => this.putItem(id, item),
      requireThread: (id) => this.requireThread(id),
      pendingRequests: () => this.pendingRequests(),
      createThread: (input) => this.createThread(input),
      dropHalfOpened: (id) => this.dropHalfOpened(id),
      send: (...args) => this.send(...args),
      queueMessage: (...args) => this.queueMessage(...args),
      helping: (id) => this.helping(id),
      cancel: (id) => this.cancel(id),
      whenIdle: (id) => this.whenIdle(id),
      setArchived: (id, archived) => this.setArchived(id, archived),
      discover: (agentId, projectId) => this.discover(agentId, projectId),
      memoryRead: (scopes, threadId) =>
        this.wrote(() => this.memory.read(scopes, threadId, "read")),
      memoryWritten: (projectId, threadId, before, after) =>
        this.memory.written(projectId, before, after, this.memoryAuthor(threadId)),
      globalMemory: () => this.memory.text(MEMORY_GLOBAL),
      confirmMemoryWrite: (threadId, content, replace, signal) =>
        this.confirmMemoryWrite(threadId, content, replace, signal),
      publishArtifact: (threadId, input) => this.publishArtifact(threadId, input),
      inspectVideo: (threadId, input) => {
        const caller = this.store.getThread(threadId);
        const parent =
          caller?.role === "helper" && caller.parentId
            ? this.store.getThread(caller.parentId)
            : undefined;
        const ownerId =
          parent &&
          parent.projectId === caller!.projectId &&
          !this.attachments.find(threadId, input.videoId)
            ? parent.id
            : threadId;
        return inspectVideoForThread(this.attachments, ownerId, input);
      },
      openPullRequest: (threadId, input, signal) =>
        this.openPullRequestForAgent(threadId, input, signal),
      listIssues: (threadId, query) => this.listIssuesForAgent(threadId, query),
      openIssue: (threadId, input, signal) => this.openIssueForAgent(threadId, input, signal),
      botMode: (threadId) => this.bots.bridgeMode(threadId),
      botTool: (threadId, tool, input) => this.bots.tool(threadId, tool, input),
      plannerAccess: (coordinatorId) => this.planner.accessFor(coordinatorId),
      plannerOpened: (coordinatorId, threadId) => this.planner.opened(coordinatorId, threadId),
    });
    this.planner = new Planner({
      tasks: () => store.listPlannerTasks(),
      put: (task) => store.putPlannerTask(task),
      putPlan: (tasks) =>
        store.transaction(() => {
          for (const task of tasks) store.putPlannerTask(task);
        }),
      drop: (id) => store.deletePlannerTask(id),
      project: (id) => store.getProject(id),
      closed: (id) =>
        this.locks.isLocked(id)
          ? "Ce projet est verrouillé"
          : this.removingProjects.has(id)
            ? "Ce projet est en cours de suppression"
            : this.isDiscussions(id)
              ? "Les discussions hors projet n'ont pas de coordinateur"
              : undefined,
      thread: (id) => store.getThread(id),
      coordinator: (projectId) =>
        store
          .listThreads()
          .find((t) => t.projectId === projectId && t.kind === "coordinator" && !t.archived),
      running: (id) => this.turns.has(id) || this.startingTurns.has(id) || this.busy.has(id),
      free: (id) =>
        !this.turns.has(id) &&
        !this.startingTurns.has(id) &&
        !this.busy.has(id) &&
        !this.storageDown &&
        !this.app.switching &&
        !store.getThread(id)?.suspension &&
        !store.getThread(id)?.queue?.length,
      send: (threadId, text, itemId, note) => this.sendFromPlanner(threadId, text, itemId, note),
      items: (id) => this.items(id),
      asks: (id) =>
        this.pendingRequests().some((r) => r.threadId === id)
          ? "permission"
          : this.pendingQuestions().some((q) => q.threadId === id)
            ? "question"
            : undefined,
      changed: (tasks) =>
        this.broadcast({ type: "planner", tasks: plannerCalendar(tasks, Date.now()) }),
      now: () => Date.now(),
    });
    store.recoverAfterRestart();
    store.forgetRemoved();
    // A helper the stop caught, done or cut short: its thread hears it once the hub is up,
    // and goes on. Else it would stay at work for good, waiting on a report that never comes.
    const helped = store.listThreads().filter((t) => t.helper);
    if (helped.length) {
      setTimeout(() => {
        if (this.closed) return;
        for (const { id, helper } of helped) {
          const h = store.getThread(helper!);
          if (h && !h.archived && h.parentId === id) {
            this.helperEnded(h, false, h.status !== "idle");
          } else this.wrote(() => this.updateThread(id, { helper: null }));
        }
      }, 0).unref();
    }
    // The missions between bots those turns were: their cards stop saying they run.
    this.bots.recover();
    // The turns the stop cut short are errors now, said by no broadcast: seen as at work, the
    // next change of their thread would tell the phone of an error at each restart.
    const recoveredThreads = store.listThreads();
    this.push.know(recoveredThreads);
    this.hermes.know(recoveredThreads);
    this.threadClock.know(recoveredThreads);
    this.activity = new ActivityLog(store, {
      // Only a word: each window asks for the lines it may see; locked entries stay silent.
      onAdded: (entry) => {
        if (entry.projectId && this.locks.isLocked(entry.projectId)) return;
        if (entry.threadId && this.lockedThread(entry.threadId)) return;
        this.broadcast({ type: "history" });
      },
      cancelled: (threadId) => this.cancelled.has(threadId) || this.closed,
    });
    this.activity.start(recoveredThreads, store.listDevices());
    // Probe each project's git repository asynchronously in parallel while the server starts
    // listening, so the first client snapshot does not block the event loop with sync git spawns.
    this.warmGitProjects();
    // Messages the index does not have yet: all of them, the first time after an update.
    this.indexSearchSoon();
    this.reviews.recover();
    this.quotaRelief = new QuotaRelief({
      store: this.store,
      catalog: this.catalog,
      quotas: this.quotas,
      coordinators: this.coordinators,
      turns: this.turns,
      busy: this.busy,
      steps: this.steps,
      isClosed: () => this.closed,
      isProjectPaused: (projectId) => this.paused(projectId),
      quotaRules: (projectId) => this.quotaRules(projectId),
      updateThread: (threadId, patch) => this.updateThread(threadId, patch),
      wrote: (write) => this.wrote(write),
      asEnded: (thread) => this.asEnded(thread),
      lastTurn: (threadId) => this.lastTurn(threadId),
      requireLiveThread: (threadId) => this.requireLiveThread(threadId),
      switchAgent: (threadId, agentId, model, effort) =>
        this.switchAgent(threadId, agentId, true, model, effort),
      setModel: (threadId, model, effort) => this.setModel(threadId, model, effort),
      setSetting: (threadId, id, value) => this.setSetting(threadId, id, value),
      resumeFallback: (threadId) => this.sendAutoResume(threadId),
      cancel: (threadId) => this.cancel(threadId),
      resumeAuto: (threadId) => this.resumeAuto(threadId),
      reportFailure: (threadId) => this.reportFailure(threadId),
      storageFailed: (error) => this.storageFailed(error),
    });
    this.lifecycle = new HubLifecycle({
      store: this.store,
      agents: this.agents,
      catalog: this.catalog,
      reviews: this.reviews,
      coordinators: this.coordinators,
      locks: this.locks,
      attachments: this.attachments,
      published: this.published,
      prService: this.prService,
      quotaRelief: this.quotaRelief,
      permissions: this.permissions,
      turns: this.turns,
      busy: this.busy,
      steps: this.steps,
      drafts: this.drafts,
      lastTurnIds: this.lastTurnIds,
      gitProjects: this.gitProjects,
      removingProjects: this.removingProjects,
      deletingThreads: this.deletingThreads,
      unarchiving: this.unarchiving,
      requireThread: (threadId) => this.requireThread(threadId),
      requireLiveThread: (threadId) => this.requireLiveThread(threadId),
      isDiscussions: (projectId) => this.isDiscussions(projectId),
      exclusive: (threadId, reason, work, allowDuringTurn) =>
        this.exclusive(threadId, reason, work, allowDuringTurn),
      prepareWorkspace: (threadId, project) => this.prepareWorkspace(threadId, project),
      removeBlankVariant: (id) => this.removeBlankVariant(id),
      releaseFolder: (threadId, places) => this.releaseFolder(threadId, places),
      parkSession: (threadId) => this.parkSession(threadId),
      forgetSession: (threadId) => this.forgetSession(threadId),
      ownFolder: (threadId, dir, places) => this.ownFolder(threadId, dir, places),
      deferWorktreeDelete: (trashName, done) => this.deferWorktreeDelete(trashName, done),
      ownWorkspace: (title, threadId) => this.ownWorkspace(title, threadId),
      withGit: (project) => this.withGit(project),
      updateThread: (threadId, patch) => this.updateThread(threadId, patch),
      putItem: (threadId, item, hold) => this.putItem(threadId, item, hold),
      flushText: (threadId, end) => this.flushText(threadId, end),
      timelineCut: (threadId) => this.timelineCut(threadId),
      dropLog: (threadId) => this.dropLog(threadId),
      dropHeld: (threadId) => this.dropHeld(threadId),
      forgetWait: (threadId) => this.forgetWait(threadId),
      broadcast: (message) => this.broadcast(message),
    });
    if (options.shell?.desktop) {
      const shell = options.shell;
      // Private process IPC only. A renderer cannot choose a directory, and gets
      // no further access once the project becomes locked, archived or removed.
      shell.onMessage((message) => {
        if (this.closed || !message || typeof message !== "object") return;
        const { moon, nonce, projectId } = message as Record<string, unknown>;
        if (
          moon !== "share.project" ||
          typeof nonce !== "string" ||
          nonce.length > 80 ||
          typeof projectId !== "string" ||
          projectId.length > 200
        )
          return;
        const p = this.store.getProject(projectId);
        shell.send({
          moon: "share.scope",
          nonce,
          ...(p && !p.archived && !this.locks.isLocked(projectId) ? { root: p.path } : {}),
        });
      });
      this.desktopActivity = new DesktopActivity(
        (p) => this.locks.isLocked(p),
        () => [...this.pendingRequests(), ...this.pendingQuestions()],
        (data) => shell.send(data),
      );
      this.desktopActivity.reset(store.listThreads(), this.planner.list());
    }
    this.recovered = this.finishRestores();
    void this.recovered.then(() => {
      if (this.closed) return;
      this.quotaRelief.start(options.quotaTickMs ?? QUOTA_TICK_MS);
      // Threads left in line when the server stopped start once places are free: until
      // now, only the end of another turn of their coordinator made them move.
      for (const t of this.store.listThreads()) {
        if (t.kind === "coordinator" && !t.archived) this.coordinators.drainLine(t.id);
      }
      // What came due while the app was off leaves now, or is said to be missed.
      this.planner.start(options.plannerTickMs);
      this.sweepSoon();
    });
  }

  /**
   * Removes the worktrees no thread holds any more, now and then once a day: a server left
   * on for months would otherwise fill its disk with them.
   */
  private sweepSoon(): void {
    const sweep = () => {
      if (this.closed) return;
      const step = sweepWorktrees(this.worktreesDir, () => this.heldWorktrees())
        .then(async (removed) => {
          if (removed.length)
            console.log(`Copies de travail sans fil retirées : ${removed.join(", ")}`);
          await this.dropOldOrphans();
        })
        .catch((error: unknown) => console.error("Nettoyage des copies de travail :", error));
      this.steps.add(step);
      void step.finally(() => this.steps.delete(step));
    };
    sweep();
    this.sweepTimer = setInterval(sweep, SWEEP_EVERY_MS);
    this.sweepTimer.unref();
  }

  /** In each project's repository, the files of orphan folders kept for too long go. */
  private async dropOldOrphans(): Promise<void> {
    // The database may be closed meanwhile: the server stopped during the sweep.
    if (this.closed) return;
    // Only git repositories hold them: no git command for a project known to be none
    // (Discussions). Not asked here when unknown: asking waits for git, holding the server.
    const repos = new Set(
      this.store
        .listProjects()
        .filter((p) => this.gitProjects.get(p.id) !== false)
        .map((p) => p.path),
    );
    for (const repo of repos) {
      if (this.closed) return;
      if (!existsSync(repo)) continue;
      const dropped = await dropOldOrphans(repo).catch((): string[] => []);
      if (dropped.length)
        console.log(`Copies orphelines anciennes oubliées dans ${repo} : ${dropped.length}`);
    }
  }

  /** The folders of the worktrees folder that a thread holds, archived ones included. */
  private heldWorktrees(): string[] | undefined {
    const real = onceEach(canonicalPath);
    // Read from the folder column alone: a thread whose other columns are damaged still
    // holds its folder. One whose folder cannot be read leaves every folder held.
    const folders = this.store.threadFolders();
    if (!folders) return undefined;
    const held: string[] = [];
    for (const folder of folders) {
      const name = this.ourFolder(folder, real);
      if (name) held.push(name);
    }
    for (const trashName of this.deletingWorktrees) held.push(trashName);
    return held;
  }

  /** Tracks a background worktree deletion so sweeps skip it and shutdown awaits it cleanly. */
  private deferWorktreeDelete(trashName: string, done: Promise<void>): void {
    this.deletingWorktrees.add(trashName);
    const step = done.finally(() => {
      this.deletingWorktrees.delete(trashName);
      this.steps.delete(step);
    });
    this.steps.add(step);
  }

  /**
   * The name of the folder of ours that `dir` is, or is in; undefined for any other folder.
   * Ours are told by where they are on disk, not by how their path is written: the data
   * folder reached through a link or a junction one day and by its own path the next is the
   * same folder, and a thread's folder taken for nobody's would be swept away.
   */
  private ourFolder(
    dir: string,
    real: (folder: string) => string = canonicalPath,
  ): string | undefined {
    const within = (parent: string, child: string) => {
      const inside = path.relative(parent, child);
      return inside &&
        inside !== ".." &&
        !inside.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(inside)
        ? inside.split(path.sep)[0]
        : undefined;
    };
    return (
      // A path made from this very folder's, as nearly all are: no look at the disk.
      within(this.worktreesDir, dir) ??
      // The folder that holds it is resolved, not the thread's own: it is named by its place.
      within(real(this.worktreesDir), path.join(real(path.dirname(dir)), path.basename(dir)))
    );
  }

  /**
   * A folder and a branch of its own for a thread, named by the start of its id: short, to
   * keep deep projects under Windows' path length limit. Two ids can start alike; a name
   * that a thread holds, or that is on disk, is left to it and more of the id is taken, or
   * the second thread would work in the first one's folder and take it along when deleted.
   */
  private ownWorkspace(title: string, id: string): { branch: string; path: string } {
    const folders = new Set((this.heldWorktrees() ?? []).map(folderKey));
    const branches = new Set(this.store.listThreads().map((t) => t.workspace?.branch));
    // The id's own groups, then all of it, which no other thread has.
    const longer = [13, 18, 23, id.length];
    const folder = [8, ...longer]
      .map((length) => id.slice(0, length))
      .find(
        (name) => !folders.has(folderKey(name)) && !existsSync(path.join(this.worktreesDir, name)),
      );
    const branch = [6, ...longer]
      .map((length) => branchName(title, id, length))
      .find((name) => !branches.has(name));
    if (!folder || !branch) throw new Error("Aucun dossier libre pour ce fil : réessaie.");
    return { branch, path: path.join(this.worktreesDir, folder) };
  }

  /**
   * A branch for the thread that its repository can make: no thread holds it, the repository
   * has no branch of that name (a deleted thread's stays there, with its commits) and none in
   * its way (a branch `moon` of the user's own leaves no room for `moon/…`).
   */
  private async newBranch(repoDir: string, title: string, id: string): Promise<string> {
    const held = new Set(this.store.listThreads().map((t) => t.workspace?.branch));
    const taken = await takenBranchNames(repoDir);
    for (const prefix of BRANCH_PREFIXES) {
      for (const length of [6, 13, 18, 23, id.length]) {
        const name = branchName(title, id, length, prefix);
        if (!held.has(name) && branchNameFree(taken, name)) return name;
      }
    }
    throw new Error(
      "Les branches « moon » et « moonagentic » de ce dépôt ne laissent pas de place à celle de ce fil : renomme l'une d'elles, puis relance.",
    );
  }

  /**
   * The other threads that hold this folder too, oldest first: two ids that start alike once
   * gave two threads one folder. It is the oldest one's, and nobody's to remove meanwhile.
   */
  private sharingFolder(
    threadId: string,
    dir: string,
    threads: ThreadPlace[] = this.store.listThreadPlaces(),
  ): ThreadPlace[] {
    const real = onceEach(canonicalPath);
    const name = this.ourFolder(dir, real);
    if (!name) return [];
    return threads
      .filter(
        (t) =>
          t.id !== threadId &&
          !!t.workspace &&
          folderKey(this.ourFolder(t.workspace.path, real) ?? "") === folderKey(name),
      )
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  /** Whether the folder is one of ours that only this thread holds: its own to remove. */
  private ownFolder(threadId: string, dir: string, threads?: ThreadPlace[]): boolean {
    return this.isOurWorktree(dir) && !this.sharingFolder(threadId, dir, threads).length;
  }

  /** The agents, their models and checks, the MCP servers and the favorites. */
  readonly catalog: AgentCatalog;
  /** What each agent's subscription has left. */
  readonly quotas: Quotas;
  /** Reviews of pull requests by several agents, each run from its own thread. */
  readonly reviews: PrReviews;

  /** Resolves once the steps back that a stop interrupted are finished. */
  readonly recovered: Promise<void>;

  connect(client: Client): () => void {
    // Everything sent to it goes through what /lock lets out, replies as much as news.
    const send = client.send.bind(client);
    client.send = (message) => {
      const shown = this.shown(message);
      if (shown && !this.heldBack(client, shown)) {
        this.journeys.forwarding(client, shown);
        send(shown);
      }
    };
    this.clients.add(client);
    this.quotas.onClientConnect();
    this.app.onClientConnect();
    // Sent at each connection, a phone's return to the screen included: each list of `/`
    // commands goes once, not once per thread.
    client.send({ type: "snapshot", snapshot: packSnapshot(this.snapshot(!!client.deviceId)) });
    return () => {
      this.journeys.disconnect(client);
      this.clients.delete(client);
    };
  }

  snapshot(pairedDevice = false): Snapshot {
    const mcpSecretsError = this.catalog.mcpSecretsError();
    const defaults = this.store.getSetting<Defaults | null>(DEFAULTS, null, "object");
    const bots = this.bots.list();
    const planner = plannerCalendar(this.planner.list(), Date.now());
    const projectSettings = this.projectSettings();
    return {
      coordinator: this.coordinators.coordinatorSettings(),
      favorites: this.catalog.favorites(),
      favoriteOrder: this.catalog.favoriteOrder(),
      requests: this.pendingRequests(),
      questions: this.pendingQuestions(),
      mcpServers: this.catalog.mcpServerInfos(),
      ...(mcpSecretsError ? { mcpSecretsError } : {}),
      agents: this.catalog.list(),
      projects: this.store.listProjects().map((p) => this.withGit(p, projectSettings)),
      projectOrder: this.projectOrder(),
      threads: this.store.listThreads().map((t) => reviewForDisplay(this.asEnded(t))),
      quotas: this.quotas.list(),
      ...(this.locks.hasPin() ? { lockPin: true } : {}),
      ...(pairedDevice ? { pairedDevice: true } : {}),
      ...(defaults ? { defaults } : {}),
      roleMascots: this.store.getSetting<RoleMascots>(ROLE_MASCOTS, {}, "object"),
      artifactLibraries: this.artifactLibraries(),
      notifications: this.push.settings(),
      app: this.app.info(),
      ...(this.storageDown ? { storageError: this.storageNotice()! } : {}),
      ...(this.memoryNotice ? { memoryNotice: this.memoryNotice } : {}),
      ...(bots.length ? { bots } : {}),
      ...(planner.length ? { planner } : {}),
      epoch: this.epoch,
    };
  }

  /**
   * Whether the images filed under this name may be served: a thread known by exactly this id,
   * of an open project. Another spelling (`ABC…` for `abc…`) names no thread, though a file
   * system that ignores case (macOS, Windows) would find its folder.
   */
  imagesShown(threadId: string): boolean {
    return !!this.store.getThread(threadId) && !this.lockedThread(threadId);
  }

  /** Whether the thread is of a locked project: its images are not sent either. */
  lockedThread(threadId: string): boolean {
    // Asked each time, never remembered: a conversation outside any project can move into one.
    return this.locks.isLocked(this.store.projectOfThread(threadId));
  }

  /** Whether a bot (or the Discussions project that holds bots) is currently locked. */
  lockedBot(botId: string): boolean {
    const bot = this.bots.get(botId);
    if (bot && this.lockedThread(bot.threadId)) return true;
    return this.store
      .listProjects()
      .some((p) => this.isDiscussions(p.id) && this.locks.isLocked(p.id));
  }

  /**
   * What a window may see of a message while projects are locked: nothing of a locked
   * project's threads, timelines, requests, files or search hits. Null when
   * nothing of it is left.
   */
  private visibilityHost(): VisibilityHost {
    return {
      store: this.store,
      locks: this.locks,
      catalog: this.catalog,
      skillRuns: this.skillRuns,
      planner: this.planner,
      bots: this.bots,
      dataDir: this.dataDir,
      worktreesDir: this.worktreesDir,
      isDiscussions: (projectId) => this.isDiscussions(projectId),
      lockedThread: (threadId) => this.lockedThread(threadId),
    };
  }

  private shown(message: ServerMessage): ServerMessage | null {
    return filterServerMessage(this.visibilityHost(), message);
  }

  /** Whether a project is locked right now, for cached request replies in the HTTP layer. */
  lockedProject(projectId: string): boolean {
    return this.locks.isLocked(projectId);
  }

  /**
   * The projects a client request touches, for `/lock` checks on replayed answers. `lock.*`
   * actions are excluded: they carry no project data and must not be re-run on reconnect.
   */
  requestProjects(message: ClientMessage): string[] {
    if (message.type.startsWith("lock.")) return [];
    if (message.type === "activity") {
      return this.store
        .listProjects()
        .filter((p) => !this.locks.isLocked(p.id))
        .map((p) => p.id);
    }
    if (message.type === "reading.resume") {
      const projectId = readingProject(this.store, message.id);
      return projectId ? [projectId] : [];
    }
    return this.projectsNamed(message).filter((p): p is string => !!p);
  }

  private refuseLocked(message: ClientMessage): boolean {
    return refuseLockedMessage(this.visibilityHost(), message);
  }

  private projectsNamed(message: ClientMessage): (string | undefined)[] {
    return projectsNamedInMessage(this.visibilityHost(), message);
  }

  /**
   * The projects each window's requests still being answered name, by request id. An answer
   * that leaves after one of them was locked is held back: asked just before the lock, it
   * would carry the project's rules, files or pull request to a screen that may no longer
   * see them (the request then fails with the lock's words, see `handle`).
   */
  private readonly answering = new WeakMap<Client, Map<string, (string | undefined)[]>>();

  private heldBack(client: Client, message: ServerMessage): boolean {
    if (!("requestId" in message) || typeof message.requestId !== "string") return false;
    const named = this.answering.get(client)?.get(message.requestId);
    return !!named?.some((p) => this.locks.isLocked(p));
  }

  /** Notes what a request names while it is answered; undefined when it names no project. */
  private answeringFor(
    client: Client,
    message: ClientMessage,
  ): { locked(): boolean; done(): void } | undefined {
    if (message.type.startsWith("lock.") || !("requestId" in message)) return undefined;
    const requestId = message.requestId;
    if (typeof requestId !== "string") return undefined;
    const named = this.projectsNamed(message).filter((p): p is string => !!p);
    if (!named.length) return undefined;
    let open = this.answering.get(client);
    if (!open) this.answering.set(client, (open = new Map()));
    open.set(requestId, named);
    return {
      locked: () => named.some((p) => this.locks.isLocked(p)),
      done: () => {
        if (open.get(requestId) === named) open.delete(requestId);
      },
    };
  }

  /** Every window gets the whole state again, as /lock now lets it out. */
  private sendSnapshots(): void {
    this.journeys.removeHidden((threadId) => this.lockedThread(threadId));
    this.desktopActivity?.reset(this.store.listThreads(), this.planner.list());
    const owner = packSnapshot(this.snapshot(false));
    let paired: Snapshot | undefined;
    for (const client of this.clients) {
      const snapshot = client.deviceId ? (paired ??= { ...owner, pairedDevice: true }) : owner;
      client.send({ type: "snapshot", snapshot });
    }
  }

  /**
   * The user's actions each device sent, by the id it gave them: one it sends again, its
   * connection having died before it could tell whether this one got there, is done once.
   * Kept per device so one device cannot flush another's ids, and recorded only once done
   * so an action that failed can still be retried.
   */
  private readonly sends = new Map<string, Set<string>>();

  private sendKey(
    client: Client,
    message: ClientMessage,
  ): { actor: string; key: string } | undefined {
    if (!("sendId" in message) || message.sendId === undefined) return undefined;
    const actor = client.deviceId ?? "owner";
    const thread = "threadId" in message ? message.threadId : "";
    return { actor, key: `${message.type}:${thread}:${message.sendId}` };
  }

  private alreadySent(actor: string, key: string): boolean {
    return this.sends.get(actor)?.has(key) ?? false;
  }

  private rememberSend(actor: string, key: string): void {
    let seen = this.sends.get(actor);
    if (!seen) {
      seen = new Set();
      this.sends.set(actor, seen);
    }
    seen.add(key);
    if (seen.size > MAX_SENDS_KEPT) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
  }

  /**
   * A message or a « Reprendre » taken before the server started again (or past what `sends`
   * keeps), sent again by a screen that never heard it got there: its message, named by the
   * send's id, is in the thread already.
   */
  private doneBefore(client: Client, message: ClientMessage): boolean {
    if (message.type !== "thread.send" && message.type !== "thread.resume") return false;
    if (!message.sendId) return false;
    const sentId = sentItemId(client, message.sendId);
    return (
      !!this.store.getItem(message.threadId, sentId) ||
      !!this.store.getThread(message.threadId)?.queue?.some((m) => m.sentId === sentId)
    );
  }

  /** Does what a screen asks. A write the database refuses is said in the user's words. */
  async handle(client: Client, message: ClientMessage): Promise<void> {
    const answering = this.answeringFor(client, message);
    try {
      await this.dispatch(client, message);
    } catch (error) {
      const refused = storageTrouble(error);
      const said = !!refused && this.storageFailed(error);
      // Locked meanwhile: the failure says nothing of the project either.
      if (
        answering?.locked() ||
        (message.type === "thread.setArchived" && this.lockedThread(message.threadId))
      ) {
        throw new Error(LOCKED_PROJECT, { cause: error });
      }
      const out = said
        ? new Error(`${refused} : rien n'a été enregistré.`, { cause: error })
        : error;
      if (
        message.type === "thread.setArchived" &&
        !message.requestId &&
        !this.clients.has(client)
      ) {
        const text = out instanceof Error ? out.message : String(out);
        for (const other of this.clients) {
          if (other.deviceId === client.deviceId) other.send({ type: "error", message: text });
        }
      }
      throw out;
    } finally {
      answering?.done();
    }
    // Its answer was held back: the request ends, and says why.
    if (answering?.locked()) throw new Error(LOCKED_PROJECT);
  }

  private async dispatch(client: Client, message: ClientMessage): Promise<void> {
    if (client.deviceId && COMPUTER_ONLY_MESSAGES.has(message.type)) {
      throw new Error(ONLY_ON_COMPUTER);
    }
    if (this.refuseLocked(message)) return;
    if (message.type === "thread.send" && message.sendId)
      this.journeys.begin(client, message.threadId, message.sendId);
    const sent = this.sendKey(client, message);
    const ackDuplicate = () => {
      if (
        (message.type === "thread.send" || message.type === "thread.setArchived") &&
        message.requestId
      ) {
        client.send({ type: "done", requestId: message.requestId });
      }
    };
    if (sent && this.alreadySent(sent.actor, sent.key)) {
      ackDuplicate();
      return;
    }
    if (sent) this.rememberSend(sent.actor, sent.key);
    if (sent && this.doneBefore(client, message)) {
      ackDuplicate();
      return;
    }
    try {
      await this.runMessage(client, message);
      if (message.type === "thread.send" && message.sendId)
        this.journeys.complete(client, message.threadId, message.sendId, false);
    } catch (error) {
      if (message.type === "thread.send" && message.sendId)
        this.journeys.complete(client, message.threadId, message.sendId, true);
      if (sent) this.sends.get(sent.actor)?.delete(sent.key);
      throw error;
    }
  }

  private dispatchHost(client: Client): DispatchHost {
    return {
      store: this.store,
      agents: this.agents,
      catalog: this.catalog,
      locks: this.locks,
      coordinators: this.coordinators,
      reviews: this.reviews,
      quotas: this.quotas,
      push: this.push,
      activity: this.activity,
      hermes: this.hermes,
      bots: this.bots,
      planner: this.planner,
      memory: this.memory,
      app: this.app,
      published: this.published,
      artifactLinks: this.artifactLinks,
      prService: this.prService,
      homeDir: this.homeDir,
      skillRecords: this.skillRecords,
      skillRepos: this.skillRepos,
      skillRuns: this.skillRuns,
      skillsEnv: this.skillsEnv,
      skillsRemoteCommit: this.skillsRemoteCommit,
      removingProjects: this.removingProjects,
      deletingThreads: this.deletingThreads,
      drafts: this.drafts,
      isClosed: () => this.closed,
      broadcast: (message) => this.broadcast(message),
      sendSnapshots: () => this.sendSnapshots(),
      lockedTogether: (projectId) => this.lockedTogether(projectId),
      assertProjectPathAllowed: (resolved) => this.assertProjectPathAllowed(resolved),
      createProject: (name, rawPath) => this.createProject(name, rawPath),
      discussionsProject: () => this.discussionsProject(),
      isDiscussions: (projectId) => this.isDiscussions(projectId),
      skillPlace: (projectId) => this.skillPlace(projectId),
      skillsReply: (requestId) => this.skillsReply(requestId),
      allSkills: () => this.allSkills(),
      createVariant: (msg) => this.createVariant(msg),
      createThread: (input) => this.createThread(input),
      startPrReview: (input) => this.startPrReview(input),
      restartPrReview: (threadId) => this.restartPrReview(threadId),
      publishPrReview: (threadId) => this.publishPrReview(threadId),
      triggerAutoReviewWatch: () => this.triggerAutoReviewWatch(),
      openCoordinator: (projectId, agentId, model) =>
        this.openCoordinator(projectId, agentId, model),
      admit: () => this.admit(),
      journey: (screen, message) => this.journeys.control(screen, message),
      sendByUser: (threadId, msg, attachments, sentId) =>
        this.sendByUser(threadId, msg, attachments, sentId),
      resume: (threadId, sentId) => this.resume(threadId, sentId),
      queueMessage: (threadId, msg, from, fromBot, mission) =>
        this.queueMessage(threadId, msg, from, fromBot, mission),
      editQueued: (...args) => this.editQueued(...args),
      watchPr: (threadId, on) => this.watchPr(threadId, on),
      sendQueuedNow: (...args) => this.sendQueuedNow(...args),
      cancel: (threadId) => this.cancel(threadId),
      cancelByUser: (threadId, client) => this.cancelByUser(threadId, client),
      setModel: (threadId, model) => this.setModel(threadId, model),
      setSetting: (threadId, settingId, value) => this.setSetting(threadId, settingId, value),
      review: (threadId) => this.review(threadId),
      rejectFile: (threadId, file, from) => this.rejectFile(threadId, file, from),
      forecast: (threadId) => this.forecast(threadId),
      syncWithBase: (threadId) => this.syncWithBase(threadId),
      ship: (threadId, msg, pr, files, title, body, byItsAgent) =>
        this.ship(threadId, msg, pr, files, title, body, byItsAgent),
      pullRequest: (threadId) => this.pullRequest(threadId),
      pullRequestToTakeOver: (projectId, ref) => this.pullRequestToTakeOver(projectId, ref),
      pullRequestRemarks: (threadId) => this.pullRequestRemarks(threadId),
      settleRemark: (threadId, remarkId) => this.settleRemark(threadId, remarkId),
      sendRemarks: (threadId, ids) => this.sendRemarks(threadId, ids),
      mergePullRequest: (threadId, number, head, allowUntested) =>
        this.mergePullRequest(threadId, number, head, allowUntested),
      pullRequestAt: (url) => this.pullRequestAt(url),
      restorePreview: ({ threadId, source }) =>
        previewRestore(this.restoreHost(), threadId, source),
      restoreFiles: (message) => restoreFiles(this.restoreHost(), message),
      restore: (threadId, itemId, expected) => this.restore(threadId, itemId, expected),
      setArchived: (threadId, archived) => this.setArchived(threadId, archived),
      deleteThread: (threadId) => this.deleteThread(threadId),
      removeProject: (projectId) => this.removeProject(projectId),
      quotaPreview: (id, at, thread, unknown) => this.quotaRelief.preview(id, at, thread, unknown),
      handoff: (message) => this.handoff(message),
      controlActivity: (client, message) => this.controlActivity(client, message),
      reviewProof: (message) => this.reviewProof(message),
      firstCheck: (message) =>
        firstCheck(message, {
          agents: this.agents,
          catalog: this.catalog,
          project: (id) => {
            const p = this.store.getProject(id);
            return p && !p.archived && !this.locks.isLocked(id) ? p.path : undefined;
          },
        }),
      switchAgent: (threadId, agentId) => this.switchAgent(threadId, agentId),
      quotaRules: (projectId) => this.quotaRules(projectId),
      setThreadQuota: (threadId, quota) => this.setThreadQuota(threadId, quota),
      dropRelief: (threadId) => this.dropRelief(threadId),
      waitInsteadOfFallback: (threadId) => this.waitInsteadOfFallback(threadId),
      moveThread: (threadId, projectId) => this.moveThread(threadId, projectId),
      compareAccess: (threadId) => this.permissions.compareAccess(threadId),
      setPermissionMode: (threadId, permissionMode) =>
        this.setPermissionMode(threadId, permissionMode),
      noteCoordinatorAccess: (projectId, permissionMode) =>
        this.noteCoordinatorAccess(projectId, permissionMode),
      syncCoordinatorsAccess: (permissionMode) => this.syncCoordinatorsAccess(permissionMode),
      respondToPermission: (threadId, itemId, optionId, followUp) =>
        this.respondToPermission(threadId, itemId, optionId, followUp),
      respondToQuestion: (threadId, itemId, answers) =>
        this.respondToQuestion(threadId, itemId, answers),
      discover: (agentId, projectId) => this.discoverForClient(client, agentId, projectId),
      setMascot: (agentId, mascot) => this.setMascot(agentId, mascot),
      reorderFavorites: (order) => this.reorderFavorites(order),
      projectOrder: () => this.projectOrder(),
      reorderProjects: (order) => this.reorderProjects(order),
      indexSearchSoon: () => this.indexSearchSoon(),
      folderOf: (projectId, threadId) => this.folderOf(projectId, threadId),
      gitProjectPath: (projectId) => this.gitProjectPath(projectId),
      branchOwners: () => this.branchOwners(),
      withGit: (project) => this.withGit(project),
      setPaused: (project, paused) => this.setPaused(project, paused),
      restartCoordinator: (projectId) => this.restartCoordinator(projectId),
      archiveCoordinator: (projectId) => this.archiveCoordinator(projectId),
      wrote: (write) => this.wrote(write),
      flushAll: () => this.flushAll(),
      opening: (threadId) => this.opening(threadId),
      changesSince: (threadId, since) => this.changesSince(threadId, since),
      publishedOf: (threads) => this.publishedOf(threads),
      memoryContext: () => this.memoryContext(),
      lockedThread: (threadId) => this.lockedThread(threadId),
      requireLiveThread: (threadId) => this.requireLiveThread(threadId),
      requireThread: (threadId) => this.requireThread(threadId),
      itemOf: (threadId, itemId) => this.itemOf(threadId, itemId),
      updateThread: (threadId, patch) => this.updateThread(threadId, patch),
      localClones: () => this.localClones(),
    };
  }

  private runMessage(client: Client, message: ClientMessage): Promise<void> {
    return dispatchClientMessage(this.dispatchHost(client), client, message);
  }

  /**
   * The projects that are locked and opened with `projectId`: those whose folder holds its
   * folder or sits inside it, or that share the git repository one of them is the root of,
   * and so on from each. Locked alone, a project would stay readable through such another
   * (`files.search` on a parent folder, its agents). The same links refuse a new project
   * beside a locked one (`assertProjectPathAllowed`).
   */
  private lockedTogether(projectId: string): string[] {
    return lockedTogetherIds(this.visibilityHost(), projectId);
  }

  /**
   * Refuses folders that would expose MoonAgentic's own internal data (`dataDir` / worktrees)
   * or bypass `/lock` via a parent folder, subfolder, symlink, or shared git repository.
   */
  private assertProjectPathAllowed(resolved: string): void {
    assertProjectPathAllowedFor(this.visibilityHost(), resolved);
  }

  createProject(name: string, rawPath: string): string {
    const resolved = path.resolve(rawPath.replace(/^~(?=$|[\\/])/, os.homedir()));
    // A folder already in MoonAgentic opens as it is, so no project is ever there twice.
    const known = this.store.listProjects().find((p) => {
      try {
        return samePath(p.path, resolved);
      } catch {
        return false; // a project whose folder is gone
      }
    });
    if (known) {
      if (this.locks.isLocked(known.id)) {
        throw new Error("Ce projet est verrouillé : saisis le code pour l'ouvrir.");
      }
      return known.id;
    }
    this.assertProjectPathAllowed(resolved);
    let isDirectory = false;
    try {
      isDirectory = statSync(resolved).isDirectory();
    } catch {
      // reported below
    }
    if (!isDirectory) throw new Error(`Ce dossier n'existe pas sur cette machine : ${resolved}`);
    const project = { id: randomUUID(), name, path: resolved, createdAt: Date.now() };
    this.store.addProject(project);
    this.broadcast({ type: "project", project: this.withGit(project) });
    return project.id;
  }

  /**
   * Whether the project is « Discussions »: its conversations have nothing in common but
   * where they are kept, so they share no memory and do not read each other.
   */
  private isDiscussions(projectId: string): boolean {
    const project = this.store.getProject(projectId);
    if (!project) return false;
    const stored = this.store.getSetting<string | null>("discussionsProjectId", null);
    if (stored && stored === projectId) return true;
    return project.name === "Discussions" && path.basename(project.path) === "Discussions";
  }

  /**
   * The project « Discussions », where conversations started without a project go: a folder
   * beside where projects are usually made, created the first time it is needed. One already made
   * is reused, wherever the next projects go.
   */
  /** Where skills go: the home folder, or a project's folder when it is open. */
  private skillPlace(projectId: string | undefined): SkillPlace {
    const env = this.skillsEnv;
    if (!projectId) return { scope: "user", base: this.homeDir, env, home: this.homeDir };
    const project = this.store.getProject(projectId);
    if (!project) throw new SkillError("Ce projet n'existe plus.");
    if (this.locks.isLocked(project.id)) {
      throw new SkillError("Ce projet est verrouillé : saisis le code pour l'ouvrir.");
    }
    return { scope: "project", base: project.path, env, home: this.homeDir };
  }

  /** The installed skills, and the commands installing some that the settings show. */
  private skillsReply(requestId: string) {
    return {
      type: "skills" as const,
      requestId,
      skills: this.allSkills(),
      runs: this.skillRuns.list().filter((r) => !this.locks.isLocked(r.projectId)),
    };
  }

  /** The skills of every project (the home folder's), then each open project's. */
  private allSkills(): InstalledSkill[] {
    const user = listSkills(this.skillPlace(undefined), this.skillRecords);
    const projects = this.store
      .listProjects()
      .filter((p) => !this.locks.isLocked(p.id) && !this.isDiscussions(p.id))
      .filter((p) => path.resolve(p.path) !== path.resolve(this.homeDir) && existsSync(p.path))
      .flatMap((p) => listSkills(this.skillPlace(p.id), this.skillRecords, p.id));
    return [...user, ...projects];
  }

  discussionsProject(): string {
    const made = this.store.listProjects().find((p) => this.isDiscussions(p.id));
    if (made && existsSync(made.path)) {
      if (this.store.getSetting<string | null>("discussionsProjectId", null) !== made.id) {
        this.store.setSetting("discussionsProjectId", made.id);
      }
      return made.id;
    }
    const folder = path.join(defaultParent(this.store.listProjects(), this.homeDir), "Discussions");
    mkdirSync(folder, { recursive: true });
    const id = this.createProject("Discussions", folder);
    this.store.setSetting("discussionsProjectId", id);
    return id;
  }

  /** Scratch work for projects with no repository. Never fall back to the
   * project when the separate folder is no longer available. */
  private blankVariant(id: string, making = false) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Variante introuvable.");
    const root = path.join(path.dirname(this.worktreesDir), "variantes");
    const dir = path.join(root, id);
    if (making) mkdirSync(root, { recursive: true });
    const parent = lstatSync(root, { throwIfNoEntry: false });
    if (!parent?.isDirectory() || parent.isSymbolicLink())
      throw new Error("Dossier des variantes indisponible.");
    if (making) mkdirSync(dir);
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (!st?.isDirectory() || st.isSymbolicLink())
      throw new Error("Le dossier isolé de cette variante n’est plus disponible.");
    return dir;
  }

  private removeBlankVariant(id: string) {
    let folder: string;
    try {
      folder = this.blankVariant(id);
    } catch {
      return;
    }
    rmSync(folder, { recursive: true, force: true });
  }

  private async createVariant(message: Extract<ClientMessage, { type: "thread.variant" }>) {
    const { threadId, itemId, base } = message;
    const source = this.requireThread(threadId);
    const project = this.store.getProject(source.projectId);
    const item = this.itemOf(threadId, itemId);
    if (
      !project ||
      this.lockedThread(threadId) ||
      source.bot ||
      source.parentId ||
      source.kind === "coordinator" ||
      item?.kind !== "user" ||
      item.byTeam ||
      item.from
    )
      throw new Error("Le message de départ n’est plus disponible.");
    if (base === "checkpoint" && !item.checkpoint)
      throw new Error("Aucun point de retour pour ce message.");
    if (base !== "blank" && !this.withGit(project).git)
      throw new Error("Ce projet n’a pas de dépôt Git. Choisis un dossier vide.");
    this.agents.launch(source.agentId);
    const id = randomUUID();
    const title = titleFrom(message.title);
    return this.exclusive(threadId, "Préparation de la variante en cours.", async () => {
      let ws: Workspace | undefined;
      let made = false;
      try {
        if (base === "blank") {
          this.blankVariant(id, true);
          made = true;
        } else {
          const start = await worktreeStart(project.path);
          const branch = await this.newBranch(project.path, title, id);
          const origin =
            base === "checkpoint" && source.workspace?.base ? source.workspace.base : start.base;
          ws = { ...start, base: origin, path: this.ownWorkspace(title, id).path, branch };
          await ensureWorktree(project.path, ws.path, branch, origin);
          made = true;
          if (base === "checkpoint") await restoreCheckpoint(ws.path, item.checkpoint!);
        }
        const now = Date.now();
        const current = this.store.getItem(threadId, itemId);
        if (
          this.closed ||
          this.locks.isLocked(project.id) ||
          this.removingProjects.has(project.id) ||
          this.deletingThreads.has(threadId) ||
          this.store.projectOfThread(threadId) !== project.id ||
          current?.kind !== "user" ||
          current.text !== item.text ||
          current.checkpoint !== item.checkpoint
        )
          throw new Error("Le point de départ n’est plus disponible.");
        const variant: Thread = {
          id,
          title,
          projectId: project.id,
          agentId: source.agentId,
          status: "idle",
          permissionMode: "supervised",
          createdAt: now,
          updatedAt: now,
          variant: { threadId, itemId, base },
          ...(ws ? { workspace: ws } : {}),
        };
        this.store.addThread(variant);
        made = false;
        this.broadcast({ type: "thread", thread: variant });
        return id;
      } catch (e) {
        if (made) {
          if (ws) {
            await removeWorktree(project.path, ws.path).catch(() => undefined);
            await deleteBranch(project.path, ws.branch).catch(() => undefined);
          } else this.removeBlankVariant(id);
        }
        throw e;
      }
    });
  }

  createThread(input: {
    projectId: string;
    agentId: string;
    permissionMode: PermissionMode;
    model?: string | undefined;
    settings?: Record<string, string> | undefined;
    isolated?: boolean | undefined;
    text: string;
    /** Otherwise taken from the first line of the text. */
    title?: string | undefined;
    parentId?: string | undefined;
    role?: Thread["role"] | undefined;
    /** Works in that thread's folder: a review's reviewer or judge. */
    worksIn?: string | undefined;
    /** The first message is MoonAgentic's engine's, not the user's. */
    byTeam?: boolean | undefined;
    /** The coordinator that opened it. */
    openedBy?: string | undefined;
    taskKey?: string | undefined;
    verifies?: string | undefined;
    work?: WorkKind | undefined;
    /** Its plan from the start, laid down by its coordinator. */
    plan?: Thread["plan"] | undefined;
    /** Kept in line: the text is given later, once its coordinator has a place free. */
    held?: boolean | undefined;
    /** Started by the server itself, a planned task: waits for a place when all are taken. */
    auto?: boolean | undefined;
    /** The images sent with the first message. */
    attachments?: string[] | undefined;
    /** The bot whose conversation it is. */
    bot?: string | undefined;
    /**
     * An open pull request opened elsewhere, from {@link Hub.pullRequestToTakeOver}: the thread
     * works on its branch, and its commits go to it.
     */
    pullRequest?: PullRequestInfo | undefined;
  }): string {
    const project = this.store.getProject(input.projectId);
    if (!project || this.removingProjects.has(project.id)) throw new Error("Projet introuvable.");
    const taken = input.pullRequest;
    if (taken) {
      if (!taken.branch || input.worksIn || input.parentId || !this.withGit(project).git) {
        throw new Error("Seul un fil qui travaille sur sa propre branche peut reprendre une PR.");
      }
      this.prService.noThreadOn(input.projectId, taken);
    }
    this.agents.launch(input.agentId);
    const now = Date.now();
    const id = randomUUID();
    const title = titleFrom(input.title ?? input.text, input.attachments?.length);
    // The worktree itself is made when the agent first starts, so creating stays instant.
    const workspace: Workspace | undefined = taken
      ? {
          // Its folder is the thread's own, its branch the pull request's.
          path: this.ownWorkspace(title, id).path,
          branch: taken.branch!,
          baseBranch: taken.base,
          pullRequest: taken.number,
          prUrl: taken.url,
          prOpened: true,
        }
      : input.isolated && !input.worksIn && this.withGit(project).git
        ? this.ownWorkspace(title, id)
        : undefined;
    const thread: Thread = {
      id,
      projectId: input.projectId,
      title,
      agentId: input.agentId,
      status: "idle",
      permissionMode: input.permissionMode,
      ...(input.model ? { model: input.model } : {}),
      ...(input.settings ? { settings: input.settings, settingsApplied: false } : {}),
      ...(workspace ? { workspace } : {}),
      ...(taken ? { pr: threadPullRequest(taken) } : {}),
      ...(input.openedBy ? { openedBy: input.openedBy } : {}),
      ...(input.taskKey ? { taskKey: input.taskKey } : {}),
      ...(input.verifies ? { verifies: input.verifies } : {}),
      ...(input.work ? { work: input.work } : {}),
      ...(input.plan?.entries.length ? { plan: input.plan } : {}),
      ...(input.held && input.text ? { held: input.text } : {}),
      ...(input.parentId ? { parentId: input.parentId } : {}),
      ...(input.role ? { role: input.role } : {}),
      ...(input.worksIn ? { worksIn: input.worksIn } : {}),
      ...(input.bot ? { bot: input.bot } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.store.addThread(thread);
    if (taken?.head) this.prService.setTakenHead(id, taken.head);
    this.broadcast({ type: "thread", thread });
    // Nothing to send yet: the thread waits for its first message.
    if ((input.text || input.attachments?.length) && !input.held) {
      try {
        if (input.openedBy)
          this.coordinators.sendFromCoordinator(thread.id, input.text, input.byTeam);
        else
          this.send(
            thread.id,
            input.text,
            undefined,
            input.byTeam,
            undefined,
            input.auto,
            input.attachments,
          );
      } catch (error) {
        // A first message refused (an image no longer there, the storage down, an update
        // being installed): no conversation is left that never got it. A coordinator trying
        // again would find it « already open » and its brief would never go.
        this.dropUnstarted(thread.id);
        throw error;
      }
    }
    return thread.id;
  }

  /**
   * Removes a thread just made whose first message did not go, with what that message left.
   * False when the storage refused the removal too: the thread stays as it is.
   */
  private dropUnstarted(threadId: string): boolean {
    if (this.turns.has(threadId)) return false;
    try {
      this.store.transaction(() => {
        while (this.store.deleteSomeItems(threadId, DELETE_BATCH));
        this.store.deleteThread(threadId);
      });
    } catch (error) {
      console.error("Fil sans premier message :", error);
      return false;
    }
    this.dropHeld(threadId);
    this.dropLog(threadId);
    this.prService.deleteTakenHead(threadId);
    this.attachments.forget(threadId);
    this.broadcast({ type: "threadRemoved", threadId });
    return true;
  }

  /**
   * For a coordinator trying again: removes the thread it opened for that subject when its
   * brief never went (no message, never started, not waiting in line), so the retry opens
   * it whole instead of answering « already open ». True when it was removed; throws when
   * it is such a thread and the storage still refuses to remove it.
   */
  private dropHalfOpened(threadId: string): boolean {
    const thread = this.store.getThread(threadId);
    if (
      !thread?.openedBy ||
      thread.held ||
      thread.queue?.length ||
      thread.status !== "idle" ||
      this.turns.has(threadId) ||
      this.busy.has(threadId) ||
      this.heldIn(threadId) ||
      this.store.lastItem(threadId) ||
      this.store.getAllSessionIds(threadId).length > 0 ||
      (thread.workspace && existsSync(thread.workspace.path))
    )
      return false;
    if (!this.dropUnstarted(threadId))
      throw new StorageRefused(this.storageDown ?? "Base de données");
    return true;
  }

  /**
   * Starts « /revue » on a pull request of the project's GitHub repository: a thread of its
   * own, whose folder gets the pull request's last commit, then one reviewer thread per
   * agent, all reading in that folder at once. Returns the review's thread at once; what
   * goes wrong while the pull request is fetched is kept on it.
   */
  startPrReview(input: {
    replay?: import("@moonagentic/protocol").PrReview["replay"];
    projectId: string;
    pr: string;
    reviewers: { agentId: string; model?: string | undefined }[];
    judge?: { agentId: string; model?: string | undefined } | undefined;
    supervised?: boolean | undefined;
    auto?: boolean | undefined;
    publishToGithub?: boolean | undefined;
  }): string {
    const project = this.store.getProject(input.projectId);
    if (!project) throw new Error("Projet introuvable.");
    if (!this.withGit(project).git) {
      throw new Error("Une revue a besoin d'un dépôt git relié à GitHub.");
    }
    const at = parsePullRequestUrl(input.pr);
    const typed = /^#?(\d{1,9})$/.exec(input.pr.trim());
    const number = at?.number ?? (typed ? Number(typed[1]) : undefined);
    if (!number) {
      throw new Error("Donne le numéro de la PR, ou son adresse : /revue 113.");
    }
    const reviewers = input.reviewers.map((r) => {
      this.agents.launch(r.agentId);
      return {
        agentId: r.agentId,
        ...(r.model ? { model: r.model } : {}),
        status: "waiting" as const,
      };
    });
    const first = reviewers[0]!;
    if (input.judge) this.agents.launch(input.judge.agentId);
    const id = this.createThread({
      projectId: project.id,
      // Its own agent answers what the user asks about the review, given what was found.
      agentId: first.agentId,
      ...(first.model ? { model: first.model } : {}),
      permissionMode: "supervised",
      isolated: false,
      text: "",
      title: `Revue de la PR #${number}`,
    });
    this.updateThread(id, {
      prReview: {
        phase: "preparing",
        repo: at?.repo ?? "",
        number,
        reviewers,
        ...(input.replay ? { replay: input.replay } : {}),
        ...(input.judge
          ? {
              judge: {
                agentId: input.judge.agentId,
                ...(input.judge.model ? { model: input.judge.model } : {}),
              },
            }
          : {}),
        ...(input.supervised ? { supervised: true as const } : {}),
        ...(input.auto ? { auto: true as const } : {}),
        ...(input.publishToGithub ? { publishToGithub: true as const } : {}),
        startedAt: Date.now(),
      },
    });
    this.prepareInBackground(id, project, number, at?.repo);
    return id;
  }

  private async reviewProof(message: ReviewAction) {
    const thread = this.requireLiveThread(message.threadId);
    const review = thread.prReview;
    checkReview(review, message);
    if (this.publishingReviews.has(thread.id)) throw new Error("Publication en cours.");
    if (message.choice.kind === "record") {
      this.updateThread(thread.id, { prReview: withEvidence(review, message) });
      return thread.id;
    }
    const replay = replaySelection(review, message);
    const github = await this.pullRequests();
    const live = await github?.find(review.repo, String(review.number));
    if (
      !live ||
      live.repo.toLowerCase() !== review.repo.toLowerCase() ||
      live.number !== review.number ||
      live.head === review.head
    )
      throw new Error("Aucune nouvelle révision disponible pour cette PR.");
    const current = this.requireLiveThread(thread.id);
    checkReview(current.prReview, message);
    if (this.locks.isLocked(thread.projectId)) throw new Error("Projet verrouillé.");
    return this.startPrReview({
      projectId: thread.projectId,
      pr: `https://github.com/${review.repo}/pull/${review.number}`,
      reviewers: review.reviewers,
      judge: review.judge,
      supervised: true,
      replay,
    });
  }

  /** Fetches the pull request, then starts the reviewers; what goes wrong is kept on the review. */
  private prepareInBackground(id: string, project: Project, number: number, asked?: string) {
    const step = this.prepareReview(id, project, number, asked).catch((error: unknown) => {
      const review = this.store.getThread(id)?.prReview;
      if (!review || this.closed) return;
      this.updateThread(id, {
        prReview: {
          ...review,
          phase: "failed",
          endedAt: Date.now(),
          error: error instanceof Error ? error.message : String(error),
        },
      });
      if (review.publishToGithub && review.repo && review.head) {
        this.markReviewStatusError(id, review.repo, review.head, "Revue MoonAgentic en échec");
      }
    });
    this.steps.add(step);
    void step.finally(() => this.steps.delete(step));
  }

  /**
   * « Relancer la revue »: a review that failed before any reviewer started (the pull request
   * could not be read, say) starts over in its own thread, with the same reviewers.
   */
  restartPrReview(threadId: string): void {
    const thread = this.requireThread(threadId);
    const review = thread.prReview;
    if (!review || review.phase !== "failed" || thread.workspace) {
      throw new Error("Seule une revue qui a échoué avant de commencer peut être relancée ici.");
    }
    const project = this.store.getProject(thread.projectId);
    if (!project) throw new Error("Projet introuvable.");
    for (const r of review.reviewers) this.agents.launch(r.agentId);
    if (review.judge) this.agents.launch(review.judge.agentId);
    const { error: _error, endedAt: _endedAt, published: _published, ...rest } = review;
    this.updateThread(threadId, {
      prReview: {
        ...rest,
        phase: "preparing",
        reviewers: review.reviewers.map((r) => ({
          agentId: r.agentId,
          ...(r.model ? { model: r.model } : {}),
          status: "waiting" as const,
        })),
        startedAt: Date.now(),
      },
    });
    this.prepareInBackground(threadId, project, review.number, review.repo || undefined);
  }

  /** Fetches the pull request into a folder of the review's own, then starts its reviewers. */
  private async prepareReview(
    threadId: string,
    project: Project,
    number: number,
    asked: string | undefined,
  ): Promise<void> {
    const repo = await this.prService.githubRemoteFor(project.id, project.path);
    if (!repo) throw new Error("Ce projet n'est pas relié à un dépôt GitHub.");
    if (asked && asked.toLowerCase() !== repo.toLowerCase()) {
      throw new Error(`Cette PR est dans ${asked}, mais ce projet est ${repo}.`);
    }
    const github = await this.pullRequests();
    if (!github) throw new Error(NO_GITHUB("lire la PR"));
    const pr = await github.find(repo, String(number));
    if (!pr) throw new Error(`La PR #${number} n'existe pas dans ${repo}.`);
    const previous = this.store.getThread(threadId)?.prReview?.replay;
    if (previous && previous.head === pr.head)
      throw new Error("Aucune révision plus récente à relire.");
    const { head, mergeBase } = await fetchPullRequest(project.path, number, pr.head, pr.base);
    if (head !== pr.head) throw new Error("La tête de la PR a changé pendant la récupération.");
    if (this.closed) return;
    const start = await worktreeStart(project.path);
    // The folder starts at the pull request's last commit; its changes are counted from
    // where it leaves its base, so the review panel shows the pull request.
    const own = this.ownWorkspace(`revue-pr-${number}`, threadId);
    const workspace: Workspace = {
      ...own,
      // A branch of its own, which `drop` may delete: never one the repository already has.
      branch: branchNameFree(await takenBranchNames(project.path), own.branch)
        ? own.branch
        : await this.newBranch(project.path, `revue-pr-${number}`, threadId),
      base: mergeBase,
      ...(start.subdir ? { subdir: start.subdir } : {}),
    };
    await ensureWorktree(project.path, workspace.path, workspace.branch, head);
    // Until the thread keeps it, the folder and its branch are nobody's: dropped when the
    // review was stopped, deleted or failed meanwhile, or they would stay on disk.
    const drop = async () => {
      await removeWorktree(project.path, workspace.path).catch(() => undefined);
      await deleteBranch(project.path, workspace.branch).catch(() => undefined);
    };
    let changes: Awaited<ReturnType<typeof reviewChanges>>;
    try {
      changes = await reviewChanges(workspace.path, mergeBase, true);
      if (changes.revision !== head) throw new Error("Révision de départ différente ou modifiée.");
    } catch (error) {
      await drop();
      throw error;
    }
    const review = this.store.getThread(threadId)?.prReview;
    if (this.closed || !review || review.phase !== "preparing") return drop();
    this.updateThread(threadId, {
      workspace,
      prReview: {
        ...review,
        repo,
        title: plainLabel(pr.title),
        url: pr.url,
        head,
        base: pr.base,
      },
    });
    if (review.publishToGithub && github.setCommitStatus) {
      const pending = github
        .setCommitStatus(repo, head, {
          context: MOONAGENTIC_REVIEW_CONTEXT,
          state: "pending",
          description: "Relecture MoonAgentic en cours…",
        })
        .catch(() => undefined);
      this.pendingReviewStatus.set(threadId, pending);
      this.steps.add(pending);
      void pending.finally(() => {
        if (this.pendingReviewStatus.get(threadId) === pending) {
          this.pendingReviewStatus.delete(threadId);
        }
        this.steps.delete(pending);
      });
    }
    const prompt = reviewPrompt({
      repo,
      number,
      title: pr.title,
      url: pr.url,
      base: pr.base,
      head,
      diff: diffText(changes),
      ...(review.replay ? { replay: review.replay } : {}),
      others: review.reviewers.length - 1,
    });
    this.reviews.start(threadId, prompt);
  }

  /**
   * Publishes a finished PR review to GitHub: upserts a single `<!-- moonagentic-review -->`
   * synthesis comment on the PR and sets the `MoonAgentic Review` commit status on `review.head`.
   */
  async publishPrReview(threadId: string, options?: { silent?: boolean }): Promise<void> {
    const thread = this.requireThread(threadId);
    const review = thread.prReview;
    if (!review) throw new Error("Cette discussion ne relit pas de PR.");
    if (review.phase !== "done") {
      throw new Error("Attends la fin de la revue avant de la publier sur GitHub.");
    }
    if (!review.repo || !review.head) {
      throw new Error("Commit ou dépôt GitHub inconnu pour cette revue.");
    }
    if (this.publishingReviews.has(threadId)) return;
    this.publishingReviews.add(threadId);
    const status = githubReviewStatus(review);
    const body = formatGithubReviewComment(review);
    try {
      const github = await this.pullRequests();
      if (!github?.setCommitStatus || !github.upsertComment) {
        throw new Error(NO_GITHUB("publier la revue sur GitHub"));
      }
      const live = await github.find(review.repo, String(review.number));
      if (
        !live ||
        live.head !== review.head ||
        live.number !== review.number ||
        live.repo.toLowerCase() !== review.repo.toLowerCase()
      )
        throw new Error("La PR a changé. Relis sa révision courante avant publication.");
      const comment = await github.upsertComment(
        review.repo,
        review.number,
        MOONAGENTIC_REVIEW_MARKER,
        body,
      );
      // Wait for any in-flight `pending` status so it can never land after the final verdict.
      await this.pendingReviewStatus.get(threadId)?.catch(() => undefined);
      await github.setCommitStatus(review.repo, review.head, {
        context: MOONAGENTIC_REVIEW_CONTEXT,
        state: status.state,
        description: status.description,
      });
      const current = this.store.getThread(threadId)?.prReview;
      if (current && !this.closed) {
        this.updateThread(threadId, {
          prReview: {
            ...current,
            published: {
              at: Date.now(),
              commit: review.head,
              state: status.state,
              ...(comment.url ? { commentUrl: comment.url } : {}),
            },
          },
        });
      }
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      if (options?.silent) {
        const current = this.store.getThread(threadId)?.prReview;
        if (current && !this.closed) {
          this.updateThread(threadId, {
            prReview: {
              ...current,
              published: {
                at: Date.now(),
                commit: review.head,
                state: status.state,
                error: why,
              },
            },
          });
        }
        console.error(`Publication GitHub PR #${review.number} :`, why);
        return;
      }
      throw error;
    } finally {
      this.publishingReviews.delete(threadId);
    }
  }

  /** Clears a previously posted `pending` commit status when an auto-review fails or is stopped. */
  private markReviewStatusError(
    threadId: string,
    repo: string,
    head: string,
    description: string,
  ): void {
    const step = (async () => {
      await this.pendingReviewStatus.get(threadId)?.catch(() => undefined);
      const github = await this.pullRequests();
      if (!github?.setCommitStatus) return;
      await github.setCommitStatus(repo, head, {
        context: MOONAGENTIC_REVIEW_CONTEXT,
        state: "error",
        description,
      });
    })().catch(() => undefined);
    this.steps.add(step);
    void step.finally(() => this.steps.delete(step));
  }

  /** Projects with « Relire automatiquement les PR » active (git, unlocked, neither paused nor archived). */
  private autoReviewProjects(): Project[] {
    const enabled = new Set(this.store.getSetting<string[]>(AUTO_REVIEW_PROJECTS, []));
    if (!enabled.size) return [];
    const archived = new Set(this.store.getSetting<string[]>(ARCHIVED_PROJECTS, []));
    const paused = new Set(this.store.getSetting<string[]>(PAUSED_PROJECTS, []));
    return this.store.listProjects().filter((p) => {
      if (
        !enabled.has(p.id) ||
        archived.has(p.id) ||
        paused.has(p.id) ||
        this.locks.isLocked(p.id)
      ) {
        return false;
      }
      if (this.removingProjects.has(p.id) || this.isDiscussions(p.id)) return false;
      return !!this.withGit(p).git;
    });
  }

  /**
   * Starts at most one automatic `/revue` on a project's newest unreviewed open non-draft PR
   * (capped globally to avoid saturating local agents).
   */
  private maybeAutoReview(projectId: string, repo: string, openPrs: PullRequestInfo[]): void {
    if (this.closed || this.removingProjects.has(projectId)) return;
    if (!this.store.getSetting<string[]>(AUTO_REVIEW_PROJECTS, []).includes(projectId)) return;
    if (this.paused(projectId) || this.locks.isLocked(projectId)) return;
    if (this.store.getSetting<string[]>(ARCHIVED_PROJECTS, []).includes(projectId)) return;

    const threads = this.store.listThreads();
    const activeAuto = threads.filter(
      (t) => !t.archived && t.prReview?.auto && reviewAtWork(t.prReview),
    );
    if (activeAuto.length >= 2) return;
    if (activeAuto.some((t) => t.projectId === projectId)) return;

    const team = pickAutoReviewTeam(
      this.coordinators.coordinatorSettings(),
      this.catalog.list(),
      this.catalog.favorites(),
    );
    if (!team.reviewers.length) return;

    type SeenEntry = { head: string; threadId: string; at: number };
    const seen = {
      ...this.store.getSetting<Record<string, SeenEntry>>(AUTO_REVIEWED_PRS, {}),
    };
    let seenChanged = false;
    const repoKey = repo.toLowerCase();
    const candidates = [...openPrs]
      .filter((pr) => pr.state === "open" && !pr.fork && !!pr.head)
      .sort((a, b) => b.number - a.number);

    for (const pr of candidates) {
      const key = `${repoKey}#${pr.number}`;
      if (seen[key]?.head === pr.head) continue;
      // Skip if any live review thread on this project or GitHub repo is already reviewing or reviewed this commit.
      const existing = threads.find(
        (t) =>
          !t.archived &&
          t.prReview?.number === pr.number &&
          (t.projectId === projectId || t.prReview.repo.toLowerCase() === repoKey) &&
          (reviewAtWork(t.prReview) || t.prReview.head === pr.head),
      );
      if (existing) continue;
      // Skip if `MoonAgentic Review` already has a completed status on this exact commit.
      const alreadyChecked = pr.checks.some(
        (c) =>
          c.name === MOONAGENTIC_REVIEW_CONTEXT && (c.state === "passed" || c.state === "failed"),
      );
      if (alreadyChecked) {
        seen[key] = { head: pr.head, threadId: "", at: Date.now() };
        seenChanged = true;
        continue;
      }
      try {
        const ref = parsePullRequestUrl(pr.url) ? pr.url : String(pr.number);
        const threadId = this.startPrReview({
          projectId,
          pr: ref,
          reviewers: team.reviewers,
          ...(team.judge ? { judge: team.judge } : {}),
          auto: true,
          publishToGithub: true,
        });
        seen[key] = { head: pr.head, threadId, at: Date.now() };
        seenChanged = true;
        break;
      } catch (error) {
        console.error(`Auto-revue PR #${pr.number} (${repo}) :`, error);
      }
    }

    if (seenChanged) {
      const entries = Object.entries(seen)
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, 200);
      this.store.setSetting(AUTO_REVIEWED_PRS, Object.fromEntries(entries));
    }
  }

  /** Schedules an immediate pull-request poll (e.g. when « Relire automatiquement les PR » is enabled). */
  private triggerAutoReviewWatch(): void {
    if (this.closed) return;
    const step = this.watchPullRequests({ immediate: true }).catch(() => undefined);
    this.steps.add(step);
    void step.finally(() => this.steps.delete(step));
  }

  /** How coordinators route work, as set in the settings. */
  coordinatorSettings(): CoordinatorSettings {
    return this.coordinators.coordinatorSettings();
  }

  /** The project's coordinator, made with this agent when the project has none yet. */
  openCoordinator(projectId: string, agentId: string, model?: string): string {
    return this.coordinators.openCoordinator(projectId, agentId, model);
  }

  /** The bridge's first call: what it was started with, once, for the token of its project. */
  coordinatorExchange(bootstrap: string): string {
    return this.coordinators.coordinatorExchange(bootstrap);
  }

  /**
   * What the iPhone widgets show: quotas, the threads that wait or work, Hermes. Asking reads
   * the quotas again when they are old, as an open window does, without waiting for long.
   */
  async widget(): Promise<WidgetData> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.quotas.fresh().catch(() => undefined),
      new Promise((resolve) => {
        timer = setTimeout(resolve, WIDGET_QUOTA_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    return widgetData({
      now: Date.now(),
      agents: this.catalog.list(),
      quotas: this.quotas.list(),
      projects: this.store.listProjects(),
      threads: this.store.listThreads().map((t) => reviewForDisplay(this.asEnded(t))),
      requests: this.pendingRequests(),
      questions: this.pendingQuestions(),
      hermes: this.hermes.status(),
      clock: this.threadClock,
      locked: (projectId) => this.locks.isLocked(projectId),
      modelName: (agentId, model) => this.quotaRelief.modelNames(agentId, model)[1],
    });
  }

  /** One tool call of Hermes, from its bridge. */
  hermesCall(token: string, tool: string, args: unknown, signal?: AbortSignal): Promise<unknown> {
    return this.hermes.call(token, tool, args, signal);
  }

  /** One tool call of a coordinator, from its bridge. */
  coordinatorCall(
    token: string,
    tool: string,
    args: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.coordinators.coordinatorCall(token, tool, args, signal);
  }

  /**
   * For the user writing to a review's thread: the review's real state, given before the
   * message. The server runs the reviewers, so the agent would otherwise know nothing of it.
   */
  private reviewContext(threadId: string): string | undefined {
    const thread = this.store.getThread(threadId);
    return thread?.prReview && !thread.parentId ? reviewStatus(thread.prReview) : undefined;
  }

  /** Everything the agent said in the thread's last turn. */
  private lastReply(threadId: string): string {
    const items = this.lastTurn(threadId);
    return items
      .slice(items.findLastIndex((i) => i.kind === "user") + 1)
      .flatMap((i) => (i.kind === "agent" ? [i.text] : []))
      .join("\n");
  }

  /** Turns the whole server may run at once. */
  private maxTurns(): number {
    return this.coordinators.coordinatorSettings().maxTurns ?? DEFAULT_MAX_TURNS;
  }

  /** Turns at work now: not those in line, nor those waiting for the user's answer. */
  private turnsAtWork(): number {
    let n = 0;
    for (const id of this.turns.keys()) {
      if (!this.line.has(id) && this.store.getThread(id)?.status !== "waiting") n += 1;
    }
    return n;
  }

  /** Lets the turns in line through, first come first served, while places are free. */
  private admit(): void {
    // A project on hold keeps its turns in line; those behind them go first.
    const free = (threadId: string) => {
      const projectId = this.store.getThread(threadId)?.projectId;
      return !projectId || !this.paused(projectId);
    };
    while (this.turnsAtWork() < this.maxTurns() && this.line.next(free));
  }

  /**
   * Sends the user's message to the thread's agent; `context` goes before it, unseen.
   * `byTeam` marks a message MoonAgentic's engine wrote, which the app keeps out of sight.
   * A message the user did not write themselves (a review's, a coordinator's, or `auto`)
   * waits for a place when the server runs as many turns as it may.
   */
  /** A message the user wrote, sent to the thread as theirs. */
  private sendByUser(
    threadId: string,
    text: string,
    attachments?: readonly string[],
    /** The message's id when a screen named the action, see `doneBefore`. */
    sentId?: string,
    boundImages?: ImageRef[],
  ): void {
    if (this.changing.has(threadId)) {
      this.queueMessage(threadId, text, undefined, undefined, undefined, { sentId, attachments });
      return;
    }
    // Written to by hand, a thread waiting in line starts now, its brief first.
    const held = this.store.getThread(threadId)?.held;
    this.bots.userSpoke(threadId);
    const review = this.reviewContext(threadId);
    const coordinator = review ?? this.coordinators.coordinatorContext(threadId);
    this.send(
      threadId,
      held ? `${held}\n\n${text}` : text,
      coordinator ?? this.bots.context(threadId),
      undefined,
      undefined,
      undefined,
      attachments,
      undefined,
      sentId,
      undefined,
      boundImages,
    );
    // Only once it is sent: a refusal keeps the brief where it was, and the coordinator's
    // budgets as they were.
    if (!review && coordinator) this.coordinators.userReached(threadId);
    if (held) this.updateThread(threadId, { held: null });
  }

  /**
   * Takes a thread up again after its agent stopped. The agent is gone, so the next turn
   * starts a new one, which continues its earlier session when it can, with the thread's
   * model as it is now: the user may have picked another one meanwhile. What waits goes
   * first; else the agent is asked to go on.
   */
  resume(threadId: string, sentId?: string): void {
    const thread = this.requireLiveThread(threadId);
    if (thread.suspension)
      throw new Error("Mission suspendue. Choisis sa reprise dans Suivi des missions.");
    if (this.turns.has(threadId)) throw new Error("L'agent travaille encore sur ce fil.");
    if (thread.queue?.length && this.sendNextQueued(threadId)) return;
    this.sendByUser(threadId, RESUME_TEXT, undefined, sentId);
  }

  /**
   * Automatic resume (for example once a quota resets): queued messages go first, otherwise
   * `RESUME_TEXT` is sent with `auto: true` so `maxTurns()`, `unread`, `userTurns`, and bot
   * tracking stay accurate.
   */
  private resumeAuto(threadId: string): void {
    const thread = this.requireLiveThread(threadId);
    if (this.turns.has(threadId)) throw new Error("L'agent travaille encore sur ce fil.");
    if (thread.queue?.length && this.sendNextQueued(threadId)) return;
    this.sendAutoResume(threadId);
  }

  /**
   * Sends `RESUME_TEXT` automatically after a quota takeover or reset, preserving the
   * interrupted turn's coordinator/threads origin (so result/failure/waiting reports still reach
   * the coordinator) and any coordinator/review system context across fresh fallback sessions.
   */
  private sendAutoResume(threadId: string): void {
    if (this.helping(threadId)) throw new Error(HELPER_BUSY);
    const asked = this.lastTurn(threadId).findLast((i) => i.kind === "user");
    const from =
      asked?.kind === "user" && (asked.from === "coordinator" || asked.from === "threads")
        ? asked.from
        : undefined;
    const context = this.reviewContext(threadId) ?? this.coordinators.coordinatorContext(threadId);
    this.send(threadId, RESUME_TEXT, context, undefined, from, true);
  }

  /**
   * Keeps a message for after the turn under way: the user's, or one the project's
   * coordinator leaves. With the thread free and nothing waiting before it, it is sent at
   * once: its turn ended while it was being written.
   */
  queueMessage(
    threadId: string,
    text: string,
    from?: "coordinator" | "hermes" | "bot",
    fromBot?: string,
    mission?: string,
    submission?: { sentId?: string; attachments?: readonly string[] },
  ): string | undefined {
    if (this.verifying.has(threadId))
      throw new Error("Passation en cours. Vérifie la destination avant de renvoyer ce message.");
    const thread = this.requireLiveThread(threadId);
    if (thread.suspension)
      throw new Error("Mission suspendue. Choisis sa reprise dans Suivi des missions.");
    const queue = thread.queue ?? [];
    const id = randomUUID();
    if (
      !this.changing.has(threadId) &&
      !this.turns.has(threadId) &&
      !this.helping(threadId) &&
      queue.length === 0
    ) {
      this.sendQueued(threadId, {
        id,
        text,
        ...(from ? { from } : {}),
        ...(fromBot ? { fromBot } : {}),
        ...(mission ? { mission } : {}),
      });
      return undefined;
    }
    if (queue.length >= MAX_QUEUED_MESSAGES) {
      throw new Error(`${MAX_QUEUED_MESSAGES} messages attendent déjà : retires-en un d'abord.`);
    }
    this.attachments.bindForMessage(threadId, submission?.attachments ?? [], (images) =>
      this.updateThread(threadId, {
        queue: [
          ...queue,
          {
            id,
            text,
            ...(submission?.sentId ? { sentId: submission.sentId } : {}),
            ...(images.length ? { images } : {}),
            ...(from ? { from } : {}),
            ...(fromBot ? { fromBot } : {}),
            ...(mission ? { mission } : {}),
            at: Date.now(),
          },
        ],
      }),
    );
    if (this.changing.has(threadId)) this.queuedDuringChange.add(threadId);
    return id;
  }

  /** Sends a message that waited as what it is: the user's own, the coordinator's, a bot's. */
  private sendQueued(threadId: string, message: Omit<QueuedMessage, "at"> & { at?: number }): void {
    // Written while the coordinator was still answering, the user's message cannot be their
    // go to the plan it showed at the end of that answer: they had not read it yet. Its turn
    // shows the plan again, and the message after it answers.
    const shownAt = this.planShown.get(threadId);
    if (
      shownAt !== undefined &&
      message.at !== undefined &&
      message.at <= shownAt &&
      (!message.from || message.from === "hermes")
    ) {
      this.planShown.delete(threadId);
    }
    if (message.from === "coordinator") {
      this.coordinators.sendFromCoordinator(threadId, message.text);
    } else if (message.from === "hermes") this.sendHermesNow(threadId, message.text);
    else if (message.from === "bot" && message.fromBot) {
      const context = this.botContexts.get(message.id) ?? this.bots.context(threadId);
      this.botContexts.delete(message.id);
      this.send(
        threadId,
        message.text,
        context,
        undefined,
        "bot",
        undefined,
        undefined,
        message.fromBot,
        undefined,
        message.mission,
      );
    } else this.sendByUser(threadId, message.text, undefined, message.sentId, message.images);
  }

  /**
   * A bot's message to another bot's conversation (a mission, or the answer to one): sent at
   * once, or kept for after the turn under way. What its agent is told first waits with it.
   */
  private sendFromBot(
    threadId: string,
    text: string,
    fromBot: string,
    context: string,
    mission?: string,
  ): void {
    const thread = this.requireLiveThread(threadId);
    if (this.turns.has(threadId) || this.helping(threadId) || thread.queue?.length) {
      const id = this.queueMessage(threadId, text, "bot", fromBot, mission);
      if (id) this.botContexts.set(id, context);
      return;
    }
    this.send(
      threadId,
      text,
      context,
      undefined,
      "bot",
      undefined,
      undefined,
      fromBot,
      undefined,
      mission,
    );
  }

  /** The folder a bot's conversation works in, for a bot's thread. */
  private botFolder(thread: Thread): string | undefined {
    if (!thread.bot) return undefined;
    const bot = this.bots.get(thread.bot);
    return bot ? this.bots.folder(bot) : undefined;
  }

  /** How a thread's agent starts: a bot's Hermes as its own profile. */
  private launchFor(thread: Thread): AgentLaunch {
    const launch = this.agents.launch(thread.agentId);
    if (!thread.bot) return launch;
    return { ...launch, args: this.bots.launchArgs(thread.id, launch.args) };
  }

  /**
   * A task of the Planner, at its hour: the user's own words, written to the coordinator with
   * their origin shown. `note` tells the coordinator, and only it, what the Planner knows.
   */
  private sendFromPlanner(threadId: string, text: string, itemId: string, note: string): void {
    const coordinator = this.coordinators.coordinatorContext(threadId);
    this.send(
      threadId,
      text,
      [coordinator, note].filter(Boolean).join("\n\n"),
      undefined,
      "planner",
      undefined,
      undefined,
      undefined,
      itemId,
    );
    // The threads it may open count again from this message, as from one the user typed.
    this.coordinators.userReached(threadId);
  }

  /**
   * The user's own message, written on Discord and brought by Hermes: sent as theirs, with
   * its origin shown, or kept for after the turn under way.
   */
  sendFromHermes(threadId: string, text: string): "sent" | "queued" {
    const thread = this.requireLiveThread(threadId);
    if (this.turns.has(threadId) || this.helping(threadId) || thread.queue?.length) {
      this.queueMessage(threadId, text, "hermes");
      return "queued";
    }
    this.sendHermesNow(threadId, text);
    return "sent";
  }

  private sendHermesNow(threadId: string, text: string): void {
    const held = this.store.getThread(threadId)?.held;
    const review = this.reviewContext(threadId);
    const coordinator = review ?? this.coordinators.coordinatorContext(threadId);
    this.send(threadId, held ? `${held}\n\n${text}` : text, coordinator, undefined, "hermes");
    if (!review && coordinator) this.coordinators.userReached(threadId);
    if (held) this.updateThread(threadId, { held: null });
  }

  /** Changes a message that waits; an empty text takes it out. */
  editQueued(
    threadId: string,
    id: string,
    text: string,
    expected?: string,
    position?: number,
  ): void {
    const thread = this.requireThread(threadId);
    if (expected !== undefined && expected !== queueRevision(thread))
      throw new Error("La file ou le destinataire a changé. Vérifie le nouvel ordre.");
    const queue = thread.queue ?? [];
    // Sent meanwhile: there is nothing left to change, and the screen already shows it.
    if (!queue.some((m) => m.id === id)) throw new Error("Ce message est déjà parti.");
    const next = text.trim()
      ? queue.map((m) => (m.id === id ? { ...m, text: text.trim(), revision: randomUUID() } : m))
      : queue.filter((m) => m.id !== id);
    if (text.trim() && position !== undefined) {
      if (!expected || position >= next.length)
        throw new Error("Vérifie la position dans la file.");
      const index = next.findIndex((row) => row.id === id);
      next.splice(position, 0, next.splice(index, 1)[0]!);
    }
    this.updateThread(threadId, { queue: next });
    const removed = !text.trim() && queue.find((m) => m.id === id)?.images;
    if (removed)
      this.attachments.remove(
        threadId,
        removed.map((i) => i.id),
      );
  }

  /**
   * « Corriger tout seul »: from now on, a pull request of the thread's branch that fails its
   * checks or conflicts with its base sends the agent to fix it, a few times at most.
   */
  watchPr(threadId: string, on: boolean): void {
    this.prService.watchPr(threadId, on);
  }

  private pushFix(threadId: string): Promise<void> {
    return this.prService.pushFix(threadId);
  }

  /**
   * Sends a message that waits without waiting for the turn's end: the first one, or the one
   * named, which then goes first. A turn under way is stopped, and the message leaves as
   * soon as the agent has stopped.
   */
  sendQueuedNow(threadId: string, id?: string, expected?: string): void {
    const thread = this.requireLiveThread(threadId);
    if (thread.suspension)
      throw new Error("Mission suspendue. Choisis sa reprise dans Suivi des missions.");
    if (expected !== undefined && expected !== queueRevision(thread))
      throw new Error("La file ou le destinataire a changé. Vérifie le nouvel ordre.");
    const queue = thread.queue ?? [];
    if (!queue.length) throw new Error("Ce message est déjà parti.");
    const busy = this.busy.get(threadId);
    if (busy) throw new Error(busy);
    if (id) {
      const chosen = queue.find((m) => m.id === id);
      if (!chosen) throw new Error("Ce message est déjà parti.");
      if (queue[0] !== chosen) {
        this.updateThread(threadId, { queue: [chosen, ...queue.filter((m) => m !== chosen)] });
      }
    }
    // Another agent does one of its steps: it stops, and the message leaves after it.
    const helper = this.helping(threadId);
    if (helper) {
      this.stopHelper(helper, true).catch((error: unknown) =>
        console.error("File de messages :", error),
      );
      if (!this.turns.has(threadId)) return;
    }
    if (!this.turns.has(threadId)) {
      if (!this.sendNextQueued(threadId)) throw new Error("La file n’a pas pu repartir.");
      return;
    }
    this.sendAfterStop.add(threadId);
    this.cancel(threadId).catch((error: unknown) => console.error("File de messages :", error));
  }

  /**
   * Sends the first message that waits, as a turn of its own. Called when a turn ends by
   * itself, and when the user asks. One that cannot go now keeps its place. `afterError`:
   * the turn ended on an error, which the user looks at before their own messages go on;
   * what a coordinator left still goes, as nobody may be there to send it.
   */
  private sendNextQueued(threadId: string, afterError = false): boolean {
    const thread = this.store.getThread(threadId);
    const queue = thread?.queue ?? [];
    const first = queue[0];
    if (
      !thread ||
      thread.suspension ||
      !first ||
      thread.archived ||
      this.turns.has(threadId) ||
      this.changing.has(threadId)
    )
      return false;
    // They wait for the helper's report, which goes first.
    if (this.helping(threadId)) return false;
    if (afterError && first.from !== "coordinator") return false;
    // What a coordinator left in a row is one message, as it always was.
    // The run ends at the first message that is not the coordinator's: the user's, the
    // user's own sent through Hermes, a bot's each go as what they are.
    const run = first.from === "coordinator" ? queue.findIndex((m) => m.from !== "coordinator") : 1;
    const taken = queue.slice(0, run < 0 ? queue.length : run);
    try {
      this.sendQueued(threadId, { ...first, text: taken.map((m) => m.text).join("\n\n") });
    } catch (error) {
      // Busy for a moment, with a step back or a change of setting.
      if (!this.closed) console.error("File de messages :", error);
      return false;
    }
    this.updateThread(threadId, { queue: queue.slice(taken.length) });
    return true;
  }

  send(
    threadId: string,
    text: string,
    context?: string,
    byTeam?: boolean,
    from?: "coordinator" | "pr" | "remarks" | "hermes" | "threads" | "bot" | "planner",
    auto?: boolean,
    /** The images joined to the message, already sent to the server. */
    attachments?: readonly string[],
    /** The bot that wrote it, for `from: "bot"`. */
    fromBot?: string,
    /** The message's id when a screen named the action, see `doneBefore`. */
    sentId?: string,
    /** For a bot's mission: its card in the sending bot's conversation. */
    mission?: string,
    boundImages?: ImageRef[],
  ): void {
    if (this.verifying.has(threadId))
      throw new Error("Passation en cours. Vérifie la destination avant de renvoyer ce message.");
    const thread = this.requireLiveThread(threadId);
    if (thread.suspension)
      throw new Error("Mission suspendue. Choisis sa reprise dans Suivi des missions.");
    if (this.turns.has(threadId) || this.startingTurns.has(threadId)) {
      throw new Error("L'agent travaille encore sur ce fil.");
    }
    // Only the helper's report starts the thread while it works in the same folder.
    if (from !== "threads" && this.helping(threadId)) throw new Error(HELPER_BUSY);
    // A turn whose message could not be kept is not started: the user sends it again later.
    if (this.storageDown) throw new StorageRefused(this.storageDown);
    // Nothing new starts while the app is replaced: it would be cut off a moment later.
    if (this.app.switching) {
      throw new Error("MoonAgentic installe sa mise à jour : réessaie après le redémarrage.");
    }
    const busy = this.busy.get(threadId);
    if (busy) throw new Error(busy);
    const itemId = sentId ?? `user:${randomUUID()}`;
    const byUser = !byTeam && !auto && (!from || from === "hermes");
    this.startingTurns.add(threadId);
    try {
      this.flushText(threadId);
      if (this.heldIn(threadId)) throw new StorageRefused(this.storageDown ?? "Base de données");
      // A user item is also an acknowledgement to the composer. Publish only after commit.
      const { item, seq, saved, images } = this.attachments.bindForMessage(
        threadId,
        attachments ?? [],
        (uploads) =>
          this.store.transaction(() => {
            const images = boundImages ?? uploads;
            if (pendingRestores(this.store)[threadId])
              setPendingRestore(this.store, threadId, undefined);
            const item: Item = {
              id: itemId,
              kind: "user",
              text,
              ...(images.length ? { images } : {}),
              ...(byTeam ? { byTeam: true as const } : {}),
              ...(from ? { from } : {}),
              ...(from === "bot" && fromBot ? { fromBot } : {}),
              ...(from === "bot" && fromBot && mission ? { mission } : {}),
              at: Date.now(),
            };
            const seq = this.store.putItem(threadId, item);
            this.store.beginAttempt(
              thread,
              itemId,
              this.agents.name(thread.agentId) ?? thread.agentId,
            );
            const saved = this.store.updateThread(threadId, {
              status: "running",
              error: null,
              // Writing in the conversation reads it too.
              ...(byUser && thread.unread ? { unread: false } : {}),
              // A turn on its way: nothing waits for the quota any more.
              ...(thread.quota?.state === "wait" ? { quota: null } : {}),
            });
            return { item, seq, saved, images };
          }),
      );
      this.publishItem(threadId, item, seq);
      this.publishThread(saved, { status: "running" });
      if (thread.quota?.state === "wait") this.quotaRelief.clearRetry(threadId);
      // This turn's own end is the one that counts from here.
      this.unsettled.delete(threadId);
      const turnId = randomUUID();
      this.turnIds.set(threadId, turnId);
      this.lastTurnIds.set(threadId, turnId);
      // The user's own words, here or on Discord: never a wake nor a review's turn.
      if (byUser) this.userTurns.add(threadId);
      else this.userTurns.delete(threadId);
      this.cancelled.delete(threadId);
      this.userCancelled.delete(threadId);
      this.promptedTurns.delete(threadId);
      this.pool.clearIdle(threadId);
      const queued = !!(byTeam || from || auto);
      const turn = this.runTurn(thread, text, itemId, context, queued, images)
        .catch((error: unknown) => {
          // A write the database refused where the turn did not expect it: the turn is over all
          // the same, and nothing waits on its promise to say so. Any other failure stays one.
          const refused = storageTrouble(error);
          if (!refused || !this.storageFailed(error)) throw error;
          this.settleTurn(threadId, {
            status: "error",
            error: `${refused} : ce tour n'a pas pu aller au bout.`,
          });
        })
        .finally(() => this.afterTurn(threadId, itemId));
      this.turns.set(threadId, turn);
    } finally {
      this.startingTurns.delete(threadId);
    }
    this.diagnostics?.onActivityChanged();
  }

  /**
   * What the end of a turn sets going, whatever its end. Each write stands alone: one the
   * database refuses (see `wrote`) keeps neither the next from being tried nor the thread
   * from going on.
   */
  private async afterTurn(threadId: string, userId: string): Promise<void> {
    let reviewed = true;
    // Keep the turn occupied until the checkout has been verified, before the next phase.
    if (!this.closed) {
      const ended = this.store.getThread(threadId);
      if (ended?.role === "reviewer" && ended.parentId) {
        const owner = this.store.getThread(ended.parentId);
        const revision = owner?.prReview?.head;
        if (owner?.prReview && reviewAtWork(owner.prReview)) {
          reviewed = !!(
            revision &&
            owner.workspace &&
            (await nothingPast(owner.workspace.path, revision))
          );
        }
      }
    }
    const cancelled = this.cancelled.has(threadId);
    if (!this.closed)
      this.wrote(() => {
        const now = this.store.getThread(threadId);
        if (now) this.store.endAttempt(this.asEnded(now), userId, cancelled);
      });
    const cancelledByUser = this.userCancelled.delete(threadId);
    const prompted = this.promptedTurns.delete(threadId);
    const byUser = this.userTurns.delete(threadId);
    const leavePlan = this.planApproved.delete(threadId);
    this.turns.delete(threadId);
    this.diagnostics?.onActivityChanged();
    // What was said in this turn can be searched for without waiting on a search.
    this.indexSearchSoon();
    // A place is free for the first turn in line.
    if (!this.closed) this.admit();
    this.turnIds.delete(threadId);
    this.cancelled.delete(threadId);
    this.toolNames.delete(threadId);
    this.flushText(threadId);
    if (cancelledByUser && !this.closed && this.store.getThread(threadId)) {
      this.wrote(() =>
        this.putItem(threadId, {
          id: `cancelled:${randomUUID()}`,
          kind: "cancelled",
          at: Date.now(),
        }),
      );
    }
    if (prompted && !this.closed) {
      const now = this.store.getThread(threadId);
      const lastId = this.store.lastItem(threadId)?.id;
      if (now && lastId) {
        this.wrote(() => this.store.markAgentSessionSeen(threadId, now.agentId, lastId));
      }
    }
    // An agent killed in a quiet stretch could not say it was over.
    this.wrote(() => {
      if (this.store.getThread(threadId)?.quietSince) {
        this.updateThread(threadId, { quietSince: null });
      }
    });
    this.pool.leftIdle(threadId);
    if (!this.closed) {
      // What the turn used shows in the agent's figures soon after.
      const agentId = this.store.getThread(threadId)?.agentId;
      if (agentId) this.quotas.afterTurn(agentId);
      this.wrote(() => {
        const summary = summaryOf(this.lastReply(threadId));
        const now = this.store.getThread(threadId);
        if (summary && now && now.summary !== summary) this.updateThread(threadId, { summary });
        // Answered with no window on it: unread, until it is opened. A review's reviewers are
        // read through its thread, and a coordinator on its project's page.
        const seen = [...this.clients].some((c) => c.openThreadIds?.has(threadId));
        if (summary && now && !seen && !cancelled && !now.parentId && now.kind !== "coordinator") {
          this.updateThread(threadId, { unread: true });
        }
      });
    }
    // Last, so the review can give the thread its next message. A server stopping leaves
    // its reviews as they are, for the next start to find them cut short.
    try {
      if (!this.closed) this.reviews.turnEnded(threadId, cancelled, reviewed);
    } catch (error) {
      console.error("Revue :", error);
    }
    try {
      if (!this.closed) this.bots.turnEnded(threadId, cancelled);
    } catch (error) {
      console.error("Bots :", error);
    }
    // Capture the turn outcome before dispatching any refusal follow-up, because `send()`
    // immediately switches the thread back to `running` and would otherwise mask an error.
    const ended = this.store.getThread(threadId);
    const failed = !!ended && this.asEnded(ended).status === "error";
    // What the user said with a refusal is their next message, now that the agent can
    // take one. A turn they stopped starts nothing, so the words go with it.
    const followUp = this.followUps.get(threadId);
    this.followUps.delete(threadId);
    if (followUp && !this.closed && !cancelled && !this.turns.has(threadId)) {
      try {
        this.send(threadId, followUp);
      } catch (error) {
        if (!this.storageFailed(error)) console.error("Message après un refus :", error);
      }
    }
    // A turn the user stopped starts nothing by itself: what waits goes after the next one.
    // One that ended on an error holds the user's own messages back: they look at it first.
    // Unless they stopped it for a message that waits to go now.
    const atOnce = this.sendAfterStop.delete(threadId);
    // A coordinator in plan mode that answered the user has shown its plan: the user's next
    // message may be their go. A wake, a stop or an error shows none.
    if (
      !leavePlan &&
      byUser &&
      !cancelled &&
      !failed &&
      ended?.kind === "coordinator" &&
      inPlanMode(this.catalog.settingsFor(ended.agentId, ended.model), ended.settings)
    ) {
      this.planShown.set(threadId, Date.now());
    }
    // A quota that ran out: a fallback model takes over, or the thread waits for the reset.
    // Either is the thread's next step, never both, and nothing else goes on meanwhile.
    if (!cancelled && !this.closed && !this.turns.has(threadId) && this.onQuotaStop(threadId)) {
      this.prService.clearFixing(threadId);
      return;
    }
    // A thread that got through a turn on its fallback, with no going back, is just on it now.
    if (!this.closed && !failed) this.settleRelief(threadId);
    // A fix of the pull request whose words after a refusal go on in a new turn is pushed
    // when that one ends.
    if (this.prService.isFixing(threadId) && this.turns.has(threadId)) return;
    const fixing = this.prService.consumeFixing(threadId);
    this.wrote(() => {
      // A fix of the pull request is pushed before anything else goes on.
      if (fixing && !this.closed && !cancelled && !failed) {
        const pushed = this.pushFix(threadId).catch((error: unknown) => {
          if (!this.storageFailed(error)) console.error("Envoi du correctif :", error);
        });
        this.steps.add(pushed);
        void pushed.finally(() => this.steps.delete(pushed));
        return;
      }
      // The plan the user said go to is carried out: the coordinator is out of plan mode
      // before anything else reaches it.
      if (leavePlan && !this.closed) {
        this.leavePlanMode(threadId, () => this.goOn(threadId, cancelled, failed, atOnce));
        return;
      }
      this.goOn(threadId, cancelled, failed, atOnce);
    });
  }

  /**
   * Whether the coordinator's running turn is the user's answer to the plan it showed in
   * plan mode. The coordinator acts on it only when that answer says go; it then leaves plan
   * mode at the end of the turn, as if the user had typed `/agent`.
   */
  private approvePlan(coordinatorId: string): boolean {
    if (!this.userTurns.has(coordinatorId) || !this.planShown.has(coordinatorId)) return false;
    this.planApproved.add(coordinatorId);
    return true;
  }

  /** Takes the thread back to its agent's usual mode, then goes on. */
  private leavePlanMode(threadId: string, then: () => void): void {
    this.planShown.delete(threadId);
    const thread = this.store.getThread(threadId);
    const settings = thread && this.catalog.settingsFor(thread.agentId, thread.model);
    const modes = planModes(settings);
    const left =
      thread && modes && inPlanMode(settings, thread.settings)
        ? this.setSetting(threadId, modes.setting.id, modes.normal)
        : Promise.resolve();
    const step = left
      .catch((error: unknown) => console.error("Sortie du mode plan :", describe(error)))
      .finally(() => {
        if (!this.closed) this.wrote(then);
      });
    this.steps.add(step);
    void step.finally(() => this.steps.delete(step));
  }

  /**
   * What follows a turn: the messages that wait, else the next thread in line behind the same
   * coordinator, which also hears what this one did.
   */
  private goOn(threadId: string, cancelled: boolean, failed: boolean, atOnce: boolean): void {
    if (this.closed || this.turns.has(threadId)) return;
    const onHold = this.store.getThread(threadId)?.suspension;
    const pendingReport = onHold ? undefined : this.pendingHelperReports.get(threadId);
    if (pendingReport !== undefined) {
      const live = this.store.getThread(threadId);
      if (!live || live.archived) {
        this.helperSources.delete(threadId);
        this.pendingHelperReports.delete(threadId);
      } else if (!cancelled && !this.helping(threadId)) {
        this.pendingHelperReports.delete(threadId);
        this.tellHelped(threadId, pendingReport);
        if (this.turns.has(threadId)) return;
      }
    }
    if ((atOnce || !cancelled) && this.sendNextQueued(threadId, failed && !atOnce)) return;
    // A place is free: the next thread in line behind the same coordinator starts.
    const thread = this.store.getThread(threadId);
    // A helper done with its step: its thread goes on, with what it did.
    if (thread?.role === "helper") {
      this.helperEnded(thread, cancelled, failed);
      return;
    }
    const openedBy = thread?.openedBy;
    if (openedBy) this.coordinators.drainLine(openedBy);
    // Handed a step to a helper, the thread is not done: it speaks once it has gone on.
    if (openedBy && !cancelled && !thread?.helper) {
      if (failed) this.reportFailure(threadId);
      else {
        const reported = this.reportResult(threadId).catch((error: unknown) => {
          if (!this.storageFailed(error)) console.error("Rapport du résultat :", error);
        });
        this.steps.add(reported);
        void reported.finally(() => this.steps.delete(reported));
      }
    }
    // A coordinator free again hears what its threads did meanwhile. Not after a stop or an
    // error: the user looks at it first, and the news waits for its next turn.
    if (thread?.kind === "coordinator" && !cancelled && !failed) this.wakeCoordinator(threadId);
    // Once the turn is truly out of `this.turns`, let the Planner settle finished tasks or send
    // a task that was waiting for this coordinator (even if `summary` did not change).
    if (!this.turns.has(threadId)) this.planner.onThread(threadId);
  }

  /**
   * A helper ended its turn: the thread it helps hears what it did, in a message of
   * MoonAgentic's that the thread does not show, and goes on from there. Its step in the plan
   * is done, unless the helper stopped short.
   */
  private helperEnded(helper: Thread, cancelled: boolean, failed: boolean): void {
    const parent = helper.parentId ? this.store.getThread(helper.parentId) : undefined;
    const stopped = this.stoppedHelpers.get(helper.id);
    this.stoppedHelpers.delete(helper.id);
    this.wrote(() => this.updateThread(helper.id, { archived: true }));
    if (!parent || parent.helper !== helper.id) return;
    const by = this.modelName(helper.agentId, helper.model);
    const entries = parent.plan?.entries;
    const at = entries?.findIndex((e) => e.helperId === helper.id) ?? -1;
    const ended = this.asEnded(helper);
    const helperError = ended.status === "error" ? ended.error : undefined;
    const turn = this.lastTurn(helper.id);
    const said = this.lastReply(helper.id).trim();
    const quotaAnswer = turn.some((i) => i.kind === "tool") ? undefined : said;
    const quota = quotaStopped(helperError, quotaAnswer);
    const done = !cancelled && !failed && !quota && stopped === undefined;
    this.journeys.helperEnded(parent.id, helper.id, done);
    // Done, the step is; stopped by the user, it is the thread's again, as it was before.
    const step = (e: PlanEntry): PlanEntry => {
      const { helperId: _helperId, by: _by, endedAt: _endedAt, ...active } = e;
      if (done) return { ...active, by, status: "completed", endedAt: Date.now() };
      const { startedAt: _startedAt, ...rest } = active;
      return { ...rest, status: "pending" };
    };
    this.wrote(() =>
      this.updateThread(parent.id, {
        helper: null,
        ...(entries && at >= 0
          ? {
              plan: {
                ...parent.plan!,
                entries: entries.map((e, i) => (i === at ? step(e) : e)),
              },
            }
          : {}),
      }),
    );
    if (stopped !== undefined) {
      if (stopped) this.sendNextQueued(parent.id);
      return;
    }
    const named = at >= 0 ? ` l'étape « ${entries![at]!.content} »` : "";
    const now = this.store.getThread(helper.id);
    const text = quota
      ? `${by} a épuisé son quota avant la fin de${named || " son travail"}. Reprends toi-même ce qui reste.`
      : cancelled
        ? `${by} s'est arrêté avant la fin de${named || " son travail"}. Reprends toi-même ce qui reste.`
        : failed
          ? `${by} s'est arrêté sur une erreur${named ? ` pendant${named}` : ""} : ${now?.error ?? "sans message"}. Reprends toi-même ce qui reste.`
          : `${by} a fini${named || " ce que tu lui as confié"}, dans ton dossier et sur ta branche. Son rapport :\n\n${said || "(aucun mot)"}\n\nVérifie ce qu'il a fait, puis continue ton plan.`;
    // A thread put away meanwhile is not woken: it is no longer at work, that is all.
    if (!parent.archived) {
      const source = turn.findLast((i) => i.kind === "user");
      if (source)
        this.helperSources.set(parent.id, [
          ...(this.helperSources.get(parent.id) ?? []),
          { threadId: helper.id, userId: source.id },
        ]);
      this.tellHelped(parent.id, text);
    }
  }

  /** The helper's report goes to its thread once that one is free: after a turn the user asked. */
  private tellHelped(threadId: string, text: string): void {
    if (this.closed) return;
    const thread = this.store.getThread(threadId);
    if (!thread || thread.archived) return;
    const kept = this.pendingHelperReports.get(threadId);
    const all = kept ? `${kept}\n\n${text}` : text;
    if (this.turns.has(threadId) || this.helping(threadId)) {
      this.pendingHelperReports.set(threadId, all);
      return;
    }
    this.pendingHelperReports.delete(threadId);
    const receipt = "user:" + randomUUID();
    try {
      this.send(
        threadId,
        all,
        HELPER_CONTEXT,
        undefined,
        "threads",
        undefined,
        undefined,
        undefined,
        receipt,
      );
    } catch (error) {
      this.pendingHelperReports.set(threadId, all);
      if (!this.storageFailed(error)) console.error("Retour d'un agent d'appoint :", error);
      return;
    }
    const sources = this.helperSources.get(threadId);
    this.helperSources.delete(threadId);
    if (sources)
      this.wrote(() => {
        for (const source of sources)
          this.store.linkHelper(source.threadId, source.userId, receipt);
      });
  }

  /** A model's name as its messages are signed (« Sonnet 5.5 »), else its agent's. */
  modelName(agentId: string, model: string | undefined): string {
    const agent = this.catalog.list().find((a) => a.id === agentId);
    if (!agent) return model ?? agentId;
    const name = agent.models?.find((m) => m.id === (model ?? agent.defaultModel))?.name.trim();
    return name && !/^default\b/i.test(name) ? name : agent.name;
  }

  /**
   * Tells, in the coordinator's conversation, what a thread it opened has just finished:
   * the thread's own last words and the files changed on its branch. Nothing is written
   * for it, and the coordinator's agent does not run. Only for work the coordinator sent,
   * once nothing more is on its way: an answer to the user's own message is theirs already.
   */
  private async reportResult(threadId: string): Promise<void> {
    const thread = this.store.getThread(threadId);
    if (!thread?.openedBy || thread.archived || thread.status !== "idle") return;
    if (thread.queue?.length) return;
    if (!this.store.getThread(thread.openedBy)) return;
    const turn = this.lastTurn(threadId);
    const asked = turn.findLast((i) => i.kind === "user");
    // What it was asked, or its helper's report on a step of that work.
    if (asked?.kind !== "user" || (asked.from !== "coordinator" && asked.from !== "threads"))
      return;
    // Its conclusion: what it said last, after its tools, not how it set out. Words before its
    // last tool only said what it was about to do; keeping its plan up to date is no work.
    const lastTool = turn.findLastIndex((i) => i.kind === "tool" && !PLAN_TOOL.test(i.title));
    const last = turn.findLast((i, n) => n > lastTool && (i.kind === "agent" || i.kind === "user"));
    // A turn that ends on a tool (a commit, a note) has no words after it: the coordinator,
    // told not to watch its threads, still hears that it is over.
    const summary = (last?.kind === "agent" ? resultLead(last.text) : "") || NO_WORDS_RESULT;
    const changed = await this.review(threadId).catch(() => undefined);
    // Meanwhile the thread may have started again, or gone with its coordinator, or its
    // coordinator's conversation gone to the archive: the result goes to the one now.
    if (this.closed || this.turns.has(threadId)) return;
    const coordinatorId = this.store.getThread(threadId)?.openedBy;
    if (!coordinatorId) return;
    if (this.store.getThread(coordinatorId)?.kind !== "coordinator") return;
    const files = changed?.files.map((f) => f.path) ?? [];
    const more = Math.max(0, files.length - RESULT_FILES) + (changed?.omitted ?? 0);
    // The questions it asked with a tool and left for the next message to answer.
    const questions = turn.flatMap((i) =>
      i.kind === "tool" && i.questions?.length && !i.form ? i.questions : [],
    );
    this.wrote(() => {
      this.putItem(coordinatorId, {
        id: `result:${threadId}:${asked.id}`,
        attemptId: asked.id,
        kind: "result",
        threadId,
        title: thread.title,
        summary,
        // The whole answer when it says more than its first sentences: a table, a list.
        ...(last?.kind === "agent" &&
        last.text.trim() &&
        summaryOf(last.text, REPORT_LIMIT) !== summary
          ? { report: last.text.trim().slice(0, REPORT_LIMIT) }
          : {}),
        files: files.slice(0, RESULT_FILES),
        ...(more ? { moreFiles: more } : {}),
        at: Date.now(),
      });
      this.tellCoordinator(coordinatorId, {
        threadId,
        line: newsLine({
          kind: "done",
          threadId,
          title: thread.title,
          said: last?.kind === "agent" ? last.text : undefined,
          questions,
        }),
        still: () => this.stillTurn(threadId, asked.id, "idle"),
      });
    });
  }

  /**
   * The same for a thread that stopped on an error, with the error as its words: its
   * coordinator may set it going again, or tell the user what to do.
   */
  private reportFailure(threadId: string): void {
    const to = this.newsTo(threadId);
    if (!to || to.thread.status !== "error" || to.thread.queue?.length) return;
    const error = to.thread.error ?? "";
    this.putItem(to.coordinatorId, {
      id: `result:${threadId}:${to.turn}`,
      attemptId: to.turn,
      kind: "result",
      threadId,
      title: to.thread.title,
      summary: summaryOf(error, RESULT_LIMIT) || "Arrêté sur une erreur.",
      files: [],
      failed: true,
      at: Date.now(),
    });
    this.tellCoordinator(to.coordinatorId, {
      threadId,
      line: newsLine({ kind: "failed", threadId, title: to.thread.title, error }),
      still: () => this.stillTurn(threadId, to.turn, "error"),
    });
  }

  /**
   * Who hears of what a thread did: the coordinator that opened it, for a turn it asked for.
   * What the user asks a thread themselves is theirs to follow, and a review's reviewer is
   * followed by its review.
   */
  private newsTo(
    threadId: string,
  ): { thread: Thread; coordinatorId: string; turn: string } | undefined {
    const thread = this.store.getThread(threadId);
    if (!thread?.openedBy || thread.archived || thread.parentId) return undefined;
    if (this.store.getThread(thread.openedBy)?.kind !== "coordinator") return undefined;
    const asked = this.lastTurn(threadId).findLast((i) => i.kind === "user");
    if (asked?.kind !== "user" || (asked.from !== "coordinator" && asked.from !== "threads"))
      return undefined;
    return { thread, coordinatorId: thread.openedBy, turn: asked.id };
  }

  /** Whether the thread is still as its turn `turn` left it: news of it is still true. */
  private stillTurn(threadId: string, turn: string, status: Thread["status"]): boolean {
    const thread = this.store.getThread(threadId);
    if (!thread || thread.archived || thread.status !== status) return false;
    if (status !== "waiting" && this.turns.has(threadId)) return false;
    return this.lastTurn(threadId).findLast((i) => i.kind === "user")?.id === turn;
  }

  /** Keeps what a thread did for its coordinator, which hears it at once if it is free. */
  private tellCoordinator(coordinatorId: string, news: News): void {
    if (this.closed) return;
    this.coordinators.news.add(news);
    this.wakeCoordinator(coordinatorId);
  }

  /**
   * Wakes the coordinator with what its threads did, in one message that is not the user's,
   * once nothing keeps it: a turn of its own, a request, an error, a quota, a message that
   * waits. The news waits meanwhile, for the end of its next turn.
   */
  private wakeCoordinator(coordinatorId: string): void {
    if (this.closed || this.turns.has(coordinatorId)) return;
    const coordinator = this.store.getThread(coordinatorId);
    if (coordinator?.kind !== "coordinator" || coordinator.archived) return;
    if (coordinator.status !== "idle" || coordinator.held || coordinator.queue?.length) return;
    if (coordinator.quota?.state === "wait" || this.busy.has(coordinatorId)) return;
    // A project on hold starts nothing of its own: the news waits for it to go on.
    if (coordinator.suspension || this.paused(coordinator.projectId)) return;
    if (this.storageDown || this.app.switching || this.removingProjects.has(coordinator.projectId))
      return;
    const wake = this.coordinators.news.take(
      coordinatorId,
      (news) => this.store.getThread(news.threadId)?.openedBy === coordinatorId,
    );
    if (!wake) return;
    try {
      this.send(
        coordinatorId,
        wake.text,
        this.coordinators.wakeContext(coordinatorId, wake.last),
        undefined,
        "threads",
      );
    } catch (error) {
      if (!this.storageFailed(error)) console.error("Réveil du coordinateur :", error);
    }
  }

  /**
   * A thread holds its turn on a question to the user. Answered within a while, nothing
   * more; else its coordinator hears of it, once for the turn, and answers it itself or
   * tells the user. Not for a permission request: the coordinator's page already shows
   * those to the user, and only the user can allow anything.
   */
  private noticeWaiting(threadId: string): void {
    if (this.closed || this.waitNotices.has(threadId)) return;
    const to = this.newsTo(threadId);
    if (!to || this.waitNoticed.get(threadId) === to.turn) return;
    const asked = () => this.pendingQuestions().filter((q) => q.threadId === threadId);
    const waits = () => this.stillTurn(threadId, to.turn, "waiting") && asked().length > 0;
    const timer = setTimeout(() => {
      this.waitNotices.delete(threadId);
      if (this.closed || !waits()) return;
      const now = this.newsTo(threadId);
      if (!now || now.turn !== to.turn) return;
      this.waitNoticed.set(threadId, to.turn);
      this.tellCoordinator(now.coordinatorId, {
        threadId,
        line: newsLine({
          kind: "waiting",
          threadId,
          title: now.thread.title,
          questions: asked().flatMap((q) => q.questions),
        }),
        still: waits,
      });
    }, this.waitNoticeMs);
    timer.unref();
    this.waitNotices.set(threadId, timer);
  }

  private forgetWait(threadId: string): void {
    clearTimeout(this.waitNotices.get(threadId));
    this.waitNotices.delete(threadId);
    this.waitNoticed.delete(threadId);
  }

  /** Resolves once the thread has no turn running. */
  async whenIdle(threadId: string): Promise<void> {
    await this.turns.get(threadId);
  }

  /** User-initiated cancel from a connected client: logged with its source and marked on the timeline. */
  async cancelByUser(threadId: string, client: Client): Promise<void> {
    const before = this.store.getThread(threadId);
    console.log(cancelLogLine(threadId, clientSource(client), before));
    this.activity.stoppedByUser(threadId);
    if (this.turns.has(threadId)) this.userCancelled.add(threadId);
    // Stopped while another agent does one of its steps: that one stops too, and the thread
    // waits for the user, without its report.
    const helper = this.helping(threadId);
    if (helper) await this.stopHelper(helper, false, client);
    await this.cancel(threadId);
  }

  /**
   * Stops a thread's helper at the user's word: its step goes back to the thread, which hears
   * nothing of it. `thenQueued`: the first message that waits leaves once it has stopped.
   */
  private async stopHelper(helperId: string, thenQueued: boolean, client?: Client): Promise<void> {
    this.stoppedHelpers.set(helperId, thenQueued);
    if (!this.turns.has(helperId)) {
      const helper = this.store.getThread(helperId);
      if (helper) this.helperEnded(helper, true, false);
      return;
    }
    await (client ? this.cancelByUser(helperId, client) : this.cancel(helperId));
  }

  /** The helper at work on one of the thread's steps, if any. */
  helping(threadId: string): string | undefined {
    const id = this.store.getThread(threadId)?.helper;
    const helper = id ? this.store.getThread(id) : undefined;
    return helper && !helper.archived ? helper.id : undefined;
  }

  async cancel(threadId: string): Promise<void> {
    // An agent only cancels a prompt it already has: one that is still starting never sees
    // the request, so the turn remembers it and stops before sending its prompt.
    const turn = this.turns.get(threadId);
    if (turn) this.cancelled.add(threadId);
    this.catchingUp.get(threadId)?.();
    // Still in line: it leaves it, and its turn ends there.
    this.line.leave(threadId);
    this.pool.abortStart(threadId);
    this.settlePermissions(threadId);
    // Nothing waits on the user any more: the thread says so now, not once the agent has
    // stopped, which a frozen one only does when it is killed.
    this.wrote(() => this.leaveWaiting(threadId));
    // Armed first: an agent frozen enough may not even read the request.
    if (turn) this.forceStopAfter(threadId, turn);
    const session = await this.pool.get(threadId)?.catch(() => undefined);
    await session?.cancel();
  }

  /**
   * Kills the thread's agent if the turn asked to stop has not ended in time: its turn then
   * ends as stopped, which frees its place in its coordinator's line. Its session is kept,
   * for the next message to resume.
   */
  private forceStopAfter(threadId: string, turn: Promise<void>): void {
    if (this.forceStops.has(threadId)) return;
    const timer = setTimeout(() => {
      this.forceStops.delete(threadId);
      if (this.closed || this.turns.get(threadId) !== turn) return;
      console.warn(`L'agent du fil ${threadId} ne s'arrêtait pas : arrêté de force.`);
      void this.pool.stop(threadId);
    }, this.forceStopMs);
    timer.unref();
    this.forceStops.set(threadId, timer);
    const done = () => {
      clearTimeout(timer);
      if (this.forceStops.get(threadId) === timer) this.forceStops.delete(threadId);
    };
    turn.then(done, done);
  }

  /** Switches the thread's model between turns: now if its agent is running, otherwise when it next starts. */
  setModel(threadId: string, model: string, effort?: { id: string; value: string }): Promise<void> {
    return this.changeConfiguration(threadId, () => this.changeModel(threadId, model, effort));
  }

  private async changeModel(
    threadId: string,
    model: string,
    effort?: { id: string; value: string },
  ): Promise<void> {
    const thread = this.requireLiveThread(threadId);
    // Many agents mishandle a settings change in the middle of a prompt.
    if (this.turns.has(threadId))
      throw new Error("Attends la fin de la réponse pour changer de modèle.");
    // A message sent meanwhile waits: the agent never gets a prompt in the middle of it.
    await this.exclusive(threadId, "Attends la fin du changement de modèle.", async () => {
      let session = await this.pool.get(threadId)?.catch(() => undefined);
      if (!session?.model?.choices.some((c) => c.id === model)) {
        const known = this.store.getAgentModels(thread.agentId);
        if (!known?.models.some((c) => c.id === model)) throw new Error("Modèle inconnu.");
        if (session?.model) {
          // A separate discovery can offer models the running process never saw. Keep
          // its saved session/history and reopen between turns before confirming the choice.
          await this.parkSession(threadId);
          session = await this.session(this.requireLiveThread(threadId));
          if (!session.model?.choices.some((c) => c.id === model))
            throw new Error("Ce modèle n’est pas disponible dans cette session.");
        }
      }
      // A session that never listed its settings says nothing about them by listing none.
      const listed = !!session?.settings.length;
      let switched = false;
      if (session?.model) {
        const previousModel = session.model.current;
        const previousSettings = settingValues(session.settings);
        try {
          if (await this.frozeOnSetting(threadId, session, (s) => s.setModel(model))) {
            session = undefined;
          } else {
            if (session.model?.current !== model)
              throw new Error("Le modèle n'a pas été confirmé.");
            if (effort) {
              if (settingValues(session.settings)?.[effort.id] !== effort.value)
                await session.setSetting(effort.id, effort.value);
            }
            if (this.catalog.planning(thread) && !inPlanMode(session.settings, undefined)) {
              const mode = planModes(session.settings);
              if (!mode) throw new PlanUnavailable();
              await session.setSetting(mode.setting.id, mode.plan);
              if (!inPlanMode(session.settings, undefined)) throw new PlanUnavailable();
            }
            if (effort && settingValues(session.settings)?.[effort.id] !== effort.value)
              throw new Error("L'effort n'a pas été confirmé.");
          }
        } catch (error) {
          // An outright refusal leaves a usable session. If the model already moved,
          // restore it and its settings before releasing the lock. A failed rollback
          // discards the live session so the next start reapplies the saved choices.
          if (session && !session.closed) {
            try {
              if (session.model?.current !== previousModel) await session.setModel(previousModel);
              for (const [id, value] of Object.entries(previousSettings ?? {})) {
                if (settingValues(session.settings)?.[id] !== value)
                  await session.setSetting(id, value);
              }
              const restored = settingValues(session.settings);
              if (
                session.model?.current !== previousModel ||
                Object.entries(previousSettings ?? {}).some(
                  ([id, value]) => restored?.[id] !== value,
                )
              ) {
                await this.pool.stop(threadId);
              }
            } catch {
              await this.pool.stop(threadId);
            }
          }
          if (error instanceof PlanUnavailable) throw error;
          throw new Error(
            `Changement refusé. Le fil conserve son modèle et ses réglages précédents. ${describe(error)}`,
            { cause: error },
          );
        }
        if (session) {
          switched = true;
          // A new model can bring other effort levels, for the picker too. The values are this
          // thread's own, carried over the switch: never the new model's defaults.
          this.catalog.learn(thread.agentId, session.model, session.settings, false);
        }
      }
      const settings = session && settingValues(session.settings);
      const saved = this.requireThread(threadId);
      const patch: Partial<Pick<Thread, "settings" | "settingsApplied">> = session
        ? settings
          ? { settings, settingsApplied: true }
          : switched && listed
            ? // The agent listed settings, and lists none on the new model: it has none.
              { settings: undefined, settingsApplied: undefined }
            : {}
        : model !== saved.model && saved.settings && Object.keys(saved.settings).length > 0
          ? // Another model, for the next start: its settings are not confirmed on it yet.
            { settingsApplied: false }
          : {};
      if (!session && effort) {
        patch.settings = { ...saved.settings, [effort.id]: effort.value };
        patch.settingsApplied = false;
      }
      this.updateThread(threadId, { model: session?.model?.current ?? model, ...patch });
    });
  }

  /**
   * Runs a change of model or setting on the thread's agent. One that gets no answer in time
   * is stopped, and true is returned: the change is kept for the thread, and its next agent
   * starts with it, instead of the thread waiting on a frozen one.
   */
  private async frozeOnSetting(
    threadId: string,
    session: AgentSession,
    change: (session: AgentSession) => Promise<void>,
  ): Promise<boolean> {
    try {
      await change(session);
      return false;
    } catch (error) {
      // An agent that went away takes the change with it: the next one starts with it.
      if (CONNECTION_CLOSED.test(describe(error)) || session.closed) {
        await this.pool.stop(threadId);
        return true;
      }
      if (!(error instanceof SettingTimeout)) throw error;
      console.warn(`Fil ${threadId} : ${error.message} L'agent est arrêté.`);
      await this.pool.stop(threadId);
      return true;
    }
  }

  /** Changes one of the agent's settings, such as its mode, between turns. */
  setSetting(threadId: string, settingId: string, value: string): Promise<void> {
    return this.changeConfiguration(threadId, () => this.changeSetting(threadId, settingId, value));
  }

  private async changeSetting(threadId: string, settingId: string, value: string): Promise<void> {
    const thread = this.requireLiveThread(threadId);
    if (this.turns.has(threadId))
      throw new Error("Attends la fin de la réponse pour changer ce réglage.");
    await this.exclusive(threadId, "Attends la fin du changement de réglage.", async () => {
      let session = await this.pool.get(threadId)?.catch(() => undefined);
      const offered = session?.settings ?? this.catalog.settingsFor(thread.agentId, thread.model);
      const setting = offered?.find((s) => s.id === settingId);
      if (!setting?.choices.some((c) => c.id === value)) throw new Error("Réglage inconnu.");
      // Into plan mode or out of it: no plan is waiting for the user's go any more.
      if (setting.kind === "mode") this.planShown.delete(threadId);
      if (session) {
        if (await this.frozeOnSetting(threadId, session, (s) => s.setSetting(settingId, value))) {
          session = undefined;
        } else {
          this.catalog.learn(thread.agentId, session.model, session.settings, false);
        }
      }
      // One change can move others, so a running agent's own values win.
      const confirmed = session && settingValues(session.settings);
      if (session && setting.kind === "effort" && confirmed?.[settingId] !== value) {
        await this.pool.stop(threadId);
        throw new Error("L'agent n'a pas confirmé l'effort demandé.");
      }
      const saved = this.requireThread(threadId).settings;
      const settings = confirmed ?? { ...saved, [settingId]: value };
      // The flag is what the coordinator is told of the effort: picking again the level the
      // thread has, or changing another setting of a stopped agent, takes nothing back.
      const effortMoved = setting.kind === "effort" && saved?.[settingId] !== value;
      this.updateThread(threadId, {
        settings,
        ...(setting.kind === "mode" ? { pendingPlan: undefined } : {}),
        ...(confirmed ? { settingsApplied: true } : effortMoved ? { settingsApplied: false } : {}),
      });
    });
  }

  /** The thread's changes since its branch started, for review before shipping. */
  review(threadId: string): Promise<{ files: ReviewFile[]; omitted?: number; revision?: string }> {
    return this.prService.review(threadId);
  }

  /** Drops the changes to one file of the review, while the agent is not at work. */
  rejectFile(threadId: string, file: string, from?: string): Promise<void> {
    return this.prService.rejectFile(threadId, file, from);
  }

  forecast(threadId: string): Promise<MergeForecast> {
    return this.prService.forecast(threadId);
  }

  syncWithBase(threadId: string): Promise<void> {
    return this.prService.syncWithBase(threadId);
  }

  ship(
    threadId: string,
    message: string,
    pr: boolean,
    files?: string[],
    title?: string,
    body?: string,
    byItsAgent = false,
  ): Promise<ShipResult> {
    return this.prService.ship(threadId, message, pr, files, title, body, byItsAgent);
  }

  pullRequest(threadId: string): Promise<PullRequestInfo | undefined> {
    return this.prService.pullRequest(threadId);
  }

  pullRequestToTakeOver(projectId: string, ref: string): Promise<PullRequestInfo> {
    return this.prService.pullRequestToTakeOver(projectId, ref);
  }

  threadOnPullRequest(projectId: string, branch: string, except?: string): Thread | undefined {
    return this.prService.threadOnPullRequest(projectId, branch, except);
  }

  pullRequestRemarks(
    threadId: string,
  ): Promise<{ pr: PullRequestInfo; remarks: PullRequestRemark[] } | undefined> {
    return this.prService.pullRequestRemarks(threadId);
  }

  settleRemark(
    threadId: string,
    remarkId: string,
  ): Promise<{ pr: PullRequestInfo; remarks: PullRequestRemark[] } | undefined> {
    return this.prService.settleRemark(threadId, remarkId);
  }

  sendRemarks(threadId: string, ids: readonly string[]): Promise<void> {
    return this.prService.sendRemarks(threadId, ids);
  }

  watchPullRequests(options: { scheduled?: boolean; immediate?: boolean } = {}): Promise<void> {
    return this.prService.watchPullRequests(options);
  }

  mergePullRequest(
    threadId: string,
    number: number,
    head: string,
    allowUntested?: boolean,
  ): Promise<PullRequestInfo | undefined> {
    return this.prService.mergePullRequest(threadId, number, head, allowUntested);
  }

  /** The pull request at this github.com address, for a link that shows its state. */
  pullRequestAt(url: string): Promise<PullRequestInfo | undefined> {
    return this.prService.pullRequestAt(url);
  }

  /**
   * Puts the thread's files back as they were just before this message, and removes the
   * message and everything after it. The agent then starts over from what is left.
   */
  private restoreHost(): RestoreHost {
    return {
      store: this.store,
      attachments: this.attachments,
      requireLiveThread: (threadId) => this.requireLiveThread(threadId),
      exclusive: (threadId, reason, work) => this.exclusive(threadId, reason, work),
      parkSession: (threadId) => this.parkSession(threadId),
      forgetSession: (threadId) => this.forgetSession(threadId),
      flushText: (threadId) => this.flushText(threadId),
      dropHeld: (threadId) => this.dropHeld(threadId),
      broadcast: (message) => this.broadcast(message),
      timelineCut: (threadId) => this.timelineCut(threadId),
    };
  }

  restore(threadId: string, itemId: string, expected?: string): Promise<void> {
    return restoreThread(this.restoreHost(), threadId, itemId, expected);
  }

  /** Finishes the steps back that were under way when the server stopped. */
  private finishRestores(): Promise<void> {
    return finishPendingRestores(this.restoreHost());
  }

  /**
   * Puts a thread away: its agent stops and its worktree goes, after its files, uncommitted
   * ones included, are kept in git. Bringing it back puts the worktree and the files back.
   */
  setArchived(threadId: string, archived: boolean): Promise<void> {
    const parent = archived ? this.store.getThread(threadId)?.openedBy : undefined;
    return this.lifecycle.setArchived(threadId, archived).then(() => {
      if (parent) this.coordinators.drainLine(parent);
    });
  }

  /** Whether the thread runs a review still at work, or is one of its threads. */
  private groupActive(threadId: string): boolean {
    return this.lifecycle.groupActive(threadId);
  }

  /**
   * Deletes the thread, its timeline and its worktree. Its branch stays in the repository,
   * with the commits on it, so no committed work is lost.
   */
  deleteThread(threadId: string): Promise<void> {
    const parent = this.store.getThread(threadId)?.openedBy;
    return this.lifecycle.deleteThread(threadId).then(() => {
      if (parent) this.coordinators.drainLine(parent);
    });
  }

  /** Removes the project and its threads from MoonAgentic; its folder is left as it is. */
  removeProject(projectId: string): Promise<void> {
    return this.lifecycle.removeProject(projectId);
  }

  /** Only folders MoonAgentic made for a thread are ever removed. */
  private isOurWorktree(dir: string): boolean {
    return this.ourFolder(dir) !== undefined;
  }

  private async handoff(message: Handoff): Promise<HandoffReceipt> {
    const id = message.threadId;
    if (
      this.turns.has(id) ||
      this.startingTurns.has(id) ||
      this.helping(id) ||
      this.busy.has(id) ||
      this.permissions.hasWaiting(id)
    )
      throw new Error("Attends la fin du travail en cours.");
    let receipt: HandoffReceipt | undefined;
    await this.changeConfiguration(id, async () => {
      this.verifying.add(id);
      const read = () => this.requireLiveThread(id);
      const report = (session: AgentSession) => ({
        model: session.model?.current,
        settings: session.settings,
      });
      try {
        receipt = await verifyHandoff(message, {
          read,
          name: (key) => this.agents.name(key),
          allows: (t, a, m) => this.coordinators.allowsModel(t, a, m),
          planning: (t) => this.catalog.planning(t),
          locked: () => this.lockedThread(id),
          switch: () => this.lifecycle.switchAgent(id, message.agentId, true, message.model),
          open: async () => report(await this.session(read())),
          current: async () => {
            const live = await this.pool.get(id)?.catch(() => undefined);
            return live && !live.closed ? report(live) : undefined;
          },
          model: (m) => this.changeModel(id, m),
          setting: (k, v) => this.changeSetting(id, k, v),
        });
      } finally {
        this.verifying.delete(id);
      }
    });
    if (!receipt) throw new Error("Passation non confirmée.");
    return receipt;
  }

  /** Hands the thread to another agent between turns; it gets the conversation so far. */
  switchAgent(
    threadId: string,
    agentId: string,
    planRequired = false,
    model?: string,
    effort?: Record<string, string>,
  ): Promise<void> {
    return this.changeConfiguration(threadId, () =>
      this.lifecycle.switchAgent(threadId, agentId, planRequired, model, effort),
    );
  }

  /** What becomes of the thread's plan mode if it goes to this model. */
  planCarryTo(thread: Thread, agentId: string, model?: string): Promise<PlanCarry> {
    return this.lifecycle.planCarryTo(thread, agentId, model);
  }

  /** Let the initiating command send its follow-up first. If it started no turn, drain
   * the messages that arrived while its agent or settings were changing. */
  private async changeConfiguration(threadId: string, change: () => Promise<void>): Promise<void> {
    if (this.changing.has(threadId)) throw new Error("Un changement de réglage est en cours.");
    this.changing.add(threadId);
    try {
      await change();
    } finally {
      this.changing.delete(threadId);
      if (this.queuedDuringChange.delete(threadId)) {
        setImmediate(() => {
          if (!this.closed) this.wrote(() => this.sendNextQueued(threadId));
        });
      }
    }
  }

  /** The project's rules for a quota that runs out, once set. */
  private quotaRules(projectId: string): ProjectQuotaRules | undefined {
    return this.store.getSetting<Record<string, ProjectQuotaRules>>(PROJECT_QUOTA, {})[projectId];
  }

  private setThreadQuota(threadId: string, quota: ThreadQuota | null): void {
    this.quotaRelief.setThreadQuota(threadId, quota);
  }

  /** The user picked a model or an agent themselves: the thread is no longer on a fallback. */
  private dropRelief(threadId: string): void {
    this.quotaRelief.dropRelief(threadId);
  }

  /** After a turn that went through on a fallback that does not go back: just its model now. */
  private settleRelief(threadId: string): void {
    this.quotaRelief.settleRelief(threadId);
  }

  private onQuotaStop(threadId: string): boolean {
    return this.quotaRelief.onQuotaStop(threadId);
  }

  private waitInsteadOfFallback(threadId: string): Promise<void> {
    return this.quotaRelief.waitInsteadOfFallback(threadId);
  }

  /**
   * Looks at each thread that waits on a quota or runs on a fallback that goes back: once its
   * own model has quota again, the waiting one starts again and the other goes back to it.
   * The figures, when readable, have the last word on whether the quota is back.
   */
  quotaTick(now = Date.now()): Promise<void> {
    return this.quotaRelief.tick(now);
  }

  /**
   * Takes a conversation started outside any project (« Discussions ») into a project, between
   * two turns. Its agent starts again there, in that project's folder, with the conversation so
   * far and the project's memory. A copy of work it had in « Discussions » is kept in git first.
   */
  moveThread(threadId: string, projectId: string): Promise<void> {
    return this.lifecycle.moveThread(threadId, projectId);
  }

  /** How many agents run for threads right now, starting ones included. */
  get liveAgents(): number {
    return this.pool.live;
  }

  /**
   * Runs a step that no turn and no other such step may overlap. `duringTurn` is for a step
   * the thread's own agent asks for while it answers: its turn is the one that waits for it.
   */
  private async exclusive<T>(
    threadId: string,
    reason: string,
    work: () => Promise<T>,
    duringTurn = false,
  ): Promise<T> {
    if (!duringTurn && (this.turns.has(threadId) || this.helping(threadId)))
      throw new Error("Attends la fin de la réponse de l'agent.");
    const busy = this.busy.get(threadId);
    if (busy) throw new Error(busy);
    this.busy.set(threadId, reason);
    const step = work();
    this.steps.add(step);
    try {
      return await step;
    } finally {
      this.steps.delete(step);
      this.busy.delete(threadId);
    }
  }

  /**
   * Stops the agents working in the thread's folder, a review's reviewers, before
   * the folder goes: Windows will not remove a folder a process works in. They keep their
   * session, to pick up if the folder comes back.
   */
  private async releaseFolder(
    threadId: string,
    threads: ThreadPlace[] = this.store.listThreadPlaces(),
  ): Promise<void> {
    const borrowers = threads.filter((t) => t.worksIn === threadId);
    const busy = borrowers.find((t) => this.turns.has(t.id) || this.busy.has(t.id));
    if (busy) throw new Error(`« ${busy.title} » travaille dans ce dossier : arrête-le d'abord.`);
    await Promise.all(borrowers.map((t) => this.pool.stop(t.id)));
  }

  /** Stops the thread's running agent process while keeping its per-agent sessions parked. */
  private async parkSession(threadId: string): Promise<void> {
    const stopped = this.pool.stop(threadId);
    // Its bridge stops with it: what it held opens nothing any more.
    this.coordinators.dropCoordinatorAccess(threadId);
    await stopped;
  }

  /** Stops the thread's agent and forgets every saved session (after rewind, archive or move). */
  private async forgetSession(threadId: string): Promise<void> {
    await this.parkSession(threadId);
    this.store.clearAgentSessions(threadId);
  }

  /** Every permission request still waiting for the user, oldest first. */
  private pendingRequests(): PendingRequest[] {
    return this.permissions.pendingRequests();
  }

  /** Every question an agent holds its turn on, oldest first. */
  private pendingQuestions(): PendingQuestion[] {
    return this.permissions.pendingQuestions();
  }

  setPermissionMode(threadId: string, permissionMode: PermissionMode): void {
    this.permissions.setPermissionMode(threadId, permissionMode);
  }

  private coordinatorCustomAccess(): Set<string> {
    return new Set(
      this.store.listSetting(
        COORDINATOR_CUSTOM_ACCESS,
        (v): v is string => typeof v === "string" && v.length > 0,
      ),
    );
  }

  /**
   * Aligns legacy project coordinators (previously hardcoded to `"supervised"`) with the user's
   * saved default access on first launch after upgrade, without touching any coordinator that
   * already had a non-supervised mode chosen explicitly.
   */
  private syncCoordinatorsOnStartup(): void {
    if (this.store.getSetting<boolean>(COORDINATORS_SYNCED_DEFAULTS, false) === true) return;
    const coordinators = this.store.listThreads().filter((t) => t.kind === "coordinator");
    if (!coordinators.length) return;
    const fallback = defaultPermissionMode(this.store);
    const custom = this.coordinatorCustomAccess();
    let customChanged = false;
    for (const coord of coordinators) {
      if (coord.permissionMode !== "supervised") {
        if (!custom.has(coord.projectId)) {
          custom.add(coord.projectId);
          customChanged = true;
        }
      } else if (fallback !== "supervised" && !custom.has(coord.projectId)) {
        this.store.updateThread(coord.id, { permissionMode: fallback });
      }
    }
    if (customChanged) this.store.setSetting(COORDINATOR_CUSTOM_ACCESS, [...custom]);
    this.store.setSetting(COORDINATORS_SYNCED_DEFAULTS, true);
  }

  /** Tracks whether a project's coordinator was explicitly set apart from the global default. */
  noteCoordinatorAccess(projectId: string, permissionMode: PermissionMode): void {
    const custom = [...this.coordinatorCustomAccess()].filter(
      (id) => id !== projectId && this.store.getProject(id),
    );
    if (permissionMode !== defaultPermissionMode(this.store)) custom.push(projectId);
    this.store.setSetting(COORDINATOR_CUSTOM_ACCESS, custom);
  }

  /** Updates active unlocked coordinators that follow the global default access mode. */
  syncCoordinatorsAccess(permissionMode: PermissionMode): void {
    const custom = this.coordinatorCustomAccess();
    for (const thread of this.store.listThreads()) {
      if (thread.kind !== "coordinator") continue;
      if (custom.has(thread.projectId) || this.locks.isLocked(thread.projectId)) continue;
      if (thread.permissionMode !== permissionMode) {
        this.setPermissionMode(thread.id, permissionMode);
      }
    }
  }

  /**
   * Answers a permission request. `followUp`, the user's own words with a refusal, goes
   * to the agent as their next message as soon as the turn that asked is over.
   */
  respondToPermission(
    threadId: string,
    itemId: string,
    optionId: string,
    followUp?: string,
    auto = false,
  ): void {
    this.permissions.respondToPermission(threadId, itemId, optionId, followUp, auto);
  }

  /** Answers a question the agent holds its turn on; the turn goes on with it. */
  respondToQuestion(threadId: string, itemId: string, answers: QuestionAnswer[]): void {
    this.permissions.respondToQuestion(threadId, itemId, answers);
  }

  /** A global menu in the same window can refresh the last project catalogue it requested. */
  private readonly modelProjects = new WeakMap<Client, Map<string, string>>();

  private async discoverForClient(
    client: Client,
    agentId: string,
    projectId?: string,
  ): Promise<void> {
    const projects = this.modelProjects.get(client);
    if (!projectId) {
      const last = projects?.get(agentId);
      if (
        last &&
        !this.removingProjects.has(last) &&
        !this.locks.isLocked(last) &&
        this.store.getProject(last)
      ) {
        return this.discover(agentId, last);
      }
      projects?.delete(agentId);
      return this.discover(agentId);
    }
    await this.discover(agentId, projectId);
    if (!this.agents.has(agentId)) return;
    const current = this.modelProjects.get(client) ?? new Map<string, string>();
    current.set(agentId, projectId);
    this.modelProjects.set(client, current);
  }

  /** Lists the agent's models before its first thread, from the project's folder if given. */
  discover(agentId: string, projectId?: string): Promise<void> {
    const project = projectId ? this.store.getProject(projectId) : undefined;
    if (projectId && !project) return Promise.reject(new Error("Projet introuvable."));
    return this.catalog.discover(agentId, project?.path);
  }

  addCustomAgent(input: CustomAgentInput): string {
    return this.catalog.addCustomAgent(input);
  }

  removeCustomAgent(agentId: string): void {
    this.catalog.removeCustomAgent(agentId);
  }

  addMcpServer(input: McpServerInput): Promise<string> {
    return this.catalog.addMcpServer(input);
  }

  setMascot(agentId: string, mascot: Mascot | null): void {
    this.catalog.setMascot(agentId, mascot);
  }

  reorderFavorites(order: FavoriteRef[]): void {
    this.catalog.reorderFavorites(order);
  }

  /** The user's manual order of the projects in the menu, filtered to existing projects. */
  projectOrder(): string[] {
    const saved = this.store.listSetting(
      PROJECT_ORDER,
      (v): v is string => typeof v === "string" && v.length > 0,
    );
    if (!saved.length) return [];
    const known = new Set(this.store.listProjects().map((p) => p.id));
    const seen = new Set<string>();
    const out: string[] = [];
    for (const id of saved) {
      if (!known.has(id) || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  }

  /**
   * Saves the user's manual order of projects across devices. An empty list resets to the
   * default order; a non-empty list keeps any other previously ordered projects (e.g. archived)
   * after the reordered ones so their relative order is not lost.
   */
  reorderProjects(order: readonly string[]): void {
    const known = new Set(this.store.listProjects().map((p) => p.id));
    const seen = new Set<string>();
    const next: string[] = [];
    const add = (id: string) => {
      if (!known.has(id) || seen.has(id)) return;
      seen.add(id);
      next.push(id);
    };
    if (order.length > 0) {
      for (const id of order) add(id);
      for (const id of this.projectOrder()) add(id);
    }
    this.store.setSetting(PROJECT_ORDER, next);
    this.broadcast({ type: "projectOrder", order: next });
  }

  toggleFavorite(agentId: string, model: string, starred: boolean): void {
    this.catalog.toggleFavorite(agentId, model, starred);
  }

  /** Brings the search's index up to date in the background, a stretch at a time. */
  private indexSearchSoon(): void {
    if (this.indexTimer || this.closed) return;
    this.indexTimer = setTimeout(() => {
      this.indexTimer = undefined;
      if (this.closed) return;
      try {
        if (this.store.indexSearch(INDEX_STRETCH_MS)) this.indexSearchSoon();
      } catch (error) {
        // The search fills its index itself before it answers: nothing is lost here.
        console.warn("Index de recherche :", error);
      }
    }, INDEX_PAUSE_MS);
    this.indexTimer.unref();
  }

  /**
   * Stops every agent and resolves once their turns have ended, or once `CLOSE_LIMIT_MS` has
   * passed. The agents are stopped first, before anything else is waited for: should
   * something hang, the server is ended with no agent left running unseen behind it.
   */
  async close(): Promise<void> {
    this.closed = true;
    this.journeys.close();
    this.desktopActivity?.close();
    for (const stop of this.catchingUp.values()) stop();
    const deadline = Date.now() + CLOSE_LIMIT_MS;
    const upTo = (work: Promise<unknown>) => within(work, deadline - Date.now());
    clearTimeout(this.indexTimer);
    this.prService.stop();
    this.push.stop();
    const skillRunsGone = this.skillRuns.stopAll();
    this.skillRepos.clear();
    this.hermes.close();
    this.bots.close();
    this.planner.close();
    clearInterval(this.sweepTimer);
    this.quotaRelief.stop();
    clearInterval(this.storageTimer);
    this.app.close();
    this.quotas.close();
    this.reviews.close();
    this.pool.clearTimers();
    for (const timer of this.forceStops.values()) clearTimeout(timer);
    this.forceStops.clear();
    for (const timer of this.waitNotices.values()) clearTimeout(timer);
    this.waitNotices.clear();
    // An agent still starting is stopped now rather than waited for, and its turn ends
    // as stopped, not as failed.
    // A turn in line is stopped too, as one whose agent was starting.
    for (const threadId of this.line.threads()) {
      this.cancelled.add(threadId);
      this.line.leave(threadId);
    }
    for (const threadId of this.pool.startingThreads()) {
      this.cancelled.add(threadId);
      this.pool.abortStart(threadId);
    }
    await upTo(this.pool.closeAll());
    // A command installing skills holds its folder until it is gone (Windows).
    await upTo(skillRunsGone);
    this.permissions.settleAll();
    // Hermes's setup half done would leave its gateway stopped: its end is waited for.
    await upTo(this.hermes.settled());
    await upTo(this.recovered);
    await upTo(this.catalog.close());
    // Those just started too, which find no agent to start.
    await upTo(Promise.all(this.turns.values()));
    await upTo(Promise.all([...this.steps].map((step) => step.catch(() => undefined))));
    // A turn that ended meanwhile armed no timer (closed), but leaves nothing behind either.
    this.pool.clear();
    // What the database refused is tried a last time: its cause may be gone by now.
    this.storageDown = undefined;
    try {
      this.writeWaiting();
    } catch (error) {
      this.storageFailed(error);
      console.error("Base de données : ce qui attendait n'a pas pu être écrit.", error);
    }
    // Text an agent sent after its turn ended is still written down.
    for (const threadId of this.drafts.keys()) this.flushText(threadId);
  }

  private async runTurn(
    thread: Thread,
    text: string,
    itemId: string,
    context?: string,
    /** Waits for a place when the server runs as many turns as it may. */
    queued?: boolean,
    images: readonly ImageRef[] = [],
  ): Promise<void> {
    let session: AgentSession | undefined;
    try {
      // Behind those already in line, so none is overtaken.
      if (
        queued &&
        (this.line.size > 0 ||
          this.turnsAtWork() >= this.maxTurns() ||
          this.paused(thread.projectId))
      ) {
        this.updateThread(thread.id, { inLine: true });
        const letThrough = this.line.wait(thread.id);
        // Those on hold ahead of it do not keep it waiting while places are free.
        this.admit();
        await letThrough;
        if (this.store.getThread(thread.id)) this.updateThread(thread.id, { inLine: null });
        if (this.cancelled.has(thread.id)) {
          this.settleTurn(thread.id, { status: "idle" });
          return;
        }
      }
      // A pooled session whose connection already closed is replaced, not continued.
      const continuing = this.pool.has(thread.id) && !this.pool.isDead(thread.id);
      await this.catchUpFolder(thread.id);
      await this.catchUpPullRequest(thread.id);
      // Stopped meanwhile, the server too: no agent is started for it.
      if (this.closed || this.cancelled.has(thread.id)) {
        this.cancelled.add(thread.id);
        this.settleTurn(thread.id, { status: "idle" });
        return;
      }
      session = await this.session(thread);
      await this.checkpoint(thread.id, itemId);
      if (this.closed || this.cancelled.has(thread.id)) {
        this.cancelled.add(thread.id);
        this.settleTurn(thread.id, { status: "idle" });
        return;
      }
      // A new session (or one whose first turn failed/cancelled before a prompt completed) knows
      // nothing of the project's shared memory or earlier thread messages: send them on turn 1.
      // A conversation outside any project has no project to share a memory or threads with.
      const shares = !this.isDiscussions(thread.projectId);
      const savedSession = this.store.getAgentSession(thread.id, thread.agentId);
      const needsInitial =
        (!continuing && session.fresh) ||
        (savedSession !== undefined && savedSession.lastSeenItemId === null);
      // The notes for everywhere go to every agent, in a project or not.
      const memoryScopes = needsInitial
        ? [MEMORY_GLOBAL, ...(shares ? [thread.projectId] : [])].filter((s) => this.memory.text(s))
        : [];
      const memory =
        [
          memoryScopes.includes(MEMORY_GLOBAL)
            ? globalMemoryContext(this.memory.text(MEMORY_GLOBAL))
            : undefined,
          memoryScopes.includes(thread.projectId)
            ? projectMemoryContext(this.memory.text(thread.projectId))
            : undefined,
        ]
          .filter(Boolean)
          .join("\n\n") || undefined;
      if (memoryScopes.length) {
        this.wrote(() => this.memory.read(memoryScopes, thread.id, "start"));
      }
      const parentThread =
        thread.role === "helper" && thread.parentId
          ? this.store.getThread(thread.parentId)
          : undefined;
      const parentHistory =
        needsInitial && parentThread
          ? historyBefore(
              this.items(parentThread.id),
              undefined,
              this.catalog.name,
              (id) => this.attachments.find(parentThread.id, id)?.file,
              {
                ...(this.coordinatorUrl && shares ? { threadId: parentThread.id } : {}),
                header: `Voici la conversation du fil parent (« ${parentThread.title} ») dans MoonAgentic jusqu'ici, du plus ancien au plus récent, pour te donner le contexte complet de l'étape qui t'est confiée. Ta mission précise suit à part.`,
                stripReplyGuide: true,
              },
            )
          : undefined;
      const parentPlan =
        needsInitial && parentThread ? parentPlanContext(parentThread.plan?.entries) : undefined;
      const readThreadOpt =
        this.coordinatorUrl && shares && !thread.parentId && thread.kind !== "coordinator"
          ? { threadId: thread.id }
          : undefined;
      const threadItems =
        needsInitial || savedSession?.lastSeenItemId ? this.items(thread.id) : undefined;
      const ownHistory =
        needsInitial && threadItems
          ? historyBefore(
              threadItems,
              itemId,
              this.catalog.name,
              (id) => this.attachments.find(thread.id, id)?.file,
              readThreadOpt,
            )
          : undefined;
      // Resumed or continued session after another agent worked in the thread: send only what
      // happened since this agent's last completed turn (or fall back to full history when the
      // watermark item is missing). Not gated on `!continuing` so a failed/cancelled resumed turn
      // whose connection stayed alive still delivers the unseen delta on the next turn.
      const lastSeen = !needsInitial ? savedSession?.lastSeenItemId : null;
      const deltaHistory =
        lastSeen && threadItems
          ? threadItems.some((i) => i.id === lastSeen)
            ? historyDelta(
                threadItems,
                lastSeen,
                itemId,
                this.catalog.name,
                (id) => this.attachments.find(thread.id, id)?.file,
                readThreadOpt,
              )
            : historyBefore(
                threadItems,
                itemId,
                this.catalog.name,
                (id) => this.attachments.find(thread.id, id)?.file,
                readThreadOpt,
              )
          : undefined;
      const history =
        [parentHistory, parentPlan, ownHistory, deltaHistory].filter(Boolean).join("\n\n") ||
        undefined;
      // An agent that refused to go on with its earlier session works from that text alone.
      if (!continuing && session.lostSession !== undefined) {
        this.sessionLost(thread.id, session.lostSession);
      }
      // Told once, when its agent starts: what it shows the user goes through its tool.
      // A helper works on one step of its parent's plan and has no visible plan of its own.
      const showing =
        needsInitial && this.coordinatorUrl && thread.kind !== "coordinator"
          ? shares && thread.role !== "helper"
            ? `${ARTIFACT_HINT}\n\n${PLAN_HINT}`
            : ARTIFACT_HINT
          : undefined;
      // And how its work reaches GitHub, when the thread has a branch of its own to send.
      const taken = thread.workspace?.pullRequest;
      const sending =
        showing && this.sendsItsBranch(thread.id)
          ? taken
            ? takenPullRequestHint(taken, thread.workspace?.prUrl, thread.workspace!.branch)
            : PULL_REQUEST_HINT
          : undefined;
      // And, every agent, how to highlight the word or two of its answer that matter most.
      const marking = needsInitial ? HIGHLIGHT_HINT : undefined;
      const preamble =
        [memory, history, showing, sending, marking].filter(Boolean).join("\n\n") || undefined;
      let readyImages = images;
      if (images.some((i) => isVideoMime(i.mime) && !i.frames?.length)) {
        const stopVideo = new AbortController();
        const abortVideo = () => stopVideo.abort();
        this.catchingUp.set(thread.id, abortVideo);
        if (this.closed || this.cancelled.has(thread.id)) stopVideo.abort();
        try {
          readyImages = await ensureVideoFrames(
            this.attachments,
            thread.id,
            images,
            stopVideo.signal,
          );
        } finally {
          if (this.catchingUp.get(thread.id) === abortVideo) this.catchingUp.delete(thread.id);
        }
      }
      if (this.closed || this.cancelled.has(thread.id)) {
        this.cancelled.add(thread.id);
        this.settleTurn(thread.id, { status: "idle" });
        return;
      }
      if (readyImages !== images && readyImages.some((r, idx) => r !== images[idx])) {
        const current = this.itemOf(thread.id, itemId);
        if (current?.kind === "user") {
          this.putItem(thread.id, { ...current, images: [...readyImages] }, true);
        }
      }
      const hasVideo = readyImages.some((i) => isVideoMime(i.mime));
      const said =
        text.trim() || !readyImages.length ? text : hasVideo ? "Analyse cette vidéo." : IMAGES_ONLY;
      const bot = thread.bot ? this.bots.get(thread.bot) : undefined;
      const hasInspectTool =
        !!this.coordinatorUrl && (!bot || !!bot.main || bot.accesses.includes("moonagentic"));
      const prompt = context ? `${context}\n\n${said}` : said;
      this.journeys.prompt(thread.id, itemId);
      const stopReason = await session.prompt(prompt, preamble, [
        ...this.linksFor(session, text),
        ...this.attachments.blocks(thread.id, readyImages, !!session.promptCapabilities.image, {
          nativeVideo: thread.agentId === "antigravity",
          hasInspectTool,
        }),
      ]);
      this.promptedTurns.add(thread.id);
      this.countUsage(thread.id, session);
      if (stopReason === "cancelled") this.cancelled.add(thread.id);
      const error =
        stopReason === "refusal"
          ? "L'agent a refusé de continuer."
          : stopReason === "max_tokens"
            ? "L'agent a atteint sa limite de réponse."
            : stopReason === "max_turn_requests"
              ? "L'agent a atteint son nombre maximal d'étapes pour ce tour. Envoie « continue » pour qu'il reprenne."
              : null;
      this.settleTurn(thread.id, error ? { status: "error", error } : { status: "idle" });
    } catch (error) {
      this.settlePermissions(thread.id);
      // A write the database refused is no failure of the agent: the screens are told why.
      const refused = storageTrouble(error);
      if (refused) this.storageFailed(error);
      else if (needsSignIn(error)) {
        this.wrote(() => this.catalog.recordCheck(thread.agentId, { ok: false, error }));
      }
      // Stopping an agent that was still starting is what the user asked for, not a failure.
      if (this.cancelled.has(thread.id)) {
        this.settleTurn(thread.id, { status: "idle", error: null });
        return;
      }
      // An agent that crashed already left its own reason, which beats "connection closed".
      const said = refused ? `${refused} : ce tour n'a pas pu aller au bout.` : describe(error);
      // An agent whose connection closed is of no more use, even if its process lingers:
      // it goes, so a change of model and the next message start a new one. The connection
      // itself tells: its error does not always say « connection closed » (a message past
      // the protocol's size limit says something else).
      const closed = CONNECTION_CLOSED.test(said) || !!session?.closed;
      if (closed) await this.pool.stop(thread.id).catch(() => undefined);
      if (this.store.getThread(thread.id)?.status !== "error") {
        // Its process went away mid-turn: said plainly, with the technical detail under it.
        this.settleTurn(thread.id, {
          status: "error",
          error: closed ? stoppedError(said) : said,
        });
      }
    }
  }

  /** The files a message mentions with `@` and the skills it calls with `$`, for the agent. */
  private linksFor(session: AgentSession, text: string) {
    const files = mentionedFiles(text, session.cwd).map((f) => ({ abs: f.abs, name: f.rel }));
    const skills = text.includes("$")
      ? calledSkills(
          text,
          // A skill only the agent calls (`user-invocable: false`) is not the user's to call.
          findSkills(session.cwd, this.homeDir, this.skillsEnv).filter(
            (s) => s.userInvocable !== false,
          ),
        ).map((s) => ({
          abs: s.file,
          name: `$${s.name}`,
          description: s.description,
          ...(s.modelInvocable === false ? { inline: true } : {}),
        }))
      : [];
    return promptLinks([...files, ...skills], !!session.promptCapabilities.embeddedContext);
  }

  /** The folder a thread works in, or its project's folder for a thread to come. */
  private folderOf(projectId: string, threadId?: string): string {
    const project = this.store.getProject(projectId);
    if (!project) throw new Error("Projet introuvable.");
    if (!threadId) return project.path;
    const thread = this.requireThread(threadId);
    if (thread.projectId !== projectId) throw new Error("Ce fil n'est pas dans ce projet.");
    if (thread.variant?.base === "blank") return this.blankVariant(thread.id);
    const botFolder = this.botFolder(thread);
    if (botFolder) return botFolder;
    if (thread.worksIn) {
      try {
        return this.borrowedFolder(thread.worksIn);
      } catch {
        return project.path;
      }
    }
    // Until its worktree exists, a thread's files are the project's.
    const workspace = thread.workspace;
    return workspace?.base && existsSync(workspace.path) ? workFolder(workspace) : project.path;
  }

  private session(thread: Thread): Promise<AgentSession> {
    // An agent whose connection closed while it waited (a line too long, a broken stream)
    // is let go, and the new one starts once its process is gone.
    this.pool.dropDead(thread.id);
    const existing = this.pool.get(thread.id);
    if (existing) return existing;
    const project = this.store.getProject(thread.projectId);
    if (!project) return Promise.reject(new Error("Projet introuvable."));
    this.diagnostics?.guardMemory(thread.id);
    return this.pool.open(thread.id, (signal, owns) =>
      (thread.bot
        ? this.bots.ready(thread.id).then(() => this.botFolder(thread) ?? project.path)
        : this.prepareWorkspace(thread.id, project)
      ).then((cwd) => this.startSession(thread, cwd, signal, owns)),
    );
  }

  /**
   * Keeps what the turn that just ended used, as its agent counted it, for Réglages ›
   * Utilisation. A turn the agent counted nothing for leaves nothing.
   */
  private countUsage(threadId: string, session: AgentSession): void {
    const used = session.lastUsage;
    const thread = this.store.getThread(threadId);
    if (!used || !thread) return;
    // Lost with a database that refuses it: a count, not the user's work.
    const recorded = this.wrote(() =>
      this.store.recordUsage({
        at: Date.now(),
        projectId: thread.projectId,
        threadId,
        agentId: thread.agentId,
        model: thread.model ?? session.model?.current,
        ...used,
      }),
    );
    if (recorded)
      this.wrote(() => {
        for (const alert of budgetAlerts(this.store, thread)) this.broadcast(alert);
      });
  }

  /**
   * Says in the thread, and in the log with the agent's own reason, that the agent started
   * again without its earlier session: asked to continue it, it refused. Without this the
   * thread looked as if the agent still had everything in mind, when it only has the
   * conversation as the thread tells it.
   */
  private sessionLost(threadId: string, reason: string): void {
    // Masked before it is cut: half a secret is no longer known for one.
    const why = redact(reason.split(/\r?\n/)[0]?.trim() ?? "").slice(0, 180);
    console.warn(
      `Fil ${threadId} : l'agent n'a pas repris sa session précédente${why ? ` (${why})` : ""}.`,
    );
    // Held like what an agent sends: a database that refuses the note does not end the turn.
    this.putItem(
      threadId,
      { id: `restarted:${randomUUID()}`, kind: "restarted", at: Date.now() },
      true,
    );
  }

  /** Saves the thread's files before a turn, so the user can come back to this message. */
  private async checkpoint(threadId: string, itemId: string): Promise<void> {
    const workspace = this.store.getThread(threadId)?.workspace;
    if (!workspace?.base) return;
    try {
      const tree = await saveCheckpoint(workspace.path, checkpointRef(threadId, itemId));
      const item = this.store.getItem(threadId, itemId);
      if (item?.kind === "user") this.putItem(threadId, { ...item, checkpoint: tree });
    } catch {
      // The turn goes on; this message just offers no way back.
    }
  }

  /** The folder of the thread a reviewer works in, while it is there. */
  private borrowedFolder(threadId: string): string {
    const owner = this.store.getThread(threadId);
    const workspace = owner?.workspace;
    if (!owner) throw new Error("Le fil dont ce fil utilise le dossier n'existe plus.");
    if (!workspace?.base || !existsSync(workspace.path)) {
      throw new Error(`Le dossier de « ${owner.title} » n'existe plus : ramène ce fil d'abord.`);
    }
    return workFolder(workspace);
  }

  /**
   * True while a turn works right in the project's folder (the coordinator, or a thread
   * without a folder of its own), `except` that one: the folder is not moved under it.
   */
  private agentInFolder(projectId: string, except?: string): boolean {
    return this.store
      .listThreads()
      .some(
        (t) =>
          t.projectId === projectId &&
          t.id !== except &&
          this.turns.has(t.id) &&
          !t.workspace &&
          !t.worksIn,
      );
  }

  /** Whether the project's folder follows GitHub by itself; see {@link Project.autoPull}. */
  private autoPull(projectId: string): boolean {
    return !this.store.getSetting<string[]>(NO_AUTO_PULL, []).includes(projectId);
  }

  /**
   * Brings the project's folder up to GitHub's copy of its branch before a turn that works
   * right in it, so the coordinator reads what was merged. Never holds the turn on a failure.
   */
  private async catchUpFolder(threadId: string): Promise<void> {
    const thread = this.store.getThread(threadId);
    const project = thread && this.store.getProject(thread.projectId);
    if (this.closed || !thread || !project || thread.workspace || thread.worksIn) return;
    if (this.isDiscussions(project.id) || !this.withGit(project).git) return;
    if (!this.mayMoveFolder(project.id, threadId)) return;
    // A stop does not wait on a remote that does not answer.
    const stopped = new Promise<void>((resolve) => this.catchingUp.set(threadId, resolve));
    try {
      await Promise.race([
        freshStart(project.path, () => this.mayMoveFolder(project.id, threadId)).catch(
          () => undefined,
        ),
        stopped,
      ]);
    } finally {
      this.catchingUp.delete(threadId);
    }
  }

  /**
   * Brings the folder of a thread on a pull request opened elsewhere up to what others pushed
   * to it since the last turn, when nothing the agent did is left uncommitted: it starts from
   * the pull request's last commit. Never holds the turn on a failure, nor a stop.
   */
  private async catchUpPullRequest(threadId: string): Promise<void> {
    const thread = this.store.getThread(threadId);
    const workspace = thread?.workspace;
    const project = thread && this.store.getProject(thread.projectId);
    if (this.closed || !workspace?.pullRequest || !workspace.base) return;
    if (!existsSync(workspace.path)) return;
    const turnId = this.turnIds.get(threadId);
    let stoppedEarly = false;
    const may = () =>
      !this.closed &&
      !stoppedEarly &&
      !this.cancelled.has(threadId) &&
      (!turnId || this.turnIds.get(threadId) === turnId) &&
      this.turns.has(threadId) &&
      !this.busy.has(threadId);
    if (!may()) return;
    const stopped = new Promise<undefined>((resolve) =>
      this.catchingUp.set(threadId, () => {
        stoppedEarly = true;
        resolve(undefined);
      }),
    );
    const step = catchUpBranch(workspace.path, {
      branch: workspace.branch,
      base: workspace.baseBranch,
      repoDir: project?.path,
      may,
    });
    // Tracked in `this.steps` so `hub.close()` waits for any in-flight git command to finish.
    this.steps.add(step);
    void step.finally(() => this.steps.delete(step));
    try {
      const base = await Promise.race([step, stopped]);
      if (!may()) return;
      const now = this.store.getThread(threadId)?.workspace;
      if (base && now && now.base !== base) {
        this.updateThread(threadId, { workspace: { ...now, base } });
      }
    } finally {
      this.catchingUp.delete(threadId);
    }
  }

  /**
   * Whether the project's folder may be brought up to GitHub's copy now: the project lets it,
   * no turn works in it but `threadId`'s own, which is not being stopped, and the server runs.
   */
  private mayMoveFolder(projectId: string, threadId?: string): boolean {
    if (this.closed || !this.autoPull(projectId)) return false;
    if (threadId && this.cancelled.has(threadId)) return false;
    return !this.agentInFolder(projectId, threadId);
  }

  /** Makes the thread's worktree on first use; returns the folder the agent works in. */
  private async prepareWorkspace(threadId: string, project: Project): Promise<string> {
    const source = this.store.getThread(threadId);
    if (source?.variant?.base === "blank") return this.blankVariant(threadId);
    const worksIn = source?.worksIn;
    if (worksIn) return this.borrowedFolder(worksIn);
    let workspace = this.store.getThread(threadId)?.workspace;
    if (!workspace) return project.path;
    if (!workspace.base && workspace.pullRequest) {
      // A pull request opened elsewhere: its branch, brought from GitHub, and where its
      // changes start from its base, so the Code panel shows the pull request.
      const { base } = await takeOverBranch(project.path, {
        branch: workspace.branch,
        base: workspace.baseBranch ?? "main",
        number: workspace.pullRequest,
        head: this.prService.getTakenHead(threadId),
      });
      this.prService.deleteTakenHead(threadId);
      const { subdir } = await worktreeStart(project.path);
      workspace = { ...workspace, base, ...(subdir ? { subdir } : {}) };
      this.updateThread(threadId, { workspace });
    } else if (!workspace.base) {
      // Where the branch starts is written down before git makes anything, so a stop in
      // between is finished next time. A branch made before that rule keeps its own start.
      const start = await freshStart(project.path, () => this.mayMoveFolder(project.id));
      if (await branchExists(project.path, workspace.branch)) {
        // Found by a thread that never ran, with no folder of its own: another thread's,
        // deleted since, whose branch stays with its commits. This thread starts on a branch
        // of its own. One that ran made it itself, before that rule.
        const stranger =
          !existsSync(workspace.path) &&
          !workspace.archivedTree &&
          this.store.getAllSessionIds(threadId).length === 0;
        if (stranger) {
          const title = this.store.getThread(threadId)?.title ?? "";
          workspace = { ...workspace, branch: await this.newBranch(project.path, title, threadId) };
        } else {
          start.base = await forkPoint(project.path, workspace.branch);
        }
      }
      workspace = { ...workspace, ...start };
      this.updateThread(threadId, { workspace });
    }
    if (
      !workspace.pullRequest &&
      !existsSync(workspace.path) &&
      !(await branchExists(project.path, workspace.branch)) &&
      !branchNameFree(await takenBranchNames(project.path), workspace.branch)
    ) {
      // A branch to make that the repository has no room for: a branch `moon` of the user's
      // own leaves none for `moon/…`. Made under another name, for a thread that failed there
      // before too.
      const title = this.store.getThread(threadId)?.title ?? "";
      workspace = { ...workspace, branch: await this.newBranch(project.path, title, threadId) };
      this.updateThread(threadId, { workspace });
    }
    // A folder two threads were given stays the first one's.
    const [first] = this.sharingFolder(threadId, workspace.path);
    const self = this.store.getThread(threadId);
    if (
      first &&
      self &&
      (first.createdAt - self.createdAt || first.id.localeCompare(self.id)) < 0
    ) {
      throw new Error(
        `Le dossier de ce fil est celui du fil « ${first.title} », créé avant lui : ce fil ne peut pas y travailler sans toucher au sien. Reprends la tâche dans un nouveau fil.`,
      );
    }
    // Made, or made again when its folder went missing, from the branch and its commits.
    try {
      await ensureWorktree(project.path, workspace.path, workspace.branch, workspace.base!);
    } catch (error) {
      // What a removal cut short left of the folder (a file held open on Windows) is no
      // worktree any more. All its files were saved for that removal and come back below:
      // it is finished, and the folder made again. Any other folder stays as it is.
      const cutShort =
        workspace.archivedTree &&
        existsSync(workspace.path) &&
        this.ownFolder(threadId, workspace.path);
      if (!cutShort) throw error;
      await removeWorktree(project.path, workspace.path);
      await ensureWorktree(project.path, workspace.path, workspace.branch, workspace.base!);
    }
    if (workspace.archivedTree) {
      // Back from the archive: the files it had, uncommitted ones included.
      await restoreCheckpoint(workspace.path, workspace.archivedTree);
      const { archivedTree: _restored, ...rest } = workspace;
      this.updateThread(threadId, { workspace: rest });
      await dropCheckpoints(workspace.path, [archiveRef(threadId)]).catch(() => undefined);
    }
    return workFolder(workspace);
  }

  /** The folder of a project that is a git repository, for what works on its branches. */
  private gitProjectPath(projectId: string): string {
    const project = this.store.getProject(projectId);
    if (!project) throw new Error("Ce projet n'existe plus.");
    if (!this.withGit(project).git) throw new Error("Ce projet n'est pas un dépôt git.");
    return project.path;
  }

  /** Every thread with a branch of its own, whatever its project: two can share a repository. */
  private branchOwners(): BranchOwner[] {
    return this.store.listThreads().flatMap((t) =>
      t.workspace?.branch
        ? [
            {
              id: t.id,
              title: t.title,
              branch: t.workspace.branch,
              ...(t.archived ? { archived: true } : {}),
              ...(this.locks.isLocked(t.projectId) ? { locked: true } : {}),
            },
          ]
        : [],
    );
  }

  /** Pre-populates `gitProjects` asynchronously in parallel so cold snapshots don't block. */
  private warmGitProjects(): void {
    const projects = this.store.listProjects();
    if (!projects.length) return;
    const step = eachAtMost(projects, 8, async (project) => {
      if (this.closed || this.gitProjects.has(project.id)) return;
      const git = await isGitRepoAsync(project.path);
      if (!this.closed && !this.gitProjects.has(project.id)) {
        this.gitProjects.set(project.id, git);
      }
    }).catch(() => undefined);
    this.steps.add(step);
    void step.finally(() => this.steps.delete(step));
  }

  /** Reads all per-project settings once so `snapshot()` avoids 7 SQLite reads per project. */
  private projectSettings() {
    return {
      pinned: new Set(this.store.getSetting<string[]>(PINNED_PROJECTS, [])),
      looks: this.store.getSetting<Record<string, ProjectLook>>(PROJECT_LOOKS, {}),
      quotas: this.store.getSetting<Record<string, ProjectQuotaRules>>(PROJECT_QUOTA, {}),
      keepMerged: new Set(this.store.getSetting<string[]>(KEEP_MERGED_BRANCHES, [])),
      archived: new Set(this.store.getSetting<string[]>(ARCHIVED_PROJECTS, [])),
      paused: new Set(this.store.getSetting<string[]>(PAUSED_PROJECTS, [])),
      noAutoPull: new Set(this.store.getSetting<string[]>(NO_AUTO_PULL, [])),
      autoReview: new Set(this.store.getSetting<string[]>(AUTO_REVIEW_PROJECTS, [])),
    };
  }

  private withGit(project: Project, settings?: ReturnType<Hub["projectSettings"]>): Project {
    let git = this.gitProjects.get(project.id);
    if (git === undefined) {
      git = isGitRepo(project.path);
      this.gitProjects.set(project.id, git);
    }
    const pinned = settings
      ? settings.pinned.has(project.id)
      : this.store.getSetting<string[]>(PINNED_PROJECTS, []).includes(project.id);
    const locked = this.locks.isLocked(project.id);
    const look = (
      settings
        ? settings.looks
        : this.store.getSetting<Record<string, ProjectLook>>(PROJECT_LOOKS, {})
    )[project.id];
    const quota = settings ? settings.quotas[project.id] : this.quotaRules(project.id);
    const keep = settings
      ? settings.keepMerged.has(project.id)
      : this.store.getSetting<string[]>(KEEP_MERGED_BRANCHES, []).includes(project.id);
    const archived = settings
      ? settings.archived.has(project.id)
      : this.store.getSetting<string[]>(ARCHIVED_PROJECTS, []).includes(project.id);
    const paused = settings ? settings.paused.has(project.id) : this.paused(project.id);
    const manual = settings ? settings.noAutoPull.has(project.id) : !this.autoPull(project.id);
    const autoReview = settings
      ? settings.autoReview.has(project.id)
      : this.store.getSetting<string[]>(AUTO_REVIEW_PROJECTS, []).includes(project.id);
    return git ||
      pinned ||
      locked ||
      look ||
      quota ||
      keep ||
      archived ||
      paused ||
      manual ||
      autoReview
      ? {
          ...project,
          ...(git ? { git } : {}),
          ...(pinned ? { pinned } : {}),
          ...(locked ? { locked } : {}),
          ...(look?.icon ? { icon: look.icon } : {}),
          ...(look?.color ? { color: look.color } : {}),
          ...(quota ? { quota } : {}),
          ...(keep ? { deleteMerged: false as const } : {}),
          ...(archived ? { archived } : {}),
          ...(paused ? { paused } : {}),
          ...(manual ? { autoPull: false as const } : {}),
          ...(autoReview ? { autoReview: true as const } : {}),
        }
      : project;
  }

  private readonly stoppingMissions = new Set<string>();

  private async controlActivity(client: Client, message: Control): Promise<ActivityPanel> {
    const { projectId, action } = message;
    const project = () => {
      if (
        !this.store.getProject(projectId) ||
        this.locks.isLocked(projectId) ||
        this.removingProjects.has(projectId)
      )
        throw new Error("Projet inaccessible.");
    };
    project();
    const threads = () => this.store.listThreads().filter((t) => t.projectId === projectId);
    const rows = () =>
      activityRows(
        threads(),
        this.planner.list().filter((t) => t.projectId === projectId),
        (id) => ({
          turn: this.turnIds.get(id),
          active: this.turns.has(id) || this.startingTurns.has(id),
          pending: this.stoppingMissions.has(id),
          helper: this.helping(id),
          busy: this.busy.has(id) || this.changing.has(id),
        }),
      );
    const warnings: string[] = [];
    const external: ActivityPanel["rows"] = [];
    // An external scheduler gives the schedule, not proof that its process ended.
    for (const bot of this.bots
      .list()
      .filter((b) => this.store.projectOfThread(b.threadId) === projectId)) {
      try {
        const routines = await this.bots.routines(bot.id);
        for (const r of routines)
          external.push({
            id: "external:" + bot.id + ":" + r.id,
            revision: "external",
            category: "external",
            state: "unknown",
            name: bot.name + " · " + r.name,
            hint: r.active ? "externalOn" : "externalOff",
          });
      } catch {
        warnings.push("Calendrier du bot indisponible. État inconnu.");
      }
      project();
    }
    if (action) {
      const selected = selectActivity(rows(), action);
      if (action.mode === "resume" && this.paused(projectId))
        throw new Error(
          "Le projet est en pause globale. Réactive-le dans ses réglages avant la reprise sélective.",
        );
      const planIds = selected
        .filter((row) => row.category === "plan")
        .map((row) => row.id.slice(2));
      if (action.mode === "stop") this.planner.pauseSelection(projectId, planIds, true);
      const targets = selected.flatMap((row) =>
        row.category === "thread" && row.threadId ? [this.requireLiveThread(row.threadId)] : [],
      );
      if (action.mode === "stop") {
        // Reserve every selected thread before releasing even one slot. Stopping a
        // parent also stops its helper, never the other way round.
        const roots = targets.map((t) => ({ t, helper: this.helping(t.id), stamp: randomUUID() }));
        const locked = this.store.transaction(() =>
          roots.flatMap(({ t, helper, stamp }) => {
            const ids = helper ? [t.id, helper] : [t.id];
            return ids.map((id) => {
              const live = this.requireLiveThread(id);
              if (live.projectId !== projectId) throw new Error("Délégation indisponible.");
              return this.store.updateThread(id, {
                suspension: {
                  id: stamp,
                  state: "requested",
                  at: Date.now(),
                  resume:
                    id === helper
                      ? "parent"
                      : live.held
                        ? "line"
                        : live.queue?.length
                          ? "queue"
                          : live.quota?.state === "wait"
                            ? "quota"
                            : "turn",
                },
              });
            });
          }),
        );
        for (const t of locked) this.stoppingMissions.add(t.id);
        for (const t of locked) this.publishThread(t, { suspension: t.suspension });
        for (const { t, helper, stamp } of roots) {
          const stop = this.confirmStop(client, t.id, stamp, helper);
          this.steps.add(stop);
          void stop.then(
            () => this.steps.delete(stop),
            () => this.steps.delete(stop),
          );
        }
      } else {
        for (const t of targets) {
          try {
            this.releaseMission(t);
          } catch (e) {
            warnings.push(t.title + " · " + describe(e));
          }
        }
      }
      if (action.mode === "resume") {
        try {
          this.planner.pauseSelection(projectId, planIds, false);
        } catch (e) {
          warnings.push(describe(e));
        }
      }
    }
    return { rows: [...rows(), ...external], warnings, at: Date.now() };
  }

  private async confirmStop(client: Client, id: string, stamp: string, helper?: string) {
    const ids = helper ? [helper, id] : [id];
    let confirmed = false;
    try {
      await this.cancelByUser(id, client);
      await Promise.all(ids.map((key) => this.whenIdle(key)));
      confirmed = ids.every((key) => {
        const t = this.store.getThread(key);
        return (
          !!t &&
          t.suspension?.id === stamp &&
          !this.turns.has(key) &&
          !this.startingTurns.has(key) &&
          !this.helping(key) &&
          t.status !== "running" &&
          t.status !== "waiting"
        );
      });
    } catch {
      /* Keep the hold in doubt. Only explicit verification can lift it. */
    } finally {
      for (const key of ids) this.stoppingMissions.delete(key);
      if (!this.closed)
        for (const key of ids) {
          const hold = this.store.getThread(key)?.suspension;
          if (hold?.id === stamp)
            this.wrote(() =>
              this.updateThread(key, {
                suspension: { ...hold, state: confirmed ? "confirmed" : "unknown" },
              }),
            );
        }
    }
  }

  private releaseMission(t: Thread) {
    const marker = t.suspension;
    const live = this.requireLiveThread(t.id);
    if (
      !marker ||
      marker.state !== "confirmed" ||
      live.suspension?.id !== marker.id ||
      this.turns.has(t.id) ||
      this.helping(t.id)
    )
      throw new Error("Arrêt non confirmé.");
    const helpers = this.store
      .listThreads()
      .filter((h) => h.role === "helper" && h.parentId === t.id && h.suspension?.id === marker.id);
    const prevHelpers = helpers.map((h) => ({ id: h.id, suspension: h.suspension }));
    this.updateThread(t.id, { suspension: undefined });
    for (const h of helpers) this.updateThread(h.id, { suspension: undefined });
    try {
      if (live.held && live.openedBy) this.coordinators.drainLine(live.openedBy);
      else if (this.pendingHelperReports.has(t.id)) {
        const report = this.pendingHelperReports.get(t.id)!;
        this.pendingHelperReports.delete(t.id);
        this.tellHelped(t.id, report);
        if (!this.turns.has(t.id) && !this.pendingHelperReports.has(t.id)) {
          if (live.queue?.length) {
            if (!this.sendNextQueued(t.id)) throw new Error("La file n’a pas pu repartir.");
          } else if (live.quota?.state === "wait") void this.quotaRelief.tick();
          else this.sendAutoResume(t.id);
        }
      } else if (live.queue?.length) {
        if (!this.sendNextQueued(t.id)) throw new Error("La file n’a pas pu repartir.");
      } else if (live.quota?.state === "wait") void this.quotaRelief.tick();
      else this.sendAutoResume(t.id);
    } catch (e) {
      if (!this.turns.has(t.id)) {
        this.updateThread(t.id, { suspension: marker });
        for (const h of prevHelpers) this.updateThread(h.id, { suspension: h.suspension });
      }
      throw e;
    }
  }

  /** Whether the project is on hold; see {@link Project.paused}. */
  private paused(projectId: string): boolean {
    return this.store.getSetting<string[]>(PAUSED_PROJECTS, []).includes(projectId);
  }

  /**
   * Puts the project on hold: its turns at work stop, and what its agents would start on their
   * own waits in line. Going on lets what waits through, as places free up.
   */
  private async setPaused(project: Project, paused: boolean): Promise<void> {
    const others = this.store
      .getSetting<string[]>(PAUSED_PROJECTS, [])
      .filter((p) => p !== project.id && this.store.getProject(p));
    this.store.setSetting(PAUSED_PROJECTS, paused ? [...others, project.id] : others);
    this.broadcast({ type: "project", project: this.withGit(project) });
    if (!paused) {
      this.admit();
      void this.quotaRelief.tick();
      // Its coordinator hears what its threads did while it was on hold.
      for (const t of this.store.listThreads()) {
        if (t.projectId === project.id && t.kind === "coordinator") {
          if (t.quota?.state !== "wait") this.sendNextQueued(t.id);
          this.wakeCoordinator(t.id);
        }
      }
      return;
    }
    const atWork = this.store
      .listThreads()
      .filter((t) => t.projectId === project.id && this.turns.has(t.id) && !this.line.has(t.id));
    await Promise.all(atWork.map((t) => this.cancel(t.id)));
  }

  /**
   * Stops the project's coordinator: its turn, then its agent. Its session is kept, so the next
   * message starts a new agent that resumes the conversation.
   */
  private async restartCoordinator(projectId: string): Promise<void> {
    const coordinator = this.projectCoordinator(projectId);
    await this.stopCoordinator(coordinator.id);
  }

  /** The project's coordinator, for a step the user asks on it. */
  private projectCoordinator(projectId: string): Thread {
    if (this.locks.isLocked(projectId)) {
      throw new Error("Ce projet est verrouillé : saisis le code pour l'ouvrir.");
    }
    if (this.removingProjects.has(projectId)) {
      throw new Error("Ce projet est en cours de retrait.");
    }
    const coordinator = this.store
      .listThreads()
      .find((t) => t.projectId === projectId && t.kind === "coordinator");
    if (!coordinator) throw new Error("Ce projet n'a pas encore de coordinateur.");
    return coordinator;
  }

  /** Stops the coordinator's turn, then its agent. */
  private async stopCoordinator(coordinatorId: string): Promise<void> {
    const turn = this.turns.get(coordinatorId);
    if (turn) {
      // A connection already closed as the agent exits or the server stops needs no cancel.
      await this.cancel(coordinatorId).catch(() => undefined);
      // Its turn ends as stopped; one frozen past this is stopped with its agent below.
      await Promise.race([
        turn.catch(() => undefined),
        new Promise((done) => setTimeout(done, RESTART_WAIT_MS).unref()),
      ]);
    }
    await this.pool.stop(coordinatorId);
  }

  /**
   * Puts the coordinator's conversation in the archive, as a thread of its own that stays
   * readable, and gives the project a new coordinator, empty, on the same agent and model.
   * The threads the old one opened report to the new one, and what waited for it goes there.
   */
  private async archiveCoordinator(projectId: string): Promise<void> {
    if (this.closed) throw new Error("MoonAgentic s'arrête.");
    const old = this.projectCoordinator(projectId);
    if (this.storageDown || this.heldIn(old.id)) {
      throw new StorageRefused(this.storageDown ?? "Base de données");
    }
    const checkStillOpen = () => {
      if (this.closed) throw new Error("MoonAgentic s'arrête.");
      if (this.locks.isLocked(projectId)) {
        throw new Error("Ce projet est verrouillé : saisis le code pour l'ouvrir.");
      }
      if (this.removingProjects.has(projectId)) {
        throw new Error("Ce projet est en cours de retrait.");
      }
      if (this.turns.has(old.id)) {
        throw new Error("Attends la fin de la réponse de l'agent.");
      }
    };
    // Hold `busy` and `steps` across stopping the turn too, so close() awaits us and neither a
    // concurrent archive nor sendAfterStop / a new message can race with the handover.
    const threads = await this.exclusive(
      old.id,
      "Attends que le coordinateur soit archivé.",
      async () => {
        this.sendAfterStop.delete(old.id);
        this.followUps.delete(old.id);
        await this.stopCoordinator(old.id);
        if (this.closed) throw new Error("MoonAgentic s'arrête.");
        // A turn its agent's stop did not end yet: the conversation is not moved under it.
        const turn = this.turns.get(old.id);
        if (turn)
          await Promise.race([
            turn.catch(() => undefined),
            new Promise((done) => setTimeout(done, RESTART_WAIT_MS).unref()),
          ]);
        checkStillOpen();
        this.sendAfterStop.delete(old.id);
        this.followUps.delete(old.id);
        this.settlePermissions(old.id);
        // Revoke the old bridge token and make sure no residual process lingers before handover.
        this.coordinators.dropCoordinatorAccess(old.id);
        await this.pool.stop(old.id);
        checkStillOpen();
        this.flushText(old.id);
        if (this.storageDown || this.heldIn(old.id)) {
          throw new StorageRefused(this.storageDown ?? "Base de données");
        }
        const current = this.store.getThread(old.id);
        if (current?.kind !== "coordinator") {
          throw new Error("Ce projet n'a pas encore de coordinateur.");
        }
        const now = Date.now();
        const next: Thread = {
          id: randomUUID(),
          projectId,
          title: current.title,
          agentId: current.agentId,
          status: "idle",
          permissionMode: current.permissionMode,
          ...(current.model ? { model: current.model } : {}),
          ...(current.settings ? { settings: current.settings } : {}),
          ...(current.pendingPlan ? { pendingPlan: true as const } : {}),
          kind: "coordinator",
          createdAt: now,
          updatedAt: now,
        };
        const queuedImages = (current.queue ?? []).flatMap((m) => m.images ?? []);
        const changed = this.attachments.transferForHandover(old.id, next.id, queuedImages, () =>
          this.store.handOverCoordinator(old.id, next),
        );
        this.unsettled.delete(old.id);
        this.permissions.clearGrants(old.id);
        this.quotaRelief.move(old.id, next.id, !!changed[0]!.quota);
        this.dropLog(old.id);
        this.coordinators.forget(old.id);
        this.prService.handOverGreenTold(old.id, next.id);
        return changed;
      },
      true,
    );
    // The new coordinator is told first: a screen left without one would open another.
    for (const thread of threads) {
      this.broadcast({ type: "thread", thread });
    }
    if (!this.closed) {
      const nextId = threads[0]!.id;
      this.coordinators.drainLine(nextId);
      if (threads[0]!.quota?.state !== "wait" && !this.paused(projectId)) {
        this.sendNextQueued(nextId);
      }
    }
  }

  private async startSession(
    thread: Thread,
    cwd: string,
    stop: AbortSignal,
    /** Whether this start is still the thread's current agent. */
    owns: () => boolean,
  ): Promise<AgentSession> {
    // Until the thread's own model and settings are applied, the agent's are not news.
    let ready = false;
    // Learning a new session can replace the catalog's previous mode choices.
    const planning = this.catalog.planning(thread);
    const requestedEffort =
      thread.settingsApplied === false && thread.settings
        ? this.catalog
            .settingsFor(thread.agentId, thread.model)
            .find(
              (s) => s.kind === "effort" && s.choices.some((c) => c.id === thread.settings?.[s.id]),
            )?.id
        : undefined;
    const coordinatorMcp = this.coordinators.coordinatorServer(thread);
    const catalogMcp = mcpServersFor(await this.catalog.mcpServers(), thread);
    const userMcp = coordinatorMcp.length
      ? catalogMcp.filter((s) => s.name.trim().toLowerCase() !== RESERVED_MCP_NAME)
      : catalogMcp;
    const startedAt = Date.now();
    const catalogRevision = this.catalog.revision(thread.agentId);
    const session = await AgentSession.start({
      catalogRevision,
      launch: this.launchFor(thread),
      cwd,
      previousSessionId: this.store.getSessionId(thread.id),
      mcpServers: [...userMcp, ...coordinatorMcp],
      signal: AbortSignal.any([stop, AbortSignal.timeout(START_TIMEOUT_MS)]),
      handlers: {
        // The agent's connection keeps to itself an error thrown here: a refused write must
        // still be said, and what it would have written kept.
        onUpdate: (update) => void this.wrote(() => this.applyUpdate(thread.id, update)),
        // Told from a timer, where nothing catches a write the database refuses.
        onQuiet: (since) => {
          if (this.closed || !this.store.getThread(thread.id)) return;
          this.wrote(() => this.updateThread(thread.id, { quietSince: since ?? null }));
        },
        requestPermission: (request, signal) =>
          this.requestPermission(thread.id, request, signal, cwd),
        elicit: (request, signal) => this.requestForm(thread.id, request, signal),
        onExit: (reason) => {
          if (!owns()) return;
          this.coordinators.dropCoordinatorAccess(thread.id);
          this.pool.exited(thread.id);
          this.settlePermissions(thread.id);
          if (reason && !this.closed && !this.cancelled.has(thread.id)) {
            const summary = this.locks.isLocked(thread.projectId)
              ? ""
              : // Masked before it is cut: half a secret is no longer known for one.
                redact(reason.split(/\r?\n/)[0]?.trim() ?? "").slice(0, 180);
            this.diagnostics?.recordSlow(
              "agent-exit",
              `${thread.agentId} arrêté : ${summary || "sortie imprévue"}`,
            );
          }
          if (reason && this.turns.has(thread.id) && !this.cancelled.has(thread.id)) {
            // Told as the process exits, where nothing catches either: the turn's own end
            // says it again if this write is refused.
            this.wrote(() =>
              this.updateThread(thread.id, { status: "error", error: stoppedError(reason) }),
            );
          }
        },
        // Told from the agent's connection, which keeps an error to itself.
        onConfig: ({ model, settings }) => {
          if (!ready || this.changing.has(thread.id)) return;
          this.wrote(() => {
            this.catalog.learn(thread.agentId, model, settings, false);
            const current = this.store.getThread(thread.id);
            if (!current) return;
            if (model && model.current !== current.model) {
              this.updateThread(thread.id, { model: model.current });
            }
            const values = settingValues(settings);
            if (
              values &&
              (JSON.stringify(values) !== JSON.stringify(current.settings) ||
                current.settingsApplied !== true)
            ) {
              this.updateThread(thread.id, { settings: values, settingsApplied: true });
            }
          });
        },
      },
    });
    const startMs = Date.now() - startedAt;
    if (startMs >= 5_000) {
      this.diagnostics?.recordSlow(
        "agent-start",
        `démarrage lent ${thread.agentId} (${startMs} ms)`,
        startMs,
      );
    }
    try {
      // Inside: an agent started and then left running unseen, on any failure from here.
      this.wrote(() =>
        this.catalog.recordCheck(thread.agentId, { ok: true, version: session.agentVersion }),
      );
      if (catalogRevision === this.catalog.revision(thread.agentId)) {
        this.catalog.learn(thread.agentId, session.model, session.settings, session.fresh);
      }
      const model = session.model;
      if (model) {
        // A continued session already runs the model it was left on.
        const rawWanted = this.store.getThread(thread.id)?.model || undefined;
        const coordinatorWorker = Boolean(
          thread.openedBy && thread.kind !== "coordinator" && session.fresh,
        );
        let wanted: string | undefined;
        let note = "";
        if (coordinatorWorker) {
          // Now that the agent's real model list and names are learned, never leave a
          // coordinator-opened thread on an orchestrator (cold-start opaque id or retired route).
          const safe = rawWanted
            ? this.coordinators.workerModel(thread.agentId, rawWanted)
            : undefined;
          const safeOffered = !!safe && model.choices.some((c) => c.id === safe);
          if (rawWanted && safeOffered) {
            wanted = safe;
            if (safe !== rawWanted) note = ` (orchestrateur remplacé par ${safe})`;
          } else {
            const fallback = this.catalog.defaultModel(thread.agentId) || undefined;
            const fallbackOffered = !!fallback && model.choices.some((c) => c.id === fallback);
            wanted = fallbackOffered ? fallback : undefined;
            if (rawWanted) {
              const absent = !model.choices.some((c) => c.id === rawWanted);
              note = absent
                ? wanted
                  ? ` (absent de ses modèles, remplacé par ${wanted})`
                  : " (absent de ses modèles)"
                : wanted && wanted !== rawWanted
                  ? ` (orchestrateur remplacé par ${wanted})`
                  : "";
            }
          }
        } else {
          wanted =
            rawWanted ?? (session.fresh ? this.catalog.defaultModel(thread.agentId) : undefined);
        }
        const offered = !!wanted && model.choices.some((c) => c.id === wanted);
        if (wanted && wanted !== model.current && offered) {
          await session.setModel(wanted);
          this.catalog.learn(thread.agentId, session.model, session.settings, false, true);
        }
        this.updateThread(thread.id, { model: session.model?.current ?? model.current });
        // A thread a coordinator opened: the model its agent really started on, for the log.
        if (coordinatorWorker) {
          console.log(
            plainLabel(
              `[coordinateur] fil ${thread.id} démarré · ${thread.agentId} était sur ${model.current}` +
                ` · voulu ${rawWanted ?? wanted ?? "aucun"}${note}` +
                ` · tourne sur ${session.model?.current ?? model.current}`,
            ),
          );
        }
      }
      // After the model, which can change the effort levels on offer.
      await this.applySettings(thread.id, session, planning, requestedEffort);
      this.catalog.learn(thread.agentId, session.model, session.settings, false);
    } catch (error) {
      // An agent that started but could not be set up is stopped, not left running unseen.
      await session.close();
      throw error;
    }
    ready = true;
    // Only what lets a later start continue the session: never save an aborted or superseded start.
    if (owns() && !session.closed) {
      try {
        this.wrote(() =>
          this.store.saveAgentSession(thread.id, thread.agentId, session.sessionId, session.fresh),
        );
      } catch (error) {
        console.error("Session de l'agent non retenue :", error);
      }
    }
    this.diagnostics?.onActivityChanged();
    return session;
  }

  /** Gives a starting agent the mode and effort the thread asked for. */
  private async applySettings(
    threadId: string,
    session: AgentSession,
    planning: boolean,
    requestedEffort?: string,
  ): Promise<void> {
    const thread = this.store.getThread(threadId);
    const wanted = { ...thread?.settings };
    if (planning) {
      const mode = planModes(session.settings);
      if (!mode) throw new PlanUnavailable();
      wanted[mode.setting.id] = mode.plan;
    }
    for (const setting of session.settings) {
      const chosen = Object.hasOwn(wanted, setting.id) ? wanted[setting.id] : undefined;
      // A coordinator routes and answers briefly: it starts on the agent's low effort, and
      // keeps whatever the user sets afterwards.
      const value =
        chosen ??
        (thread?.kind === "coordinator" && setting.kind === "effort"
          ? setting.choices.find((c) => LOW_EFFORT.test(c.id))?.id
          : undefined);
      if (value && value !== setting.current && setting.choices.some((c) => c.id === value)) {
        await session.setSetting(setting.id, value);
      }
    }
    if (planning && !inPlanMode(session.settings, undefined)) throw new PlanUnavailable();
    const values = settingValues(session.settings);
    const liveEffort = requestedEffort
      ? session.settings.find((s) => s.id === requestedEffort)
      : undefined;
    if (
      requestedEffort &&
      liveEffort?.choices.some((c) => c.id === wanted[requestedEffort]) &&
      values &&
      values[requestedEffort] !== wanted[requestedEffort]
    ) {
      throw new Error("L'agent n'a pas confirmé l'effort demandé sur ce modèle.");
    }
    if (values) {
      this.updateThread(threadId, {
        settings: values,
        settingsApplied: true,
        pendingPlan: undefined,
      });
    } else if (thread?.settings && Object.keys(thread.settings).length > 0) {
      // The session reported no settings on this start (e.g. session/load omitted configOptions):
      // keep the saved values, but report honestly that they were not confirmed live.
      this.updateThread(threadId, { settingsApplied: false });
    }
  }

  private applyUpdate(threadId: string, update: acp.SessionUpdate): void {
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk":
        if (update.content.type === "text") {
          this.appendText(
            threadId,
            update.sessionUpdate === "agent_message_chunk" ? "agent" : "thought",
            update.content.text,
          );
        }
        return;
      case "tool_call":
      case "tool_call_update":
        this.noteToolName(threadId, update);
        this.upsertTool(threadId, update);
        return;
      case "usage_update": {
        if (!(update.size > 0 && update.used >= 0)) return;
        const before = this.store.getThread(threadId)?.usage;
        // An update without a cost, such as after compacting, keeps the one known.
        const cost =
          update.cost &&
          Number.isFinite(update.cost.amount) &&
          update.cost.amount >= 0 &&
          update.cost.currency
            ? { amount: update.cost.amount, currency: update.cost.currency }
            : before?.cost;
        const usage = { used: update.used, size: update.size, ...(cost ? { cost } : {}) };
        if (JSON.stringify(before) === JSON.stringify(usage)) return;
        // Figures the next update brings again: one the database refuses is let go.
        this.wrote(() => this.updateThread(threadId, { usage }));
        return;
      }
      case "available_commands_update": {
        const commands = agentCommands(update);
        const canCompact = commands.some((c) => c.name === "compact");
        const thread = this.store.getThread(threadId);
        if (!thread) return;
        if (
          canCompact !== !!thread.canCompact ||
          JSON.stringify(commands) !== JSON.stringify(thread.commands ?? [])
        ) {
          this.wrote(() => this.updateThread(threadId, { canCompact, commands }));
        }
        this.wrote(() => this.catalog.rememberCommands(thread.agentId, commands));
        return;
      }
      case "plan": {
        const id = `plan:${this.cardTurn(threadId)}`;
        const before = this.itemOf(threadId, id);
        const now = Date.now();
        const entries = mergePlan(
          before?.kind === "plan" ? before.entries : undefined,
          // What the user reads as a step reads as it is written: no character reorders it.
          update.entries.map((e) => ({ content: plainLabel(e.content), status: e.status })),
          now,
        );
        this.putItem(threadId, { id, kind: "plan", entries, at: before?.at ?? now }, true);
        // The thread's plan follows the agent's own, unless its agent or its coordinator
        // keeps one with MoonAgentic's tool and it is not over. A coordinator's own plan stays
        // in its conversation: its page has no pill to show it in.
        const current = this.store.getThread(threadId);
        const kept = current?.plan;
        const toolHolds =
          kept?.from === "tool" && kept.entries.some((e) => e.status !== "completed");
        if (
          current?.kind !== "coordinator" &&
          !toolHolds &&
          JSON.stringify(kept?.entries) !== JSON.stringify(entries)
        ) {
          this.wrote(() =>
            this.updateThread(threadId, { plan: { entries, from: "agent", item: id } }),
          );
        }
        return;
      }
      default:
        return;
    }
  }

  /**
   * Adds streamed text to the agent's last message or thought. Viewers get it at once; the
   * database gets it in batches, and whenever anything reads the timeline or another item
   * comes.
   */
  private appendText(threadId: string, kind: TextItem["kind"], text: string): void {
    let draft = this.drafts.get(threadId);
    if (draft?.item.kind !== kind) {
      this.flushText(threadId);
      // What the agent said last, written or still waiting to be: text that waits goes on
      // where it is, not from what the database holds of it.
      const last = this.lastItemOf(threadId);
      if (last?.kind !== kind) {
        const source = kind === "agent" ? this.store.getThread(threadId) : undefined;
        const model = source?.model;
        const item: TextItem = {
          id: `${kind}:${randomUUID()}`,
          kind,
          ...(source
            ? {
                agentId: source.agentId,
                authorName: this.agents.name(source.agentId) ?? source.agentId,
              }
            : {}),
          text,
          at: Date.now(),
          ...(model ? { model } : {}),
        };
        this.putItem(threadId, item, true);
        const held = this.unsaved.get(item.id);
        // Refused: the text is the stream's own from here, written with its next words.
        if (held) this.unsaved.delete(item.id);
        this.drafts.set(threadId, { item, dirty: !!held });
        return;
      }
      const held = this.unsaved.get(last.id);
      if (held) this.unsaved.delete(last.id);
      draft = { item: last, dirty: !!held };
      this.drafts.set(threadId, draft);
    }
    draft.item = { ...draft.item, text: draft.item.text + text };
    draft.dirty = true;
    const rev = this.log(threadId).touch(draft.item.id);
    this.sendToViewers(threadId, { type: "append", threadId, itemId: draft.item.id, text, rev });
    draft.timer ??= setTimeout(
      () => this.flushText(threadId, false),
      textFlushDelayMs(draft.item.text.length),
    );
  }

  /** Writes down the thread's streamed text; `end` also closes it, so the next text starts anew. */
  private flushText(threadId: string, end = true): void {
    const draft = this.drafts.get(threadId);
    if (!draft) return;
    clearTimeout(draft.timer);
    draft.timer = undefined;
    if (draft.dirty && this.store.getThread(threadId)) {
      // While the database refuses writes, the text waits in memory: trying it four times a
      // second would wait on another program's hold each time.
      const written =
        !this.storageDown && this.wrote(() => this.store.putItem(threadId, draft.item));
      if (written) draft.dirty = false;
      // Text that ends here has no later write to count on: it is written with what waits.
      else if (end) this.hold(threadId, draft.item);
    } else {
      draft.dirty = false;
    }
    if (end) this.drafts.delete(threadId);
  }

  /**
   * Takes note of a write the database refused for a cause outside the server: a full disk,
   * another program holding the file. Every screen is told, and a write is tried again now
   * and then until one passes. False for any other error, which stays its caller's.
   */
  storageFailed(error: unknown): boolean {
    const reason = storageTrouble(error);
    if (!reason) return false;
    if (this.closed) {
      // Stopping: the writes left fail at once, rather than each wait on the same hold and
      // hold the stop up with them.
      if (!this.storageDown) {
        this.storageDown = reason;
        try {
          this.store.waitOnHold(false);
        } catch {
          // The database is closing too.
        }
      }
      return true;
    }
    if (this.storageDown !== reason) {
      this.storageDown = reason;
      // From here writes fail at once instead of each waiting on the same hold.
      this.store.waitOnHold(false);
      const detail = error instanceof Error ? error.message : String(error);
      console.error(
        `Base de données : ${reason.toLowerCase()}, plus rien n'est enregistré (${detail}).`,
      );
      this.broadcast({ type: "storage", error: this.storageNotice()! });
    }
    if (!this.storageTimer) {
      this.storageTimer = setInterval(() => this.retryStorage(), this.storageRetryMs);
      this.storageTimer.unref();
    }
    return true;
  }

  /** What the screens say while nothing is saved. */
  private storageNotice(): string | undefined {
    return this.storageDown && `${this.storageDown} : plus rien n'est enregistré`;
  }

  /**
   * Runs a write. False when the database refused it for a cause outside the server, which
   * the screens are then told instead of the error being thrown: for writes made where
   * nothing catches (the end of a turn, a timer, an agent's exit), which stopped the whole
   * server. Any other failure is thrown as before.
   */
  private wrote(write: () => void): boolean {
    try {
      write();
      return true;
    } catch (error) {
      if (this.storageFailed(error)) return false;
      throw error;
    }
  }

  /** Tries a write again; once one passes, writes what waited and tells the screens. */
  private retryStorage(): void {
    if (this.closed || !this.storageDown) return;
    try {
      this.store.tryWrite();
      this.writeWaiting();
      // Text still being streamed waited too: written before the screens are told, so a
      // little room freed on the disk does not make the notice come and go.
      for (const [threadId, draft] of this.drafts) {
        if (!draft.dirty || !this.store.getThread(threadId)) continue;
        this.store.putItem(threadId, draft.item);
        draft.dirty = false;
      }
    } catch (error) {
      if (!this.storageFailed(error)) console.error("Base de données :", error);
      return;
    }
    clearInterval(this.storageTimer);
    this.storageTimer = undefined;
    this.storageDown = undefined;
    this.store.waitOnHold(true);
    console.log("Base de données : les écritures passent de nouveau.");
    this.broadcast({ type: "storage", error: null });
  }

  /** Writes the text and the ends of turns that the database refused; throws if it still does. */
  private writeWaiting(): void {
    for (const [itemId, { threadId, item }] of this.unsaved) {
      if (this.store.getThread(threadId)) {
        const seq = this.store.putItem(threadId, item);
        // Screens get it with its place, and one that comes back later finds it changed.
        const rev = this.log(threadId).touch(item.id);
        this.sendToViewers(threadId, { type: "item", threadId, item: light(item), seq, rev });
      }
      this.unsaved.delete(itemId);
    }
    for (const [threadId, end] of this.unsettled) {
      // A turn started since writes the thread's state itself.
      if (this.store.getThread(threadId) && !this.turns.has(threadId)) {
        this.updateThread(threadId, end);
      }
      this.unsettled.delete(threadId);
    }
  }

  /**
   * Writes how a turn ended. When the database refuses it, the end is kept to be written once
   * writes pass again, and the screens get it now: the thread does not look at work for good.
   */
  private settleTurn(threadId: string, end: TurnEnd): void {
    this.journeys.settled(threadId, end.status === "error", this.cancelled.has(threadId));
    if (this.wrote(() => this.updateThread(threadId, end))) {
      this.unsettled.delete(threadId);
      return;
    }
    this.unsettled.set(threadId, end);
    const thread = this.store.getThread(threadId);
    if (thread) this.broadcast({ type: "thread", thread: this.asEnded(thread) });
  }

  /** The thread as its last turn left it, when that could not be written yet. */
  private asEnded(thread: Thread): Thread {
    const end = this.unsettled.get(thread.id);
    if (!end) return thread;
    const { error: _was, ...rest } = thread;
    return { ...rest, status: end.status, ...(end.error ? { error: end.error } : {}) };
  }

  private flushAll(): void {
    for (const threadId of this.drafts.keys()) this.flushText(threadId, false);
  }

  /**
   * The thread's last turn, from the user's last message, streamed text included: a long
   * thread is not read whole for it.
   */
  private lastTurn(threadId: string): Item[] {
    this.flushText(threadId, false);
    return this.withHeld(threadId, this.store.lastTurnItems(threadId), true);
  }

  /** The thread's timeline, streamed text included. */
  private items(threadId: string): Item[] {
    // Written down, but kept open: the agent may still be adding to it.
    this.flushText(threadId, false);
    return this.withHeld(threadId, this.store.listItems(threadId), true);
  }

  private log(threadId: string): TimelineLog {
    let log = this.logs.get(threadId);
    if (!log) this.logs.set(threadId, (log = new TimelineLog(this.logsFrom)));
    return log;
  }

  /**
   * Forgets the thread's log of changes: a thread put away, or deleted, keeps none in
   * memory. Its next one starts above every number this one gave.
   */
  private dropLog(threadId: string): void {
    const log = this.logs.get(threadId);
    if (!log) return;
    this.logsFrom = Math.max(this.logsFrom, log.rev + 1);
    this.logs.delete(threadId);
  }

  /**
   * The thread as a screen gets it on opening: the end of its timeline, a page of it, with
   * large tool results left here until asked for, and the mark to come back with.
   */
  private opening(threadId: string): ServerMessage {
    // Written down, but kept open: the agent may still be adding to it.
    this.flushText(threadId, false);
    const page = this.store.pageItems(threadId);
    return {
      type: "items",
      threadId,
      // What waits to be written too: a screen that opens meanwhile sees what others see.
      items: this.withHeld(threadId, page.items, true).map(light),
      first: page.first,
      earlier: page.earlier,
      epoch: this.epoch,
      // Not a log made for it: a thread put away and only read keeps none in memory.
      rev: this.logs.get(threadId)?.rev ?? this.logsFrom,
    };
  }

  /**
   * What a screen that held the thread up to `since` is missing: the items changed since,
   * those it holds or that came after. Nothing when it is no longer known, after a restart,
   * a step back or too many changes: the screen is then sent the timeline's end again.
   */
  private changesSince(
    threadId: string,
    since: { epoch: string; rev: number; first: number } | undefined,
  ): ServerMessage | undefined {
    if (since?.epoch !== this.epoch) return undefined;
    const log = this.log(threadId);
    const ids = log.since(since.rev);
    if (!ids) return undefined;
    this.flushText(threadId, false);
    const heldList = this.heldItems(threadId);
    const held = new Map(heldList.map((item, index) => [item.id, { item, index }]));
    const items = ids
      .map((id) => {
        const found = this.store.getItemAt(threadId, id);
        const waiting = held.get(id);
        if (!waiting) return found && { ...found, order: found.seq };
        return {
          item: waiting.item,
          seq: found?.seq ?? Number.MAX_SAFE_INTEGER,
          // New held items stay in their creation order rather than last-touched order.
          order: found?.seq ?? Number.MAX_SAFE_INTEGER - heldList.length + waiting.index,
        };
      })
      .filter((found) => found !== undefined && found.seq >= since.first)
      .sort((a, b) => a!.order - b!.order)
      .map((found) => ({ item: light(found!.item), seq: found!.seq }));
    return { type: "changes", threadId, items, rev: log.rev };
  }

  /** Items were removed from the timeline: every screen showing it gets its end again. */
  private timelineCut(threadId: string): void {
    this.log(threadId).reset();
    this.sendToViewers(threadId, this.opening(threadId));
  }

  /** The turn whose cards what the agent sends now belongs to: the running one, else its last. */
  private cardTurn(threadId: string): string {
    return this.turnIds.get(threadId) ?? this.lastTurnIds.get(threadId) ?? "late";
  }

  private upsertTool(threadId: string, update: acp.ToolCall | acp.ToolCallUpdate): void {
    // Agents may number their tool calls from scratch on every turn or session, so the turn
    // is part of the item's id: a later call never replaces an earlier turn's card.
    const id = `tool:${this.cardTurn(threadId)}:${update.toolCallId}`;
    const existing = this.itemOf(threadId, id) as ToolItem | undefined;
    const content = update.content ? toolContent(update.content) : undefined;
    const questions = toolQuestions(update.rawInput) ?? existing?.questions;
    const images = [
      ...new Set([...(existing?.images ?? []), ...madeImages(update.content, update.rawOutput)]),
    ];
    // The agent's own words for what it does, shown as they read.
    const title = update.title ? plainLabel(update.title) : undefined;
    // A new call joins the step of the agent's plan it is on.
    if (!existing && title) {
      const planId = `plan:${this.cardTurn(threadId)}`;
      const plan = this.itemOf(threadId, planId);
      const entries = plan?.kind === "plan" ? noteTool(plan.entries, title) : undefined;
      if (plan?.kind === "plan" && entries) this.putItem(threadId, { ...plan, entries }, true);
    }
    this.putItem(
      threadId,
      {
        id,
        kind: "tool",
        title: title || existing?.title || "Outil",
        toolKind: update.kind ?? existing?.toolKind ?? "other",
        status: update.status ?? existing?.status ?? "pending",
        content: content ?? existing?.content ?? [],
        ...(images.length ? { images } : {}),
        ...(questions ? { questions } : {}),
        // A question the agent holds its turn on keeps what the form asked and its answer.
        ...(existing?.form
          ? {
              form: existing.form,
              questions: existing.questions ?? questions ?? [],
              ...(existing.answers ? { answers: existing.answers } : {}),
            }
          : {}),
        at: existing?.at ?? Date.now(),
      },
      true,
    );
  }

  /** Keeps the name an agent gives the tool of a call, when it says it (Claude Code does). */
  private noteToolName(
    threadId: string,
    call: { toolCallId: string; _meta?: Record<string, unknown> | null },
  ): void {
    const meta = call._meta?.claudeCode;
    const name =
      typeof meta === "object" && meta !== null ? (meta as { toolName?: unknown }).toolName : null;
    if (typeof name !== "string") return;
    const names = this.toolNames.get(threadId) ?? new Map<string, string>();
    names.set(call.toolCallId, name);
    this.toolNames.set(threadId, names);
  }

  private requestPermission(
    threadId: string,
    request: acp.RequestPermissionRequest,
    signal: AbortSignal,
    folder?: string,
  ): Promise<acp.RequestPermissionResponse> {
    return this.permissions.requestPermission(threadId, request, signal, folder);
  }

  private requestForm(
    threadId: string,
    request: acp.CreateElicitationRequest,
    signal: AbortSignal,
  ): Promise<acp.CreateElicitationResponse> {
    return this.permissions.requestForm(threadId, request, signal);
  }

  /** Whether artifact pages may load the known libraries and fonts from the internet. */
  artifactLibraries(): boolean {
    return this.store.getSetting<boolean>(ARTIFACT_LIBRARIES, true) !== false;
  }

  /**
   * The artifacts published by these threads, as listed, and the real paths of the files
   * they were published from, which the threads' branches then do not list a second time.
   */
  private publishedOf(threads: Thread[]): Promise<{ artifacts: Artifact[]; from: Set<string> }> {
    return publishedOfThreads(this.published, threads);
  }

  /**
   * `publish_artifact`: keeps a page the agent gave as text, or a page, an image or a PDF it
   * wrote in one of its thread's folders, and shows it as a card in the thread. Called again
   * with the id it gave, it keeps a new version.
   */
  private publishArtifact(
    threadId: string,
    input: { title: string; content?: string; path?: string; artifactId?: string },
  ): Promise<unknown> {
    return publishArtifactForThread(this.memoryArtifactsHost(), threadId, input);
  }

  /** Whether the thread has a branch of its own that its agent may send to GitHub itself. */
  private sendsItsBranch(threadId: string): boolean {
    return this.prService.sendsItsBranch(threadId);
  }

  private openPullRequestForAgent(
    threadId: string,
    input: { title: string; body?: string; message?: string },
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.prService.openPullRequestForAgent(threadId, input, signal);
  }

  private listIssuesForAgent(threadId: string, query?: string): Promise<unknown> {
    return this.prService.listIssuesForAgent(threadId, query);
  }

  private openIssueForAgent(
    threadId: string,
    input: { title: string; body?: string; labels?: string[] },
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.prService.openIssueForAgent(threadId, input, signal);
  }

  /**
   * What Réglages › Mémoire reads: the projects the user sees (none locked, put away or
   * being removed, and not Discussions), the memory writes waiting on them, Hermes and his
   * bots once Hermes is there, and Claude Code's folder.
   */
  private memoryArtifactsHost(): MemoryArtifactsHost {
    return {
      store: this.store,
      catalog: this.catalog,
      locks: this.locks,
      bots: this.bots,
      published: this.published,
      homeDir: this.homeDir,
      removingProjects: this.removingProjects,
      memoryAsks: this.memoryAsks,
      pendingPermissions: this.permissions.pendingPermissions,
      isDiscussions: (projectId) => this.isDiscussions(projectId),
      lockedThread: (threadId) => this.lockedThread(threadId),
      requireThread: (threadId) => this.requireThread(threadId),
      folderOf: (projectId, threadId) => this.folderOf(projectId, threadId),
      items: (threadId) => this.items(threadId),
      putItem: (threadId, item, hold) => this.putItem(threadId, item, hold),
      broadcast: (message) => this.broadcast(message),
      confirmWithUser: (threadId, title, signal, onAsk) =>
        this.confirmWithUser(threadId, title, signal, onAsk),
    };
  }

  private memoryContext(): MemoryContext {
    return buildMemoryContext(this.memoryArtifactsHost());
  }

  /** Who writes a shared memory from a thread: its agent, and the user's last words there. */
  private memoryAuthor(threadId: string) {
    return buildMemoryAuthor(this.memoryArtifactsHost(), threadId);
  }

  /**
   * Asks the user before a thread outside full access writes the project's shared memory:
   * every later session of the project starts with what is written there. Same card and
   * list of requests as an agent's own.
   */
  private confirmMemoryWrite(
    threadId: string,
    content: string,
    replace: boolean,
    signal?: AbortSignal,
  ): Promise<boolean> {
    return confirmMemoryWriteForThread(
      this.memoryArtifactsHost(),
      threadId,
      content,
      replace,
      signal,
    );
  }

  private confirmWithUser(
    threadId: string,
    title: string,
    signal?: AbortSignal,
    onAsk?: (itemId: string) => void,
  ): Promise<boolean> {
    return this.permissions.confirmWithUser(threadId, title, signal, onAsk);
  }

  private leaveWaiting(threadId: string): void {
    this.permissions.leaveWaiting(threadId);
  }

  private settlePermissions(threadId: string): void {
    this.permissions.settlePermissions(threadId);
  }

  /** A thread that can still change: not put away in the archive. */
  private requireLiveThread(threadId: string): Thread {
    const thread = this.requireThread(threadId);
    if (thread.archived) throw new Error("Ce fil est résolu : rouvre-le pour continuer.");
    return thread;
  }

  private requireThread(threadId: string): Thread {
    const thread = this.store.getThread(threadId);
    if (!thread) throw new Error("Fil introuvable.");
    return thread;
  }

  /**
   * Writes an item and shows it. With `hold`, for what an agent sends, an item the database
   * refuses is kept to be written once writes pass again, and shown all the same: the agent
   * goes on, and nothing it said is lost. Without, the refusal is thrown, as for the user's
   * own message, which then changes nothing.
   */
  private putItem(threadId: string, item: Item, hold = false): void {
    // Another item ends the text being streamed, which keeps its place before it.
    if (this.drafts.get(threadId)?.item.id !== item.id) this.flushText(threadId);
    let seq: number;
    if (hold && (this.storageDown || this.heldIn(threadId))) {
      // Written after what waits before it, never ahead of it.
      seq = this.hold(threadId, item);
    } else {
      // Nothing is written ahead of what waits: the timeline keeps its order.
      if (this.heldIn(threadId)) throw new StorageRefused(this.storageDown ?? "Base de données");
      try {
        seq = this.store.putItem(threadId, item);
      } catch (error) {
        if (!hold || !this.storageFailed(error)) throw error;
        seq = this.hold(threadId, item);
      }
    }
    this.publishItem(threadId, item, seq);
  }

  private publishItem(threadId: string, item: Item, seq: number): void {
    const rev = this.log(threadId).touch(item.id);
    this.sendToViewers(threadId, { type: "item", threadId, item: light(item), seq, rev });
  }

  /** Keeps an item the database refused in place when already held; gives its place in the timeline. */
  private hold(threadId: string, item: Item): number {
    this.unsaved.set(item.id, { threadId, item });
    // Its own place when it was written before, else after everything: it comes last.
    return this.store.getItemAt(threadId, item.id)?.seq ?? Number.MAX_SAFE_INTEGER;
  }

  /** Whether some of the thread's items wait to be written. */
  private heldIn(threadId: string): boolean {
    for (const held of this.unsaved.values()) if (held.threadId === threadId) return true;
    return false;
  }

  /** The thread's items not written yet: those refused, then its text being streamed. */
  private heldItems(threadId: string): Item[] {
    const held = [...this.unsaved.values()].filter((h) => h.threadId === threadId);
    const items = held.map((h) => h.item);
    const draft = this.drafts.get(threadId);
    if (draft?.dirty) {
      const at = items.findIndex((i) => i.id === draft.item.id);
      if (at === -1) items.push(draft.item);
      else items[at] = draft.item;
    }
    return items;
  }

  /** An item of the thread as it stands, written or not yet. */
  private itemOf(threadId: string, itemId: string): Item | undefined {
    const draft = this.drafts.get(threadId);
    if (draft?.item.id === itemId) return draft.item;
    const held = this.unsaved.get(itemId);
    if (held?.threadId === threadId) return held.item;
    return this.store.getItem(threadId, itemId);
  }

  /** The thread's last item as it stands, written or not yet. */
  private lastItemOf(threadId: string): Item | undefined {
    const held = this.heldItems(threadId);
    // An update to an earlier item already in the database does not move it past what followed.
    const added = held.findLast((item) => !this.store.getItemAt(threadId, item.id));
    if (added) return added;
    const last = this.store.lastItem(threadId);
    return last ? (held.find((item) => item.id === last.id) ?? last) : undefined;
  }

  /** `items`, read from the database, with what is not written yet; `atEnd` adds what is new. */
  private withHeld(threadId: string, items: Item[], atEnd: boolean): Item[] {
    const held = this.heldItems(threadId);
    if (!held.length) return items;
    const byId = new Map(held.map((i) => [i.id, i]));
    const merged = items.map((i) => byId.get(i.id) ?? i);
    if (atEnd) {
      const known = new Set(items.map((i) => i.id));
      merged.push(...held.filter((i) => !known.has(i.id)));
    }
    return merged;
  }

  /** Forgets what waits to be written for a thread removed, or whose timeline was cut. */
  private dropHeld(threadId: string): void {
    for (const [id, held] of this.unsaved) if (held.threadId === threadId) this.unsaved.delete(id);
    this.unsettled.delete(threadId);
    this.pendingHelperReports.delete(threadId);
    this.helperSources.delete(threadId);
    this.stoppedHelpers.delete(threadId);
  }

  private updateThread(threadId: string, patch: Parameters<Store["updateThread"]>[1]): void {
    this.publishThread(this.store.updateThread(threadId, patch), patch);
  }

  private publishThread(saved: Thread, patch: Parameters<Store["updateThread"]>[1]): void {
    const threadId = saved.id;
    if (patch.archived === true) {
      this.pendingHelperReports.delete(threadId);
      this.helperSources.delete(threadId);
    }
    // A state written now replaces the end that waited to be written.
    if (patch.status) this.unsettled.delete(threadId);
    // A turn's end that waits to be written still shows over a change of anything else.
    const thread = patch.status ? saved : this.asEnded(saved);
    this.broadcast({ type: "thread", thread });
    // A task of the Planner that follows this thread, or waits for this coordinator.
    this.planner?.onThread(threadId);
  }

  private sendToViewers(threadId: string, message: ServerMessage): void {
    if (message.type === "item") this.journeys.item(threadId, message.item.id, message.item.kind);
    for (const client of this.clients)
      if (client.openThreadIds?.has(threadId)) client.send(message);
  }

  /** Attaches the runtime crash & performance monitor created by the server. */
  setDiagnostics(monitor: DiagnosticsMonitor | undefined): void {
    this.diagnostics = monitor;
  }

  /** True when at least one project is locked via /lock. */
  hasLockedProjects(): boolean {
    return this.locks.any();
  }

  /** Number of active agent turns right now. */
  get runningTurnCount(): number {
    return this.turns.size;
  }

  /** Number of agent processes currently starting up. */
  get startingAgentCount(): number {
    return this.pool.startingCount;
  }

  /** Pauses idle agent processes under RAM pressure without losing any thread session. */
  evictIdleAgents(excludeThreadId?: string): number {
    return this.pool.pauseIdle(excludeThreadId);
  }

  /** Broadcasts or clears the discreet RAM Guard critical-memory notice on state transitions. */
  setMemoryNotice(notice: string | null): void {
    if (this.memoryNotice === notice) return;
    this.memoryNotice = notice;
    this.broadcast({ type: "memoryNotice", notice });
  }

  /**
   * Live agent processes for memory diagnostics: exposes only agent id, model, pid and running
   * status — never project names, thread titles or file paths (/lock safe).
   */
  diagnosticAgents(): AgentProcessRef[] {
    return this.pool.liveSessions().map(({ threadId, session }) => {
      const thread = this.store.getThread(threadId);
      const model = session.model?.current ?? thread?.model ?? undefined;
      return {
        agentId: thread?.agentId ?? "agent",
        ...(model ? { model } : {}),
        ...(session.pid !== undefined ? { pid: session.pid } : {}),
        running: this.turns.has(threadId),
      };
    });
  }

  /**
   * What « /log » looks for about a thread in the server's journal: its id, and those of the
   * coordinator or lead that opened it; and the model its agent runs on right now. Nothing
   * for a thread unknown, or of a locked project.
   */
  journalOf(threadId: string): { ids: string[]; running?: string } | undefined {
    const thread = this.store.getThread(threadId);
    if (!thread || this.locks.isLocked(thread.projectId)) return undefined;
    const ids = [thread.id, thread.openedBy, thread.parentId, thread.worksIn].filter(
      (id): id is string => !!id,
    );
    const live = this.pool.liveSessions().find((s) => s.threadId === threadId)?.session;
    const running = live && !live.closed ? live.model?.current : undefined;
    return { ids: [...new Set(ids)], ...(running ? { running } : {}) };
  }

  /**
   * A page of the history (Réglages › Activité): nothing of a locked project, nor of a
   * thread now in one.
   */
  activityPage(before?: { at: number; id: string }): ActivityPage {
    return this.activity.list({
      ...(before ? { before } : {}),
      hidden: this.locks.lockedProjects(),
      projectOf: (threadId) => this.store.projectOfThread(threadId),
    });
  }

  /** Tells every client how a sign-in to GitHub started from MoonAgentic ended. */
  githubLoginEnded(result: LoginResult): void {
    if (result.state === "done") this.activity.github({ state: "signedIn", login: result.login });
    this.broadcast({ type: "githubLogin", ...result });
  }

  /**
   * Where new projects go, and the git folders already on this machine: the projects', those
   * around them, and those in the home folder two levels down.
   */
  private async localClones() {
    const allProjects = this.store.listProjects();
    const lockedProjects = allProjects.filter((p) => this.locks.isLocked(p.id));
    const openProjects = lockedProjects.length
      ? allProjects.filter((p) => !this.locks.isLocked(p.id))
      : allProjects;
    const parent = defaultParent(openProjects, this.homeDir);
    const roots = [
      { dir: parent, depth: 1 },
      ...openProjects.map((p) => ({ dir: path.dirname(p.path), depth: 1 })),
      ...usualRoots(this.homeDir),
    ];
    let clones = await findClones(roots, openProjects);
    if (lockedProjects.length) {
      const lockedGitRoots = new Set(
        lockedProjects
          .map((p) => (existsSync(p.path) ? gitRootCommonDir(p.path) : undefined))
          .filter((r): r is string => !!r),
      );
      clones = clones.filter((c) => {
        if (c.projectId && this.locks.isLocked(c.projectId)) return false;
        if (lockedProjects.some((p) => pathsOverlap(c.path, p.path))) return false;
        if (lockedGitRoots.size) {
          const common = existsSync(c.path) ? gitCommonDir(c.path) : undefined;
          if (common && lockedGitRoots.has(common)) return false;
        }
        return true;
      });
    }
    return { parent, clones };
  }

  /** What was said to every window has left, or a second went by: nobody holds the server up. */
  private async flushed(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, FLUSH_MS);
    });
    const all = Promise.all([...this.clients].map((c) => c.flushed?.().catch(() => undefined)));
    await Promise.race([all, late]);
    clearTimeout(timer);
  }

  private broadcast(message: ServerMessage): void {
    this.desktopActivity?.update(message);
    if (message.type === "thread") {
      this.journeys.status(message.thread);
      this.push.threadChanged(message.thread);
      this.activity?.threadChanged(message.thread);
      this.hermes.threadChanged(message.thread);
      this.threadClock.threadChanged(message.thread);
      message = { ...message, thread: reviewForDisplay(message.thread) };
    } else if (message.type === "threadRemoved") {
      const removedId = message.threadId;
      this.journeys.removeHidden((threadId) => threadId === removedId);
      this.push.threadRemoved(message.threadId);
      this.activity?.threadRemoved(message.threadId);
      this.hermes.threadRemoved(message.threadId);
      this.threadClock.threadRemoved(message.threadId);
    }
    for (const client of this.clients) client.send(message);
  }
}

export { CoordinatorRefused } from "./coordinator.ts";
export { HermesRefused } from "./hermes.ts";
