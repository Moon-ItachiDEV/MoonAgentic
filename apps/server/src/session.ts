import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import type * as acp from "@agentclientprotocol/sdk";
import { AGENT_QUIET_MS, AGENT_SILENCE_STOP_MS, type AgentSetting } from "@moonagentic/protocol";
import type { AgentLaunch } from "./agents.ts";
import type { AttachmentBlock } from "./attachments.ts";
import type { PromptLink } from "./files.ts";
import { acpMcpServers, type McpServerRecord } from "./mcp.ts";
import { redact } from "./redact.ts";
import { killTree, spawnPlan } from "./spawn.ts";

// `@agentclientprotocol/sdk` pulls in zod (~12 MB RSS / ~135 ms boot): load it only when an agent starts.
let acpModule: Promise<typeof import("@agentclientprotocol/sdk")> | undefined;
const loadAcp = () => (acpModule ??= import("@agentclientprotocol/sdk"));

/**
 * In the desktop app, `process.execPath` is Electron, told to act as Node by
 * ELECTRON_RUN_AS_NODE: only the adapters run with it keep that variable. Any other agent
 * (`agy`, `cursor`, a custom one) would pass it on to every Electron program it starts.
 */
export function electronEnv(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  execPath: string = process.execPath,
): NodeJS.ProcessEnv {
  if (!("ELECTRON_RUN_AS_NODE" in env) || command === execPath) return env;
  const { ELECTRON_RUN_AS_NODE: _, ...rest } = env;
  return rest;
}

