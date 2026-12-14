import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { agentSettingsFor, type AgentSetting } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { AgentCatalog } from "../src/catalog.ts";
import type { ModelOption } from "../src/session.ts";
import { Store } from "../src/store.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

const modeSetting = (current = "default"): AgentSetting => ({
  id: "mode",
  kind: "mode",
  current,
  choices: [
    { id: "default", name: "Par défaut" },
    { id: "plan", name: "Plan" },
  ],
});

const effortSetting = (current = "medium", choices = ["low", "medium", "high"]): AgentSetting => ({
  id: "thought_level",
  kind: "effort",
  current,
  choices: choices.map((id) => ({ id, name: id })),
});

function setupCatalog() {
  const dir = cleanup.dir("moonagentic-catalog-");
  const store = new Store(path.join(dir, "state.sqlite"));
  const agents = new Agents({ demo: true });
  const catalog = new AgentCatalog(store, agents, () => undefined, dir);
  cleanup.first(async () => {
    await catalog.close();
    store.close();
  });
  return { dir, store, agents, catalog };
}

/** Writes a lightweight NDJSON ACP mock agent with per-model configOptions. */
function writeMockAgent(
  dir: string,
  file: string,
  spec: {
    info: { name: string; version: string };
    initial: string;
    models: { value: string; name: string }[];
    perModel: Record<string, unknown[]>;
    startsFile?: string;
  },
) {
  const script = path.join(dir, file);
  writeFileSync(
    script,
    `import { appendFileSync } from "node:fs";
import readline from "node:readline";
const spec = ${JSON.stringify(spec)};
if (spec.startsFile) appendFileSync(spec.startsFile, "start\\n");
let model = spec.initial;
const opts = () => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue: model, options: spec.models },
  ...(spec.perModel[model] ?? []),
];
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: spec.info } });
  else if (method === "session/new") send({ id, result: { sessionId: "s1", configOptions: opts() } });
  else if (method === "session/set_config_option") {
    if (params.configId === "model") model = params.value;
    send({ id, result: { configOptions: opts() } });
  }
});`,
  );
  return script;
}

const sel = (
  id: string,
  name: string,
  category: string,
  currentValue: string,
  values: string[],
) => ({
  id,
  name,
  category,
  type: "select",
  currentValue,
  options: values.map((value) => ({ value, name: value[0]!.toUpperCase() + value.slice(1) })),
});

it("keeps the age of the model list when a notification only changes the settings", () => {
  const { store, catalog } = setupCatalog();
  const updatedAt = Date.now() - 7 * 3_600_000;
  store.setAgentModels("demo", { models: [{ id: "m", name: "M" }], current: "m", updatedAt });
  catalog.learn("demo", undefined, [modeSetting("plan")], false);
  expect(store.getAgentModels("demo")).toMatchObject({
    updatedAt,
    settings: [modeSetting("plan")],
  });
});

describe("agentSettingsFor", () => {
  it("returns model-specific settings when observed, even when a model omits effort", () => {
    const mode = modeSetting();
    const effort = effortSetting();
    const agent = {
      settings: [mode, effort],
      modelSettings: { "gemini-4-neon": [mode, effort], "gemini-4-hydrogen": [mode] },
    };
    expect(agentSettingsFor(agent, "gemini-4-neon")).toEqual([mode, effort]);
    expect(agentSettingsFor(agent, "gemini-4-hydrogen")).toEqual([mode]);
    expect(agentSettingsFor(agent, "claude-opus-thinking")).toEqual([mode, effort]);
    expect(agentSettingsFor(agent, undefined)).toEqual([mode, effort]);
    expect(agentSettingsFor(undefined, "gemini-4-neon")).toEqual([]);
  });
});

