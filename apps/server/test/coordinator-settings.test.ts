// Coordinator settings, model/effort probing, `list_agents` caching, `effort_applied` tracking,
// route setting inheritance, and model-switch preservation.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentSetting } from "@moonagentic/protocol";
import { describe, expect, it, vi } from "vitest";
import type { Hub } from "../src/hub.ts";
import { createCoordinatedEnv, soon, useCleanup, writeMockSettingsAgent } from "./helpers.ts";

const cleanup = useCleanup();

const effort = (...ids: string[]): AgentSetting => ({
  id: "effort",
  kind: "effort",
  choices: ids.map((id) => ({ id, name: id[0]!.toUpperCase() + id.slice(1) })),
  current: ids[0]!,
});

type ListedAgent = {
  id: string;
  models: string | { id: string; default?: boolean; efforts?: string | string[] }[];
};
type ShownThread = {
  id: string;
  state: string;
  model?: string;
  effort?: string;
  effort_applied?: boolean;
};
type OpenResult = {
  already_open?: boolean;
  note?: string;
  opened: ShownThread;
};

type ModelSpec = { name: string; efforts?: string[]; mode?: boolean };

const CLAUDE_LIKE: Record<string, ModelSpec> = {
  sonnet: { name: "Sonnet", efforts: ["low", "medium", "high"], mode: true },
  opus: { name: "Opus", efforts: ["low", "medium", "high", "xhigh", "max"], mode: true },
  haiku: { name: "Haiku", mode: true },
};

/** Mock ACP agent with configurable per-model effort lists, optional switch delay/failure, and event log. */
function mockProbeAgent(
  hub: Hub,
  name: string,
  models: Record<string, ModelSpec>,
  options: { switchDelayMs?: number; failSwitch?: boolean } = {},
) {
  const dir = cleanup.dir("moonagentic-probe-mock-");
  const log = path.join(dir, "log.jsonl");
  writeFileSync(log, "");
  const script = path.join(dir, "mock.mjs");
  writeFileSync(
    script,
    `import readline from "node:readline";
import fs from "node:fs";
const MODELS = ${JSON.stringify(models)};
const LOG = ${JSON.stringify(log)};
const DELAY = ${options.switchDelayMs ?? 0};
const FAIL_SWITCH = ${options.failSwitch ? "true" : "false"};
const ids = Object.keys(MODELS);
let model = ids[0], effort = null;
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const note = (o) => fs.appendFileSync(LOG, JSON.stringify(o) + "\\n");
const opts = () => {
  const spec = MODELS[model];
  const out = [{ id: "model", name: "Model", category: "model", type: "select", currentValue: model,
    options: ids.map((id) => ({ value: id, name: MODELS[id].name })) }];
  if (spec.mode) out.push({ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "agent", options: [{ value: "agent", name: "Agent" }] });
  if (spec.efforts?.length) {
    if (!effort || !spec.efforts.includes(effort)) effort = spec.efforts.includes("medium") ? "medium" : spec.efforts[0];
    out.push({ id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: effort,
      options: spec.efforts.map((v) => ({ value: v, name: cap(v) })) });
  }
  return out;
};
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "mock", version: "1.0.0" } } });
  } else if (method === "session/new") {
    note({ ev: "new", cwd: params.cwd });
    send({ id, result: { sessionId: "s" + Math.random().toString(36).slice(2), configOptions: opts() } });
  } else if (method === "session/set_config_option") {
    note({ ev: "set", id: params.configId, value: params.value });
    if (FAIL_SWITCH && params.configId === "model") return send({ id, error: { code: -32000, message: "model unavailable" } });
    const apply = () => {
      if (params.configId === "model") { model = params.value; effort = null; }
      else if (params.configId === "effort") effort = params.value;
      send({ id, result: { configOptions: opts() } });
    };
    if (params.configId === "model" && DELAY) setTimeout(apply, DELAY); else apply();
  } else if (method === "session/prompt") {
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ran:" + model + ":" + effort } } } });
    send({ id, result: { stopReason: "end_turn" } });
  }
});`,
  );
  const id = hub.addCustomAgent({ name, command: process.execPath, args: [script] });
  const events = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { ev: string; cwd?: string; id?: string; value?: string });
  return { id, events };
}

