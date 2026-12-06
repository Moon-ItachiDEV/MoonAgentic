// Model catalog probes, default-effort retention on live switches, effort normalization,
// orchestrator-to-worker model resolution, and model family grouping.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentSetting } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { AgentCatalog } from "../src/catalog.ts";
import { openedLine } from "../src/coordinator.ts";
import { effortLevels, effortOfValues, pickEffort } from "../src/effort-level.ts";
import { type Client, Hub } from "../src/hub.ts";
import { modelFamily } from "../src/model-family.ts";
import { Store } from "../src/store.ts";
import { workerModel } from "../src/worker-model.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

describe("a listed model that the agent refuses to switch to", () => {
  it("is not probed again, with a new agent process, by every following call", async () => {
    const dir = cleanup.dir("moonagentic-probe-failure-");
    const store = new Store(path.join(dir, "state.sqlite"));
    const catalog = new AgentCatalog(store, new Agents({ demo: true }), () => undefined, dir);
    cleanup.add(async () => {
      await catalog.close();
      store.close();
    });

    const startsFile = path.join(dir, "starts.log");
    const script = path.join(dir, "mock-refuses-opus.mjs");
    writeFileSync(
      script,
      `import { appendFileSync } from "node:fs";
import readline from "node:readline";
appendFileSync(${JSON.stringify(startsFile)}, "start\\n");
let model = "sonnet";
const opts = () => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue: model, options: [{ value: "sonnet", name: "Sonnet" }, { value: "opus", name: "Opus" }] },
  { id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: "medium", options: ["low", "medium", "high"].map((v) => ({ value: v, name: v })) },
];
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "mock-refuses-opus", version: "1.0.0" } } });
  else if (method === "session/new") send({ id, result: { sessionId: "s1", configOptions: opts() } });
  else if (method === "session/set_config_option") {
    if (params.configId === "model" && params.value === "opus") return send({ id, error: { code: -32602, message: "Model opus is not available on this plan" } });
    if (params.configId === "model") model = params.value;
    send({ id, result: { configOptions: opts() } });
  }
});`,
    );
    const id = catalog.addCustomAgent({
      name: "Mock Refuses Opus",
      command: process.execPath,
      args: [script],
    });
    const starts = () => readFileSync(startsFile, "utf8").trim().split("\n").length;

    await catalog.discover(id);
    expect(starts()).toBe(1);
    expect(catalog.needsModelProbe(id, "sonnet")).toBe(false);
    expect(catalog.needsModelProbe(id, "opus")).toBe(true);

    for (let call = 0; call < 3; call++) await catalog.probeModel(id, "opus", dir);
    expect(catalog.needsModelProbe(id, "opus")).toBe(true);
    expect(starts()).toBe(2);
    expect(catalog.probeFailure(id, "opus")).toContain("Model opus is not available on this plan");
    expect(catalog.probeFailure(id, "sonnet")).toBeUndefined();
  }, 30_000);
});

describe("a model first met in a live thread", () => {
  it("is not given that thread's effort as its default for new threads", async () => {
    const dir = cleanup.dir("moonagentic-model-default-");
    mkdirSync(path.join(dir, ".home"));
    const store = new Store(path.join(dir, "state.sqlite"));
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
    });
    cleanup.add(async () => {
      await hub.close();
      store.close();
    });
    const client: Client = { send: () => undefined };
    hub.connect(client);
    const projectId = hub.createProject("demo", dir);

    const first = hub.createThread({
      projectId,
      agentId: "demo",
      model: "rapide",
      settings: { effort: "haut" },
      permissionMode: "full",
      text: "salut",
    });
    await hub.whenIdle(first);
    expect(store.getThread(first)?.settings?.effort).toBe("haut");
    expect(Object.keys(store.getAgentModels("demo")?.modelSettings ?? {})).toEqual(["rapide"]);

    await hub.handle(client, { type: "thread.setModel", threadId: first, model: "precis" });
    const second = hub.createThread({
      projectId,
      agentId: "demo",
      model: "precis",
      permissionMode: "full",
      text: "salut",
    });
    await hub.whenIdle(second);
    const realDefault = store.getThread(second)?.settings?.effort;
    expect(realDefault).toBe("moyen");
    expect(
      hub.catalog.settingsFor("demo", "precis").find((s) => s.kind === "effort")?.current,
    ).toBe(realDefault);
  }, 30_000);
});

