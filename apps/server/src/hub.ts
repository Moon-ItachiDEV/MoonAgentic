import {
  editInsideFolder,
  grantKeys,
  readOnlyCall,
  THREAD_GRANT_OPTION,
} from "./permission-rules.ts";
import { Attachments } from "./attachments.ts";
import {
  ArtifactLinks,
  artifactKind,
  artifactUrl,
  findArtifacts,
  servedType,
} from "./artifacts.ts";
import { ArtifactRefused, fileSlug, listed, PublishedArtifacts } from "./published-artifacts.ts";
import type { AgentProcessRef, DiagnosticsMonitor } from "./diagnostics.ts";
import { generatedFolders, insideAny, madeImages, resolveThreadFile } from "./thread-files.ts";
import { type PageAsset, pageAssets } from "./page-assets.ts";
import { labelStart, plainLabel } from "./labels.ts";
import { COMPUTER_ACTOR, ProjectLocks } from "./locks.ts";
import {
  linkClaude,
  readSetup,
  removeCommand,
  removeSkill,
  saveCommand,
  saveRules,
  saveSkill,
} from "./project-setup.ts";
import { Push, type PushSend } from "./push.ts";
import { ActivityLog } from "./activity-log.ts";
import { Hermes, type WebhookSend } from "./hermes.ts";
import { HermesCli, type HermesRunner, hermesRunner } from "./hermes-cli.ts";
import { Bots, MAIN_BOT } from "./bots.ts";
import { hermesActionShown, ThreadClock, type WidgetData, widgetData } from "./widget.ts";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type * as acp from "@agentclientprotocol/sdk";
import {
  AGENT_STOPPED,
  DEFAULT_MAX_TURNS,
  packSnapshot,
  inPlanMode,
  MAX_QUEUED_MESSAGES,
  MEMORY_GLOBAL,
  planModes,
  mcpReaches,
  PR_WATCH_TRIES,
  RESUME_TEXT,
  roleBackup,
  ROLE_OF_KIND,
  spentUntil,
  threadPullRequest,
} from "@moonagentic/protocol";
import type {
  ActivityPage,
  Artifact,
  ArtifactKind,
  MemoryEntry,
  ProjectQuotaRules,
  RoleSlot,
  ThreadQuota,
  WorkKind,
} from "@moonagentic/protocol";
import type {
  CustomAgentInput,
  RoleMascots,
  FavoriteRef,
  Defaults,
  AgentSetting,
  ClientMessage,
  ImageRef,
  InstalledSkill,
  Item,
  Mascot,
  McpServerInput,
  PendingQuestion,
  PendingRequest,
  QuestionAnswer,
  PermissionMode,
  Project,
  PullRequestInfo,
  PullRequestRemark,
  QueuedMessage,
  ReviewFile,
  ServerMessage,
  Snapshot,
  AgentChoice,
  CoordinatorSettings,
  Thread,
  ToolContent,
  Workspace,
} from "@moonagentic/protocol";
import type { AgentLaunch, Agents } from "./agents.ts";
import {
  cloneGithubRepo,
  githubRepos,
  githubStatus,
  parseGithubRepo,
  remoteCommit,
} from "./github.ts";
import { type GithubAccount, githubAccount, type LoginResult } from "./github-account.ts";
import { listOpenIssues, MAX_ISSUES, openIssueWith } from "./issues.ts";
import { actedOn, nextFix, remarksMessage } from "./pr-watch.ts";
import { mergePlan, noteTool } from "./plan-steps.ts";
import { defaultParent, findClones, usualRoots } from "./local-clones.ts";
import {
  branchExists,
  dropRefs,
  nothingPast,
  ensureWorktree,
  catchUpBranch,
  fetchPullRequest,
  forkPoint,
  githubRemote,
  removeWorktree,
  deleteBranch,
  worktreeStart,
  freshStart,
  BRANCH_PREFIXES,
  branchName,
  branchNameFree,
  canonicalPath,
  dropCheckpoints,
  gitCommonDir,
  gitRootCommonDir,
  isGitRepo,
  isGitRepoAsync,
  isRepoDefaultBranch,
  isSameOrInside,
  pathsOverlap,
  matchesCheckpoint,
  prTitle,
  safeBranch,
  restoreCheckpoint,
  reviewChanges,
  samePath,
  saveCheckpoint,
  ship,
  type MergeForecast,
  type ShipResult,
  takeOverBranch,
  takenBranchNames,
} from "./git.ts";
import {
  calledSkills,
  findProjectCommands,
  findSkills,
  listFiles,
  mentionedFiles,
  promptLinks,
  resolveInside,
  searchFiles,
} from "./files.ts";
import { type BranchOwner, deleteMergedBranches, eachAtMost, projectBranches } from "./branches.ts";
import { AgentCatalog, agentCommands } from "./catalog.ts";
import { Coordinators } from "./coordinator.ts";
import { globalMemoryContext, historyBefore, projectMemoryContext } from "./history.ts";
import { type MemoryContext, MemoryBook, wordsOf } from "./memory.ts";
import { COORDINATOR_TOOLS, THREAD_TOOLS } from "./coordinator-tools.ts";
import { type News, newsLine, WAIT_NOTICE_MS } from "./thread-news.ts";
import { localPullRequests, parsePullRequestUrl, type PullRequests } from "./pull-request.ts";
import { diffText, PrReviews, reviewPrompt, reviewStatus } from "./pr-review.ts";
import { mcpServersFor, RESERVED_MCP_NAME } from "./mcp.ts";
import { probeMcpTools } from "./mcp-probe.ts";
import { type QuotaReader, Quotas } from "./quotas.ts";
import { formContent, formQuestions, toolQuestions, type FormQuestions } from "./questions.ts";
import { AgentSession, describe, needsSignIn, SettingTimeout } from "./session.ts";
import { AgentPool } from "./sessions.ts";
import { SHRINK_PAGES } from "./checkpoints.ts";
import { light, TimelineLog } from "./timeline.ts";
import { TurnLine } from "./turn-line.ts";
import { dropOldOrphans, sweepWorktrees } from "./worktree-sweep.ts";
import { AppUpdates, type GitSource, type ShellChannel } from "./app-update.ts";
import { backupBeforeUpdate } from "./backups.ts";
import { redact } from "./redact.ts";
import {
  GIVE_UP_AFTER_MS,
  nextFallback,
  quotaStopped,
  RESET_MARGIN_MS,
  resetFromText,
  UNKNOWN_RESET_RETRY_MS,
} from "./quota-relief.ts";
import {
  installFromRepo,
  listSkills,
  moveSkill,
  parseSkillSource,
  planCommand,
  removeSkillEverywhere,
  RepoCache,
  setSkillAgents,
  SkillError,
  SkillRecords,
  SkillRuns,
  type SkillPlace,
  checkUpdate,
  revisionOf,
  scanSkills,
  skillsIn,
} from "./skills.ts";
import { isRecord, type Store, StorageRefused, storageTrouble, type ThreadPlace } from "./store.ts";
import {
  forecastFor,
  listedWorktreeFile,
  readWorktreeFile,
  rejectReviewFile,
  syncWorkspace,
  worktreeFiles,
} from "./workspace.ts";

export interface Client {
  send(message: ServerMessage): void;
  /**
   * Settles once all that was sent to it has left for the network. A large message is
   * compressed first, off the thread: a server stopped right after `send` would never write it.
   */
  flushed?(): Promise<void>;
  /** The paired device that opened it; none for the computer itself. */
  deviceId?: string;
  /** The threads whose timelines this client is showing: a coordinator's, and one beside it. */
  openThreadIds?: Set<string>;
}

/** How long the server waits for its last words to leave before it lets itself be replaced. */
/** Why nothing here can ask GitHub about pull requests, and what makes it work. */
const NO_GITHUB = (to: string) =>
  `Connecte MoonAgentic à GitHub (Connexions › GitHub) pour ${to}, ou installe GitHub CLI (gh).`;
const FLUSH_MS = 1000;
/** The changed files a result names; the others are counted. */
const RESULT_FILES = 6;
/** A widget waits this long at most for quotas read again: iOS gives it a few seconds. */
const WIDGET_QUOTA_WAIT_MS = 2500;
/** How much of a thread's last answer its result carries. */
const RESULT_LIMIT = 400;
/** A thread's result when its turn ended on a tool, with no words after it. */
const NO_WORDS_RESULT = "Tour fini sans réponse écrite.";
/** A call of MoonAgentic's `update_plan`, as Claude Code or Antigravity names it. */
const PLAN_TOOL = /^(?:run\s+)?mcp_{1,2}moonagentic_{1,2}update_plan\b/i;
/** How much of a thread's last answer its result keeps whole, to read without leaving. */
const REPORT_LIMIT = 30_000;
/** Largest file of a bot's library shown as text, in bytes. */
const BOT_TEXT_MAX = 512_000;

/** Said of a request that names a locked project. */
const LOCKED_PROJECT = "Ce projet est verrouillé : saisis le code pour l'ouvrir.";

const watch = (client: Client, threadId: string): void => {
  (client.openThreadIds ??= new Set()).add(threadId);
};

type ToolItem = Extract<Item, { kind: "tool" }>;
type TextItem = Extract<Item, { kind: "agent" | "thought" }>;

/** How often streamed text is written down at first; viewers get each piece at once. */
const TEXT_FLUSH_MS = 250;
const TEXT_FLUSH_MED_MS = 500;
const TEXT_FLUSH_MAX_MS = 1_000;

/**
 * Scales the database flush interval with the draft's size so short answers stay crash-safe
 * within 250 ms while long streaming replies avoid rewriting tens of kilobytes four times a second.
 */
export function textFlushDelayMs(length: number): number {
  if (length >= 16_384) return TEXT_FLUSH_MAX_MS;
  if (length >= 4_096) return TEXT_FLUSH_MED_MS;
  return TEXT_FLUSH_MS;
}
/**
 * The search's index is filled a short stretch at a time, with a pause in between, so the
 * server keeps answering while a long history is taken in.
 */
const INDEX_STRETCH_MS = 20;
const INDEX_PAUSE_MS = 50;

/** How the ACP connection says the agent's process went away. */
const CONNECTION_CLOSED = /\bconnection closed\b/i;

/** How often a write is tried again while the database refuses them. */
const STORAGE_RETRY_MS = 5_000;
/** How a turn ended: what its thread is left with. */
type TurnEnd = { status: "idle" | "error"; error?: string | null };

/** A thread's error when its agent stopped mid-turn: plain words first, the detail after. */
const stoppedError = (detail: string): string => {
  const rest = detail.trim();
  return rest ? `${AGENT_STOPPED}\n${rest}` : AGENT_STOPPED;
};

const titleFrom = (text: string, images = 0) => {
  const line = plainLabel(text.trim().split("\n")[0] ?? "");
  if (line.length > 60) return `${labelStart(line, 57).trimEnd()}…`;
  // A message of images alone has no words to name the conversation with.
  return line || (images > 1 ? "Images" : images ? "Image" : "Nouvelle discussion");
};

/**
 * What an agent is told when it starts: how to show the user something to look at, which the
 * user opens on any of their devices.
 */
export const ARTIFACT_HINT =
  "Pour montrer à l'utilisateur quelque chose à regarder (maquette, design, page, schéma, image, PDF), publie-le avec l'outil publish_artifact de MoonAgentic : il l'ouvre d'un geste sur son téléphone, son iPad ou son ordinateur. Une relecture de PR, un verdict ou un compte rendu n'est pas un artefact : écris-le dans ta réponse.";

/**
 * What the agent of a thread with a branch of its own is told when it starts: its work reaches
 * GitHub through MoonAgentic's own sign-in, so it never needs `gh` nor sends the user to do it.
 */
export const PULL_REQUEST_HINT =
  "Pour committer, pousser ta branche et ouvrir une pull request, utilise l'outil open_pull_request de MoonAgentic : il passe par la connexion GitHub de l'application, sans gh ni identifiants git. Ne renvoie pas l'utilisateur vers le panneau Code pour ça.";

/**
 * What the agent of a thread that took over a pull request opened elsewhere is told when it
 * starts, in place of {@link PULL_REQUEST_HINT}: its commits go to that pull request.
 */
export const takenPullRequestHint = (number: number, url: string | undefined, branch: string) =>
  `Ce fil reprend la pull request #${number}${url ? ` (${url})` : ""} : ton dossier de travail est sur sa branche ${branch}. Pour y ajouter ton travail, utilise l'outil open_pull_request de MoonAgentic : il commite, pousse sur cette branche avec la connexion GitHub de l'application, et la PR se met à jour. N'ouvre pas d'autre pull request.`;

/**
 * What a project thread's agent is told when it starts: the plan at the top of its thread is
 * its to keep.
 */
export const PLAN_HINT =
  "Tiens le plan de ton travail avec l'outil update_plan de MoonAgentic : il s'affiche en haut du fil. Donne-le dès le début, en 3 à 7 étapes courtes en français, puis rappelle-le chaque fois qu'une étape commence ou se termine.";

/** What an agent is told when the message is images alone: it needs some words to answer. */
const IMAGES_ONLY = "(Message sans texte : regarde l'image jointe.)";

const toolContent = (content: acp.ToolCallContent[] | null | undefined): ToolContent[] =>
  (content ?? []).flatMap((c): ToolContent[] => {
    if (c.type === "diff")
      return [{ type: "diff", path: c.path, oldText: c.oldText ?? null, newText: c.newText }];
    if (c.type === "content" && c.content.type === "text")
      return [{ type: "text", text: c.content.text }];
    return [];
  });

/** How long an agent may take to stop after « Arrêter » before its process is killed. */
const FORCE_STOP_MS = 10_000;
/** How long a coordinator being restarted has to end its turn before its agent is stopped. */
const RESTART_WAIT_MS = 5_000;

/** A route as the app sends it: an agent, and its model and settings when given. */
const memberOf = (picked: {
  agentId: string;
  model?: string | undefined;
  settings?: Record<string, string> | undefined;
}): AgentChoice => ({
  agentId: picked.agentId,
  ...(picked.model ? { model: picked.model } : {}),
  ...(picked.settings && Object.keys(picked.settings).length ? { settings: picked.settings } : {}),
});
/** How long an agent may take to open its session before the turn gives up. */
const START_TIMEOUT_MS = 120_000;

const ONLY_ON_COMPUTER = "Seul l'ordinateur où tourne MoonAgentic peut faire ça.";
/** Lock code creation, change, and reset are reserved to the computer running MoonAgentic. */
const COMPUTER_ONLY_MESSAGES = new Set<ClientMessage["type"]>(["lock.setPin", "lock.reset"]);

export interface HubOptions {
  /** MoonAgentic's own private data folder (`~/.moonagentic`), refused as a project path. */
  dataDir?: string;
  /** Where threads with their own branch get their worktree. */
  worktreesDir: string;
  /** How Web Push messages are sent; to push services over the network when not given. */
  pushSend?: PushSend;
  /** How Discord webhook messages are sent; to Discord over the network when not given. */
  webhookSend?: WebhookSend;
  /** How Hermes's own commands run; the `hermes` installed on this computer when not given. */
  hermesRunner?: HermesRunner;
  /** How often Hermes's gateway is looked at and started again; 0 for only when asked. */
  hermesGatewayMs?: number;
  /** How often `ask_coordinator` checks whether the coordinator finished (default 1000 ms). */
  hermesPollMs?: number;
  /** How often the bots' routines are looked at for what they wrote; 0 for never. */
  botsPollMs?: number;
  homeDir?: string;
  /** How a repository of skills is cloned; a shallow git clone when not given. */
  cloneSkills?: (url: string, dest: string, ref?: string) => Promise<void>;
  /** The environment skills folders are read from (`HERMES_HOME`); the process's own if not given. */
  skillsEnv?: NodeJS.ProcessEnv;
  /** The commit a skills repository's branch points at on GitHub; `git ls-remote` if not given. */
  skillsRemoteCommit?: (repo: string, ref?: string) => Promise<string | undefined>;
  idleMs?: number;
  maxLiveAgents?: number;
  /** Where pull requests are read and merged; the user's own `gh` unless given. */
  pullRequests?: () => PullRequests | undefined | Promise<PullRequests | undefined>;
  /** Resolves a folder's GitHub `owner/name`; `githubRemote` unless given. */
  resolveGithubRemote?: (dir: string) => Promise<string | undefined>;
  /** How often known pull requests are asked about again; 0 for never. */
  prWatchMs?: number;
  /** How often quiet open pull requests are polled when no client is connected. */
  prIdleWatchMs?: number;
  /** How long a project's resolved GitHub `owner/name` is cached before re-checking git remotes. */
  remoteCacheMs?: number;
  /** How long an agent may take to stop after « Arrêter » before it is killed. */
  forceStopMs?: number;
  /** How long a thread a coordinator opened waits on the user before its coordinator hears of it. */
  waitNoticeMs?: number;
  /** How each agent's subscription quotas are read; none are read when left out. */
  quotaReaders?: Record<string, QuotaReader>;
  /** How often every quota is read again; 0 for only when asked or after a turn. */
  quotaEveryMs?: number;
  /** How often threads waiting on a quota, or on a fallback model, look whether it is back. */
  quotaTickMs?: number;
  /** Where the images sent with messages are kept; beside the worktrees unless given. */
  attachmentsDir?: string;
  /** Where the artifacts agents publish are kept; beside the worktrees unless given. */
  artifactsDir?: string;
  /** The desktop app's channel, when it started this server. */
  shell?: ShellChannel;
  /** The clone this server runs from, looked at for newer commits on `main`. */
  appGit?: GitSource;
  /** Where the database is copied before an update; beside the worktrees unless given. */
  backupsDir?: string;
  /** How often a write is tried again while the database refuses them. */
  storageRetryMs?: number;
}

/** The setting that lists the projects kept at the top. */
const PINNED_PROJECTS = "pinnedProjects";
/** The projects the user put away. */
const ARCHIVED_PROJECTS = "archivedProjects";
/** The user's defaults for a new thread, the same on every device. */
const DEFAULTS = "defaults";
/** Each project's icon and tint, as set in its settings. */
const PROJECT_LOOKS = "projectLooks";
type ProjectLook = Pick<Project, "icon" | "color">;
/** The reviews of each pull request the user marked « Réglé », by the pull request's address. */
const SETTLED_REVIEWS = "settledReviews";
/** The projects that keep a thread's branch once its pull request is merged. */
const KEEP_MERGED_BRANCHES = "keepMergedBranches";
/** The projects whose folder is not brought up to GitHub's copy by itself. */
const NO_AUTO_PULL = "noAutoPull";
/** The projects put on hold from their settings. */
const PAUSED_PROJECTS = "pausedProjects";
/** Each project's rules for a quota that runs out, by project id. */
const PROJECT_QUOTA = "projectQuotaRules";
/** How often threads waiting on a quota look whether it is back, unless told otherwise. */
const QUOTA_TICK_MS = 60_000;

/** The level a coordinator starts on, as agents name it. */
const LOW_EFFORT = /^(low|bas)$/i;

/**
 * A permission asked for one of MoonAgentic's own tools, as agents name the tools of an MCP
 * server: `mcp__moonagentic__list_threads` for Claude Code, `mcp_moonagentic_list_threads`
 * for Antigravity, which says it only in the call's title ("Run mcp_moonagentic_…").
 */
const OWN_TOOL = new RegExp(
  `^(?:Run )?mcp_{1,2}moonagentic_{1,2}(?:${COORDINATOR_TOOLS.map((t) => t.name).join("|")})$`,
);
const OWN_THREAD_TOOL = new RegExp(
  `^(?:Run )?mcp_{1,2}moonagentic_{1,2}(?:${THREAD_TOOLS.map((t) => t.name).join("|")})$`,
);

/** A known, open pull request is asked about again this often while a screen is connected. */
const PR_WATCH_MS = 60_000;
/** Quiet open pull requests (no active prWatch or pending checks) poll slower with no clients. */
const PR_IDLE_WATCH_MS = 5 * 60_000;
/** How long each project's GitHub remote (`owner/name`) is cached before re-reading git config. */
const REMOTE_CACHE_MS = 10 * 60_000;

/**
 * What changes whenever a repository's remotes do: its own `config`, as a date and a size.
 * Nothing for a folder that does not hold that file itself, like a worktree.
 */
function remotesConfig(dir: string | undefined): string | undefined {
  if (!dir) return undefined;
  try {
    const config = statSync(path.join(dir, ".git", "config"));
    return `${config.mtimeMs}:${config.size}`;
  } catch {
    return undefined;
  }
}
/** Pull requests turned green at once before the coordinator's conversation says so. */
const GREEN_AT_ONCE = 2;
/** The setting that keeps the mascot of each role the user changed. */
const ROLE_MASCOTS = "roleMascots";
/** Whether artifact pages may load the known libraries and fonts; on unless turned off. */
const ARTIFACT_LIBRARIES = "artifactLibraries";
/** The files of threads' branches deleted from « Artefacts », with when. */
const HIDDEN_ARTIFACTS = "artifactsHidden";
const MAX_HIDDEN_ARTIFACTS = 2000;
/** Characters kept of what an agent last said, for lists of threads. */
const SUMMARY_LIMIT = 160;

/** The first lines of a reply as one short line, without Markdown marks. */
export function summaryOf(reply: string, limit = SUMMARY_LIMIT): string {
  const flat = reply
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/[*`#>]+/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1).trimEnd()}…` : flat;
}

/**
 * What a reply says in plain sentences, before its first table, list or block of code: the
 * rest is the report, which reads well only drawn as it was written. Titles and labels alone
 * on their line (« **Fait** ») say what a part is about, not the result, and are left out.
 * A reply that is only a list gives its first item.
 */
function proseOf(reply: string): string {
  const blocks = reply
    .replace(/```[\s\S]*?(```|$)/g, "\n\n")
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .split("\n")
        .filter(
          (line) =>
            !/^\s{0,3}#{1,6}\s/.test(line) &&
            !/^\s*\|/.test(line) &&
            !/^\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line) &&
            !/^\s*(\*\*|__)[^*_]+(\*\*|__)\s*:?\s*$/.test(line),
        )
        .join("\n")
        .trim(),
    )
    .filter(Boolean);
  const item = /^\s*(?:[-*+]|\d+[.)])\s+/;
  const prose: string[] = [];
  for (const block of blocks) {
    if (item.test(block)) {
      if (!prose.length) prose.push(block.split("\n")[0]!.replace(item, ""));
      break;
    }
    prose.push(block);
  }
  return prose.join("\n\n");
}

/** A reply's first sentences, as one short line: a thread's result read at a glance. */
export function leadOf(reply: string, sentences = 2, limit = SUMMARY_LIMIT): string {
  const flat = summaryOf(proseOf(reply), Number.MAX_SAFE_INTEGER);
  const parts = flat.split(/(?<=[.!?…])\s+(?=[A-ZÀ-ÖØ-Þ«"(0-9])/);
  return summaryOf(parts.slice(0, sentences).join(" "), limit);
}

/**
 * What a finished thread's result says first: its first sentences, or, when its answer is
 * only a table, code or titles, that the report holds it all, so the result is still told.
 */
export function resultLead(reply: string): string {
  return (
    leadOf(reply, 2, RESULT_LIMIT) || (reply.trim() ? "Terminé : tout est dans le rapport." : "")
  );
}

const settingValues = (settings: AgentSetting[]) =>
  settings.length ? Object.fromEntries(settings.map((s) => [s.id, s.current])) : undefined;

/** Keeps a message's checkpoint from git's garbage collection, out of sight of branches. */
const checkpointRef = (threadId: string, itemId: string) =>
  `refs/moonagentic/${threadId}/${itemId.replace(/^user:/, "")}`;
/** Keeps the files of an archived thread, uncommitted ones included, until it comes back. */
const archiveRef = (threadId: string) => `refs/moonagentic/${threadId}/archive`;
/** Keeps the files a conversation found in the project it moved into, to go back to. */
const movedRef = (threadId: string) => `refs/moonagentic/${threadId}/moved`;
/** Where the files a step back takes away are kept, one ref for each step back. */
const undoneRef = (threadId: string, at: number) => `refs/moonagentic/${threadId}/undone-${at}`;

/** How a folder's name compares on this system: Windows does not tell `A` from `a`. */
const folderKey = (name: string) => (process.platform === "win32" ? name.toLowerCase() : name);

/**
 * `find` asked once for each folder: many threads, and few ways their folders' place was
 * ever written, so the disk is looked at a few times, not once a thread.
 */
function onceEach(find: (folder: string) => string): (folder: string) => string {
  const known = new Map<string, string>();
  return (folder) => {
    let found = known.get(folder);
    if (found === undefined) known.set(folder, (found = find(folder)));
    return found;
  };
}

/** The folder the agent works in: the worktree, or the project's folder inside it. */
const workFolder = (workspace: Workspace) =>
  workspace.subdir ? path.join(workspace.path, workspace.subdir) : workspace.path;

/**
 * What a coordinator may do on its own when granted full access: only strictly read-only
 * inspection (`read`, `search`, `think`), plus a command (`execute`) that `readOnlyCall`
 * proves only reads. Every other command, file edits, network fetches and unknown or
 * unspecified (`other`) tools wait on the user.
 */
export const COORDINATOR_ALLOWED = new Set(["read", "search", "think"]);
/**
 * What a review's reviewer may do on its own in full access: read-only inspection plus a shell
 * command (`execute`) that `readOnlyCall` proves only reads, since agents such as Codex
 * inspect files and git diffs via the shell. Every other command, file edits, deletes, moves,
 * network fetches and unknown (`other`) tools still wait on the user.
 */
export const REVIEWER_ALLOWED = new Set(["read", "search", "think", "execute"]);

const REVIEW_AT_WORK = "Cette revue est en cours : arrête-la d'abord.";

/** A step back under way, kept until it is done so a stop in the middle is finished later. */
type PendingRestore = { itemId: string; tree: string };

/** Owns threads and their agent sessions, and keeps every connected client in sync. */
/**
 * How long closing waits in all, within the 15 s the server gives itself to stop
 * (server.ts): what is left after it is cut short.
 */
const CLOSE_LIMIT_MS = 11_000;
/** How often the worktrees no thread holds any more are looked for. */
const SWEEP_EVERY_MS = 24 * 60 * 60_000;

/** Resolves once `work` settles, or after `ms` at most; a failure of `work` is not passed on. */
function within(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, ms));
    timer.unref();
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    work.then(done, done);
  });
}

