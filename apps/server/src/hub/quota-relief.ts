// Automatic quota-limit handling: fallback model takeover, waiting for reset, and periodic return.
import {
  roleBackup,
  ROLES,
  ROLE_OF_KIND,
  WORK_KINDS,
  rolePick,
  type QuotaScenario,
  spentUntil,
  type FavoriteRef,
  type Item,
  type ProjectQuotaRules,
  type Thread,
  type ThreadQuota,
} from "@moonagentic/protocol";
import { type AgentCatalog, PlanUnavailable } from "../catalog.ts";
import type { Coordinators } from "../coordinator.ts";
import {
  GIVE_UP_AFTER_MS,
  nextFallback,
  quotaStopped,
  RESET_MARGIN_MS,
  resetFromText,
  UNKNOWN_RESET_RETRY_MS,
} from "../quota-relief.ts";
import { planCarry } from "../plan-carry.ts";
import type { Quotas } from "../quotas.ts";
import type { Store } from "../store.ts";

export interface QuotaReliefHost {
  readonly store: Store;
  readonly catalog: AgentCatalog;
  readonly quotas: Quotas;
  readonly coordinators: Coordinators;
  readonly turns: Map<string, Promise<void>>;
  readonly busy: Map<string, string>;
  readonly steps: Set<Promise<unknown>>;
  readonly isClosed: () => boolean;
  isProjectPaused(projectId: string): boolean;
  quotaRules(projectId: string): ProjectQuotaRules | undefined;
  updateThread(threadId: string, patch: Parameters<Store["updateThread"]>[1]): void;
  wrote(write: () => void): boolean;
  asEnded(thread: Thread): Thread;
  lastTurn(threadId: string): Item[];
  requireLiveThread(threadId: string): Thread;
  switchAgent(
    threadId: string,
    agentId: string,
    model?: string,
    effort?: Record<string, string>,
  ): Promise<void>;
  setModel(threadId: string, model: string, effort?: { id: string; value: string }): Promise<void>;
  setSetting(threadId: string, id: string, value: string): Promise<void>;
  resumeFallback(threadId: string): void;
  cancel(threadId: string): Promise<void>;
  resumeAuto(threadId: string): void;
  reportFailure(threadId: string): void;
  storageFailed(error: unknown): boolean;
}

/**
 * Coordinates automatic model fallback and quota-reset resumption across threads
 * without keeping quota-relief state or timers inline inside `Hub`.
 */
export class QuotaRelief {
  private readonly host: QuotaReliefHost;
  readonly threads = new Set<string>();
  readonly retryAt = new Map<string, number>();
  private readonly acting = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  private tickPending = false;

  constructor(host: QuotaReliefHost) {
    this.host = host;
  }