async function withSettingsMock() {
  const env = await createCoordinatedEnv({ cleanup, prefix: "moonagentic-settings-" });
  const dir = cleanup.dir("moonagentic-settings-agent-");
  const { script, setCfg } = writeMockSettingsAgent(dir);
  const agentId = env.hub.addCustomAgent({
    name: "Mock",
    command: process.execPath,
    args: [script],
  });
  await env.hub.discover(agentId);
  await env.say("/fils");
  await env.hold();
  const shownOf = async (id: string) =>
    ((await env.call<ShownThread[]>("list_threads")).result ?? []).find((t) => t.id === id)!;
  const open = async (brief: string) => {
    const opened = await env.call<OpenResult>("open_thread", {
      task_key: `t-${Math.random().toString(36).slice(2, 8)}`,
      title: "Relecture",
      brief,
      agent: agentId,
      effort: "high",
    });
    expect(opened.error).toBeUndefined();
    return opened.result!.opened.id;
  };
  const lastAnswer = (id: string) =>
    env.store.listItems(id).findLast((i) => i.kind === "agent" && "text" in i) as
      { text: string } | undefined;
  return { ...env, agentId, setCfg, shownOf, open, lastAnswer };
}

describe("effort_applied on stopped threads & settings preserved on model switch", () => {
  it("keeps effort_applied on no-op or mode-only edits, clears it on real effort/model changes until resumed", async () => {
    const { hub, store, client, shownOf, open } = await withSettingsMock();
    const tid = await open("EXIT_AFTER");
    await hub.whenIdle(tid);
    await soon(() => hub.liveAgents).toBe(1);
    expect(store.getSessionId(tid)).not.toBeNull();
    expect(await shownOf(tid)).toMatchObject({
      effort: expect.stringMatching(/^high/),
      effort_applied: true,
    });

    // Re-selecting the same model, re-selecting the same effort, or changing only mode keeps effort_applied: true.
    const model = store.getThread(tid)!.model!;
    await hub.handle(client, { type: "thread.setModel", threadId: tid, model });
    expect(store.getThread(tid)!.model).toBe(model);
    expect(await shownOf(tid)).toMatchObject({ effort_applied: true });

    await hub.handle(client, {
      type: "thread.setSetting",
      threadId: tid,
      settingId: "effort",
      value: "high",
    });
    expect(await shownOf(tid)).toMatchObject({ effort_applied: true });

    await hub.handle(client, {
      type: "thread.setSetting",
      threadId: tid,
      settingId: "mode",
      value: "plan",
    });
    expect(await shownOf(tid)).toMatchObject({
      effort: expect.stringMatching(/^high/),
      effort_applied: true,
    });

    // Changing to a different effort marks effort_applied: false; restoring then switching model also marks false until resumed.
    await hub.handle(client, {
      type: "thread.setSetting",
      threadId: tid,
      settingId: "effort",
      value: "low",
    });
    expect(await shownOf(tid)).toMatchObject({
      effort: expect.stringMatching(/^low/),
      effort_applied: false,
    });

    const other = model === "opus" ? "sonnet" : "opus";
    await hub.handle(client, {
      type: "thread.setSetting",
      threadId: tid,
      settingId: "effort",
      value: "high",
    });
    await hub.handle(client, { type: "thread.setModel", threadId: tid, model: other });
    expect(await shownOf(tid)).toMatchObject({
      effort: expect.stringMatching(/^high/),
      effort_applied: false,
    });

    await hub.handle(client, { type: "thread.send", threadId: tid, text: "reprends" });
    await hub.whenIdle(tid);
    expect(await shownOf(tid)).toMatchObject({ effort_applied: true });
  });

  it("keeps saved settings when switching model on a config-less resumed session, reports them, and applies on restart", async () => {
    const { hub, store, client, setCfg, shownOf, open, lastAnswer } = await withSettingsMock();
    const tid = await open("EXIT_AFTER");
    await hub.whenIdle(tid);
    await soon(() => hub.liveAgents).toBe(1);
    setCfg({ load: "none", restore: false });
    await hub.handle(client, { type: "thread.send", threadId: tid, text: "reprends" });
    await hub.whenIdle(tid);
    expect(store.getThread(tid)).toMatchObject({ settings: { effort: "high", mode: "default" } });

    await hub.handle(client, { type: "thread.setModel", threadId: tid, model: "opus" });
    expect(store.getThread(tid)!.model).toBe("opus");
    expect(store.getThread(tid)!.settings).toEqual({ effort: "high", mode: "default" });
    expect(await shownOf(tid)).toMatchObject({ effort: expect.stringMatching(/^high/) });

    await hub.handle(client, { type: "thread.send", threadId: tid, text: "EXIT_AFTER" });
    await hub.whenIdle(tid);
    await soon(() => hub.liveAgents).toBe(1);
    setCfg({ load: "full", restore: false });
    await hub.handle(client, { type: "thread.send", threadId: tid, text: "reprends encore" });
    await hub.whenIdle(tid);
    expect(store.getThread(tid)!.status).toBe("idle");
    expect(lastAnswer(tid)?.text).toBe("ran:opus:high:default");
  });
});

