// Pure constants, shared types, text formatters, and git-ref helpers for Hub and its submodules.
import { statSync } from "node:fs";
import path from "node:path";
import type * as acp from "@agentclientprotocol/sdk";
import {
  AGENT_STOPPED,
  PERMISSION_MODES,
  type AgentChoice,
  type AgentSetting,
  type ClientMessage,
  type Defaults,
  type Item,
  type PermissionMode,
  type Project,
  type ServerMessage,
  type Thread,
  type ToolContent,
  type Workspace,
} from "@moonagentic/protocol";
import type { GitSource, ShellChannel } from "../app-update.ts";
import { COORDINATOR_TOOLS, THREAD_TOOLS } from "../coordinator-tools.ts";
import type { WebhookSend } from "../hermes.ts";
import type { HermesRunner } from "../hermes-cli.ts";
import { labelStart, plainLabel } from "../labels.ts";
import type { PullRequests } from "../pull-request.ts";
import type { PushSend } from "../push.ts";
import type { QuotaReader } from "../quotas.ts";
import type { Store } from "../store.ts";

export interface Client {
  send(message: ServerMessage): void;
  /**
   * Settles once all that was sent to it has left for the network. A large message is
   * compressed first, off the thread: a server stopped right after `send` would never write it.
   */
  flushed?(): Promise<void>;
  /** The paired device that opened it; none for the computer itself. */
  deviceId?: string;
  /** Human-readable origin for server diagnostics (e.g. desktop app, local browser, paired device). */
  source?(): string;
  /** The threads whose timelines this client is showing: a coordinator's, and one beside it. */
  openThreadIds?: Set<string>;
}

/** Describes which client sent an action, safe for server logs and `/log`. */
export const clientSource = (client: Client): string =>
  client.source?.() ??
  (client.deviceId ? `appareil jumelé (${client.deviceId.slice(0, 8)})` : "ordinateur");

/** Formats a user-initiated `thread.cancel` line for `moonagentic-YYYY-MM-DD.log` (no title/paths). */
export function cancelLogLine(
  threadId: string,
  source: string,
  thread?: Pick<Thread, "status" | "agentId" | "model">,
): string {
  const safeSource = plainLabel(source) || "inconnu";
  const safeId = thread ? plainLabel(threadId) || "fil" : "fil-inconnu";
  const safeAgent = thread ? plainLabel(thread.agentId) || "agent" : "";
  const safeModel = thread?.model ? plainLabel(thread.model) : "";
  const detail = thread
    ? `était ${thread.status} (${safeAgent}${safeModel ? `/${safeModel}` : ""})`
    : "introuvable";
  return `[fil] ${safeId} arrêté par l'utilisateur · source : ${safeSource} · ${detail}`;
}

/** How long the server waits for its last words to leave before it lets itself be replaced. */
/** Why nothing here can ask GitHub about pull requests, and what makes it work. */
export const NO_GITHUB = (to: string) =>
  `Connecte MoonAgentic à GitHub (Connexions › GitHub) pour ${to}, ou installe GitHub CLI (gh).`;
export const FLUSH_MS = 1000;
/** The changed files a result names; the others are counted. */
export const RESULT_FILES = 6;
/** A widget waits this long at most for quotas read again: iOS gives it a few seconds. */
export const WIDGET_QUOTA_WAIT_MS = 2500;
/** How much of a thread's last answer its result carries. */
export const RESULT_LIMIT = 400;
/** A thread's result when its turn ended on a tool, with no words after it. */
export const NO_WORDS_RESULT = "Tour fini sans réponse écrite.";
/** A call of MoonAgentic's `update_plan`, as Claude Code or Antigravity names it. */
export const PLAN_TOOL = /^(?:run\s+)?mcp_{1,2}moonagentic_{1,2}update_plan\b/i;
/** How much of a thread's last answer its result keeps whole, to read without leaving. */
export const REPORT_LIMIT = 30_000;
/** Largest file of a bot's library shown as text, in bytes. */
export const BOT_TEXT_MAX = 512_000;

/** Said of a request that names a locked project. */
export const LOCKED_PROJECT = "Ce projet est verrouillé : saisis le code pour l'ouvrir.";

