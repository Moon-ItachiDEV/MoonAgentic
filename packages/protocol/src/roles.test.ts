import { describe, expect, it } from "vitest";
import { type AgentInfo, routeFor } from "./index.ts";
import { roleBackup, roleOfThread, rolePick } from "./roles.ts";

const agent = (id: string, models: string[], available = true): AgentInfo => ({
  id,
  name: id,
  short: id.slice(0, 2),
  available,
  models: models.map((name) => ({ id: name.toLowerCase().replace(/[ .()]+/g, "-"), name })),
});

const AGENTS: AgentInfo[] = [
  agent("claude", ["Sonnet 5.5", "Opus 5", "Opus 5.5", "Fable 5.2"]),
  agent("antigravity", [
    "Orchestrator (Neon)",
    "Gemini 4 Neon",
    "Gemini 4 Hydrogen",
    "Gemini 4 Carbon",
  ]),
  agent("codex", ["GPT-6.2 Sol", "GPT-6.2 Astra"]),
];

describe("the models of each role", () => {
  it("start on the ranking of 2026-12-02, each with its backup", () => {
    const pick = (role: Parameters<typeof rolePick>[1], slot: "main" | "backup") =>
      rolePick({}, role, slot, AGENTS).choice;
    expect(pick("orchestrateur", "main")).toEqual({ agentId: "claude", model: "fable-5-2" });
    expect(pick("orchestrateur", "backup")).toEqual({ agentId: "claude", model: "opus-5-5" });
    expect(pick("builder", "main")).toEqual({ agentId: "claude", model: "opus-5-5" });
    expect(pick("builder", "backup")).toEqual({ agentId: "claude", model: "fable-5-2" });
    // Neon, never Neon's orchestrator.
    expect(pick("reviewer", "main")).toEqual({ agentId: "antigravity", model: "gemini-4-neon" });
    expect(pick("reviewer", "backup")).toEqual({ agentId: "codex", model: "gpt-6-2-astra" });
    expect(pick("recherche", "main")).toEqual({ agentId: "antigravity", model: "gemini-4-neon" });
    expect(pick("tests", "main")).toEqual({ agentId: "antigravity", model: "gemini-4-hydrogen" });
    expect(pick("tests", "backup")).toBeUndefined();
    expect(pick("redaction", "main")).toEqual({ agentId: "antigravity", model: "gemini-4-carbon" });
  });

  it("find nothing while the agents have not said their models, nor in one that cannot run", () => {
    expect(rolePick({}, "orchestrateur", "main", [agent("claude", [])]).choice).toBeUndefined();
    expect(
      rolePick({}, "orchestrateur", "main", [agent("claude", ["Fable 5.2"], false)]).choice,
    ).toBeUndefined();
  });

  it("follow what the user set, « Aucun » included, then the routes set per kind before", () => {
    const mine = { agentId: "codex", model: "gpt-6-2-sol" };
    expect(rolePick({ roles: { builder: { main: mine } } }, "builder", "main", AGENTS)).toEqual({
      choice: mine,
      byDefault: false,
    });
    expect(rolePick({ roles: { builder: { backup: null } } }, "builder", "backup", AGENTS)).toEqual(
      { choice: undefined, byDefault: false },
    );
    // A route set for « bug » before the roles stays the builder's model until changed.
    expect(rolePick({ routes: { bug: mine } }, "builder", "main", AGENTS).choice).toEqual(mine);
  });

  it("send each kind of work to its role, the project's own routes first", () => {
    const settings = { routes: {} };
    expect(routeFor(settings, "p", "relecture", AGENTS)).toEqual({
      agentId: "antigravity",
      model: "gemini-4-neon",
    });
    expect(routeFor(settings, "p", "redaction", AGENTS)?.model).toBe("gemini-4-carbon");
    expect(routeFor(settings, "p", "bug", AGENTS)?.model).toBe("opus-5-5");
    const own = { agentId: "codex", model: "gpt-6-2-sol" };
    expect(routeFor({ ...settings, projectRoutes: { p: { bug: own } } }, "p", "bug", AGENTS)).toBe(
      own,
    );
    // Without the agents' models, the general default as before.
    const general = { agentId: "claude" };
    expect(routeFor({ routes: { default: general } }, "p", "tests", [])).toBe(general);
    // Explicit « Agent du coordinateur » (null) does not fall back to the legacy general default.
    expect(
      routeFor(
        { routes: { default: general }, roles: { tests: { main: null } } },
        "p",
        "tests",
        AGENTS,
      ),
    ).toBeUndefined();
    expect(
      routeFor(
        { routes: { default: general }, roles: { builder: { main: null } } },
        "p",
        undefined,
        AGENTS,
      ),
    ).toBeUndefined();
  });

  it("give a thread the backup of the role it works in", () => {
    const settings = { routes: {} };
    expect(
      roleOfThread(settings, { kind: "coordinator", agentId: "claude", model: "x" }, AGENTS),
    ).toBe("orchestrateur");
    expect(
      roleBackup(
        settings,
        { work: "relecture", agentId: "antigravity", model: "gemini-4-neon" },
        AGENTS,
      ),
    ).toEqual({ agentId: "codex", model: "gpt-6-2-astra" });
    // A thread the user started: the role whose model it runs.
    expect(roleBackup(settings, { agentId: "claude", model: "fable-5-2" }, AGENTS)).toEqual({
      agentId: "claude",
      model: "opus-5-5",
    });
    // Already on the backup: nothing more.
    expect(
      roleBackup(settings, { work: "bug", agentId: "claude", model: "fable-5-2" }, AGENTS),
    ).toBeUndefined();
    expect(
      roleBackup(settings, { agentId: "codex", model: "gpt-6-2-sol" }, AGENTS),
    ).toBeUndefined();
  });
});