describe("list_agents against open_thread", () => {
  it("reports empty models as [], flags unobserved models until probed, ignores legacy flat settings, and avoids N+1 reads", async () => {
    const { hub, store, say, hold, call } = await createCoordinatedEnv({ cleanup });
    await say("/fils");
    await hold();

    // 1. Agent discovered with no models reports `[]`, never unknown.
    const prev = process.env.MOONAGENTIC_DEMO_MODELS;
    process.env.MOONAGENTIC_DEMO_MODELS = "none";
    try {
      await hub.discover("demo-2");
    } finally {
      if (prev === undefined) delete process.env.MOONAGENTIC_DEMO_MODELS;
      else process.env.MOONAGENTIC_DEMO_MODELS = prev;
    }
    let listed = (await call<ListedAgent[]>("list_agents")).result!;
    expect(listed.find((a) => a.id === "demo-2")!.models).toEqual([]);

    // 2. Legacy cache without `modelSettings`: unobserved model must not inherit flat agent levels.
    store.setAgentModels("demo-2", {
      models: [
        { id: "rapide", name: "Démo rapide" },
        { id: "precis", name: "Démo précis" },
      ],
      current: "rapide",
      settings: [effort("bas", "moyen", "haut")],
    });
    expect(hub.catalog.needsModelProbe("demo-2", "precis")).toBe(true);
    listed = (await call<ListedAgent[]>("list_agents")).result!;
    let models = listed.find((a) => a.id === "demo-2")!.models as Exclude<
      ListedAgent["models"],
      string
    >;
    expect(models.find((m) => m.id === "precis")!.efforts).not.toEqual([
      "Bas",
      "Moyen",
      "Haut (UltraMoon)",
    ]);

    // 3. Partial `modelSettings`: observed model lists efforts; unobserved model is probed on open_thread.
    store.setAgentModels("demo-2", {
      models: [
        { id: "rapide", name: "Démo rapide" },
        { id: "precis", name: "Démo précis" },
      ],
      current: "rapide",
      settings: [effort("bas", "moyen", "haut")],
      modelSettings: { rapide: [effort("bas", "moyen", "haut")] },
    });
    expect(hub.catalog.needsModelProbe("demo-2", "precis")).toBe(true);
    listed = (await call<ListedAgent[]>("list_agents")).result!;
    models = listed.find((a) => a.id === "demo-2")!.models as Exclude<
      ListedAgent["models"],
      string
    >;
    expect(models.find((m) => m.id === "rapide")!.efforts).toEqual([
      "Bas",
      "Moyen",
      "Haut (UltraMoon)",
    ]);
    expect(typeof models.find((m) => m.id === "precis")!.efforts).toBe("string");
    const opened = await call("open_thread", {
      task_key: "probe-ok",
      title: "Probe",
      brief: "B",
      agent: "demo-2",
      model: "precis",
      effort: "max",
    });
    expect(opened.error).toBeUndefined();
    expect(hub.catalog.needsModelProbe("demo-2", "precis")).toBe(false);
    const after = (await call<ListedAgent[]>("list_agents")).result!;
    const precis = (
      after.find((a) => a.id === "demo-2")!.models as { id: string; efforts?: string[] }[]
    ).find((m) => m.id === "precis")!;
    expect(precis.efforts).toEqual(["Bas", "Moyen", "Haut", "Max (UltraMoon)"]);

    // 4. Reads stored models once per agent regardless of model count (no N+1).
    const reads = vi.spyOn(store, "getAgentModels");
    const readsFor = async (count: number) => {
      const ids = Array.from({ length: count }, (_, i) => `m${i}`);
      store.setAgentModels("demo-2", {
        models: ids.map((id) => ({ id, name: `Modèle ${id}` })),
        current: "m0",
        settings: [effort("low", "high")],
        modelSettings: Object.fromEntries(ids.map((id) => [id, [effort("low", "medium", "high")]])),
      });
      reads.mockClear();
      const res = (await call<ListedAgent[]>("list_agents")).result!;
      expect(res.find((a) => a.id === "demo-2")!.models).toHaveLength(count);
      return reads.mock.calls.length;
    };
    await readsFor(2);
    expect(await readsFor(40)).toBe(await readsFor(2));
  });
});

