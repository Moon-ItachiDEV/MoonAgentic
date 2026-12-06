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
const m = (agentId: string, model: string) => ({ agentId, model });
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

describe("roles, routing, and backups", () => {
  it("picks default rankings, overrides, legacy routes, project routes, and thread backups", () => {
    const defaults: [Parameters<typeof rolePick>[1], "main" | "backup", unknown][] = [
      ["orchestrateur", "main", m("claude", "fable-5-2")],
      ["orchestrateur", "backup", m("claude", "opus-5-5")],
      ["builder", "main", m("claude", "opus-5-5")],
      ["builder", "backup", m("claude", "fable-5-2")],
      ["reviewer", "main", m("antigravity", "gemini-4-neon")],
      ["reviewer", "backup", m("codex", "gpt-6-2-astra")],
      ["recherche", "main", m("antigravity", "gemini-4-neon")],
      ["tests", "main", m("antigravity", "gemini-4-hydrogen")],
      ["tests", "backup", undefined],
      ["redaction", "main", m("antigravity", "gemini-4-carbon")],
    ];
    for (const [role, slot, exp] of defaults)
      expect(rolePick({}, role, slot, AGENTS).choice).toEqual(exp);

    const mine = m("codex", "gpt-6-2-sol");
    expect(rolePick({}, "orchestrateur", "main", [agent("claude", [])]).choice).toBeUndefined();
    expect(
      rolePick({}, "orchestrateur", "main", [agent("claude", ["Fable 5.2"], false)]).choice,
    ).toBeUndefined();
    expect(rolePick({ roles: { builder: { main: mine } } }, "builder", "main", AGENTS)).toEqual({
      choice: mine,
      byDefault: false,
    });
    expect(rolePick({ roles: { builder: { backup: null } } }, "builder", "backup", AGENTS)).toEqual(
      { choice: undefined, byDefault: false },
    );
    expect(rolePick({ routes: { bug: mine } }, "builder", "main", AGENTS).choice).toEqual(mine);

    const s = { routes: {} };
    const general = { agentId: "claude" };
    const route = (
      cfg: Parameters<typeof routeFor>[0],
      work: Parameters<typeof routeFor>[2],
      a = AGENTS,
    ) => routeFor(cfg, "p", work, a);
    expect(route(s, "relecture")).toEqual(m("antigravity", "gemini-4-neon"));
    expect(route(s, "redaction")?.model).toBe("gemini-4-carbon");
    expect(route(s, "bug")?.model).toBe("opus-5-5");
    expect(route({ ...s, projectRoutes: { p: { bug: mine } } }, "bug")).toEqual(mine);
    expect(route({ routes: { default: general } }, "tests", [])).toEqual(general);
    expect(
      route({ routes: { default: general }, roles: { tests: { main: null } } }, "tests"),
    ).toBeUndefined();
    expect(
      route({ routes: { default: general }, roles: { builder: { main: null } } }, undefined),
    ).toBeUndefined();

    const back = (t: Parameters<typeof roleBackup>[1]) => roleBackup(s, t, AGENTS);
    expect(roleOfThread(s, { kind: "coordinator", agentId: "claude", model: "x" }, AGENTS)).toBe(
      "orchestrateur",
    );
    expect(back({ work: "relecture", agentId: "antigravity", model: "gemini-4-neon" })).toEqual(
      m("codex", "gpt-6-2-astra"),
    );
    expect(back({ agentId: "claude", model: "fable-5-2" })).toEqual(m("claude", "opus-5-5"));
    expect(back({ work: "bug", agentId: "claude", model: "fable-5-2" })).toBeUndefined();
    expect(back({ agentId: "codex", model: "gpt-6-2-sol" })).toBeUndefined();
  });
});
