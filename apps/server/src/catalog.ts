import { randomUUID } from "node:crypto";
import type * as acp from "@agentclientprotocol/sdk";
import type {
  AgentCheck,
  ClientMessage,
  AgentCommand,
  AgentInfo,
  AgentSetting,
  CustomAgentInput,
  FavoriteRef,
  Favorites,
  Mascot,
  McpServerInfo,
  McpServerInput,
  ServerMessage,
  Thread,
} from "@moonagentic/protocol";
import {
  agentSettingsFor,
  mcpPolicyKey,
  DEFAULT_MASCOTS,
  inPlanMode,
  orderedFavorites,
} from "@moonagentic/protocol";
import type { Agents, CustomAgent } from "./agents.ts";
import { mcpInfo, RESERVED_MCP_NAME, type McpServerRecord } from "./mcp.ts";
import {
  defaultMcpSecretStore,
  extractMcpSecrets,
  hydrateMcpSecrets,
  type McpSecretStore,
  stripMcpSecrets,
} from "./mcp-secrets.ts";
import { AgentSession, describe, LEGACY_MODE, type ModelOption, needsSignIn } from "./session.ts";
import { isRecord, type Store } from "./store.ts";
import { isOrchestrator } from "./worker-model.ts";

export class PlanUnavailable extends Error {
  constructor() {
    super("Changement interrompu. Cet agent ne confirme pas le mode plan pour ce modèle.");
  }
}

const DISCOVERY_TIMEOUT_MS = 30_000;
/** How long a model whose probe learnt nothing is left alone before the agent is started for it again. */
const PROBE_RETRY_MS = 5 * 60_000;

// What the saved settings hold, as far as the code that reads them relies on it. An entry
// of another shape (a damaged file, a hand edit) is left out by the store instead of
// stopping the start or every screen that connects.
const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((s) => typeof s === "string");
const isCustomAgent = (value: unknown): value is CustomAgent =>
  isRecord(value) &&
  typeof value.id === "string" &&
  typeof value.name === "string" &&
  typeof value.command === "string" &&
  isStrings(value.args);
const isFavoriteRef = (value: unknown): value is FavoriteRef =>
  isRecord(value) && typeof value.agentId === "string" && typeof value.model === "string";
const isSecrets = (value: unknown): boolean =>
  Array.isArray(value) && value.every((s) => isRecord(s) && typeof s.name === "string");
const isMcpServer = (value: unknown): value is McpServerRecord => {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") {
    return false;
  }
  if (value.enabled !== undefined && typeof value.enabled !== "boolean") return false;
  if (value.projectIds !== undefined && !isStrings(value.projectIds)) return false;
  if (value.exceptProjectIds !== undefined && !isStrings(value.exceptProjectIds)) return false;
  if (value.allRoles !== undefined && typeof value.allRoles !== "boolean") return false;
  if (value.agentIds !== undefined && !isStrings(value.agentIds)) return false;
  const t = value.transport;
  if (!isRecord(t)) return false;
  return t.type === "stdio"
    ? typeof t.command === "string" && isStrings(t.args) && isSecrets(t.env)
    : t.type === "http" && typeof t.url === "string" && isSecrets(t.headers);
};

