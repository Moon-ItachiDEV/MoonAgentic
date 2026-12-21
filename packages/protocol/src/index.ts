export type {
  PairedDevice,
  RemoteAccess,
  RemoteAddress,
  DeviceReport,
  Revocation,
} from "./remote.ts";
export type { ServerJournal } from "./journal.ts";
export {
  nextRepeat,
  plannerForecast,
  plannerCalendar,
  plannerChain,
  dependencyProblem,
  PLANNER_ACCESSES,
  PLANNER_KEEP_MS,
  PLANNER_LATE_MS,
  PLANNER_MAX_TASKS,
  PLANNER_ON_TIME_MS,
  PLANNER_PRIORITIES,
  PLANNER_REPEATS,
  PLANNER_STATES,
  PLANNER_TEXT_MAX,
  plannerActive,
  plannerRevision,
  plannerTitle,
  plannerWaiting,
  repeatsOn,
} from "./planner.ts";
export type {
  PlannerAccess,
  PlannerInput,
  PlannerPatch,
  PlannerPriority,
  PlannerRepeat,
  PlannerState,
  PlannerTask,
} from "./planner.ts";
export {
  ACTIVITY_BY,
  ACTIVITY_KINDS,
  ACTIVITY_PAGE,
  type ActivityBy,
  type ActivityEntry,
  type ActivityKind,
  type ActivityPage,
} from "./activity.ts";
export {
  type AppInfo,
  type AppKind,
  type AppUpdate,
  type UpdateReceipt,
  MAX_UPDATE_NOTES,
  UPDATE_EVERY_MS,
  UPDATE_QUICK_MS,
  type UpdateNote,
} from "./app-update.ts";
import type { AppInfo } from "./app-update.ts";
import type { PlannerTask } from "./planner.ts";
export {
  botDoneTag,
  botEmoji,
  botNotices,
  botTitle,
  digestNotice,
  displayNotice,
  currentThreadNotice,
  failedTag,
  finishedTag,
  greenToMerge,
  type Notice,
  noticesFor,
  prReadyTag,
  settledTags,
  waitingTag,
} from "./notices.ts";
export {
  DEFAULT_NOTIFICATION_SETTINGS,
  inQuietHours,
  localTime,
  MAX_MUTED_PROJECTS,
  NOTICE_CHANNELS,
  NOTICE_KINDS,
  type NoticeChannel,
  type NoticeKind,
  type NotificationSettings,
  onComputer,
  onPhone,
  quietNow,
  readNotificationSettings,
} from "./notification-settings.ts";
import type { NotificationSettings } from "./notification-settings.ts";

export { isOrchestrator, isOrchestratorModel } from "./orchestrator.ts";
export { MEMORY_GLOBAL } from "./memory.ts";
export type {
  MemoryEntry,
  MemoryGroup,
  MemoryOverview,
  MemoryReview,
  MemorySource,
  MemoryUse,
  MemoryWriter,
} from "./memory.ts";
import type { MemoryOverview } from "./memory.ts";
export {
  findWanted,
  ROLE_DEFAULTS,
  ROLE_OF_KIND,
  ROLE_SLOTS,
  ROLES,
  roleBackup,
  roleOfThread,
  rolePick,
  type Role,
  type RoleModels,
  type RolePick,
  type RoleSettings,
  type RoleSlot,
} from "./roles.ts";
import { ROLE_OF_KIND, ROLES, rolePick, type RoleModels } from "./roles.ts";
export {
  limitsModel,
  MAX_FALLBACK_MODELS,
  type ProjectQuotaRules,
  spentUntil,
  type ThreadQuota,
  tightest,
} from "./quota.ts";
import type { ProjectQuotaRules, ThreadQuota } from "./quota.ts";
export {
  applyRulings,
  applyVotes,
  MOONAGENTIC_REVIEW_CONTEXT,
  MOONAGENTIC_REVIEW_MARKER,
  REVIEW_JUDGE,
  verdictOf,
  normalPath,
  REVIEW_SEVERITIES,
  REVIEW_SLOTS,
  reviewAtWork,
  severityOf,
  slotReviewer,
  synthesize,
  type PrReview,
  type PrReviewPublished,
  reviewRoles,
  reviewDisputed,
  reviewBlocks,
  type ReviewEvidence,
  type PrReviewer,
  type PrReviewPhase,
  type ReviewFinding,
  type ReviewNote,
  type ReviewPoint,
  type ReviewSeverity,
  type ReviewSlot,
  type ReviewVerdict,
  type ReviewVote,
  type ReviewRuling,
  type PrJudge,
} from "./pr-review.ts";
import { reviewAtWork, type PrReview } from "./pr-review.ts";

export type AgentId = string;

export interface ModelChoice {
  id: string;
  name: string;
  description?: string;
}