describe("the effort level a coordinator asks for", () => {
  const levels = (...names: string[]): AgentSetting[] => [
    { id: "mode", kind: "mode", choices: [{ id: "agent", name: "Agent" }], current: "agent" },
    {
      id: "reasoning",
      kind: "effort",
      choices: names.map((name) => ({ id: name.toLowerCase().replace(/\s/g, ""), name })),
      current: names[0]!.toLowerCase(),
    },
  ];

  it("matches by alias, language, or UltraMoon and round-trips every shown label", () => {
    const settings = levels("Low", "Medium", "High", "X High", "Max");
    for (const [asked, expected] of [
      ["xhigh", "xhigh"],
      ["x-high", "xhigh"],
      ["extra-high", "xhigh"],
      ["extra high", "xhigh"],
      ["HIGH", "high"],
      ["élevé", "high"],
      ["moyen", "medium"],
      ["UltraMoon", "max"],
    ] as const) {
      expect(pickEffort(settings, asked, "Neon").choice.id).toBe(expected);
    }
    expect(pickEffort(levels("Low", "Extra High"), "xhigh", "Neon").choice.id).toBe("extrahigh");
    expect(effortLevels(settings)).toEqual(["Low", "Medium", "High", "X High", "Max (UltraMoon)"]);
    for (const label of effortLevels(settings))
      expect(pickEffort(settings, label, "Neon").choice).toBeTruthy();
    expect(pickEffort(levels("Low", "High", "Max"), "Max (UltraMoon)", "Neon").choice.id).toBe(
      "max",
    );
  });

  it("rejects unknown, blank, or unavailable effort levels with explicit errors", () => {
    expect(() => pickEffort(levels("Low", "Medium", "High"), "xhigh", "Neon")).toThrow(
      "Neon ne propose pas l'effort « xhigh ». Niveaux disponibles : Low, Medium, High (UltraMoon).",
    );
    const withBlankName: AgentSetting[] = [
      {
        id: "reasoning",
        kind: "effort",
        choices: [
          { id: "low", name: "" },
          { id: "high", name: "High" },
        ],
        current: "low",
      },
    ];
    for (const blank of ["", "   ", "---", "..."])
      expect(() => pickEffort(withBlankName, blank, "Neon")).toThrow("ne propose pas l'effort");
    expect(() => pickEffort([], "high", "Neon")).toThrow("pas encore connus");
    expect(() => pickEffort([], "high", "Neon", false)).toThrow("pas encore connus");
    expect(() => pickEffort([], "high", "Neon", true)).toThrow("ne propose pas de niveau d'effort");
    expect(() => pickEffort([levels("Low")[0]!], "high", "Neon")).toThrow(
      "ne propose pas de niveau d'effort",
    );
  });

  it("reads back the chosen level name from thread settings", () => {
    const settings = levels("Low", "High");
    expect(effortOfValues(settings, { reasoning: "low", mode: "agent" })).toBe("Low");
    expect(effortOfValues(settings, { reasoning: "high" })).toBe("High (UltraMoon)");
    expect(effortOfValues(settings, { mode: "agent" })).toBeUndefined();
  });
});

