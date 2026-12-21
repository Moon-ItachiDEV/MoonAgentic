import { permissionText } from "./i18n/messages/permission.ts";
import { JourneyClient } from "./journey/client.ts";
import { receivedMessage } from "./transfers.ts";
import {
  type ClientMessage,
  MAX_FRAME_BYTES,
  MAX_MESSAGE_CHARS,
  type PairedDevice,
  type DeviceReport,
  type RemoteAccess,
  type ActivityPage,
  type ServerJournal,
  type ServerMessage,
  TOO_BIG_TO_SEND,
  tooLongText,
} from "@moonagentic/protocol";
import { DRAFT_VERSION_PREFIX } from "./draft-history.ts";
import { clearAllDrafts, forgetDrafts, writeDraft } from "./drafts.ts";
import { viewUpdates } from "./frame.ts";
import { eraseLocalDatabases, HAS_PENDING_KEY } from "./local-databases.ts";
import { deviceName } from "./remote.ts";
import { initialState, reduce, type State } from "./state.ts";
import { isPageHidden, onPageVisibility } from "./visibility.ts";

export type { Review, State } from "./state.ts";

/** Max closed-thread timelines and git-diff reviews kept in memory for instant back-navigation. */
const MAX_CACHED_TIMELINES = 10;
const MAX_CACHED_REVIEWS = 2;

const TOKEN_KEY = "moonagentic.token";
/** Where a token the address offered waits, in its own tab only, for the server's answer. */
const OFFERED_KEY = "moonagentic.token.offered";
/** The code the server closes a connection with when its token was replaced. */
const TOKEN_RENEWED = 4001;
/** The code the server closes a device's connections with when it is revoked. */
const DEVICE_REVOKED = 4003;
export const ASK_TIMEOUT_MS = 60_000;
/**
 * What the server may work on for longer than that: a clone, a push, a merge. The page
 * waits a little more than the server gives the work, rather than say that nothing came
 * while it still runs, which invites doing it a second time.
 */
export const LONG_ASKS_MS: Readonly<Record<string, number>> = {
  // The server gives a clone 15 minutes.
  "project.clone": 16 * 60_000,
  // A commit, a push the server gives 5 minutes, then the pull request.
  "workspace.ship": 7 * 60_000,
  // GitHub has 2 minutes to merge, and is then asked how the pull request stands.
  "workspace.mergePr": 3 * 60_000,
  // GitHub is asked for the pull request, then for its remarks: 30 s each at most.
  "workspace.prRemarks": 75_000,
  "workspace.sendRemarks": 75_000,
  "workspace.settleRemark": 2 * 75_000,
  // The server is started and given 30 s to list its tools.
  "mcp.tools": 45_000,
  // The remote is asked for its branch first, then git merges.
  "workspace.forecast": 2 * 60_000,
  "workspace.sync": 3 * 60_000,
  // The remote is asked for its branch, then each branch is compared with it.
  "project.branches": 2 * 60_000,
  // Each thread with its own branch is asked what changed there.
  "artifacts.list": 2 * 60_000,
  "artifacts.delete": 2 * 60_000,
  "project.deleteBranches": 3 * 60_000,
  // A repository of skills is cloned (5 minutes at most), then read or copied.
  "skills.find": 6 * 60_000,
  "skills.install": 6 * 60_000,
  "skills.update": 6 * 60_000,
  // GitHub is asked about each repository, and each one that moved is cloned again.
  "skills.checkUpdates": 15 * 60_000,
  // Checkpoint, worktree removal on Windows, and deleting a merged branch on GitHub.
  "thread.setArchived": 3 * 60_000,
};
/** How long the page waits for the answer to a request of this type. */
export const askTimeoutFor = (type: string, usual: number = ASK_TIMEOUT_MS): number =>
  Math.max(usual, LONG_ASKS_MS[type] ?? 0);
/** How often the server is pinged while the connection is open. */
export const PING_MS = 20_000;
/** A ping with no answer after this long means a dead connection: it is opened again. */
export const PONG_TIMEOUT_MS = 8_000;
/**
 * Coming back to the app, the connection gets this long to answer before a new one is
 * opened at once: iOS drops it when the screen locks, without a word, and the page must not
 * wait the usual time to find out.
 */
export const WAKE_PONG_MS = 1_500;
/**
 * After an action of the user's, the server is pinged: an answer within this long says it got
 * the action, since it answers in order. Without one the connection is dead, and the action
 * goes again on the next one.
 */
export const CONFIRM_MS = 4_000;
/** A ticket the server does not give within this long is asked for again. */
export const TICKET_TIMEOUT_MS = 5_000;
/** A connection that does not open within this long is given up for a new one. */
export const OPEN_TIMEOUT_MS = 10_000;
/** Said on the pairing screen of a device the computer took its access from. */
export const DEVICE_REMOVED =
  "Cet appareil a été retiré depuis l'ordinateur. Appaire-le à nouveau pour t'en servir.";
/** Set on a device whose access was taken back, so that the reason survives a reload. */
const REMOVED_KEY = "moonagentic.removed";
/** Actions of the user's that are sent again when the connection died under them. */
const KEPT_UNTIL_CONFIRMED = new Set([
  "thread.send",
  "thread.setArchived",
  "thread.cancel",
  "thread.resume",
  "permission.respond",
  "question.respond",
]);
/** How many actions the server confirmed are remembered as such. */
const MAX_UNCONFIRMED = 50;
/**
 * At most this many actions wait to be sent again, with a connection that died without a word:
 * one more is refused and said so, none already done is dropped.
 */
const MAX_KEPT = 1000;
/** Said of an action refused because so many wait already. */
export const TOO_MANY_WAITING =
  "Trop d'actions attendent la connexion : celle-ci n'est pas partie. Réessaie une fois reconnecté.";
/** How long before it expires a ticket for the next connection is no longer used. */
const SPARE_MARGIN_MS = 5000;
/** How long a notice stays: long enough to read it, a longer one staying longer. */
export const noticeMs = (message: string) => Math.min(10_000, 4_000 + 50 * message.length);
/**
 * Said of a request whose connection died before the answer, when the server that read it
 * cannot be asked again: it may be done, and doing it again would make it twice.
 */
export const LOST_UNKNOWN =
  "La connexion a été coupée pendant ta demande : vérifie si elle a abouti avant de recommencer.";
/** Said when something the user did could not leave. */
export const NOT_SENT =
  "Pas de connexion : ton action n'est pas partie. Réessaie une fois reconnecté.";

/** The messages whose text is one to an agent, written in a composer. */
const AGENT_TEXTS: ReadonlySet<ClientMessage["type"]> = new Set([
  "thread.create",
  "thread.send",
  "thread.queue",
  "thread.queueEdit",
]);

/**
 * Why the server would refuse the message for its text, said before it leaves: the composer
 * then keeps what was written instead of clearing it for a refusal that comes after.
 */