export interface SessionHandlers {
  onUpdate(update: acp.SessionUpdate): void;
  requestPermission(
    request: acp.RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<acp.RequestPermissionResponse>;
  /** The agent asks the user to fill a form (a question with choices) and waits for it. */
  elicit?(
    request: acp.CreateElicitationRequest,
    signal: AbortSignal,
  ): Promise<acp.CreateElicitationResponse>;
  /** The agent process ended; `reason` carries its last stderr lines when it failed. */
  onExit(reason: string | undefined): void;
  /**
   * The running prompt has made no real progress since `since` (a time in ms), or makes
   * some again (`undefined`).
   */
  onQuiet?(since: number | undefined): void;
  /** The agent changed its settings (model, mode, effort…) on its own. */
  onConfig?(config: { model: ModelOption | undefined; settings: AgentSetting[] }): void;
}

// The SDK checks what an agent sends on its own, not what it answers to a request: an answer
// is read here only as far as it has the shape the code relies on.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
/** A description as the screens take it: a text, or none. */
const note = (value: unknown): { description?: string } =>
  isText(value) && value ? { description: value } : {};

const isChoice = (value: unknown): boolean =>
  isRecord(value) && isText(value.value) && isText(value.name);

/** One setting of a session: any kind the protocol has, and its choices when it is a list. */
const isConfigOption = (value: unknown): value is acp.SessionConfigOption =>
  isRecord(value) &&
  isText(value.id) &&
  (value.category === undefined || value.category === null || isText(value.category)) &&
  (value.type !== "select" ||
    (isText(value.currentValue) &&
      Array.isArray(value.options) &&
      value.options.every((o) =>
        isRecord(o) && "group" in o
          ? Array.isArray(o.options) && o.options.every(isChoice)
          : isChoice(o),
      )));

export interface ModelOption {
  /** Local catalogue revision at process launch. Never sent to the agent. */
  catalogRevision?: number;
  /** The config option to set, or LEGACY_MODEL for agents still on `session/set_model`. */
  configId: string;
  current: string;
  choices: { id: string; name: string; description?: string }[];
}

/** Reads the model selector out of an agent's session settings, if it has one. */
export function modelOption(options: acp.SessionConfigOption[]): ModelOption | undefined {
  const known = options.filter(isConfigOption);
  const option =
    known.find((o) => o.category === "model" && o.type === "select") ??
    known.find((o) => o.id === "model" && o.type === "select");
  if (!option || option.type !== "select") return undefined;
  const flat = option.options.flatMap((o) => ("group" in o ? o.options : [o]));
  return {
    configId: option.id,
    current: option.currentValue,
    choices: flat.map((o) => ({ id: o.value, name: o.name, ...note(o.description) })),
  };
}

const SETTING_KINDS: Readonly<Record<string, AgentSetting["kind"]>> = {
  mode: "mode",
  thought_level: "effort",
  thinking_level: "effort",
  reasoning_effort: "effort",
  effort: "effort",
};

function settingKind(option: acp.SessionConfigOption): AgentSetting["kind"] | undefined {
  if (option.category === "model") return undefined;
  if (option.category && Object.hasOwn(SETTING_KINDS, option.category)) {
    return SETTING_KINDS[option.category];
  }
  return Object.hasOwn(SETTING_KINDS, option.id) ? SETTING_KINDS[option.id] : undefined;
}

/** Reads the agent's mode and reasoning effort selectors, if it has them. */
export function settingOptions(options: acp.SessionConfigOption[]): AgentSetting[] {
  return options.filter(isConfigOption).flatMap((o): AgentSetting[] => {
    const kind = settingKind(o);
    if (!kind || o.type !== "select") return [];
    const flat = o.options.flatMap((c) => ("group" in c ? c.options : [c]));
    return [
      {
        id: o.id,
        kind,
        current: o.currentValue,
        choices: flat.map((c) => ({ id: c.value, name: c.name, ...note(c.description) })),
      },
    ];
  });
}

/** Older ACP agents (Hermes among them) list models in a `models` field instead of a config option. */
interface LegacyModels {
  availableModels: { modelId: string; name: string; description?: string | null }[];
  currentModelId: string;
}

export const LEGACY_MODEL = "session/set_model";

function legacyModels(response: unknown): LegacyModels | undefined {
  const models = (response as { models?: unknown } | null | undefined)?.models;
  return isRecord(models) &&
    isText(models.currentModelId) &&
    Array.isArray(models.availableModels) &&
    models.availableModels.every((m) => isRecord(m) && isText(m.modelId) && isText(m.name))
    ? (models as unknown as LegacyModels)
    : undefined;
}

/** Agents without config options may list their modes in a `modes` field instead. */
export const LEGACY_MODE = "session/set_mode";

function legacyModes(response: unknown): acp.SessionModeState | undefined {
  const modes = (response as { modes?: unknown } | null | undefined)?.modes;
  return isRecord(modes) &&
    isText(modes.currentModeId) &&
    Array.isArray(modes.availableModes) &&
    modes.availableModes.every((m) => isRecord(m) && isText(m.id) && isText(m.name))
    ? (modes as unknown as acp.SessionModeState)
    : undefined;
}

interface SessionState {
  catalogRevision: number | undefined;
  options: acp.SessionConfigOption[];
  legacy: LegacyModels | undefined;
  modes: acp.SessionModeState | undefined;
  /** What the session has cost so far, as its agent last said (in `costCurrency`). */
  cost?: number;
  costCurrency?: string;
}

/** What one turn used, as its agent counted it. */
export interface TurnUsage {
  /** Every token of the turn: read, written, cached and reasoned. */
  total: number;
  input: number;
  output: number;
  /** Read from or written to the prompt cache. */
  cached: number;
  /** What the turn cost, when the agent says what its session costs. */
  cost?: { amount: number; currency: string };
}

/**
 * The tokens a turn used, as ACP's draft `PromptResponse.usage` gives them: Claude Code and Codex
 * send it, the stable SDK does not type it yet. Read as unknown, each count checked.
 */
interface AgentUsage {
  totalTokens?: unknown;
  inputTokens?: unknown;
  outputTokens?: unknown;
  cachedReadTokens?: unknown;
  cachedWriteTokens?: unknown;
}

const count = (n: unknown): number =>
  typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;

/**
 * A turn's use from the agent's answer and what it said the session cost before and after.
 * `before` undefined: unknown for a continued session (it may count what it cost before it
 * was continued), nothing for a new one. Undefined when the agent counted nothing.
 */
export function turnUsage(
  usage: AgentUsage | null | undefined,
  cost: {
    before: number | undefined;
    after: number | undefined;
    currency?: string | undefined;
    currencyBefore?: string | undefined;
  },
  fresh: boolean,
): TurnUsage | undefined {
  const sameCurrency = !cost.currencyBefore || cost.currencyBefore === cost.currency;
  const base = sameCurrency ? (cost.before ?? (fresh ? 0 : undefined)) : undefined;
  const spent =
    cost.after !== undefined && base !== undefined && cost.after >= base && cost.currency
      ? { amount: cost.after - base, currency: cost.currency }
      : undefined;
  if (!usage && !spent) return undefined;
  const input = count(usage?.inputTokens);
  const output = count(usage?.outputTokens);
  const cached = count(usage?.cachedReadTokens) + count(usage?.cachedWriteTokens);
  const total = Math.max(count(usage?.totalTokens), input + output);
  if (!total && !spent?.amount) return undefined;
  return { total, input, output, cached, ...(spent?.amount ? { cost: spent } : {}) };
}

/**
 * Keeps what the agent already sent when a response leaves a field out, and when the field
 * is not what the protocol says: kept as it came, it stopped the server the next time the
 * session's model was read. False when some settings came in a shape that cannot be read.
 * As a session opens, the settings that can be read are taken, as the SDK does with what an
 * agent sends on its own. The answer to a change (`whole`) is taken whole or not at all:
 * half of it would show a model or an effort the agent may not be on.
 */
function absorb(state: SessionState, response: unknown, whole = false): boolean {
  const options = (response as { configOptions?: unknown } | null | undefined)?.configOptions;
  const known = Array.isArray(options) ? options.filter(isConfigOption) : undefined;
  // No settings at all is readable (the agent leaves them as they were), a list is when each
  // of its settings is, and anything else is not.
  const readable =
    options === undefined ||
    (options === null && !whole) ||
    (Array.isArray(options) && known!.length === options.length);
  if (known && (readable || !whole)) state.options = known;
  if (readable || !whole) {
    state.legacy = legacyModels(response) ?? state.legacy;
    state.modes = legacyModes(response) ?? state.modes;
  }
  return readable;
}

/** The agent answered a change of model or setting with settings that cannot be read. */
export class UnreadableAnswer extends Error {
  constructor() {
    super(
      "L'agent a répondu à ce changement dans un format inattendu : il n'est pas pris en compte.",
    );
    this.name = "UnreadableAnswer";
  }
}

function modelOf(state: SessionState): ModelOption | undefined {
  const fromOptions = modelOption(state.options);
  const legacy = state.legacy;
  const revision =
    state.catalogRevision === undefined ? {} : { catalogRevision: state.catalogRevision };
  if (fromOptions) return { ...fromOptions, ...revision };
  if (!legacy) return undefined;
  return {
    ...revision,
    configId: LEGACY_MODEL,
    current: legacy.currentModelId,
    choices: legacy.availableModels.map((m) => ({
      id: m.modelId,
      name: m.name,
      ...note(m.description),
    })),
  };
}

function settingsOf(state: SessionState): AgentSetting[] {
  const settings = settingOptions(state.options);
  const modes = state.modes;
  if (settings.some((s) => s.kind === "mode") || !modes) return settings;
  return [
    {
      id: LEGACY_MODE,
      kind: "mode",
      current: modes.currentModeId,
      choices: modes.availableModes.map((m) => ({
        id: m.id,
        name: m.name,
        ...note(m.description),
      })),
    },
    ...settings,
  ];
}

/**
 * Applies a `current_mode_update` notification to both legacy `modes` and any `mode` config
 * option whose choices include `modeId`, so agents that declare modes via `configOptions`
 * stay in sync even when they notify mode changes through `current_mode_update` alone.
 */
function applyCurrentMode(state: SessionState, modeId: string): void {
  // A mode the agent never offered is not taken.
  if (state.modes?.availableModes.some((m) => m.id === modeId))
    state.modes = { ...state.modes, currentModeId: modeId };
  if (!state.options.length) return;
  state.options = state.options.map((o) => {
    if (!isConfigOption(o) || settingKind(o) !== "mode" || o.type !== "select") return o;
    const flat = o.options.flatMap((c) => ("group" in c ? c.options : [c]));
    return flat.some((c) => c.value === modeId) ? { ...o, currentValue: modeId } : o;
  });
}

/** An agent that does not answer a change of model or setting within this is given up on. */
export class SettingTimeout extends Error {
  constructor() {
    super("L'agent n'a pas répondu à temps à ce changement de réglage.");
    this.name = "SettingTimeout";
  }
}

export const SETTING_TIMEOUT_MS = 30_000;

/**
 * The agent's answer to a change of model or setting, or a failure once it has waited too
 * long: the thread waits on it, and a frozen agent would hold it for good.
 */
async function answered<T>(request: Promise<T>, ms = SETTING_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SettingTimeout()), ms);
  });
  try {
    return await Promise.race([request, late]);
  } finally {
    clearTimeout(timer);
  }
}