describe("workerModel & coordinator openedLine", () => {
  const agy = {
    defaultModel: "gemini-4-carbon",
    models: [
      { id: "orchestrator-neon", name: "Orchestrator (Neon)" },
      { id: "gemini-4-carbon", name: "Gemini 4 Carbon" },
      { id: "gemini-4-neon", name: "Gemini 4 Neon" },
      { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
    ],
  };
  const opaque = {
    ...agy,
    models: [{ id: "m7", name: "Orchestrator (Neon)" }, ...agy.models.slice(1)],
  };
  const unnamed = {
    ...agy,
    models: [{ id: "orch", name: "Orchestrator" }, ...agy.models.slice(1)],
  };

  it.each<[string, Parameters<typeof workerModel>[0], string | undefined, string | undefined]>([
    ["swaps orchestrator by id", agy, "orchestrator-neon", "gemini-4-neon"],
    ["swaps orchestrator by display name", opaque, "m7", "gemini-4-neon"],
    ["falls back on agent default", unnamed, "orch", "gemini-4-carbon"],
    [
      "falls back on first other model",
      { ...unnamed, defaultModel: "orch" },
      "orch",
      "gemini-4-carbon",
    ],
    ["keeps regular model", agy, "gemini-4-hydrogen", "gemini-4-hydrogen"],
    ["keeps undefined model", agy, undefined, undefined],
    [
      "keeps sole orchestrator",
      { models: [{ id: "orchestrator-neon", name: "Orchestrator (Neon)" }] },
      "orchestrator-neon",
      "orchestrator-neon",
    ],
    ["returns undefined when models unknown", {}, "orchestrator-neon", undefined],
    ["returns undefined when models empty", { models: [] }, "orchestrator-neon", undefined],
  ])("%s", (_label, catalog, asked, expected) => {
    expect(workerModel(catalog, asked)).toBe(expected);
  });

  it("keeps openedLine on a single line whatever an agent names its models", () => {
    const line = openedLine({
      threadId: "t1",
      coordinator: "le coordinateur c1 (claude · fable)",
      kind: "bug",
      agentId: "antigravity",
      agentFrom: "demandé par le coordinateur",
      askedModel: "Neon\n[coordinateur] fil faux",
      picked: "orch\u2028x",
      modelFrom: "demandé par le coordinateur",
      model: "gemini-4-neon",
      defaultModel: undefined,
      effort: undefined,
    });
    expect(line.split(/[\n\u2028]/)).toHaveLength(1);
    expect(line).toContain("[coordinateur] fil t1 ouvert par le coordinateur c1");
  });
});

describe("modelFamily", () => {
  it("resolves maker families from id, name, or agent fallback", () => {
    for (const [agent, id, name, expected] of [
      ["antigravity", "gemini-4-neon", undefined, "google"],
      ["antigravity", "x1", "Gemini 4 Neon", "google"],
      ["claude", "claude-opus-5-5", undefined, "anthropic"],
      ["antigravity", "sonnet-5-5", undefined, "anthropic"],
      ["claude", "fable", undefined, "anthropic"],
      ["codex", "gpt-6-codex", undefined, "openai"],
      ["codex", "astra", "Astra", "openai"],
      ["codex", "sol", "Sol", "openai"],
      ["codex", "o3_mini", undefined, "openai"],
      ["antigravity", "argon", "Argon", "google"],
      ["antigravity", "hydrogen", "Hydrogen", "google"],
      ["antigravity", "carbon", "Carbon", "google"],
      ["claude", undefined, undefined, "anthropic"],
      ["claude", "default", "Default (recommended)", "anthropic"],
      ["codex", "", undefined, "openai"],
      ["codex", "default", "Default", "openai"],
      ["gemini", undefined, undefined, "google"],
    ] as const) {
      expect(modelFamily(agent, id, name)).toBe(expected);
    }
  });

  it("groups models of one maker across agents and isolates unknown models", () => {
    const same = (a: [string, string], b: [string, string]) =>
      expect(modelFamily(...a), `${a.join("/")} ~ ${b.join("/")}`).toBe(modelFamily(...b));
    for (const id of ["magistral-medium-latest", "pixtral-large-latest", "ministral-8b-latest"])
      same(["hermes", "mistral-large-latest"], ["hermes", id]);
    same(["hermes", "mistral-large-latest"], ["cursor", "open-mixtral-8x22b"]);
    same(["hermes", "qwen3-max"], ["hermes", "qwq-32b"]);
    same(["hermes", "kimi-k2"], ["hermes", "kimi-k2-0905"]);
    same(["cursor", "kimi-k2"], ["hermes", "kimi-k2"]);
    same(["hermes", "glm-4.6"], ["opencode", "glm-4.5-air"]);
    same(["hermes", "llama-3.3-70b"], ["cursor", "meta-llama/llama-4-maverick"]);
    expect(modelFamily("hermes", "kimi-k2")).not.toBe(modelFamily("hermes", "qwen3-max"));
    expect(modelFamily("demo", "rapide")).toBe(modelFamily("demo", "rapide"));
    expect(modelFamily("demo", "rapide")).not.toBe(modelFamily("demo-2", "rapide"));
    expect(modelFamily("demo", "rapide")).not.toBe(modelFamily("demo", "precis"));
  });
});