function refusedText(message: ClientMessage, frame = JSON.stringify(message)): string | undefined {
  if (
    AGENT_TEXTS.has(message.type) &&
    "text" in message &&
    (message.text?.length ?? 0) > MAX_MESSAGE_CHARS
  )
    return tooLongText(MAX_MESSAGE_CHARS);
  return tooBigToSend(frame) ? TOO_BIG_TO_SEND : undefined;
}

/**
 * Whether the server's WebSocket would refuse the frame, as it leaves, for its size and close
 * the connection: sent again at each new one, it would cut every one of them for ever.
 */
function tooBigToSend(frame: string): boolean {
  // At most three bytes for each UTF-16 unit: most messages need no counting.
  if (frame.length * 3 <= MAX_FRAME_BYTES) return false;
  return new TextEncoder().encode(frame).byteLength > MAX_FRAME_BYTES;
}

export interface ConnectionOptions {
  askTimeoutMs?: number;
  /** How often the server is pinged; 0 for never. */
  pingMs?: number;
}

/** A token is sent in a header: anything but printable ASCII cannot be one. */
const wellFormed = (token: string | null): token is string =>
  !!token && /^[\x21-\x7e]+$/.test(token);

/** The tokens a page starts with. */
export interface Tokens {
  /** The one its address gave: only a claim, since anyone can write a link. */
  offered: string | null;
  /** The one this device kept, which a server has accepted before. */
  kept: string | null;
}

/**
 * Reads the token of the address (`#token=…`, or `?token=…` in older links) and the one this
 * device kept. The address loses its token at once, so it stays in no history or bookmark.
 * A link can be written by anyone, an agent's answer included: its token is tried first, and
 * replaces the kept one only once the server has accepted it. Until then it is remembered
 * for this tab alone, so a page reloaded before the server answered still has it to try.
 */
export function readTokens(): Tokens {
  if (typeof location === "undefined") return { offered: null, kept: null };
  const url = new URL(location.href);
  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ""));
  const fromHash = hashParams.get("token");
  const fromQuery = url.searchParams.get("token");
  if (fromHash !== null || fromQuery !== null) {
    if (fromHash !== null) {
      hashParams.delete("token");
      const nextHash = hashParams.toString();
      url.hash = nextHash ? `#${nextHash}` : "";
    }
    if (fromQuery !== null) url.searchParams.delete("token");
    history.replaceState(history.state, "", url);
  }
  const fromUrl = fromHash || fromQuery;
  let offered = wellFormed(fromUrl) ? fromUrl : null;
  let kept: string | null = null;
  try {
    kept = localStorage.getItem(TOKEN_KEY);
  } catch {
    // private mode: nothing was kept
  }
  try {
    if (offered) sessionStorage.setItem(OFFERED_KEY, offered);
    else offered = sessionStorage.getItem(OFFERED_KEY);
  } catch {
    // no storage for the tab: the offered token lives only in this page
  }
  return { offered: wellFormed(offered) ? offered : null, kept };
}

/** The token this device keeps now: another tab may have renewed it. */
function storedToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

/**
 * The token was taken from this device: it is forgotten, and why is remembered. Says whether
 * everything kept here is gone, once the device has answered for its databases.
 */
async function forgetRemoved(): Promise<boolean> {
  const databases = eraseLocalDatabases();
  return forgetKept() && (await databases);
}

function forgetKept(): boolean {
  clearAllDrafts();
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.setItem(REMOVED_KEY, "1");
    localStorage.removeItem(HAS_PENDING_KEY);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (
        k?.startsWith("moonagentic.view.") ||
        k?.startsWith("moonagentic.preparation.") ||
        k?.startsWith("moonagentic.note.") ||
        k?.startsWith("moonagentic.offline.")
      )
        localStorage.removeItem(k);
    }
    if (
      localStorage.getItem(TOKEN_KEY) !== null ||
      localStorage.getItem("moonagentic.drafts") !== null
    )
      return false;
    for (let i = 0; i < localStorage.length; i++)
      if (localStorage.key(i)?.startsWith(DRAFT_VERSION_PREFIX)) return false;
    return true;
  } catch {
    return false;
  }
}

function wasRemoved(): boolean {
  try {
    return localStorage.getItem(REMOVED_KEY) === "1";
  } catch {
    return false;
  }
}

/** The server has answered for the token this tab was offered: it waits no more. */
function forgetOffered(): void {
  try {
    sessionStorage.removeItem(OFFERED_KEY);
  } catch {
    // no storage for the tab: nothing was remembered
  }
}

/**
 * The one-time code of a pairing link (`#pair=…`), taken out of the address at once so it
 * stays in no history or bookmark.
 */
export function readPairCode(): string | null {
  if (typeof location === "undefined") return null;
  const url = new URL(location.href);
  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ""));
  const code = hashParams.get("pair");
  if (code === null) return null;
  hashParams.delete("pair");
  const nextHash = hashParams.toString();
  url.hash = nextHash ? `#${nextHash}` : "";
  history.replaceState(history.state, "", url);
  return code || null;
}

/**
 * A fresh id for a request. `crypto.randomUUID` is missing on pages opened over plain HTTP
 * from another machine, such as a phone on the local network.
 */
export function newId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** What the server refused, with the HTTP status it answered. */
export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

type Pending = {
  resolve: (reply: ServerMessage) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  message: Request;
  /** Composer text before command expansion or trimming. Never sent to the server. */
  draftText: string | undefined;
  /** The run of the server it was written to (`Snapshot.epoch`). */
  epoch: string | undefined;
  /** Its connection died before the answer: it is asked again on the next one. */
  again?: boolean;
};
type OptionalRequest = Extract<ClientMessage, { type: "thread.send" | "thread.setArchived" }> & {
  requestId: string;
};
type Request = Extract<ClientMessage, { requestId: string }> | OptionalRequest;
/** What the server answers to each kind of request. */
type ReplyTypes = {
  "thread.restorePreview": "restorePreview";
  "item.revisions": "itemRevisions";
  "project.quotaPreview": "quotaPreview";
  "thread.handoff": "handoffReceipt";
  "thread.missionOrder": "missionOrder";
  "thread.missionJournal": "missionJournal";
  "thread.missionCriteria": "missionChecklist";
  "thread.missionFiles": "missionFiles";
  "thread.missionBudget": "missionBudget";
  "project.controlActivity": "activityControl";
  "project.delivery": "deliveryRecord";
  "thread.reviewProof": "reviewProofSaved";
  "skills.previewUpdate": "skillComparison";
  "project.profile": "profilePreview";
  "mcp.applyScope": "mcpScopeApplied";
  "first.check": "firstResult";
  "reading.share": "readingPoints";
  "reading.list": "readingPoints";
  "reading.resume": "readingPlace";
};
type ReplyTo<T extends Request["type"]> = T extends keyof ReplyTypes
  ? Extract<ServerMessage, { type: ReplyTypes[T] }>
  : OtherReply<T>;