const STDERR_TAIL = 4000;
const KILL_GRACE_MS = 3000;
/** The longest the output of an agent that exited is still read, for its last words. */
const OUTPUT_AFTER_EXIT_MS = 1000;
/** ACP's "Authentication required" error code. */
export const AUTH_REQUIRED = -32000;

/** True when starting the agent failed because the user must sign in first. */
export const needsSignIn = (error: unknown): boolean =>
  (error as { cause?: { code?: unknown } } | null)?.cause?.code === AUTH_REQUIRED ||
  (error as { code?: unknown } | null)?.code === AUTH_REQUIRED;

/**
 * What an agent prints on its standard output, among its messages, when the user must sign
 * in with the agent's own tool first. Antigravity writes "Open the following link to
 * authenticate the ACP server: https://…".
 */
const SIGN_IN_LINE = /open the following link to authenticate|\bauthenticate\b.*https?:\/\//i;
const OTHER_LINE_MAX = 2000;

/** A text cut at a length, back to its last space when it has one. */
const wholeWords = (cut: string): string => {
  const word = /\S+$/.exec(cut);
  return word && word.index > 0 ? cut.slice(0, word.index) : cut;
};

/**
 * Lets an agent's messages through, one JSON object per line, and hands every other line to
 * `onOther` instead: plain text there would be answered with a protocol error and leave the
 * start waiting for nothing. Messages pass untouched, without being held back.
 */