/** How many of a deleted thread's messages go at once, between two answers to screens. */
const DELETE_BATCH = 250;
/** Lets what waits on the server run (a screen's message, a timer) before going on. */
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** How many of the user's last actions are known by their id, for one sent again. */
const MAX_SENDS_KEPT = 5000;
/**
 * The id of the user's message a screen sent with `sendId`, per device as `sends` is: found
 * again after a restart. What follows `user:` names its checkpoint's git ref (`checkpointRef`),
 * so it holds no `:`: a device's id and a `sendId` are letters, digits, `_` and `-`.
 */
const sentItemId = (client: Client, sendId: string) =>
  `user:sent-${client.deviceId ?? "owner"}-${sendId}`;

export class Hub {
  private readonly store: Store;
  private readonly agents: Agents;
  private readonly clients = new Set<Client>();
  /** The agents running for threads. */
  private readonly pool: AgentPool;
  private readonly turns = new Map<string, Promise<void>>();
  /** Threads whose running turn the user asked to stop. */
  private readonly cancelled = new Set<string>();
  /** Threads whose turn was stopped so that a message that waits goes at once. */
  private readonly sendAfterStop = new Set<string>();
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
  private readonly pendingPermissions = new Map<
    string,
    {
      threadId: string;
      resolve: (r: acp.RequestPermissionResponse) => void;
      /** « Autoriser pour ce fil »: what it remembers, and the agent's own option it answers. */
      grant?: { key: string; optionId: string };
      /** The agent's own request, weighed again when the thread's access changes. */
      asked?: { request: acp.RequestPermissionRequest; folder?: string };
    }
  >();
  /**
   * The green pull requests already told to each coordinator, as `thread url`. Read back from
   * its conversation the first time: a server started again tells none of them twice.
   */
  private readonly greenTold = new Map<string, Set<string>>();
  /** What « Autoriser pour ce fil » allowed, by thread: similar calls then pass without asking. */
  private readonly threadGrants = new Map<string, Set<string>>();
  /**
   * Questions an agent holds its turn on, by item: each also waits in `pendingPermissions`,
   * so whatever cancels a permission request (a stop, the agent ending) cancels it too.
   */
  /** What the user said with a refusal, by thread: their next message, once the turn is over. */
  private readonly followUps = new Map<string, string>();
  /** Threads whose turn fixes their pull request: their branch is pushed once it ends. */
  private readonly prFixing = new Set<string>();
  /** Expected head SHA reported by GitHub when a thread takes over an existing pull request. */
  private readonly takenPrHeads = new Map<string, string>();
  /** Archived threads currently restoring their workspace to come back out of the archive. */
  private readonly unarchiving = new Set<string>();
  private readonly pendingForms = new Map<
    string,
    { form: FormQuestions; answer: (r: acp.CreateElicitationResponse) => void }
  >();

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
  /** Réglages › Mémoire: the shared memories, and what MoonAgentic sees of their notes. */
  readonly memory: MemoryBook;
  /** The permission requests asking to write a project's shared memory, by item id. */
  private readonly memoryAsks = new Map<
    string,
    { threadId: string; text: string; replace: boolean; at: number }
  >();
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
  /** Whether each project's folder is in a git repository, checked once. */
  private readonly gitProjects = new Map<string, boolean>();
  /** Each project's resolved GitHub `owner/name`, cached with a TTL to avoid repeated `git` spawns. */
  private readonly githubRemotes = new Map<
    string,
    { repo: string | undefined; at: number; config: string | undefined }
  >();
  /** Numbers each question put to GitHub about a pull request, in the order they are asked. */
  private prAsked = 0;
  /** The question whose answer each thread last kept: an answer asked before it is dropped. */
  private readonly prKept = new Map<string, number>();
  /** When quiet open PRs were last polled while no client was connected. */
  private lastIdlePrWatchAt = 0;
  /** Projects being removed, which take no new thread meanwhile. */
  private readonly removingProjects = new Set<string>();
  /** Threads whose items are being deleted in batches: exports/pages fail instead of returning a half-deleted timeline. */
  private readonly deletingThreads = new Set<string>();
  /** Temporary `.removing-*` worktree folders currently being deleted in the background. */
  private readonly deletingWorktrees = new Set<string>();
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
  /** True while known pull requests are being asked about, so rounds never pile up. */
  private watching = false;
  private readonly prTimer: NodeJS.Timeout | undefined;
  private sweepTimer: NodeJS.Timeout | undefined;
  private quotaTimer: NodeJS.Timeout | undefined;
  /** Threads that wait on a quota or run on a fallback: the only ones the tick looks at. */
  private readonly quotaThreads = new Set<string>();
  /** When a thread whose quota gives no reset time is tried again, by thread id. */
  private readonly quotaRetryAt = new Map<string, number>();
  /** Threads the tick is putting back or starting again right now. */
  private readonly quotaActing = new Set<string>();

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
        [...this.pendingPermissions.values()].some((p) => p.threadId === id),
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
    if (watchMs > 0) {
      this.prTimer = setInterval(() => void this.watchPullRequests({ scheduled: true }), watchMs);
      this.prTimer.unref();
    }
    this.catalog = new AgentCatalog(store, agents, (m) => this.broadcast(m), this.homeDir);
    this.push = new Push(store, {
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
      setReview: (id, prReview) => this.updateThread(id, { prReview }),
      lastReply: (id) => this.lastReply(id),
    });
    this.coordinators = new Coordinators(store, {
      catalog: this.catalog,
      broadcast: (m) => this.broadcast(m),
      checkAgent: (id) => void this.agents.launch(id),
      removing: (id) => this.removingProjects.has(id),
      outsideProjects: (id) => this.isDiscussions(id),
      running: (id) => this.turns.has(id),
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
      openPullRequest: (threadId, input, signal) =>
        this.openPullRequestForAgent(threadId, input, signal),
      listIssues: (threadId, query) => this.listIssuesForAgent(threadId, query),
      openIssue: (threadId, input, signal) => this.openIssueForAgent(threadId, input, signal),
      botMode: (threadId) => this.bots.bridgeMode(threadId),
      botTool: (threadId, tool, input) => this.bots.tool(threadId, tool, input),
    });
    store.recoverAfterRestart();
    store.forgetRemoved();
    // The missions between bots those turns were: their cards stop saying they run.
    this.bots.recover();
    // The turns the stop cut short are errors now, said by no broadcast: seen as at work, the
    // next change of their thread would tell the phone of an error at each restart.
    const recoveredThreads = store.listThreads();
    this.push.know(recoveredThreads);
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
    this.recovered = this.finishRestores();
    void this.recovered.then(() => {
      if (this.closed) return;
      this.startQuotaTick(options.quotaTickMs ?? QUOTA_TICK_MS);
      // Threads left in line when the server stopped start once places are free: until
      // now, only the end of another turn of their coordinator made them move.
      for (const t of this.store.listThreads()) {
        if (t.kind === "coordinator" && !t.archived) this.coordinators.drainLine(t.id);
      }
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
      return inside && !inside.startsWith("..") && !path.isAbsolute(inside)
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
      if (shown && !this.heldBack(client, shown)) send(shown);
    };
    this.clients.add(client);
    this.quotas.onClientConnect();
    this.app.onClientConnect();
    // Sent at each connection, a phone's return to the screen included: each list of `/`
    // commands goes once, not once per thread.
    client.send({ type: "snapshot", snapshot: packSnapshot(this.snapshot(!!client.deviceId)) });
    return () => this.clients.delete(client);
  }