type OtherReply<T extends Request["type"]> = T extends "thread.compareAccess"
  ? Extract<ServerMessage, { type: "accessComparison" }>
  : T extends "files.search"
    ? Extract<ServerMessage, { type: "files" }>
    : T extends "composer.context"
      ? Extract<ServerMessage, { type: "contextTargets" }>
      : T extends "composer.catalog"
        ? Extract<ServerMessage, { type: "catalog" }>
        : T extends "search"
          ? Extract<ServerMessage, { type: "searched" }>
          : T extends "activity"
            ? Extract<ServerMessage, { type: "activity" }>
            : T extends "usage"
              ? Extract<ServerMessage, { type: "usage" }>
              : T extends "item.get"
                ? Extract<ServerMessage, { type: "fullItem" }>
                : T extends "thread.page"
                  ? Extract<ServerMessage, { type: "page" }>
                  : T extends "github.status"
                    ? Extract<ServerMessage, { type: "github" }>
                    : T extends "github.repos"
                      ? Extract<ServerMessage, { type: "githubRepos" }>
                      : T extends "github.login"
                        ? Extract<ServerMessage, { type: "githubDevice" }>
                        : T extends "local.clones"
                          ? Extract<ServerMessage, { type: "localClones" }>
                          : T extends "workspace.pr" | "workspace.mergePr" | "github.pr"
                            ? Extract<ServerMessage, { type: "pullRequest" }>
                            : T extends "workspace.prRemarks" | "workspace.settleRemark"
                              ? Extract<ServerMessage, { type: "prRemarks" }>
                              : T extends "workspace.forecast"
                                ? Extract<ServerMessage, { type: "forecast" }>
                                : T extends "workspace.files"
                                  ? Extract<ServerMessage, { type: "worktreeFiles" }>
                                  : T extends "workspace.readFile"
                                    ? Extract<ServerMessage, { type: "worktreeFile" }>
                                    : T extends "project.branches"
                                      ? Extract<ServerMessage, { type: "projectBranches" }>
                                      : T extends
                                            | "project.setup"
                                            | "project.saveRules"
                                            | "project.saveMemory"
                                            | "project.linkClaude"
                                            | "project.saveCommand"
                                            | "project.removeCommand"
                                            | "project.saveSkill"
                                            | "project.removeSkill"
                                        ? Extract<ServerMessage, { type: "projectSetup" }>
                                        : T extends
                                              | "memory.list"
                                              | "memory.remember"
                                              | "memory.forget"
                                              | "memory.move"
                                          ? Extract<ServerMessage, { type: "memory" }>
                                          : T extends "project.deleteBranches"
                                            ? Extract<ServerMessage, { type: "branchesDeleted" }>
                                            : T extends "artifacts.list" | "artifacts.delete"
                                              ? Extract<ServerMessage, { type: "artifacts" }>
                                              : T extends "artifacts.open"
                                                ? Extract<ServerMessage, { type: "artifactLink" }>
                                                : T extends "file.open"
                                                  ? Extract<ServerMessage, { type: "fileLink" }>
                                                  : T extends "push.state"
                                                    ? Extract<ServerMessage, { type: "pushState" }>
                                                    : T extends "mcp.tools"
                                                      ? Extract<ServerMessage, { type: "mcpTools" }>
                                                      : T extends
                                                            | "skills.list"
                                                            | "skills.install"
                                                            | "skills.setAgents"
                                                            | "skills.move"
                                                            | "skills.update"
                                                            | "skills.checkUpdates"
                                                            | "skills.remove"
                                                            | "skills.setUsage"
                                                        ? Extract<ServerMessage, { type: "skills" }>
                                                        : T extends "skills.find"
                                                          ? Extract<
                                                              ServerMessage,
                                                              { type: "skillsFound" }
                                                            >
                                                          : T extends "skills.preview"
                                                            ? Extract<
                                                                ServerMessage,
                                                                { type: "skillCommand" }
                                                              >
                                                            : BotReplyTo<T>;

/** What the server answers to the bots' requests. */
type BotReplyTo<T extends Request["type"]> = T extends "bot.routines"
  ? Extract<ServerMessage, { type: "botRoutines" }>
  : T extends "bot.files"
    ? Extract<ServerMessage, { type: "botFiles" }>
    : T extends "bot.readFile"
      ? Extract<ServerMessage, { type: "botFile" }>
      : T extends "bot.templates"
        ? Extract<ServerMessage, { type: "botTemplates" }>
        : T extends "bot.settings"
          ? Extract<ServerMessage, { type: "botSettings" }>
          : ServerMessage;