export function jsonLines(onOther: (line: string) => void): TransformStream<Uint8Array> {
  let inside: "message" | "other" | undefined;
  let kept: Uint8Array[] = [];
  let size = 0;
  const flush = () => {
    const line = Buffer.concat(kept).toString("utf8").trim();
    kept = [];
    size = 0;
    if (line) onOther(line);
  };
  return new TransformStream({
    transform(chunk, controller) {
      let i = 0;
      while (i < chunk.length) {
        if (!inside) {
          const byte = chunk[i];
          // Spaces and empty lines between two messages.
          if (byte === 0x20 || byte === 0x09 || byte === 0x0d || byte === 0x0a) {
            i += 1;
            continue;
          }
          inside = byte === 0x7b ? "message" : "other";
        }
        const newline = chunk.indexOf(0x0a, i);
        const end = newline === -1 ? chunk.length : newline + 1;
        const piece = chunk.subarray(i, end);
        if (inside === "message") {
          controller.enqueue(piece);
        } else if (size < OTHER_LINE_MAX) {
          kept.push(piece.subarray(0, OTHER_LINE_MAX - size));
          size += piece.length;
        }
        if (newline !== -1) {
          if (inside === "other") flush();
          inside = undefined;
        }
        i = end;
      }
    },
    flush() {
      if (inside === "other") flush();
    },
  });
}

/** Fails a prompt that makes no real progress for this long. */
export const PROMPT_INACTIVITY_MS = AGENT_SILENCE_STOP_MS;
/** Warns that a prompt has made no real progress for this long, well before it fails. */
export const PROMPT_QUIET_MS = AGENT_QUIET_MS;

const PROGRESS_UPDATES = new Set<acp.SessionUpdate["sessionUpdate"]>([
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
]);

/**
 * Watches a prompt for real progress: says when it has gone quiet, and gives up on it after
 * a longer silence. Paused while the agent waits for the user, who is not the one silent.
 */
class InactivityWatchdog {
  private timer: NodeJS.Timeout | undefined;
  private quietTimer: NodeJS.Timeout | undefined;
  private active: { ms: number; quietMs: number; onTimeout: () => void } | null = null;
  private pauses = 0;
  /** Since when the prompt has been quiet, once it was said to be. */
  private quietSince: number | undefined;
  private lastProgress = 0;
  private readonly onQuiet: ((since: number | undefined) => void) | undefined;

  constructor(onQuiet?: (since: number | undefined) => void) {
    this.onQuiet = onQuiet;
  }

  start(ms: number, quietMs: number, onTimeout: () => void): void {
    this.stop();
    if (!Number.isFinite(ms) || ms <= 0) return;
    this.active = { ms, quietMs, onTimeout };
    if (this.pauses === 0) this.arm();
  }

  progress(): void {
    if (!this.active || this.pauses > 0) return;
    this.arm();
  }

  pause(): void {
    this.pauses += 1;
    this.clearTimers();
    // Waiting for the user is not silence.
    this.loud();
  }

  resume(): void {
    if (this.pauses === 0) return;
    this.pauses -= 1;
    if (this.pauses === 0 && this.active) this.arm();
  }

  stop(): void {
    this.active = null;
    this.clearTimers();
    this.loud();
  }

  private clearTimers(): void {
    clearTimeout(this.timer);
    clearTimeout(this.quietTimer);
    this.timer = undefined;
    this.quietTimer = undefined;
  }

  /** The prompt is not quiet any more, if it was said to be. */
  private loud(): void {
    if (this.quietSince === undefined) return;
    this.quietSince = undefined;
    this.onQuiet?.(undefined);
  }

  private arm(): void {
    this.clearTimers();
    this.loud();
    const active = this.active;
    if (!active) return;
    this.lastProgress = Date.now();
    if (active.quietMs > 0 && active.quietMs < active.ms) {
      this.quietTimer = setTimeout(() => {
        this.quietTimer = undefined;
        this.quietSince = this.lastProgress;
        this.onQuiet?.(this.quietSince);
      }, active.quietMs);
    }
    this.timer = setTimeout(() => {
      // Disarm before firing so late updates arriving during cancel/close cannot re-arm.
      this.timer = undefined;
      clearTimeout(this.quietTimer);
      this.quietTimer = undefined;
      this.active = null;
      active.onTimeout();
    }, active.ms);
  }
}

/**
 * Strips MoonAgentic's own internals, GitHub/Git credentials, and service-manager variables from
 * the environment handed to an ACP agent process. `MOONAGENTIC_DEMO_*` stays for the demo agent
 * used in development and tests.
 */
const STRIPPED_AGENT_ENV =
  /^(?:MOONAGENTIC_(?!DEMO_)|(?:GH|GITHUB)_(?:ENTERPRISE_)?TOKEN$|GIT_(?:ASKPASS|CONFIG_COUNT|CONFIG_PARAMETERS|CONFIG_(?:KEY|VALUE)_\d+)$|(?:TAILSCALE_AUTHKEY|TS_AUTHKEY|NPM_TOKEN|NODE_AUTH_TOKEN|NOTIFY_SOCKET|LISTEN_PID|LISTEN_FDS|LISTEN_FDNAMES)$)/i;

/** The environment handed to a spawned ACP agent, with MoonAgentic and host token variables removed. */
export function agentEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && !STRIPPED_AGENT_ENV.test(key)) env[key] = value;
  }
  return env;
}

