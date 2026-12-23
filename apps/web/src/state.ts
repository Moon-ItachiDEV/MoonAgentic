import { tr } from "./i18n/text.ts";
import { appText } from "./i18n/messages/app.ts";
import type {
  NotificationSettings,
  AppInfo,
  Bot,
  PlannerTask,
  Defaults,
  RoleMascots,
  AgentQuota,
  CoordinatorSettings,
  AgentInfo,
  FavoriteRef,
  Favorites,
  HermesStatus,
  Item,
  McpServerInfo,
  PendingQuestion,
  PendingRequest,
  Project,
  ReviewFile,
  ServerMessage,
  SkillRunEnd,
  SkillRunStart,
  Thread,
  TimelineMark,
} from "@moonagentic/protocol";
import { DEFAULT_NOTIFICATION_SETTINGS, unpackSnapshot } from "@moonagentic/protocol";

export type ConnectionStatus = "connecting" | "open" | "closed" | "unauthorized";

/** What changed on a thread's branch, or why it could not be read. */
export interface Review {
  revision?: string;
  files: ReviewFile[];
  error?: string;
  /** Files left out because there are too many to list. */
  omitted?: number;
}

/**
 * Which part of a thread's timeline this screen holds: from the item numbered `first` to the
 * end, with `earlier` items before it left on the server, as of the server's change `rev`.
 */
export interface Held extends TimelineMark {
  earlier: number;
}

export interface State {
  status: ConnectionStatus;
  /** False until the first snapshot arrives, so the UI does not flash empty lists. */
  ready: boolean;
  agents: AgentInfo[];
  favorites: Favorites;
  /** The order of the favorites wheel, as the user set it. */
  favoriteOrder: FavoriteRef[];
  coordinator: CoordinatorSettings;
  /** Hermes on Discord, once asked with `hermes.get` or changed. */
  hermes: HermesStatus | null;
  /** Permission requests waiting in every thread. */
  requests: PendingRequest[];
  /** Questions agents hold their turn on, in every thread. */
  questions: PendingQuestion[];
  mcpServers: McpServerInfo[];
  mcpSecretsError: string | null;
  projects: Project[];
  /** The user's manual order of the projects in the menu. */
  projectOrder: string[];
  threads: Thread[];
  /** What each agent's subscription has left, as last read. */
  quotas: AgentQuota[];
  /** Whether a code for /lock is set on the computer. */
  lockPin: boolean;
  /** True when connected as a paired device rather than the computer itself. */
  pairedDevice: boolean;
  /** The defaults for a new thread kept by the server; null until set on any device. */
  defaults: Defaults | null;
  roleMascots: RoleMascots;
  /** Whether artifact pages may load the known libraries and fonts. */
  artifactLibraries: boolean;
  /** Where each kind of notice goes, the quiet hours and the summary of the day. */
  notifications: NotificationSettings;
  /** A local edit survives closing Settings and earlier broadcasts until its own receipt. */
  notificationEdit?:
    { changeId: string; settings: NotificationSettings; hideContent: boolean } | undefined;
  /** MoonAgentic's own version and what it knows of a newer one. */
  app: AppInfo | null;
  /** Why the server saves nothing right now (a full disk, a held database); null otherwise. */
  storageError: string | null;
  /** Discreet notice shown while RAM Guard sees critically low memory; null otherwise. */
  memoryNotice: string | null;
  items: Record<string, Item[]>;
  /** What part of each of those timelines is held. */
  held: Record<string, Held>;
  /** The last review fetched for each thread with its own branch. */
  reviews: Record<string, Review>;
  notice: string | null;
  /** How the last sign-in to GitHub started from MoonAgentic ended, numbered so each is seen. */
  githubLogin: {
    seq: number;
    state: "done" | "failed" | "cancelled";
    login?: string;
    error?: string;
  } | null;
  /** Each command that installs skills started here: what it wrote, and how it ended. */
  skillRuns: Record<string, SkillRunState>;
  /** The bots, Hermes first; none while Hermes is not installed. */
  bots: Bot[];
  /** The Planner's tasks, as the server follows them. */
  planner: PlannerTask[];
  /** Counts each change of a bot's routines, so its pages ask for them again. */
  botRoutinesRev: Record<string, number>;
  /** Counts each note written, read or forgotten, so Réglages › Mémoire asks again. */
  memoryRev: number;
  /** Counts the lines added to the history, so Réglages › Activité asks for it again. */
  historyRev: number;
}