export class Connection {
  readonly journey = new JourneyClient((frame) => {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(frame));
    return true;
  });
  private state: State = initialState;
  private readonly listeners = new Set<() => void>();
  private readonly transitions = new Set<() => void>();
  private readonly render = viewUpdates(() => {
    for (const listener of this.listeners) listener();
  });
  private readonly pending = new Map<string, Pending>();
  private socket: WebSocket | null = null;
  private seenSnapshot = false;

  /** The UI keeps its last view on a reconnect. Alerts need current access
   * and the current list of pending decisions, even after the socket opens. */
  hasCurrentSnapshot() {
    return this.state.status === "open" && this.state.ready && this.seenSnapshot;
  }
  private openThreadIds = new Set<string>();
  /** How many parts of the page show each thread: it is left once none does. */
  private readonly shownBy = new Map<string, number>();
  /** Recently visited thread ids (oldest first) for bounded timeline & review caching. */
  private readonly recentThreads: string[] = [];
  private retry = 0;
  private token: string | null;
  /**
   * Set while the token in use is the one the address offered, which no server has accepted
   * yet: what this device kept before, to go back to if the offered one is refused.
   */
  private untried: { kept: string | null } | null = null;
  /** A token being renewed: reconnecting waits for it, so it does not try the old one. */
  private renewal: Promise<unknown> | null = null;
  private readonly askTimeoutMs: number;
  private readonly pingMs: number;
  /** The wait before the next try, while the connection is closed. */
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private pongTimer: ReturnType<typeof setTimeout> | undefined;
  /** The next try goes at once: the connection was found dead as the user came back. */
  private hurry = false;
  /** Incremented on each open attempt so superseded async ticket fetches never open a second socket. */
  private attempt = 0;
  /** Calls off the ticket being asked for: the device came back, a new ask goes at once. */
  private ticketAbort: AbortController | undefined;
  /** When the current `/api/ws-ticket` request started, so initial focus never aborts it. */
  private ticketStartedAt = 0;
  /** The ticket for the next connection, given by the server on this one. */
  private spare: { ticket: string; until: number } | undefined;
  /**
   * The user's actions sent and not yet known to have reached the server, oldest first: they
   * go again, with the same `sendId`, on the next connection.
   */
  private unconfirmed: (ClientMessage & { sendId: string })[] = [];
  /** Each ping on its way, oldest first, with the actions its answer confirms. */
  private pings: string[][] = [];
  /** Runs while a ping that confirms actions waits for its answer. */
  private confirmTimer: ReturnType<typeof setTimeout> | undefined;
  /** Takes the notice away once it has been shown long enough to be read. */
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  /** When each of the last actions was confirmed, by its `sendId`. */
  private readonly confirmedAt = new Map<string, number>();
  /** The run of the server this page last connected to (`Snapshot.epoch`). */
  private epoch: string | undefined;

  constructor(options: ConnectionOptions = {}) {
    try {
      if (localStorage.getItem(HAS_PENDING_KEY) === "1")
        void import("./preparation/file-store.ts")
          .then((m) => m.expirePending())
          .catch(() => undefined);
    } catch {
      /* Storage unavailable */
    }
    this.askTimeoutMs = options.askTimeoutMs ?? ASK_TIMEOUT_MS;
    this.pingMs = options.pingMs ?? PING_MS;
    const { offered, kept } = readTokens();
    this.token = offered ?? kept;
    if (offered && offered !== kept) this.untried = { kept };
    else forgetOffered();
    const pairCode = readPairCode();
    if (pairCode) {
      // Opened from a pairing link: this device gets its own token first.
      this.pair(pairCode).catch((error: unknown) => {
        const why = error instanceof Error ? error.message : String(error);
        if (this.usableToken()) {
          // Already paired: it connects as before, and says why the link did nothing.
          this.notify(`Appairage refusé : ${why}`);
          void this.open();
        } else {
          this.pairError = why;
          this.set({ ...this.state, status: "unauthorized" });
        }
      });
    } else if (!this.usableToken()) {
      if (wasRemoved()) this.pairError = DEVICE_REMOVED;
      this.state = { ...this.state, status: "unauthorized" };
    } else {
      void this.open();
    }
    // A phone's screen coming back on, or its network: the connection is checked at once
    // rather than at the next ping, and a wait before a new try is cut short.
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("online", () => this.wake(true));
      // `pageshow` fires on every initial page load with `persisted === false`; only a page
      // restored from bfcache needs an immediate wake.
      window.addEventListener("pageshow", (event) => {
        if ((event as { persisted?: boolean } | undefined)?.persisted) this.wake(true);
      });
      // Initial window focus / visibility events fire while the first `/api/ws-ticket` is in
      // flight: do not abort a fresh ticket fetch that just started.
      window.addEventListener("focus", () => this.wake(false));
      onPageVisibility(() => {
        if (!isPageHidden()) this.wake(false);
      });
      // Another tab renewed the token: this one goes on with it rather than ask to pair.
      window.addEventListener("storage", (event) => {
        if (event.key === TOKEN_KEY) this.tokenChanged(event.newValue);
      });
    }
  }

  /** Takes the token another tab now keeps, and connects with it if this tab was refused. */
  private tokenChanged(stored: string | null): boolean {
    if (!wellFormed(stored) || stored === this.token) return false;
    this.token = stored;
    this.untried = null;
    // Given for the token before: the server took it back with it.
    this.spare = undefined;
    if (this.state.status === "unauthorized") {
      this.pairError = null;
      this.set({ ...this.state, status: "connecting" });
      void this.open();
    }
    return true;
  }

  private usableToken(): boolean {
    return wellFormed(this.token);
  }

  /** Takes a token the server itself gave or accepted: it is the one this device keeps. */
  private keep(token: string): void {
    this.token = token;
    this.untried = null;
    this.spare = undefined;
    forgetOffered();
    try {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.removeItem(REMOVED_KEY);
    } catch {
      // private mode: the token lives only in this tab
    }
  }

  /** Why the last pairing failed, to show on the page asking for a code. */
  pairError: string | null = null;

  /**
   * Pairs this device with a code shown on the computer: the server gives it a token of its
   * own, kept here, and the connection opens with it.
   */
  async pair(code: string): Promise<void> {
    let response: Response;
    try {
      response = await fetch("/api/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, name: deviceName(navigator.userAgent) }),
      });
    } catch {
      throw new Error("Pas de connexion au serveur MoonAgentic.");
    }
    const body = (await response.json().catch(() => null)) as {
      token?: string;
      message?: string;
    } | null;
    if (response.status === 429) throw new Error("Trop d'essais : réessaie dans une minute.");
    if (!response.ok || !body?.token) {
      throw new Error(body?.message ?? `Le serveur a répondu ${response.status}.`);
    }
    this.keep(body.token);
    this.unconfirmed = [];
    this.pairError = null;
    this.set({ ...this.state, status: "connecting" });
    void this.open();
  }

  outstanding() {
    return new Set([
      ...this.unconfirmed.map((m) => ("requestId" in m && m.requestId) || m.sendId),
      ...this.pending.keys(),
    ]).size;
  }

  /** A native suspend is not an ordinary network retry. Recheck access and never
   * reissue pre-suspend requests or decisions, even if they had a sendId. */
  private sleeping = false;
  desktopSleep(): number {
    if (this.state.status === "unauthorized") return 0;
    this.sleeping = true;
    this.journey.disconnect();
    const uncertain = this.outstanding();
    this.attempt++;
    this.ticketAbort?.abort();
    this.ticketAbort = undefined;
    this.spare = undefined;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.stopHeartbeat();
    const previous = this.socket;
    this.socket = null;
    try {
      previous?.close();
    } catch {
      /* Already disconnected. */
    }
    this.unconfirmed = [];
    this.failPending(LOST_UNKNOWN);
    this.set({
      ...this.state,
      ready: false,
      status: "connecting",
      requests: [],
      questions: [],
      reviews: {},
    });
    return uncertain;
  }
  desktopResume() {
    if (this.state.status === "unauthorized") return;
    if (!this.sleeping) this.desktopSleep();
    this.sleeping = false;
    this.retry = 0;
    void this.open();
  }

  /** Checks the connection now: pinged if it looks open, opened again at once if it waits. */
  wake(forceTicketRetry = true): void {
    if (this.state.status === "unauthorized") return;
    if (this.socket?.readyState === WebSocket.OPEN) {
      // A ping already on its way gets the shorter wait too.
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
      this.ping(WAKE_PONG_MS, true);
    } else if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      this.retry = 0;
      void this.open();
    } else if (
      this.ticketAbort &&
      (forceTicketRetry || Date.now() - this.ticketStartedAt >= 1_500)
    ) {
      // A ticket asked for on the network that was there before: asked again at once.
      this.hurry = true;
      this.ticketAbort.abort();
    }
  }

  /** Asks the server for a sign of life; without one in time, the connection is replaced. */
  private ping(timeoutMs = PONG_TIMEOUT_MS, reopenAtOnce = false): void {
    const socket = this.socket;
    if (socket?.readyState !== WebSocket.OPEN || this.pongTimer !== undefined) return;
    socket.send(JSON.stringify({ type: "ping" }));
    this.pings.push([]);
    this.pongTimer = setTimeout(() => {
      this.pongTimer = undefined;
      // Back on the app: the user is looking, so the new connection does not wait either.
      if (reopenAtOnce) this.hurry = true;
      // The browser may take minutes to notice: its close is not waited for.
      if (this.socket === socket) this.lost(socket, true);
      try {
        socket.close();
      } catch {
        // already gone
      }
    }, timeoutMs);
  }

  private stopHeartbeat(): void {
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    clearTimeout(this.confirmTimer);
    this.pingTimer = undefined;
    this.pongTimer = undefined;
    this.confirmTimer = undefined;
    this.pings = [];
  }

  private armConfirm(socket: WebSocket): void {
    clearTimeout(this.confirmTimer);
    this.confirmTimer = setTimeout(() => {
      this.confirmTimer = undefined;
      if (this.socket !== socket) return;
      this.hurry = true;
      this.lost(socket, true);
      try {
        socket.close();
      } catch {
        // already gone
      }
    }, CONFIRM_MS);
  }

  /**
   * Pings after actions of the user's: the server answers pings in order, so the answer to
   * this one says it got them. Without one in time the connection is dead: it is replaced,
   * and they go again.
   */
  private confirm(socket: WebSocket): void {
    const ids = this.unconfirmed.map((m) => m.sendId);
    if (!ids.length) return;
    socket.send(JSON.stringify({ type: "ping" }));
    this.pings.push(ids);
    if (this.confirmTimer === undefined) this.armConfirm(socket);
  }

  /** The server answered the oldest ping on its way: what was sent before it got there. */
  private ponged(): void {
    const ids = this.pings.shift();
    if (ids?.length) {
      const done = new Set(ids);
      this.unconfirmed = this.unconfirmed.filter((m) => !done.has(m.sendId));
      const now = Date.now();
      for (const id of ids) this.confirmedAt.set(id, now);
      while (this.confirmedAt.size > MAX_UNCONFIRMED * 4) {
        const oldest = this.confirmedAt.keys().next().value;
        if (oldest === undefined) break;
        this.confirmedAt.delete(oldest);
      }
    }
    if (!this.pings.some((p) => p.length)) {
      clearTimeout(this.confirmTimer);
      this.confirmTimer = undefined;
    } else if (ids?.length && this.socket) {
      // Earlier action confirmed: give the next action in line its own full wait.
      this.armConfirm(this.socket);
    }
  }

  /**
   * Whether the server is known to have the action sent with this id: `undefined` while that
   * is not known yet, else since when.
   */
  confirmedSince(sendId: string): number | undefined {
    return this.confirmedAt.get(sendId);
  }

  /** Whether the action sent with this id waits to be known as received, or to go again. */
  waitsForConfirmation(sendId: string): boolean {
    return this.unconfirmed.some((m) => m.sendId === sendId);
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Observe every discrete transition, even if several arrive between paints.
   * Streaming text fragments do not change a decision and are excluded. */
  onTransition(listener: () => void) {
    this.transitions.add(listener);
    return () => this.transitions.delete(listener);
  }

  getState = () => this.state;

  notificationSettings = () => this.state.notificationEdit?.settings ?? this.state.notifications;

  saveNotificationSettings(settings: State["notifications"]) {
    const changeId = newId();
    if (!this.send({ type: "notifications.set", settings, changeId })) return;
    // Tighten immediately. Relax an earlier choice only once the host confirms
    // this particular edit, including across rapid on/off changes.
    const hideContent = !!(
      this.state.notifications.hideContent ||
      this.state.notificationEdit?.hideContent ||
      settings.hideContent
    );
    this.set({ ...this.state, notificationEdit: { changeId, settings, hideContent } });
  }

  /**
   * Resolves once the app is connected to the server, at once when it is. For what a part of
   * the page reads as it shows, which may show while the app still connects: asked then, it
   * would be refused as an action that did not leave, and never asked again.
   */
  whenOpen(): Promise<void> {
    if (this.state.status === "open") return Promise.resolve();
    return new Promise((resolve) => {
      const stop = this.subscribe(() => {
        if (this.state.status !== "open") return;
        stop();
        resolve();
      });
    });
  }

  /**
   * Shows a message to the user, for a failure no part of the page has room to show. It goes
   * by itself once read, or at once with its « Fermer ».
   */
  notify(message: string): void {
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => this.dismissNotice(), noticeMs(message));
    this.set({ ...this.state, notice: message });
  }

  dismissNotice(): void {
    clearTimeout(this.noticeTimer);
    this.noticeTimer = undefined;
    if (this.state.notice === null) return;
    this.set({ ...this.state, notice: null });
  }

  /** Sends a request and resolves with what the server made: an id, or a link for a push. */
  async request(message: Request, draftText?: string): Promise<string> {
    const reply = await this.ask(message, undefined, draftText);
    if (reply.type === "created") return reply.id;
    if (reply.type === "shipped") return reply.url ?? "";
    return "";
  }

  /** Sends a request and resolves with the server's reply to it. */
  ask<T extends Request>(
    message: T,
    timeoutMs: number = askTimeoutFor(message.type, this.askTimeoutMs),
    draftText?: string,
  ): Promise<ReplyTo<T["type"]>> {
    return new Promise((resolve, reject) => {
      const toSend =
        KEPT_UNTIL_CONFIRMED.has(message.type) && !("sendId" in message && message.sendId)
          ? ({ ...message, sendId: newId() } as T)
          : message;
      const sendId = "sendId" in toSend ? toSend.sendId : undefined;
      const timer = setTimeout(() => {
        const pending = this.pending.get(toSend.requestId);
        if (!pending) return;
        this.pending.delete(toSend.requestId);
        if (sendId) {
          this.unconfirmed = this.unconfirmed.filter((m) => m.sendId !== sendId);
        }
        reject(
          new Error(
            pending.again ? LOST_UNKNOWN : "Le serveur MoonAgentic n'a pas répondu à temps.",
          ),
        );
      }, timeoutMs);
      this.pending.set(toSend.requestId, {
        resolve: (reply) => resolve(reply as ReplyTo<T["type"]>),
        reject,
        timer,
        message: toSend,
        draftText,
        epoch: this.epoch,
      });
      let sent = false;
      try {
        sent = this.send(toSend);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(toSend.requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      if (!sent) {
        clearTimeout(timer);
        this.pending.delete(toSend.requestId);
        const reason =
          refusedText(toSend) ??
          (this.socket?.readyState === WebSocket.OPEN &&
          KEPT_UNTIL_CONFIRMED.has(toSend.type) &&
          this.unconfirmed.length >= MAX_KEPT
            ? TOO_MANY_WAITING
            : NOT_SENT);
        reject(new Error(reason));
      }
    });
  }

  /** The token this device connects with, for what it reads over HTTP. */
  getToken = () => this.token ?? "";

  /** Asks the server something about itself, over HTTP with the token. */
  private async api<T>(path: string, method: "GET" | "POST", payload?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(path, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          ...(payload !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
      });
    } catch {
      throw new Error("Pas de connexion au serveur MoonAgentic.");
    }
    const body = (await response.json().catch(() => null)) as (T & { message?: string }) | null;
    if (!response.ok || !body) {
      throw new ApiError(
        body?.message ?? `Le serveur a répondu ${response.status}.`,
        response.status,
      );
    }
    return body;
  }

  /**
   * The paired devices, or `null` on a device itself: only the computer MoonAgentic runs on
   * pairs and revokes them.
   */
  deviceReport(): Promise<DeviceReport> {
    return this.api("/api/devices", "GET");
  }
  setExpiry(id: string, expiresAt: number | null): Promise<DeviceReport> {
    return this.api("/api/devices/expiry", "POST", { id, expiresAt });
  }
  async devices(): Promise<PairedDevice[] | null> {
    try {
      return (await this.api<{ devices: PairedDevice[] }>("/api/devices", "GET")).devices;
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) return null;
      throw error;
    }
  }

  /** A one-time code for a phone to pair with, for a few minutes. */
  startPairing(): Promise<{ code: string; expiresAt: number }> {
    return this.api("/api/pair/start", "POST");
  }

  /** Revokes a device: its connections close and its token stops working at once. */
  async revokeDevice(id: string): Promise<PairedDevice[]> {
    return (await this.api<{ devices: PairedDevice[] }>("/api/devices/revoke", "POST", { id }))
      .devices;
  }

  /** How the server can be reached from another device, as it is right now. */
  remoteAccess(): Promise<RemoteAccess> {
    return this.api<RemoteAccess>("/api/remote", "GET");
  }

  /** Fetches a redacted crash & performance diagnostic report from the server. */
  diagnostics(): Promise<{ text: string; generatedAt: number }> {
    return this.api<{ text: string; generatedAt: number }>("/api/diagnostics", "GET");
  }

  /** A page of the history (Réglages › Activité), newest first, before `before` when given. */
  activity(before?: { at: number; id: string }): Promise<ActivityPage> {
    return this.api<ActivityPage>("/api/activity", "POST", before ? { before } : {});
  }

  /** What « /log » shows of the server's journal: about `threadId`, then its latest lines. */
  journal(threadId: string | undefined): Promise<ServerJournal> {
    return this.api<ServerJournal>("/api/log", "POST", threadId ? { threadId } : {});
  }

  /** Forwards a browser error to the server log, silently ignored if offline or unauthenticated. */
  reportClientError(payload: {
    source: string;
    message: string;
    stack?: string;
    route?: string;
  }): void {
    if (!this.usableToken()) return;
    try {
      void fetch("/api/client-error", {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
        keepalive: true,
      }).catch(() => undefined);
    } catch {
      // Never throw from an error reporter.
    }
  }

  /**
   * Replaces the access token. The server then closes every connection, this one included:
   * this device comes back with the new token, the others need the new link.
   */
  async renewToken(): Promise<string> {
    const renewal = this.api<{ token: string }>("/api/remote/token", "POST").then(({ token }) => {
      this.keep(token);
      return token;
    });
    this.renewal = renewal.catch(() => undefined);
    try {
      return await renewal;
    } finally {
      this.renewal = null;
    }
  }

  /**
   * The message that shows a thread. A timeline this screen already holds comes with its
   * mark, so the server sends what changed since rather than all of it again.
   */
  private opening(threadId: string): ClientMessage {
    const held = this.state.items[threadId] && this.state.held[threadId];
    if (!held) return { type: "thread.open", threadId };
    const { epoch, rev, first } = held;
    return { type: "thread.open", threadId, since: { epoch, rev, first } };
  }

  private touchRecent(threadId: string): void {
    const idx = this.recentThreads.indexOf(threadId);
    if (idx >= 0) this.recentThreads.splice(idx, 1);
    this.recentThreads.push(threadId);
  }

  /** Evicts timelines and git-diff reviews for closed threads beyond the LRU cache budget. */
  private trimThreadCaches(): void {
    const keptTimelines = new Set(this.openThreadIds);
    for (
      let i = this.recentThreads.length - 1;
      i >= 0 && keptTimelines.size < this.openThreadIds.size + MAX_CACHED_TIMELINES;
      i--
    ) {
      keptTimelines.add(this.recentThreads[i]!);
    }
    const keptReviews = new Set(this.openThreadIds);
    for (
      let i = this.recentThreads.length - 1;
      i >= 0 && keptReviews.size < this.openThreadIds.size + MAX_CACHED_REVIEWS;
      i--
    ) {
      keptReviews.add(this.recentThreads[i]!);
    }
    let itemsChanged = false;
    let heldChanged = false;
    let reviewsChanged = false;
    let nextItems = this.state.items;
    let nextHeld = this.state.held;
    let nextReviews = this.state.reviews;
    for (const id of Object.keys(this.state.items)) {
      if (!keptTimelines.has(id)) {
        if (!itemsChanged) {
          nextItems = { ...this.state.items };
          itemsChanged = true;
        }
        delete nextItems[id];
      }
    }
    for (const id of Object.keys(this.state.held)) {
      if (!keptTimelines.has(id)) {
        if (!heldChanged) {
          nextHeld = { ...this.state.held };
          heldChanged = true;
        }
        delete nextHeld[id];
      }
    }
    for (const id of Object.keys(this.state.reviews)) {
      if (!keptReviews.has(id)) {
        if (!reviewsChanged) {
          nextReviews = { ...this.state.reviews };
          reviewsChanged = true;
        }
        delete nextReviews[id];
      }
    }
    if (this.recentThreads.length > MAX_CACHED_TIMELINES * 2) {
      this.recentThreads.splice(0, this.recentThreads.length - MAX_CACHED_TIMELINES);
    }
    if (itemsChanged || heldChanged || reviewsChanged) {
      this.set({ ...this.state, items: nextItems, held: nextHeld, reviews: nextReviews });
    }
  }

  send(message: ClientMessage): boolean {
    if (message.type === "thread.open") {
      this.shownBy.set(message.threadId, (this.shownBy.get(message.threadId) ?? 0) + 1);
      this.openThreadIds.add(message.threadId);
      this.touchRecent(message.threadId);
      message = this.opening(message.threadId);
    }
    if (message.type === "thread.leave") {
      // Still shown elsewhere on the page: the server keeps sending.
      const left = (this.shownBy.get(message.threadId) ?? 1) - 1;
      if (left > 0) {
        this.shownBy.set(message.threadId, left);
        return true;
      }
      this.shownBy.delete(message.threadId);
      this.openThreadIds.delete(message.threadId);
      this.trimThreadCaches();
    }
    // The message as it leaves, its `sendId` given: measured as the very string sent.
    const kept = KEPT_UNTIL_CONFIRMED.has(message.type)
      ? { ...message, sendId: ("sendId" in message && message.sendId) || newId() }
      : undefined;
    const frame = JSON.stringify(kept ?? message);
    const refused = refusedText(message, frame);
    if (refused) {
      this.notify(refused);
      return false;
    }
    if (this.socket?.readyState !== WebSocket.OPEN) {
      // Which threads are shown is told again once connected; anything else is an action
      // of the user's that did not leave, and they are told so.
      if (message.type !== "thread.open" && message.type !== "thread.leave") {
        this.notify(NOT_SENT);
      }
      return false;
    }
    if (kept) {
      if (this.unconfirmed.length >= MAX_KEPT) {
        this.notify(TOO_MANY_WAITING);
        return false;
      }
      this.socket.send(frame);
      if (kept.type === "thread.send" && kept.sendId) this.journey.socket(kept.sendId);
      this.unconfirmed.push(kept as ClientMessage & { sendId: string });
      this.confirm(this.socket);
      return true;
    }
    this.socket.send(frame);
    return true;
  }

  private async open(): Promise<void> {
    if (this.sleeping) return;
    const attempt = ++this.attempt;
    // The ticket the server gave for this, if still good: no request goes before it.
    const usedToken = this.token;
    const spare = this.spare;
    this.spare = undefined;
    let ticket: string | null = spare && spare.until > Date.now() ? spare.ticket : null;
    if (!ticket) {
      // A ticket asked for on a dead network may wait minutes: it is asked again before that.
      const abort = new AbortController();
      this.ticketAbort = abort;
      this.ticketStartedAt = Date.now();
      // The browser sends it on a connection it keeps open, which may have died with the
      // network: the next try takes another one, and the wait was already long enough.
      const giveUp = setTimeout(() => {
        this.hurry = true;
        abort.abort();
      }, TICKET_TIMEOUT_MS);
      try {
        const response = await fetch("/api/ws-ticket", {
          method: "POST",
          headers: { authorization: `Bearer ${usedToken ?? ""}` },
          signal: abort.signal,
        });
        if (attempt !== this.attempt) return;
        if (response.status === 401) {
          if (this.renewal) {
            await this.renewal;
            if (attempt === this.attempt) void this.open();
            return;
          }
          // Another tab renewed the token meanwhile (before or during this request): retry with it.
          if (!this.untried && (this.token !== usedToken || this.tokenChanged(storedToken()))) {
            void this.open();
            return;
          }
          const refused = this.untried;
          this.untried = null;
          if (refused) forgetOffered();
          if (refused && wellFormed(refused.kept)) {
            // The link's token is not this server's: the device goes on with the one it kept.
            this.token = refused.kept;
            void this.open();
            return;
          }
          // Refused for good: no request waiting to be asked again will be.
          this.failPending(LOST_UNKNOWN);
          this.unconfirmed = [];
          this.set({ ...this.state, status: "unauthorized" });
          return;
        }
        if (response.ok) {
          // Accepted: a token that came from the address is now the one this device keeps.
          if (this.untried && usedToken && this.token === usedToken) this.keep(usedToken);
          const body = (await response.json().catch(() => null)) as { ticket?: unknown } | null;
          if (typeof body?.ticket === "string" && body.ticket) ticket = body.ticket;
        }
      } catch {
        // Network unreachable, or no answer in time: retry with backoff below.
      } finally {
        clearTimeout(giveUp);
        if (this.ticketAbort === abort) this.ticketAbort = undefined;
      }
    }
    if (attempt !== this.attempt) return;
    if (!ticket) {
      this.set({ ...this.state, status: "closed" });
      this.scheduleRetry();
      return;
    }
    const url = new URL("/ws", location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("ticket", ticket);
    const socket = new WebSocket(url);
    this.socket = socket;
    let opened = false;
    // A connection asked for on a network that went away may never open, nor say so.
    const notOpened = setTimeout(() => {
      if (opened || this.socket !== socket) return;
      this.lost(socket, false);
      try {
        socket.close();
      } catch {
        // already gone
      }
    }, OPEN_TIMEOUT_MS);
    socket.onopen = () => {
      clearTimeout(notOpened);
      if (this.socket !== socket) {
        try {
          socket.close();
        } catch {
          // already gone
        }
        return;
      }
      opened = true;
      this.seenSnapshot = false;
      this.retry = 0;
      // Connected: a pairing that failed earlier says nothing about a later loss of access.
      this.pairError = null;
      this.set({
        ...this.state,
        status: "open",
        // What could not leave can now: the notice that said so is out of date.
        notice: this.state.notice === NOT_SENT ? null : this.state.notice,
        // The server's disk/memory may have recovered while away: the snapshot that follows
        // re-asserts either notice if still active.
        storageError: null,
        memoryNotice: null,
      });
      this.stopHeartbeat();
      if (this.pingMs > 0) this.pingTimer = setInterval(() => this.ping(), this.pingMs);
      this.journey.resume();
      for (const threadId of this.openThreadIds)
        socket.send(JSON.stringify(this.opening(threadId)));
      // What the user did on the connection that died, unknown to have arrived, goes again:
      // the server does each once, by its id.
      for (const message of this.unconfirmed) {
        socket.send(JSON.stringify(message));
        if (message.type === "thread.send") this.journey.socket(message.sendId, true);
        if ("requestId" in message && message.requestId) {
          const p = this.pending.get(message.requestId);
          if (p) p.again = false;
        }
      }
      this.confirm(socket);
    };
    socket.onmessage = (event) => {
      // A connection already given up on has nothing more to say.
      if (this.socket !== socket) return;
      let message: ServerMessage;
      try {
        const frame = String(event.data);
        receivedMessage(frame);
        const parsed: unknown = JSON.parse(frame);
        if (!parsed || typeof parsed !== "object") return;
        message = parsed as ServerMessage;
      } catch (error) {
        console.warn("Trame WebSocket invalide ignorée :", error);
        return;
      }
      this.journey.receive(message);
      // Any message is a sign of life.
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
      if (message.type === "device.removed") {
        if (this.state.pairedDevice && usedToken) this.removed(socket, usedToken, message.receipt);
        return;
      }
      if (message.type === "permission.received") {
        this.notify(permissionText("forwarded"));
        return;
      }
      if (message.type === "pong") this.ponged();
      if (message.type === "snapshot") {
        this.seenSnapshot = true;
        this.askAgain(socket, message.snapshot.epoch);
      }
      if (message.type === "ws.ticket") {
        // A little before the server stops taking it.
        this.spare = {
          ticket: message.ticket,
          until: Date.now() + message.ttlMs - SPARE_MARGIN_MS,
        };
        return;
      }
      const requestId = "requestId" in message ? message.requestId : undefined;
      if (requestId) {
        const pending = this.pending.get(requestId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(requestId);
          if (message.type === "error") pending.reject(new Error(message.message));
          else {
            if (pending.message.type === "thread.send") {
              writeDraft(pending.message.threadId, "", pending.draftText ?? pending.message.text);
            }
            pending.resolve(message);
          }
        }
      }
      if (
        message.type === "item" &&
        message.item.kind === "user" &&
        message.item.id.startsWith("user:sent-")
      ) {
        // The server commits and broadcasts our own `thread.send` item before sending `done`: drop
        // the saved draft before the message bubble renders so an immediate reload cannot restore it.
        for (const p of this.pending.values()) {
          if (
            p.message.type === "thread.send" &&
            p.message.threadId === message.threadId &&
            p.message.sendId &&
            message.item.id.endsWith(`-${p.message.sendId}`)
          ) {
            writeDraft(message.threadId, "", p.draftText ?? p.message.text);
            break;
          }
        }
      }
      if (message.type === "threadRemoved") {
        forgetDrafts([message.threadId]);
      } else if (message.type === "projectRemoved") {
        forgetDrafts(
          this.state.threads.filter((t) => t.projectId === message.projectId).map((t) => t.id),
        );
      }
      const next = reduce(this.state, message);
      if (next === this.state) return;
      if (message.type === "append") {
        this.state = next;
        this.render("stream");
      } else {
        const burst =
          message.type === "thread" ||
          message.type === "requests" ||
          message.type === "questions" ||
          message.type === "item" ||
          message.type === "changes";
        this.set(next, burst);
      }
    };
    socket.onclose = (event) => {
      clearTimeout(notOpened);
      if (event.code === DEVICE_REVOKED) this.removed(socket, usedToken);
      else this.lost(socket, opened, event.code);
    };
  }

  /** The authenticated socket already confirmed the revocation. A second
   * HTTP request could fail offline, leaving the old screen and its outbox
   * available. Retire both before accepting a new pairing from another tab. */
  private removed(socket: WebSocket, usedToken: string | null, receipt?: string) {
    if (this.socket !== socket) return;
    this.socket = null;
    this.attempt++;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.stopHeartbeat();
    this.failPending(LOST_UNKNOWN);
    this.unconfirmed = [];
    this.confirmedAt.clear();
    this.spare = undefined;
    this.epoch = undefined;
    this.untried = null;
    this.openThreadIds.clear();
    this.shownBy.clear();
    this.recentThreads.length = 0;
    this.journey.clear(undefined, false);
    if (socket.readyState === WebSocket.OPEN) socket.close();

    const saved = storedToken();
    const next =
      wellFormed(saved) && saved !== usedToken
        ? saved
        : this.token !== usedToken
          ? this.token
          : null;
    if (wellFormed(next)) {
      this.token = next;
      this.pairError = null;
      this.set({ ...initialState, status: "connecting" });
      void this.open();
      return;
    }

    this.token = null;
    this.pairError = DEVICE_REMOVED;
    this.set({ ...initialState, status: "unauthorized" });
    const alreadyRemoved = saved === null && wasRemoved();
    const forgotten = forgetRemoved();
    if (!receipt || !usedToken || !(saved === usedToken || alreadyRemoved)) return;
    // The host tells its user that nothing is left here: only once that is true.
    void forgotten
      .then((cleared) =>
        cleared
          ? fetch("/api/revocation/ack", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ receipt }),
              keepalive: true,
            })
          : undefined,
      )
      .catch(() => undefined);
  }

  private scheduleRetry(): void {
    clearTimeout(this.retryTimer);
    const wait = this.hurry ? 0 : Math.min(1000 * 2 ** this.retry, 10_000);
    this.hurry = false;
    this.retry += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.open();
    }, wait);
  }

  /**
   * A server's snapshot at a new connection: the requests whose connection died are asked of
   * it again, with the same id, when it is the run that read them. A server started since
   * would do them a second time: the user is told to look first.
   */
  private askAgain(socket: WebSocket, epoch: string | undefined): void {
    this.epoch = epoch;
    for (const [requestId, p] of this.pending) {
      if (!p.again) continue;
      if (!epoch || p.epoch !== epoch) {
        clearTimeout(p.timer);
        this.pending.delete(requestId);
        p.reject(new Error(LOST_UNKNOWN));
        continue;
      }
      p.again = false;
      socket.send(JSON.stringify(p.message));
    }
  }

  private failPending(reason: string): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.pending.clear();
  }

  /** The connection is gone: a new one is tried after a wait. */
  private lost(which: WebSocket, wasOpen: boolean, code?: number): void {
    // Once only, whether the heartbeat or the browser noticed first.
    if (this.socket !== which) return;
    this.socket = null;
    this.journey.disconnect();
    this.stopHeartbeat();
    // A request written may have been read and done: it is asked again of the same server,
    // which answers it without doing it twice. Until then, or its wait over, it waits.
    for (const p of this.pending.values()) p.again = true;
    // Renewal invalidates the ticket bound to the previous access.
    if (code === TOKEN_RENEWED) this.spare = undefined;
    this.set({ ...this.state, status: "closed" });
    const attempt = this.attempt;
    // A refused upgrade looks like any other failure; ask the server whether the token is the cause.
    // After a renewal the old token is refused too, so it is asked again, with the new one
    // on the device that renewed it.
    const check = Promise.resolve(this.renewal).then(async () => {
      if (wasOpen && code !== TOKEN_RENEWED) {
        return { accepted: true, usedToken: this.token };
      }
      const usedToken = this.token;
      const accepted = await this.tokenAccepted(usedToken);
      return { accepted, usedToken };
    });
    void check.then(({ accepted, usedToken }) => {
      if (attempt !== this.attempt) return;
      if (accepted) return this.scheduleRetry();
      // Renewed in another tab (before or during /api/auth): go on with the token kept now.
      if (this.token !== usedToken || this.tokenChanged(storedToken())) {
        return this.scheduleRetry();
      }
      this.failPending(LOST_UNKNOWN);
      this.unconfirmed = [];
      this.set({ ...this.state, status: "unauthorized" });
    });
  }

  private async tokenAccepted(token: string | null): Promise<boolean> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TICKET_TIMEOUT_MS);
    try {
      const response = await fetch("/api/auth", {
        headers: { authorization: `Bearer ${token ?? ""}` },
        signal: abort.signal,
      });
      return response.status !== 401;
    } catch {
      return true;
    } finally {
      clearTimeout(timer);
    }
  }

  private set(next: State, burst = false): void {
    // These edits are not replayed. A new connection will supply its own snapshot.
    if (next.status !== "open" && next.notificationEdit)
      next = { ...next, notificationEdit: undefined };
    if (next.status === "unauthorized" && this.journey.get().mode !== "off")
      this.journey.clear(undefined, false);
    // When the host confirms a lock or project removal, retract any
    // offline copies that this browser can now reach. No replay on reconnect.
    if (next.status === "open" && next.ready && next.projects !== this.state.projects) {
      try {
        if (Object.keys(localStorage).some((k) => k.startsWith("moonagentic.offline."))) {
          const projects = next.projects;
          void import("./reading/offline.ts")
            .then((m) =>
              m.retainReports(
                projects.filter((p) => !p.locked).map((p) => p.id),
                () => this.state.projects === projects,
              ),
            )
            .catch(() => {});
        }
      } catch {
        /* local storage unavailable */
      }
    }
    this.state = next;
    for (const listener of this.transitions) listener();
    this.render(burst ? "burst" : "now");
  }
}

export const connection = new Connection();