/** One agent process and its ACP session, owned by one thread. */
export class AgentSession {
  readonly sessionId: string;
  /** True when the agent opened a new session rather than continuing an earlier one. */
  readonly fresh: boolean;
  /**
   * Why the agent did not continue the thread's earlier session, when it was asked to, refused
   * and opened a new one instead. Undefined when it went on with it, or was never asked.
   */
  readonly lostSession: string | undefined;
  /** The folder the agent works in. */
  readonly cwd: string;
  /** What a message may carry besides text, as the agent told when it started. */
  readonly promptCapabilities: acp.PromptCapabilities;
  /** The agent's name and version, as it gave them when it started. */
  readonly agentVersion: string | undefined;
  /** The OS process id of the running agent, used for memory diagnostics. */
  readonly pid: number | undefined;
  private readonly connection: acp.ClientConnection;
  private readonly kill: () => Promise<void>;
  private readonly state: SessionState;
  private readonly watchdog: InactivityWatchdog;
  private readonly inactivityMs: number;
  private readonly quietMs: number;
  /** What the last turn used, as its agent counted it, once it answered. */
  lastUsage: TurnUsage | undefined;

  private constructor(options: {
    sessionId: string;
    connection: acp.ClientConnection;
    kill: () => Promise<void>;
    state: SessionState;
    watchdog: InactivityWatchdog;
    inactivityMs: number;
    quietMs: number;
    fresh: boolean;
    lostSession: string | undefined;
    cwd: string;
    promptCapabilities: acp.PromptCapabilities;
    agentVersion: string | undefined;
    pid: number | undefined;
  }) {
    this.sessionId = options.sessionId;
    this.fresh = options.fresh;
    this.lostSession = options.lostSession;
    this.cwd = options.cwd;
    this.promptCapabilities = options.promptCapabilities;
    this.agentVersion = options.agentVersion;
    this.pid = options.pid;
    this.connection = options.connection;
    this.kill = options.kill;
    this.state = options.state;
    this.watchdog = options.watchdog;
    this.inactivityMs = options.inactivityMs;
    this.quietMs = options.quietMs;
  }

  /** True once the connection to the agent is closed: nothing more can be asked of it. */
  get closed(): boolean {
    return this.connection.signal.aborted;
  }

  get model(): ModelOption | undefined {
    return modelOf(this.state);
  }

  async setModel(value: string): Promise<void> {
    const model = this.model;
    if (!model) throw new Error("Cet agent ne propose pas de choix de modèle.");
    if (model.configId === LEGACY_MODEL && this.state.legacy) {
      await answered(
        this.connection.agent.request(LEGACY_MODEL, {
          sessionId: this.sessionId,
          modelId: value,
        }),
      );
      this.state.legacy = { ...this.state.legacy, currentModelId: value };
      return;
    }
    const response = await answered(
      this.connection.agent.request("session/set_config_option", {
        sessionId: this.sessionId,
        configId: model.configId,
        value,
      }),
    );
    if (!absorb(this.state, response, true)) throw new UnreadableAnswer();
  }

  /** The agent's mode and reasoning effort settings, with their current values. */
  get settings(): AgentSetting[] {
    return settingsOf(this.state);
  }

  async setSetting(id: string, value: string): Promise<void> {
    if (id === LEGACY_MODE && this.state.modes) {
      await answered(
        this.connection.agent.request("session/set_mode", {
          sessionId: this.sessionId,
          modeId: value,
        }),
      );
      this.state.modes = { ...this.state.modes, currentModeId: value };
      return;
    }
    const response = await answered(
      this.connection.agent.request("session/set_config_option", {
        sessionId: this.sessionId,
        configId: id,
        value,
      }),
    );
    if (!absorb(this.state, response, true)) throw new UnreadableAnswer();
  }

