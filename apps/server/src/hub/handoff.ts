import {
  handoffRevision,
  inPlanMode,
  planModes,
  recipientRevision,
  type AgentSetting,
  type ClientMessage,
  type HandoffReceipt,
  type Thread,
} from "@moonagentic/protocol";
import { describe } from "../session.ts";
import { settingValues } from "./helpers.ts";

export type Handoff = Extract<ClientMessage, { type: "thread.handoff" }>;
type Live = { model?: string; settings: AgentSetting[] };
interface Controls {
  read(): Thread;
  name(id: string): string | undefined;
  allows(thread: Thread, agentId: string, model?: string): boolean;
  planning(thread: Thread): boolean;
  locked?(): boolean;
  switch(): Promise<void>;
  // Open or reuse a session without supplying a prompt or replaying the thread.
  open(): Promise<Live>;
  current(): Promise<Live | undefined>;
  model(model: string): Promise<void>;
  setting(key: string, value: string): Promise<void>;
}

// Re-read all earlier steps after each operation. In particular a setting can change
// the mode or model. Do not retry implicitly or treat a stored preference as a live echo.
export async function verifyHandoff(want: Handoff, ctl: Controls): Promise<HandoffReceipt> {
  const before = ctl.read();
  if (handoffRevision(before) !== want.expected)
    throw new Error("Le fil a changé. Vérifie à nouveau la destination.");
  if (
    before.queue?.length ||
    before.held ||
    before.status === "running" ||
    before.status === "waiting"
  )
    throw new Error("Attends la fin du travail et des messages en attente.");
  if (ctl.name(want.agentId) !== want.targetName)
    throw new Error("La destination a changé. Vérifie le nouvel agent.");
  if (!ctl.allows(before, want.agentId, want.model))
    throw new Error("L’agent et son vérificateur doivent rester indépendants.");
  if (before.agentId !== want.agentId && !want.confirmHistory)
    throw new Error("Confirme la transmission de l’historique à cet agent.");
  if (ctl.planning(before) && !want.planning) throw new Error("Le mode plan doit rester actif.");
  const ensureOpen = () => {
    if (ctl.locked?.()) throw new Error("Ce projet est verrouillé.");
  };
  let phase: HandoffReceipt["phase"] = "agent";
  const receipt = async (error?: string): Promise<HandoffReceipt> => {
    const live = await ctl.current();
    const t = ctl.read();
    return {
      phase,
      changed: recipientRevision(before) !== recipientRevision(t),
      agentId: t.agentId,
      model: live ? live.model : t.model,
      settings: live ? settingValues(live.settings) : t.settings,
      live: !!live,
      planning: live ? inPlanMode(live.settings, undefined) : ctl.planning(t),
      error,
    };
  };
  try {
    ensureOpen();
    if (before.agentId !== want.agentId) await ctl.switch();
    if (ctl.read().agentId !== want.agentId) throw new Error("L’agent n’a pas pris le relais.");
    phase = "model";
    const requireEcho = async () => {
      const live = await ctl.current();
      if (!live) throw new Error("Session interrompue. Réglages non confirmés.");
      return live;
    };
    const concordant = (live: Live, checkMode = true) => {
      phase = "agent";
      const t = ctl.read();
      if (t.agentId !== want.agentId || ctl.name(t.agentId) !== want.targetName)
        throw new Error("L’agent a changé.");
      phase = "model";
      if (
        (want.model && live.model !== want.model) ||
        t.model !== live.model ||
        !ctl.allows(t, t.agentId, live.model)
      )
        throw new Error("Modèle demandé non confirmé ou incompatible avec la vérification.");
      phase = "mode";
      if (checkMode && want.planning !== inPlanMode(live.settings, undefined))
        throw new Error("Mode plan non conforme.");
    };
    let live = await ctl.open();
    ensureOpen();
    if (want.model && live.model !== want.model) {
      ensureOpen();
      await ctl.model(want.model);
      live = await requireEcho();
    }
    concordant(live, false);
    if (want.planning !== inPlanMode(live.settings, undefined)) {
      const mode = planModes(live.settings);
      if (!mode) throw new Error("Cet agent ne propose pas le mode demandé.");
      ensureOpen();
      await ctl.setting(mode.setting.id, want.planning ? mode.plan : mode.normal);
      live = await requireEcho();
    }
    concordant(live);
    const applied = new Map<string, string>();
    for (const [id, value] of Object.entries(want.settings ?? {})) {
      phase = "effort";
      const choice = live.settings.find((s) => s.id === id);
      if (!choice || choice.kind !== "effort" || !choice.choices.some((c) => c.id === value))
        throw new Error(`Effort indisponible sur ce modèle (${id} · ${value}).`);
      if (choice.current !== value) {
        ensureOpen();
        await ctl.setting(id, value);
        live = await requireEcho();
      }
      concordant(live);
      phase = "effort";
      applied.set(id, value);
      for (const [key, v] of applied)
        if (
          live.settings.find((s) => s.id === key)?.current !== v ||
          ctl.read().settings?.[key] !== v
        )
          throw new Error(`Effort non confirmé (${key} · ${v}).`);
    }
    const saved = ctl.read();
    if (
      live.settings.some((s) => saved.settings?.[s.id] !== s.current) ||
      saved.pendingPlan ||
      saved.settingsApplied === false
    )
      throw new Error("Les réglages enregistrés et ceux de la session diffèrent.");
    const answer = await receipt();
    if (
      !answer.live ||
      answer.agentId !== want.agentId ||
      answer.model !== live.model ||
      answer.planning !== want.planning ||
      live.settings.some((s) => answer.settings?.[s.id] !== s.current)
    )
      throw new Error("La session a changé avant vérification.");
    return { ...answer, phase: "done" };
  } catch (error) {
    return receipt(describe(error));
  }
}