describe("route settings follow the model the thread really runs on", () => {
  it.each([
    {
      label: "default model implied by coordinator keeps route effort",
      model: undefined,
      coordModel: undefined,
      expectedModel: "precis",
      keepsEffort: true,
    },
    {
      label: "default model explicitly named keeps route effort",
      model: "precis",
      coordModel: undefined,
      expectedModel: "precis",
      keepsEffort: true,
    },
    {
      label: "orchestrator model replaced by agent default keeps route effort",
      model: undefined,
      coordModel: "orchestrator-demo",
      expectedModel: "precis",
      keepsEffort: true,
    },
    {
      label: "other explicit model never inherits route effort",
      model: "rapide",
      coordModel: undefined,
      expectedModel: "rapide",
      keepsEffort: false,
    },
  ])("$label", async ({ model, coordModel, expectedModel, keepsEffort }) => {
    const { hub, store, coordinatorId, client, say, hold, call } = await createCoordinatedEnv({
      cleanup,
    });
    await say("/fils");
    await hold();
    if (coordModel) store.updateThread(coordinatorId, { model: coordModel });
    await hub.handle(client, {
      type: "coordinator.setRoute",
      kind: "relecture",
      agentId: "demo",
      settings: { effort: "bas" },
    });
    const res = await call<OpenResult>("open_thread", {
      task_key: `route-${expectedModel}`,
      title: "Relecture",
      brief: "B",
      kind: "relecture",
      agent: "demo",
      ...(model ? { model } : {}),
    });
    expect(res.error).toBeUndefined();
    const id = res.result!.opened.id;
    expect(store.getThread(id)!.model).toBe(expectedModel);
    if (keepsEffort) {
      expect(store.getThread(id)!.settings).toMatchObject({ effort: "bas" });
    } else {
      expect(store.getThread(id)!.settings?.effort).not.toBe("bas");
      await soon(() => store.getSessionId(id)).not.toBeNull();
      expect(store.getThread(id)!.settings?.effort).toBe("moyen");
    }
  });
});

