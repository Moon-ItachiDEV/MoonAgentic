import type { AgentInfo } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as DM from "./default-models.ts";
import { makeAgent } from "./test-helpers.ts";

const agent = (id: string, extra: Partial<AgentInfo> = {}) =>
  makeAgent({ id, name: id, short: id.slice(0, 2), ...extra });
const claude = agent("claude", { models: [{ id: "opus", name: "Opus 5.5" }] });
const agy = agent("antigravity", {
  models: [
    { id: "gemini-4-neon", name: "Gemini 4 Neon" },
    { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
    { id: "orch-neon", name: "Orchestrator (Neon)" },
  ],
});

describe("default models", () => {
  it("picks coordinator/autoCoordinator/loose defaults and skips unavailable or unknown agents", () => {
    const plain = agent("antigravity", {
      models: [{ id: "gemini-4-neon", name: "Gemini 4 Neon" }],
    });
    expect(DM.coordinatorDefault([claude, agy], { claude: ["opus"] })).toEqual({
      agentId: "antigravity",
      model: "orch-neon",
    });
    expect(DM.coordinatorDefault([claude, plain], { claude: ["opus"] })).toEqual({
      agentId: "claude",
      model: "opus",
    });

    const withFable = agent("claude", { models: [{ id: "fable-5-2", name: "Fable 5.2" }] });
    expect(DM.autoCoordinator([withFable, agy], {})).toEqual({
      pick: { agentId: "claude", model: "fable-5-2" },
      waiting: false,
    });
    expect(
      DM.autoCoordinator([withFable, agy], { roles: { orchestrateur: { main: null } } }),
    ).toEqual({ waiting: false });
    const undiscovered = agent("claude");
    expect(DM.autoCoordinator([undiscovered, agy], {}, true)).toEqual({ waiting: true });
    expect(DM.autoCoordinator([undiscovered, agy], {}, false)).toEqual({
      pick: { agentId: "antigravity", model: "orch-neon" },
      waiting: false,
    });
    const gone = agent("codex", { available: false });
    const saved = { roles: { orchestrateur: { main: { agentId: "codex", model: "astra" } } } };
    expect(DM.autoCoordinator([gone, agy], saved)).toEqual({ waiting: false });

    expect(DM.looseDefault([claude, agy])).toEqual({
      agentId: "antigravity",
      model: "gemini-4-hydrogen",
    });
    expect(DM.looseDefault([claude, { ...agy, available: false }])).toBeUndefined();
    expect(DM.looseDefault([claude, { ...agy, modelsError: "lecture impossible" }])).toEqual({
      agentId: agy.id,
      model: "gemini-4-hydrogen",
    });
    expect(
      DM.looseDefault([agent("antigravity", { modelsError: "lecture impossible" })]),
    ).toBeUndefined();
    expect(DM.findModel([agent("antigravity")], () => true)).toBeUndefined();
  });

  it("recognizes Discussions and treats home without a code project as loose mode", () => {
    const disc: [{ name: string; path?: string } | undefined, boolean][] = [
      [{ name: "Discussions" }, true],
      [{ name: "MoonAgentic" }, false],
      [{ name: "Discussions", path: "/home/a/Discussions" }, true],
      [{ name: "Discussions", path: "C:\\Users\\a\\Discussions\\" }, true],
      [{ name: "Discussions", path: "/home/a/code/forum" }, false],
      [undefined, false],
    ];
    for (const [p, exp] of disc) expect(DM.isDiscussionsProject(p)).toBe(exp);

    const loose: [Parameters<typeof DM.isLooseHome>[0], boolean][] = [
      [{ routeName: "home", loose: false, project: undefined }, true],
      [{ routeName: "home", loose: false, project: { name: "Discussions" } }, true],
      [{ routeName: "home", loose: false, project: { name: "MoonAgentic" } }, false],
      [{ routeName: "home", loose: true, project: { name: "MoonAgentic" } }, true],
      [{ routeName: "project", loose: false, project: { name: "Discussions" } }, false],
      [{ routeName: "thread", loose: true, project: { name: "Discussions" } }, false],
    ];
    for (const [arg, exp] of loose) expect(DM.isLooseHome(arg)).toBe(exp);
  });
});