  snapshot(pairedDevice = false): Snapshot {
    const mcpSecretsError = this.catalog.mcpSecretsError();
    const defaults = this.store.getSetting<Defaults | null>(DEFAULTS, null, "object");
    const bots = this.bots.list();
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
      threads: this.store.listThreads().map((t) => this.asEnded(t)),
      quotas: this.quotas.list(),
      ...(this.locks.hasPin() ? { lockPin: true } : {}),
      ...(pairedDevice ? { pairedDevice: true } : {}),
      ...(defaults ? { defaults } : {}),
      roleMascots: this.store.getSetting<RoleMascots>(ROLE_MASCOTS, {}, "object"),
      artifactLibraries: this.artifactLibraries(),
      notifications: this.push.settings(),
      app: this.app.info(),
      ...(this.storageDown ? { storageError: this.storageNotice()! } : {}),
      ...(bots.length ? { bots } : {}),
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

  /**
   * What a window may see of a message while projects are locked: nothing of a locked
   * project's threads, timelines, requests, files or search hits. Null when
   * nothing of it is left.
   */
  private shown(message: ServerMessage): ServerMessage | null {
    if (!this.locks.any()) return message;
    const locked = (projectId: string) => this.locks.isLocked(projectId);
    const free = (threadId: string) => !this.lockedThread(threadId);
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
          },
        };
      }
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
        const projectId = message.started?.projectId ?? this.skillRuns.projectIdOf(message.runId);
        return projectId && locked(projectId) ? null : message;
      }
      case "hermes": {
        // Its last actions name their project and, often, a thread's title.
        const projects = this.store.listProjects();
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
        const review = message.memory.review.filter(
          (r) => !locked(r.projectId) && free(r.threadId),
        );
        const scopes = message.memory.scopes.filter((s) => s.id === MEMORY_GLOBAL || !locked(s.id));
        return { ...message, memory: { groups, review, scopes } };
      }
      case "usage": {
        const hidden = this.locks.lockedProjects();
        if (!hidden.length) return message;
        const rows = message.rows.filter((r) => !locked(r.projectId) && free(r.threadId));
        const first = this.store.firstUsageAt(hidden);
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
    return this.projectsNamed(message).filter((p): p is string => !!p);
  }

  /**
   * Refuses whatever touches a locked project, but the code that opens it. True when the
   * message is to be left without a word: a window opening again, after a reconnection, a
   * thread it showed before the lock.
   */
  private refuseLocked(message: ClientMessage): boolean {
    if (!this.locks.any() || message.type.startsWith("lock.")) return false;
    if (message.type === "ping" || message.type === "thread.leave") return false;
    if (message.type === "thread.open") return this.lockedThread(message.threadId);
    const lockedError = () => {
      throw new Error(LOCKED_PROJECT);
    };
    if (message.type === "mcp.add") {
      if (message.server.projectIds?.some((p) => this.locks.isLocked(p))) lockedError();
      return false;
    }
    if (message.type === "mcp.setScope") {
      const current = this.catalog.mcpServerInfos().find((s) => s.id === message.id);
      if (!current) return false;
      const locked = this.locks.lockedProjects();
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
      const current = this.catalog.mcpServerInfos().find((s) => s.id === message.id);
      if (current?.projectIds?.some((p) => this.locks.isLocked(p))) lockedError();
      return false;
    }
    if (this.projectsNamed(message).some((p) => this.locks.isLocked(p))) lockedError();
    return false;
  }

  /** The projects a message names at its top level: by id, by thread or by skill run. */
  private projectsNamed(message: ClientMessage): (string | undefined)[] {
    const projects: (string | undefined)[] = [];
    if ("projectId" in message && typeof message.projectId === "string") {
      projects.push(message.projectId);
    }
    if ("threadId" in message && typeof message.threadId === "string") {
      projects.push(this.store.projectOfThread(message.threadId));
    }
    if ("runId" in message && typeof message.runId === "string") {
      projects.push(this.skillRuns.projectIdOf(message.runId));
    }
    if (message.type === "skills.move" && message.to) {
      projects.push(message.to);
    }
    if (message.type === "mcp.add" && message.server.projectIds) {
      projects.push(...message.server.projectIds);
    }
    if (message.type === "mcp.tools") {
      const server = this.catalog.mcpServerInfos().find((s) => s.id === message.id);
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
    return projects;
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
    return !!this.store.getItem(message.threadId, sentItemId(client, message.sendId));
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
      if (answering?.locked()) throw new Error(LOCKED_PROJECT, { cause: error });
      if (!said) throw error;
      throw new Error(`${refused} : rien n'a été enregistré.`, { cause: error });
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
    const sent = this.sendKey(client, message);
    if (sent && this.alreadySent(sent.actor, sent.key)) return;
    if (sent) this.rememberSend(sent.actor, sent.key);
    if (sent && this.doneBefore(client, message)) return;
    try {
      await this.runMessage(client, message);
    } catch (error) {
      if (sent) this.sends.get(sent.actor)?.delete(sent.key);
      throw error;
    }
  }

  private async runMessage(client: Client, message: ClientMessage): Promise<void> {
    switch (message.type) {
      case "ping":
        client.send({ type: "pong" });
        return;
      case "project.create": {
        const id = this.createProject(message.name, message.path);
        client.send({ type: "created", requestId: message.requestId, id });
        return;
      }
      case "project.discussions": {
        const id = this.discussionsProject();
        client.send({ type: "created", requestId: message.requestId, id });
        return;
      }
      case "project.clone": {
        // A project already cloned from this repository opens instead of a second copy.
        const wanted = parseGithubRepo(message.repo);
        const twin =
          wanted &&
          (await findClones([], this.store.listProjects())).find(
            (c) => c.repo?.toLowerCase() === `${wanted.owner}/${wanted.name}`.toLowerCase(),
          );
        if (twin?.projectId) {
          if (this.locks.isLocked(twin.projectId)) {
            throw new Error("Ce projet est verrouillé : saisis le code pour l'ouvrir.");
          }
          client.send({ type: "created", requestId: message.requestId, id: twin.projectId });
          return;
        }
        const folderName = message.name?.trim() || wanted?.name || "";
        if (folderName && !/[\\/]/.test(folderName) && folderName !== "." && folderName !== "..") {
          const parent = path.resolve(message.parent.replace(/^~(?=$|[\\/])/, os.homedir()));
          this.assertProjectPathAllowed(path.join(parent, folderName));
        }
        const { dest, name, existing } = await cloneGithubRepo(message);
        const known = existing
          ? this.store.listProjects().find((p) => {
              try {
                return samePath(p.path, dest);
              } catch {
                return false; // a project whose folder is gone
              }
            })
          : undefined;
        if (known && this.locks.isLocked(known.id)) {
          throw new Error("Ce projet est verrouillé : saisis le code pour l'ouvrir.");
        }
        const id = known?.id ?? this.createProject(name, dest);
        client.send({ type: "created", requestId: message.requestId, id });
        return;
      }
      case "quotas.refresh":
        await this.quotas.asked(message.agentId);
        client.send({ type: "done", requestId: message.requestId });
        return;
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
          ...(await this.localClones()),
        });
        return;
      case "workspace.pr":
      case "workspace.mergePr":
      case "github.pr": {
        // Whoever asked waits for this reply, so a failure is sent to it rather than thrown.
        const asked =
          message.type === "workspace.pr"
            ? this.pullRequest(message.threadId)
            : message.type === "workspace.mergePr"
              ? this.mergePullRequest(message.threadId, message.number, message.head)
              : this.pullRequestAt(message.url);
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
        const reply = await this.pullRequestRemarks(message.threadId).then(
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
        const reply = await this.settleRemark(message.threadId, message.id).then(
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
        await this.sendRemarks(message.threadId, message.ids);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "github.repos":
        client.send({
          type: "githubRepos",
          requestId: message.requestId,
          repos: await githubRepos(),
        });
        return;
      case "thread.create": {
        const { pullRequest: ref, ...rest } = message;
        const pullRequest = ref
          ? await this.pullRequestToTakeOver(message.projectId, ref)
          : undefined;
        // Re-check after awaiting GitHub: the server may have closed or the project been
        // locked or removed while the PR lookup was in flight.
        if (this.closed) throw new Error("MoonAgentic s'arrête.");
        if (this.locks.isLocked(message.projectId)) {
          throw new Error("Ce projet est verrouillé : saisis le code pour l'ouvrir.");
        }
        if (this.removingProjects.has(message.projectId)) {
          throw new Error("Projet introuvable.");
        }
        const id = this.createThread({ ...rest, ...(pullRequest ? { pullRequest } : {}) });
        watch(client, id);
        client.send({ type: "created", requestId: message.requestId, id });
        client.send(this.opening(id));
        return;
      }
      case "thread.leave":
        client.openThreadIds?.delete(message.threadId);
        return;
      case "thread.setUnread":
        this.requireThread(message.threadId);
        this.updateThread(message.threadId, { unread: message.unread });
        return;
      case "project.markRead":
        for (const t of this.store.listThreads()) {
          if (t.projectId === message.projectId && !t.bot && t.unread) {
            this.updateThread(t.id, { unread: false });
          }
        }
        return;
      case "thread.open":
        watch(client, message.threadId);
        // Send the timeline immediately before persisting the unread flag so switching threads
        // renders as fast as possible.
        client.send(
          this.changesSince(message.threadId, message.since) ?? this.opening(message.threadId),
        );
        // Opened: read. A refused note of it does not keep the thread from opening.
        if (this.store.getThread(message.threadId)?.unread) {
          this.wrote(() => this.updateThread(message.threadId, { unread: false }));
        }
        return;
      case "thread.page": {
        const thread = this.requireThread(message.threadId);
        if (this.deletingThreads.has(thread.id) || this.removingProjects.has(thread.projectId)) {
          throw new Error("Ce fil est en cours de suppression.");
        }
        // Bigger pages only for a use that is not shown: an export reads all of a long
        // thread by them, where one answer of all of it held the server for 0.7 s.
        const page = this.store.pageItems(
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
      case "thread.send":
        this.sendByUser(
          message.threadId,
          message.text,
          message.attachments,
          message.sendId && sentItemId(client, message.sendId),
        );
        return;
      case "thread.queue":
        this.queueMessage(message.threadId, message.text);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "thread.queueEdit":
        this.editQueued(message.threadId, message.id, message.text);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "thread.queueSend":
        this.sendQueuedNow(message.threadId, message.id);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "thread.watchPr":
        this.watchPr(message.threadId, message.on);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "coordinator.open": {
        const id = this.openCoordinator(message.projectId, message.agentId, message.model);
        watch(client, id);
        client.send({ type: "created", requestId: message.requestId, id });
        client.send(this.opening(id));
        return;
      }
      case "thread.cancel":
        this.activity.stoppedByUser(message.threadId);
        await this.cancel(message.threadId);
        return;
      case "thread.resume":
        this.resume(message.threadId, message.sendId && sentItemId(client, message.sendId));
        return;
      case "thread.quotaWait":
        await this.waitInsteadOfFallback(message.threadId);
        return;
      case "thread.quotaCancel":
        // For a thread that waits for its quota. One on a fallback model is followed until its
        // own model is back: forgotten here, it would stay on the fallback for good.
        if (this.requireThread(message.threadId).quota?.state === "relief") {
          throw new Error(
            "Ce fil est sur un modèle de secours : « Attendre » le remet sur le sien.",
          );
        }
        this.setThreadQuota(message.threadId, null);
        return;
      case "item.get": {
        this.requireThread(message.threadId);
        const item = this.itemOf(message.threadId, message.itemId);
        if (!item) throw new Error("Cet élément n'est plus dans le fil.");
        client.send({
          type: "fullItem",
          requestId: message.requestId,
          threadId: message.threadId,
          item,
        });
        return;
      }
      case "thread.restore":
        await this.restore(message.threadId, message.itemId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "thread.switchAgent":
        await this.switchAgent(message.threadId, message.agentId);
        this.coordinators.keepChoice(message.threadId);
        // The user's own choice: no fallback to come back from.
        this.dropRelief(message.threadId);
        return;
      case "thread.setPermissionMode":
        this.setPermissionMode(message.threadId, message.permissionMode);
        return;
      case "thread.setModel":
        await this.setModel(message.threadId, message.model);
        this.coordinators.keepChoice(message.threadId);
        this.dropRelief(message.threadId);
        return;
      case "thread.setSetting":
        await this.setSetting(message.threadId, message.settingId, message.value);
        return;
      case "thread.setArchived":
        this.activity.archivedBy(message.threadId, "toi");
        try {
          await this.setArchived(message.threadId, message.archived);
        } finally {
          this.activity.clearArchiver(message.threadId);
        }
        // Resolved after its pull request was merged: its branch has no more use.
        if (message.archived) await this.deleteMergedBranch(message.threadId);
        return;
      case "thread.delete":
        await this.deleteThread(message.threadId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "project.rename": {
        if (!this.store.getProject(message.projectId)) throw new Error("Ce projet n'existe plus.");
        this.store.renameProject(message.projectId, message.name);
        const project = this.store.getProject(message.projectId)!;
        this.broadcast({ type: "project", project: this.withGit(project) });
        return;
      }
      case "project.setPinned": {
        const project = this.store.getProject(message.projectId);
        if (!project) throw new Error("Ce projet n'existe plus.");
        const others = this.store
          .getSetting<string[]>(PINNED_PROJECTS, [])
          // Projects removed since are dropped on the way.
          .filter((p) => p !== project.id && this.store.getProject(p));
        this.store.setSetting(PINNED_PROJECTS, message.pinned ? [...others, project.id] : others);
        this.broadcast({ type: "project", project: this.withGit(project) });
        return;
      }
      case "project.setArchived": {
        const project = this.store.getProject(message.projectId);
        if (!project) throw new Error("Ce projet n'existe plus.");
        if (this.isDiscussions(project.id)) throw new Error("Discussions ne s'archive pas.");
        const others = this.store
          .getSetting<string[]>(ARCHIVED_PROJECTS, [])
          .filter((p) => p !== project.id && this.store.getProject(p));
        this.store.setSetting(
          ARCHIVED_PROJECTS,
          message.archived ? [...others, project.id] : others,
        );
        this.broadcast({ type: "project", project: this.withGit(project) });
        return;
      }
      case "defaults.set": {
        const current = this.store.getSetting<Defaults | null>(DEFAULTS, null, "object");
        const defaults: Defaults = {
          permissionMode: message.permissionMode ?? current?.permissionMode ?? "supervised",
          isolated: message.isolated ?? current?.isolated ?? true,
        };
        this.store.setSetting(DEFAULTS, defaults);
        this.broadcast({ type: "defaults", defaults });
        return;
      }
      case "roleMascots.set": {
        const current = this.store.getSetting<RoleMascots>(ROLE_MASCOTS, {}, "object");
        const { [message.job]: _old, ...rest } = current;
        const mascots: RoleMascots = message.look ? { ...rest, [message.job]: message.look } : rest;
        this.store.setSetting(ROLE_MASCOTS, mascots);
        this.broadcast({ type: "roleMascots", mascots });
        return;
      }
      case "project.setDeleteMerged": {
        const project = this.store.getProject(message.projectId);
        if (!project) throw new Error("Ce projet n'existe plus.");
        const others = this.store
          .getSetting<string[]>(KEEP_MERGED_BRANCHES, [])
          .filter((p) => p !== project.id && this.store.getProject(p));
        this.store.setSetting(KEEP_MERGED_BRANCHES, message.on ? others : [...others, project.id]);
        this.broadcast({ type: "project", project: this.withGit(project) });
        return;
      }
      case "project.setAutoPull": {
        const project = this.store.getProject(message.projectId);
        if (!project) throw new Error("Ce projet n'existe plus.");
        const others = this.store
          .getSetting<string[]>(NO_AUTO_PULL, [])
          .filter((p) => p !== project.id && this.store.getProject(p));
        this.store.setSetting(NO_AUTO_PULL, message.on ? others : [...others, project.id]);
        this.broadcast({ type: "project", project: this.withGit(project) });
        return;
      }
      case "project.setPaused": {
        const project = this.store.getProject(message.projectId);
        if (!project) throw new Error("Ce projet n'existe plus.");
        await this.setPaused(project, message.paused);
        return;
      }
      case "project.setQuotaRules": {
        const project = this.store.getProject(message.projectId);
        if (!project) throw new Error("Ce projet n'existe plus.");
        const all = Object.fromEntries(
          Object.entries(
            this.store.getSetting<Record<string, ProjectQuotaRules>>(PROJECT_QUOTA, {}),
          )
            // Projects removed since are dropped on the way.
            .filter(([p]) => p !== project.id && this.store.getProject(p)),
        );
        const current = this.quotaRules(project.id) ?? {};
        const next: ProjectQuotaRules = {
          ...current,
          ...(message.resume !== undefined ? { resume: message.resume } : {}),
          ...(message.fallback ? { fallback: message.fallback } : {}),
        };
        this.store.setSetting(PROJECT_QUOTA, { ...all, [project.id]: next });
        this.broadcast({ type: "project", project: this.withGit(project) });
        return;
      }
      case "project.setLook": {
        const project = this.store.getProject(message.projectId);
        if (!project) throw new Error("Ce projet n'existe plus.");
        const looks = Object.fromEntries(
          Object.entries(this.store.getSetting<Record<string, ProjectLook>>(PROJECT_LOOKS, {}))
            // Projects removed since are dropped on the way.
            .filter(([p]) => p !== project.id && this.store.getProject(p)),
        );
        const look: ProjectLook = {
          ...(message.icon ? { icon: message.icon } : {}),
          ...(message.color ? { color: message.color } : {}),
        };
        this.store.setSetting(
          PROJECT_LOOKS,
          look.icon || look.color ? { ...looks, [project.id]: look } : looks,
        );
        this.broadcast({ type: "project", project: this.withGit(project) });
        return;
      }
      case "memory.list":
      case "memory.remember":
      case "memory.forget":
      case "memory.move": {
        const ctx = this.memoryContext();
        switch (message.type) {
          case "memory.remember":
            if (!this.memory.knownScope(message.scope, ctx)) throw new Error("Projet introuvable.");
            this.memory.remember(message.scope, message.text);
            break;
          case "memory.forget":
            await this.memory.forgetEntry(message.entryId, ctx);
            break;
          case "memory.move":
            this.memory.moveEntry(message.entryId, message.scope, ctx);
            break;
        }
        client.send({
          type: "memory",
          requestId: message.requestId,
          memory: await this.memory.overview(ctx),
        });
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
        const project = this.store.getProject(message.projectId);
        if (!project) throw new Error("Ce projet n'existe plus.");
        if (this.locks.isLocked(project.id)) {
          throw new Error("Ce projet est verrouillé : saisis le code pour l'ouvrir.");
        }
        const dir = project.path;
        switch (message.type) {
          case "project.saveRules":
            saveRules(dir, message.text);
            break;
          case "project.saveMemory": {
            const before = this.memory.text(project.id);
            const saved = this.store.setProjectMemory(project.id, message.text);
            this.memory.written(project.id, before, saved.text, { by: "user" });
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
            !!this.withGit(project).git,
            this.store.getProjectMemory(project.id),
          ),
        });
        return;
      }
      case "lock.setPin":
        this.locks.setPin(message.pin, message.current, COMPUTER_ACTOR);
        this.sendSnapshots();
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "lock.project":
        if (!this.store.getProject(message.projectId)) throw new Error("Projet introuvable.");
        this.locks.lock(this.lockedTogether(message.projectId));
        this.sendSnapshots();
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "lock.unlock":
        this.locks.unlock(
          this.lockedTogether(message.projectId),
          message.pin,
          client.deviceId ?? COMPUTER_ACTOR,
        );
        this.sendSnapshots();
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "lock.check":
        this.locks.verify(message.pin, client.deviceId ?? COMPUTER_ACTOR);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "lock.reset":
        this.locks.reset();
        this.sendSnapshots();
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "bots.open":
        this.bots.ensure();
        client.send({ type: "done", requestId: message.requestId });
        // The routines' latest runs come in as the page opens.
        void this.bots.pollRoutines();
        return;
      case "bot.create": {
        const bot = this.bots.create({
          name: message.name,
          shape: message.shape,
          color: message.color,
          template: message.template,
        });
        client.send({ type: "created", requestId: message.requestId, id: bot.id });
        return;
      }
      case "bot.update":
        await this.bots.update(message);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "bot.delete":
        await this.bots.remove(message.botId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "bot.retry":
        await this.bots.retry(message.botId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "bot.routines": {
        try {
          const routines = await this.bots.routines(message.botId);
          client.send({
            type: "botRoutines",
            requestId: message.requestId,
            botId: message.botId,
            routines,
          });
        } catch (error) {
          client.send({
            type: "botRoutines",
            requestId: message.requestId,
            botId: message.botId,
            routines: [],
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
      case "bot.routineActive":
        await this.bots.updateRoutine(
          message.botId,
          message.routineId,
          { active: message.active },
          false,
        );
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "bot.routineDelete":
        await this.bots.deleteRoutine(message.botId, message.routineId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "bot.routineRun":
        await this.bots.runRoutine(message.botId, message.routineId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "bot.files": {
        const { folder, files } = this.bots.files(message.botId);
        client.send({
          type: "botFiles",
          requestId: message.requestId,
          botId: message.botId,
          folder,
          files,
        });
        return;
      }
      case "bot.readFile": {
        const bot = this.bots.get(message.botId);
        if (!bot) throw new Error("Ce bot n'existe plus.");
        const file = this.bots.file(message.botId, message.path);
        const { size } = statSync(file);
        const name = path.basename(file);
        const served = servedType(file);
        if (served) {
          const { ticket } = this.artifactLinks.issueFile(bot.threadId, file, client.deviceId);
          client.send({
            type: "botFile",
            requestId: message.requestId,
            botId: bot.id,
            path: message.path,
            name,
            size,
            url: artifactUrl(ticket, name),
            mime: served,
          });
          return;
        }
        const bytes = size <= BOT_TEXT_MAX ? readFileSync(file) : undefined;
        const text =
          bytes && !bytes.subarray(0, 8000).includes(0) ? bytes.toString("utf8") : undefined;
        client.send({
          type: "botFile",
          requestId: message.requestId,
          botId: bot.id,
          path: message.path,
          name,
          size,
          ...(text !== undefined ? { text } : {}),
        });
        return;
      }
      case "bot.settings":
        client.send({
          type: "botSettings",
          requestId: message.requestId,
          botId: message.botId,
          ...(await this.bots.settings(message.botId)),
        });
        return;
      case "bot.templates":
        client.send({
          type: "botTemplates",
          requestId: message.requestId,
          templates: this.bots.templates(),
        });
        return;
      case "bot.share":
        await this.bots.share(message.botId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "bot.templateDelete":
        this.bots.deleteTemplate(message.templateId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "hermes.get":
        client.send({ type: "hermes", hermes: this.hermes.status() });
        // Its model and its gateway are read from Hermes itself, and sent once known.
        void this.hermes.readModel();
        void this.hermes.watchGateway(true);
        return;
      case "hermes.gateway":
        await this.hermes.watchGateway();
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "hermes.install":
        this.hermes.install();
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "hermes.setModel":
        this.hermes.setModel(message.model);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "hermes.connect":
        this.hermes.connect();
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "hermes.cut":
        this.hermes.cut();
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "hermes.set":
        this.hermes.set(message);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "hermes.test":
        await this.hermes.test();
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "push.state":
        client.send({
          type: "pushState",
          requestId: message.requestId,
          publicKey: this.push.publicKey(),
          subscribed: !!message.endpoint && this.push.subscribed(message.endpoint, client.deviceId),
        });
        return;
      case "app.check":
        this.app.check();
        return;
      case "app.install": {
        const device = client.deviceId
          ? this.store.listDevices().find((d) => d.id === client.deviceId)
          : undefined;
        this.app.requestInstall(
          message.when,
          client.deviceId ? `depuis ${device?.name ?? "un appareil jumelé"}` : "sur cet ordinateur",
        );
        return;
      }
      case "app.cancel":
        this.app.cancel();
        return;
      case "app.settings": {
        const { type: _type, ...patch } = message;
        this.app.setSettings(patch);
        return;
      }
      case "push.subscribe":
        this.push.subscribe(message, client.deviceId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "push.unsubscribe":
        this.push.unsubscribe(message.endpoint, client.deviceId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "artifacts.list":
        client.send({
          type: "artifacts",
          requestId: message.requestId,
          ...(await this.listArtifacts(message.projectId)),
        });
        return;
      case "artifacts.delete":
        await this.deleteArtifacts(message.items);
        client.send({
          type: "artifacts",
          requestId: message.requestId,
          ...(await this.listArtifacts(message.projectId)),
        });
        return;
      case "artifacts.setLibraries":
        this.store.setSetting(ARTIFACT_LIBRARIES, message.on);
        this.broadcast({ type: "artifactLibraries", on: message.on });
        return;
      case "notifications.set":
        this.push.setSettings(message.settings);
        this.broadcast({ type: "notifications", settings: this.push.settings() });
        return;
      case "artifacts.open": {
        if (message.artifactId) {
          const thread = this.requireThread(message.threadId);
          if (this.locks.isLocked(thread.projectId)) throw new Error("Ce projet est verrouillé.");
          const found = await this.published.versionFile(
            thread.id,
            message.artifactId,
            message.version,
          );
          if (!found) throw new Error("Cet artefact n'existe plus.");
          const { ticket, expiresAt } = this.artifactLinks.issuePublished(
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
        const workspace = this.requireLiveThread(message.threadId).workspace;
        if (!(await listedWorktreeFile(workspace, message.path))) {
          throw new Error("Ce fichier n'est plus dans la copie de travail de ce fil.");
        }
        const { ticket, expiresAt } = this.artifactLinks.issue(message.threadId, client.deviceId);
        client.send({
          type: "artifactLink",
          requestId: message.requestId,
          url: artifactUrl(ticket, message.path),
          expiresAt,
        });
        return;
      }
      case "file.open": {
        const thread = this.requireThread(message.threadId);
        // Only a file one of its answers names, or one of its tools says it made: the folders
        // where agents keep what they generate are shared by every project, a locked one's too.
        const draft = this.drafts.get(thread.id)?.item;
        const named =
          (draft?.kind === "agent" && draft.text.includes(message.ref)) ||
          this.store.answerHolds(thread.id, message.ref) ||
          this.store.toolMade(thread.id, message.ref);
        if (!named) throw new Error("Aucune réponse de ce fil ne nomme ce fichier.");
        const folder = this.folderOf(thread.projectId, thread.id);
        const project = this.store.getProject(thread.projectId);
        const roots = [
          folder,
          ...(project ? [project.path] : []),
          ...(thread.workspace?.path ? [thread.workspace.path] : []),
        ];
        const found = await resolveThreadFile(
          message.ref,
          folder,
          roots,
          generatedFolders(this.homeDir),
        );
        if (!found) {
          throw new Error(
            "Ce fichier ne peut pas être ouvert d'ici : il n'existe plus, n'est pas une image, un PDF ou une page, ou n'est pas dans les dossiers de ce fil.",
          );
        }
        const { ticket, expiresAt } = this.artifactLinks.issueFile(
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
          ...(await projectBranches(this.gitProjectPath(message.projectId), this.branchOwners())),
        });
        return;
      case "project.deleteBranches":
        client.send({
          type: "branchesDeleted",
          requestId: message.requestId,
          projectId: message.projectId,
          ...(await deleteMergedBranches(
            this.gitProjectPath(message.projectId),
            this.branchOwners(),
            message.branches,
          )),
        });
        return;
      case "project.remove":
        await this.removeProject(message.projectId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "coordinator.setRoute": {
        const settings = this.coordinators.coordinatorSettings();
        const projectId = message.projectId;
        if (projectId && !this.store.getProject(projectId)) {
          throw new Error("Ce projet n'existe plus.");
        }
        const routes = { ...(projectId ? settings.projectRoutes?.[projectId] : settings.routes) };
        delete routes[message.kind];
        if (message.agentId) {
          // Refused now rather than at the first thread a coordinator opens with it.
          this.agents.launch(message.agentId);
          routes[message.kind] = memberOf({ ...message, agentId: message.agentId });
        }
        if (!projectId) {
          this.coordinators.setCoordinatorSettings({ ...settings, routes });
          return;
        }
        // Projects removed since are dropped on the way.
        const projectRoutes = Object.fromEntries(
          Object.entries(settings.projectRoutes ?? {}).filter(
            ([p]) => p !== projectId && this.store.getProject(p),
          ),
        );
        if (Object.keys(routes).length) projectRoutes[projectId] = routes;
        const { projectRoutes: _was, ...rest } = settings;
        this.coordinators.setCoordinatorSettings(
          Object.keys(projectRoutes).length ? { ...rest, projectRoutes } : rest,
        );
        return;
      }
      case "coordinator.setRole": {
        const settings = this.coordinators.coordinatorSettings();
        const { [message.role]: was, ...others } = settings.roles ?? {};
        const kept: Partial<Record<RoleSlot, AgentChoice | null>> = { ...was };
        delete kept[message.slot];
        if (message.agentId) {
          // Refused now rather than at the first thread that would start with it.
          this.agents.launch(message.agentId);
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
        this.coordinators.setCoordinatorSettings({
          ...rest,
          routes,
          ...(Object.keys(roles).length ? { roles } : {}),
        });
        return;
      }
      case "discussions.setModel": {
        const { loose: _was, ...rest } = this.coordinators.coordinatorSettings();
        const agentId = message.agentId;
        if (agentId) this.agents.launch(agentId);
        this.coordinators.setCoordinatorSettings(
          agentId ? { ...rest, loose: memberOf({ ...message, agentId }) } : rest,
        );
        return;
      }
      case "coordinator.restart":
        await this.restartCoordinator(message.projectId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "coordinator.archive":
        await this.archiveCoordinator(message.projectId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "coordinator.setParallel":
        this.coordinators.setCoordinatorSettings({
          ...this.coordinators.coordinatorSettings(),
          parallel: message.parallel,
        });
        // More places: the threads already in line take them now.
        for (const t of this.store.listThreads()) {
          if (t.kind === "coordinator") this.coordinators.drainLine(t.id);
        }
        return;
      case "server.setMaxTurns":
        this.coordinators.setCoordinatorSettings({
          ...this.coordinators.coordinatorSettings(),
          maxTurns: message.maxTurns,
        });
        // More places: the turns already in line take them now.
        this.admit();
        return;
      case "review.start": {
        const id = this.startPrReview(message);
        this.coordinators.setCoordinatorSettings({
          ...this.coordinators.coordinatorSettings(),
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
        client.send(this.opening(id));
        return;
      }
      case "review.stop":
        await this.reviews.stop(message.threadId);
        return;
      case "review.retry":
        this.reviews.retry(message.threadId, message.index);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "review.restart":
        this.restartPrReview(message.threadId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "thread.setPinned":
        this.requireThread(message.threadId);
        this.updateThread(message.threadId, { pinned: message.pinned });
        return;
      case "thread.move":
        await this.moveThread(message.threadId, message.projectId);
        return;
      case "thread.rename": {
        this.requireThread(message.threadId);
        // One line: a name pasted with its line breaks would break the lists of threads.
        const title = plainLabel(message.title.replace(/\s+/g, " ")).trim();
        if (title) this.updateThread(message.threadId, { title });
        return;
      }
      case "files.search": {
        const dir = this.folderOf(message.projectId, message.threadId);
        const files = searchFiles(await listFiles(dir), message.query, message.limit);
        client.send({ type: "files", requestId: message.requestId, files });
        return;
      }
      case "skills.list":
        client.send(this.skillsReply(message.requestId));
        return;
      case "skills.find": {
        const src = parseSkillSource(message.source);
        if (!src) {
          throw new SkillError(
            "Indique un dépôt GitHub (propriétaire/nom ou son adresse) ou une page skills.sh.",
          );
        }
        const repo = `${src.owner}/${src.name}`;
        const dir = await this.skillRepos.get(repo, src.ref);
        let skills = skillsIn(dir, src.name, src.path ?? "");
        if (src.skill) {
          const one = skills.filter((f) => f.name.toLowerCase() === src.skill!.toLowerCase());
          if (one.length) skills = one;
        }
        if (skills.length === 0) throw new SkillError(`Aucune skill (SKILL.md) dans ${repo}.`);
        client.send({
          type: "skillsFound",
          requestId: message.requestId,
          repo,
          ...(src.ref ? { ref: src.ref } : {}),
          skills,
        });
        return;
      }
      case "skills.install": {
        const place = this.skillPlace(message.projectId);
        const repoName = message.repo.split("/")[1] ?? message.repo;
        const dir = await this.skillRepos.get(message.repo, message.ref);
        const names = installFromRepo(place, dir, repoName, message.paths, message.agents);
        // The commit and the folder's tree it came from: what tells an update later.
        const revisions = await Promise.all(message.paths.map((p) => revisionOf(dir, p)));
        message.paths.forEach((p, i) => {
          const name = names[i];
          if (!name) return;
          const rev = revisions[i];
          this.skillRecords.set({
            name,
            ...(message.projectId ? { projectId: message.projectId } : {}),
            source: {
              kind: "github",
              repo: message.repo,
              path: p,
              ...(message.ref ? { ref: message.ref } : {}),
              ...(rev ? { commit: rev.commit, tree: rev.tree } : {}),
            },
            installedAt: Date.now(),
          });
        });
        client.send(this.skillsReply(message.requestId));
        return;
      }
      case "skills.update": {
        const place = this.skillPlace(message.projectId);
        const record = this.skillRecords.get(message.name, message.projectId);
        if (record?.source?.kind !== "github") {
          throw new SkillError("Seule une skill venue de GitHub se met à jour d'ici.");
        }
        const { repo, path: at, ref } = record.source;
        // Read again from GitHub, not from a clone kept from before.
        this.skillRepos.forget(repo, ref);
        const dir = await this.skillRepos.get(repo, ref);
        // Under its own name and for its own agents, even when its source renamed it.
        installFromRepo(place, dir, repo.split("/")[1] ?? repo, [at], ["claude"], {
          replace: true,
          name: message.name,
        });
        const rev = await revisionOf(dir, at);
        const { latest: _seen, ...kept } = record;
        const { commit: _c, tree: _t, ...from } = record.source;
        this.skillRecords.set({
          ...kept,
          source: { ...from, ...(rev ? { commit: rev.commit, tree: rev.tree } : {}) },
          installedAt: Date.now(),
        });
        client.send(this.skillsReply(message.requestId));
        return;
      }
      case "skills.checkUpdates": {
        const wanted = this.skillRecords
          .all()
          .filter((r) => r.source?.kind === "github")
          .filter(
            (r) =>
              !message.name ||
              (r.name.toLowerCase() === message.name.toLowerCase() &&
                r.projectId === message.projectId),
          );
        // Each repository cloned anew once, whatever how many of its skills are checked, apart
        // from the clones kept for installs: one running now keeps reading its own.
        const fresh = new Map<string, Promise<string>>();
        const heads = new Map<string, Promise<string | undefined>>();
        const keyOf = (repo: string, ref?: string) => `${repo.toLowerCase()}@${ref ?? ""}`;
        const from = {
          remoteCommit: (repo: string, ref?: string) => {
            const key = keyOf(repo, ref);
            const head = heads.get(key) ?? this.skillsRemoteCommit(repo, ref);
            heads.set(key, head);
            return head;
          },
          freshClone: (repo: string, ref?: string) => {
            const key = keyOf(repo, ref);
            let clone = fresh.get(key);
            if (!clone) {
              clone = this.skillRepos.fresh(repo, ref);
              fresh.set(key, clone);
            }
            return clone;
          },
        };
        const failed: string[] = [];
        try {
          // One after the other: a few repositories, each read once.
          for (const record of wanted) {
            try {
              const place = this.skillPlace(record.projectId);
              const installed = scanSkills(place).find(
                (s) => s.name.toLowerCase() === record.name.toLowerCase(),
              );
              if (!installed) continue;
              const checked = await checkUpdate(record, from, installed.copies[0]?.dir);
              // Removed, moved or updated meanwhile: what was read is about another install.
              const now = this.skillRecords.get(record.name, record.projectId);
              if (!now || now.installedAt !== record.installedAt) continue;
              this.skillRecords.set({
                ...now,
                source: checked.source,
                ...(checked.latest ? { latest: checked.latest } : {}),
              });
            } catch (error) {
              failed.push(
                `${record.name} : ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        } finally {
          for (const clone of fresh.values()) {
            // A folder Windows still holds is left behind: never a rejection to crash on.
            void clone.then(
              (dir) => {
                try {
                  rmSync(path.dirname(dir), { recursive: true, force: true, maxRetries: 3 });
                } catch {
                  // left in the temporary folder
                }
              },
              () => {},
            );
          }
        }
        // Asked for one skill, its failure is the answer; for all, the others still are.
        if (message.name && failed.length) throw new SkillError(failed[0]);
        client.send(this.skillsReply(message.requestId));
        return;
      }
      case "skills.setAgents":
        setSkillAgents(this.skillPlace(message.projectId), message.name, message.agents);
        client.send(this.skillsReply(message.requestId));
        return;
      case "skills.move": {
        if (message.to === message.projectId) {
          client.send(this.skillsReply(message.requestId));
          return;
        }
        moveSkill(this.skillPlace(message.projectId), this.skillPlace(message.to), message.name);
        const record = this.skillRecords.get(message.name, message.projectId);
        if (record) {
          this.skillRecords.drop(message.name, message.projectId);
          const { projectId: _from, ...rest } = record;
          this.skillRecords.set({ ...rest, ...(message.to ? { projectId: message.to } : {}) });
        }
        client.send(this.skillsReply(message.requestId));
        return;
      }
      case "skills.remove":
        removeSkillEverywhere(this.skillPlace(message.projectId), message.name);
        this.skillRecords.drop(message.name, message.projectId);
        client.send(this.skillsReply(message.requestId));
        return;
      case "skills.preview": {
        const place = this.skillPlace(message.projectId);
        client.send({
          type: "skillCommand",
          requestId: message.requestId,
          plan: await planCommand(message.command, place.base),
        });
        return;
      }
      case "skills.run": {
        const place = this.skillPlace(message.projectId);
        this.skillRuns.start(
          message.runId,
          message.command,
          place,
          (added) => {
            for (const name of added) {
              this.skillRecords.set({
                name,
                ...(message.projectId ? { projectId: message.projectId } : {}),
                source: { kind: "command", command: message.command },
                installedAt: Date.now(),
              });
            }
          },
          { confirmed: message.confirmed === true, projectId: message.projectId },
        );
        client.send({ type: "done", requestId: message.requestId });
        return;
      }
      case "skills.runInput":
        this.skillRuns.input(message.runId, message.text, message.end);
        return;
      case "skills.runStop":
        this.skillRuns.stop(message.runId);
        return;
      case "skills.runDismiss":
        this.skillRuns.dismiss(message.runId);
        return;
      case "skills.setUsage": {
        const known = this.allSkills().some(
          (s) =>
            s.name.toLowerCase() === message.name.toLowerCase() &&
            (s.projectId ?? "") === (message.projectId ?? ""),
        );
        if (!known) throw new SkillError("Cette skill n'est plus là.");
        const record = this.skillRecords.get(message.name, message.projectId);
        this.skillRecords.set({
          ...(record ?? {
            name: message.name,
            ...(message.projectId ? { projectId: message.projectId } : {}),
          }),
          usage: message.usage,
        });
        client.send(this.skillsReply(message.requestId));
        return;
      }
      case "composer.catalog": {
        const dir = this.folderOf(message.projectId, message.threadId);
        client.send({
          type: "catalog",
          requestId: message.requestId,
          skills: findSkills(dir, this.homeDir, this.skillsEnv).map(
            ({ file: _file, ...skill }) => skill,
          ),
          commands: findProjectCommands(dir),
        });
        return;
      }
      case "activity": {
        this.flushAll();
        const offsetMs = message.tzOffset * 60_000;
        // From the start of the oldest day asked for, in the client's time zone.
        const today = Math.floor((Date.now() - offsetMs) / 86_400_000);
        const since = (today - message.days + 1) * 86_400_000 + offsetMs;
        client.send({
          type: "activity",
          requestId: message.requestId,
          // Not even how much a locked project's threads were written in.
          days: this.store.activityDays(since, offsetMs, this.locks.lockedProjects()),
          firstAt: this.store.firstThreadAt(this.locks.lockedProjects()),
        });
        return;
      }
      case "usage": {
        const offsetMs = message.tzOffset * 60_000;
        const today = Math.floor((Date.now() - offsetMs) / 86_400_000);
        // Pad by 1 day when bucketing with an IANA time zone so DST fall-back / midnight skew
        // never drops turns on the first day of the previous month.
        const since = (today - message.days + (message.timeZone ? 0 : 1)) * 86_400_000 + offsetMs;
        const hidden = this.locks.lockedProjects();
        const first = this.store.firstUsageAt(hidden);
        client.send({
          type: "usage",
          requestId: message.requestId,
          // Not even what a locked project's threads used.
          rows: this.store.usageRows(since, offsetMs, hidden, message.timeZone),
          ...(first !== undefined ? { since: first } : {}),
        });
        return;
      }
      case "search":
        client.send({
          type: "searched",
          requestId: message.requestId,
          hits:
            (this.flushAll(),
            message.threadId
              ? this.lockedThread(message.threadId)
                ? []
                : this.store.searchItems(message.query, 50, [], message.threadId)
              : this.store
                  .searchItems(message.query, 30, this.locks.lockedProjects())
                  // A bot's conversation is found on the bots' page, not here.
                  .filter((hit) => !this.store.getThread(hit.threadId)?.bot)),
        });
        // What the search left unindexed is filled in the background.
        this.indexSearchSoon();
        return;
      case "agent.setMascot":
        this.setMascot(message.agentId, message.mascot);
        return;
      case "favorites.toggle":
        this.catalog.toggleFavorite(message.agentId, message.model, message.starred);
        return;
      case "favorites.reorder":
        this.reorderFavorites(message.order);
        return;
      case "mcp.add": {
        const id = await this.catalog.addMcpServer(message.server);
        client.send({ type: "created", requestId: message.requestId, id });
        return;
      }
      case "mcp.setEnabled":
        this.catalog.setMcpEnabled(message.id, message.enabled);
        return;
      case "mcp.setScope":
        this.catalog.setMcpScope(
          message.id,
          message.projectIds,
          message.allRoles,
          message.exceptProjectIds,
        );
        return;
      case "mcp.remove":
        await this.catalog.removeMcpServer(message.id);
        return;
      case "mcp.setAgents":
        this.catalog.setMcpAgents(message.id, message.agentIds);
        return;
      case "mcp.tools": {
        const server = (await this.catalog.mcpServers()).find((s) => s.id === message.id);
        if (!server) throw new Error("Ce serveur MCP n'existe plus.");
        const tools = await probeMcpTools(server);
        client.send({ type: "mcpTools", requestId: message.requestId, tools });
        return;
      }
      case "workspace.review":
        // The panel waits for this reply, so a failure is sent to it rather than thrown.
        client.send(
          await this.review(message.threadId).then(
            ({ files, omitted }) => ({
              type: "review",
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
        await this.rejectFile(message.threadId, message.path, message.from);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "workspace.forecast":
        client.send({
          type: "forecast",
          requestId: message.requestId,
          threadId: message.threadId,
          ...(await this.forecast(message.threadId)),
        });
        return;
      case "workspace.files":
        client.send({
          type: "worktreeFiles",
          requestId: message.requestId,
          threadId: message.threadId,
          ...(await worktreeFiles(this.requireLiveThread(message.threadId).workspace)),
        });
        return;
      case "workspace.readFile":
        client.send({
          type: "worktreeFile",
          requestId: message.requestId,
          threadId: message.threadId,
          path: message.path,
          ...(await readWorktreeFile(
            this.requireLiveThread(message.threadId).workspace,
            message.path,
          )),
        });
        return;
      case "workspace.sync":
        await this.syncWithBase(message.threadId);
        client.send({ type: "done", requestId: message.requestId });
        return;
      case "workspace.ship": {
        const result = await this.ship(
          message.threadId,
          message.message,
          message.pr,
          message.files,
        );
        client.send({
          type: "shipped",
          requestId: message.requestId,
          threadId: message.threadId,
          ...result,
        });
        return;
      }
      case "agent.discover":
        await this.discover(message.agentId, message.projectId);
        return;
      case "agent.addCustom": {
        const id = this.catalog.addCustomAgent(message.agent);
        client.send({ type: "created", requestId: message.requestId, id });
        return;
      }
      case "agent.removeCustom":
        this.catalog.removeCustomAgent(message.agentId);
        return;
      case "permission.respond":
        this.respondToPermission(
          message.threadId,
          message.itemId,
          message.optionId,
          message.followUp,
        );
        return;
      case "question.respond":
        this.respondToQuestion(message.threadId, message.itemId, message.answers);
        return;
    }
  }

  /**
   * The projects that are locked and opened with `projectId`: those whose folder holds its
   * folder or sits inside it, or that share the git repository one of them is the root of,
   * and so on from each. Locked alone, a project would stay readable through such another
   * (`files.search` on a parent folder, its agents). The same links refuse a new project
   * beside a locked one (`assertProjectPathAllowed`).
   */
  private lockedTogether(projectId: string): string[] {
    const projects = this.store.listProjects();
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
        if (!group.includes(other) && !this.isDiscussions(other.id) && linked(group[i]!, other)) {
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
  private assertProjectPathAllowed(resolved: string): void {
    if (this.dataDir && pathsOverlap(resolved, this.dataDir)) {
      throw new Error(
        "Ce dossier contient les données internes de MoonAgentic et ne peut pas être ouvert comme projet.",
      );
    }
    if (isSameOrInside(resolved, this.worktreesDir)) {
      throw new Error(
        "Ce dossier appartient à MoonAgentic et ne peut pas être ouvert comme projet.",
      );
    }
    if (!this.locks.any()) return;
    let targetCommonDir: string | undefined | null = null;
    for (const p of this.store.listProjects()) {
      if (!this.locks.isLocked(p.id)) continue;
      if (pathsOverlap(resolved, p.path)) {
        throw new Error(
          "Ce dossier chevauche un projet verrouillé : saisis le code pour l'ouvrir.",
        );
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
    return project?.name === "Discussions" && path.basename(project.path) === "Discussions";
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
    if (made && existsSync(made.path)) return made.id;
    const folder = path.join(defaultParent(this.store.listProjects(), this.homeDir), "Discussions");
    mkdirSync(folder, { recursive: true });
    return this.createProject("Discussions", folder);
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
      this.noThreadOn(input.projectId, taken);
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
    if (taken?.head) this.takenPrHeads.set(id, taken.head);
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
    this.takenPrHeads.delete(threadId);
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
      this.store.getSessionId(threadId) !== null ||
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
    projectId: string;
    pr: string;
    reviewers: { agentId: string; model?: string | undefined }[];
    judge?: { agentId: string; model?: string | undefined } | undefined;
    supervised?: boolean | undefined;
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
        ...(input.judge
          ? {
              judge: {
                agentId: input.judge.agentId,
                ...(input.judge.model ? { model: input.judge.model } : {}),
              },
            }
          : {}),
        ...(input.supervised ? { supervised: true as const } : {}),
        startedAt: Date.now(),
      },
    });
    this.prepareInBackground(id, project, number, at?.repo);
    return id;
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
    const { error: _error, endedAt: _endedAt, ...rest } = review;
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
    const repo = await this.githubRemoteFor(project.id, project.path);
    if (!repo) throw new Error("Ce projet n'est pas relié à un dépôt GitHub.");
    if (asked && asked.toLowerCase() !== repo.toLowerCase()) {
      throw new Error(`Cette PR est dans ${asked}, mais ce projet est ${repo}.`);
    }
    const github = await this.pullRequests();
    if (!github) throw new Error(NO_GITHUB("lire la PR"));
    const pr = await github.find(repo, String(number));
    if (!pr) throw new Error(`La PR #${number} n'existe pas dans ${repo}.`);
    const { head, mergeBase } = await fetchPullRequest(project.path, number, pr.head, pr.base);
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
      changes = await reviewChanges(workspace.path, mergeBase);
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
    const prompt = reviewPrompt({
      repo,
      number,
      title: pr.title,
      url: pr.url,
      base: pr.base,
      head,
      diff: diffText(changes),
      others: review.reviewers.length - 1,
    });
    this.reviews.start(threadId, prompt);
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
      threads: this.store.listThreads().map((t) => this.asEnded(t)),
      requests: this.pendingRequests(),
      questions: this.pendingQuestions(),
      hermes: this.hermes.status(),
      clock: this.threadClock,
      locked: (projectId) => this.locks.isLocked(projectId),
      modelName: (agentId, model) => this.modelNames(agentId, model)[1],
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
  ): void {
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
    if (this.turns.has(threadId)) throw new Error("L'agent travaille encore sur ce fil.");
    if (thread.queue?.length && this.sendNextQueued(threadId)) return;
    this.sendByUser(threadId, RESUME_TEXT, undefined, sentId);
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
  ): string | undefined {
    const thread = this.requireLiveThread(threadId);
    const queue = thread.queue ?? [];
    const id = randomUUID();
    if (!this.turns.has(threadId) && queue.length === 0) {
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
    this.updateThread(threadId, {
      queue: [
        ...queue,
        {
          id,
          text,
          ...(from ? { from } : {}),
          ...(fromBot ? { fromBot } : {}),
          ...(mission ? { mission } : {}),
          at: Date.now(),
        },
      ],
    });
    return id;
  }

  /** Sends a message that waited as what it is: the user's own, the coordinator's, a bot's. */
  private sendQueued(
    threadId: string,
    message: Pick<QueuedMessage, "id" | "text" | "from" | "fromBot" | "mission"> & { at?: number },
  ): void {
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
    } else this.sendByUser(threadId, message.text);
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
    if (this.turns.has(threadId) || thread.queue?.length) {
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
   * The user's own message, written on Discord and brought by Hermes: sent as theirs, with
   * its origin shown, or kept for after the turn under way.
   */
  sendFromHermes(threadId: string, text: string): "sent" | "queued" {
    const thread = this.requireLiveThread(threadId);
    if (this.turns.has(threadId) || thread.queue?.length) {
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
  editQueued(threadId: string, id: string, text: string): void {
    const queue = this.requireThread(threadId).queue ?? [];
    // Sent meanwhile: there is nothing left to change, and the screen already shows it.
    if (!queue.some((m) => m.id === id)) throw new Error("Ce message est déjà parti.");
    const next = text.trim()
      ? queue.map((m) => (m.id === id ? { ...m, text: text.trim() } : m))
      : queue.filter((m) => m.id !== id);
    this.updateThread(threadId, { queue: next });
  }

  /**
   * « Corriger tout seul »: from now on, a pull request of the thread's branch that fails its
   * checks or conflicts with its base sends the agent to fix it, a few times at most.
   */
  watchPr(threadId: string, on: boolean): void {
    const thread = this.requireLiveThread(threadId);
    if (!on) {
      // A fix under way is no longer pushed when its turn ends.
      this.prFixing.delete(threadId);
      this.updateThread(threadId, { prWatch: null });
      return;
    }
    if (!thread.workspace?.base || thread.role || thread.parentId) {
      throw new Error("Seul un fil qui travaille sur sa propre branche peut corriger sa PR.");
    }
    // Turned on again, it counts afresh, and may take up what it had given up on.
    this.updateThread(threadId, { prWatch: { tries: 0, max: PR_WATCH_TRIES } });
    if (this.closed) return;
    const asked = this.pullRequest(threadId).catch(() => undefined);
    this.steps.add(asked);
    void asked.finally(() => this.steps.delete(asked));
  }

  /** Sends the agent to fix the pull request, when the watch calls for it and it is free. */
  private watchTick(threadId: string, info: PullRequestInfo): void {
    const thread = this.store.getThread(threadId);
    const watch = thread?.prWatch;
    if (!thread || !watch || thread.archived || this.closed) return;
    if (this.turns.has(threadId) || this.busy.has(threadId)) return;
    const next = nextFix(watch, info);
    if (!next) return;
    if ("exhausted" in next) {
      this.updateThread(threadId, {
        prWatch: { ...watch, handled: next.exhausted.key, exhausted: true },
      });
      return;
    }
    const fix = next.send;
    this.prFixing.add(threadId);
    try {
      this.send(threadId, fix.text, fix.context, undefined, "pr");
    } catch (error) {
      // Busy for a moment: the next look at the pull request tries again.
      this.prFixing.delete(threadId);
      console.error("Correction de la PR :", error);
      return;
    }
    const { error: _error, ...kept } = watch;
    this.updateThread(threadId, {
      prWatch: {
        ...kept,
        tries: watch.tries + 1,
        handled: fix.key,
        done: actedOn(watch, fix.key),
        last: fix.kind,
      },
    });
  }

  /** Pushes what the agent did to fix its pull request, then lets the thread go on. */
  private async pushFix(threadId: string): Promise<void> {
    const watch = this.store.getThread(threadId)?.prWatch;
    // Turned off while the agent worked: what it did stays on the thread's branch, unpushed.
    if (watch) {
      try {
        await this.ship(
          threadId,
          watch.last === "conflict"
            ? "Fusion de la branche de base et résolution des conflits"
            : "Correction de la CI",
          false,
        );
      } catch (error) {
        const now = this.store.getThread(threadId)?.prWatch;
        if (now) this.updateThread(threadId, { prWatch: { ...now, error: describe(error) } });
      }
    }
    this.goOn(threadId, false, false, false);
  }

  /**
   * Sends a message that waits without waiting for the turn's end: the first one, or the one
   * named, which then goes first. A turn under way is stopped, and the message leaves as
   * soon as the agent has stopped.
   */
  sendQueuedNow(threadId: string, id?: string): void {
    const queue = this.requireLiveThread(threadId).queue ?? [];
    const busy = this.busy.get(threadId);
    if (busy) throw new Error(busy);
    if (id) {
      const chosen = queue.find((m) => m.id === id);
      if (!chosen) throw new Error("Ce message est déjà parti.");
      if (queue[0] !== chosen) {
        this.updateThread(threadId, { queue: [chosen, ...queue.filter((m) => m !== chosen)] });
      }
    }
    if (!this.turns.has(threadId)) {
      this.sendNextQueued(threadId);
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
    if (!thread || !first || thread.archived || this.turns.has(threadId)) return false;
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
    from?: "coordinator" | "pr" | "remarks" | "hermes" | "threads" | "bot",
    auto?: boolean,
    /** The images joined to the message, already sent to the server. */
    attachments?: readonly string[],
    /** The bot that wrote it, for `from: "bot"`. */
    fromBot?: string,
    /** The message's id when a screen named the action, see `doneBefore`. */
    sentId?: string,
    /** For a bot's mission: its card in the sending bot's conversation. */
    mission?: string,
  ): void {
    const thread = this.requireLiveThread(threadId);
    if (this.turns.has(threadId)) throw new Error("L'agent travaille encore sur ce fil.");
    // A turn whose message could not be kept is not started: the user sends it again later.
    if (this.storageDown) throw new StorageRefused(this.storageDown);
    // Nothing new starts while the app is replaced: it would be cut off a moment later.
    if (this.app.switching) {
      throw new Error("MoonAgentic installe sa mise à jour : réessaie après le redémarrage.");
    }
    const busy = this.busy.get(threadId);
    if (busy) throw new Error(busy);
    // From here the images are the thread's own; one that is missing stops the message.
    const images = attachments?.length ? this.attachments.bind(threadId, attachments) : [];
    // A step back left over from a failure must never replay over the turns that follow.
    if (this.pendingRestores()[threadId]) this.setPendingRestore(threadId, undefined);
    const itemId = sentId ?? `user:${randomUUID()}`;
    this.putItem(threadId, {
      id: itemId,
      kind: "user",
      text,
      ...(images.length ? { images } : {}),
      ...(byTeam ? { byTeam: true as const } : {}),
      ...(from ? { from } : {}),
      ...(from === "bot" && fromBot ? { fromBot } : {}),
      ...(from === "bot" && fromBot && mission ? { mission } : {}),
      at: Date.now(),
    });
    const byUser = !byTeam && !auto && (!from || from === "hermes");
    this.updateThread(threadId, {
      status: "running",
      error: null,
      // Writing in the conversation reads it too.
      ...(byUser && thread.unread ? { unread: false } : {}),
      // A turn on its way: nothing waits for the quota any more.
      ...(thread.quota?.state === "wait" ? { quota: null } : {}),
    });
    this.quotaRetryAt.delete(threadId);
    // This turn's own end is the one that counts from here.
    this.unsettled.delete(threadId);
    const turnId = randomUUID();
    this.turnIds.set(threadId, turnId);
    this.lastTurnIds.set(threadId, turnId);
    // The user's own words, here or on Discord: never a wake nor a review's turn.
    if (byUser) this.userTurns.add(threadId);
    else this.userTurns.delete(threadId);
    this.cancelled.delete(threadId);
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
      .finally(() => this.afterTurn(threadId));
    this.turns.set(threadId, turn);
    this.diagnostics?.onActivityChanged();
  }

  /**
   * What the end of a turn sets going, whatever its end. Each write stands alone: one the
   * database refuses (see `wrote`) keeps neither the next from being tried nor the thread
   * from going on.
   */
  private afterTurn(threadId: string): void {
    const cancelled = this.cancelled.has(threadId);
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
      if (!this.closed) this.reviews.turnEnded(threadId, cancelled);
    } catch (error) {
      console.error("Revue :", error);
    }
    try {
      if (!this.closed) this.bots.turnEnded(threadId, cancelled);
    } catch (error) {
      console.error("Bots :", error);
    }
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
    const now = this.store.getThread(threadId);
    const failed = !!now && this.asEnded(now).status === "error";
    const atOnce = this.sendAfterStop.delete(threadId);
    // A coordinator in plan mode that answered the user has shown its plan: the user's next
    // message may be their go. A wake, a stop or an error shows none.
    if (
      !leavePlan &&
      byUser &&
      !cancelled &&
      !failed &&
      now?.kind === "coordinator" &&
      inPlanMode(this.catalog.settingsFor(now.agentId, now.model), now.settings)
    ) {
      this.planShown.set(threadId, Date.now());
    }
    // A quota that ran out: a fallback model takes over, or the thread waits for the reset.
    // Either is the thread's next step, never both, and nothing else goes on meanwhile.
    if (!cancelled && !this.closed && !this.turns.has(threadId) && this.onQuotaStop(threadId)) {
      this.prFixing.delete(threadId);
      return;
    }
    // A thread that got through a turn on its fallback, with no going back, is just on it now.
    if (!this.closed && !failed) this.settleRelief(threadId);
    // A fix of the pull request whose words after a refusal go on in a new turn is pushed
    // when that one ends.
    if (this.prFixing.has(threadId) && this.turns.has(threadId)) return;
    const fixing = this.prFixing.delete(threadId);
    this.wrote(() => {
      // A fix of the pull request is pushed before anything else goes on.
      if (fixing && !this.closed && !cancelled && !failed) {
        const pushed = this.pushFix(threadId);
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
    if ((atOnce || !cancelled) && this.sendNextQueued(threadId, failed && !atOnce)) return;
    // A place is free: the next thread in line behind the same coordinator starts.
    const thread = this.store.getThread(threadId);
    const openedBy = thread?.openedBy;
    if (openedBy) this.coordinators.drainLine(openedBy);
    if (openedBy && !cancelled) {
      if (failed) this.reportFailure(threadId);
      else void this.reportResult(threadId);
    }
    // A coordinator free again hears what its threads did meanwhile. Not after a stop or an
    // error: the user looks at it first, and the news waits for its next turn.
    if (thread?.kind === "coordinator" && !cancelled && !failed) this.wakeCoordinator(threadId);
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
    if (asked?.kind !== "user" || asked.from !== "coordinator") return;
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
    this.putItem(coordinatorId, {
      id: `result:${threadId}:${asked.id}`,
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
    // The questions it asked with a tool and left for the next message to answer.
    const questions = turn.flatMap((i) =>
      i.kind === "tool" && i.questions?.length && !i.form ? i.questions : [],
    );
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
    if (asked?.kind !== "user" || asked.from !== "coordinator") return undefined;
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
    if (this.paused(coordinator.projectId)) return;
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
  async setModel(threadId: string, model: string): Promise<void> {
    const thread = this.requireLiveThread(threadId);
    // Many agents mishandle a settings change in the middle of a prompt.
    if (this.turns.has(threadId))
      throw new Error("Attends la fin de la réponse pour changer de modèle.");
    // A message sent meanwhile waits: the agent never gets a prompt in the middle of it.
    await this.exclusive(threadId, "Attends la fin du changement de modèle.", async () => {
      let session = await this.pool.get(threadId)?.catch(() => undefined);
      const choices = session?.model?.choices ?? this.store.getAgentModels(thread.agentId)?.models;
      if (!choices?.some((c) => c.id === model)) throw new Error("Modèle inconnu.");
      // A session that never listed its settings says nothing about them by listing none.
      const listed = !!session?.settings.length;
      let switched = false;
      if (session?.model) {
        if (await this.frozeOnSetting(threadId, session, (s) => s.setModel(model))) {
          session = undefined;
        } else {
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
  async setSetting(threadId: string, settingId: string, value: string): Promise<void> {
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
      const saved = this.requireThread(threadId).settings;
      const settings = confirmed ?? { ...saved, [settingId]: value };
      // The flag is what the coordinator is told of the effort: picking again the level the
      // thread has, or changing another setting of a stopped agent, takes nothing back.
      const effortMoved = setting.kind === "effort" && saved?.[settingId] !== value;
      this.updateThread(threadId, {
        settings,
        ...(confirmed ? { settingsApplied: true } : effortMoved ? { settingsApplied: false } : {}),
      });
    });
  }

  /** The thread's changes since its branch started, for review before shipping. */
  async review(threadId: string): Promise<{ files: ReviewFile[]; omitted?: number }> {
    const workspace = this.requireLiveThread(threadId).workspace;
    if (!workspace?.base) return { files: [] };
    return reviewChanges(workspace.path, workspace.base);
  }

  /** Drops the changes to one file of the review, while the agent is not at work. */
  async rejectFile(threadId: string, file: string, from?: string): Promise<void> {
    const thread = this.requireLiveThread(threadId);
    await this.exclusive(threadId, "Attends la fin de l'annulation du fichier.", () =>
      rejectReviewFile(thread.workspace, file, from),
    );
  }

  /**
   * What merging the branch the thread started from would do now. A merge of it made some
   * other way, by the agent, moves the start of the branch on, as « Synchroniser » does.
   */
  async forecast(threadId: string): Promise<MergeForecast> {
    const workspace = this.requireLiveThread(threadId).workspace;
    const { base, ...forecast } = await forecastFor(workspace);
    // The server closed meanwhile: its store is no longer there to write to.
    if (this.closed) return forecast;
    const now = this.store.getThread(threadId)?.workspace;
    // Only over the start it was worked out from: a sync meanwhile has the last word.
    if (now && workspace && now.base === workspace.base && base !== now.base) {
      this.updateThread(threadId, { workspace: { ...now, base } });
    }
    return forecast;
  }

  /**
   * Merges the branch the thread started from into its own, when nothing conflicts. The
   * branch then starts from there, so the review keeps showing the thread's work alone.
   */
  async syncWithBase(threadId: string): Promise<void> {
    this.requireLiveThread(threadId);
    await this.exclusive(threadId, "Attends la fin de la synchronisation.", async () => {
      const workspace = this.store.getThread(threadId)?.workspace;
      const { base } = await syncWorkspace(workspace);
      const now = this.store.getThread(threadId)?.workspace;
      if (now && now.base !== base) this.updateThread(threadId, { workspace: { ...now, base } });
    });
  }

  /**
   * Commits the thread's changes (only `files` when given), pushes its branch and opens a
   * pull request if asked.
   */
  async ship(
    threadId: string,
    message: string,
    pr: boolean,
    files?: string[],
    /** The pull request's title; otherwise the thread's. */
    title?: string,
    body?: string,
    /** Asked by the thread's own agent in the middle of its turn, which it does not wait for. */
    byItsAgent = false,
  ): Promise<ShipResult> {
    const thread = this.requireLiveThread(threadId);
    const workspace = thread.workspace;
    if (!workspace?.base)
      throw new Error("Ce fil travaille dans le dossier du projet, sans branche à lui.");
    if (thread.prReview)
      throw new Error("Cette discussion relit une PR : elle n'a rien à pousser.");
    const sent = async () => {
      if (workspace.pullRequest) await this.stillOpen(threadId, workspace.pullRequest);
      const result = await ship(workspace.path, {
        branch: workspace.branch,
        message,
        // A pull request taken over is the branch's own: never a second one beside it.
        pr: pr && !workspace.pullRequest,
        title: title ?? thread.title,
        ...(body ? { body } : {}),
        ...(files ? { files } : {}),
        ...(workspace.baseBranch ? { baseBranch: workspace.baseBranch } : {}),
      });
      // A link to open a pull request never replaces one that is already open.
      if (result.url && !(workspace.prOpened && !result.prOpened)) {
        this.updateThread(threadId, {
          workspace: { ...workspace, prUrl: result.url, prOpened: result.prOpened },
        });
      }
      return result;
    };
    return this.exclusive(
      threadId,
      "Attends la fin de l'envoi de la branche.",
      sent,
      byItsAgent,
    ).then((result) => {
      if (result.prOpened && !workspace.prOpened && result.url)
        this.activity.pullRequestOpened(
          this.store.getThread(threadId) ?? thread,
          result.url,
          byItsAgent,
        );
      // Its pull request shows on the lists at once, without waiting for the next round.
      if ((result.prOpened || workspace.pullRequest) && !this.closed) {
        const asked = this.pullRequest(threadId).catch(() => undefined);
        this.steps.add(asked);
        void asked.finally(() => this.steps.delete(asked));
      }
      return result;
    });
  }

  /**
   * Refuses to push for a pull request taken over that GitHub, or else the last look at it,
   * says is merged or closed: the push would only bring its deleted branch back.
   */
  private async stillOpen(threadId: string, number: number): Promise<void> {
    const on = await this.branchOnGithub(threadId).catch(() => undefined);
    const now = on ? await on.github.find(on.repo, on.ref).catch(() => undefined) : undefined;
    const state = now?.state ?? this.store.getThread(threadId)?.pr?.state;
    if (state === "merged" || state === "closed") {
      throw new Error(
        `La PR #${number} est ${state === "merged" ? "fusionnée" : "fermée"} : rien n'est poussé. Pour continuer ce travail, ouvre un nouveau fil.`,
      );
    }
  }

  /**
   * Resolves a project's GitHub `owner/name` once per TTL and shares it across all its worktrees,
   * since git worktrees share the repository's remotes config.
   */
  private async githubRemoteFor(
    projectId: string,
    fallbackDir?: string,
  ): Promise<string | undefined> {
    const projectPath = this.store.getProject(projectId)?.path;
    const dir = projectPath && existsSync(projectPath) ? projectPath : fallbackDir;
    // `git remote add` and `set-url` rewrite the repository's config: what was read from
    // another one is asked again at once, a remote just added as much as one that moved.
    const config = remotesConfig(dir);
    const cached = this.githubRemotes.get(projectId);
    if (cached && cached.config === config) {
      // No remote found: kept for a round where that file says nothing changed, and not at
      // all where there is no such file to look at (a folder that is itself a worktree).
      const ttl = cached.repo
        ? this.remoteCacheMs
        : config === undefined
          ? 0
          : Math.min(this.remoteCacheMs, PR_WATCH_MS);
      if (Date.now() - cached.at < ttl) return cached.repo;
    }
    const repo = dir ? await this.resolveGithubRemote(dir) : undefined;
    this.githubRemotes.set(projectId, { repo, at: Date.now(), config });
    return repo;
  }

  /** Where a thread's branch is pushed, and what can ask GitHub about it; nothing without both. */
  private async branchOnGithub(
    threadId: string,
  ): Promise<{ github: PullRequests; repo: string; branch: string; ref: string } | undefined> {
    const thread = this.requireThread(threadId);
    const workspace = thread.workspace;
    if (!workspace?.base) return undefined;
    const github = await this.pullRequests();
    if (!github) return undefined;
    const repo = await this.githubRemoteFor(
      thread.projectId,
      existsSync(workspace.path) ? workspace.path : undefined,
    );
    // A pull request taken over is asked by its number: another one may come from that branch.
    const ref = workspace.pullRequest ? String(workspace.pullRequest) : workspace.branch;
    return repo ? { github, repo, branch: workspace.branch, ref } : undefined;
  }

  /** The pull request of the thread's branch as GitHub describes it now, whoever opened it. */
  async pullRequest(threadId: string): Promise<PullRequestInfo | undefined> {
    const on = await this.branchOnGithub(threadId);
    const asked = ++this.prAsked;
    const pr = await on?.github.find(on.repo, on.ref);
    // GitHub may answer after the hub has closed, and its store with it.
    if (on && !this.closed) await this.notePullRequest(threadId, pr, asked);
    return pr;
  }

  /**
   * The open pull request of the project's GitHub repository that `ref` names (243, #243, its
   * address or its branch), for a thread to take over: on a branch of the repository itself,
   * which the app's sign-in can push to. A thread already on it is the caller's to look for.
   */
  async pullRequestToTakeOver(projectId: string, ref: string): Promise<PullRequestInfo> {
    const project = this.store.getProject(projectId);
    if (!project || this.removingProjects.has(project.id)) throw new Error("Projet introuvable.");
    if (this.isDiscussions(project.id)) {
      throw new Error("Une discussion hors projet ne peut pas reprendre une PR : ouvre le projet.");
    }
    if (!this.withGit(project).git) throw new Error("Ce projet n'est pas un dépôt git.");
    const repo = await this.githubRemoteFor(project.id, project.path);
    if (!repo) throw new Error("Ce projet n'est pas relié à un dépôt GitHub.");
    const typed = ref.trim();
    const at = parsePullRequestUrl(typed);
    if (!at && typed.includes("://")) {
      throw new Error("Ce n'est pas l'adresse d'une pull request GitHub.");
    }
    if (at && at.repo.toLowerCase() !== repo.toLowerCase()) {
      throw new Error(`Cette PR est dans ${at.repo}, mais ce projet est ${repo}.`);
    }
    const numMatch = /^#?(\d{1,9})$/.exec(typed);
    const parsedNumber = numMatch ? Number(numMatch[1]) : undefined;
    if (parsedNumber !== undefined && parsedNumber < 1) {
      throw new Error("Donne le numéro de la PR, son adresse ou sa branche.");
    }
    const number = at?.number ?? parsedNumber;
    const asked = number === undefined ? typed : String(number);
    if (!asked || /\s/.test(asked))
      throw new Error("Donne le numéro de la PR, son adresse ou sa branche.");
    // Reject flag-like or unsafe branch refs before calling `gh` or GitHub.
    if (number === undefined && !safeBranch(asked)) {
      throw new Error("Donne le numéro de la PR, son adresse ou sa branche.");
    }
    const github = await this.pullRequests();
    if (!github) throw new Error(NO_GITHUB("lire la PR"));
    const pr = await github.find(repo, asked);
    const named = number === undefined ? `de la branche ${asked}` : `#${asked}`;
    if (!pr) throw new Error(`Aucune PR ${named} dans ${repo}.`);
    // Verify the resolved PR actually belongs to this repository even if `gh` resolved another URL.
    const prAt = parsePullRequestUrl(pr.url);
    if (!prAt || prAt.repo.toLowerCase() !== repo.toLowerCase()) {
      throw new Error(
        prAt
          ? `Cette PR est dans ${prAt.repo}, mais ce projet est ${repo}.`
          : `La PR #${pr.number} n'est pas dans ${repo}.`,
      );
    }
    if (pr.state === "merged" || pr.state === "closed") {
      throw new Error(
        `La PR #${pr.number} est déjà ${pr.state === "merged" ? "fusionnée" : "fermée"} : il n'y a plus rien à y pousser.`,
      );
    }
    if (pr.fork) {
      throw new Error(
        `La PR #${pr.number} vient d'un fork : MoonAgentic ne peut pousser que sur les branches de ${repo}.`,
      );
    }
    // `gh` too old to say its branch: the branch asked by name is it.
    const branch = pr.branch ?? (number === undefined ? asked : undefined);
    if (!branch) throw new Error(`GitHub n'a pas donné la branche de la PR #${pr.number}.`);
    if (!safeBranch(branch)) {
      throw new Error(
        `La branche « ${branch} » de la PR #${pr.number} a un nom que MoonAgentic ne prend pas.`,
      );
    }
    if (pr.base && branch === pr.base) {
      throw new Error(
        `La PR #${pr.number} a la même branche source et cible (${branch}) : impossible de la reprendre.`,
      );
    }
    if (await isRepoDefaultBranch(project.path, branch)) {
      throw new Error(
        `La PR #${pr.number} part de la branche par défaut (${branch}) : MoonAgentic ne pousse pas directement dessus.`,
      );
    }
    return { ...pr, branch };
  }

  /** The thread of the app that already works on this pull request's branch, if any. */
  threadOnPullRequest(projectId: string, branch: string, except?: string): Thread | undefined {
    const project = this.store.getProject(projectId);
    const repos = new Map<string, string | undefined>();
    const repoOf = (id: string): string | undefined => {
      if (repos.has(id)) return repos.get(id);
      const p = this.store.getProject(id);
      // Resolve the shared `.git` common dir (including for monorepo subdirectory projects)
      // so sibling projects in the same repository detect threads on the same PR branch.
      const dir = p
        ? ((existsSync(p.path) ? gitCommonDir(p.path) : undefined) ?? path.resolve(p.path))
        : undefined;
      repos.set(id, dir);
      return dir;
    };
    const repo = project && repoOf(project.id);
    return this.store
      .listThreads()
      .find(
        (t) =>
          (!t.archived || this.unarchiving.has(t.id)) &&
          t.id !== except &&
          t.workspace?.branch === branch &&
          (t.projectId === projectId || (!!repo && repoOf(t.projectId) === repo)),
      );
  }

  /** Refuses a second thread on the branch of a pull request a thread already works on. */
  private noThreadOn(
    projectId: string,
    pr: { number: number; branch?: string | undefined },
    except?: string,
  ): void {
    const on = pr.branch ? this.threadOnPullRequest(projectId, pr.branch, except) : undefined;
    if (on) {
      // Never leak a thread's title across a `/lock` boundary.
      if (this.locks.isLocked(on.projectId)) {
        throw new Error(
          `Un autre fil (dans un projet verrouillé) travaille déjà sur la branche de la PR #${pr.number}.`,
        );
      }
      throw new Error(
        `Le fil « ${on.title} » travaille déjà sur la branche de la PR #${pr.number} : continue dans celui-là.`,
      );
    }
  }

  /**
   * The open review remarks of the pull request of the thread's branch. None to read: no
   * pull request, one already merged or closed, or nothing here that can ask GitHub.
   */
  async pullRequestRemarks(
    threadId: string,
  ): Promise<{ pr: PullRequestInfo; remarks: PullRequestRemark[] } | undefined> {
    const on = await this.branchOnGithub(threadId);
    if (!on?.github.remarks) return undefined;
    const pr = await on.github.find(on.repo, on.ref);
    if (!pr || (pr.state !== "open" && pr.state !== "draft")) return undefined;
    const settled = new Set(
      this.store.getSetting<Record<string, string[]>>(SETTLED_REVIEWS, {})[pr.url] ?? [],
    );
    const remarks = (await on.github.remarks(on.repo, pr.number)).map((r) =>
      r.kind === "review" && settled.has(r.id) ? { ...r, settled: true as const } : r,
    );
    return { pr, remarks };
  }

  /**
   * « Réglé »: the remark is done with. A conversation is resolved on GitHub, by the user's own
   * `gh`; a review is kept settled here, for this pull request. Returns the remarks read again.
   */
  async settleRemark(
    threadId: string,
    remarkId: string,
  ): Promise<{ pr: PullRequestInfo; remarks: PullRequestRemark[] } | undefined> {
    this.requireThread(threadId);
    const found = await this.pullRequestRemarks(threadId);
    if (!found) throw new Error("Cette branche n'a plus de pull request ouverte sur GitHub.");
    const remark = found.remarks.find((r) => r.id === remarkId);
    if (!remark) throw new Error("Cette remarque n'est plus sur GitHub : actualise la liste.");
    if (remark.settled) return found;
    if (remark.kind === "thread") {
      const on = await this.branchOnGithub(threadId);
      if (!on?.github.resolveRemark) throw new Error(NO_GITHUB("régler une remarque"));
      await on.github.resolveRemark(remark.id);
    } else {
      const all = this.store.getSetting<Record<string, string[]>>(SETTLED_REVIEWS, {});
      // Pull requests no thread has any more are dropped on the way.
      const kept = Object.fromEntries(
        Object.entries(all).filter(([url]) =>
          this.store.listThreads().some((t) => t.pr?.url === url),
        ),
      );
      this.store.setSetting(SETTLED_REVIEWS, {
        ...kept,
        [found.pr.url]: [...(all[found.pr.url] ?? []), remark.id],
      });
    }
    return this.pullRequestRemarks(threadId);
  }

  /**
   * Sends the agent the remarks picked, read again from GitHub: their words never come from
   * the client, and one resolved since is left out.
   */
  async sendRemarks(threadId: string, ids: readonly string[]): Promise<void> {
    const thread = this.requireLiveThread(threadId);
    if (!thread.workspace?.base) {
      throw new Error("Seul un fil qui travaille sur sa propre branche a une pull request.");
    }
    if (this.turns.has(threadId)) throw new Error("L'agent travaille encore sur ce fil.");
    const found = await this.pullRequestRemarks(threadId);
    if (!found) throw new Error("Cette branche n'a plus de pull request ouverte sur GitHub.");
    const wanted = new Set(ids);
    const picked = found.remarks.filter((r) => wanted.has(r.id) && !r.settled);
    if (!picked.length) {
      throw new Error("Ces remarques ne sont plus ouvertes sur GitHub : actualise la liste.");
    }
    // GitHub took its time: the thread may have been locked, archived, removed or set to
    // work since, and is looked at again before anything is sent.
    if (this.closed) throw new Error("MoonAgentic s'arrête.");
    if (this.lockedThread(threadId)) {
      throw new Error("Ce projet est verrouillé : saisis le code pour l'ouvrir.");
    }
    this.requireLiveThread(threadId);
    if (this.turns.has(threadId)) throw new Error("L'agent travaille encore sur ce fil.");
    const { text, context } = remarksMessage(found.pr, picked);
    this.send(threadId, text, context, undefined, "remarks");
  }

  /**
   * Keeps what lists of threads show of the pull request. One that has just been merged
   * resolves its thread, when its folder holds nothing more than what was merged. `asked`:
   * the number of the question this answers, taken before GitHub was asked.
   */
  private async notePullRequest(
    threadId: string,
    info: PullRequestInfo | undefined,
    asked = ++this.prAsked,
  ) {
    const thread = this.store.getThread(threadId);
    if (!thread) return;
    // GitHub was asked again since, and that answer is kept already: this one is older. A
    // round's list read before a merge would else say « ouverte » again, for good once the
    // thread is resolved and no round looks at it any more.
    if ((this.prKept.get(threadId) ?? 0) > asked) return;
    this.prKept.set(threadId, asked);
    if (info) this.watchTick(threadId, info);
    const pr = info && threadPullRequest(info);
    if (JSON.stringify(pr) === JSON.stringify(thread.pr)) return;
    // Merged since it was last seen open; or merged before it was ever asked about, when
    // MoonAgentic opened it itself.
    const merged =
      pr?.state === "merged" &&
      (thread.pr ? thread.pr.state !== "merged" : !!thread.workspace?.prOpened);
    this.updateThread(threadId, { pr: pr ?? null });
    this.noteGreen(thread, pr);
    if (!merged || !info) return;
    // A review's reviewer is never resolved on its own.
    if (thread.parentId || thread.archived) return;
    const atWork = this.turns.has(threadId) || this.busy.has(threadId);
    if (atWork || this.groupActive(threadId)) return;
    const path = thread.workspace?.path;
    if (!path || !existsSync(path) || !(await nothingPast(path, info.head))) return;
    await this.setArchived(threadId, true).catch((error) =>
      console.error("Résolution après merge :", error),
    );
    if (this.store.getThread(threadId)?.archived)
      await this.deleteMergedBranch(threadId, info.head);
  }

  /**
   * « Supprimer après la fusion »: once a resolved thread's pull request is merged, its branch
   * goes from the project's repository, unless the project keeps them. Looked at again just
   * before, like a branch deleted by hand: still merged, and nobody working on it.
   */
  private async deleteMergedBranch(threadId: string, mergedHead?: string): Promise<void> {
    const thread = this.store.getThread(threadId);
    const branch = thread?.workspace?.base ? thread.workspace.branch : undefined;
    if (!thread?.archived || !branch || thread.pr?.state !== "merged") return;
    // A pull request taken over: its branch was someone else's, not one MoonAgentic made.
    if (thread.workspace?.pullRequest) return;
    if (this.store.getSetting<string[]>(KEEP_MERGED_BRANCHES, []).includes(thread.projectId))
      return;
    // Kept on the thread when it was merged, for a thread the user resolves later.
    const head = mergedHead ?? thread.pr.mergedHead;
    try {
      const { kept } = await deleteMergedBranches(
        this.gitProjectPath(thread.projectId),
        this.branchOwners(),
        [branch],
        head ? { [branch]: head } : {},
      );
      if (kept.length) console.warn(`Branche ${branch} gardée : ${kept[0]!.reason}`);
    } catch (error) {
      if (!this.closed) console.error("Suppression de la branche après la fusion :", error);
    }
  }

  /**
   * Tells the coordinator's conversation, once at least `GREEN_AT_ONCE` pull requests of the
   * threads it opened have turned green and wait only on a review: one short message with a
   * link to each thread and its pull request. Nothing runs for it: the server writes it.
   */
  private noteGreen(thread: Thread, pr: Thread["pr"] | undefined) {
    const coordinatorId = thread.openedBy;
    if (!coordinatorId || !this.store.getThread(coordinatorId)) return;
    const green = (p: Thread["pr"] | undefined): p is NonNullable<Thread["pr"]> =>
      !!p && (p.state === "open" || p.state === "draft") && p.checks === "passed" && !p.conflicts;
    if (!green(pr)) return;
    let told = this.greenTold.get(coordinatorId);
    if (!told) {
      told = new Set<string>();
      // Its conversations put in the archive said some too.
      for (const text of this.store.greenNotes(thread.projectId)) {
        for (const m of text.matchAll(/\]\(fil:([\w-]+)\) : sa PR (\S+) /g))
          told.add(`${m[1]} ${m[2]}`);
      }
      this.greenTold.set(coordinatorId, told);
    }
    // Counted from the threads as they are kept, not from what this run saw turn green: one
    // that turned green before the server started again waits as much as the others.
    const urls = new Set<string>();
    const waiting = this.store.listThreads().filter((t) => {
      if (t.openedBy !== coordinatorId || !green(t.pr)) return false;
      // A pull request two threads show counts once.
      if (told.has(`${t.id} ${t.pr.url}`) || urls.has(t.pr.url)) return false;
      urls.add(t.pr.url);
      return true;
    });
    if (waiting.length < GREEN_AT_ONCE) return;
    const lines = waiting.map((t) => {
      told.add(`${t.id} ${t.pr!.url}`);
      return `- [${t.title.replace(/[[\]]/g, "")}](fil:${t.id}) : sa PR ${t.pr!.url} passe toutes ses vérifications.`;
    });
    this.putItem(coordinatorId, {
      id: `green:${randomUUID()}`,
      kind: "agent",
      text: `Les ${lines.length} PR sont vertes. Chacune attend seulement ta relecture.\n\n**Prêt pour relecture**\n\n${lines.join("\n")}`,
      at: Date.now(),
    });
  }

  /**
   * Asks GitHub again about the pull requests already known and not yet closed:
   * - reads only candidate threads from SQLite instead of the full threads table;
   * - slows down quiet open PRs when no screen is connected, while keeping active `prWatch`
   *   and pending CI checks on the fast cadence;
   * - batches repositories with multiple due PRs into one `gh pr list` call, falling back to
   *   `gh pr view` for any tracked PR that disappeared from the open list (merged or closed).
   */
  async watchPullRequests(options: { scheduled?: boolean } = {}): Promise<void> {
    if (this.watching || this.closed) return;
    this.watching = true;
    try {
      const github = await this.pullRequests();
      if (!github) return;
      const candidates = this.store.listWatchedPrThreads().filter((t) => !!t.workspace?.base);
      if (!candidates.length) return;

      const idle = options.scheduled === true && this.clients.size === 0;
      const now = Date.now();
      const quietDue = !idle || now - this.lastIdlePrWatchAt >= this.prIdleWatchMs;
      const urgent = (t: Thread): boolean =>
        !t.pr || t.pr.checks === "pending" || (!!t.prWatch && !t.prWatch.exhausted);
      const due = idle ? candidates.filter((t) => urgent(t) || quietDue) : candidates;
      if (!due.length) return;
      if (quietDue) this.lastIdlePrWatchAt = now;

      const byRepo = new Map<string, Thread[]>();
      for (const thread of due) {
        if (this.closed) return;
        const fallback = existsSync(thread.workspace!.path) ? thread.workspace!.path : undefined;
        const repo = await this.githubRemoteFor(thread.projectId, fallback);
        if (!repo) continue;
        const group = byRepo.get(repo);
        if (group) group.push(thread);
        else byRepo.set(repo, [thread]);
      }

      for (const [repo, group] of byRepo) {
        if (this.closed) return;
        let openByBranch: Map<string, PullRequestInfo> | undefined;
        // One question for the whole list: each of its answers is as old as that.
        const asked = ++this.prAsked;
        if (group.length >= 2 && github.listOpen) {
          openByBranch = await github.listOpen(repo).catch(() => undefined);
        }
        for (const thread of group) {
          if (this.closed) return;
          const listed = openByBranch?.get(thread.workspace!.branch);
          const taken = thread.workspace!.pullRequest;
          // A pull request taken over is the one of its number, never another of its branch.
          const found = listed && (!taken || listed.number === taken) ? listed : undefined;
          if (found) {
            await this.notePullRequest(thread.id, found, asked).catch(() => undefined);
          } else {
            // Either single PR in repo, `listOpen` unavailable/failed, or PR left the open list
            // (merged, closed, or past the list cap): ask GitHub directly for this branch.
            await this.pullRequest(thread.id).catch(() => undefined);
          }
        }
      }
    } finally {
      this.watching = false;
    }
  }

  /**
   * Merges the pull request of the thread's branch, when it is still the one the user saw:
   * same number, same last commit. Returns it as it is afterwards.
   */
  async mergePullRequest(
    threadId: string,
    number: number,
    head: string,
  ): Promise<PullRequestInfo | undefined> {
    const on = await this.branchOnGithub(threadId);
    if (!on) throw new Error(NO_GITHUB("merger depuis MoonAgentic"));
    const pr = await on.github.find(on.repo, on.ref);
    if (!pr || pr.number !== number)
      throw new Error("Cette pull request n'est plus celle de la branche du fil.");
    if (pr.state !== "open") {
      throw new Error(
        pr.state === "draft"
          ? "Cette pull request est un brouillon : marque-la prête sur GitHub d'abord."
          : "Cette pull request n'est plus ouverte.",
      );
    }
    if (pr.head !== head)
      throw new Error("La branche a reçu de nouveaux commits : relis l'état avant de merger.");
    if (pr.conflicts) throw new Error("Cette pull request a des conflits avec sa branche de base.");
    this.activity.hint(threadId, "toi", "merge");
    try {
      await on.github.merge(on.repo, number, head);
      const asked = ++this.prAsked;
      const after = await on.github.find(on.repo, String(number));
      await this.notePullRequest(threadId, after, asked);
      return after;
    } catch (error) {
      this.activity.clearHint(threadId, "merge");
      throw error;
    }
  }

  /** The pull request at this github.com address, for a link that shows its state. */
  async pullRequestAt(url: string): Promise<PullRequestInfo | undefined> {
    const at = parsePullRequestUrl(url);
    if (!at) throw new Error("Ce n'est pas l'adresse d'une pull request GitHub.");
    return (await this.pullRequests())?.find(at.repo, String(at.number));
  }

  /**
   * Puts the thread's files back as they were just before this message, and removes the
   * message and everything after it. The agent then starts over from what is left.
   */
  async restore(threadId: string, itemId: string): Promise<void> {
    const workspace = this.requireLiveThread(threadId).workspace;
    const item = this.store.getItem(threadId, itemId);
    const tree = item?.kind === "user" ? item.checkpoint : undefined;
    if (!workspace || !tree) throw new Error("Ce message n'a pas de point de retour.");
    await this.exclusive(threadId, "Attends la fin du retour en arrière.", async () => {
      // The agent stops first, so nothing it started holds a file about to change (Windows).
      await this.forgetSession(threadId);
      // What the step back takes away is kept first: the last turn's files and those put
      // there by hand since are in no message's checkpoint. Without it, no step back.
      try {
        await saveCheckpoint(workspace.path, undoneRef(threadId, Date.now()));
      } catch (error) {
        throw new Error(
          `Retour en arrière annulé : les fichiers actuels n'ont pas pu être gardés d'abord (${describe(error)}).`,
        );
      }
      // Files and messages go back together: written down first, a step back that a stop
      // cuts in half is finished when the server starts again.
      this.setPendingRestore(threadId, { itemId, tree });
      try {
        await this.finishRestore(threadId, workspace, { itemId, tree });
      } catch (error) {
        // A failure the user sees is theirs to retry: it is not replayed at the next start.
        this.setPendingRestore(threadId, undefined);
        throw error;
      }
    });
  }

  private pendingRestores(): Record<string, PendingRestore> {
    return this.store.recordSetting(
      "pendingRestores",
      (r): r is PendingRestore =>
        isRecord(r) && typeof r.itemId === "string" && typeof r.tree === "string",
    );
  }

  private setPendingRestore(threadId: string, restore: PendingRestore | undefined): void {
    const { [threadId]: _done, ...others } = this.pendingRestores();
    this.store.setSetting("pendingRestores", restore ? { ...others, [threadId]: restore } : others);
  }

  /** Finishes the steps back that were under way when the server stopped. */
  private async finishRestores(): Promise<void> {
    for (const [threadId, restore] of Object.entries(this.pendingRestores())) {
      const workspace = this.store.getThread(threadId)?.workspace;
      if (!workspace) {
        this.setPendingRestore(threadId, undefined);
        continue;
      }
      await this.exclusive(threadId, "Attends la fin du retour en arrière.", () =>
        this.finishRestore(threadId, workspace, restore),
      ).catch(() => undefined);
    }
  }

  private async finishRestore(
    threadId: string,
    workspace: Workspace,
    { itemId, tree }: PendingRestore,
  ): Promise<void> {
    this.flushText(threadId);
    await restoreCheckpoint(workspace.path, tree);
    // The messages, the thread and the note of the step back change together, or not at all.
    const { removed, thread } = this.store.transaction(() => {
      const removed = this.store.removeItemsFrom(threadId, itemId);
      // Going back to before a move keeps the thread in its project: the move stays told.
      const moved = removed.find((i) => i.kind === "moved");
      if (moved) this.store.putItem(threadId, moved);
      // Going back before a hand-off goes back to the agent of that time, on its defaults.
      const handoff = removed.find((i) => i.kind === "handoff");
      // The agent's plan shown atop the thread was one of the messages gone: the one still
      // there before it takes its place, or none.
      const kept = this.store.getThread(threadId)?.plan;
      const planGone = !!kept?.item && removed.some((i) => i.id === kept.item);
      const before = planGone
        ? this.store.listItems(threadId).findLast((i) => i.kind === "plan")
        : undefined;
      const thread = this.store.updateThread(threadId, {
        ...(planGone
          ? {
              plan:
                before?.kind === "plan" && before.entries.length
                  ? { entries: before.entries, from: "agent" as const, item: before.id }
                  : undefined,
            }
          : {}),
        status: "idle",
        usage: undefined,
        error: null,
        ...(handoff
          ? {
              agentId: handoff.from,
              model: undefined,
              settings: undefined,
              settingsApplied: undefined,
              canCompact: undefined,
              commands: undefined,
            }
          : {}),
      });
      this.setPendingRestore(threadId, undefined);
      return { removed, thread };
    });
    // What waited to be written came after the message gone back to: it goes with the rest,
    // and so does the end of a turn that waited, which would put the thread back as it was.
    this.dropHeld(threadId);
    // The images of the messages taken out go too: the composer got them back to send again.
    this.attachments.remove(
      threadId,
      removed.flatMap((i) => (i.kind === "user" ? (i.images ?? []).map((image) => image.id) : [])),
    );
    this.broadcast({ type: "thread", thread });
    this.timelineCut(threadId);
    // A ref left behind only keeps an old tree alive, so failing here is harmless.
    await dropCheckpoints(
      workspace.path,
      removed.flatMap((i) =>
        // Those from before a move share the move's ref, which stays for the others.
        i.kind === "user" && i.checkpoint && !i.beforeMove ? [checkpointRef(threadId, i.id)] : [],
      ),
    ).catch(() => undefined);
  }

  /**
   * Puts a thread away: its agent stops and its worktree goes, after its files, uncommitted
   * ones included, are kept in git. Bringing it back puts the worktree and the files back.
   */
  async setArchived(threadId: string, archived: boolean): Promise<void> {
    if (archived && this.requireThread(threadId).kind === "coordinator")
      throw new Error(
        "Le coordinateur ne se résout pas : archive sa conversation dans Paramètres du projet › Avancée.",
      );
    if (archived) this.refuseGroupAtWork(threadId);
    // A review goes to the archive whole, and comes back whole: never its thread alone.
    const members = this.childThreads(threadId);
    const order = archived ? [...members, threadId] : [threadId, ...members.reverse()];
    await this.wholeGroup(
      order,
      archived ? "Attends que ces fils soient rangés." : "Attends que ces fils reviennent.",
      (id) => this.setOneArchived(id, archived),
    );
  }

  /** Whether the thread runs a review still at work, or is one of its threads. */
  private groupActive(threadId: string): boolean {
    return this.reviews.isActive(threadId);
  }

  private refuseGroupAtWork(threadId: string): void {
    if (this.reviews.isActive(threadId)) throw new Error(REVIEW_AT_WORK);
  }

  /**
   * The threads listed behind this one, such as its review's reviewers, those working in
   * another thread's folder first: they leave it before it goes.
   */
  private childThreads(parentId: string): string[] {
    return this.store
      .listThreads()
      .filter((t) => t.parentId === parentId)
      .sort((a, b) => Number(!a.worksIn) - Number(!b.worksIn))
      .map((t) => t.id);
  }

  private async setOneArchived(threadId: string, archived: boolean): Promise<void> {
    const thread = this.requireThread(threadId);
    if (!!thread.archived === archived) return;
    const project = this.store.getProject(thread.projectId);
    await this.exclusive(threadId, "Attends que le fil soit rangé.", async () => {
      if (!archived) {
        const live = this.requireThread(threadId);
        if (!live.archived) return;
        // Another thread took the pull request over while this one was in the archive, or is
        // concurrently unarchiving it right now (even if this thread originated the branch).
        const branch = live.workspace?.branch;
        if (branch) {
          const on = this.threadOnPullRequest(live.projectId, branch, threadId);
          const prNumber = live.workspace?.pullRequest ?? on?.workspace?.pullRequest;
          if (prNumber) {
            this.noThreadOn(live.projectId, { number: prNumber, branch }, threadId);
          }
        }
        this.unarchiving.add(threadId);
        try {
          // Its folder comes back first: if that fails, the thread stays in the archive as it was.
          if (live.workspace?.base && project) await this.prepareWorkspace(threadId, project);
          this.updateThread(threadId, { archived: false });
        } finally {
          this.unarchiving.delete(threadId);
        }
        return;
      }
      const places = this.store.listThreadPlaces();
      await this.releaseFolder(threadId, places);
      await this.forgetSession(threadId);
      const workspace = this.store.getThread(threadId)?.workspace;
      if (
        workspace?.base &&
        project &&
        this.ownFolder(threadId, workspace.path, places) &&
        existsSync(workspace.path)
      ) {
        // Written down before the folder goes: a stop in between loses nothing. The files
        // git ignores one by one go with it (`.env.local`), as the folder is all they had.
        // Not saved again after a removal cut short: what it left is not all the thread had.
        const kept =
          workspace.archivedTree ??
          (await saveCheckpoint(workspace.path, archiveRef(threadId), true));
        this.updateThread(threadId, { workspace: { ...workspace, archivedTree: kept } });
        try {
          await removeWorktree(project.path, workspace.path, {
            deferDelete: (trashName, done) => this.deferWorktreeDelete(trashName, done),
          });
        } catch (error) {
          // The folder stays in use (Windows): the thread stays out of the archive, its files
          // as they are if none went. Otherwise they are those of the checkpoint from now
          // on, which stays written down and comes back with the thread's next step.
          if (await matchesCheckpoint(workspace.path, kept, true).catch(() => false)) {
            const { archivedTree: _whole, ...asItWas } = workspace;
            this.updateThread(threadId, { workspace: asItWas });
          }
          throw error;
        }
      }
      this.updateThread(threadId, { archived: true, status: "idle" });
      this.dropLog(threadId);
    });
  }

  /**
   * Deletes the thread, its timeline and its worktree. Its branch stays in the repository,
   * with the commits on it, so no committed work is lost.
   */
  async deleteThread(threadId: string): Promise<void> {
    this.requireThread(threadId);
    // A review is deleted whole: its reviewers' threads would be left without it.
    const members = this.childThreads(threadId);
    if ([threadId, ...members].some((id) => this.turns.has(id)))
      throw new Error(
        members.length
          ? "Arrête d'abord les agents de ces fils."
          : "Arrête d'abord l'agent de ce fil.",
      );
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
      if (ids.some((id) => this.turns.has(id)))
        throw new Error("Arrête d'abord les agents de ces fils.");
      const held = ids.find((id) => this.busy.has(id));
      if (held) throw new Error(this.busy.get(held));
      for (const id of ids) this.busy.set(id, reason);
    }
    try {
      for (const id of ids) {
        // Its own step holds it from here.
        if (this.busy.get(id) === reason) this.busy.delete(id);
        await each(id);
      }
    } finally {
      for (const id of ids) if (this.busy.get(id) === reason) this.busy.delete(id);
    }
  }

  /**
   * `threads`, when given, are all the threads there are: a project's removal reads them
   * once for all of its own, instead of once for each.
   */
  private async deleteOneThread(threadId: string, threads?: ThreadPlace[]): Promise<void> {
    const thread = this.requireThread(threadId);
    await this.exclusive(threadId, "Attends la fin de la suppression.", async () => {
      this.deletingThreads.add(threadId);
      try {
        await this.releaseFolder(threadId, threads);
        await this.forgetSession(threadId);
        this.settlePermissions(threadId);
        const project = this.store.getProject(thread.projectId);
        const workspace = thread.workspace;
        if (workspace && project) {
          if (this.ownFolder(threadId, workspace.path, threads)) {
            await removeWorktree(project.path, workspace.path, {
              deferDelete: (trashName, done) => this.deferWorktreeDelete(trashName, done),
            });
          }
          await dropRefs(project.path, `refs/moonagentic/${threadId}/`).catch(() => undefined);
        }
        // Drop pending drafts and held writes before yielding across deletion batches so
        // neither flushAll() nor storage recovery writes items back into a deleted thread.
        clearTimeout(this.drafts.get(threadId)?.timer);
        this.drafts.delete(threadId);
        this.dropHeld(threadId);
        this.prKept.delete(threadId);
        this.takenPrHeads.delete(threadId);
        // A long timeline goes a stretch at a time, the latest first, so screens are answered
        // meanwhile: in one go, 20 000 messages held the server half a second.
        // Their room goes back to the disk a stretch at a time too.
        for (;;) {
          const more = this.store.deleteSomeItems(threadId, DELETE_BATCH);
          while (this.store.shrink(SHRINK_PAGES)) await nextTurn();
          if (!more) break;
          await nextTurn();
        }
        this.setPendingRestore(threadId, undefined);
        this.dropLog(threadId);
        this.threadGrants.delete(threadId);
        this.lastTurnIds.delete(threadId);
        this.greenTold.delete(threadId);
        this.quotaThreads.delete(threadId);
        this.quotaRetryAt.delete(threadId);
        this.coordinators.forget(threadId);
        this.forgetWait(threadId);
        this.attachments.forget(threadId);
        await this.published.forget(threadId);
        const released = this.store.deleteThread(threadId);
        this.broadcast({ type: "threadRemoved", threadId });
        // A coordinator's threads go on, with no one to report to until the next one.
        for (const thread of released) this.broadcast({ type: "thread", thread });
      } finally {
        this.deletingThreads.delete(threadId);
      }
    });
  }

  /** Removes the project and its threads from MoonAgentic; its folder is left as it is. */
  async removeProject(projectId: string): Promise<void> {
    if (!this.store.getProject(projectId)) throw new Error("Projet introuvable.");
    if (this.removingProjects.has(projectId))
      throw new Error("Ce projet est déjà en cours de retrait.");
    const all = this.store.listThreadPlaces();
    const threads = all.filter((t) => t.projectId === projectId);
    if (
      threads.some((t) => this.turns.has(t.id) || this.busy.has(t.id) || this.groupActive(t.id))
    ) {
      throw new Error("Un fil de ce projet travaille encore : arrête-le d'abord.");
    }
    // No new thread, message or step starts in the project while it goes, and closing waits.
    const reason = "Attends la fin du retrait du projet.";
    this.removingProjects.add(projectId);
    for (const thread of threads) this.busy.set(thread.id, reason);
    const step = (async () => {
      // A review's reviewers go before the thread whose folder they work in.
      const order = [...threads].sort((a, b) => Number(!a.worksIn) - Number(!b.worksIn));
      // Read once: each thread's removal reading them all again held the server for
      // seconds with a few thousand threads. A thread made meanwhile is in another project.
      const left = new Map(all.map((t) => [t.id, t]));
      for (const thread of order) {
        this.busy.delete(thread.id);
        await this.deleteOneThread(thread.id, [...left.values()]);
        left.delete(thread.id);
        // Screens are answered between two threads.
        await nextTurn();
      }
      this.store.deleteProject(projectId);
      this.catalog.projectRemoved(projectId);
      this.gitProjects.delete(projectId);
      this.githubRemotes.delete(projectId);
      this.locks.forget(projectId);
      this.broadcast({ type: "projectRemoved", projectId });
    })();
    this.steps.add(step);
    try {
      await step;
    } finally {
      this.steps.delete(step);
      this.removingProjects.delete(projectId);
      for (const thread of threads)
        if (this.busy.get(thread.id) === reason) this.busy.delete(thread.id);
    }
  }

  /** Only folders MoonAgentic made for a thread are ever removed. */
  private isOurWorktree(dir: string): boolean {
    return this.ourFolder(dir) !== undefined;
  }

  /** Hands the thread to another agent between turns; it gets the conversation so far. */
  async switchAgent(threadId: string, agentId: string): Promise<void> {
    const thread = this.requireLiveThread(threadId);
    if (thread.agentId === agentId) return;
    this.agents.launch(agentId);
    await this.exclusive(threadId, "Attends la fin du changement d'agent.", async () => {
      await this.forgetSession(threadId);
      // The new agent offers its own models and settings, so its defaults apply.
      this.updateThread(threadId, {
        agentId,
        model: undefined,
        settings: undefined,
        settingsApplied: undefined,
        usage: undefined,
        canCompact: undefined,
        commands: undefined,
        status: "idle",
        error: null,
      });
      // Switching again before any message only changes where the last hand-off leads.
      this.flushText(threadId);
      const last = this.store.lastItem(threadId);
      if (last?.kind === "handoff" && last.from === agentId) {
        this.store.removeItemsFrom(threadId, last.id);
        this.timelineCut(threadId);
      } else if (last?.kind === "handoff") {
        this.putItem(threadId, { ...last, to: agentId });
      } else {
        this.putItem(threadId, {
          id: `handoff:${randomUUID()}`,
          kind: "handoff",
          from: thread.agentId,
          to: agentId,
          at: Date.now(),
        });
      }
    });
  }

  /** The project's rules for a quota that runs out, once set. */
  private quotaRules(projectId: string): ProjectQuotaRules | undefined {
    return this.store.getSetting<Record<string, ProjectQuotaRules>>(PROJECT_QUOTA, {})[projectId];
  }

  /** The words a model goes by, for the quota windows: its id and the name its agent gives. */
  private modelNames(agentId: string, model: string): (string | undefined)[] {
    const name = this.store.getAgentModels(agentId)?.models.find((c) => c.id === model)?.name;
    return [model, name];
  }

  /** When the figures, or else the agent's own words, say this model's quota is back. */
  private quotaBackAt(ref: FavoriteRef, said: string, now = Date.now()): number | undefined {
    const left = spentUntil(
      this.quotas.get(ref.agentId),
      this.modelNames(ref.agentId, ref.model),
      now,
    );
    return (left && left.until) || resetFromText(said, now);
  }

  private setThreadQuota(threadId: string, quota: ThreadQuota | null): void {
    if (!this.store.getThread(threadId)) return;
    this.updateThread(threadId, { quota });
    if (quota) this.quotaThreads.add(threadId);
    else {
      this.quotaThreads.delete(threadId);
      this.quotaRetryAt.delete(threadId);
    }
  }

  /** The user picked a model or an agent themselves: the thread is no longer on a fallback. */
  private dropRelief(threadId: string): void {
    if (this.store.getThread(threadId)?.quota?.state === "relief")
      this.setThreadQuota(threadId, null);
  }

  /** After a turn that went through on a fallback that does not go back: just its model now. */
  private settleRelief(threadId: string): void {
    const thread = this.store.getThread(threadId);
    const relief = thread?.quota?.state === "relief" ? thread.quota : undefined;
    if (!thread || !relief) return;
    if (relief.byRole || this.quotaRules(thread.projectId)?.fallback?.back) {
      // It went through: the fallbacks that ran out before may be tried again next time.
      if (relief.tried) {
        const { tried: _tried, ...kept } = relief;
        this.wrote(() => this.setThreadQuota(threadId, kept));
      }
      return;
    }
    this.wrote(() => this.setThreadQuota(threadId, null));
  }

  /**
   * Called as a turn ends, before anything else goes on: when its quota stopped it, the
   * project's rules say what follows. A fallback with quota left takes over at once and goes
   * on; with none, the thread waits on its own model for the reset, when the project asks;
   * the user's other messages wait meanwhile. True when it took the thread's next step.
   * Reviews keep their own way of handling a failure.
   */
  private onQuotaStop(threadId: string): boolean {
    const thread = this.store.getThread(threadId);
    if (!thread || thread.archived || thread.parentId || thread.role) return false;
    if (thread.prReview) return false;
    const ended = this.asEnded(thread);
    const error = ended.status === "error" ? ended.error : undefined;
    const turn = this.lastTurn(threadId);
    const answer = turn.some((i) => i.kind === "tool")
      ? undefined
      : turn
          .flatMap((i) => (i.kind === "agent" ? [i.text] : []))
          .join("\n")
          .trim();
    if (!quotaStopped(error, answer)) return false;
    const rules = this.quotaRules(thread.projectId);
    const said = [error, answer].filter(Boolean).join("\n");
    const now = Date.now();
    const spent: FavoriteRef = { agentId: thread.agentId, model: thread.model ?? "" };
    const relief = thread.quota?.state === "relief" ? thread.quota : undefined;
    // On a fallback, its own model is the one to come back to.
    const own = relief?.from ?? spent;
    const ownBack = relief ? relief.back : this.quotaBackAt(spent, said, now);
    // Every fallback that ran out since the thread left its own model: never one twice.
    const tried = relief ? [...(relief.tried ?? []), relief.to] : [];
    const options = {
      tried: relief ? [relief.from, ...tried] : [],
      installed: (agentId: string) =>
        !!this.catalog.list().find((a) => a.id === agentId && a.available),
      quota: (agentId: string) => this.quotas.get(agentId),
      names: (agentId: string, model: string) => this.modelNames(agentId, model),
      now,
    };
    // The project's own list first, then the backup of the role the thread works in.
    const listed = nextFallback(rules, spent, options);
    const backup = listed ? undefined : this.roleBackupOf(thread, own);
    const next = listed ?? (backup && nextFallback(backup, spent, options));
    if (next) {
      const byRole = !listed;
      const back = byRole || rules?.fallback?.back ? ownBack : undefined;
      this.runQuotaStep(threadId, () => this.takeOver(threadId, own, next, back, tried, byRole));
      return true;
    }
    if (rules?.resume) {
      this.runQuotaStep(threadId, () => this.waitForQuota(threadId, own, ownBack));
      return true;
    }
    // Nothing to do but say it: a thread left on a spent fallback goes back to its own model.
    if (relief) this.runQuotaStep(threadId, () => this.putBack(threadId, own));
    return false;
  }

  /**
   * The backup of the role a thread works in (Réglages › Préférences), as a list of one
   * fallback that goes back: undefined when its role has none, or it is the thread's own model.
   */
  private roleBackupOf(thread: Thread, own: FavoriteRef): ProjectQuotaRules | undefined {
    const { model: _current, ...rest } = thread;
    const backup = roleBackup(
      this.coordinators.coordinatorSettings(),
      { ...rest, agentId: own.agentId, ...(own.model ? { model: own.model } : {}) },
      this.catalog.list(),
    );
    if (!backup) return undefined;
    return {
      fallback: {
        on: true,
        back: true,
        models: [{ agentId: backup.agentId, model: backup.model ?? "" }],
      },
    };
  }

  /** Runs one step of a thread's quota handling, kept for `close` to wait on. */
  private runQuotaStep(threadId: string, work: () => Promise<void>): void {
    if (this.quotaActing.has(threadId)) return;
    this.quotaActing.add(threadId);
    const step = work()
      .catch((error: unknown) => {
        if (!this.closed && !this.storageFailed(error)) console.error("Quota :", error);
      })
      .finally(() => this.quotaActing.delete(threadId));
    this.steps.add(step);
    void step.finally(() => this.steps.delete(step));
  }

  /** Puts the thread on a model, changing agent when it is another one's. */
  private async putOn(threadId: string, ref: FavoriteRef): Promise<void> {
    const thread = this.requireLiveThread(threadId);
    if (thread.agentId !== ref.agentId) {
      await this.switchAgent(threadId, ref.agentId);
      // The new agent starts on it: its models may not be known before its first start.
      if (ref.model) this.updateThread(threadId, { model: ref.model });
    } else if (ref.model && thread.model !== ref.model) {
      await this.setModel(threadId, ref.model);
    }
  }

  /** The fallback takes over, and the agent goes on where the quota stopped it. */
  private async takeOver(
    threadId: string,
    own: FavoriteRef,
    to: FavoriteRef,
    back: number | undefined,
    tried: FavoriteRef[],
    byRole = false,
  ): Promise<void> {
    await this.putOn(threadId, to);
    // Noted even when the server stops meanwhile (it waits for this step): the note is all
    // that remembers the thread's own model, and the next start brings it back to it.
    this.setThreadQuota(threadId, {
      state: "relief",
      from: own,
      to,
      since: Date.now(),
      ...(back ? { back } : {}),
      ...(tried.length ? { tried } : {}),
      ...(byRole ? { byRole: true as const } : {}),
    });
    if (byRole && !back) this.quotaRetryAt.set(threadId, Date.now() + UNKNOWN_RESET_RETRY_MS);
    if (this.closed) return;
    this.send(threadId, RESUME_TEXT, undefined, undefined, undefined, true);
  }

  /** The thread waits on its own model for its quota, to start again by itself. */
  private async waitForQuota(
    threadId: string,
    own: FavoriteRef,
    until: number | undefined,
  ): Promise<void> {
    await this.putOn(threadId, own);
    if (this.closed) return;
    this.setThreadQuota(threadId, {
      state: "wait",
      agentId: own.agentId,
      ...(own.model ? { model: own.model } : {}),
      since: Date.now(),
      ...(until ? { until } : {}),
    });
    if (!until) this.quotaRetryAt.set(threadId, Date.now() + UNKNOWN_RESET_RETRY_MS);
  }

  /** Back on its own model, with nothing more to do about the quota. */
  private async putBack(threadId: string, own: FavoriteRef): Promise<void> {
    await this.putOn(threadId, own);
    this.setThreadQuota(threadId, null);
  }

  /**
   * « Attendre »: the thread leaves its fallback, its turn there stopped, and waits on its own
   * model for its quota, to start again by itself.
   */
  private async waitInsteadOfFallback(threadId: string): Promise<void> {
    const thread = this.requireLiveThread(threadId);
    const relief = thread.quota?.state === "relief" ? thread.quota : undefined;
    if (!relief) throw new Error("Ce fil n'est pas sur un modèle de secours.");
    if (this.quotaActing.has(threadId)) throw new Error("Attends la fin du changement de modèle.");
    // Held while its turn stops: no tick puts it back meanwhile.
    this.quotaActing.add(threadId);
    try {
      const turn = this.turns.get(threadId);
      if (turn) {
        await this.cancel(threadId);
        await turn.catch(() => undefined);
      }
      // Something else may have moved it meanwhile: a message, a model picked, a removal.
      const now = this.store.getThread(threadId);
      if (
        !now ||
        now.archived ||
        now.quota?.state !== "relief" ||
        this.turns.has(threadId) ||
        this.busy.has(threadId)
      ) {
        return;
      }
      await this.waitForQuota(threadId, relief.from, relief.back);
    } finally {
      this.quotaActing.delete(threadId);
    }
  }

  private startQuotaTick(everyMs: number): void {
    const later = Date.now() + UNKNOWN_RESET_RETRY_MS;
    for (const thread of this.store.listThreads()) {
      if (!thread.quota) continue;
      this.quotaThreads.add(thread.id);
      // With no time given, it is tried again later, not on each restart.
      const at = thread.quota.state === "wait" ? thread.quota.until : thread.quota.back;
      if (at === undefined) this.quotaRetryAt.set(thread.id, later);
    }
    if (everyMs <= 0) return;
    this.quotaTimer = setInterval(() => void this.quotaTick(), everyMs);
    this.quotaTimer.unref();
    void this.quotaTick();
  }

  /**
   * Looks at each thread that waits on a quota or runs on a fallback that goes back: once its
   * own model has quota again, the waiting one starts again and the other goes back to it.
   * The figures, when readable, have the last word on whether the quota is back.
   */
  async quotaTick(now = Date.now()): Promise<void> {
    for (const threadId of Array.from(this.quotaThreads)) {
      if (this.closed) return;
      const thread = this.store.getThread(threadId);
      const quota = thread?.quota;
      if (!thread || !quota || thread.archived) {
        // Archived on its fallback, it keeps the note of its own model: taken out of the
        // archive, it goes back to it as any other.
        if (thread?.archived && quota?.state === "relief") continue;
        if (thread?.quota) this.setThreadQuota(threadId, null);
        else this.quotaThreads.delete(threadId);
        continue;
      }
      if (this.quotaActing.has(threadId) || this.turns.has(threadId) || this.busy.has(threadId)) {
        continue;
      }
      if (
        quota.state === "relief" &&
        !quota.byRole &&
        !this.quotaRules(thread.projectId)?.fallback?.back
      ) {
        continue;
      }
      const own: FavoriteRef =
        quota.state === "wait" ? { agentId: quota.agentId, model: quota.model ?? "" } : quota.from;
      const at = quota.state === "wait" ? quota.until : quota.back;
      const due = at !== undefined ? at + RESET_MARGIN_MS : this.quotaRetryAt.get(threadId);
      if (due !== undefined && now < due) continue;
      if (now - quota.since > GIVE_UP_AFTER_MS) {
        // Waiting, it is on its own model already; on a fallback, it goes back to it, or
        // nothing would remember that model any more.
        if (quota.state === "wait") this.setThreadQuota(threadId, null);
        else this.runQuotaStep(threadId, () => this.putBack(threadId, own));
        continue;
      }
      // The figures may say it is not back yet, and when it will be. The thread is held
      // meanwhile, and looked at again after: the user may have moved it in between.
      this.quotaActing.add(threadId);
      try {
        await this.quotas.refresh(own.agentId, RESET_MARGIN_MS).catch(() => undefined);
      } finally {
        this.quotaActing.delete(threadId);
      }
      if (this.closed) return;
      const after = this.store.getThread(threadId);
      if (
        !after ||
        after.archived ||
        JSON.stringify(after.quota) !== JSON.stringify(quota) ||
        this.turns.has(threadId) ||
        this.busy.has(threadId)
      ) {
        continue;
      }
      const left = spentUntil(
        this.quotas.get(own.agentId),
        this.modelNames(own.agentId, own.model),
        now,
      );
      if (left) {
        if (left.until && left.until !== at) {
          this.setThreadQuota(
            threadId,
            quota.state === "wait"
              ? { ...quota, until: left.until }
              : { ...quota, back: left.until },
          );
        } else if (!left.until) {
          this.quotaRetryAt.set(threadId, now + UNKNOWN_RESET_RETRY_MS);
        }
        continue;
      }
      // Unknown figures and no time given: tried now, and again later if it stops again.
      if (at === undefined) this.quotaRetryAt.set(threadId, now + UNKNOWN_RESET_RETRY_MS);
      if (quota.state === "wait") {
        this.setThreadQuota(threadId, null);
        try {
          this.resume(threadId);
        } catch (error) {
          if (!this.storageFailed(error)) console.error("Reprise après le quota :", error);
        }
      } else {
        this.runQuotaStep(threadId, () => this.putBack(threadId, own));
      }
    }
  }

  /**
   * Takes a conversation started outside any project (« Discussions ») into a project, between
   * two turns. Its agent starts again there, in that project's folder, with the conversation so
   * far and the project's memory. A copy of work it had in « Discussions » is kept in git first.
   */
  async moveThread(threadId: string, projectId: string): Promise<void> {
    const thread = this.requireLiveThread(threadId);
    if (thread.projectId === projectId) return;
    if (!this.isDiscussions(thread.projectId)) {
      throw new Error("Seule une discussion hors projet se déplace dans un projet.");
    }
    // A project has one coordinator, which leads its own threads only; a review goes whole.
    if (thread.kind === "coordinator") throw new Error("Un coordinateur reste dans son projet.");
    if (thread.parentId) throw new Error("Un relecteur reste dans le projet de sa revue.");
    // Its coordinator gives it its brief when a place frees: it leaves that coordinator.
    if (thread.held) throw new Error("Ce fil attend son tour : déplace-le une fois lancé.");
    const from = this.store.getProject(thread.projectId);
    // Asked again after each wait: the project can be removed or locked meanwhile.
    const checkTarget = () => {
      if (!this.store.getProject(projectId) || this.removingProjects.has(projectId)) {
        throw new Error("Projet introuvable.");
      }
      if (this.isDiscussions(projectId)) throw new Error("Choisis un projet.");
      if (this.locks.isLocked(projectId)) throw new Error("Ce projet est verrouillé.");
    };
    checkTarget();
    await this.exclusive(threadId, "Attends la fin du déplacement.", async () => {
      await this.releaseFolder(threadId);
      await this.forgetSession(threadId);
      checkTarget();
      const workspace = this.store.getThread(threadId)?.workspace;
      if (
        workspace?.base &&
        from &&
        this.ownFolder(threadId, workspace.path) &&
        existsSync(workspace.path)
      ) {
        // Written down before the folder goes, as for a resolved thread: should the project
        // go away meanwhile, the conversation stays where it was and gets its files back.
        const kept =
          workspace.archivedTree ??
          (await saveCheckpoint(workspace.path, archiveRef(threadId), true));
        this.updateThread(threadId, { workspace: { ...workspace, archivedTree: kept } });
        await removeWorktree(from.path, workspace.path);
      }
      // Nothing waits between this last look and the move itself.
      checkTarget();
      this.store.moveThread(threadId, projectId);
      // What was allowed « pour ce fil » outside any project is asked again in the project.
      this.threadGrants.delete(threadId);
      // In a git project the thread gets a branch of its own, like a thread started there:
      // its messages from before can then go back to the files as they were at the move.
      // Elsewhere it works in the project's folder, with no step back, as threads there do.
      const project = this.store.getProject(projectId)!;
      const own = this.withGit(project).git
        ? this.ownWorkspace(this.requireThread(threadId).title, threadId)
        : undefined;
      this.updateThread(threadId, {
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
          await this.prepareWorkspace(threadId, project);
          const made = this.store.getThread(threadId)?.workspace;
          if (made) tree = await saveCheckpoint(made.path, movedRef(threadId));
        } catch {
          // Its folder is made at its next message instead; what came before has no way back.
        }
      }
      this.flushText(threadId);
      this.store.transaction(() => {
        for (const item of this.store.listItems(threadId)) {
          if (item.kind !== "user") continue;
          // The checkpoints of before were trees of the other folder's repository.
          const { checkpoint: _other, beforeMove: _was, ...rest } = item;
          this.store.putItem(
            threadId,
            tree ? { ...rest, checkpoint: tree, beforeMove: true } : rest,
          );
        }
        // With the rest: a stop in between leaves both or neither, and screens get one timeline.
        this.store.putItem(threadId, {
          id: `moved:${randomUUID()}`,
          kind: "moved",
          projectId,
          name: plainLabel(project.name),
          at: Date.now(),
        });
      });
      this.timelineCut(threadId);
    });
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
    if (!duringTurn && this.turns.has(threadId))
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

  /** Stops the thread's agent and forgets its session, so the next turn starts a new one. */
  private async forgetSession(threadId: string): Promise<void> {
    const stopped = this.pool.stop(threadId);
    // Its bridge stops with it: what it held opens nothing any more.
    this.coordinators.dropCoordinatorAccess(threadId);
    await stopped;
    this.store.setSessionId(threadId, null);
  }

  /** Every permission request still waiting for the user, oldest first. */
  private pendingRequests(): PendingRequest[] {
    return [...this.pendingPermissions].flatMap(([itemId, pending]): PendingRequest[] => {
      const item = this.itemOf(pending.threadId, itemId);
      if (item?.kind !== "permission" || item.outcome !== null) return [];
      return [
        {
          threadId: pending.threadId,
          itemId,
          title: item.title,
          options: item.options,
          at: item.at,
        },
      ];
    });
  }

  /** Every question an agent holds its turn on, oldest first. */
  private pendingQuestions(): PendingQuestion[] {
    return [...this.pendingForms.keys()].flatMap((itemId): PendingQuestion[] => {
      const threadId = this.pendingPermissions.get(itemId)?.threadId;
      const item = threadId ? this.itemOf(threadId, itemId) : undefined;
      if (!threadId || item?.kind !== "tool" || item.form !== "open" || !item.questions) return [];
      return [{ threadId, itemId, questions: item.questions, at: item.at }];
    });
  }

  private broadcastRequests(): void {
    this.broadcast({ type: "requests", requests: this.pendingRequests() });
    this.broadcast({ type: "questions", questions: this.pendingQuestions() });
  }

  setPermissionMode(threadId: string, permissionMode: PermissionMode): void {
    this.requireThread(threadId);
    this.updateThread(threadId, { permissionMode });
    // What already waits is weighed again: a request the new access lets through is answered
    // now, as it would have been had it been asked after the change, instead of being shown
    // to the user again.
    this.answerWhatNowPasses([threadId]);
  }

  /** Answers the open requests of these threads that their access now lets through. */
  private answerWhatNowPasses(threadIds: string[]): void {
    for (const [itemId, pending] of this.pendingPermissions) {
      if (!pending.asked || !threadIds.includes(pending.threadId)) continue;
      const thread = this.store.getThread(pending.threadId);
      if (!thread) continue;
      const optionId = this.passesOnItsOwn(thread, pending.asked.request, pending.asked.folder);
      // An agent's option spelled like « Autoriser pour ce fil » must not grant anything.
      if (optionId && optionId !== THREAD_GRANT_OPTION)
        this.respondToPermission(pending.threadId, itemId, optionId, undefined, true);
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
    /** Answered by MoonAgentic, the thread's new access letting it through: not by the user. */
    auto = false,
  ): void {
    const pending = this.pendingPermissions.get(itemId);
    const item = this.itemOf(threadId, itemId);
    if (!pending || pending.threadId !== threadId || item?.kind !== "permission") {
      throw new Error("Cette demande n'attend plus de réponse.");
    }
    if (!item.options.some((o) => o.optionId === optionId)) throw new Error("Choix inconnu.");
    this.pendingPermissions.delete(itemId);
    this.activity.permission(
      this.store.getThread(threadId),
      item,
      item.options.find((o) => o.optionId === optionId),
      auto,
    );
    if (optionId === THREAD_GRANT_OPTION && pending.grant) {
      const grants = this.threadGrants.get(threadId) ?? new Set<string>();
      grants.add(pending.grant.key);
      this.threadGrants.set(threadId, grants);
    }
    if (followUp?.trim() && this.turns.has(threadId)) this.followUps.set(threadId, followUp.trim());
    // The answer is given: the agent gets it even when the database refuses to write it,
    // which is then kept to be written later. A turn never waits on a lost answer.
    this.putItem(threadId, { ...item, outcome: optionId }, true);
    this.broadcastRequests();
    if (this.askedInTurn(threadId)) {
      this.wrote(() => this.updateThread(threadId, { status: "running" }));
    }
    const answer =
      optionId === THREAD_GRANT_OPTION && pending.grant ? pending.grant.optionId : optionId;
    pending.resolve({ outcome: { outcome: "selected", optionId: answer } });
  }

  /** Answers a question the agent holds its turn on; the turn goes on with it. */
  respondToQuestion(threadId: string, itemId: string, answers: QuestionAnswer[]): void {
    const pending = this.pendingPermissions.get(itemId);
    const asked = this.pendingForms.get(itemId);
    const item = this.itemOf(threadId, itemId);
    if (!pending || !asked || pending.threadId !== threadId || item?.kind !== "tool") {
      throw new Error("Cette question n'attend plus de réponse.");
    }
    const content = formContent(asked.form, answers);
    if (asked.form.fields.some((f) => !(f.key in content) && !(f.custom && f.custom in content))) {
      throw new Error("Réponds à chaque question.");
    }
    this.pendingPermissions.delete(itemId);
    this.pendingForms.delete(itemId);
    // As for a permission: the answer goes to the agent whatever the database does with it.
    this.putItem(
      threadId,
      {
        ...item,
        form: "answered",
        status: "completed",
        answers: asked.form.fields.map((f) =>
          [content[f.key] ?? [], f.custom ? (content[f.custom] ?? []) : []].flat().join(", "),
        ),
      },
      true,
    );
    this.broadcastRequests();
    if (this.askedInTurn(threadId)) {
      this.wrote(() => this.updateThread(threadId, { status: "running" }));
    }
    asked.answer({ action: "accept", content });
  }

  /**
   * An answer given, the thread is at work again: only when a turn of it is in flight and
   * nothing else waits on the user. A request an agent made between two turns (a task of its
   * own) changes nothing of the thread's state: no turn would ever end the one it was given.
   */
  private askedInTurn(threadId: string): boolean {
    return (
      this.turns.has(threadId) &&
      ![...this.pendingPermissions.values()].some((p) => p.threadId === threadId)
    );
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
    for (const stop of this.catchingUp.values()) stop();
    const deadline = Date.now() + CLOSE_LIMIT_MS;
    const upTo = (work: Promise<unknown>) => within(work, deadline - Date.now());
    clearTimeout(this.indexTimer);
    clearInterval(this.prTimer);
    this.push.stop();
    const skillRunsGone = this.skillRuns.stopAll();
    this.skillRepos.clear();
    this.hermes.close();
    this.bots.close();
    clearInterval(this.sweepTimer);
    clearInterval(this.quotaTimer);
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
    for (const threadId of new Set([...this.pendingPermissions.values()].map((p) => p.threadId))) {
      this.settlePermissions(threadId);
    }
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
      // A new session knows nothing of the project's shared memory or earlier thread messages:
      // send the shared memory (when non-empty) and the prior conversation (after a hand-off,
      // a step back, or when the agent could not resume its earlier session) once on turn 1.
      // A conversation outside any project has no project to share a memory or threads with.
      const shares = !this.isDiscussions(thread.projectId);
      // The notes for everywhere go to every agent, in a project or not.
      const memoryScopes =
        !continuing && session.fresh
          ? [MEMORY_GLOBAL, ...(shares ? [thread.projectId] : [])].filter((s) =>
              this.memory.text(s),
            )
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
      const history =
        !continuing && session.fresh
          ? historyBefore(
              this.items(thread.id),
              itemId,
              this.catalog.name,
              (id) => this.attachments.find(thread.id, id)?.file,
              this.coordinatorUrl && shares && !thread.parentId && thread.kind !== "coordinator"
                ? { threadId: thread.id }
                : undefined,
            )
          : undefined;
      // An agent that refused to go on with its earlier session works from that text alone.
      if (!continuing && session.lostSession !== undefined) {
        this.sessionLost(thread.id, session.lostSession);
      }
      // Told once, when its agent starts: what it shows the user goes through its tool.
      const showing =
        !continuing && session.fresh && this.coordinatorUrl && thread.kind !== "coordinator"
          ? shares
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
      const preamble =
        [memory, history, showing, sending].filter(Boolean).join("\n\n") || undefined;
      const said = text.trim() || !images.length ? text : IMAGES_ONLY;
      const prompt = context ? `${context}\n\n${said}` : said;
      const stopReason = await session.prompt(prompt, preamble, [
        ...this.linksFor(session, text),
        ...this.attachments.blocks(thread.id, images, !!session.promptCapabilities.image),
      ]);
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
    const started = this.pool.open(thread.id, (signal, owns) =>
      (thread.bot
        ? this.bots.ready(thread.id).then(() => this.botFolder(thread) ?? project.path)
        : this.prepareWorkspace(thread.id, project)
      ).then((cwd) => this.startSession(thread, cwd, signal, owns)),
    );
    started.then(
      // Only what lets a later start continue the session: a refused write just loses that.
      (s) => {
        try {
          this.wrote(() => this.store.setSessionId(thread.id, s.sessionId));
        } catch (error) {
          console.error("Session de l'agent non retenue :", error);
        }
      },
      () => undefined,
    );
    return started;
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
    this.wrote(() =>
      this.store.recordUsage({
        at: Date.now(),
        projectId: thread.projectId,
        threadId,
        agentId: thread.agentId,
        model: thread.model ?? session.model?.current,
        ...used,
      }),
    );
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
    const worksIn = this.store.getThread(threadId)?.worksIn;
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
        head: this.takenPrHeads.get(threadId),
      });
      this.takenPrHeads.delete(threadId);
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
          !this.store.getSessionId(threadId);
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
    return git || pinned || locked || look || quota || keep || archived || paused || manual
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
        }
      : project;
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
      // Its coordinator hears what its threads did while it was on hold.
      for (const t of this.store.listThreads())
        if (t.projectId === project.id && t.kind === "coordinator") this.wakeCoordinator(t.id);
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
          kind: "coordinator",
          createdAt: now,
          updatedAt: now,
        };
        const changed = this.store.handOverCoordinator(old.id, next);
        this.unsettled.delete(old.id);
        this.threadGrants.delete(old.id);
        this.quotaThreads.delete(old.id);
        const retryAt = this.quotaRetryAt.get(old.id);
        this.quotaRetryAt.delete(old.id);
        if (changed[0]!.quota) {
          this.quotaThreads.add(next.id);
          if (retryAt !== undefined) this.quotaRetryAt.set(next.id, retryAt);
        }
        this.dropLog(old.id);
        this.coordinators.forget(old.id);
        const told = this.greenTold.get(old.id);
        this.greenTold.delete(old.id);
        if (told) this.greenTold.set(next.id, told);
        return changed;
      },
      true,
    );
    // The new coordinator is told first: a screen left without one would open another.
    for (const thread of threads) {
      this.broadcast({ type: "thread", thread });
    }
    if (!this.closed) this.coordinators.drainLine(threads[0]!.id);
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
    const coordinatorMcp = this.coordinators.coordinatorServer(thread);
    const catalogMcp = mcpServersFor(await this.catalog.mcpServers(), thread);
    const userMcp = coordinatorMcp.length
      ? catalogMcp.filter((s) => s.name.trim().toLowerCase() !== RESERVED_MCP_NAME)
      : catalogMcp;
    const startedAt = Date.now();
    const session = await AgentSession.start({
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
          if (!ready) return;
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
      this.catalog.learn(thread.agentId, session.model, session.settings, session.fresh);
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
      await this.applySettings(thread.id, session);
      this.catalog.learn(thread.agentId, session.model, session.settings, false);
    } catch (error) {
      // An agent that started but could not be set up is stopped, not left running unseen.
      await session.close();
      throw error;
    }
    ready = true;
    this.diagnostics?.onActivityChanged();
    return session;
  }

  /** Gives a starting agent the mode and effort the thread asked for. */
  private async applySettings(threadId: string, session: AgentSession): Promise<void> {
    const thread = this.store.getThread(threadId);
    const wanted = thread?.settings ?? {};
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
    const values = settingValues(session.settings);
    if (values) {
      this.updateThread(threadId, { settings: values, settingsApplied: true });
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
        const item: TextItem = { id: `${kind}:${randomUUID()}`, kind, text, at: Date.now() };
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
    const thread = this.requireThread(threadId);
    // « Arrêter » already pressed: a request that crossed it gets the answer the ones open then
    // got, as ACP asks, instead of waiting for the user until the agent is killed.
    if (this.cancelled.has(threadId)) return Promise.resolve({ outcome: { outcome: "cancelled" } });
    if (request.toolCall.title) this.upsertTool(threadId, request.toolCall);
    this.noteToolName(threadId, request.toolCall);
    const passes = this.passesOnItsOwn(thread, request, folder);
    if (passes) return Promise.resolve({ outcome: { outcome: "selected", optionId: passes } });
    const allow =
      request.options.find((o) => o.kind === "allow_once") ??
      request.options.find((o) => o.kind === "allow_always");
    const readOnlyDenied = this.readOnlyDenied(thread, request);
    const keys = grantKeys(
      request.toolCall,
      this.toolNames.get(threadId)?.get(request.toolCall.toolCallId),
    );
    // Only offer « Autoriser pour ce fil » for a single non-read-only action so a chained
    // command (`npm test && rm -rf dist`) cannot silently grant multiple programs at once.
    // Approving a plan is never granted once for the whole thread: each plan is read.
    // An agent whose own option already carries the id of « Autoriser pour ce fil » does not
    // get it: pressing that option of its (a refusal, maybe) must answer the agent, never grant.
    const grant =
      allow &&
      keys?.length === 1 &&
      !readOnlyDenied &&
      request.toolCall.kind !== "switch_mode" &&
      !request.options.some((o) => o.optionId === THREAD_GRANT_OPTION)
        ? { key: keys[0]!, optionId: allow.optionId }
        : undefined;
    const id = `permission:${randomUUID()}`;
    this.putItem(
      threadId,
      {
        id,
        kind: "permission",
        // What the user decides by reads as it is written: no character in it reorders or hides.
        title: plainLabel(request.toolCall.title ?? "") || "L'agent demande une autorisation",
        options: [
          ...(grant
            ? [
                {
                  optionId: THREAD_GRANT_OPTION,
                  name: "Autoriser pour ce fil",
                  kind: "allow_always" as const,
                },
              ]
            : []),
          ...request.options.map((o) => ({
            optionId: o.optionId,
            name: plainLabel(o.name),
            kind: o.kind,
          })),
        ],
        outcome: null,
        at: Date.now(),
      },
      true,
    );
    // Asked from the agent's connection, which keeps an error to itself: a refused write
    // must not leave the question unasked. Between two turns, it is asked all the same, but
    // the thread is not said to wait: no turn would end that.
    if (this.turns.has(threadId)) {
      this.wrote(() => this.updateThread(threadId, { status: "waiting" }));
    }
    // Waiting for the user takes no place: the next turn in line may start.
    this.admit();
    return new Promise((resolve) => {
      this.pendingPermissions.set(id, {
        threadId,
        resolve,
        ...(grant ? { grant } : {}),
        asked: { request, ...(folder !== undefined ? { folder } : {}) },
      });
      this.broadcastRequests();
      signal.addEventListener("abort", () => this.settlePermission(id), { once: true });
    });
  }

  /**
   * A coordinator only reads and routes; a review's reviewer may also run read-only shell
   * checks (Codex reads files via execute). For them, what is not in their list waits on the
   * user, and so does a reviewer's command that does more than read, even in « Accès complet ».
   */
  private readOnlyDenied(thread: Thread, request: acp.RequestPermissionRequest): boolean {
    const reviewer = thread.role === "reviewer";
    const allowed =
      thread.kind === "coordinator" ? COORDINATOR_ALLOWED : reviewer ? REVIEWER_ALLOWED : undefined;
    if (!allowed) return false;
    const kind = request.toolCall.kind ?? "";
    if (!allowed.has(kind)) return true;
    return reviewer && kind === "execute" && !readOnlyCall(request.toolCall);
  }

  /**
   * The agent's own option that answers this request without asking the user, given the
   * thread's access as it is now; `undefined` when the user decides.
   */
  private passesOnItsOwn(
    thread: Thread,
    request: acp.RequestPermissionRequest,
    folder?: string,
  ): string | undefined {
    const threadId = thread.id;
    const planning = inPlanMode(
      this.catalog.settingsFor(thread.agentId, thread.model),
      thread.settings,
    );
    // Leaving plan mode is approving its plan: the user put the agent there to read the plan
    // first, so it waits for them even in « Accès complet ». Unless the user just said go to
    // the plan their coordinator showed: asking them again would be asking twice.
    if (planning && request.toolCall.kind === "switch_mode") {
      if (thread.kind !== "coordinator" || !this.approvePlan(threadId)) return undefined;
      return (
        request.options.find((o) => o.kind === "allow_once") ??
        request.options.find((o) => o.kind === "allow_always")
      )?.optionId;
    }
    const readOnlyDenied = this.readOnlyDenied(thread, request);
    // MoonAgentic's own tools are already limited by the server: asking the user before each
    // one would make them useless. The server itself asks before a thread outside full access
    // writes the shared memory (`confirmMemoryWrite`) or sends its branch to GitHub
    // (`openPullRequestForAgent`), whether its agent asked first or not: the agent's own
    // request for it is let through here, so the user is asked once.
    // An agent that does not name the tool is taken at its title, for a call of no known kind:
    // never a change of files nor a command.
    const named = this.toolNames.get(threadId)?.get(request.toolCall.toolCallId);
    const ownPattern = thread.kind === "coordinator" ? OWN_TOOL : OWN_THREAD_TOOL;
    const own =
      !!this.coordinatorUrl &&
      (named !== undefined
        ? ownPattern.test(named)
        : ownPattern.test(request.toolCall.title ?? "") &&
          (!request.toolCall.kind || request.toolCall.kind === "other"));
    const allow =
      request.options.find((o) => o.kind === "allow_once") ??
      request.options.find((o) => o.kind === "allow_always");
    // In « Demande d'abord », a call that only reads passes (a review reads thirty files),
    // and so does one like a call the user allowed « pour ce fil ». In « Éditions auto »,
    // edits whose every target stays inside the thread's folder pass too (never commands,
    // never `.git`, never outside a project). A coordinator runs no command, even one that
    // reads, unless the user gave it « Accès complet »: then a command that only reads
    // (`git grep`, `git log`) passes, and every other one still waits.
    const keys = grantKeys(request.toolCall, named);
    const reads =
      readOnlyCall(request.toolCall) &&
      (!readOnlyDenied || (thread.kind === "coordinator" && thread.permissionMode === "full"));
    const grants = this.threadGrants.get(threadId);
    const granted = !readOnlyDenied && !!keys?.length && keys.every((k) => grants?.has(k));
    const autoEdit =
      thread.permissionMode === "edits" &&
      !readOnlyDenied &&
      !this.isDiscussions(thread.projectId) &&
      editInsideFolder(
        request.toolCall,
        folder ?? thread.workspace?.path ?? this.store.getProject(thread.projectId)?.path,
      );
    // While in plan mode, only read-only calls and MoonAgentic's own server-guarded tools pass
    // automatically: mutating edits, commands and prior thread grants wait for user approval
    // even in « Accès complet » or « Éditions auto ».
    const passes = planning
      ? own || reads
      : (thread.permissionMode === "full" && !readOnlyDenied) ||
        autoEdit ||
        own ||
        reads ||
        granted;
    return passes ? allow?.optionId : undefined;
  }

  /**
   * A question the agent asks with a form and holds its turn on (Claude Code's own questions).
   * It waits above the composer like a permission request; a form that is not made of
   * choices, or asked where nobody answers (a review's reviewer), is declined at once.
   */
  private requestForm(
    threadId: string,
    request: acp.CreateElicitationRequest,
    signal: AbortSignal,
  ): Promise<acp.CreateElicitationResponse> {
    const thread = this.requireThread(threadId);
    const asked = request as { mode?: unknown; requestedSchema?: unknown; toolCallId?: unknown };
    const form =
      asked.mode === "form" ? formQuestions(request.message, asked.requestedSchema) : undefined;
    if (!form || thread.parentId || signal.aborted) return Promise.resolve({ action: "decline" });
    // « Arrêter » already pressed: a question that crossed it is cancelled, as a permission is.
    if (this.cancelled.has(threadId)) return Promise.resolve({ action: "cancel" });
    // The question is the tool call's own card when the agent names it, else a card of its own.
    const call =
      typeof asked.toolCallId === "string"
        ? `tool:${this.cardTurn(threadId)}:${asked.toolCallId}`
        : undefined;
    const existing = call ? (this.itemOf(threadId, call) as ToolItem | undefined) : undefined;
    const id = existing?.kind === "tool" && call ? call : `tool:ask:${randomUUID()}`;
    this.putItem(
      threadId,
      {
        id,
        kind: "tool",
        title: existing?.title ?? "Question",
        toolKind: existing?.toolKind ?? "other",
        status: "pending",
        content: existing?.content ?? [],
        questions: form.questions,
        form: "open",
        at: existing?.at ?? Date.now(),
      },
      true,
    );
    if (this.turns.has(threadId)) {
      this.wrote(() => this.updateThread(threadId, { status: "waiting" }));
    }
    // Waiting for the user takes no place: the next turn in line may start.
    this.admit();
    this.noticeWaiting(threadId);
    return new Promise((resolve) => {
      this.pendingForms.set(id, { form, answer: resolve });
      // Cancelled as a permission request is: by a stop, or by the agent ending.
      this.pendingPermissions.set(id, { threadId, resolve: () => resolve({ action: "cancel" }) });
      this.broadcastRequests();
      signal.addEventListener("abort", () => this.settlePermission(id), { once: true });
    });
  }

  /** Whether artifact pages may load the known libraries and fonts from the internet. */
  artifactLibraries(): boolean {
    return this.store.getSetting<boolean>(ARTIFACT_LIBRARIES, true) !== false;
  }

  /** The artifacts of every thread, or of one project's, a locked project's left out. */
  private async listArtifacts(
    projectId?: string,
  ): Promise<{ artifacts: Artifact[]; capped: boolean }> {
    // A locked project's folders are not even looked at, nor counted in the cap.
    const threads = this.store
      .listThreads()
      .filter(
        (t) => !this.locks.isLocked(t.projectId) && (!projectId || t.projectId === projectId),
      );
    const { artifacts, from } = await this.publishedOf(threads);
    return findArtifacts(threads, artifacts, from, this.hiddenArtifacts());
  }

  /** The files of threads' branches deleted from the list, with when; see `findArtifacts`. */
  private hiddenArtifacts(): Record<string, number> {
    return this.store.recordSetting(
      HIDDEN_ARTIFACTS,
      (v): v is number => typeof v === "number" && Number.isFinite(v),
    );
  }

  /**
   * Deletes artifacts the user picked: a published one with every version, and the file it
   * was published from left out of the list as well, or it would come back as a file of the
   * branch; a file of a branch is only left out of the list, the agent's work stays as it is.
   * Nothing is deleted when one of them is in a locked project.
   */
  private async deleteArtifacts(
    items: { threadId: string; path: string; artifactId?: string | undefined }[],
  ): Promise<void> {
    const picked = items.flatMap((item) => {
      // A deleted thread took its artifacts with it.
      const thread = this.store.getThread(item.threadId);
      return thread ? [{ item, thread }] : [];
    });
    if (picked.some(({ thread }) => this.locks.isLocked(thread.projectId))) {
      throw new Error("Ce projet est verrouillé.");
    }
    const hidden = this.hiddenArtifacts();
    const now = Date.now();
    const hide = async (real: string) => {
      const mtime = await stat(real).then(
        (s) => s.mtimeMs,
        () => 0,
      );
      hidden[real] = Math.max(now, Math.ceil(mtime));
    };
    for (const { item, thread } of picked) {
      if (item.artifactId) {
        const gone = await this.published.remove(thread.id, item.artifactId);
        for (const v of gone?.versions ?? []) if (v.from) await hide(v.from);
        continue;
      }
      const folder = thread.workspace?.path;
      const real = folder && resolveInside(folder, item.path);
      if (real) await hide(real);
    }
    // The newest kept: one deleted long ago and never written again is not missed.
    const kept = Object.entries(hidden)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_HIDDEN_ARTIFACTS);
    this.store.setSetting(HIDDEN_ARTIFACTS, Object.fromEntries(kept));
  }

  /**
   * The artifacts published by these threads, as listed, and the real paths of the files
   * they were published from, which the threads' branches then do not list a second time.
   */
  private async publishedOf(
    threads: Thread[],
  ): Promise<{ artifacts: Artifact[]; from: Set<string> }> {
    const artifacts: Artifact[] = [];
    const from = new Set<string>();
    const published = await this.published.threads();
    for (const thread of threads) {
      if (!published.has(thread.id)) continue;
      for (const artifact of await this.published.list(thread.id)) {
        artifacts.push(listed(artifact, thread));
        for (const v of artifact.versions) if (v.from) from.add(v.from);
      }
    }
    return { artifacts, from };
  }

  /**
   * `publish_artifact`: keeps a page the agent gave as text, or a page, an image or a PDF it
   * wrote in one of its thread's folders, and shows it as a card in the thread. Called again
   * with the id it gave, it keeps a new version.
   */
  private async publishArtifact(
    threadId: string,
    input: { title: string; content?: string; path?: string; artifactId?: string },
  ): Promise<unknown> {
    const thread = this.requireThread(threadId);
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
      const folder = this.folderOf(thread.projectId, thread.id);
      const project = this.store.getProject(thread.projectId);
      const roots = [
        folder,
        ...(project ? [project.path] : []),
        ...(thread.workspace?.path ? [thread.workspace.path] : []),
      ];
      const generated = generatedFolders(this.homeDir);
      const found = await resolveThreadFile(input.path ?? "", folder, roots, generated);
      const foundKind = found && artifactKind(found.file);
      if (!found || !foundKind) {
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
      published = await this.published.publish({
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
    this.putItem(thread.id, {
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

  /** Whether the thread has a branch of its own that its agent may send to GitHub itself. */
  private sendsItsBranch(threadId: string): boolean {
    const thread = this.store.getThread(threadId);
    return (
      !!thread?.workspace?.base &&
      !thread.prReview &&
      !thread.parentId &&
      !this.isDiscussions(thread.projectId)
    );
  }

  /**
   * `open_pull_request`: what « Envoyer » does in the Code panel, asked by the thread's own
   * agent while it answers. Outside full access the user agrees first, as for a `git push`
   * the agent would run itself. What comes back says what really happened, and what to tell
   * the user when the pull request could not be opened here.
   */
  private async openPullRequestForAgent(
    threadId: string,
    input: { title: string; body?: string; message?: string },
    signal?: AbortSignal,
  ): Promise<unknown> {
    const thread = this.requireLiveThread(threadId);
    // A review's reviewer reads a pull request: it has none of its own to open.
    if (thread.parentId) {
      throw new Error(
        "Tu relis une pull request pour une revue : tu n'as pas de pull request à ouvrir.",
      );
    }
    const workspace = thread.workspace;
    if (!workspace?.base) {
      throw new Error(
        "Ce fil travaille directement dans le dossier du projet, sans branche à lui : MoonAgentic ne peut pas en ouvrir de pull request. Dis-le à l'utilisateur.",
      );
    }
    if (thread.prReview)
      throw new Error("Cette discussion relit une PR : elle n'a rien à pousser.");
    const title = plainLabel(input.title);
    if (!title) throw new Error("« title » est requis.");
    if (thread.permissionMode !== "full") {
      const agreed = await this.confirmWithUser(
        threadId,
        workspace.prOpened
          ? `Pousser la branche ${workspace.branch} sur sa pull request`
          : `Pousser la branche ${workspace.branch} et ouvrir la pull request « ${prTitle(title, 80)} »`,
        signal,
      );
      if (!agreed) throw new Error("L'utilisateur a refusé d'envoyer la branche sur GitHub.");
      if (!workspace.prOpened) this.activity.hint(threadId, "approuve", "open");
    }
    let result: Awaited<ReturnType<Hub["ship"]>>;
    try {
      result = await this.ship(
        threadId,
        input.message?.trim() || title,
        true,
        undefined,
        title,
        input.body,
        true,
      );
    } catch (error) {
      this.activity.clearHint(threadId, "open");
      throw error;
    }
    const sent = {
      branch: workspace.branch,
      pushed: true,
      ...(result.commit ? { commit: result.commit } : {}),
    };
    if (workspace.pullRequest) {
      return {
        ...sent,
        ...(workspace.prUrl ? { pull_request: workspace.prUrl } : {}),
        next: `Les commits sont poussés sur la branche de la PR #${workspace.pullRequest}, qui se met à jour : aucune autre pull request n'est ouverte. Écris son adresse complète dans ta réponse.`,
      };
    }
    if (result.prOpened) {
      return {
        ...sent,
        pull_request: result.url,
        next: "La pull request est ouverte et l'utilisateur la voit dans le fil. Écris son adresse complète dans ta réponse.",
      };
    }
    if (!result.url) {
      return {
        ...sent,
        next: "La branche est poussée. Ce dépôt n'est pas sur GitHub : il n'y a pas de pull request à ouvrir.",
      };
    }
    return {
      ...sent,
      open_here: result.url,
      next: result.prError
        ? `La branche est poussée, mais GitHub a refusé d'ouvrir la pull request : ${result.prError} Donne open_here à l'utilisateur pour qu'il l'ouvre lui-même.`
        : "La branche est poussée, mais MoonAgentic n'est pas connecté à GitHub : la pull request n'est pas ouverte. Dis à l'utilisateur de se connecter dans Connexions › GitHub puis de te le redemander, ou donne-lui open_here pour qu'il l'ouvre lui-même.",
    };
  }

  /**
   * The GitHub repository of a thread's project and the sign-in that reaches it, for its
   * agent's `list_issues` and `open_issue`; what to tell the user when there is none.
   */
  private async issuesRepoOf(
    threadId: string,
  ): Promise<{ account: GithubAccount; repo: string; thread: Thread }> {
    const thread = this.requireLiveThread(threadId);
    if (this.isDiscussions(thread.projectId))
      throw new Error("Une discussion hors projet n'a pas de dépôt GitHub.");
    const project = this.store.getProject(thread.projectId);
    if (!project) throw new Error("Projet introuvable.");
    const repo = await this.githubRemoteFor(
      project.id,
      thread.workspace && existsSync(thread.workspace.path) ? thread.workspace.path : project.path,
    );
    if (!repo) {
      throw new Error(
        "Ce projet n'est pas relié à un dépôt GitHub : il n'y a pas d'issues. Dis-le à l'utilisateur.",
      );
    }
    const account = githubAccount();
    if (!account || !(await account.currentToken())) {
      throw new Error(
        "MoonAgentic n'est pas connecté à GitHub. Dis à l'utilisateur de se connecter dans Connexions › GitHub puis de te le redemander.",
      );
    }
    return { account, repo, thread };
  }

  /** `list_issues`: the open issues of the thread's project, read with the app's sign-in. */
  private async listIssuesForAgent(threadId: string, query?: string): Promise<unknown> {
    const { account, repo } = await this.issuesRepoOf(threadId);
    const issues = await listOpenIssues(account, repo, query);
    return {
      repo,
      ...(query ? { query } : {}),
      open_issues: issues.map((i) => ({
        number: i.number,
        title: i.title,
        ...(i.labels.length ? { labels: i.labels } : {}),
        url: i.url,
      })),
      ...(issues.length === MAX_ISSUES ? { more: "Seules les 100 dernières sont lues." } : {}),
    };
  }

  /**
   * `open_issue`: an issue on the project's GitHub repository, opened with the app's own
   * sign-in. Outside full access the user agrees first: the issue is public on a public
   * repository, and a task that runs alone could otherwise fill the tracker.
   */
  private async openIssueForAgent(
    threadId: string,
    input: { title: string; body?: string; labels?: string[] },
    signal?: AbortSignal,
  ): Promise<unknown> {
    const { account, repo, thread } = await this.issuesRepoOf(threadId);
    const title = plainLabel(input.title);
    if (!title) throw new Error("« title » est requis.");
    if (thread.permissionMode !== "full") {
      const agreed = await this.confirmWithUser(
        threadId,
        `Ouvrir l'issue « ${prTitle(title, 80)} » sur ${repo}`,
        signal,
      );
      if (!agreed) throw new Error("L'utilisateur a refusé d'ouvrir cette issue.");
    }
    const from = `_Ouverte par MoonAgentic depuis le fil « ${prTitle(plainLabel(thread.title) || "sans titre", 80)} »._`;
    const { issue, opened } = await openIssueWith(account, repo, {
      title,
      body: input.body?.trim() ? `${input.body.trim()}\n\n---\n${from}` : from,
      ...(input.labels?.length ? { labels: input.labels } : {}),
    });
    return {
      number: issue.number,
      issue: issue.url,
      opened,
      next: opened
        ? "L'issue est ouverte. Écris son adresse complète dans ta réponse."
        : `Une issue ouverte a déjà ce titre (#${issue.number}) : aucune autre n'est ouverte. Écris son adresse dans ta réponse, et ajoute-y ce qui est nouveau seulement si l'utilisateur le demande.`,
    };
  }

  /**
   * What Réglages › Mémoire reads: the projects the user sees (none locked, put away or
   * being removed, and not Discussions), the memory writes waiting on them, Hermes and his
   * bots once Hermes is there, and Claude Code's folder.
   */
  private memoryContext(): MemoryContext {
    const archived = new Set(this.store.getSetting<string[]>(ARCHIVED_PROJECTS, []));
    const projects = this.store
      .listProjects()
      .filter(
        (p) =>
          !archived.has(p.id) &&
          !this.locks.isLocked(p.id) &&
          !this.removingProjects.has(p.id) &&
          !this.isDiscussions(p.id),
      );
    const review = [...this.memoryAsks].flatMap(([itemId, ask]) => {
      const thread = this.store.getThread(ask.threadId);
      const project = thread && projects.find((p) => p.id === thread.projectId);
      if (!thread || !project || !this.pendingPermissions.has(itemId)) return [];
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
    const hermesThere = !!this.catalog.list().find((a) => a.id === "hermes")?.available;
    const hermes = hermesThere
      ? this.bots
          .list()
          .filter((b) => !b.setup)
          .map((b) => ({
            profile: b.profile,
            name: b.name,
            botId: b.id,
            main: !!b.main,
            home: () => this.bots.home(b.profile),
          }))
      : [];
    // Include Hermes's default profile even before the user ever opens the Bots page.
    if (hermesThere && !hermes.some((h) => h.main)) {
      hermes.unshift({
        profile: "default",
        name: "Hermes",
        botId: MAIN_BOT,
        main: true,
        home: () => this.bots.home("default"),
      });
    }
    return {
      projects,
      threadTitle: (id) => this.store.getThread(id)?.title,
      threadHidden: (id) => this.lockedThread(id),
      review,
      hermes,
      claudeHome: process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(this.homeDir, ".claude"),
    };
  }

  /** Who writes a shared memory from a thread: its agent, and the user's last words there. */
  private memoryAuthor(threadId: string) {
    const thread = this.store.getThread(threadId);
    const said = this.items(threadId)
      .toReversed()
      .find(
        (i): i is Extract<Item, { kind: "user" }> =>
          i.kind === "user" &&
          !i.byTeam &&
          (i.from === undefined || i.from === "hermes") &&
          !!i.text.trim(),
      );
    const agent = thread && this.catalog.list().find((a) => a.id === thread.agentId)?.name;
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
  private confirmMemoryWrite(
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
    const answer = this.confirmWithUser(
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
        this.memoryAsks.set(itemId, { threadId, text: flat, replace, at: Date.now() });
        if (!this.lockedThread(threadId)) this.broadcast({ type: "memoryChanged" });
      },
    );
    return answer.finally(() => {
      if (asked && this.memoryAsks.delete(asked) && !this.lockedThread(threadId)) {
        this.broadcast({ type: "memoryChanged" });
      }
    });
  }

  /**
   * Asks the user to allow what one of MoonAgentic's own tools is about to do, with the same
   * card and list of requests as an agent's own. False when refused or cancelled.
   */
  private confirmWithUser(
    threadId: string,
    title: string,
    signal?: AbortSignal,
    onAsk?: (itemId: string) => void,
  ): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    const id = `permission:${randomUUID()}`;
    this.putItem(threadId, {
      id,
      kind: "permission",
      title,
      options: [
        { optionId: "allow", name: "Autoriser", kind: "allow_once" },
        { optionId: "reject", name: "Refuser", kind: "reject_once" },
      ],
      outcome: null,
      at: Date.now(),
    });
    this.updateThread(threadId, { status: "waiting" });
    this.admit();
    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        this.settlePermission(id);
        this.leaveWaiting(threadId);
      };
      const done = (response: acp.RequestPermissionResponse) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(response.outcome.outcome === "selected" && response.outcome.optionId === "allow");
      };
      this.pendingPermissions.set(id, { threadId, resolve: done });
      onAsk?.(id);
      this.broadcastRequests();
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * A thread that says it waits on the user with nothing left to answer is back at work, or
   * idle once no turn of it runs.
   */
  private leaveWaiting(threadId: string): void {
    if (this.store.getThread(threadId)?.status !== "waiting") return;
    if ([...this.pendingPermissions.values()].some((p) => p.threadId === threadId)) return;
    this.updateThread(threadId, { status: this.turns.has(threadId) ? "running" : "idle" });
  }

  /** Answers every open permission request of the thread with "cancelled", as ACP requires on cancel. */
  private settlePermissions(threadId: string): void {
    for (const [id, pending] of this.pendingPermissions) {
      if (pending.threadId === threadId) this.settlePermission(id);
    }
  }

  private settlePermission(itemId: string): void {
    const pending = this.pendingPermissions.get(itemId);
    if (!pending) return;
    this.pendingPermissions.delete(itemId);
    const form = this.pendingForms.delete(itemId);
    // The agent gets its answer even when the database refuses to write it down.
    this.wrote(() => {
      const item = this.itemOf(pending.threadId, itemId);
      if (item?.kind === "permission")
        this.putItem(pending.threadId, { ...item, outcome: "cancelled" }, true);
      if (form && item?.kind === "tool")
        this.putItem(pending.threadId, { ...item, form: "cancelled", status: "failed" }, true);
    });
    pending.resolve({ outcome: { outcome: "cancelled" } });
    this.broadcastRequests();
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
  }

  private updateThread(threadId: string, patch: Parameters<Store["updateThread"]>[1]): void {
    const saved = this.store.updateThread(threadId, patch);
    // A state written now replaces the end that waited to be written.
    if (patch.status) this.unsettled.delete(threadId);
    // A turn's end that waits to be written still shows over a change of anything else.
    const thread = patch.status ? saved : this.asEnded(saved);
    this.broadcast({ type: "thread", thread });
  }

  private sendToViewers(threadId: string, message: ServerMessage): void {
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
    const projects = this.store.listProjects();
    const parent = defaultParent(projects, this.homeDir);
    const roots = [
      { dir: parent, depth: 1 },
      ...projects.map((p) => ({ dir: path.dirname(p.path), depth: 1 })),
      ...usualRoots(this.homeDir),
    ];
    return { parent, clones: await findClones(roots, projects) };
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
    if (message.type === "thread") {
      this.push.threadChanged(message.thread);
      this.activity?.threadChanged(message.thread);
      this.hermes.threadChanged(message.thread);
      this.threadClock.threadChanged(message.thread);
    } else if (message.type === "threadRemoved") {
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