/** What a command that installs skills wrote, the last {@link SKILL_LOG_MAX} characters. */
export interface SkillRunState {
  output: string;
  ended?: SkillRunEnd;
  /** How it started, known to every device and after a reload. */
  started?: SkillRunStart;
}
export const SKILL_LOG_MAX = 64_000;

/** Applies one server message to the state; pure, so it is easy to test. */
export function reduce(state: State, message: ServerMessage): State {
  switch (message.type) {
    case "snapshot": {
      // Each list of `/` commands came once: every thread gets its own back.
      const snapshot = unpackSnapshot(message.snapshot);
      // A thread left out (removed, or of a project just locked) leaves nothing behind here.
      const kept = new Set(snapshot.threads.map((t) => t.id));
      const keep = <T>(byThread: Record<string, T>) =>
        Object.fromEntries(Object.entries(byThread).filter(([id]) => kept.has(id)));
      return {
        ...state,
        ready: true,
        ...snapshot,
        lockPin: snapshot.lockPin ?? false,
        pairedDevice: snapshot.pairedDevice ?? false,
        favoriteOrder: snapshot.favoriteOrder ?? [],
        projectOrder: snapshot.projectOrder ?? [],
        defaults: snapshot.defaults ?? null,
        roleMascots: snapshot.roleMascots ?? {},
        artifactLibraries: snapshot.artifactLibraries ?? true,
        notifications: snapshot.notifications ?? DEFAULT_NOTIFICATION_SETTINGS,
        app: snapshot.app ?? null,
        storageError: snapshot.storageError ?? null,
        memoryNotice: snapshot.memoryNotice ?? null,
        mcpSecretsError: snapshot.mcpSecretsError ?? null,
        bots: snapshot.bots ?? [],
        planner: snapshot.planner ?? [],
        items: keep(state.items),
        held: keep(state.held),
        reviews: keep(state.reviews),
      };
    }
    case "agents":
      return { ...state, agents: message.agents };
    case "bots":
      return { ...state, bots: message.bots };
    case "planner":
      return { ...state, planner: message.tasks };
    case "botRoutinesChanged":
      return {
        ...state,
        botRoutinesRev: {
          ...state.botRoutinesRev,
          [message.botId]: (state.botRoutinesRev[message.botId] ?? 0) + 1,
        },
      };
    case "skillRun": {
      if (message.dismissed) {
        const { [message.runId]: _gone, ...rest } = state.skillRuns;
        return { ...state, skillRuns: rest };
      }
      const run = state.skillRuns[message.runId] ?? { output: "" };
      const output = (run.output + (message.output ?? "")).slice(-SKILL_LOG_MAX);
      const started = message.started ?? run.started;
      return {
        ...state,
        skillRuns: {
          ...state.skillRuns,
          [message.runId]: {
            output,
            ...(started ? { started } : {}),
            ...(run.ended ? { ended: run.ended } : {}),
            ...(message.ended ? { ended: message.ended } : {}),
          },
        },
      };
    }
    case "favorites":
      return {
        ...state,
        favorites: message.favorites,
        favoriteOrder: message.order ?? state.favoriteOrder,
      };
    case "defaults":
      return { ...state, defaults: message.defaults };
    case "app":
      return { ...state, app: message.app };
    case "storage":
      return { ...state, storageError: message.error };
    case "memoryNotice":
      return { ...state, memoryNotice: message.notice };
    case "roleMascots":
      return { ...state, roleMascots: message.mascots };
    case "artifactLibraries":
      return { ...state, artifactLibraries: message.on };
    case "notifications":
      return {
        ...state,
        notifications: message.settings,
        notificationEdit:
          state.notificationEdit?.changeId === message.changeId
            ? undefined
            : state.notificationEdit,
      };
    case "coordinatorSettings":
      return { ...state, coordinator: message.settings };
    case "hermes":
      return { ...state, hermes: message.hermes };
    case "requests":
      return { ...state, requests: message.requests };
    case "memoryChanged":
      return { ...state, memoryRev: state.memoryRev + 1 };
    case "questions":
      return { ...state, questions: message.questions };
    case "mcpServers":
      return {
        ...state,
        mcpServers: message.servers,
        mcpSecretsError: message.error ?? null,
      };
    case "quotas":
      return { ...state, quotas: message.quotas };
    case "review":
      return {
        ...state,
        reviews: {
          ...state.reviews,
          [message.threadId]: {
            files: message.files,
            ...(message.revision ? { revision: message.revision } : {}),
            ...(message.error ? { error: message.error } : {}),
            ...(message.omitted ? { omitted: message.omitted } : {}),
          },
        },
      };
    case "project":
      return { ...state, projects: upsert(state.projects, message.project) };
    case "thread":
      return { ...state, threads: upsert(state.threads, message.thread) };
    case "threadRemoved": {
      const { [message.threadId]: _items, ...items } = state.items;
      const { [message.threadId]: _held, ...held } = state.held;
      const { [message.threadId]: _review, ...reviews } = state.reviews;
      return {
        ...state,
        threads: state.threads.filter((t) => t.id !== message.threadId),
        items,
        held,
        reviews,
        requests: state.requests.filter((r) => r.threadId !== message.threadId),
        questions: state.questions.filter((q) => q.threadId !== message.threadId),
      };
    }
    case "projectRemoved": {
      const gone = new Set(
        state.threads.filter((t) => t.projectId === message.projectId).map((t) => t.id),
      );
      return {
        ...state,
        projects: state.projects.filter((p) => p.id !== message.projectId),
        projectOrder: state.projectOrder.filter((id) => id !== message.projectId),
        threads: state.threads.filter((t) => !gone.has(t.id)),
        items: Object.fromEntries(Object.entries(state.items).filter(([id]) => !gone.has(id))),
        held: Object.fromEntries(Object.entries(state.held).filter(([id]) => !gone.has(id))),
        reviews: Object.fromEntries(Object.entries(state.reviews).filter(([id]) => !gone.has(id))),
        requests: state.requests.filter((r) => !gone.has(r.threadId)),
        questions: state.questions.filter((q) => !gone.has(q.threadId)),
      };
    }
    case "projectOrder":
      return { ...state, projectOrder: message.order };
    case "items": {
      const { type: _type, threadId, items, ...held } = message;
      return {
        ...state,
        items: { ...state.items, [threadId]: items },
        held: { ...state.held, [threadId]: held },
      };
    }
    case "item":
      return changed(state, message.threadId, [message], message.rev);
    case "changes":
      return changed(state, message.threadId, message.items, message.rev);
    case "append": {
      const items = state.items[message.threadId];
      const held = state.held[message.threadId];
      if (!items || !held) return state;
      let index = -1;
      for (let i = items.length - 1; i >= 0; i--) {
        if (items[i]!.id === message.itemId) {
          index = i;
          break;
        }
      }
      const target = index >= 0 ? items[index] : undefined;
      let next = items;
      if (target && "text" in target) {
        next = items.slice();
        next[index] = { ...target, text: target.text + message.text };
      }
      return {
        ...state,
        ...(next !== items ? { items: { ...state.items, [message.threadId]: next } } : {}),
        held: { ...state.held, [message.threadId]: { ...held, rev: message.rev } },
      };
    }
    case "page": {
      const items = state.items[message.threadId];
      const held = state.held[message.threadId];
      // Only the stretch just before what is held: an answer that comes late, after the
      // timeline was sent again, has nowhere to go. One asked for an export is not shown.
      if (message.apart || !items || held?.first !== message.before) return state;
      const known = new Set(items.map((i) => i.id));
      return {
        ...state,
        items: {
          ...state.items,
          [message.threadId]: [...message.items.filter((i) => !known.has(i.id)), ...items],
        },
        held: {
          ...state.held,
          [message.threadId]: { ...held, first: message.first, earlier: message.earlier },
        },
      };
    }
    case "history":
      return { ...state, historyRev: state.historyRev + 1 };
    case "githubLogin": {
      const { type: _type, ...result } = message;
      return { ...state, githubLogin: { seq: (state.githubLogin?.seq ?? 0) + 1, ...result } };
    }
    case "skills": {
      // The commands the server keeps, with what each wrote: after a reload, on any device.
      if (!message.runs) return state;
      const skillRuns: Record<string, SkillRunState> = {};
      for (const { runId, output, ended, ...started } of message.runs) {
        skillRuns[runId] = {
          output: output.slice(-SKILL_LOG_MAX),
          started,
          ...(ended ? { ended } : {}),
        };
      }
      return { ...state, skillRuns };
    }
    case "missionThreshold": {
      const t = state.threads.find((t) => t.id === message.threadId);
      if (!t) return state;
      return {
        ...state,
        notice: appText(
          "budgetReachedMissionsContinue",
          t.title,
          message.levels.map((l) => tr("percent", l)).join(appText("thenLevel")),
          message.unit === "tokens" ? appText("tokensUnit") : message.unit,
        ),
      };
    }
    case "error":
      return message.requestId ? state : { ...state, notice: message.message };
    case "created":
    case "quotaPreview":
    case "handoffReceipt":
    case "missionOrder":
    case "missionJournal":
    case "missionChecklist":
    case "missionFiles":
    case "missionBudget":
    case "activityControl":
    case "deliveryRecord":
    case "reviewProofSaved":
    case "skillComparison":
    case "profilePreview":
    case "mcpScopeApplied":
    case "firstResult":
    case "accessComparison":
    case "journey":
    case "device.removed":
    case "permission.received":
    case "done":
    case "shipped":
    case "files":
    case "contextTargets":
    case "catalog":
    case "searched":
    case "activity":
    case "usage":
    case "readingPoints":
    case "readingPlace":
    case "restorePreview":
    case "itemRevisions":
    case "fullItem":
    case "github":
    case "githubRepos":
    case "githubDevice":
    case "localClones":
    case "pullRequest":
    case "prRemarks":
    case "mcpTools":
    case "skillsFound":
    case "skillCommand":
    case "forecast":
    case "worktreeFiles":
    case "worktreeFile":
    case "projectBranches":
    case "projectSetup":
    case "memory":
    case "branchesDeleted":
    case "artifacts":
    case "artifactLink":
    case "fileLink":
    case "pushState":
    case "pong":
    case "ws.ticket":
    case "botRoutines":
    case "botFiles":
    case "botFile":
    case "botTemplates":
    case "botSettings":
      return state;
  }
}