export const watch = (client: Client, threadId: string): void => {
  (client.openThreadIds ??= new Set()).add(threadId);
};

export type ToolItem = Extract<Item, { kind: "tool" }>;
export type TextItem = Extract<Item, { kind: "agent" | "thought" }>;

/** How often streamed text is written down at first; viewers get each piece at once. */
export const TEXT_FLUSH_MS = 250;
export const TEXT_FLUSH_MED_MS = 500;
export const TEXT_FLUSH_MAX_MS = 1_000;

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
export const INDEX_STRETCH_MS = 20;
export const INDEX_PAUSE_MS = 50;

/** How the ACP connection says the agent's process went away. */
export const CONNECTION_CLOSED = /\bconnection closed\b/i;

/** How often a write is tried again while the database refuses them. */
export const STORAGE_RETRY_MS = 5_000;
/** How a turn ended: what its thread is left with. */
export type TurnEnd = { status: "idle" | "error"; error?: string | null };

/** A thread's error when its agent stopped mid-turn: plain words first, the detail after. */
export const stoppedError = (detail: string): string => {
  const rest = detail.trim();
  return rest ? `${AGENT_STOPPED}\n${rest}` : AGENT_STOPPED;
};

export const titleFrom = (text: string, images = 0) => {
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
 * What every agent is told when it starts: how to highlight a word or two of its answer, that
 * the app draws as a soft colour stroke behind them. Rare, so that each one is seen.
 */
export const HIGHLIGHT_HINT =
  "Pour qu'un point important se voie d'un coup d'œil, tu peux surligner un ou deux mots de ta réponse, jamais une phrase : ==mots== à noter, ==+mots== réussi ou prêt (une PR prête à fusionner), ==!mots== à surveiller, ==!!mots== erreur ou point critique. Rarement : au plus un par paragraphe et trois par réponse, aucun quand rien ne ressort, jamais dans un titre, un lien ou du code. Les mots surlignés disent eux-mêmes ce qui se passe (« échoue parfois », « prête à fusionner »).";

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
export const IMAGES_ONLY = "(Message sans texte : regarde l'image jointe.)";

export const toolContent = (content: acp.ToolCallContent[] | null | undefined): ToolContent[] =>
  (content ?? []).flatMap((c): ToolContent[] => {
    if (c.type === "diff")
      return [{ type: "diff", path: c.path, oldText: c.oldText ?? null, newText: c.newText }];
    if (c.type === "content" && c.content.type === "text")
      return [{ type: "text", text: c.content.text }];
    return [];
  });

/** How long an agent may take to stop after « Arrêter » before its process is killed. */
export const FORCE_STOP_MS = 10_000;
/** How long a coordinator being restarted has to end its turn before its agent is stopped. */
export const RESTART_WAIT_MS = 5_000;

/** A route as the app sends it: an agent, and its model and settings when given. */
export const memberOf = (picked: {
  agentId: string;
  model?: string | undefined;
  settings?: Record<string, string> | undefined;
}): AgentChoice => ({
  agentId: picked.agentId,
  ...(picked.model ? { model: picked.model } : {}),
  ...(picked.settings && Object.keys(picked.settings).length ? { settings: picked.settings } : {}),
});
/** How long an agent may take to open its session before the turn gives up. */
export const START_TIMEOUT_MS = 120_000;

export const ONLY_ON_COMPUTER = "Seul l'ordinateur où tourne MoonAgentic peut faire ça.";
/** Lock code creation, change, and reset are reserved to the computer running MoonAgentic. */
export const COMPUTER_ONLY_MESSAGES = new Set<ClientMessage["type"]>(["lock.setPin", "lock.reset"]);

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
  /** How often the Planner's clock looks at what is due (default 15 s). */
  plannerTickMs?: number;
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
export const PINNED_PROJECTS = "pinnedProjects";
/** The projects the user put away. */
export const ARCHIVED_PROJECTS = "archivedProjects";
/** The user's manual order of the projects in the menu. */
export const PROJECT_ORDER = "projectOrder";
/** The user's defaults for a new thread, the same on every device. */
export const DEFAULTS = "defaults";
/** Projects whose coordinator access was explicitly set apart from the global default. */
export const COORDINATOR_CUSTOM_ACCESS = "coordinatorCustomAccess";
/** One-time marker after aligning legacy supervised coordinators with the global default access. */
export const COORDINATORS_SYNCED_DEFAULTS = "coordinatorsSyncedDefaults";

/** Reads the user's saved default permission mode safely, falling back to `"supervised"`. */
export function defaultPermissionMode(store: Pick<Store, "getSetting">): PermissionMode {
  const raw = store.getSetting<Defaults | null>(DEFAULTS, null, "object")?.permissionMode;
  return typeof raw === "string" && (PERMISSION_MODES as readonly string[]).includes(raw)
    ? (raw as PermissionMode)
    : "supervised";
}
/** Each project's icon and tint, as set in its settings. */
export const PROJECT_LOOKS = "projectLooks";
export type ProjectLook = Pick<Project, "icon" | "color">;
/** The reviews of each pull request the user marked « Réglé », by the pull request's address. */
export const SETTLED_REVIEWS = "settledReviews";
/** The projects that keep a thread's branch once its pull request is merged. */
export const KEEP_MERGED_BRANCHES = "keepMergedBranches";
/** The projects whose folder is not brought up to GitHub's copy by itself. */
export const NO_AUTO_PULL = "noAutoPull";
/** The projects whose open pull requests are automatically reviewed and published to GitHub. */
export const AUTO_REVIEW_PROJECTS = "autoReviewProjects";
/** Open PR heads already auto-reviewed by MoonAgentic (`owner/repo#number` -> `{ head, threadId, at }`). */
export const AUTO_REVIEWED_PRS = "autoReviewedPrs";
/** The projects put on hold from their settings. */
export const PAUSED_PROJECTS = "pausedProjects";
/** Each project's rules for a quota that runs out, by project id. */
export const PROJECT_QUOTA = "projectQuotaRules";
/** How often threads waiting on a quota look whether it is back, unless told otherwise. */
export const QUOTA_TICK_MS = 60_000;

/** The level a coordinator starts on, as agents name it. */
export const LOW_EFFORT = /^(low|bas)$/i;

/**
 * A permission asked for one of MoonAgentic's own tools, as agents name the tools of an MCP
 * server: `mcp__moonagentic__list_threads` for Claude Code, `mcp_moonagentic_list_threads`
 * for Antigravity, which says it only in the call's title ("Run mcp_moonagentic_…").
 */
export const OWN_TOOL = new RegExp(
  `^(?:Run )?mcp_{1,2}moonagentic_{1,2}(?:${COORDINATOR_TOOLS.map((t) => t.name).join("|")})$`,
);
export const OWN_THREAD_TOOL = new RegExp(
  `^(?:Run )?mcp_{1,2}moonagentic_{1,2}(?:${THREAD_TOOLS.map((t) => t.name).join("|")})$`,
);

/** A known, open pull request is asked about again this often while a screen is connected. */
export const PR_WATCH_MS = 60_000;
/** Quiet open pull requests (no active prWatch or pending checks) poll slower with no clients. */
export const PR_IDLE_WATCH_MS = 5 * 60_000;
/** How long each project's GitHub remote (`owner/name`) is cached before re-reading git config. */
export const REMOTE_CACHE_MS = 10 * 60_000;

/**
 * What changes whenever a repository's remotes do: its own `config`, as a date and a size.
 * Nothing for a folder that does not hold that file itself, like a worktree.
 */
export function remotesConfig(dir: string | undefined): string | undefined {
  if (!dir) return undefined;
  try {
    const config = statSync(path.join(dir, ".git", "config"));
    return `${config.mtimeMs}:${config.size}`;
  } catch {
    return undefined;
  }
}
/** Pull requests turned green at once before the coordinator's conversation says so. */
export const GREEN_AT_ONCE = 2;
/** The setting that keeps the mascot of each role the user changed. */
export const ROLE_MASCOTS = "roleMascots";
/** Whether artifact pages may load the known libraries and fonts; on unless turned off. */
export const ARTIFACT_LIBRARIES = "artifactLibraries";
/** The files of threads' branches deleted from « Artefacts », with when. */
export const HIDDEN_ARTIFACTS = "artifactsHidden";
export const MAX_HIDDEN_ARTIFACTS = 2000;
/** Characters kept of what an agent last said, for lists of threads. */
export const SUMMARY_LIMIT = 160;

/** The first lines of a reply as one short line, without Markdown marks. */
export function summaryOf(reply: string, limit = SUMMARY_LIMIT): string {
  const flat = reply
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(
      /`[^`\n]*`|(?<![\p{L}\p{N}_=])==(?:!!|!|\+)?(?=[^\s=!+])([^\n]*?[^\s=])==(?![\p{L}\p{N}_=])/gu,
      (match, inner: string | undefined) => (inner !== undefined ? inner : match),
    )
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
export function proseOf(reply: string): string {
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

export const settingValues = (settings: AgentSetting[]) =>
  settings.length ? Object.fromEntries(settings.map((s) => [s.id, s.current])) : undefined;

/** Keeps a message's checkpoint from git's garbage collection, out of sight of branches. */
export const checkpointRef = (threadId: string, itemId: string) =>
  `refs/moonagentic/${threadId}/${itemId.replace(/^user:/, "")}`;
/** Keeps the files of an archived thread, uncommitted ones included, until it comes back. */
export const archiveRef = (threadId: string) => `refs/moonagentic/${threadId}/archive`;
/** Keeps the files a conversation found in the project it moved into, to go back to. */
export const movedRef = (threadId: string) => `refs/moonagentic/${threadId}/moved`;
/** Where the files a step back takes away are kept, one ref for each step back. */
export const undoneRef = (threadId: string, at: number) =>
  `refs/moonagentic/${threadId}/undone-${at}`;

/** How a folder's name compares on this system: Windows does not tell `A` from `a`. */
export const folderKey = (name: string) =>
  process.platform === "win32" ? name.toLowerCase() : name;

/**
 * `find` asked once for each folder: many threads, and few ways their folders' place was
 * ever written, so the disk is looked at a few times, not once a thread.
 */
export function onceEach(find: (folder: string) => string): (folder: string) => string {
  const known = new Map<string, string>();
  return (folder) => {
    let found = known.get(folder);
    if (found === undefined) known.set(folder, (found = find(folder)));
    return found;
  };
}

/** The folder the agent works in: the worktree, or the project's folder inside it. */
export const workFolder = (workspace: Workspace) =>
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

export const REVIEW_AT_WORK = "Cette revue est en cours : arrête-la d'abord.";

/** A step back under way, kept until it is done so a stop in the middle is finished later. */
export type PendingRestore = {
  itemId: string;
  tree: string;
  checked?: {
    work: string;
    index: string;
    nextIndex: string;
    bytes?: [string, string][];
    workPaths: string[];
    indexPaths: string[];
    applied?: boolean;
  };
};

/** Owns threads and their agent sessions, and keeps every connected client in sync. */
/**
 * How long closing waits in all, within the 15 s the server gives itself to stop
 * (server.ts): what is left after it is cut short.
 */
export const CLOSE_LIMIT_MS = 11_000;
/** How often the worktrees no thread holds any more are looked for. */
export const SWEEP_EVERY_MS = 24 * 60 * 60_000;

/** Resolves once `work` settles, or after `ms` at most; a failure of `work` is not passed on. */
export function within(work: Promise<unknown>, ms: number): Promise<void> {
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
export const DELETE_BATCH = 250;
/** Lets what waits on the server run (a screen's message, a timer) before going on. */
export const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** How many of the user's last actions are known by their id, for one sent again. */
export const MAX_SENDS_KEPT = 5000;
/**
 * The id of the user's message a screen sent with `sendId`, per device as `sends` is: found
 * again after a restart. What follows `user:` names its checkpoint's git ref (`checkpointRef`),
 * so it holds no `:`: a device's id and a `sendId` are letters, digits, `_` and `-`.
 */
export const sentItemId = (client: Client, sendId: string) =>
  `user:sent-${client.deviceId ?? "owner"}-${sendId}`;