  static async start(options: {
    launch: AgentLaunch;
    catalogRevision?: number;
    cwd: string;
    /** A session to continue, from an earlier run of this thread. */
    previousSessionId: string | null;
    handlers: SessionHandlers;
    /** Stops the agent if it has not opened its session yet. */
    signal?: AbortSignal;
    /** MCP servers handed to the agent's session. */
    mcpServers?: McpServerRecord[];
    /** Fails a prompt that makes no real progress within this duration. */
    inactivityMs?: number;
    /** Says a prompt is quiet once it has made no real progress for this long. */
    quietMs?: number;
  }): Promise<AgentSession> {
    const { launch, cwd, handlers, signal } = options;
    signal?.throwIfAborted();
    const plan = spawnPlan(launch.command, launch.args);
    const child = spawn(plan.command, plan.args, {
      cwd,
      env: electronEnv(launch.command, agentEnv(process.env)),
      // Overlapped only where asked (see AgentLaunch); it is a plain pipe off Windows anyway.
      stdio: [launch.overlappedStdin ? "overlapped" : "pipe", "pipe", "pipe"],
      // Its own process group on Unix, so stopping it also stops what it started.
      detached: process.platform !== "win32",
      windowsHide: true,
      ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    // Writes racing the agent's exit fail with EPIPE; the exit handler reports the real cause.
    child.stdin.on("error", () => undefined);
    let askSignIn = () => undefined as void;
    const signInAsked = new Promise<never>((_, reject) => {
      askSignIn = () =>
        reject(
          Object.assign(new Error("L'agent demande d'abord une connexion avec son propre outil."), {
            code: AUTH_REQUIRED,
          }),
        );
    });
    signInAsked.catch(() => undefined);
    let stderr = "";
    let signInSeen = false;
    /** A line of plain text from the agent, on either output: kept for its error report. */
    const textLine = (line: string) => {
      // The sign-in link is neither kept nor shown, wherever the agent writes it and even
      // on a line of its own after the sentence: the user signs in with the agent's own tool.
      if (signInSeen) return;
      if (SIGN_IN_LINE.test(line)) {
        signInSeen = true;
        askSignIn();
      } else {
        // Masked line by line, before the tail is cut: cut first, a secret's beginning could
        // go with what tells it for one, and the rest be kept.
        stderr = `${stderr}${redact(line)}\n`.slice(-STDERR_TAIL);
      }
    };
    // Whole lines only, so a link cut in two by a read is never kept by halves.
    let stderrRest = "";
    const flushStderr = () => {
      if (stderrRest.trim()) textLine(stderrRest);
      stderrRest = "";
    };
    child.stderr.setEncoding("utf8");
    // A line longer than that is kept by its start only: the rest of it, read later, is
    // dropped up to its end, never added to that start.
    let stderrCut = false;
    child.stderr.on("data", (chunk: string) => {
      let text = chunk;
      if (stderrCut) {
        const end = text.indexOf("\n");
        if (end === -1) return;
        stderrCut = false;
        text = text.slice(end);
      }
      const lines = (stderrRest + text).split("\n");
      // The start of a very long line is what tells a sign-in line from another. Cut, it ends
      // at its last space, so a secret it was cut in is not kept by its first half.
      const rest = lines.pop() ?? "";
      stderrCut = rest.length > OTHER_LINE_MAX;
      stderrRest = stderrCut ? wholeWords(rest.slice(0, OTHER_LINE_MAX)) : rest;
      for (const line of lines) textLine(line);
    });
    child.stderr.on("end", flushStderr);
    const spawned = new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });

    let sessionId: string | null = null;
    const state: SessionState = {
      catalogRevision: options.catalogRevision,
      options: [],
      legacy: undefined,
      modes: undefined,
    };
    // session/load replays the history as updates; the timeline already holds it.
    let replaying = false;
    // Updates can arrive in the same read as the reply that names the session, before
    // `sessionId` is set; they wait here until it is.
    const early: acp.SessionNotification[] = [];
    // Settings seen while starting are the agent's own; the caller then applies the thread's.
    let started = false;
    const watchdog = new InactivityWatchdog(
      handlers.onQuiet && ((since) => handlers.onQuiet?.(since)),
    );
    const dispatch = (params: acp.SessionNotification) => {
      if (params.sessionId !== sessionId) return;
      const update = params.update;
      if (update.sessionUpdate === "config_option_update") {
        state.options = update.configOptions;
      } else if (update.sessionUpdate === "current_mode_update") {
        applyCurrentMode(state, update.currentModeId);
      } else {
        if (!replaying && PROGRESS_UPDATES.has(update.sessionUpdate)) watchdog.progress();
        // A replay repeats old messages, which the timeline already holds, but its commands
        // and context use are the session's current state.
        const current =
          update.sessionUpdate === "available_commands_update" ||
          update.sessionUpdate === "usage_update";
        // The session's cost so far, even replayed: what the next turn adds is counted from it.
        if (update.sessionUpdate === "usage_update" && update.cost) {
          const { amount, currency } = update.cost;
          if (
            Number.isFinite(amount) &&
            amount >= 0 &&
            typeof currency === "string" &&
            currency.trim().length > 0
          ) {
            state.cost = amount;
            state.costCurrency = currency.trim();
          }
        }
        if (!replaying || current) handlers.onUpdate(update);
        return;
      }
      if (started) handlers.onConfig?.({ model: modelOf(state), settings: settingsOf(state) });
    };
    const [acpSdk] = await Promise.all([loadAcp(), spawned]);
    const app = acpSdk
      .client({ name: "MoonAgentic" })
      .onNotification("session/update", ({ params }) => {
        if (sessionId === null) early.push(params);
        else dispatch(params);
      })
      .onRequest("session/request_permission", async ({ params, signal }) => {
        watchdog.pause();
        try {
          return await handlers.requestPermission(params, signal);
        } finally {
          watchdog.resume();
        }
      })
      .onRequest("elicitation/create", async ({ params, signal }) => {
        if (!handlers.elicit) return { action: "decline" };
        watchdog.pause();
        try {
          return await handlers.elicit(params, signal);
        } finally {
          watchdog.resume();
        }
      });

    const messages = (Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>).pipeThrough(
      jsonLines(textLine),
    );
    const connection = app.connect(
      acpSdk.ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, messages),
    );
    let exited = false;
    let stopping = false;
    const exit = new Promise<void>((resolve) => {
      child.once("exit", (code) => {
        exited = true;
        // Node can tell the exit before the agent's output is read to its end: what it said
        // last is still on its way (« Je » shown of « Je commence le travail… », on Windows).
        // The connection ends by itself once that output does, every message delivered; a
        // process left behind that holds the output is not waited for long.
        const read = new Promise<void>((done) => setTimeout(done, OUTPUT_AFTER_EXIT_MS).unref());
        void Promise.race([connection.closed, read]).then(() => {
          flushStderr();
          connection.close();
          const failed = code !== 0 && !stopping;
          handlers.onExit(
            failed ? stderr.trim() || `L'agent s'est arrêté (code ${code}).` : undefined,
          );
          resolve();
        });
      });
    });
    /** Stops the agent and resolves once its process is gone, forcing it after a grace period. */
    let killed: Promise<void> | undefined;
    const kill = () => {
      // Asked twice, it is still stopped once.
      killed ??= (async () => {
        stopping = true;
        connection.close();
        if (!exited) {
          setTimeout(() => exited || void killTree(child, "SIGKILL"), KILL_GRACE_MS).unref();
          await killTree(child, "SIGTERM");
        }
        await exit;
      })();
      return killed;
    };
    // A connection that closed on its own (a message past the protocol's size limit, a
    // stream that broke) leaves a process nobody can talk to any more. One that is not on
    // its way out by itself is stopped, so the thread's next message starts a new agent
    // instead of failing on this one. Its exit is told as any other it did not ask for.
    void connection.closed.then(() => {
      if (exited || stopping) return;
      // Its input closes now: an agent that reads it ends on its own, as it does at a stop.
      try {
        child.stdin?.end();
      } catch {
        // Already closed.
      }
      setTimeout(() => {
        if (exited || stopping) return;
        void killTree(child, "SIGTERM");
        setTimeout(() => exited || void killTree(child, "SIGKILL"), KILL_GRACE_MS).unref();
      }, KILL_GRACE_MS).unref();
    });