  /** Starts periodic quota checks and indexes threads already waiting or on fallback. */
  start(everyMs: number): void {
    const later = Date.now() + UNKNOWN_RESET_RETRY_MS;
    for (const thread of this.host.store.listThreads()) {
      if (!thread.quota) continue;
      this.threads.add(thread.id);
      // With no time given, it is tried again later, not on each restart.
      const at = thread.quota.state === "wait" ? thread.quota.until : thread.quota.back;
      if (at === undefined) this.retryAt.set(thread.id, later);
    }
    if (everyMs <= 0) return;
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref();
    void this.tick();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Removes per-thread quota tracking state when a thread is deleted. */
  forget(threadId: string): void {
    this.threads.delete(threadId);
    this.retryAt.delete(threadId);
  }

  /** Clears the unknown-reset backoff when the user sends a message manually. */
  clearRetry(threadId: string): void {
    this.retryAt.delete(threadId);
  }

  /** Transfers quota tracking when an archived coordinator is replaced by a fresh thread. */
  move(oldId: string, nextId: string, hasQuota: boolean): void {
    this.threads.delete(oldId);
    const retryAt = this.retryAt.get(oldId);
    this.retryAt.delete(oldId);
    if (hasQuota) {
      this.threads.add(nextId);
      if (retryAt !== undefined) this.retryAt.set(nextId, retryAt);
    }
  }

  /** The words a model goes by, for the quota windows: its id and the name its agent gives. */
  modelNames(agentId: string, model: string): (string | undefined)[] {
    const name = this.host.store.getAgentModels(agentId)?.models.find((c) => c.id === model)?.name;
    return [model, name];
  }

  /** When the figures, or else the agent's own words, say this model's quota is back. */
  private quotaBackAt(ref: FavoriteRef, said: string, now = Date.now()): number | undefined {
    const left = spentUntil(
      this.host.quotas.get(ref.agentId),
      this.modelNames(ref.agentId, ref.model),
      now,
    );
    return (left && left.until) || resetFromText(said, now);
  }

  setThreadQuota(threadId: string, quota: ThreadQuota | null): void {
    if (!this.host.store.getThread(threadId)) return;
    this.host.updateThread(threadId, { quota });
    if (quota) this.threads.add(threadId);
    else {
      this.threads.delete(threadId);
      this.retryAt.delete(threadId);
    }
  }

  /** The user picked a model or an agent themselves: the thread is no longer on a fallback. */
  dropRelief(threadId: string): void {
    if (this.host.store.getThread(threadId)?.quota?.state === "relief") {
      this.setThreadQuota(threadId, null);
    }
  }

  /** After a turn that went through on a fallback that does not go back: just its model now. */
  settleRelief(threadId: string): void {
    const thread = this.host.store.getThread(threadId);
    const relief = thread?.quota?.state === "relief" ? thread.quota : undefined;
    if (!thread || !relief) return;
    if (relief.byRole || this.host.quotaRules(thread.projectId)?.fallback?.back) {
      // It went through: the fallbacks that ran out before may be tried again next time.
      if (relief.tried) {
        const { tried: _tried, ...kept } = relief;
        this.host.wrote(() => this.setThreadQuota(threadId, kept));
      }
      return;
    }
    this.host.wrote(() => this.setThreadQuota(threadId, null));
  }

  private fallbackOptions(thread: Thread, tried: FavoriteRef[], now: number) {
    // A thread in plan mode is never handed to an agent known to have no plan mode: plan mode
    // holds every write until the user has read the plan. One never started here is learnt
    // when the thread goes to it, and the change is refused there if it has none.
    const fromSettings = this.host.catalog.settingsFor(thread.agentId, thread.model);
    const usable = (ref: FavoriteRef) => {
      const model = ref.model || undefined;
      if (!this.host.coordinators.allowsModel(thread, ref.agentId, model)) return false;
      const targetKnown = this.host.store.getAgentModels(ref.agentId);
      if (ref.agentId === thread.agentId) {
        if (
          !model ||
          !targetKnown?.modelSettings ||
          !Object.hasOwn(targetKnown.modelSettings, model)
        )
          return true;
      }
      return (
        planCarry(
          fromSettings,
          thread.settings,
          targetKnown ? this.host.catalog.settingsFor(ref.agentId, model) : undefined,
          thread.pendingPlan,
        ).kind !== "lost"
      );
    };
    return {
      tried,
      installed: (agentId: string) =>
        !!this.host.catalog.list().find((a) => a.id === agentId && a.available),
      usable: (ref: FavoriteRef) => {
        const known = this.host.store.getAgentModels(ref.agentId);
        if (ref.model && known && !known.models.some((m) => m.id === ref.model)) return false;
        return usable(ref);
      },
      quota: (agentId: string) => this.host.quotas.get(agentId),
      names: (agentId: string, model: string) => this.modelNames(agentId, model),
      now,
    };
  }

  /** Read the same eligibility checks as onQuotaStop, with no session or quota refresh. */
  preview(projectId: string, now: number, threadId?: string, unknown = false): QuotaScenario[] {
    const rules = this.host.quotaRules(projectId);
    const agents = this.host.catalog.list();
    const settings = this.host.coordinators.coordinatorSettings();
    const resume = !!rules?.resume;
    const run = (thread: Thread, label: string): QuotaScenario => {
      const primary = { agentId: thread.agentId, model: thread.model ?? "" };
      if (thread.archived || thread.parentId || thread.role || thread.prReview)
        return {
          label,
          primary,
          choices: [],
          resume: false,
          unavailable: "Les revues, sous-tâches et discussions archivées suivent un autre circuit.",
        };
      const current = thread.quota?.state === "relief" ? thread.quota : undefined;
      const own = current?.from ?? primary;
      const backup = this.roleBackupOf(thread, own);
      const returnAt = unknown ? undefined : (current?.back ?? this.quotaBackAt(own, "", now));
      const tried = current ? [current.from, ...(current.tried ?? []), current.to] : [];
      const choices: QuotaScenario["choices"] = [];
      const candidates = [
        ...(rules?.fallback?.on ? rules.fallback.models : []).map((ref) => ({
          via: "project" as const,
          ref,
          back: !!rules?.fallback?.back,
        })),
        ...(backup?.fallback?.models ?? []).map((ref) => ({
          via: "role" as const,
          ref,
          back: true,
        })),
      ];
      let step = thread;
      let spent = primary;
      for (const { ref, via, back } of candidates) {
        const { agentId, model } = ref;
        const live = this.fallbackOptions(step, tried, now);
        const opts = unknown ? { ...live, quota: () => undefined } : live;
        const q = opts.quota(agentId);
        const window = spentUntil(q, opts.names(agentId, model), now);
        // Testing one candidate keeps skipped rows explainable and uses the exact production choice.
        const eligible = nextFallback({ fallback: { on: true, back, models: [ref] } }, spent, opts);
        const reason = eligible
          ? undefined
          : [spent, ...tried].some((x) => x.agentId === agentId && x.model === model)
            ? "Déjà essayé"
            : !opts.installed(agentId)
              ? "Agent non installé"
              : !opts.usable(ref)
                ? "Modèle indisponible ou incompatible avec les contraintes du fil"
                : "Quota épuisé";
        const losses: string[] = [];
        const source = this.host.catalog.settingsFor(step.agentId, step.model);
        const target = this.host.store.getAgentModels(agentId)
          ? this.host.catalog.settingsFor(agentId, model || undefined)
          : undefined;
        const carry = planCarry(source, step.settings, target, step.pendingPlan);
        if (carry.kind === "lost") losses.push("Mode plan indisponible");
        if (carry.kind === "unknown" || !target) losses.push("Réglages à confirmer en session");
        for (const s of source) {
          if (s.kind === "mode" && carry.kind === "carry") continue;
          const val = step.settings?.[s.id] ?? s.current;
          if (!target?.some((t) => t.kind === s.kind && t.choices.some((c) => c.id === val)))
            losses.push((s.kind === "effort" ? "Effort " : "Mode ") + val + " non confirmé");
        }
        const fromAgent = agents.find((a) => a.id === step.agentId),
          toAgent = agents.find((a) => a.id === agentId);
        const dropped = fromAgent?.commands?.filter(
          (c) => !toAgent?.commands?.some((other) => other.name === c.name),
        );
        if (dropped?.length)
          losses.push(
            "Commandes non annoncées · " +
              dropped
                .map((c) => c.name)
                .slice(0, 12)
                .join(", "),
          );
        if (agentId !== step.agentId)
          losses.push("Nouvelle session, outils et contexte à vérifier");
        const line: QuotaScenario["choices"][number] = {
          ref,
          via,
          back,
          losses,
          quota: window === undefined ? "unknown" : window ? "spent" : "available",
          extra: (q?.extras ?? []).map((x) => x.label + " · " + x.value).slice(0, 6),
        };
        if (reason) line.reason = reason;
        if (q?.readAt) line.readAt = q.readAt;
        if (window && window.until) line.reset = window.until;
        choices.push(line);
        if (eligible) {
          tried.push(spent);
          spent = ref;
          const { model: _old, settings: _settings, pendingPlan: _pending, ...rest } = step;
          step = {
            ...rest,
            agentId,
            ...(model ? { model } : {}),
            ...(carry.kind === "carry" ? { settings: carry.settings } : {}),
          };
        }
      }
      return { label, primary, choices, resume, ...(returnAt ? { returnAt } : {}) };
    };
    if (threadId) {
      const thread = this.host.store.getThread(threadId);
      if (!thread || thread.projectId !== projectId)
        throw new Error("Fil indisponible dans ce projet.");
      return [run(thread, thread.title)];
    }
    return ROLES.map((role) => {
      const choice = rolePick(settings, role, "main", agents).choice;
      if (!choice)
        return {
          label: role,
          choices: [],
          resume,
          unavailable: "Aucun modèle principal défini pour ce rôle.",
        };
      const work = WORK_KINDS.find((k) => ROLE_OF_KIND[k] === role);
      return run(
        {
          id: "",
          projectId,
          title: role,
          status: "idle",
          permissionMode: "supervised",
          createdAt: now,
          updatedAt: now,
          ...(work ? { work } : { kind: "coordinator" as const }),
          ...choice,
        },
        role,
      );
    });
  }

  /**
   * Called as a turn ends, before anything else goes on: when its quota stopped it, the
   * project's rules say what follows. A fallback with quota left takes over at once and goes
   * on; with none, the thread waits on its own model for the reset, when the project asks;
   * the user's other messages wait meanwhile. True when it took the thread's next step.
   * Reviews keep their own way of handling a failure.
   */
  onQuotaStop(threadId: string): boolean {
    const thread = this.host.store.getThread(threadId);
    if (!thread || thread.archived || thread.parentId || thread.role) return false;
    if (thread.prReview) return false;
    const ended = this.host.asEnded(thread);
    const error = ended.status === "error" ? ended.error : undefined;
    const turn = this.host.lastTurn(threadId);
    const answer = turn.some((i) => i.kind === "tool")
      ? undefined
      : turn
          .flatMap((i) => (i.kind === "agent" ? [i.text] : []))
          .join("\n")
          .trim();
    if (!quotaStopped(error, answer)) return false;
    const rules = this.host.quotaRules(thread.projectId);
    const said = [error, answer].filter(Boolean).join("\n");
    const now = Date.now();
    const spent: FavoriteRef = { agentId: thread.agentId, model: thread.model ?? "" };
    const relief = thread.quota?.state === "relief" ? thread.quota : undefined;
    // On a fallback, its own model is the one to come back to.
    const own = relief?.from ?? spent;
    const ownBack = relief ? relief.back : this.quotaBackAt(spent, said, now);
    // Every fallback that ran out since the thread left its own model: never one twice.
    const tried = relief ? [...(relief.tried ?? []), relief.to] : [];
    const options = this.fallbackOptions(thread, relief ? [relief.from, ...tried] : [], now);
    // The project's own list first, then the backup of the role the thread works in.
    const listed = nextFallback(rules, spent, options);
    const backup = listed ? undefined : this.roleBackupOf(thread, own);
    const next = listed ?? (backup && nextFallback(backup, spent, options));
    if (next) {
      const byRole = !listed;
      const wantsBack = byRole || !!rules?.fallback?.back;
      const back = wantsBack ? ownBack : undefined;
      this.runStep(threadId, () =>
        this.takeOver(threadId, own, next, back, tried, byRole, wantsBack),
      );
      return true;
    }
    if (rules?.resume) {
      this.runStep(threadId, () => this.waitForQuota(threadId, own, ownBack));
      return true;
    }
    // Nothing to do but say it: a thread left on a spent fallback goes back to its own model.
    if (relief) this.runStep(threadId, () => this.putBack(threadId, own));
    return false;
  }

  /**
   * The backup of the role a thread works in (Réglages › Préférences), as a list of one
   * fallback that goes back: undefined when its role has none, or it is the thread's own model.
   */
  roleBackupOf(thread: Thread, own: FavoriteRef): ProjectQuotaRules | undefined {
    const { model: _current, ...rest } = thread;
    const backup = roleBackup(
      this.host.coordinators.coordinatorSettings(),
      { ...rest, agentId: own.agentId, ...(own.model ? { model: own.model } : {}) },
      this.host.catalog.list(),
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
  private runStep(threadId: string, work: () => Promise<void>): void {
    if (this.acting.has(threadId)) return;
    this.acting.add(threadId);
    const step = work()
      .catch((error: unknown) => {
        if (!this.host.isClosed() && !this.host.storageFailed(error))
          console.error("Quota :", error);
        if (!this.host.isClosed() && !this.host.turns.has(threadId)) {
          try {
            if (error instanceof PlanUnavailable && this.host.store.getThread(threadId)) {
              this.host.updateThread(threadId, { status: "error", error: error.message });
            }
            const thread = this.host.store.getThread(threadId);
            const openedBy = thread?.openedBy;
            if (openedBy) {
              this.host.coordinators.drainLine(openedBy);
              if (thread.status === "error" && !thread.helper && !thread.quota) {
                this.host.reportFailure(threadId);
              }
            }
          } catch (cleanupError: unknown) {
            if (!this.host.storageFailed(cleanupError))
              console.error("Quota (nettoyage) :", cleanupError);
          }
        }
      })
      .finally(() => this.acting.delete(threadId));
    this.host.steps.add(step);
    void step.finally(() => this.host.steps.delete(step));
  }

  /** Puts the thread on a model, changing agent when it is another one's. */
  private async putOn(
    threadId: string,
    ref: FavoriteRef,
    effort?: { id: string; value: string },
  ): Promise<void> {
    const thread = this.host.requireLiveThread(threadId);
    const model = ref.model || undefined;
    if (thread.agentId !== ref.agentId) {
      await this.host.switchAgent(
        threadId,
        ref.agentId,
        model,
        effort ? { [effort.id]: effort.value } : undefined,
      );
    } else if (model && thread.model !== model) {
      await this.host.setModel(threadId, model, effort);
    } else if (effort && thread.settings?.[effort.id] !== effort.value) {
      await this.host.setSetting(threadId, effort.id, effort.value);
    }
  }

  /** Restore effort from the original model atomically, including after several fallback hops. */
  private async restoreOriginal(threadId: string, own: FavoriteRef): Promise<void> {
    const quota = this.host.requireLiveThread(threadId).quota;
    const saved = quota?.state === "relief" ? quota.originalSettings : undefined;
    const model = own.model || undefined;
    const effortSetting = saved
      ? this.host.catalog.settingsFor(own.agentId, model).find((s) => s.kind === "effort")
      : undefined;
    const value = effortSetting ? saved?.[effortSetting.id] : undefined;
    const effort =
      effortSetting && value && effortSetting.choices.some((c) => c.id === value)
        ? { id: effortSetting.id, value }
        : undefined;
    await this.putOn(threadId, own, effort);
  }

  /** The fallback takes over, and the agent goes on where the quota stopped it. */
  private async takeOver(
    threadId: string,
    own: FavoriteRef,
    to: FavoriteRef,
    back: number | undefined,
    tried: FavoriteRef[],
    byRole = false,
    wantsBack = byRole,
  ): Promise<void> {
    const before = this.host.requireLiveThread(threadId);
    const originalSettings =
      before.quota?.state === "relief" ? before.quota.originalSettings : before.settings;
    await this.putOn(threadId, to);
    // Noted even when the server stops meanwhile (it waits for this step): the note is all
    // that remembers the thread's own model, and the next start brings it back to it.
    this.setThreadQuota(threadId, {
      state: "relief",
      from: own,
      ...(originalSettings ? { originalSettings } : {}),
      to,
      since: Date.now(),
      ...(back ? { back } : {}),
      ...(tried.length ? { tried } : {}),
      ...(byRole ? { byRole: true as const } : {}),
    });
    if (wantsBack && !back) this.retryAt.set(threadId, Date.now() + UNKNOWN_RESET_RETRY_MS);
    if (this.host.isClosed()) return;
    this.host.resumeFallback(threadId);
  }

  /** The thread waits on its own model for its quota, to start again by itself. */
  private async waitForQuota(
    threadId: string,
    own: FavoriteRef,
    until: number | undefined,
  ): Promise<void> {
    await this.restoreOriginal(threadId, own);
    if (this.host.isClosed()) return;
    this.setThreadQuota(threadId, {
      state: "wait",
      agentId: own.agentId,
      ...(own.model ? { model: own.model } : {}),
      since: Date.now(),
      ...(until ? { until } : {}),
    });
    if (!until) this.retryAt.set(threadId, Date.now() + UNKNOWN_RESET_RETRY_MS);
    // Waiting frees a concurrency slot under the coordinator: start the next held thread.
    const openedBy = this.host.store.getThread(threadId)?.openedBy;
    if (openedBy) this.host.coordinators.drainLine(openedBy);
  }

  /** Back on its own model, with nothing more to do about the quota. */
  private async putBack(threadId: string, own: FavoriteRef): Promise<void> {
    await this.restoreOriginal(threadId, own);
    this.setThreadQuota(threadId, null);
  }

  /**
   * « Attendre »: the thread leaves its fallback, its turn there stopped, and waits on its own
   * model for its quota, to start again by itself.
   */
  async waitInsteadOfFallback(threadId: string): Promise<void> {
    const thread = this.host.requireLiveThread(threadId);
    const relief = thread.quota?.state === "relief" ? thread.quota : undefined;
    if (!relief) throw new Error("Ce fil n'est pas sur un modèle de secours.");
    if (this.acting.has(threadId)) throw new Error("Attends la fin du changement de modèle.");
    // Held while its turn stops: no tick puts it back meanwhile.
    this.acting.add(threadId);
    try {
      const turn = this.host.turns.get(threadId);
      if (turn) {
        await this.host.cancel(threadId);
        await turn.catch(() => undefined);
      }
      // Something else may have moved it meanwhile: a message, a model picked, a removal.
      const now = this.host.store.getThread(threadId);
      if (
        !now ||
        now.archived ||
        now.quota?.state !== "relief" ||
        this.host.turns.has(threadId) ||
        this.host.busy.has(threadId)
      ) {
        return;
      }
      await this.waitForQuota(threadId, relief.from, relief.back);
    } finally {
      this.acting.delete(threadId);
    }
  }

  /**
   * Looks at each thread that waits on a quota or runs on a fallback that goes back: once its
   * own model has quota again, the waiting one starts again and the other goes back to it.
   * The figures, when readable, have the last word on whether the quota is back.
   */
  async tick(nowArg?: number): Promise<void> {
    if (this.ticking) {
      if (nowArg === undefined) this.tickPending = true;
      return;
    }
    this.ticking = true;
    try {
      await this.runTick(nowArg);
      while (this.tickPending && !this.host.isClosed()) {
        this.tickPending = false;
        await this.runTick(undefined);
      }
    } finally {
      this.ticking = false;
      this.tickPending = false;
    }
  }

  private async runTick(nowArg?: number): Promise<void> {
    for (const threadId of Array.from(this.threads)) {
      if (this.host.isClosed()) return;
      const now = nowArg ?? Date.now();
      const thread = this.host.store.getThread(threadId);
      const quota = thread?.quota;
      if (!thread || !quota || thread.archived) {
        // Archived on its fallback, it keeps the note of its own model: taken out of the
        // archive, it goes back to it as any other.
        if (thread?.archived && quota?.state === "relief") continue;
        if (thread?.quota) this.setThreadQuota(threadId, null);
        else this.threads.delete(threadId);
        continue;
      }
      if (
        this.acting.has(threadId) ||
        this.host.turns.has(threadId) ||
        this.host.busy.has(threadId)
      ) {
        continue;
      }
      if (thread.suspension) continue;
      if (quota.state === "wait" && this.host.isProjectPaused(thread.projectId)) continue;
      if (
        quota.state === "relief" &&
        !quota.byRole &&
        !this.host.quotaRules(thread.projectId)?.fallback?.back
      ) {
        continue;
      }
      const own: FavoriteRef =
        quota.state === "wait" ? { agentId: quota.agentId, model: quota.model ?? "" } : quota.from;
      const at = quota.state === "wait" ? quota.until : quota.back;
      const due = at !== undefined ? at + RESET_MARGIN_MS : this.retryAt.get(threadId);
      if (due !== undefined && now < due) continue;
      if (now - quota.since > GIVE_UP_AFTER_MS) {
        // Waiting, it is on its own model already; on a fallback, it goes back to it, or
        // nothing would remember that model any more.
        if (quota.state === "wait") {
          this.setThreadQuota(threadId, null);
          if (thread.openedBy) this.host.coordinators.drainLine(thread.openedBy);
        } else this.runStep(threadId, () => this.putBack(threadId, own));
        continue;
      }
      // The figures may say it is not back yet, and when it will be. The thread is held
      // meanwhile, and looked at again after: the user may have moved it in between.
      this.acting.add(threadId);
      try {
        await this.host.quotas.refresh(own.agentId, RESET_MARGIN_MS).catch(() => undefined);
      } finally {
        this.acting.delete(threadId);
      }
      if (this.host.isClosed()) return;
      const after = this.host.store.getThread(threadId);
      if (
        !after ||
        after.archived ||
        after.suspension ||
        JSON.stringify(after.quota) !== JSON.stringify(quota) ||
        this.host.turns.has(threadId) ||
        this.host.busy.has(threadId) ||
        (quota.state === "wait" && this.host.isProjectPaused(after.projectId))
      ) {
        continue;
      }
      const afterNow = nowArg ?? Date.now();
      const left = spentUntil(
        this.host.quotas.get(own.agentId),
        this.modelNames(own.agentId, own.model),
        afterNow,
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
          this.retryAt.set(threadId, afterNow + UNKNOWN_RESET_RETRY_MS);
        }
        continue;
      }
      // Unknown figures and no time given: tried now, and again later if it stops again.
      if (at === undefined) this.retryAt.set(threadId, afterNow + UNKNOWN_RESET_RETRY_MS);
      if (quota.state === "wait") {
        this.setThreadQuota(threadId, null);
        try {
          this.host.resumeAuto(threadId);
        } catch (error) {
          if (!this.host.storageFailed(error)) console.error("Reprise après le quota :", error);
        }
      } else {
        this.runStep(threadId, () => this.putBack(threadId, own));
      }
    }
  }
}