export const agentCommands = (update: acp.AvailableCommandsUpdate): AgentCommand[] =>
  update.availableCommands.slice(0, 200).map((c) => ({
    name: c.name.replace(/^\//, ""),
    description: c.description,
    ...(c.input && "hint" in c.input && c.input.hint ? { hint: c.input.hint } : {}),
  }));

/**
 * What MoonAgentic knows of the agents, apart from any thread: which are installed and
 * signed in, their models, settings and commands, the ones the user added, the MCP servers
 * given to each, and the favorite models.
 */
export class AgentCatalog {
  private readonly discoveries = new Map<string, { done: Promise<void>; stop: AbortController }>();
  /** In-flight per-model settings probes, deduplicated by `${agentId}\0${model}`. */
  private readonly probes = new Map<string, { done: Promise<void>; stop: AbortController }>();
  /** Probes that learnt nothing, by the same key: why, and when, so the next call does not start the agent again. */
  private readonly probeFailures = new Map<string, { at: number; why: string }>();
  /** A process started before a refresh may still report its old choices on every setting change. */
  private readonly revisions = new Map<string, number>();
  /** Why listing an agent's models failed, until a retry succeeds. */
  private readonly discoveryErrors = new Map<string, string>();

  private readonly store: Store;
  private readonly agents: Agents;
  private readonly broadcast: (message: ServerMessage) => void;
  /** Where an agent checked from Connexions, before any project, is started. */
  private readonly homeDir: string;
  /** Where MCP secret values live, kept apart from `state.sqlite` and its backups. */
  private readonly mcpSecrets: McpSecretStore;
  /** Why migrating legacy SQLite MCP secrets failed, if the secret vault rejected writes. */
  private migrationError: string | undefined;
  /** Resolves once MCP secrets are loaded from the vault and any legacy SQLite secrets migrated. */
  readonly ready: Promise<void>;

  constructor(
    store: Store,
    agents: Agents,
    broadcast: (message: ServerMessage) => void,
    homeDir: string,
    mcpSecrets: McpSecretStore = defaultMcpSecretStore(store.file),
  ) {
    this.store = store;
    this.agents = agents;
    this.broadcast = broadcast;
    this.homeDir = homeDir;
    this.mcpSecrets = mcpSecrets;
    this.ready = this.initMcpSecrets();
    agents.setCustom(this.customAgents());
  }

  readonly name = (agentId: string) => this.agents.name(agentId) ?? agentId;

  list(): AgentInfo[] {
    const commands = this.store.getSetting<Record<string, AgentCommand[]>>("agentCommands", {});
    const checks = this.store.getSetting<Record<string, AgentCheck>>("agentChecks", {});
    const mascots = this.store.getSetting<Record<string, Mascot | null>>("mascots", {});
    const custom = this.customAgents();
    return this.agents.list().map((base) => {
      const listed = Object.hasOwn(commands, base.id) ? commands[base.id] : undefined;
      const check = Object.hasOwn(checks, base.id) ? checks[base.id] : undefined;
      const allowed = this.mascotAllowed(base.id, custom);
      const mascot = allowed ? this.mascotOf(base.id, mascots) : undefined;
      const agent = {
        ...base,
        ...(listed?.length ? { commands: listed } : {}),
        ...(check ? { check } : {}),
        ...(mascot ? { mascot } : {}),
        ...(allowed ? { mascotAllowed: true as const } : {}),
      };
      const known = this.store.getAgentModels(agent.id);
      const modelsError = this.discoveryErrors.get(agent.id);
      if (!known) return modelsError ? { ...agent, modelsError } : agent;
      const defaultModel = this.defaultModelFrom(agent.id, known);
      return {
        ...agent,
        models: known.models,
        ...(known.updatedAt !== undefined ? { modelsAt: known.updatedAt } : {}),
        ...(defaultModel ? { defaultModel } : {}),
        ...(modelsError ? { modelsError } : {}),
        // An empty list says the agent has none; a missing one, from an older cache, is unknown.
        ...(known.settings ? { settings: known.settings } : {}),
        ...(known.modelSettings ? { modelSettings: known.modelSettings } : {}),
        ...(known.modelSettingsAt ? { modelSettingsAt: known.modelSettingsAt } : {}),
      };
    });
  }

  revision(agentId: string): number {
    return this.revisions.get(agentId) ?? 0;
  }

  private broadcastAgents(): void {
    this.broadcast({ type: "agents", agents: this.list() });
  }

  /**
   * The model a thread starts on when none was picked: the agent's preferred one, else the one
   * it last ran. Never an orchestrator (« Orchestrator (Neon) »), which only hands work out:
   * it is the last one a coordinator left the agent on, not a choice for the work itself.
   */
  defaultModel(agentId: string): string | undefined {
    const known = this.store.getAgentModels(agentId);
    return known ? this.defaultModelFrom(agentId, known) : undefined;
  }

  private defaultModelFrom(
    agentId: string,
    known: NonNullable<ReturnType<Store["getAgentModels"]>>,
  ): string | undefined {
    const workers = known.models.filter((m) => !isOrchestrator(m.id) && !isOrchestrator(m.name));
    const preferred = this.agents.preferredModel(agentId);
    const match = preferred && workers.find((m) => preferred.test(m.name) || preferred.test(m.id));
    if (match) return match.id;
    if (!known.current) return undefined;
    if (workers.some((m) => m.id === known.current)) return known.current;
    return workers[0]?.id ?? known.current;
  }

  /** Settings known for `model`, falling back to the agent's general settings when unobserved. */
  settingsFor(agentId: string, model?: string): AgentSetting[] {
    return agentSettingsFor(
      this.store.getAgentModels(agentId),
      model ?? this.defaultModel(agentId),
    );
  }

  planning(thread: Thread): boolean {
    if (thread.pendingPlan) return true;
    const settings = this.settingsFor(thread.agentId, thread.model);
    if (settings.some((s) => s.kind === "mode")) return inPlanMode(settings, thread.settings);
    // A held thread can have a saved mode before the first discovery.
    return (thread.settings?.mode ?? thread.settings?.[LEGACY_MODE])?.toLowerCase() === "plan";
  }

  /**
   * Remembers the models and settings an agent offers, so new threads can offer them before
   * starting it. Only a fresh session tells the agent's own defaults, or that it offers no
   * model choice, which is remembered too so the UI stops asking.
   */
  learn(
    agentId: string,
    model: ModelOption | undefined,
    settings: AgentSetting[],
    fresh: boolean,
    authoritative = fresh,
    modelOnly = false,
  ): void {
    // Previous processes still own their thread settings, not the refreshed catalogue.
    if (model?.catalogRevision !== undefined && model.catalogRevision !== this.revision(agentId))
      return;
    const before = this.store.getAgentModels(agentId);
    if (!fresh && !model && (!before || !settings.length)) return;
    const keep = !fresh && before;
    const nextModels = model ? model.choices : keep ? before.models : [];
    const nextCurrent = model
      ? keep
        ? before.current
        : model.current
      : keep
        ? before.current
        : "";

    const mergeDefaults = (
      incoming: AgentSetting[],
      ...fallbacks: (AgentSetting[] | undefined)[]
    ): AgentSetting[] =>
      incoming.map((s) => {
        const saved = fallbacks
          .map((list) => list?.find((b) => b.id === s.id)?.current)
          .find((v): v is string => !!v && s.choices.some((c) => c.id === v));
        return { ...s, current: saved ?? s.current };
      });

    const activeModel = model?.current || undefined;
    const validModelIds = new Set(nextModels.map((m) => m.id));
    const now = Date.now();
    const nextModelSettings: Record<string, AgentSetting[]> = Object.create(null);
    const modelSettingsAt: Record<string, number> = Object.create(null);
    if (before?.modelSettings) {
      for (const [id, list] of Object.entries(before.modelSettings)) {
        if (!validModelIds.has(id)) continue;
        nextModelSettings[id] = list;
        const observed = before.modelSettingsAt?.[id];
        if (typeof observed === "number") modelSettingsAt[id] = observed;
      }
    }
    if (activeModel && (authoritative || !(keep && !settings.length))) {
      const prevForModel = Object.hasOwn(nextModelSettings, activeModel)
        ? nextModelSettings[activeModel]
        : undefined;
      // First authoritative observation of a model keeps its own defaults rather than borrowing
      // another model's defaults from `before.settings`.
      nextModelSettings[activeModel] =
        fresh || (authoritative && !prevForModel)
          ? settings
          : mergeDefaults(settings, prevForModel, before?.settings);
      // A refresh of a different model must never date this one. A partial update
      // with different choices invalidates the last authoritative observation.
      const last = modelSettingsAt[activeModel];
      const changed =
        JSON.stringify(prevForModel) !== JSON.stringify(nextModelSettings[activeModel]);
      if (authoritative && (changed || !last || now - last >= 60_000))
        modelSettingsAt[activeModel] = now;
      else if (!authoritative && changed) delete modelSettingsAt[activeModel];
    }

    let nextSettings: AgentSetting[];
    if (keep && !settings.length) {
      // A continued session that leaves its settings out does not take them away.
      nextSettings = before.settings ?? [];
    } else if (modelOnly && keep && before.settings?.length) {
      // A background per-model probe must not overwrite the agent's general fallback settings
      // with another model's choices; only append unseen setting ids.
      const extra = settings.filter((s) => !before.settings!.some((b) => b.id === s.id));
      nextSettings = extra.length ? [...before.settings, ...extra] : before.settings;
    } else {
      const normalized = keep ? mergeDefaults(settings, before.settings) : settings;
      // Switching to a model without reasoning effort does not wipe effort from models that have it.
      const preserved = (before?.settings ?? []).filter(
        (b) =>
          !normalized.some((s) => s.id === b.id) &&
          Object.entries(nextModelSettings).some(
            ([id, list]) => id !== activeModel && list.some((s) => s.id === b.id),
          ),
      );
      nextSettings = [...normalized, ...preserved];
    }

    const core = {
      models: nextModels,
      current: nextCurrent,
      settings: nextSettings,
      ...(nextModels.length > 0 || Object.keys(nextModelSettings).length > 0
        ? { modelSettings: nextModelSettings }
        : {}),
      ...(Object.keys(modelSettingsAt).length ? { modelSettingsAt } : {}),
    };
    const { updatedAt: beforeAt, ...beforeCore } = before ?? {};
    const changed = !before || JSON.stringify(beforeCore) !== JSON.stringify(core);
    // A mode/effort update may reuse old choices or contain no model selector at all.
    // Only a new session or an actual change in the list confirms its freshness.
    const listChanged = !!model && JSON.stringify(before?.models) !== JSON.stringify(nextModels);
    const confirmed = fresh || listChanged;
    const stamp = confirmed && (listChanged || beforeAt === undefined || now - beforeAt >= 60_000);
    if (changed || stamp) {
      const updatedAt = stamp ? now : beforeAt;
      this.store.setAgentModels(agentId, {
        ...core,
        ...(updatedAt !== undefined ? { updatedAt } : {}),
      });
    }
    const recovered = confirmed && this.discoveryErrors.delete(agentId);
    if (changed || stamp || recovered) this.broadcastAgents();
  }

  rememberCommands(agentId: string, commands: AgentCommand[]): void {
    const known = this.store.getSetting<Record<string, AgentCommand[]>>("agentCommands", {});
    if (JSON.stringify(known[agentId] ?? []) === JSON.stringify(commands)) return;
    this.store.setSetting("agentCommands", { ...known, [agentId]: commands });
    this.broadcastAgents();
  }

  /** Remembers whether the agent last started fine, for Connexions. */
  recordCheck(
    agentId: string,
    result: { ok: true; version: string | undefined } | { ok: false; error: unknown },
    /** A check the user asked for is always recorded, so its time moves on. */
    asked = false,
  ): void {
    // A thread starting concurrently is not the answer to an outstanding discovery.
    if (!asked && this.discoveries.has(agentId)) return;
    const checks = this.store.getSetting<Record<string, AgentCheck>>("agentChecks", {});
    const before = checks[agentId];
    const at = asked && before ? Math.max(Date.now(), before.at + 1) : Date.now();
    const check: AgentCheck = result.ok
      ? { at, ok: true, ...(result.version ? { version: result.version } : {}) }
      : {
          at,
          ok: false,
          error: describe(result.error),
          ...(needsSignIn(result.error) ? { signInNeeded: true } : {}),
        };
    // A thread starting again and again only tells something when the answer changes.
    if (!asked && before?.ok && check.ok && before.version === check.version) return;
    this.store.setSetting("agentChecks", { ...checks, [agentId]: check });
    this.broadcastAgents();
  }

  /**
   * Starts the agent briefly so the UI can list its models before the first message.
   * A failure is shown with the agent (`modelsError`) rather than thrown, so the picker can offer a retry.
   */
  discover(agentId: string, cwd?: string): Promise<void> {
    const running = this.discoveries.get(agentId);
    if (running) return running.done;
    this.agents.invalidateCache();
    if (this.discoveryErrors.delete(agentId)) this.broadcastAgents();
    let launch;
    try {
      launch = this.agents.launch(agentId);
    } catch (error) {
      // Gone from this machine since the list was sent: said with the agent, like a failure.
      this.discoveryErrors.set(agentId, describe(error));
      this.recordCheck(agentId, { ok: false, error }, true);
      return Promise.resolve();
    }
    const stop = new AbortController();
    const done = AgentSession.start({
      launch,
      // Checked from Connexions, before any project: the home folder will do.
      cwd: cwd ?? this.homeDir,
      previousSessionId: null,
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)]),
      handlers: {
        // Its commands too, so a new thread can offer them before its agent starts.
        onUpdate: (update) => {
          if (update.sessionUpdate === "available_commands_update") {
            this.rememberCommands(agentId, agentCommands(update));
          }
        },
        requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
        onExit: () => undefined,
      },
    })
      .then(async (session) => {
        try {
          if (stop.signal.aborted) return;
          this.learn(agentId, session.model, session.settings, session.fresh);
          this.revisions.set(agentId, this.revision(agentId) + 1);
          const wanted = this.defaultModel(agentId);
          if (
            !stop.signal.aborted &&
            wanted &&
            session.model &&
            wanted !== session.model.current &&
            session.model.choices.some((c) => c.id === wanted)
          ) {
            try {
              await session.setModel(wanted);
              if (stop.signal.aborted) return;
              this.learn(agentId, session.model, session.settings, false, true);
            } catch {
              // Switching during discovery is best effort; keep what the initial model reported.
            }
          }
        } finally {
          await session.close();
        }
        return session.agentVersion;
      })
      // Stop coalescing before publishing completion. A click from that broadcast
      // must start a new discovery, even if the previous process took time to close.
      .then(
        (version) => {
          this.discoveries.delete(agentId);
          if (!stop.signal.aborted) this.recordCheck(agentId, { ok: true, version }, true);
        },
        (error: unknown) => {
          this.discoveries.delete(agentId);
          if (stop.signal.aborted) return;
          this.discoveryErrors.set(agentId, describe(error));
          this.recordCheck(agentId, { ok: false, error }, true);
        },
      );
    this.discoveries.set(agentId, { done, stop });
    return done;
  }

  /** Whether `model` belongs to a multi-model agent whose per-model settings are not yet cached. */
  needsModelProbe(agentId: string, model: string): boolean {
    const known = this.store.getAgentModels(agentId);
    if (!known || known.models.length <= 1) return false;
    if (!known.models.some((m) => m.id === model)) return false;
    return !Object.hasOwn(known.modelSettings ?? {}, model);
  }

  /**
   * Why the last probe of `model` learnt nothing, while that still stands: the model is still
   * unobserved, and the failure is recent enough not to be tried again.
   */
  probeFailure(agentId: string, model: string): string | undefined {
    const key = `${agentId}\0${model}`;
    const failed = this.probeFailures.get(key);
    if (!failed) return undefined;
    if (Date.now() - failed.at > PROBE_RETRY_MS || !this.needsModelProbe(agentId, model)) {
      this.probeFailures.delete(key);
      return undefined;
    }
    return failed.why;
  }

  /**
   * Starts `agentId` briefly to switch to `model` and cache its real per-model settings before
   * opening a thread with an explicit effort level. Deduplicated per `(agentId, model)` and
   * best-effort: failures leave existing cached settings untouched.
   */
  probeModel(agentId: string, model: string, cwd?: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted || !this.needsModelProbe(agentId, model)) return Promise.resolve();
    const key = `${agentId}\0${model}`;
    let running = this.probes.get(key);
    // An agent that just refused this model refuses it again: asking costs a start each time.
    if (!running && this.probeFailure(agentId, model) !== undefined) return Promise.resolve();
    if (!running) {
      let why = "l'agent n'a pas démarré";
      let launch;
      try {
        launch = this.agents.launch(agentId);
      } catch {
        return Promise.resolve();
      }
      const stop = new AbortController();
      const done = AgentSession.start({
        catalogRevision: this.revision(agentId),
        launch,
        cwd: cwd ?? this.homeDir,
        previousSessionId: null,
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)]),
        handlers: {
          onUpdate: () => undefined,
          requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
          onExit: () => undefined,
        },
      })
        .then(async (session) => {
          const onStop = () => void session.close().catch(() => undefined);
          stop.signal.addEventListener("abort", onStop, { once: true });
          try {
            if (stop.signal.aborted) return;
            this.learn(agentId, session.model, session.settings, false, true, true);
            why = "l'agent ne propose plus ce modèle";
            if (
              !stop.signal.aborted &&
              session.model &&
              session.model.current !== model &&
              session.model.choices.some((c) => c.id === model)
            ) {
              try {
                await session.setModel(model);
                if (!stop.signal.aborted) {
                  this.learn(agentId, session.model, session.settings, false, true, true);
                }
              } catch (error) {
                // Best-effort probe; keep whatever settings are already known.
                why = describe(error);
              }
            }
          } finally {
            stop.signal.removeEventListener("abort", onStop);
            await session.close();
          }
        })
        // Catch failures from start, learn, or close so `done` never rejects unhandled.
        .catch((error) => {
          if (why === "l'agent n'a pas démarré") why = describe(error) || why;
        })
        .finally(() => {
          this.probes.delete(key);
          // A probe stopped on purpose (agent removed, server closing) failed at nothing.
          if (!stop.signal.aborted && this.needsModelProbe(agentId, model)) {
            this.probeFailures.set(key, { at: Date.now(), why });
          } else {
            this.probeFailures.delete(key);
          }
        });
      running = { done, stop };
      this.probes.set(key, running);
    }
    if (!signal) return running.done;
    return new Promise<void>((resolve) => {
      const onAbort = () => resolve();
      if (signal.aborted) {
        resolve();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      const finish = () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      };
      running.done.then(finish, finish);
    });
  }

  /** Adds an ACP agent of the user's own, started by `command` with `args`. */
  addCustomAgent(input: CustomAgentInput): string {
    const name = input.name.trim();
    if (this.agents.list().some((a) => a.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`Un agent s'appelle déjà « ${name} ».`);
    }
    const id = `custom-${randomUUID().slice(0, 8)}`;
    this.saveCustomAgents([
      ...this.customAgents(),
      { id, name, command: input.command.trim(), args: input.args },
    ]);
    return id;
  }

  /** Removes an agent the user added; its threads can then be handed to another agent. */
  removeCustomAgent(agentId: string): void {
    const agents = this.customAgents();
    if (!agents.some((a) => a.id === agentId))
      throw new Error("Cet agent n'a pas été ajouté par toi.");
    this.discoveries.get(agentId)?.stop.abort();
    const prefix = `${agentId}\0`;
    for (const [key, probe] of this.probes) {
      if (key.startsWith(prefix)) probe.stop.abort();
    }
    for (const key of this.probeFailures.keys()) {
      if (key.startsWith(prefix)) this.probeFailures.delete(key);
    }
    this.discoveryErrors.delete(agentId);
    this.revisions.delete(agentId);
    this.saveCustomAgents(agents.filter((a) => a.id !== agentId));
  }

  private customAgents(): CustomAgent[] {
    return this.store.listSetting("customAgents", isCustomAgent);
  }

  private saveCustomAgents(agents: CustomAgent[]): void {
    this.store.setSetting("customAgents", agents);
    this.agents.setCustom(agents);
    this.broadcastAgents();
  }

  /** The agent's moon: the one the user picked, none if they chose none, else its default. */
  private mascotOf(
    agentId: string,
    picked = this.store.getSetting<Record<string, Mascot | null>>("mascots", {}),
  ): Mascot | undefined {
    if (Object.hasOwn(picked, agentId)) return picked[agentId] ?? undefined;
    return Object.hasOwn(DEFAULT_MASCOTS, agentId) ? DEFAULT_MASCOTS[agentId] : undefined;
  }

  /**
   * Only Hermes has a moon, and the Hermes bots the user added (an agent of their own whose
   * command is `hermes`, a profile for instance): the other agents keep their logo.
   */
  private mascotAllowed(agentId: string, custom = this.customAgents()): boolean {
    if (agentId === "hermes") return true;
    const found = custom.find((a) => a.id === agentId);
    return (
      !!found &&
      /^hermes(?:\.(?:exe|cmd|bat|ps1))?$/i.test(found.command.trim().split(/[\\/]/).pop() ?? "")
    );
  }

  /** Gives the agent its moon, or none (`null`), on every device. */
  setMascot(agentId: string, mascot: Mascot | null): void {
    if (!this.agents.has(agentId)) throw new Error(`Agent inconnu : ${agentId}`);
    if (!this.mascotAllowed(agentId))
      throw new Error("Seuls Hermes et tes bots Hermes ont une mascotte.");
    const picked = this.store.getSetting<Record<string, Mascot | null>>("mascots", {});
    this.store.setSetting("mascots", { ...picked, [agentId]: mascot });
    this.broadcastAgents();
  }

  favorites(): Favorites {
    return this.store.recordSetting("favorites", isStrings);
  }

  toggleFavorite(agentId: string, model: string, starred: boolean): void {
    if (!this.agents.has(agentId)) throw new Error(`Agent inconnu : ${agentId}`);
    const favorites = this.favorites();
    const current = Object.hasOwn(favorites, agentId) ? (favorites[agentId] ?? []) : [];
    const next = current.filter((m) => m !== model);
    favorites[agentId] = starred ? [...next, model] : next;
    this.store.setSetting("favorites", favorites);
    // A new favorite joins the end of the wheel; one taken out leaves the order.
    const order = this.favoriteOrder().filter((r) => r.agentId !== agentId || r.model !== model);
    this.store.setSetting(
      "favoriteOrder",
      orderedFavorites(favorites, starred ? [...order, { agentId, model }] : order),
    );
    this.broadcastFavorites();
  }

  /** The favorites in the user's order, every one of them once. */
  favoriteOrder(): FavoriteRef[] {
    return orderedFavorites(
      this.favorites(),
      this.store.listSetting("favoriteOrder", isFavoriteRef),
    );
  }

  /** Puts the favorites in this order; favorites it leaves out keep their place after it. */
  reorderFavorites(order: FavoriteRef[]): void {
    this.store.setSetting("favoriteOrder", orderedFavorites(this.favorites(), order));
    this.broadcastFavorites();
  }

  private broadcastFavorites(): void {
    this.broadcast({
      type: "favorites",
      favorites: this.favorites(),
      order: this.favoriteOrder(),
    });
  }

  private rawMcpServers(): McpServerRecord[] {
    return this.store.listSetting("mcpServers", isMcpServer);
  }

  /**
   * Loads MCP secrets asynchronously and migrates any plaintext values stored in `state.sqlite`
   * by an earlier version. Never throws: decryption failures stay recorded in `mcpSecretsError()`
   * so clients still connect and Connexions can report them.
   */
  private async initMcpSecrets(): Promise<void> {
    await this.mcpSecrets.load();
    const raw = this.rawMcpServers();
    const hasPlaintext = raw.some((s) => Object.keys(extractMcpSecrets(s)).length > 0);
    if (hasPlaintext && !this.mcpSecrets.error()) {
      try {
        const stripped: McpServerRecord[] = [];
        for (const server of raw) {
          const secrets = extractMcpSecrets(server);
          if (Object.keys(secrets).length === 0) {
            stripped.push(server);
            continue;
          }
          await this.mcpSecrets.set(server.id, { ...this.mcpSecrets.get(server.id), ...secrets });
          stripped.push(stripMcpSecrets(server));
        }
        this.store.setSetting("mcpServers", stripped);
        this.migrationError = undefined;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        this.migrationError = `Impossible de migrer les secrets MCP hors de la base : ${detail}`;
        console.error("Migration des secrets MCP impossible :", error);
      }
    }
    const err = this.mcpSecretsError();
    if (err) {
      this.broadcast({ type: "mcpServers", servers: this.mcpServerInfos(), error: err });
    }
  }

  /** Public server metadata (secret names only, never touches the secret vault). */
  mcpServerInfos(): McpServerInfo[] {
    return this.rawMcpServers().map(mcpInfo);
  }

  /** Why MCP secrets could not be decrypted/migrated, if a vault error happened. */
  mcpSecretsError(): string | undefined {
    return this.mcpSecrets.error() ?? this.migrationError;
  }

  /** Enabled/disabled servers with their decrypted secret values, ready to pass to an agent. */
  async mcpServers(): Promise<McpServerRecord[]> {
    await this.ready;
    return this.rawMcpServers().map((s) => hydrateMcpSecrets(s, this.mcpSecrets.get(s.id)));
  }

  /** Registers an MCP server for the agent sessions started from now on. */
  async addMcpServer(input: McpServerInput): Promise<string> {
    const key = input.name.trim().toLowerCase();
    if (key === RESERVED_MCP_NAME) {
      throw new Error(`Le nom « ${RESERVED_MCP_NAME} » est réservé à MoonAgentic.`);
    }
    await this.ready;
    if (this.rawMcpServers().some((s) => s.name.trim().toLowerCase() === key)) {
      throw new Error(`Un serveur MCP s'appelle déjà « ${input.name} ».`);
    }
    const id = randomUUID();
    const { projectIds, allRoles, ...server } = input;
    const record: McpServerRecord = {
      ...server,
      id,
      enabled: true,
      ...(projectIds ? { projectIds: this.knownProjects(projectIds) } : {}),
      ...(allRoles ? { allRoles: true } : {}),
    };
    const secrets = extractMcpSecrets(record);
    if (Object.keys(secrets).length) await this.mcpSecrets.set(id, secrets);
    this.updateMcpServers((servers) => [...servers, stripMcpSecrets(record)]);
    return id;
  }

  setMcpEnabled(id: string, enabled: boolean): void {
    if (!this.rawMcpServers().some((s) => s.id === id)) return;
    this.updateMcpServers((servers) => servers.map((s) => (s.id === id ? { ...s, enabled } : s)));
  }

  /**
   * Says which projects get the server (`null` for every project, but `exceptProjectIds`),
   * and which roles.
   */
  setMcpScope(
    id: string,
    projectIds: string[] | null,
    allRoles: boolean,
    exceptProjectIds?: string[],
  ): void {
    if (!this.rawMcpServers().some((s) => s.id === id)) return;
    const except = !projectIds && exceptProjectIds ? this.knownProjects(exceptProjectIds) : [];
    this.updateMcpServers((servers) =>
      servers.map((s) => {
        if (s.id !== id) return s;
        const { projectIds: _projects, exceptProjectIds: _except, allRoles: _roles, ...rest } = s;
        return {
          ...rest,
          ...(projectIds ? { projectIds: this.knownProjects(projectIds) } : {}),
          ...(except.length ? { exceptProjectIds: except } : {}),
          ...(allRoles ? { allRoles: true } : {}),
        };
      }),
    );
  }

  /** Apply both axes at once. No temporary broader policy between two broadcasts. */
  applyMcpScope(message: Extract<ClientMessage, { type: "mcp.applyScope" }>) {
    const current = this.mcpServerInfos().find((s) => s.id === message.id);
    if (!current || mcpPolicyKey(current) !== message.expected)
      throw new Error("La portée a changé. Vérifie la matrice à nouveau.");
    const projects = message.projectIds === null ? null : this.knownProjects(message.projectIds);
    const exceptions =
      message.projectIds === null ? this.knownProjects(message.exceptProjectIds ?? []) : [];
    if (
      (projects?.length ?? 0) !== (message.projectIds?.length ?? 0) ||
      exceptions.length !== (message.exceptProjectIds?.length ?? 0)
    )
      throw new Error("Liste des projets périmée ou invalide.");
    this.updateMcpServers((servers) =>
      servers.map((s) => {
        if (s.id !== message.id) return s;
        const { projectIds: _p, exceptProjectIds: _e, allRoles: _r, agentIds: _a, ...base } = s;
        return {
          ...base,
          ...(projects ? { projectIds: projects } : {}),
          ...(exceptions.length ? { exceptProjectIds: exceptions } : {}),
          ...(message.allRoles ? { allRoles: true } : {}),
          ...(message.agentIds ? { agentIds: [...new Set(message.agentIds)] } : {}),
        };
      }),
    );
  }
  /** Says which agents get the server: `null` for every agent. */
  setMcpAgents(id: string, agentIds: string[] | null): void {
    if (!this.rawMcpServers().some((s) => s.id === id)) return;
    this.updateMcpServers((servers) =>
      servers.map((s) => {
        if (s.id !== id) return s;
        const { agentIds: _agents, ...rest } = s;
        return { ...rest, ...(agentIds ? { agentIds: [...new Set(agentIds)] } : {}) };
      }),
    );
  }

  /**
   * A project is gone: the servers that were for it are no longer. One that was for it
   * alone is left for no project, never widened to all of them.
   */
  projectRemoved(projectId: string): void {
    const named = (s: McpServerRecord) =>
      !!s.projectIds?.includes(projectId) || !!s.exceptProjectIds?.includes(projectId);
    if (!this.rawMcpServers().some(named)) return;
    this.updateMcpServers((servers) =>
      servers.map((s) => {
        if (s.projectIds) return { ...s, projectIds: s.projectIds.filter((p) => p !== projectId) };
        const { exceptProjectIds: except, ...rest } = s;
        const left = except?.filter((p) => p !== projectId) ?? [];
        return left.length ? { ...rest, exceptProjectIds: left } : rest;
      }),
    );
  }

  private knownProjects(projectIds: string[]): string[] {
    return [...new Set(projectIds)].filter((id) => this.store.getProject(id));
  }

  async removeMcpServer(id: string): Promise<void> {
    if (!this.rawMcpServers().some((s) => s.id === id)) return;
    await this.ready;
    this.updateMcpServers((servers) => servers.filter((s) => s.id !== id));
    const empty = this.rawMcpServers().length === 0;
    const cleanup = empty ? this.mcpSecrets.clear() : this.mcpSecrets.delete(id);
    await cleanup.catch((error: unknown) => {
      console.error("Suppression du secret MCP impossible :", error);
    });
    if (empty && !this.mcpSecrets.error()) this.migrationError = undefined;
    const err = this.mcpSecretsError();
    if (!err) this.broadcast({ type: "mcpServers", servers: this.mcpServerInfos() });
  }

  private updateMcpServers(change: (servers: McpServerRecord[]) => McpServerRecord[]): void {
    const servers = change(this.rawMcpServers());
    this.store.setSetting("mcpServers", servers);
    const err = this.mcpSecretsError();
    this.broadcast({
      type: "mcpServers",
      servers: servers.map(mcpInfo),
      ...(err ? { error: err } : {}),
    });
  }

  /** Stops the agents started only to be checked, and resolves once they are gone. */
  async close(): Promise<void> {
    const running = [...this.discoveries.values(), ...this.probes.values()];
    for (const d of running) d.stop.abort();
    await Promise.all([
      this.ready.catch(() => undefined),
      ...running.map((d) => d.done.catch(() => undefined)),
    ]);
  }
}