/**
 * Takes items new or changed into a thread's timeline. One from before what the screen
 * holds is left where it is, on the server: it is not the timeline's next item.
 */
function changed(
  state: State,
  threadId: string,
  changes: { item: Item; seq: number }[],
  rev: number,
): State {
  const held = state.held[threadId];
  const before = state.items[threadId];
  if (!before || !held) return state;
  const items = before.slice();
  for (const { item, seq } of changes) {
    const index = items.findIndex((i) => i.id === item.id);
    if (index !== -1) items[index] = item;
    else if (seq >= held.first) items.push(item);
  }
  return {
    ...state,
    items: { ...state.items, [threadId]: items },
    held: { ...state.held, [threadId]: { ...held, rev } },
  };
}

function upsert<T extends { id: string }>(list: T[], value: T, newestFirst = true): T[] {
  const index = list.findIndex((x) => x.id === value.id);
  if (index === -1) return newestFirst ? [value, ...list] : [...list, value];
  const copy = list.slice();
  copy[index] = value;
  return copy;
}

export const initialState: State = {
  status: "connecting",
  ready: false,
  agents: [],
  favorites: {},
  favoriteOrder: [],
  coordinator: { routes: {} },
  hermes: null,
  requests: [],
  questions: [],
  mcpServers: [],
  mcpSecretsError: null,
  projects: [],
  projectOrder: [],
  threads: [],
  quotas: [],
  lockPin: false,
  pairedDevice: false,
  defaults: null,
  roleMascots: {},
  artifactLibraries: true,
  notifications: DEFAULT_NOTIFICATION_SETTINGS,
  app: null,
  storageError: null,
  memoryNotice: null,
  items: {},
  held: {},
  reviews: {},
  notice: null,
  githubLogin: null,
  skillRuns: {},
  bots: [],
  planner: [],
  botRoutinesRev: {},
  memoryRev: 0,
  historyRev: 0,
};