    const aborted = new Promise<never>((_, reject) => {
      const stop = () =>
        reject(
          new Error(
            (signal?.reason as { name?: string } | undefined)?.name === "TimeoutError"
              ? "L'agent n'a pas répondu à temps au démarrage."
              : "Démarrage de l'agent arrêté.",
          ),
        );
      if (signal?.aborted) stop();
      signal?.addEventListener("abort", stop, { once: true });
    });
    aborted.catch(() => undefined);

    const handshake = async (): Promise<AgentSession> => {
      const init = await connection.agent.request("initialize", {
        protocolVersion: acpSdk.PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          // Questions with choices are shown above the composer; Claude Code only asks its
          // own when the client says it can show them.
          ...(handlers.elicit ? { elicitation: { form: {} } } : {}),
        },
        clientInfo: { name: "MoonAgentic", version: "0.1.0" },
      });
      // The agent answers with the protocol version it speaks; any other is not understood here.
      if (init.protocolVersion !== acpSdk.PROTOCOL_VERSION) {
        throw new Error(
          `Cet agent parle la version ${String(init.protocolVersion)} du protocole ACP, ` +
            `MoonAgentic la version ${acpSdk.PROTOCOL_VERSION}. Mets à jour l'agent ou MoonAgentic.`,
        );
      }
      const authMethodId = init.authMethods?.some((m) => m.id === launch.authMethodId)
        ? launch.authMethodId
        : undefined;
      if (authMethodId && !launch.authWhenAsked) {
        await connection.agent.request("authenticate", { methodId: authMethodId });
      }
      const caps = init.agentCapabilities;
      const mcpServers = acpMcpServers(options.mcpServers ?? [], caps?.mcpCapabilities);
      const previous = options.previousSessionId;
      const askedToSignIn = (error: unknown) =>
        (error as { code?: unknown } | null)?.code === AUTH_REQUIRED;
      // What the agent answered when it refused to continue the earlier session, kept so the
      // thread can say its agent started again without it instead of going on as if it had.
      let refusal: string | undefined;
      /** Continues the earlier session when the agent can, opens a new one otherwise. */
      const open = async () => {
        refusal = undefined;
        // A refusal for lack of sign-in is not "this session is gone": it is passed on.
        const unlessSignIn = (error: unknown) => {
          if (askedToSignIn(error)) throw error;
          refusal = describe(error);
        };
        if (previous && caps?.sessionCapabilities?.resume) {
          await connection.agent
            .request("session/resume", { sessionId: previous, cwd, mcpServers })
            .then((r) => {
              sessionId = previous;
              absorb(state, r);
            })
            .catch(unlessSignIn);
        }
        // An agent that could not resume the session may still be able to reload it.
        if (!sessionId && previous && caps?.loadSession) {
          replaying = true;
          sessionId = previous;
          try {
            absorb(
              state,
              await connection.agent.request("session/load", {
                sessionId: previous,
                cwd,
                mcpServers,
              }),
            );
            // Reloaded after all: that it could not be resumed no longer matters.
            refusal = undefined;
          } catch (error) {
            sessionId = null;
            state.cost = undefined;
            state.costCurrency = undefined;
            unlessSignIn(error);
          } finally {
            replaying = false;
          }
        }
        if (!sessionId) {
          const created = await connection.agent.request("session/new", { cwd, mcpServers });
          // An answer the SDK does not check: an id that is not a text would be kept as one.
          const id: unknown = (created as { sessionId?: unknown } | null)?.sessionId;
          if (typeof id !== "string" || !id) {
            throw new Error("L'agent a ouvert une session sans identifiant lisible.");
          }
          sessionId = id;
          absorb(state, created);
          return true;
        }
        return false;
      };
      const fresh = await open().catch(async (error: unknown) => {
        if (!askedToSignIn(error) || !authMethodId || !launch.authWhenAsked) throw error;
        await connection.agent.request("authenticate", { methodId: authMethodId });
        return open();
      });
      // Set by `open`, which the compiler does not follow.
      const opened = sessionId as string | null;
      if (!opened) throw new Error("L'agent n'a pas ouvert de session.");
      for (const params of early.splice(0)) dispatch(params);
      started = true;
      return new AgentSession({
        sessionId: opened,
        connection,
        kill,
        state,
        watchdog,
        inactivityMs: options.inactivityMs ?? PROMPT_INACTIVITY_MS,
        quietMs: options.quietMs ?? PROMPT_QUIET_MS,
        fresh,
        // Set by `open` too. An empty refusal is one all the same.
        lostSession: fresh ? (refusal as string | undefined) : undefined,
        cwd,
        promptCapabilities: caps?.promptCapabilities ?? {},
        agentVersion: init.agentInfo
          ? `${init.agentInfo.title ?? init.agentInfo.name} ${init.agentInfo.version}`.trim()
          : undefined,
        pid: child.pid,
      });
    };

    try {
      return await Promise.race([handshake(), aborted, signInAsked]);
    } catch (error) {
      // Its process is gone before the failure is reported, so nothing is left running.
      await kill();
      if ((error as { code?: unknown } | null)?.code === AUTH_REQUIRED && launch.login) {
        throw new Error(`Connecte-toi d'abord avec ton compte : ${launch.login}.`, {
          cause: error,
        });
      }
      throw new Error(describe(error, stderr), { cause: error });
    }
  }

  /**
   * Sends the user's message, after the earlier conversation when the agent lacks it, and
   * followed by the files and skills it points at.
   */
  async prompt(
    text: string,
    history?: string,
    links: (PromptLink | AttachmentBlock)[] = [],
    inactivityMs: number = this.inactivityMs,
  ): Promise<acp.StopReason> {
    const prompt: acp.ContentBlock[] = [
      ...(history ? [{ type: "text" as const, text: history }] : []),
      { type: "text", text },
      ...links,
    ];
    let timedOut = false;
    let onTimeout!: () => void;
    const timeout = new Promise<never>((_, reject) => {
      onTimeout = () => {
        timedOut = true;
        reject(new Error("L'agent ne répond plus : session interrompue après inactivité."));
      };
    });
    timeout.catch(() => undefined);

    const request = this.connection.agent.request("session/prompt", {
      sessionId: this.sessionId,
      prompt,
    });
    // Avoid an unhandled rejection if the watchdog closes the connection after timing out.
    request.catch(() => undefined);

    this.watchdog.start(inactivityMs, this.quietMs, onTimeout);
    this.lastUsage = undefined;
    const costBefore = this.state.cost;
    const currencyBefore = this.state.costCurrency;
    try {
      const response = await Promise.race([request, timeout]);
      // A continued session's first cost may hold what it cost before: only later ones count.
      this.lastUsage = turnUsage(
        (response as { usage?: AgentUsage | null }).usage,
        {
          before: costBefore,
          after: this.state.cost,
          currency: this.state.costCurrency,
          currencyBefore,
        },
        this.fresh,
      );
      return response.stopReason;
    } catch (error) {
      if (timedOut) {
        await this.cancel().catch(() => undefined);
        await this.close().catch(() => undefined);
      }
      throw error;
    } finally {
      this.watchdog.stop();
    }
  }

  cancel(): Promise<void> {
    return this.connection.agent.notify("session/cancel", { sessionId: this.sessionId });
  }

  /** Stops the agent; resolves once its process has exited and released its folder. */
  close(): Promise<void> {
    this.watchdog.stop();
    return this.kill();
  }
}

export function describe(error: unknown, stderr = ""): string {
  const message = error instanceof Error ? error.message : String(error);
  const data = (error as { data?: unknown } | null)?.data;
  const detail = typeof data === "string" ? data : data ? JSON.stringify(data) : "";
  return [message, detail, stderr.trim().split("\n").slice(-3).join("\n")]
    .filter(Boolean)
    .join("\n");
}
