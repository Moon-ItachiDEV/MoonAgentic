import type { McpServerInfo } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { mcpInProject, mcpScopeLabel, scopeOf } from "./mcp-scope.ts";
import { lockedOnly, scopeSwitched } from "./mcp-switch.ts";
import { makeProject } from "./test-helpers.ts";

const project = (id: string) => makeProject({ id, name: `Projet ${id}`, path: `/p/${id}` });
const srv = (id: string, more?: Partial<McpServerInfo>): McpServerInfo => ({
  id,
  name: id,
  enabled: true,
  transport: "stdio",
  target: id,
  secretNames: [],
  ...more,
});
const projects = [project("a"), project("b"), project("c")];

describe("MCP server scope and project switching", () => {
  it("formats scope labels, filters per project, switches exclusions/lists, and checks lockedOnly", () => {
    for (const [sc, exp] of [
      [scopeOf(srv("s")), "Tous les projets"],
      [scopeOf(srv("s", { allRoles: true })), "Tous les projets · relecteurs compris"],
      [{ projectIds: ["b"], allRoles: false }, "Projet b"],
      [{ projectIds: ["a", "c"], allRoles: true }, "Projet a, Projet c · relecteurs compris"],
      [{ projectIds: ["a", "b", "c"], allRoles: false }, "3 projets"],
      [{ projectIds: [], allRoles: false }, "Aucun projet"],
      [{ projectIds: ["parti"], allRoles: false }, "Aucun projet"],
    ] as [Parameters<typeof mcpScopeLabel>[0], string][])
      expect(mcpScopeLabel(sc, projects)).toBe(exp);

    const list = [
      srv("partout"),
      srv("pour-a", { projectIds: ["a"] }),
      srv("coupé", { enabled: false }),
      srv("nulle-part", { projectIds: [] }),
    ];
    const hit = (pid?: string) => list.filter((s) => s.enabled && mcpInProject(s, pid)).length;
    expect([hit("a"), hit("b"), hit(), mcpInProject(list[3]!, "a")]).toEqual([2, 1, 1, false]);

    // Neon's reviews of PR #192 and #193: keep all-projects semantics with exceptProjectIds.
    const cut = scopeSwitched(srv("s"), "b", false);
    expect(cut).toEqual({ projectIds: null, exceptProjectIds: ["b"] });
    const exc = srv("s", { exceptProjectIds: ["b"] });
    expect(scopeSwitched(exc, "b", true)).toEqual({ projectIds: null });
    expect(mcpScopeLabel({ ...cut, allRoles: false }, projects)).toBe("Tous sauf 1 projet");
    expect([mcpInProject(exc, "b"), mcpInProject(exc, "a")]).toEqual([false, true]);

    const some = srv("s", { projectIds: ["a"] });
    expect(scopeSwitched(some, "b", true)).toEqual({ projectIds: ["a", "b"] });
    expect(scopeSwitched(some, "a", false)).toEqual({ projectIds: [] });

    const locked = [{ ...project("a"), locked: true as const }, project("b")];
    for (const [s, exp] of [
      [srv("s", { projectIds: ["a"] }), true],
      [srv("s", { projectIds: ["a", "b"] }), false],
      [srv("s"), false],
      [srv("s", { projectIds: [] }), false],
    ] as [McpServerInfo, boolean][])
      expect(lockedOnly(s, locked)).toBe(exp);
  });
});