describe("open_thread unobserved model probing, concurrency, cap & already_open notes", () => {
  it("deduplicates parallel probes for same or distinct subjects", async () => {
    const { hub, store, say, hold, call, projectPath } = await createCoordinatedEnv({ cleanup });
    const multi = mockProbeAgent(hub, "Mock Claude", CLAUDE_LIKE, { switchDelayMs: 250 });
    await hub.discover(multi.id);
    expect(hub.catalog.needsModelProbe(multi.id, "opus")).toBe(true);
    await say("/fils");
    await hold();
    const same = {
      task_key: "meme-sujet",
      title: "Opus",
      brief: "B",
      agent: multi.id,
      model: "opus",
      effort: "max",
    };
    const [one, two, other] = await Promise.all([
      call<OpenResult>("open_thread", same),
      call<OpenResult>("open_thread", same),
      call<OpenResult>("open_thread", {
        ...same,
        task_key: "sujet-b",
        title: "B",
        effort: "xhigh",
      }),
    ]);
    expect(one.error).toBeUndefined();
    expect(two.error).toBeUndefined();
    expect(other.error).toBeUndefined();
    expect([one, two].filter((r) => r.result?.already_open)).toHaveLength(1);
    expect(store.listThreads().filter((t) => t.taskKey === "meme-sujet")).toHaveLength(1);
    expect(store.getThread(other.result!.opened.id)).toMatchObject({
      settings: { effort: "xhigh" },
    });
    expect(multi.events().filter((e) => e.ev === "new" && e.cwd === projectPath)).toHaveLength(1);
  });

  it("re-checks coordinator turn status and permission mode after probe completes", async () => {
    const { hub, store, coordinatorId, say, hold, release, call } = await createCoordinatedEnv({
      cleanup,
    });
    const m1 = mockProbeAgent(hub, "Mock Access", CLAUDE_LIKE, { switchDelayMs: 250 });
    const m2 = mockProbeAgent(hub, "Mock Stop", CLAUDE_LIKE, { switchDelayMs: 250 });
    await hub.discover(m1.id);
    await hub.discover(m2.id);
    await say("/fils");
    hub.setPermissionMode(coordinatorId, "full");
    await hold();

    // 1. Coordinator downgraded from full to supervised during probe: opened thread uses supervised.
    const pending1 = call<OpenResult>("open_thread", {
      task_key: "acces",
      title: "Opus",
      brief: "B",
      agent: m1.id,
      model: "opus",
      effort: "max",
    });
    await new Promise((r) => setTimeout(r, 80));
    hub.setPermissionMode(coordinatorId, "supervised");
    const out1 = await pending1;
    expect(out1.error).toBeUndefined();
    expect(store.getThread(out1.result!.opened.id)!.permissionMode).toBe("supervised");

    // 2. Coordinator turn cancelled during probe: refuses and opens nothing.
    const before = store.listThreads().length;
    const pending2 = call<OpenResult>("open_thread", {
      task_key: "tard",
      title: "Opus",
      brief: "B",
      agent: m2.id,
      model: "opus",
      effort: "max",
    });
    await new Promise((r) => setTimeout(r, 80));
    await release();
    const out2 = await pending2;
    expect(out2.error).toContain("n'agit que pendant");
    expect(store.listThreads()).toHaveLength(before);
  });

  it("reports probe failure accurately and enforces the 4-thread per-turn cap across parallel probes", async () => {
    const { hub, store, say, hold, call } = await createCoordinatedEnv({ cleanup });
    const failing = mockProbeAgent(hub, "Mock Fail", CLAUDE_LIKE, { failSwitch: true });
    const multi = mockProbeAgent(hub, "Mock Cap", CLAUDE_LIKE, { switchDelayMs: 150 });
    await hub.discover(failing.id);
    await hub.discover(multi.id);
    expect(hub.catalog.list().find((a) => a.id === failing.id)!.models).toHaveLength(3);
    await say("/fils");
    await hold();

    const before = store.listThreads().length;
    const failOut = await call<OpenResult>("open_thread", {
      task_key: "sonde-ratee",
      title: "Opus",
      brief: "B",
      agent: failing.id,
      model: "opus",
      effort: "max",
    });
    expect(failOut.error).toContain("n'a pas pu vérifier les niveaux d'effort");
    expect(failOut.error).not.toContain("doit avoir démarré une fois");
    expect(store.listThreads()).toHaveLength(before);

    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        call<OpenResult>("open_thread", {
          task_key: `sujet-${i}`,
          title: `Sujet ${i}`,
          brief: "B",
          agent: multi.id,
          model: "opus",
          effort: "high",
        }),
      ),
    );
    expect(results.filter((r) => r.result?.opened)).toHaveLength(4);
    expect(results.filter((r) => r.error?.includes("déjà ouvert 4 fils"))).toHaveLength(2);
    expect(store.listThreads().filter((t) => t.taskKey?.startsWith("sujet-"))).toHaveLength(4);
  });

  it("formats already_open notes across aliases, mismatched efforts, queued threads, and exact accent-sensitive model names", async () => {
    const { hub, store, say, hold, call } = await createCoordinatedEnv({ cleanup });
    const multi = mockProbeAgent(hub, "Mock Claude", CLAUDE_LIKE);
    const accents = mockProbeAgent(hub, "Mock Accents", {
      m1: { name: "Précis", efforts: ["low", "high"] },
      m2: { name: "Precis", efforts: ["low", "high"] },
    });
    await hub.discover(multi.id);
    await hub.discover(accents.id);
    await say("/fils");
    await hold();

    // Exact model name wins before accent-folded match.
    const exact = await call<OpenResult>("open_thread", {
      task_key: "accents",
      title: "Precis",
      brief: "B",
      agent: accents.id,
      model: "Precis",
    });
    expect(exact.error).toBeUndefined();
    expect(store.getThread(exact.result!.opened.id)!.model).toBe("m2");

    // Same effort under xhigh spelling variants -> no extra note; different effort -> note naming both.
    const xh = await call<OpenResult>("open_thread", {
      task_key: "xh",
      title: "Opus",
      brief: "B",
      agent: multi.id,
      model: "opus",
      effort: "xhigh",
    });
    expect(store.getThread(xh.result!.opened.id)).toMatchObject({ settings: { effort: "xhigh" } });
    for (const again of ["xhigh", "extra-high", "Extra High", "x-high", "XHIGH", "Xhigh"]) {
      const out = await call<OpenResult>("open_thread", {
        task_key: "xh",
        title: "Opus",
        brief: "B",
        effort: again,
      });
      expect(out.result?.already_open, again).toBe(true);
      expect(out.result?.note, again).toBeUndefined();
    }
    const diff = await call<OpenResult>("open_thread", {
      task_key: "xh",
      title: "Opus",
      brief: "B",
      effort: "low",
    });
    expect(diff.result?.already_open).toBe(true);
    expect(diff.result?.note).toContain("« low »");

    // Cross-language aliases & UltraMoon mapping on demo precis.
    await call<OpenResult>("open_thread", {
      task_key: "langue",
      title: "Précis",
      brief: "B",
      agent: "demo",
      model: "precis",
      effort: "haut",
    });
    for (const again of ["haut", "Haut", "high", "HIGH", "élevé"]) {
      const out = await call<OpenResult>("open_thread", {
        task_key: "langue",
        title: "Précis",
        brief: "B",
        effort: again,
      });
      expect(out.result?.already_open, again).toBe(true);
      expect(out.result?.note, again).toBeUndefined();
    }
    const ultra = await call<OpenResult>("open_thread", {
      task_key: "langue",
      title: "Précis",
      brief: "B",
      effort: "UltraMoon",
    });
    expect(ultra.result?.note).toContain("« UltraMoon »");
  });

  it("never says a queued thread « tourne sur » an effort before its agent starts", async () => {
    const { hub, store, say, hold, call } = await createCoordinatedEnv({ cleanup });
    const multi = mockProbeAgent(hub, "Mock Queue", CLAUDE_LIKE);
    await hub.discover(multi.id);
    await say("/fils");
    await hold();
    await hub.handle({ send: () => undefined }, { type: "coordinator.setParallel", parallel: 1 });
    const running = await call<OpenResult>("open_thread", {
      task_key: "premier",
      title: "Premier",
      brief: "B",
      agent: "demo",
    });
    expect(running.error).toBeUndefined();
    const queued = await call<OpenResult>("open_thread", {
      task_key: "en-file",
      title: "En file",
      brief: "B",
      agent: multi.id,
      model: "sonnet",
      effort: "high",
    });
    expect(queued.error).toBeUndefined();
    expect(store.getThread(queued.result!.opened.id)!.held).toBeTruthy();
    expect(queued.result!.opened.effort_applied).toBe(false);
    const againQueued = await call<OpenResult>("open_thread", {
      task_key: "en-file",
      title: "En file",
      brief: "B",
      effort: "low",
    });
    expect(againQueued.result?.already_open).toBe(true);
    expect(againQueued.result?.opened.state).toBe("en file");
    expect(againQueued.result?.note).not.toContain("tourne");
    expect(againQueued.result?.note).toContain("n'a pas encore confirmé");
  });
});