describe("AgentCatalog per-model settings", () => {
  it("keeps effort for thinking models when switching to a model without effort", () => {
    const { catalog } = setupCatalog();
    const models = (current: string): ModelOption => ({
      configId: "model",
      current,
      choices: [
        { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
        { id: "gemini-4-neon", name: "Gemini 4 Neon" },
        { id: "claude-opus-thinking", name: "Claude Opus (Thinking)" },
      ],
    });
    catalog.learn("demo", models("gemini-4-neon"), [modeSetting(), effortSetting("medium")], true);
    catalog.learn("demo", models("gemini-4-hydrogen"), [modeSetting()], false);

    const listed = catalog.list().find((a) => a.id === "demo");
    expect(listed?.modelSettings?.["gemini-4-neon"]?.map((s) => s.kind)).toEqual([
      "mode",
      "effort",
    ]);
    expect(listed?.modelSettings?.["gemini-4-hydrogen"]?.map((s) => s.kind)).toEqual(["mode"]);
    expect(listed?.settings?.map((s) => s.kind)).toEqual(["mode", "effort"]);
    expect(catalog.settingsFor("demo", "gemini-4-neon").map((s) => s.kind)).toEqual([
      "mode",
      "effort",
    ]);
    expect(catalog.settingsFor("demo", "gemini-4-hydrogen").map((s) => s.kind)).toEqual(["mode"]);
    expect(catalog.settingsFor("demo", "claude-opus-thinking").map((s) => s.kind)).toEqual([
      "mode",
      "effort",
    ]);

    catalog.learn("demo", models("gemini-4-hydrogen"), [modeSetting()], true);
    expect(catalog.settingsFor("demo", "gemini-4-neon").map((s) => s.kind)).toEqual([
      "mode",
      "effort",
    ]);
    catalog.learn("demo", models("gemini-4-neon"), [modeSetting(), effortSetting("high")], false);
    expect(
      catalog.settingsFor("demo", "gemini-4-neon").find((s) => s.kind === "effort")?.current,
    ).toBe("medium");
  });

  it("never starts a thread on an orchestrator the agent was last left on", () => {
    const { catalog, store } = setupCatalog();
    const orchestrator = { id: "agy-neon-m7", name: "Orchestrator (Neon)" };
    store.setAgentModels("antigravity", {
      current: orchestrator.id,
      models: [orchestrator, { id: "gemini-4-neon", name: "Gemini 4 Neon" }],
    });
    expect(catalog.defaultModel("antigravity")).toBe("gemini-4-neon");
    store.setAgentModels("antigravity", {
      current: orchestrator.id,
      models: [orchestrator, { id: "gemini-4-carbon", name: "Gemini 4 Carbon" }],
    });
    expect(catalog.defaultModel("antigravity")).toBe("gemini-4-carbon");
    store.setAgentModels("antigravity", { current: orchestrator.id, models: [orchestrator] });
    expect(catalog.defaultModel("antigravity")).toBe(orchestrator.id);
    store.setAgentModels("antigravity", { current: "", models: [] });
    expect(catalog.defaultModel("antigravity")).toBeUndefined();
  });

  it("prunes removed models and discovers both initial and preferred models", async () => {
    const { catalog } = setupCatalog();
    await catalog.discover("demo");
    const demo = catalog.list().find((a) => a.id === "demo");
    expect(demo?.defaultModel).toBe("precis");
    expect(
      demo?.modelSettings?.rapide?.find((s) => s.kind === "effort")?.choices.map((c) => c.id),
    ).toEqual(["bas", "moyen", "haut"]);
    expect(
      demo?.modelSettings?.precis?.find((s) => s.kind === "effort")?.choices.map((c) => c.id),
    ).toEqual(["bas", "moyen", "haut", "max"]);

    catalog.learn(
      "demo",
      { configId: "model", current: "precis", choices: [{ id: "precis", name: "Démo précis" }] },
      [modeSetting(), effortSetting("moyen", ["bas", "moyen", "haut", "max"])],
      false,
    );
    expect(Object.keys(catalog.list().find((a) => a.id === "demo")?.modelSettings ?? {})).toEqual([
      "precis",
    ]);
  });

  it("records modelSettings during discover for a custom ACP agent whose models differ in effort", async () => {
    const { dir, catalog } = setupCatalog();
    const modeOpt = sel("mode", "Mode", "mode", "default", ["default"]);
    const script = writeMockAgent(dir, "mock-agy.mjs", {
      info: { name: "mock-agy", version: "1.5.0" },
      initial: "hydrogen",
      models: [
        { value: "hydrogen", name: "Hydrogen" },
        { value: "neon", name: "Neon" },
      ],
      perModel: {
        hydrogen: [modeOpt],
        neon: [
          modeOpt,
          sel("thought_level", "Thinking", "thought_level", "medium", ["low", "medium", "high"]),
        ],
      },
    });
    const id = catalog.addCustomAgent({
      name: "Mock Agy",
      command: process.execPath,
      args: [script],
    });
    await catalog.discover(id);
    expect(
      catalog
        .list()
        .find((a) => a.id === id)
        ?.modelSettings?.hydrogen?.map((s) => s.kind),
    ).toEqual(["mode"]);
  });

  it("probes unobserved models on demand, caches empty per-model settings, and deduplicates concurrent probes", async () => {
    const { dir, catalog } = setupCatalog();
    const startsFile = path.join(dir, "starts.log");
    const script = writeMockAgent(dir, "mock-three-models.mjs", {
      info: { name: "mock-three", version: "1.0.0" },
      initial: "sonnet",
      startsFile,
      models: [
        { value: "sonnet", name: "Sonnet" },
        { value: "opus", name: "Opus" },
        { value: "haiku", name: "Haiku" },
      ],
      perModel: {
        sonnet: [sel("effort", "Effort", "thought_level", "medium", ["low", "medium", "high"])],
        opus: [sel("effort", "Effort", "thought_level", "high", ["low", "medium", "high", "max"])],
        haiku: [],
      },
    });
    const id = catalog.addCustomAgent({
      name: "Mock Three",
      command: process.execPath,
      args: [script],
    });
    await catalog.discover(id);
    expect(catalog.needsModelProbe(id, "sonnet")).toBe(false);
    expect(catalog.needsModelProbe(id, "opus")).toBe(true);
    expect(catalog.needsModelProbe(id, "haiku")).toBe(true);

    const starts = () => readFileSync(startsFile, "utf8").trim().split("\n").length;
    const startsBefore = starts();
    await Promise.all([catalog.probeModel(id, "opus"), catalog.probeModel(id, "opus")]);
    expect(starts() - startsBefore).toBe(1);
    expect(catalog.needsModelProbe(id, "opus")).toBe(false);
    expect(
      catalog
        .settingsFor(id, "opus")
        .find((s) => s.kind === "effort")
        ?.choices.map((c) => c.id),
    ).toEqual(["low", "medium", "high", "max"]);
    expect(catalog.settingsFor(id, "opus").find((s) => s.kind === "effort")?.current).toBe("high");
    expect(
      catalog
        .list()
        .find((a) => a.id === id)
        ?.settings?.find((s) => s.kind === "effort")
        ?.choices.map((c) => c.id),
    ).toEqual(["low", "medium", "high"]);
    expect(catalog.defaultModel(id)).toBe("sonnet");

    await catalog.probeModel(id, "haiku");
    expect(catalog.needsModelProbe(id, "haiku")).toBe(false);
    expect(catalog.settingsFor(id, "haiku")).toEqual([]);
    expect(
      catalog
        .settingsFor(id, "sonnet")
        .find((s) => s.kind === "effort")
        ?.choices.map((c) => c.id),
    ).toEqual(["low", "medium", "high"]);

    const startsAfterHaiku = starts();
    await catalog.probeModel(id, "haiku");
    expect(starts()).toBe(startsAfterHaiku);
  });

  it("never emits unhandledRejection when probeModel fails in learn() with an AbortSignal (C1)", async () => {
    const { dir, store, catalog } = setupCatalog();
    const script = writeMockAgent(dir, "mock-fail-learn.mjs", {
      info: { name: "mock-fail", version: "1.0.0" },
      initial: "sonnet",
      models: [
        { value: "sonnet", name: "Sonnet" },
        { value: "opus", name: "Opus" },
      ],
      perModel: {
        sonnet: [sel("effort", "Effort", "thought_level", "medium", ["medium"])],
        opus: [sel("effort", "Effort", "thought_level", "max", ["medium", "max"])],
      },
    });
    const id = catalog.addCustomAgent({
      name: "Mock Fail Learn",
      command: process.execPath,
      args: [script],
    });
    await catalog.discover(id);
    const rejections: unknown[] = [];
    const onUnhandled = (reason: unknown) => void rejections.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const orig = store.setAgentModels.bind(store);
    store.setAgentModels = () => {
      throw new Error("SQLITE_FULL");
    };
    try {
      await catalog.probeModel(id, "opus", dir, new AbortController().signal);
      await new Promise((r) => setTimeout(r, 30));
      expect(rejections).toEqual([]);
    } finally {
      store.setAgentModels = orig;
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("tracks modelsAt on learn, keeps modelsError visible alongside cached models, and advances check.at after models arrive", async () => {
    const dir = cleanup.dir("moonagentic-catalog-refresh-");
    const store = new Store(path.join(dir, "state.sqlite"));
    const broadcasts: {
      agents: {
        id: string;
        models?: { id: string }[];
        modelsAt?: number;
        check?: { at: number };
      }[];
    }[] = [];
    const catalog = new AgentCatalog(
      store,
      new Agents({ demo: false }),
      (msg) => {
        if (msg.type === "agents") broadcasts.push(msg);
      },
      dir,
    );
    cleanup.first(async () => {
      await catalog.close();
      store.close();
    });
    const modelsFile = path.join(dir, "models.json");
    writeFileSync(modelsFile, JSON.stringify([{ value: "m1", name: "Model 1" }]));
    const script = path.join(dir, "refresh-agent.mjs");
    writeFileSync(
      script,
      `
import { readFileSync } from "node:fs";
import readline from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method } = JSON.parse(line);
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "mock", version: "1.0.0" } } });
  } else if (method === "session/new") {
    const options = JSON.parse(readFileSync(${JSON.stringify(modelsFile)}, "utf8"));
    send({
      id,
      result: {
        sessionId: "s1",
        configOptions: [
          { id: "model", name: "Modèle", category: "model", type: "select", currentValue: options[0].value, options },
        ],
      },
    });
  }
});
`,
    );
    const id = catalog.addCustomAgent({
      name: "Refreshable",
      command: process.execPath,
      args: [script],
    });
    await catalog.discover(id);
    const first = catalog.list().find((a) => a.id === id);
    expect(first?.models?.map((m) => m.id)).toEqual(["m1"]);
    expect(typeof first?.modelsAt).toBe("number");
    const firstCheckAt = first?.check?.at;
    expect(typeof firstCheckAt).toBe("number");

    // Simulate a new model becoming available and re-discovering.
    writeFileSync(
      modelsFile,
      JSON.stringify([
        { value: "m1", name: "Model 1" },
        { value: "gpt-6.3-astra", name: "GPT-6.3 Astra" },
      ]),
    );
    broadcasts.length = 0;
    await catalog.discover(id);
    const second = catalog.list().find((a) => a.id === id);
    expect(second?.models?.map((m) => m.id)).toEqual(["m1", "gpt-6.3-astra"]);
    expect(second!.check!.at).toBeGreaterThan(firstCheckAt!);
    // When check.at advances in the broadcast, the newly learned model is already present.
    const checkBroadcast = broadcasts.find(
      (b) => (b.agents.find((a) => a.id === id)?.check?.at ?? 0) > firstCheckAt!,
    );
    expect(checkBroadcast?.agents.find((a) => a.id === id)?.models?.map((m) => m.id)).toEqual([
      "m1",
      "gpt-6.3-astra",
    ]);

    // If a subsequent refresh fails, cached models remain usable while modelsError is surfaced.
    writeFileSync(modelsFile, "{not-json");
    await catalog.discover(id);
    const failed = catalog.list().find((a) => a.id === id);
    expect(failed?.models?.map((m) => m.id)).toEqual(["m1", "gpt-6.3-astra"]);
    expect(failed?.modelsError).toBeTruthy();
    expect(failed!.check!.at).toBeGreaterThan(second!.check!.at);
  });
});

it("dates settings by the model actually observed and never dates a sibling from the catalogue clock", () => {
  const { catalog, store } = setupCatalog();
  const choices = ["one", "two", "old"].map((id) => ({ id, name: id }));
  const option = (current: string): ModelOption => ({ configId: "model", current, choices });
  const read = () => catalog.list().find((a) => a.id === "demo")!;
  store.setAgentModels("demo", {
    current: "old",
    models: choices,
    updatedAt: 1700000000000,
    modelSettings: { old: [modeSetting()] },
  });
  expect(read().modelSettingsAt).toBeUndefined();
  catalog.learn("demo", option("one"), [modeSetting()], true);
  const first = read().modelSettingsAt?.one;
  expect(first).toBeGreaterThan(1700000000000);
  expect(read().modelSettingsAt).toEqual({ one: first });
  catalog.learn("demo", option("two"), [], false, true, true);
  expect(read().modelSettingsAt).toEqual({ one: first, two: expect.any(Number) });
  // A partial/continued session may change choices, but cannot verify them.
  catalog.learn("demo", option("one"), [effortSetting()], false);
  expect(read().modelSettingsAt).toEqual({ two: expect.any(Number) });
  catalog.learn("demo", { ...option("one"), choices: choices.slice(0, 1) }, [modeSetting()], true);
  expect(read().modelSettingsAt).toEqual({ one: expect.any(Number) });
  // A malformed or unrelated persisted date must not be presented as a check.
  store.setAgentModels("demo", {
    ...store.getAgentModels("demo")!,
    modelSettingsAt: { one: -1, two: 1234 },
  });
  expect(read().modelSettingsAt?.one).toBeUndefined();
  expect(read().modelSettingsAt?.two).toBeUndefined();
});