export interface QuotaScenario {
  label: string;
  primary?: FavoriteRef;
  unavailable?: string;
  choices: {
    ref: FavoriteRef;
    via: "project" | "role";
    reason?: string;
    losses: string[];
    quota: "unknown" | "spent" | "available";
    reset?: number;
    readAt?: number;
    extra: string[];
    back: boolean;
  }[];
  resume: boolean;
  returnAt?: number;
}
export function handoffRevision(t: Thread): string {
  return JSON.stringify([
    recipientRevision(t),
    t.updatedAt,
    t.pendingPlan,
    t.settingsApplied,
    t.archived,
    !!t.held,
  ]);
}
export interface HandoffReceipt {
  phase: "agent" | "model" | "mode" | "effort" | "done";
  changed: boolean;
  agentId: string;
  model?: string;
  settings?: Record<string, string>;
  live: boolean;
  planning: boolean;
  error?: string;
}
export interface MissionOrder {
  coordinatorId: string;
  order: string[];
  active: number;
  limit: number;
  next?: string;
  revision: string;
  note?: string;
}
export type AttemptState = "idle" | "running" | "waiting" | "failed" | "cancelled" | "unknown";
export interface AttemptReport {
  threadId: string;
  itemId: string;
  at: number;
  failed: boolean;
  summary: string;
}
export interface MissionAttempt {
  id: string;
  start: number;
  end?: number;
  agent?: string;
  model?: string;
  state: AttemptState;
  error?: string;
  events: {
    itemId: string;
    at: number;
    label: string;
    kind?: "permission" | "handoff" | "cancelled" | "restarted" | "artifact" | "agent";
    detail?: string;
  }[];
  reports: AttemptReport[];
}
export interface MissionJournal {
  attempts: MissionAttempt[];
  unlinked: AttemptReport[];
  before?: number;
  partial: boolean;
}
export interface MissionEvidence {
  kind: "answer" | "artifact";
  id: string;
  label: string;
  at: number;
  version: string;
}
export interface MissionVerdict {
  evidence: MissionEvidence;
  at: number;
  by: string;
  decision: "review" | "accepted" | "refused";
}
export interface MissionCriterion {
  id: string;
  text: string;
  author: string;
  created: number;
  history: MissionVerdict[];
}
export interface MissionChecklist {
  revision: string;
  criteria: (MissionCriterion & { state: MissionVerdict["decision"] | "missing" | "changed" })[];
  choices: MissionEvidence[];
  artifacts: Artifact[];
  capped: boolean;
}
/** Same relative names for the comparison shown before an assignment and the saved record. */
export function assignmentPath(value: string): string | undefined {
  const relative = value.trim().replaceAll("\\", "/").replace(/^\.\//, "");
  if (
    value.trim().length > 400 ||
    /^[a-z]:/i.test(relative) ||
    [...relative].some((c) => c.charCodeAt(0) < 32) ||
    relative.split("/").some((part) => !part || part === ".." || part === ".")
  )
    return;
  return relative;
}

export interface FileAssignment {
  paths: string[];
  readOnly: boolean;
  note: string;
}
export interface MissionFiles {
  at: number;
  shared: boolean;
  sides: (FileAssignment & {
    id: string;
    branch?: string;
    changes: string[];
    omitted: number;
    unavailable: boolean;
    expected: string;
  })[];
}
export interface BudgetScope {
  descendants: boolean;
  include: string[];
  exclude: string[];
}
export interface MissionBudgetRule extends BudgetScope {
  unit: string;
  limit: number;
}
export interface MissionBudget {
  revision: string;
  rule?: MissionBudgetRule;
  ids: string[];
  last?: number;
  at: number;
  tokens: number;
  records: number;
  unpriced: number;
  costs: { currency: string; amount: number; records: number }[];
  crossed: number[];
}
/** Treat selections as sets of thread ids, even when two roots share descendants.
 * Exclusions apply to individual threads, never silently excluding their children. */
export function missionScope(threads: Thread[], root: string, selection: BudgetScope) {
  const project = threads.find((t) => t.id === root)?.projectId;
  const available = threads.filter((t) => t.projectId === project);
  const include = new Set([root, ...selection.include]);
  const exclude = new Set(selection.exclude);
  if (selection.descendants) {
    const links = new Map<string, string[]>();
    for (const t of available)
      for (const parent of [t.parentId, t.openedBy])
        if (parent) {
          const ids = links.get(parent) ?? [];
          ids.push(t.id);
          links.set(parent, ids);
        }
    for (const id of include) for (const child of links.get(id) ?? []) include.add(child);
  }
  return available
    .filter((t) => include.has(t.id) && (t.id === root || !exclude.has(t.id)))
    .map((t) => t.id)
    .sort();
}
export interface WorkSuspension {
  at: number;
  id: string;
  state: "requested" | "confirmed" | "unknown";
  resume: "turn" | "queue" | "line" | "quota" | "parent";
}
export interface ActivityRow {
  id: string;
  threadId?: string;
  revision: string;
  name: string;
  category: "thread" | "helper" | "plan" | "external";
  state: "active" | "queued" | "requested" | "confirmed" | "unknown" | "waiting";
  hint:
    | "helperOnly"
    | "operation"
    | "archivedMission"
    | "alsoHelper"
    | "briefWaiting"
    | "queuedMessages"
    | "resumeQuota"
    | "hostSlot"
    | "requestContinuation"
    | "planNext"
    | "planRunning"
    | "externalOn"
    | "externalOff";
  waiting?: number;
  action?: "stop" | "resume";
  at?: number;
}
export interface ActivityPanel {
  rows: ActivityRow[];
  at: number;
  warnings: string[];
}
export type FirstRunResult =
  | "ok"
  | "no-project"
  | "not-directory"
  | "missing"
  | "unreadable"
  | "read-only"
  | "no-agent"
  | "unavailable"
  | "consent"
  | "sign-in"
  | "session-failed";
export interface AgentInfo {
  id: AgentId;
  name: string;
  /** Two-letter badge shown in the UI, e.g. "CC". */
  short: string;
  available: boolean;
  /** Why the agent cannot run, shown to the user when `available` is false. */
  hint?: string;
  /** Models the agent offered the last time one of its sessions started; absent until then. */
  models?: ModelChoice[];
  /** When the cached model list was last confirmed from a live session. */
  modelsAt?: number;
  /** The model a new thread gets when the user picks none. */
  defaultModel?: string;
  /** Why the agent could not list or refresh its models. */
  modelsError?: string;
  /** Other settings the agent offers, such as its mode (plan, agent…) or reasoning effort. */
  settings?: AgentSetting[];
  /** Settings observed for specific models, when choices (such as reasoning effort) vary by model. */
  modelSettings?: Record<string, AgentSetting[]>;
  /** Last authoritative settings observation for each model, separate from the model list. */
  modelSettingsAt?: Record<string, number>;
  /** The `/` commands the agent listed the last time one of its sessions started. */
  commands?: AgentCommand[];
  /** The program that starts it, once found on this machine. */
  command?: string;
  /** How to sign in with the agent's own tool, outside MoonAgentic. */
  login?: string;
  /** Added by the user in Connexions rather than built in. */
  custom?: boolean;
  /** What the last check found: the agent answered and opened a session, or why not. */
  check?: AgentCheck;
  /** The moon that stands for the agent while it works, when it has one. */
  mascot?: Mascot;
  /** Hermes and the user's own Hermes bots: the only agents that can have a moon. */
  mascotAllowed?: true;
}

/** The moon's outline: a crescent, a cratered full moon or a smooth orb. */
export const MASCOT_SHAPES = ["crescent", "full", "orb"] as const;
/** The moon's tint and the sky behind it. */
export const MASCOT_COLORS = ["ice", "violet", "pink", "mint", "amber", "silver"] as const;

export interface Mascot {
  shape: (typeof MASCOT_SHAPES)[number];
  color: (typeof MASCOT_COLORS)[number];
}

/** Mascots agents have until the user picks another one, or none. */
export const DEFAULT_MASCOTS: Readonly<Record<AgentId, Mascot>> = {
  hermes: { shape: "crescent", color: "ice" },
};

export interface AgentCheck {
  at: number;
  ok: boolean;
  /** The agent's own name and version, as it gave them when it started. */
  version?: string;
  /** True when the agent said it needs the user to sign in first. */
  signInNeeded?: boolean;
  error?: string;
}

/** An ACP agent the user added: a command that speaks ACP on its standard input and output. */
export interface CustomAgentInput {
  name: string;
  command: string;
  args: string[];
}

/** A permission request waiting for an answer, in any thread. */
export interface PendingRequest {
  threadId: string;
  itemId: string;
  title: string;
  options: PermissionOption[];
  at: number;
}

/** A `/` command the agent offers, sent to it as the start of a message. */
export interface AgentCommand {
  name: string;
  description: string;
  /** What to type after the command, when it takes some input. */
  hint?: string;
}

/** A skill: a method written in a `SKILL.md` that the agent loads when it is called with `$`. */
export interface Skill {
  name: string;
  description: string;
  /** Where it was found: in the project, or in the user's own folder. */
  scope: "project" | "user";
  /** Its `SKILL.md`, relative to the project for a project skill, from the home folder otherwise. */
  path: string;
  /** `user-invocable: false` in its front matter: only the agent calls it, the menus leave it out. */
  userInvocable?: false;
  /**
   * `disable-model-invocation: true`: the agent never loads it on its own, only when the user
   * calls it; MoonAgentic then hands its text over whatever the agent.
   */
  modelInvocable?: false;
  /** The Claude Code or Antigravity plugin it comes with: it is called `plugin:skill`. */
  plugin?: string;
}

/** The agents a skill is given to, each by the folder it reads skills from. */
export const SKILL_AGENTS = ["claude", "codex", "antigravity", "hermes"] as const;
export type SkillAgent = (typeof SKILL_AGENTS)[number];

/** What a skill is for, by which the settings group them. */
export const SKILL_USAGES = ["front", "back", "server", "memory", "docs", "other"] as const;
export type SkillUsage = (typeof SKILL_USAGES)[number];

/** Where an installed skill came from, when MoonAgentic installed it. */
export type SkillSource =
  | {
      kind: "github";
      repo: string;
      path: string;
      ref?: string;
      /** The commit it was installed from. */
      commit?: string;
      /** Its folder's git tree at that commit: what tells a new version from the same one. */
      tree?: string;
    }
  | { kind: "command"; command: string }
  | { kind: "app" };

/**
 * A skill in the folders agents read: the user's own (every project) or one project's. One
 * entry per name, whichever agents' folders hold a copy of it.
 */
export interface InstalledSkill {
  name: string;
  description: string;
  /** In the home folder (every project), or in one project's folder. */
  projectId?: string;
  /** The agents that read it: those whose folder holds a copy. */
  agents: SkillAgent[];
  /** Its folders, relative to the home folder or the project (absolute for Hermes). */
  paths: string[];
  /** Files in its folder (its `SKILL.md` and what comes with it). */
  files: number;
  source?: SkillSource;
  installedAt?: number;
  /** What it is for: chosen in its window, guessed from its name and description otherwise. */
  usage: SkillUsage;
  /**
   * What GitHub held when MoonAgentic last looked (skills.checkUpdates): its last commit, and
   * whether the skill's folder changed there since it was installed.
   */
  latest?: SkillLatest;
}

/** A skill's repository as last read on GitHub. */
export interface SkillLatest {
  commit: string;
  /** Its folder differs from the one installed: an update is there to take. */
  changed: boolean;
  checkedAt: number;
}

/** A skill found in a GitHub repository, before it is installed. */
export interface FoundSkill {
  name: string;
  description: string;
  /** Its folder in the repository; empty for a skill at the repository's root. */
  path: string;
}

/** A command that installs skills, as it will run: where, and the npm package it starts. */
/**
 * What MoonAgentic makes of a command before it runs: a known skills installer runs on « Lancer »,
 * any other command only once the user said they trust it, and a line that chains commands,
 * redirects them, expands variables or starts a shell does not run at all.
 */
export type SkillCommandCheck =
  { kind: "known" } | { kind: "unknown" } | { kind: "refused"; reason: string };

export interface SkillCommandPlan {
  command: string;
  dir: string;
  /** The package `npx` starts, read from npm: shown before it runs. */
  npm?: { name: string; version?: string };
  check: SkillCommandCheck;
}

/** How a command that installs skills ended: what it added and what else it changed. */
export interface SkillRunEnd {
  code: number | null;
  /** Skills that were not there before it ran. */
  added: string[];
  /** Other files it changed among those agents read (settings, hooks…), relative to `dir`. */
  changed: string[];
  error?: string;
  /** Stopped from the app (« Arrêter »): its exit code says nothing then. */
  stopped?: boolean;
}

/** A command that installs skills, as it started. */
export interface SkillRunStart {
  command: string;
  /** Run in this project's folder; in the home folder otherwise. */
  projectId?: string;
  startedAt: number;
}

/**
 * A command that installs skills, running or ended and not yet put away: kept by the server so
 * that the settings show it again when they are opened again, on any device.
 */
export interface SkillRunInfo extends SkillRunStart {
  runId: string;
  /** The end of what it wrote. */
  output: string;
  ended?: SkillRunEnd;
}

/** A `/` command written for the project, in `.moonagentic/commands/<name>.md`. */
export interface ProjectCommand {
  name: string;
  description: string;
  /** The message it stands for; `$ARGUMENTS` takes what follows the command. */
  template: string;
}

/** The protocol counts Unicode code points after trimming. The trigram
 * index only finds matches from the third code point onwards. */
export const MAX_SEARCH_CHARS = 200;
export function messageSearchState(query: string): "short" | "long" | "ready" {
  let length = 0;
  for (const _ of query.trim()) if (++length > MAX_SEARCH_CHARS) return "long";
  return length < 3 ? "short" : "ready";
}

/** A message that matched a quick search. */
export interface SearchHit {
  threadId: string;
  itemId: string;
  kind: "user" | "agent";
  /** The text around the match. */
  snippet: string;
}

/** A setting an agent offers for its sessions, other than the model. */
export interface AgentSetting {
  /** The agent's own id for the setting. */
  id: string;
  kind: "mode" | "effort";
  choices: ModelChoice[];
  /** What the agent picks on its own for a new session. */
  current: string;
}

/** Settings the agent offers for `model`, falling back to its general settings when unobserved. */
export function agentSettingsFor(
  agent: Pick<AgentInfo, "settings" | "modelSettings"> | undefined,
  model: string | undefined,
): AgentSetting[] {
  if (!agent) return [];
  if (model && agent.modelSettings && Object.hasOwn(agent.modelSettings, model)) {
    return agent.modelSettings[model]!;
  }
  return agent.settings ?? [];
}

/** A mode that plans before acting: Claude's « plan », Codex's « Plan »… */
export const isPlanChoice = (choice: ModelChoice) =>
  /plan/i.test(choice.id) || /plan/i.test(choice.name);

/**
 * Whether a thread's agent is in its plan mode now (`/plan`): its own value of the mode
 * setting, or the agent's when the thread has none yet.
 */
export function inPlanMode(
  settings: AgentSetting[] | undefined,
  values: Record<string, string> | undefined,
): boolean {
  const mode = settings?.find((s) => s.kind === "mode");
  if (!mode) return false;
  const current = values?.[mode.id] ?? mode.current;
  const choice = mode.choices.find((c) => c.id === current);
  return !!choice && isPlanChoice(choice);
}

/** The agent's plan mode, when it has one, and the mode it goes back to. */
export function planModes(
  settings: AgentSetting[] | undefined,
): { setting: AgentSetting; plan: string; normal: string } | undefined {
  const setting = settings?.find((s) => s.kind === "mode");
  if (!setting) return undefined;
  const plan = setting.choices.find(isPlanChoice);
  if (!plan) return undefined;
  // Back to the agent's usual mode, or to the first one that is not planning.
  const normal =
    setting.current !== plan.id
      ? setting.current
      : setting.choices.find((c) => c.id !== plan.id)?.id;
  return normal ? { setting, plan: plan.id, normal } : undefined;
}

/** How much of the agent's context window the conversation fills, as the agent reports it. */
export interface ContextUsage {
  used: number;
  size: number;
  /** What the session has cost so far, when the agent says. */
  cost?: { amount: number; currency: string };
}

/**
 * An MCP server handed to agent sessions. Secret values (environment variables, HTTP
 * headers) stay on the server; clients only see their names.
 */
/** True when the threads of that project get the server, once it is enabled. */
export const mcpReaches = (
  server: { projectIds?: string[]; exceptProjectIds?: string[] },
  projectId: string | undefined,
): boolean =>
  server.projectIds
    ? projectId !== undefined && server.projectIds.includes(projectId)
    : projectId === undefined || !server.exceptProjectIds?.includes(projectId);

export interface McpServerInfo {
  id: string;
  name: string;
  enabled: boolean;
  transport: "stdio" | "http";
  /** Masked placeholder for older clients. URLs and process arguments stay on the host. */
  target: string;
  /** Names of the environment variables (stdio) or headers (http) it is given. */
  secretNames: string[];
  /** The projects whose threads get it: every project when left out, none when empty. */
  projectIds?: string[];
  /** For every project (no `projectIds`), these ones left out. */
  exceptProjectIds?: string[];
  /**
   * Given to a review's reviewers too. Left out, only the agents that write the code get it:
   * a thread's own agent and a coordinator.
   */
  allRoles?: boolean;
  /** The agents whose threads get it: every agent when left out, none when empty. */
  agentIds?: string[];
}

/** Compare only the policy, without ever serializing a URL or command. */
export function mcpPolicyKey(s: McpServerInfo) {
  const ids = (items?: string[]) => (items ? [...items].sort() : null);
  return JSON.stringify([
    s.id,
    s.enabled,
    ids(s.projectIds),
    ids(s.exceptProjectIds) ?? [],
    !!s.allRoles,
    ids(s.agentIds),
  ]);
}

/** A tool an MCP server offers, as it lists it. */
export interface McpTool {
  /** Names only. Never defaults, examples, argument values or output. */
  inputs?: string[];
  name: string;
  description?: string;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  createdAt: number;
  /** True when the folder is in a git repository, so threads can get their own branch. */
  git?: boolean;
  /** Kept at the top of the list of projects. */
  pinned?: boolean;
  /** Put away: out of the lists and the pickers, its threads kept as they are. */
  archived?: boolean;
  /**
   * Locked with /lock: nothing of it is sent, its threads and requests, until
   * the code is given. Its agents keep working.
   */
  locked?: boolean;
  /** Shown in place of the folder: an emoji or one or two letters, set in its settings. */
  icon?: string;
  /** The tint of its icon, among {@link PROJECT_COLORS}. */
  color?: ProjectColor;
  /** What its threads do when a model's quota runs out; nothing while unset. */
  quota?: ProjectQuotaRules;
  /**
   * False when a thread's branch is kept once its pull request is merged: by default
   * MoonAgentic deletes it then, in the project's repository only (« Supprimer après la fusion »).
   */
  deleteMerged?: false;
  /**
   * False when the project's folder is left as it is: by default MoonAgentic brings it up to
   * GitHub's copy of its default branch (fast-forward only, a clean folder, no agent in it)
   * before a new thread and before a turn that works right in it.
   */
  autoPull?: false;
  /**
   * True when MoonAgentic automatically runs `/revue` on open non-draft pull requests of this
   * project and publishes the `MoonAgentic Review` status check and synthesis comment on GitHub.
   */
  autoReview?: true;
  /**
   * Put on hold from its settings: its running turns were stopped, and what its agents would
   * start on their own (a coordinator's threads, a planned task) waits until it goes on.
   * What the user writes still goes.
   */
  paused?: true;
}

/** The tints a project's icon can take; the web app gives each its shade in both themes. */
export const PROJECT_COLORS = [
  "moon",
  "sky",
  "mint",
  "sun",
  "coral",
  "rose",
  "violet",
  "slate",
] as const;
export type ProjectColor = (typeof PROJECT_COLORS)[number];
/** At most this many characters for a project's icon: an emoji with its modifiers fits. */
export const MAX_PROJECT_ICON = 16;
/** Keep the same word boundaries as the host's automatic context. The rest of the draft stays local. */
export function contextWords(text: string) {
  const words = [];
  const tokens = /(?<=^|[\s(])(?:@(?:"([^"\n]+)"|([^\s@]+))|\$([A-Za-z0-9][\w.:-]*))/g;
  for (const hit of text.matchAll(tokens)) {
    const name = hit[3]
      ? "$" + hit[3].replace(/[.:-]+$/, "").toLowerCase()
      : (hit[1] ?? hit[2] ?? "").replaceAll("\\", "/");
    words.push({ raw: hit[0], name, from: hit.index, to: hit.index + hit[0].length });
  }
  return words;
}
export interface ContextTarget {
  name: string;
  canEmbed: boolean;
  inline: boolean;
}

/** At most this many files in one answer to `files.search`. */
export const MAX_FILE_RESULTS = 5000;
/** At most this many bytes for a setup file edited from the app (AGENTS.md, a skill…). */
export const MAX_SETUP_FILE = 256 * 1024;
/** At most this many bytes for a project's shared memory notes (injected on fresh sessions). */
export const MAX_PROJECT_MEMORY = 16 * 1024;
/** At most this many characters for one note added from Réglages › Mémoire. */
export const MAX_MEMORY_NOTE = 2000;

/** A skill kept in the project, with its text, for its settings. */
export interface ProjectSkill {
  name: string;
  description: string;
  /** Its `SKILL.md`, relative to the project. */
  path: string;
  /** What follows its front matter. */
  body: string;
}

/**
 * What a project gives its agents, read from its folder and MoonAgentic for its settings:
 * the shared instructions (`AGENTS.md`), whether Claude Code reads them too, its shared
 * memory notes, its commands and skills.
 */
export interface ProjectSetup {
  /** Filesystem mtime when the shared instructions were read. */
  rulesUpdatedAt?: number;
  /** `AGENTS.md` at the project's root; empty while there is none. */
  rules: {
    text: string;
    exists: boolean;
    /** Over {@link MAX_SETUP_FILE}: shown nowhere and not written from the app. */
    tooBig?: true;
  };
  /**
   * `CLAUDE.md`, which Claude Code reads in place of `AGENTS.md`: missing, importing
   * `AGENTS.md` (or a link to it), or a separate file.
   */
  claude: "missing" | "imports" | "separate";
  /**
   * Durable notes shared across every agent and every worktree of the project, kept in
   * MoonAgentic rather than in git. Empty while nothing has been noted yet.
   */
  memory: {
    text: string;
    updatedAt?: number;
  };
  commands: ProjectCommand[];
  skills: ProjectSkill[];
  /**
   * Those of these files git sees as changed and not yet committed, in a git project: a
   * thread on its own branch starts from the last commit, so it does not see them yet.
   */
  uncommitted?: string[];
}

/** A thread's own branch, checked out in a separate folder (a git worktree). */
export interface Workspace {
  branch: string;
  path: string;
  /** The commit the branch started from, once the worktree exists. */
  base?: string;
  /** The branch it started from, which a pull request targets. */
  baseBranch?: string;
  /**
   * Where the project sits inside the repository (`apps/web`), when it is not at its root:
   * the agent works in that folder of the worktree.
   */
  subdir?: string;
  /**
   * While the thread is archived, or its folder could only be removed in part: the files it
   * had, uncommitted ones included, as a tree. They come back when its folder is made again.
   */
  archivedTree?: string;
  /** The pull request, or the page to open one, after the last push. */
  prUrl?: string;
  prOpened?: boolean;
  /**
   * The number of a pull request opened elsewhere that the thread took over: `branch` is that
   * pull request's own, made by someone else, so its commits go to it and none is opened.
   */
  pullRequest?: number;
}

/** One changed file in a thread's workspace, compared with where its branch started. */
export interface ReviewFile {
  path: string;
  /** The path before a rename. */
  from?: string;
  status: "added" | "modified" | "deleted" | "renamed";
  /** Line counts; null for a binary file. */
  added: number | null;
  removed: number | null;
  /** The unified diff hunks, from the first `@@` line. */
  patch: string;
  truncated?: boolean;
}

export type ThreadStatus = "idle" | "running" | "waiting" | "error";

/** `edits`: file edits inside the thread's folder pass on their own; commands and outside paths still ask. */
export const PERMISSION_MODES = ["supervised", "edits", "full"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export interface AccessReport {
  /** Fingerprint of the preview and the pending operations it would affect. */
  revision: string;
  agents: AccessComparison[];
}
export type AccessExample =
  "read" | "edit" | "outside" | "history" | "tests" | "connector" | "pending";
export interface AccessComparison {
  threadId: string;
  agentId: string;
  current: PermissionMode;
  planning: boolean;
  actions: {
    example: AccessExample;
    /** Original label for a real operation. Leave the agent's wording intact. */
    title?: string;
    rule: AccessExample | "plan" | "role" | "granted";
    result: Record<PermissionMode, "ask" | "automatic" | "unknown">;
  }[];
}

/** One agent and model, for a kind of work or a role in a review. */
export interface AgentChoice {
  agentId: AgentId;
  model?: string;
  /** The agent's settings it starts with, such as its reasoning effort. */
  settings?: Record<string, string>;
}

/** An agent's turn with no sign of progress for this long is said to be quiet. */
export const AGENT_QUIET_MS = 10 * 60_000;
/** An agent's turn with no sign of progress for this long is stopped. */
export const AGENT_SILENCE_STOP_MS = 30 * 60_000;

/**
 * The first line of a thread's error when its agent's process went away in the middle of a
 * turn (shut down, crashed, connection lost). What it did so far stays in the thread, which
 * « Reprendre » takes up again with a new agent, on its earlier session when it can continue it.
 */
export const AGENT_STOPPED = "L'agent s'est arrêté avant la fin de sa réponse.";
/**
 * What a coordinator's brief to a thread is followed by when the user's own words are joined
 * to it: the agent gets both, the thread shows only the brief.
 */
export const ORIGIN_MARK =
  "\n\n---\nMessage d'origine de l'utilisateur, transmis tel quel par MoonAgentic :\n\n";
/** The roles of a review: its reviewers and its judge. */
export const ROLE_JOBS = ["rev", "arb"] as const;
export type RoleJob = (typeof ROLE_JOBS)[number];
/** The shapes a role's mascot takes. */
export const ROLE_PHASES = ["crescent", "full", "star", "planet", "chef"] as const;
/** The tints a role's mascot takes. */
export const ROLE_COLORS = [
  "moon",
  "blue",
  "orange",
  "emerald",
  "violet",
  "rose",
  "gold",
  "crimson",
  "silver",
] as const;
export interface RoleMascot {
  phase: (typeof ROLE_PHASES)[number];
  color: (typeof ROLE_COLORS)[number];
}
export type RoleMascots = Partial<Record<RoleJob, RoleMascot>>;

/** Starts how the agent of a coordinator's thread is asked to answer: for it, not shown. */
export const REPLY_MARK = "\n\n---\nComment répondre, consigne de MoonAgentic :\n\n";
/** The language a fenced block of an answer is marked with to be shown as a review card. */
export const VERDICT_FENCE = "moon-revue";
/** The part of a coordinator's message the thread shows: its brief, without what is for the agent. */
export const briefOf = (text: string): string => {
  const at = [text.indexOf(REPLY_MARK), text.indexOf(ORIGIN_MARK)].filter((i) => i >= 0);
  return at.length ? text.slice(0, Math.min(...at)) : text;
};
/** What « Reprendre » asks the agent, after a stop. */
export const RESUME_TEXT = "Tu as été interrompu : reprends là où tu t'es arrêté.";

/** True for a thread error that says its agent stopped, as said now or by an older server. */
export const agentStopped = (error: string | undefined): boolean =>
  !!error && (error.startsWith(AGENT_STOPPED) || /^ACP connection closed\b/i.test(error));

/** How many times MoonAgentic sends the agent to fix its pull request by itself, at most. */
export const PR_WATCH_TRIES = 3;

/**
 * « Corriger tout seul », on a thread whose branch has a pull request: when its checks fail
 * or it conflicts with its base, the agent is told, fixes it, and MoonAgentic pushes the fix.
 * At most `max` times, then it is the user's again. Present while it is on.
 */
export interface PrWatch {
  /** Fixes asked for so far. */
  tries: number;
  max: number;
  /** What was last acted on, such as `ci:<commit>`: never twice for the same. */
  handled?: string;
  /**
   * Everything acted on for the branch's last commit (`ci:<commit>`, `conflict:<commit>`):
   * a failure seen again on that commit, after another one, is not acted on again.
   */
  done?: string[];
  /** What the last fix was for. */
  last?: "ci" | "conflict";
  /** True once `max` fixes did not make it pass: nothing more is tried. */
  exhausted?: true;
  /** Why the last fix could not be pushed, when it could not. */
  error?: string;
}

/** How many messages a thread keeps waiting at most. */
export const MAX_QUEUED_MESSAGES = 20;

/**
 * A message written while the thread's agent was at work, by the user or by the project's
 * coordinator. It waits its turn, can be changed or taken out meanwhile, and goes by itself
 * once the turn before it is over.
 */
export interface QueuedMessage {
  id: string;
  /** Changes on edits, while the message id and delivery order stay stable. */
  revision?: string;
  /** A direct submission received during a configuration change. */
  sentId?: string;
  images?: ImageRef[];
  text: string;
  /**
   * Left by the project's coordinator, sent by the user through Hermes on Discord, or sent by
   * another bot (`fromBot`).
   */
  from?: "coordinator" | "hermes" | "bot";
  /** The bot that sent it, for `from: "bot"`. */
  fromBot?: string;
  /** For a bot's mission: its card in the sending bot's conversation (`delegated`). */
  mission?: string;
  /** When it was written. */
  at: number;
}

/** Compare a queue preview without retransmitting anyone's text. */
export function queueRevision(
  thread: Pick<
    Thread,
    | "id"
    | "projectId"
    | "agentId"
    | "model"
    | "helper"
    | "queue"
    | "status"
    | "permissionMode"
    | "suspension"
  >,
): string {
  return JSON.stringify([
    thread.id,
    thread.projectId,
    thread.agentId,
    thread.model,
    thread.helper,
    // A previously harmless "send" may now interrupt another turn.
    thread.status,
    thread.permissionMode,
    thread.suspension?.id,
    thread.queue?.map((row) => [row.id, row.revision]),
  ]);
}

/** Recipient as seen when a user checks a message. Never include the draft or queue text. */
export function recipientRevision(t: Thread): string {
  return JSON.stringify([
    t.workspace?.branch,
    queueRevision(t),
    Object.entries(t.settings ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  ]);
}

/** A run of coordinator messages is delivered together as one turn. */
export function queueTurns(queue: readonly QueuedMessage[]) {
  let turn = 0;
  return queue.map((row, index) => {
    if (row.from !== "coordinator" || queue[index - 1]?.from !== "coordinator") turn++;
    return turn;
  });
}

export interface Thread {
  /** Selective stop barrier. Only a new explicit user action can lift it. */
  suspension?: WorkSuspension;
  /** A separate exploration, with no inherited session, approval or draft. */
  variant?: { threadId: string; itemId: string; base: "checkpoint" | "head" | "blank" };
  id: string;
  projectId: string;
  title: string;
  agentId: AgentId;
  status: ThreadStatus;
  permissionMode: PermissionMode;
  /** The model the agent runs, once known. */
  model?: string;
  /** The value of each of the agent's other settings, by setting id. */
  settings?: Record<string, string>;
  /**
   * Whether a running session confirmed the reasoning effort in `settings`: false when it was
   * set before the agent started, changed (or the model changed) while the agent was stopped,
   * or left out by a resumed session. Changing another setting of a stopped agent leaves it.
   */
  settingsApplied?: boolean;
  /** Keep a plan-mode handoff constrained until the live session confirms it. */
  pendingPlan?: true;
  /** Hidden when the agent does not report it. */
  usage?: ContextUsage;
  /** True when the agent offers a /compact command to shrink its context. */
  canCompact?: boolean;
  /** The `/` commands this thread's agent offers, as it last listed them. */
  commands?: AgentCommand[];
  /**
   * In a snapshot only, in place of `commands`: its place in the snapshot's `commandLists`.
   * Each thread of an agent holds the same list: sent once, the state of 3 000 threads went
   * from 10 MB to 1 MB (N7). `unpackSnapshot` puts it back.
   */
  commandList?: number;
  /** Kept at the top of the sidebar. */
  pinned?: boolean;
  /**
   * Resolved (« Résolu »): out of the lists of work under way, its worktree removed until
   * it is reopened. Its files, uncommitted ones included, are kept in git meanwhile.
   */
  archived?: boolean;
  /** Its pull request as GitHub last described it, once one is known. */
  pr?: ThreadPullRequest;
  /** The start of what its agent last said, for lists of threads. */
  summary?: string;
  /** Set when the thread works on its own branch rather than in the project folder. */
  workspace?: Workspace;
  /**
   * A project's coordinator: the one conversation the user talks to about the whole
   * project. It answers, or opens a thread for the work. Kept out of lists of threads.
   */
  kind?: "coordinator";
  /** The kind of work its coordinator opened it for: its role's backup takes over on a quota. */
  work?: WorkKind;
  /**
   * The bot whose conversation this is (see `Bot`): kept out of the lists of threads and
   * projects, shown on the bots' page only.
   */
  bot?: string;
  /**
   * Its agent answered while no window had it open, or the user marked it so: shown until
   * it is opened.
   */
  unread?: boolean;
  /**
   * While its agent works: since when (ms) it has given no sign of progress, once that has
   * lasted long enough to say so. Past a longer silence the turn is stopped.
   */
  quietSince?: number;
  /**
   * Its turn waits for a place: the server already runs as many turns as it may. It starts
   * by itself once one ends.
   */
  inLine?: true;
  /** The coordinator's thread, for a thread it opened. */
  openedBy?: string;
  /** The coordinator's own name for the subject: asked again, it gets this thread back. */
  taskKey?: string;
  /** Analysis thread whose findings this independent verifier checks. */
  verifies?: string;
  /**
   * The brief it gets once a place is free: its coordinator already has as many threads
   * at work as it may run at once, so this one waits in line.
   */
  held?: string;
  /**
   * What was written for after the turn under way, in order. Each of the user's goes as a
   * turn of its own. Kept across restarts; a turn the user stopped sends none, nor does one
   * ended on an error send the user's.
   */
  queue?: QueuedMessage[];
  /** Watches its pull request and has the agent fix it; see `PrWatch`. */
  prWatch?: PrWatch;
  /** What it does about a quota that ran out: waits for it, or goes on with a fallback. */
  quota?: ThreadQuota;
  /** The review's thread, for one of its reviewers' or its judge's; a helper's, for a helper. */
  parentId?: string;
  /**
   * The thread's part: in a review, or helping the thread above with one step of its work
   * (`delegate_step`), in its folder and on its branch.
   */
  role?: "reviewer" | "helper";
  /** Works in that thread's folder rather than its own: a review's reviewer or judge, a helper. */
  worksIn?: string;
  /**
   * The helper at work on one of its steps: the thread's own turn is over, its work is not.
   * It goes on, with the helper's report, once the helper is done.
   */
  helper?: string;
  /** The review of a pull request by several agents this thread runs, set with « /revue ». */
  prReview?: PrReview;
  /** The steps its work goes through, shown at its top; see `ThreadPlan`. */
  plan?: ThreadPlan;
  /** Set when the last turn ended with an error. */
  error?: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * A thread's plan: the steps of its work, as a pill at the top of the thread that opens on the
 * whole list. Its agent keeps it with MoonAgentic's `update_plan`, its coordinator may lay it
 * down when it opens the thread; an agent that keeps a plan of its own (Claude Code's todo
 * list, Codex's plan…) fills it with that one, unless the tool was used.
 */
export interface ThreadPlan {
  entries: PlanEntry[];
  /** `tool`: set with `update_plan` or by the coordinator. `agent`: the agent's own plan. */
  from: "tool" | "agent";
  /** For the agent's own plan: the timeline item it shows. */
  item?: string;
}

/** What lists of threads need of a thread's pull request. */
export interface ThreadPullRequest {
  /** The only revision described by this status, even for an open pull request. */
  checkedHead?: string;
  url: string;
  number: number;
  state: PullRequestInfo["state"];
  /** Its checks as one: `failed` if one failed, else `pending` if one still runs. */
  checks: "none" | "pending" | "passed" | "failed";
  conflicts?: true;
  /** The repository's rules hold the merge back. */
  blocked?: true;
  /** GitHub hasn't evaluated whether the head conflicts with its base. */
  mergePending?: true;
  /** Once merged, the commit GitHub merged: its branch still on it is merged. */
  mergedHead?: string;
  /** Lines it adds and removes, as GitHub counts them. */
  additions?: number;
  deletions?: number;
}

/** What a list of threads keeps of a pull request. */
export function threadPullRequest(pr: PullRequestInfo): ThreadPullRequest {
  const counted = pr.checks.filter((c) => c.state !== "skipped");
  return {
    url: pr.url,
    number: pr.number,
    state: pr.state,
    ...(pr.head ? { checkedHead: pr.head } : {}),
    checks: counted.some((c) => c.state === "failed")
      ? "failed"
      : counted.some((c) => c.state === "pending")
        ? "pending"
        : counted.length
          ? "passed"
          : "none",
    ...(pr.conflicts ? { conflicts: true as const } : {}),
    ...(pr.conflicts === null ? { mergePending: true as const } : {}),
    ...(pr.blocked ? { blocked: true as const } : {}),
    ...(pr.state === "merged" && pr.head ? { mergedHead: pr.head } : {}),
    ...(pr.additions !== undefined ? { additions: pr.additions } : {}),
    ...(pr.deletions !== undefined ? { deletions: pr.deletions } : {}),
  };
}

/** Where a thread stands for its user, in the order a project lists them. */
export const THREAD_GROUPS = ["waiting", "running", "idle", "resolved"] as const;
export type ThreadGroup = (typeof THREAD_GROUPS)[number];

/**
 * The group of a thread, worked out from what is really going on: its agent, the review it
 * runs, its pull request. `waiting` means the next step is the user's: an answer, an
 * error to look at, a pull request to merge or whose checks failed. `members` are the
 * threads listed behind it, such as its review's reviewers.
 */
export function threadGroup(thread: Thread, members: readonly Thread[] = []): ThreadGroup {
  if (thread.archived) return "resolved";
  // A reviewer that asks the user something makes the whole review wait on them.
  if (thread.status === "waiting" || members.some((m) => m.status === "waiting" && !m.archived))
    return "waiting";
  // One waiting in line behind its coordinator starts by itself: it stays in sight with the
  // threads at work, not folded away with the idle ones.
  if (
    thread.status === "running" ||
    !!thread.held ||
    // Its helper works on one of its steps: its own turn is over, not its work.
    !!thread.helper ||
    reviewAtWork(thread.prReview) ||
    checksAtWork(thread.pr)
  )
    return "running";
  if (thread.status === "error" || thread.prReview?.phase === "failed") return "waiting";
  const pr = thread.pr;
  // An untested PR still needs the user's inspection, separately from confirmed green ones.
  if (
    pr?.state === "open" &&
    (pr.checks === "failed" || pr.conflicts || (!pr.blocked && !pr.mergePending))
  )
    return "waiting";
  return "idle";
}

/**
 * A pull request whose checks still run: the work is not over until they say how it went,
 * even when its agent's turn has ended.
 */
const checksAtWork = (pr: ThreadPullRequest | undefined): boolean =>
  (pr?.state === "open" || pr?.state === "draft") && pr.checks === "pending";

/** Never promote legacy summaries (no checked revision) or a skipped suite to green. */
export const prReady = (pr: ThreadPullRequest): boolean =>
  pr.state === "open" &&
  !pr.conflicts &&
  !pr.mergePending &&
  !pr.blocked &&
  !!pr.checkedHead &&
  pr.checks === "passed";

/** An explicit merge without checks is possible for a repository with no CI. Both
 * clients and the server must check the same conditions on the revision they see. */
export function canConfirmMerge(pr: PullRequestInfo, allowUntested = false): boolean {
  if (!pr.head || pr.conflicts !== false || pr.blocked || pr.state !== "open") return false;
  const summary = threadPullRequest(pr);
  return prReady(summary) || (allowUntested && summary.checks === "none");
}

export type ToolStatus = "pending" | "in_progress" | "completed" | "failed";

export interface PermissionOption {
  /** Set by the host only for its own per-thread choice, never inferred from an agent label or id. */
  scope?: "thread";
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

export interface PlanEntry {
  content: string;
  status: "pending" | "in_progress" | "completed";
  /** When the server saw the agent start this step, and finish it. */
  startedAt?: number;
  endedAt?: number;
  /** What the agent used while on this step: a file, a command, a tool, at most three. */
  tools?: string[];
  /** The model another agent ran this step on, when the thread handed it over (« Sonnet 5.5 »). */
  by?: string;
  /** Identity of the active delegation, independent of the model's display name. */
  helperId?: string;
}

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "diff"; path: string; oldText: string | null; newText: string };

/** A question an agent asks with a tool of its own; the answer is the user's next message. */
export interface ToolQuestion {
  question: string;
  options: string[];
  /** Several options may be picked. */
  multi?: boolean;
  /** What each option means, in the order of `options`; "" for one that says nothing more. */
  descriptions?: string[];
  /** What each option would look like (code, a sketch in text), in the order of `options`. */
  previews?: string[];
}

/** The answer to one question: the options picked, and the user's own words if any. */
export interface QuestionAnswer {
  picks: string[];
  text?: string;
}

/** A question an agent stopped its turn on, waiting for an answer, in any thread. */
export interface PendingQuestion {
  threadId: string;
  itemId: string;
  questions: ToolQuestion[];
  at: number;
}

/** The kinds of image a message can carry. SVG is left out: it can carry scripts. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
/** The kinds of video a message can carry. */
export const VIDEO_TYPES = ["video/mp4", "video/webm", "video/quicktime"] as const;
export type VideoType = (typeof VIDEO_TYPES)[number];
/** Every attachment MIME type accepted by `/api/attachments`. */
export const ATTACHMENT_TYPES = [...IMAGE_TYPES, ...VIDEO_TYPES] as const;
export type AttachmentType = (typeof ATTACHMENT_TYPES)[number];
/** The largest image the server keeps. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** The largest video the server keeps (streamed directly to disk). */
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
/** Opt-in interrupted uploads, counted in bytes and resumed at the host's confirmed offset. */
export const UPLOAD_CHUNK = 512 * 1024;
export interface UploadProgress {
  offset: number;
  digest?: string;
  image?: ImageRef;
}
export const MAX_IMAGES_PER_MESSAGE = 8;
/** Max sidecar analysis frames (contact sheet + scene-change keyframes) kept beside a video. */
export const MAX_VIDEO_FRAMES = 6;

export const isVideoMime = (mime: string): mime is VideoType =>
  (VIDEO_TYPES as readonly string[]).includes(mime);

/** One pre-extracted frame kept beside a video attachment (poster, contact sheet, or keyframe). */
export interface VideoFrameRef {
  id: string;
  /** Timestamp in seconds within the video (omitted for the overview contact sheet). */
  at?: number;
  kind: "poster" | "sheet" | "key";
}

/** An image or video sent with a message, kept by the server with the message's thread. */
export interface ImageRef {
  id: string;
  /** The file's name, as it was sent or made up from its kind. */
  name: string;
  mime: AttachmentType;
  /** In bytes. */
  size: number;
  /** Video duration in seconds, when `mime` is a video. */
  duration?: number;
  /** Video dimensions in pixels, when known. */
  width?: number;
  height?: number;
  /** True when the video carries an audio track. */
  hasAudio?: boolean;
  /** Pre-extracted poster / contact sheet / scene-change keyframes stored beside the video. */
  frames?: VideoFrameRef[];
}

export type Item =
  | {
      id: string;
      kind: "user";
      /** Empty when the message is only images. */
      text: string;
      /** The images sent with the message: read at `/api/attachments/<thread>/<id>`. */
      images?: ImageRef[];
      /**
       * Written by MoonAgentic's engine, not by the user: a reviewer's brief, a request for
       * the verdict it left out. Its name is older than the reviews.
       */
      byTeam?: true;
      /**
       * Not typed by the user: written by the project's coordinator, an agent, or sent by
       * the server to fix its pull request, or with the review remarks the user picked on
       * GitHub; or, in a coordinator's conversation, what the threads it opened have done
       * (`threads`), which wakes it. `goal`: a turn of a thread's goal (« /goal », since
       * removed), still in the conversations of that time. `planner`: the user's own words,
       * planned in the Planner and written to the coordinator at their hour.
       */
      from?: "coordinator" | "goal" | "pr" | "remarks" | "hermes" | "threads" | "bot" | "planner";
      /** The bot that wrote it, for `from: "bot"`: « Message de … ». */
      fromBot?: string;
      /**
       * For a mission another bot gave: its card in that bot's conversation, which this turn's
       * answer closes. An answer to a mission has none, and closes nothing.
       */
      mission?: string;
      /** A bot's reaction to it, one emoji under the message, as on Discord (`react`). */
      reaction?: string;
      /** Sent by Hermes, and its answer went back to Discord. */
      relayed?: true;
      /** The thread's files just before this message, for threads with their own branch. */
      checkpoint?: string;
      /**
       * Sent before the conversation moved into a project: going back to it puts the
       * project's files back as they were at the move (`checkpoint`).
       */
      beforeMove?: true;
      at: number;
    }
  | {
      id: string;
      kind: "agent";
      text: string;
      /** Stable across profile renames and timeline excerpts without a handoff marker. */
      agentId?: AgentId;
      authorName?: string;
      /** Model running when this answer began. Older answers may have no attribution. */
      model?: string;
      /** A bot's answer that went to the bot that asked (« Envoyé à … »). */
      sentTo?: string;
      /** What a bot's routine wrote when it ran (see `BotRoutine`). */
      routine?: { id: string; name: string; failed?: true };
      at: number;
    }
  | { id: string; kind: "thought"; text: string; at: number }
  | {
      id: string;
      kind: "tool";
      title: string;
      toolKind: string;
      status: ToolStatus;
      content: ToolContent[];
      /**
       * How many characters of `content` are left out of this copy: a large result does not
       * travel with the timeline, it is asked for with `item.get` when its line is opened.
       */
      omitted?: number;
      /**
       * The images the tool says it made, as paths of the computer: an agent such as Codex
       * tells them in the tool's result only, and its answer may not name them.
       */
      images?: string[];
      /** What the tool asks the user, when it is a question. */
      questions?: ToolQuestion[];
      /**
       * Set when the agent holds its turn until the question is answered (`question.respond`),
       * rather than ending the turn and reading the next message.
       */
      form?: "open" | "answered" | "cancelled";
      /** What the user answered to each question, once `form` is "answered". */
      answers?: string[];
      at: number;
    }
  | {
      id: string;
      kind: "permission";
      title: string;
      options: PermissionOption[];
      /** The option the user picked, or "cancelled" when the turn ended first. */
      outcome: string | null;
      at: number;
    }
  | {
      id: string;
      kind: "plan";
      entries: PlanEntry[];
      at: number;
      /** Written by update_plan: on the phone that plan is the thread's pill, not drawn here. */
      from?: "tool";
    }
  /** The coordinator opened a thread for a piece of work: a link to it, where it did. */
  | { id: string; kind: "opened"; threadId: string; title: string; byThread?: true; at: number }
  /**
   * A thread the coordinator opened has finished what it was asked: its own last words and
   * the files it changed, told where the user asked for the work.
   */
  | {
      id: string;
      kind: "result";
      threadId: string;
      attemptId?: string;
      title: string;
      /** The start of the thread's last answer: its first sentences, without Markdown. */
      summary: string;
      /** The thread's last answer whole, in Markdown, when it says more than `summary`. */
      report?: string;
      /** The files changed on its branch, the first of them. */
      files: string[];
      /** How many more it changed. */
      moreFiles?: number;
      /** True when what ended is a failure, such as a review that could not finish. */
      failed?: boolean;
      at: number;
    }
  /** The thread went from one agent to another; agent items before it are `from`'s. */
  | { id: string; kind: "handoff"; from: AgentId; to: AgentId; at: number }
  /**
   * The agent was asked to continue its earlier session, refused, and opened a new one: from
   * here it works from the conversation as the thread tells it, not from what it had in mind.
   */
  | { id: string; kind: "restarted"; at: number }
  /** The user stopped the turn under way: shown quietly in the timeline so an abrupt stop is never mysterious. */
  | { id: string; kind: "cancelled"; at: number }
  /** The conversation, started outside any project, moved into this one. */
  | { id: string; kind: "moved"; projectId: string; name: string; at: number }
  /** A bot gave another bot a mission: a card that follows it until that bot answers. */
  | {
      id: string;
      kind: "delegated";
      botId: string;
      mission: string;
      state: "running" | "done" | "failed";
      at: number;
    }
  /** A bot was made from this conversation (Hermes makes them): a card that opens it. */
  | { id: string; kind: "botMade"; botId: string; at: number }
  /** A routine was made or changed from this conversation: a card that opens it. */
  | { id: string; kind: "routine"; routineId: string; name: string; when: string; at: number }
  /** The agent published a page, an image or a PDF to look at: a card that opens it. */
  | {
      id: string;
      kind: "artifact";
      artifactId: string;
      title: string;
      artifactKind: ArtifactKind;
      /** The version this publication made. */
      version: number;
      at: number;
    };

/** Favorite model ids per agent, shared by every device. */
export type Favorites = Record<AgentId, string[]>;

/** One favorite model, as placed in the user's order of the favorites wheel. */
export interface FavoriteRef {
  agentId: AgentId;
  model: string;
}

/**
 * Every favorite in the user's order: the ones the order names first, as it names them, then
 * the ones it does not name yet (starred elsewhere, or saved before there was an order), agent
 * by agent. Refs to a model that is no longer a favorite are left out.
 */
export function orderedFavorites(favorites: Favorites, order: FavoriteRef[] = []): FavoriteRef[] {
  const seen = new Set<string>();
  const out: FavoriteRef[] = [];
  const add = (agentId: string, model: string) => {
    const key = `${agentId}\u0000${model}`;
    if (seen.has(key) || !Object.hasOwn(favorites, agentId)) return;
    if (!(favorites[agentId] ?? []).includes(model)) return;
    seen.add(key);
    out.push({ agentId, model });
  };
  for (const ref of order) add(ref.agentId, ref.model);
  for (const [agentId, models] of Object.entries(favorites)) {
    for (const model of models) add(agentId, model);
  }
  return out;
}

/**
 * Projects in the user's manual order: when `order` is empty, pinned projects stay first
 * (preserving relative order inside each group); when `order` names projects, those come first
 * in that exact order (ignoring unknown or duplicate ids), followed by any unlisted projects
 * (pinned first, then the rest in their given order).
 */
export function orderProjects<P extends { id: string; pinned?: boolean }>(
  projects: readonly P[],
  order: readonly string[] = [],
): P[] {
  if (!order.length) {
    return [...projects.filter((p) => p.pinned), ...projects.filter((p) => !p.pinned)];
  }
  const byId = new Map(projects.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const out: P[] = [];
  for (const id of order) {
    const project = byId.get(id);
    if (!project || seen.has(id)) continue;
    seen.add(id);
    out.push(project);
  }
  const rest = projects.filter((p) => !seen.has(p.id));
  if (!rest.length) return out;
  return [...out, ...rest.filter((p) => p.pinned), ...rest.filter((p) => !p.pinned)];
}

/** What Hermes may do in MoonAgentic, set in Réglages › Hermes · Discord. */
export interface HermesAllow {
  /** Write to a project's coordinator, and read its answer. */
  coordinators: boolean;
  /** Write to one thread of a project. */
  threads: boolean;
  /** Answer the agents' permission requests and questions. */
  requests: boolean;
}

/** What MoonAgentic tells the Discord channel by itself. */
export interface HermesNotify {
  /** A thread finished its turn. */
  done: boolean;
  /** A thread waits for an answer. */
  waiting: boolean;
  /** A thread's pull request is ready to merge. */
  prReady: boolean;
}

/** One thing Hermes did, for the list under « Dernières actions ». */
export interface HermesAction {
  what: string;
  /** The project's name, when it was about one. */
  project?: string;
  /** That project's id: what a lock goes by, a name changing. Absent from older entries. */
  projectId?: string;
  at: number;
}

export const DEFAULT_HERMES_ALLOW: HermesAllow = {
  coordinators: true,
  threads: true,
  requests: false,
};
export const DEFAULT_HERMES_NOTIFY: HermesNotify = { done: true, waiting: true, prReady: true };

/**
 * Hermes Agent, driven from Discord, as MoonAgentic sees it: whether it has an access, what
 * it may do, where notices go, and what it did lately.
 */
export interface HermesStatus {
  /** An access exists: Hermes's MCP server can call this MoonAgentic. */
  connected: boolean;
  /** When Hermes last called a tool. */
  lastSeen?: number;
  allow: HermesAllow;
  notify: HermesNotify;
  /** A Discord webhook is set for the notices; its address is never sent back. */
  webhook: boolean;
  /** The lines to put in Hermes's `config.yaml`, under `mcp_servers:`; no secret in them. */
  config: string;
  log: HermesAction[];
  /** MoonAgentic writing its `mcp_servers` entry in Hermes's setup and restarting its gateway. */
  setup?: HermesSetupState;
  /** MoonAgentic changing Hermes's default model, apart from the connection. */
  modelSetup?: HermesSetupState;
  /** Hermes's default model, as its `config.yaml` says; absent until read. */
  model?: { provider?: string; model: string };
  /** Why the model could not be read, when it could not. */
  modelError?: string;
  /** Hermes's Discord gateway as last looked at; started again by MoonAgentic when it stops. */
  gateway?: { running: boolean; at: number; reason?: string };
}

export interface HermesSetupState {
  what: "connect" | "model";
  state: "running" | "done" | "failed";
  /** What failed, in a sentence. */
  error?: string;
  at: number;
}

export type { PullRequestCheck, PullRequestInfo, PullRequestRemark } from "./pull-request.ts";
export type {
  DeliveryRecord,
  ControlReport,
  ControlLine,
  BranchGraph,
  BranchNode,
  ReleaseSummary,
  RepairCase,
} from "./delivery.ts";
import type { PullRequestInfo, PullRequestRemark } from "./pull-request.ts";

/**
 * What MoonAgentic knows of GitHub on the machine running it: the account signed in from
 * MoonAgentic itself (its token stays on that machine, sealed by the system), or else what the
 * user's own `git` and `gh` know.
 */
export interface GithubStatus {
  /** `git` is installed. */
  git: boolean;
  /** GitHub CLI (`gh`) is installed. */
  gh: boolean;
  /** The signed-in account, when there is one. */
  login?: string;
  /**
   * Who signed in: MoonAgentic's own « Se connecter à GitHub », or the user's `gh`. MoonAgentic's
   * own sign-in wins when both are there.
   */
  account?: "moonagentic" | "gh";
  /** True when « Se connecter à GitHub » can be offered here. */
  canSignIn: boolean;
  /** Where MoonAgentic's own sign-in is kept, so the user is told the truth about it. */
  vault?: GithubVault;
  /**
   * How git proves who it is to github.com when it pushes: MoonAgentic's sign-in, `gh` lent for
   * each clone and push (after git's own helpers), or only its own credential helper, or nothing.
   */
  gitAuth: "token" | "helper" | "gh" | "none";
  /** Why the account could not be read, in GitHub's or `gh`'s own words. */
  error?: string;
}

/**
 * Where MoonAgentic keeps its GitHub sign-in: sealed with the Windows account (DPAPI), in the
 * macOS keychain or the Linux secret service, or, with none of them, a file only the user reads.
 */
export type GithubVault = "windows" | "macos" | "linux" | "file";

/** A repository the user can reach on GitHub. */
export interface GithubRepo {
  /** `owner/name`. */
  fullName: string;
  description?: string;
  private: boolean;
  /** Its last push, as a timestamp. */
  pushedAt?: number;
}

/** A git folder found on the machine running MoonAgentic, so nothing is cloned twice. */
export interface LocalClone {
  path: string;
  /** Its folder's name. */
  name: string;
  /** The GitHub repository its `origin` points to, as `owner/name`. */
  repo?: string;
  /** The project already using this folder. */
  projectId?: string;
}

/** A sign-in started from MoonAgentic: the code to type on GitHub, and where. */
export interface GithubDeviceCode {
  userCode: string;
  verificationUri: string;
  expiresAt: number;
}

/** The kinds of work a coordinator opens a thread for. */
export const WORK_KINDS = [
  "question",
  "bug",
  "fonctionnalite",
  "relecture",
  "tests",
  "redaction",
] as const;
export type WorkKind = (typeof WORK_KINDS)[number];
/** What a route is set for: a kind of work, or all those with no route of their own. */
export const ROUTE_KINDS = ["default", ...WORK_KINDS] as const;
export type RouteKind = (typeof ROUTE_KINDS)[number];

/** Threads a coordinator runs at once unless the settings say otherwise, and at most. */
export const DEFAULT_PARALLEL = 3;
export const MAX_PARALLEL = 6;
/**
 * Turns the whole server runs at once unless the settings say otherwise, and at most. Past
 * it, what a coordinator, a review or a planned task starts waits in line; what the user sends
 * themselves always goes.
 */
export const DEFAULT_MAX_TURNS = 4;
export const MAX_MAX_TURNS = 12;

/** How coordinators route work: an agent and model for each kind. */
export interface CoordinatorSettings {
  /** A kind left out goes to the coordinator's own agent. */
  /** Per kind of work; `default` for every kind left unset, before the coordinator's own. */
  routes: Partial<Record<RouteKind, AgentChoice>>;
  /**
   * Kept from the last « /revue » the user started: one per maker, in the order of
   * `REVIEW_SLOTS`, `null` for a maker the user left out.
   */
  review?: (AgentChoice | null)[];
  /** And its judge; `null` when the user chose none. */
  reviewJudge?: AgentChoice | null;
  /**
   * The model of each role and its backup, set in Réglages › Préférences. A role left out
   * follows `ROLE_DEFAULTS`; the role of a kind of work goes before the general routes.
   */
  roles?: Partial<Record<(typeof ROLES)[number], RoleModels>>;
  /** Threads a coordinator runs at once, the others waiting in line; 3 when left out. */
  parallel?: number;
  /** Turns the whole server runs at once, coordinators or not; 4 when left out. */
  maxTurns?: number;
  /**
   * A project's own routes, by its id: each kind set there goes before the general ones, and
   * its `default` before every general route.
   */
  projectRoutes?: Record<string, Partial<Record<RouteKind, AgentChoice>>>;
  /** What a conversation outside any project (« Nouvelle discussion ») starts with. */
  loose?: AgentChoice;
}

/**
 * Where a coordinator of `projectId` sends a kind of work: the project's route for that kind,
 * else the project's default, else the first model of that kind's role (Réglages ›
 * Préférences, or its default once `agents` say which models there are), else the general
 * default. Without a kind, the project's default, else the general one, else the builder's.
 */
export function routeFor(
  settings: Pick<CoordinatorSettings, "routes" | "projectRoutes" | "roles">,
  projectId: string | undefined,
  kind: WorkKind | undefined,
  agents: readonly AgentInfo[] = [],
): AgentChoice | undefined {
  const own = projectId ? settings.projectRoutes?.[projectId] : undefined;
  const role = (k: WorkKind) => rolePick(settings, ROLE_OF_KIND[k], "main", agents).choice;
  if (!kind) {
    if (own?.default) return own.default;
    if (settings.roles?.builder?.main === null) return undefined;
    return settings.routes.default ?? role("fonctionnalite");
  }
  if (own?.[kind] ?? own?.default) return own?.[kind] ?? own?.default;
  // « Agent du coordinateur » chosen on purpose: do not fall through to the legacy general default.
  if (settings.roles?.[ROLE_OF_KIND[kind]]?.main === null) return undefined;
  return role(kind) ?? settings.routes.default;
}

/** One window of an agent's subscription, as the agent's own service reports it. */
export interface QuotaWindow {
  /** What it covers, in words: « Session de 5 h », « Semaine, Opus ». */
  label: string;
  /** The same, short, for tight places: « 5 h », « semaine ». */
  short: string;
  /** Share used, from 0 to 100; past 100 when the agent lets the user go over. */
  usedPercent: number;
  /** When it frees up again, as a timestamp, when the agent says. */
  resetsAt?: number;
  /**
   * The one model this window limits (« Opus », « Fable »), named by the agent: reaching it
   * stops that model only, not the agent.
   */
  model?: string;
  /**
   * When the window limits a group of models (« Gemini 4 Neon », « Gemini 4 Carbon »…), their
   * names as the agent gives them: `model` then names the group (« Gemini »).
   */
  models?: string[];
}

/**
 * What an agent's subscription has left, read from the agent's own service: never estimated.
 * `loading`: first read in progress; `unreadable`: the agent gives no figures to another app,
 * or asking failed (`note` says why); `none`: the agent pays as it goes, so there is no quota
 * to follow. When `state` is `ok`, `note` may still explain that a newer refresh failed
 * temporarily and the previous figures were kept.
 */
/**
 * What the turns of one thread used on one day, on one agent and model, as the agents
 * counted it (Réglages › Utilisation).
 */
export interface UsageRow {
  /** Days since 1 January 1970, in the asking device's time zone. */
  day: number;
  projectId: string;
  threadId: string;
  agentId: AgentId;
  model?: string;
  turns: number;
  /** Every token: read, written, cached and reasoned. */
  tokens: number;
  input: number;
  output: number;
  /** Read from or written to the prompt cache. */
  cached: number;
  /** What those turns cost, by currency, for the agents that say so (Claude Code: USD). */
  cost?: Record<string, number>;
}

/** One day of the home page's activity map. */
export interface ActivityDay {
  /** Days since 1 January 1970, in the asking device's time zone. */
  day: number;
  /** Messages written that day by the user or an agent (MoonAgentic's own briefs left out). */
  count: number;
}

export interface AgentQuota {
  agentId: AgentId;
  state: "ok" | "unreadable" | "none" | "loading";
  /** The plan, as the agent names it: « Abonnement Max », « ChatGPT Plus ». */
  plan?: string;
  windows: QuotaWindow[];
  /** Other lines worth showing, such as credits. */
  extras: { label: string; value: string }[];
  note?: string;
  /** Where the agent shows its figures itself, when they cannot be read here. */
  link?: string;
  /** True when the agent has no live reader (so re-reading cannot change this card). */
  fixed?: boolean;
  /** When figures were last read, as a timestamp. */
  readAt?: number;
}

/* ---------- Bots: Hermes agents made in MoonAgentic, each its own Hermes profile ---------- */

/** The shapes of a bot's mascot, in the order the sheet shows them. */
export const BOT_SHAPES = [
  "rond",
  "nuage",
  "carre",
  "etoile4",
  "trefle",
  "galet",
  "fleur",
  "goutte",
  "pilule",
  "triangle",
  "maison",
  "soleil",
  "hexa",
] as const;
export type BotShape = (typeof BOT_SHAPES)[number];

/** A bot's colours, in the order the sheet shows them. */
export const BOT_COLORS = [
  "noir",
  "brun",
  "rouge",
  "orange",
  "ambre",
  "jaune",
  "vert",
  "menthe",
  "bleu",
  "violet",
  "rose",
  "gris",
] as const;
export type BotColor = (typeof BOT_COLORS)[number];

/**
 * What a bot may use: each a Hermes toolset of its profile (`platform_toolsets.acp`), and
 * MoonAgentic itself (other bots, artifacts).
 */
export const BOT_ACCESSES = [
  "terminal",
  "files",
  "web",
  "browser",
  "computer",
  "moonagentic",
] as const;
export type BotAccess = (typeof BOT_ACCESSES)[number];

/** The longest name a bot takes, as the sheet lets it be typed. */
export const BOT_NAME_MAX = 20;
/** The longest personality a bot is given. */
export const BOT_PERSONALITY_MAX = 4000;

/**
 * A bot: a Hermes agent made in MoonAgentic, run as its own Hermes profile
 * (`hermes -p <profile> acp`) with its own memory, model and routines. Hermes himself, the
 * one on Discord, is the main bot: the default profile.
 */
export interface Bot {
  id: string;
  name: string;
  shape: BotShape;
  color: BotColor;
  /** Its Hermes profile; `default` for Hermes himself. */
  profile: string;
  /** Hermes himself: keeps his picture, his name and his look. */
  main?: true;
  /** A bot designer (such as Dr EggBot): may create other bots and audit the fleet. */
  builder?: true;
  /** Its conversation: a thread of the Hermes agent, kept out of the lists of threads. */
  threadId: string;
  /** What it does and how, in a few sentences: written to its SOUL.md, told each turn. */
  personality: string;
  accesses: BotAccess[];
  pinned?: true;
  hidden?: true;
  /** The section of the bots' list it sits in. */
  section?: string;
  /** A notification when it finishes or waits for an answer. */
  notify: boolean;
  /** The line offered over its composer. */
  suggestion?: string;
  /** Its last answer went to the bot that asked for it (« Envoyé à … »). */
  sent?: true;
  /** Its Hermes profile is still being made, or could not be. */
  setup?: { state: "making" | "failed"; error?: string };
  createdAt: number;
}

/** A routine of a bot: a Hermes cron job of its profile. */
export interface BotRoutine {
  /** Digest of the activation inputs at the last read. */
  revision?: string;
  /** Hermes's id of the job. */
  id: string;
  name: string;
  /** The schedule as Hermes keeps it: « 0 7 * * * », « every 2h ». */
  schedule: string;
  /** The schedule in words: « Tous les jours à 07:00 ». */
  when: string;
  /** What the bot is told each time. */
  instruction: string;
  active: boolean;
  /** When it runs next (ms), while active. */
  next?: number;
  /** One run of it: when, and the start of what the bot wrote. */
  runs: BotRoutineRun[];
}

export interface BotRoutineRun {
  at: number;
  summary: string;
  failed?: true;
  silent?: true;
}

/** A bot to start from: one of the app's, or one the user shared from a bot of theirs. */
export interface BotTemplate {
  id: string;
  name: string;
  shape: BotShape;
  color: BotColor;
  /** One line under its name. */
  description: string;
  personality: string;
  /** Starter prompt shown in an empty chat with this bot. */
  suggestion?: string;
  accesses: BotAccess[];
  routines?: { name: string; schedule: string; instruction: string }[];
  /** Preserves bot-builder tools & skills (such as Dr EggBot). */
  builder?: true;
  /** One of the app's own. */
  builtin?: true;
}

/** A file a bot wrote in its folder, for its « Bibliothèque ». */
export interface BotFile {
  /** Relative to the bot's folder, with `/`. */
  path: string;
  size: number;
  at: number;
}

export interface Snapshot {
  coordinator: CoordinatorSettings;
  favorites: Favorites;
  /** The order of the favorites wheel, as the user set it (see `orderedFavorites`). */
  favoriteOrder?: FavoriteRef[];
  requests: PendingRequest[];
  /** Questions agents hold their turn on, in every thread. */
  questions: PendingQuestion[];
  mcpServers: McpServerInfo[];
  /** Set when MCP secrets could not be decrypted/read from disk (e.g. DPAPI vault moved machines). */
  mcpSecretsError?: string;
  agents: AgentInfo[];
  projects: Project[];
  /** The user's order of the projects in the menu (see `orderProjects`). */
  projectOrder?: string[];
  threads: Thread[];
  quotas: AgentQuota[];
  /** True once a code to lock projects with is set. */
  lockPin?: boolean;
  /** True when this connection belongs to a paired device rather than the computer itself. */
  pairedDevice?: boolean;
  /** The user's default choices for a new thread, once set on any device. */
  defaults?: Defaults;
  /** The mascot of each role of a review the user changed; the others keep theirs. */
  roleMascots?: RoleMascots;
  /**
   * Whether artifact pages may load the few known libraries and fonts from the internet
   * (`ARTIFACT_LIBRARY_HOSTS`); on unless turned off.
   */
  artifactLibraries?: boolean;
  /** Where each kind of notice goes, the quiet hours and the summary of the day. */
  notifications?: NotificationSettings;
  /** This MoonAgentic's version and what it knows of a newer one. */
  app?: AppInfo;
  /**
   * Set while the database refuses writes for a cause outside MoonAgentic (a full disk, another
   * program holding the file): what to tell the user, as nothing is saved meanwhile.
   */
  storageError?: string;
  /** Set while system RAM is critically low (RAM Guard active); cleared once memory recovers. */
  memoryNotice?: string;
  /** The threads' `/` commands, each list once, as `packSnapshot` leaves them. */
  commandLists?: AgentCommand[][];
  /** The bots, Hermes first; none while Hermes is not installed. */
  bots?: Bot[];
  /** The Planner's tasks: those to come, those at work, and the ones of the last weeks. */
  planner?: PlannerTask[];
  /**
   * Names this run of the server. A page whose connection died while a request was at work
   * asks it again, with the same `requestId`, only of the run that read it: that one answers
   * without doing it twice, where a server started since would do it again.
   */
  epoch?: string;
}

/** The snapshot as it is sent: each list of `/` commands once, the threads naming theirs. */
export function packSnapshot(snapshot: Snapshot): Snapshot {
  const lists: AgentCommand[][] = [];
  const places = new Map<string, number>();
  const threads = snapshot.threads.map((thread) => {
    // An empty list stays as it is: it says the agent has none, which is not « not known yet ».
    if (!thread.commands?.length) return thread;
    const { commands, ...rest } = thread;
    const key = JSON.stringify(commands);
    let place = places.get(key);
    if (place === undefined) {
      place = lists.push(commands) - 1;
      places.set(key, place);
    }
    return { ...rest, commandList: place };
  });
  return { ...snapshot, threads, ...(lists.length ? { commandLists: lists } : {}) };
}

/** The snapshot as `packSnapshot` found it: each thread with its own `commands` again. */
export function unpackSnapshot(snapshot: Snapshot): Snapshot {
  const { commandLists, ...rest } = snapshot;
  return {
    ...rest,
    threads: snapshot.threads.map((thread) => {
      if (thread.commandList === undefined) return thread;
      const { commandList, ...kept } = thread;
      // A place that names no list leaves the thread without one, never with something else.
      const commands =
        Array.isArray(commandLists) && Number.isInteger(commandList) && commandList >= 0
          ? commandLists[commandList]
          : undefined;
      return Array.isArray(commands) ? { ...kept, commands } : kept;
    }),
  };
}

/** What a new thread starts with unless chosen otherwise, kept by the server for every device. */
export interface Defaults {
  permissionMode: PermissionMode;
  /** In a git project, each new thread works on its own branch. */
  isolated: boolean;
}

/**
 * Where a screen is in a thread's timeline: the number of the first item it holds, and the
 * count of changes it has seen (`rev`) since the server started (`epoch`). Given back when
 * the thread is opened again, it lets the server send only what changed since.
 */
export interface TimelineMark {
  first: number;
  epoch: string;
  rev: number;
}

/**
 * One of the project repository's `moon/*` branches, the ones MoonAgentic makes for its threads.
 * `merged` when all it brings is already in the branch it is compared with, and no thread uses
 * it: only those can be deleted. `inUse` when a thread still works on it, or a worktree has it.
 */
export interface MoonBranch {
  name: string;
  /** When its last commit was made, in milliseconds. */
  at: number;
  state: "merged" | "inUse" | "unmerged";
  /** Commits it has that the branch it is compared with has not; 0 when merged. */
  ahead: number;
  /** The thread it was made for, when that thread is still there. */
  thread?: { id: string; title: string; archived?: boolean };
}

/** What an artifact is shown as: a page, an image, or a PDF document. */
export type ArtifactKind = "html" | "image" | "pdf";

/** One version of a published artifact: what it was when the agent published it again. */
export interface ArtifactVersion {
  /** 1 for the first, counted up. */
  n: number;
  at: number;
  size: number;
}

/**
 * A file an agent made that can be looked at as it is: an HTML page, an image or a PDF.
 * Either published by the agent (`id` set: kept by MoonAgentic, version by version, whatever
 * folder the thread works in), or found anew in its thread's own branch each time the list
 * is asked for.
 */
export interface Artifact {
  threadId: string;
  threadTitle: string;
  projectId: string;
  /** Its path in the thread's folder, with `/` separators; a published one's file name. */
  path: string;
  kind: ArtifactKind;
  size: number;
  /** When it was last written, in milliseconds. */
  mtime: number;
  /** Set for an artifact the agent published. */
  id?: string;
  /** The name the agent gave it, when published. */
  title?: string;
  /** Its versions, the oldest first, when published. */
  versions?: ArtifactVersion[];
}

/** Most versions of one published artifact kept: the oldest go past this. */
export const MAX_ARTIFACT_VERSIONS = 30;

/**
 * Where an artifact page may load scripts, styles and fonts from when the user allows it: the
 * well-known libraries a mockup uses (cdnjs, jsDelivr, unpkg, Tailwind, jQuery) and Google
 * Fonts. Nothing else, and never with `connect-src`: a page fetches nothing.
 */
export const ARTIFACT_LIBRARY_HOSTS = {
  scripts: [
    "https://cdnjs.cloudflare.com",
    "https://cdn.jsdelivr.net",
    "https://unpkg.com",
    "https://cdn.tailwindcss.com",
    "https://code.jquery.com",
  ],
  styles: ["https://fonts.googleapis.com"],
  fonts: ["https://fonts.gstatic.com"],
} as const;

export type JourneyStage =
  | "accepted"
  | "duplicate"
  | "rejected"
  | "queued"
  | "saved"
  | "prompt"
  | "waiting"
  | "resumed"
  | "delegate"
  | "delegatedDone"
  | "delegatedStopped"
  | "answer"
  | "done"
  | "cancelled"
  | "failed"
  | "detached"
  | "attached"
  | "closedThread"
  | "reopened"
  | "sentUser"
  | "receivedUser"
  | "shownUser"
  | "sentAnswer"
  | "receivedAnswer"
  | "shownAnswer"
  | "cut";

export interface JourneyEvent {
  stage: JourneyStage;
  /** Server observation time relative to the action, on one monotonic clock. */
  ms: number;
  /** Receiver's own interval from reception to the document, when available. */
  renderMs?: number;
}

export type JourneyUpdate =
  | { kind: "listen"; code: string }
  | { kind: "paired" }
  | { kind: "track"; events: JourneyEvent[] }
  | { kind: "end"; reason: "expired" | "invalid" | "full" | "stopped" | "unavailable" }
  | { kind: "expect"; itemId: string; generation: number; target: "user" | "answer" };

export type ServerMessage =
  | { type: "journey"; nonce: string; update: JourneyUpdate; threadId?: string }
  | { type: "snapshot"; snapshot: Snapshot }
  | { type: "agents"; agents: AgentInfo[] }
  | { type: "favorites"; favorites: Favorites; order?: FavoriteRef[] }
  | { type: "coordinatorSettings"; settings: CoordinatorSettings }
  /** A line was added to the history (Réglages › Activité): open pages ask for it again. */
  | { type: "history" }
  /** Hermes's state, after it changed or when asked with `hermes.get`. */
  | { type: "hermes"; hermes: HermesStatus }
  /** Every permission request still waiting, after one is added or answered. */
  | { type: "quotaPreview"; requestId: string; lines: QuotaScenario[]; at: number }
  | { type: "handoffReceipt"; requestId: string; receipt: HandoffReceipt }
  | { type: "missionOrder"; requestId: string; order: MissionOrder }
  | { type: "missionJournal"; requestId: string; journal: MissionJournal }
  | { type: "missionChecklist"; requestId: string; checklist: MissionChecklist }
  | { type: "missionFiles"; requestId: string; comparison: MissionFiles }
  | { type: "missionBudget"; requestId: string; budget: MissionBudget }
  | { type: "missionThreshold"; threadId: string; levels: number[]; unit: string }
  | { type: "activityControl"; requestId: string; panel: ActivityPanel }
  | { type: "deliveryRecord"; requestId: string; record: import("./delivery.ts").DeliveryRecord }
  | { type: "reviewProofSaved"; requestId: string; threadId: string }
  | {
      type: "skillComparison";
      requestId: string;
      projectId?: string;
      trial: import("./skill-contract.ts").SkillTrial;
      commit: string;
      from: string;
      fingerprint: string;
    }
  | {
      type: "profilePreview";
      requestId: string;
      projectId: string;
      changes: import("./project-profile.ts").ProfileChanges;
      missingSkills: string[];
      missingCommands: string[];
      fingerprint: string;
      applied: boolean;
      rules: ProjectSetup["rules"];
      rulesUpdatedAt?: number;
    }
  | { type: "mcpScopeApplied"; requestId: string }
  | { type: "firstResult"; requestId: string; result: FirstRunResult }
  | ({ type: "accessComparison"; requestId: string } & AccessReport)
  | { type: "requests"; requests: PendingRequest[] }
  /** Sent by the host once the pending call has been resolved. Not an execution result. */
  | { type: "device.removed"; receipt: string }
  | { type: "permission.received"; threadId: string; itemId: string; optionId: string }
  /** Every question an agent holds its turn on, after one is asked or answered. */
  | { type: "questions"; questions: PendingQuestion[] }
  | { type: "mcpServers"; servers: McpServerInfo[]; error?: string }
  | { type: "mcpTools"; requestId: string; tools: McpTool[] }
  | { type: "project"; project: Project }
  | { type: "defaults"; defaults: Defaults }
  /** The app's version, settings or update changed. */
  | { type: "app"; app: AppInfo }
  /** The database refuses writes (see `Snapshot.storageError`), or takes them again (`null`). */
  | { type: "storage"; error: string | null }
  /** System RAM is critically low (RAM Guard active), or back to safe levels (`null`). */
  | { type: "memoryNotice"; notice: string | null }
  | { type: "roleMascots"; mascots: RoleMascots }
  | { type: "artifactLibraries"; on: boolean }
  | { type: "notifications"; settings: NotificationSettings; changeId?: string }
  | { type: "projectSetup"; requestId: string; projectId: string; setup: ProjectSetup }
  /** Réglages › Mémoire: every note the agents keep, and those waiting on the user. */
  | { type: "memory"; requestId: string; memory: MemoryOverview }
  /** A note was written, read by an agent, or forgotten: the page asks again. */
  | { type: "memoryChanged" }
  /** The skills installed for every project and for each project, after a change too. */
  | { type: "skills"; requestId: string; skills: InstalledSkill[]; runs?: SkillRunInfo[] }
  /** The skills a repository holds, read from a shallow clone of it. */
  | { type: "skillsFound"; requestId: string; repo: string; ref?: string; skills: FoundSkill[] }
  /** What a command that installs skills will run, before it runs. */
  | { type: "skillCommand"; requestId: string; plan: SkillCommandPlan }
  /** What a running command printed, then how it ended. */
  | {
      type: "skillRun";
      runId: string;
      started?: SkillRunStart;
      output?: string;
      ended?: SkillRunEnd;
      /** Put away from the settings: shown no more. */
      dismissed?: boolean;
    }
  | { type: "thread"; thread: Thread }
  /** Every bot, after one changed. */
  | { type: "bots"; bots: Bot[] }
  /** The Planner's tasks, after one changed. */
  | { type: "planner"; tasks: PlannerTask[] }
  /** Reply to `bot.routines`: a bot's routines as Hermes keeps them; `error` when reading failed. */
  | {
      type: "botRoutines";
      requestId: string;
      botId: string;
      routines: BotRoutine[];
      error?: string;
    }
  /** A bot's routines changed: those who show them ask again. */
  | { type: "botRoutinesChanged"; botId: string }
  /** Reply to `bot.files`: what the bot wrote in its folder, newest first. */
  | { type: "botFiles"; requestId: string; botId: string; folder: string; files: BotFile[] }
  /**
   * Reply to `bot.readFile`: a text file's text, or an address to open an image, a PDF or a
   * page; neither for another file, too large or not text.
   */
  | {
      type: "botFile";
      requestId: string;
      botId: string;
      path: string;
      name: string;
      size: number;
      text?: string;
      url?: string;
      mime?: string;
    }
  /** Reply to `bot.templates`: the app's templates, then the user's. */
  | { type: "botTemplates"; requestId: string; templates: BotTemplate[] }
  /** Reply to `bot.settings`: what the bot runs on, read from its Hermes profile. */
  | {
      type: "botSettings";
      requestId: string;
      botId: string;
      /** The computer's name. */
      host: string;
      /** Its Hermes profile's folder. */
      home?: string;
      /** The model its profile sets for its routines. */
      model?: string;
      error?: string;
    }
  /** The thread was deleted, its timeline with it. */
  | { type: "threadRemoved"; threadId: string }
  /** The project was removed from MoonAgentic, with its threads; its folder stays. */
  | { type: "projectRemoved"; projectId: string }
  /** The projects' manual order changed from another screen or after reordering. */
  | { type: "projectOrder"; order: string[] }
  /**
   * The end of a thread's timeline, from its item numbered `first`: the `earlier` ones
   * before it stay on the server until asked for with `thread.page`.
   */
  | ({ type: "items"; threadId: string; items: Item[]; earlier: number } & TimelineMark)
  /** An item, new or changed, with its number in the timeline. */
  | { type: "item"; threadId: string; item: Item; seq: number; rev: number }
  /** Streaming text appended to an existing agent or thought item. */
  | { type: "append"; threadId: string; itemId: string; text: string; rev: number }
  /** What changed in a timeline since the screen's mark: the answer to `thread.open` with `since`. */
  | { type: "changes"; threadId: string; items: { item: Item; seq: number }[]; rev: number }
  /** The stretch of a timeline that ends just before the item numbered `before`. */
  | {
      type: "page";
      requestId: string;
      threadId: string;
      items: Item[];
      before: number;
      first: number;
      earlier: number;
      /** Detached range. Never merge across a discontinuity in the live history. */
      excerpt?: { last: number; missing: number };
      /** Asked for a use that is not shown: the screen keeps what it holds. */
      apart?: true;
    }
  | {
      type: "review";
      threadId: string;
      revision?: string;
      files: ReviewFile[];
      error?: string;
      /** Files left out of the list because there are too many to show. */
      omitted?: number;
    }
  /**
   * What merging the branch the thread started from into its own would do now: how many
   * commits it is behind, and the files that would conflict. `target` is the branch it is
   * compared with, `origin/main` when the remote is ahead of the local `main`.
   */
  | {
      type: "forecast";
      requestId: string;
      threadId: string;
      target: string;
      behind: number;
      conflicts: string[];
    }
  /**
   * The files of a thread's own folder, as the « Fichiers » tab lists them: tracked ones and
   * new ones git does not ignore. `capped` when there were more than the list holds.
   */
  | {
      type: "worktreeFiles";
      requestId: string;
      threadId: string;
      files: string[];
      capped: boolean;
    }
  /**
   * The project repository's own `moon/*` branches, as « Nettoyer les branches » lists them,
   * with the branches they were compared with (the current one, and its remote copy).
   */
  | {
      type: "projectBranches";
      requestId: string;
      projectId: string;
      targets: string[];
      branches: MoonBranch[];
    }
  /**
   * The server's public key for Web Push, which a browser needs to subscribe, and whether the
   * browser at the address asked about is reached already.
   */
  | { type: "pushState"; requestId: string; publicKey: string; subscribed: boolean }
  /** The artifacts of the threads' own branches, the newest first; see `Artifact`. */
  | { type: "artifacts"; requestId: string; artifacts: Artifact[]; capped: boolean }
  /**
   * Where one artifact can be shown for a while: an address on this server that works without
   * the token, for the files of that thread's folder alone, and only for some minutes.
   */
  | {
      type: "artifactLink";
      requestId: string;
      url: string;
      expiresAt: number;
      /** For a published artifact: the version shown, and every version kept. */
      version?: number;
      versions?: ArtifactVersion[];
    }
  /**
   * Where a file an answer names can be seen for a while, in the same way as an artifact:
   * an image the agent made, a PDF, a page.
   */
  | {
      type: "fileLink";
      requestId: string;
      url: string;
      name: string;
      mime: string;
      size: number;
      expiresAt: number;
    }
  /** What deleting merged branches did: those deleted, and those kept with why. */
  | {
      type: "branchesDeleted";
      requestId: string;
      projectId: string;
      deleted: string[];
      kept: { name: string; reason: string }[];
    }
  /**
   * One file of a thread's folder, to read: its text, or why it is not shown (`binary`, or
   * `size` in bytes past what is shown).
   */
  | {
      type: "worktreeFile";
      requestId: string;
      threadId: string;
      path: string;
      text?: string;
      binary?: boolean;
      size?: number;
    }
  /** Project files matching what follows an `@`, best first. */
  | { type: "files"; requestId: string; files: string[] }
  /** What `$` and `/` can offer in a thread's folder, beyond the agent's own commands. */
  | { type: "contextTargets"; requestId: string; targets: ContextTarget[] }
  | { type: "catalog"; requestId: string; skills: Skill[]; commands: ProjectCommand[] }
  | { type: "searched"; requestId: string; hits: SearchHit[]; indexing?: true }
  /**
   * Messages written each day, the user's and the agents', for the home page's activity map.
   * `day` counts days since 1 January 1970 in the asking device's time zone; days without a
   * message are left out. `firstAt`: when the first thread was started, so days before it
   * are drawn as « before MoonAgentic » rather than as days without work.
   */
  | {
      type: "activity";
      requestId: string;
      days: ActivityDay[];
      firstAt?: number;
    }
  /**
   * What the agents' turns used each day since the day asked for (Réglages › Utilisation).
   * `since`: when the first turn was counted, so days before it read « not counted yet ».
   */
  | { type: "usage"; requestId: string; rows: UsageRow[]; since?: number }
  /** An item whole, with what its copy in the timeline left out. */
  | { type: "itemRevisions"; requestId: string; projectId: string; revisions: (string | null)[] }
  | { type: "readingPoints"; requestId: string; points: ReadingPoint[] }
  | { type: "readingPlace"; requestId: string; threadId?: string; place?: ReadingPlace }
  | { type: "restorePreview"; requestId: string; threadId: string; preview: RestorePreview }
  | { type: "fullItem"; requestId: string; threadId: string; item: Item }
  | {
      type: "shipped";
      requestId: string;
      threadId: string;
      commit?: string;
      url?: string;
      prOpened: boolean;
    }
  /** What each agent's subscription has left, after it was read again. */
  | { type: "quotas"; quotas: AgentQuota[] }
  | { type: "github"; requestId: string; status: GithubStatus }
  | { type: "githubRepos"; requestId: string; repos: GithubRepo[] }
  /** Reply to `github.login`: the code to type on GitHub. */
  | { type: "githubDevice"; requestId: string; device: GithubDeviceCode }
  /** How a sign-in started from MoonAgentic ended, sent to every client. */
  | {
      type: "githubLogin";
      state: "done" | "failed" | "cancelled";
      login?: string;
      error?: string;
    }
  /** Reply to `local.clones`: where projects go by default, and the git folders found. */
  | { type: "localClones"; requestId: string; parent: string; clones: LocalClone[] }
  /**
   * A pull request as it is now. Without `pr`: there is none, or nothing here can ask
   * GitHub (no `gh`, no GitHub remote); `error` says why when asking failed.
   */
  | { type: "pullRequest"; requestId: string; pr?: PullRequestInfo; error?: string }
  /** Reply to `workspace.prRemarks`: the pull request's open remarks; `error` when asking failed. */
  | {
      type: "prRemarks";
      requestId: string;
      number?: number;
      remarks: PullRequestRemark[];
      error?: string;
    }
  /** Reply to a create request, so the client can navigate to what it made. */
  | { type: "created"; requestId: string; id: string }
  /** Reply to a request that makes nothing new, once it succeeded. */
  | { type: "done"; requestId: string }
  /** Answer to a `ping`: the connection is alive. */
  | { type: "pong" }
  /**
   * A single-use ticket for the connection that will replace this one, good for `ttlMs`:
   * opening it again needs no request, which may go on a connection that died too.
   */
  | { type: "ws.ticket"; ticket: string; ttlMs: number }
  | { type: "error"; requestId?: string; message: string };

/** The most items one page of a timeline holds: an export reads a long thread by these. */
export const MAX_PAGE_ITEMS = 1000;

export function utf8Bytes(text: string): number {
  let bytes = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}
/** A setup file's text, within {@link MAX_SETUP_FILE} bytes once in UTF-8. */
/** A GitHub repository skills are installed from: `owner/name`, nothing else. */
export const SKILL_REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;
/** A branch or tag of it: no option for git, no `.` or `..` part. */
export const SKILL_REF = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9][\w./-]{0,199}$/;
/** An installed skill's name: its folder's. */
export const MAX_MESSAGE_CHARS = 200_000;
/**
 * The largest frame the server's WebSocket takes, in bytes of JSON: it closes the connection
 * on a larger one. Characters and items are what the schema counts, so a page checks this too.
 */
export const MAX_FRAME_BYTES = 1024 * 1024;
/** What is said of an action whose frame is over `MAX_FRAME_BYTES`, so nothing is sent. */
export const TOO_BIG_TO_SEND =
  "Trop gros pour partir : le serveur reçoit 1 Mo au plus à la fois. Rien n'est parti.";
/** What is said of a text over `max` characters, so the user knows what to cut. */
export function tooLongText(max: number): string {
  return `Message trop long : ${max.toLocaleString("fr-FR").replace(/\s/g, " ")} caractères au plus.`;
}
/** A message's text, which may be empty when images say it all. */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** How many files of a return are listed, and may be chosen one by one, at once. */
export const MAX_RESTORE_FILES = 1000;
export type { RestoreSource } from "./schemas.ts";
export interface RestoreFile {
  path: string;
  from?: string;
  current: string | null;
  proposed: string | null;
  staged: string | null;
  nextIndex: string | null;
  local: boolean;
  inIndex: boolean;
  binary: boolean;
}
export interface RestorePreview {
  copies: number[];
  source?: import("./schemas.ts").RestoreSource;
  expected?: string;
  /** `MAX_RESTORE_FILES` of them at most. */
  files: RestoreFile[];
  /** How many more files a full return changes than `files` lists. */
  omitted?: number;
}
export type ReadingPoint = {
  id: string;
  kind: import("./schemas.ts").ReadingTarget["kind"];
  createdAt: number;
  until: number;
};
export type ReadingPlace =
  | { kind: "message"; itemId: string; section?: number }
  | { kind: "file"; path: string; text: string; line: number }
  | { kind: "artifact"; artifact: Artifact; version: number };
export type { ClientMessage, McpServerInput, ReadingTarget } from "./schemas.ts";
