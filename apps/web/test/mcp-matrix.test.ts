import { it, expect } from "vitest";
import { mcpPolicyKey } from "@moonagentic/protocol";
import {
  mcpInfo,
  mcpServersFor,
  acpMcpServers,
  publicTools,
  type McpServerRecord,
} from "../../server/src/mcp.ts";
import { matrixRows } from "../src/configuration/matrix.ts";
import { scopeSwitched } from "../src/mcp-switch.ts";

it("matches ACP on 30 policies and 240 cells including the inverse change, and never renders secret inputs", () => {
  const projects = ["p", "q"].map((id) => ({ id, name: id }));
  const agents = ["a", "b"].map((id) => ({ id, name: id, available: true }));
  let n = 0,
    cells = 0;
  const marker = "DONNEE-FACTICE-MCP";
  const auth = { name: "EXEMPLE", value: marker };
  for (const selection of [
    {},
    { projectIds: ["p"] },
    { projectIds: ["q"] },
    { projectIds: [] },
    { exceptProjectIds: ["q"] },
  ]) {
    for (const agentIds of [undefined, ["a"], ["b"]])
      for (const allRoles of [true, false]) {
        n++;
        const record: McpServerRecord = {
          id: "c" + n,
          name: "local" + n,
          enabled: true,
          ...selection,
          allRoles,
          agentIds,
          transport:
            n % 2
              ? { type: "stdio", command: "inactif", args: [marker], env: [auth] }
              : { type: "http", url: "https://example.invalid/" + marker, headers: [auth] },
        };
        const info = mcpInfo(record);
        const scope = scopeSwitched(
          info,
          "p",
          (!info.projectIds?.includes("p") && !!info.projectIds) ||
            !!info.exceptProjectIds?.includes("p"),
        );
        const switched = {
          ...record,
          projectIds: scope.projectIds ?? undefined,
          exceptProjectIds: scope.exceptProjectIds,
        };
        const rows = matrixRows(info, mcpInfo(switched), projects, agents);
        const previous = matrixRows(mcpInfo(switched), info, projects, agents);
        const disabled = matrixRows(info, { ...info, enabled: false }, projects, agents);
        expect(rows).toHaveLength(8);
        expect(
          JSON.stringify([
            info,
            mcpPolicyKey(info),
            rows,
            publicTools(record, [
              { name: "search", description: marker, inputs: ["name", marker] },
              { name: marker },
            ]),
          ]),
        ).not.toContain(marker);
        for (const [i, row] of rows.entries()) {
          const actual = (s: McpServerRecord) =>
            acpMcpServers(
              mcpServersFor([s], {
                projectId: row.project,
                agentId: row.agent,
                ...(row.review ? { role: "reviewer" as const } : {}),
              }),
              { http: true },
            ).length === 1;
          expect(row.prev.allowed).toBe(actual(record));
          expect(row.next.allowed).toBe(actual(switched));
          expect(row.change + previous[i]!.change).toBe(0);
          expect(disabled[i]?.next.allowed).toBe(false);
          cells++;
        }
      }
  }
  expect({ n, cells }).toEqual({ n: 30, cells: 240 });
});
it("omits locked projects even if all projects are selected", () => {
  const info = {
    id: "a",
    name: "a",
    enabled: true,
    transport: "stdio" as const,
    target: "",
    secretNames: [],
  };
  expect(
    matrixRows(
      info,
      info,
      [{ id: "p", name: "p", locked: true }],
      [{ id: "a", name: "A", available: true }],
    ),
  ).toEqual([]);
});

it("keeps the value of an authorization header out of tool metadata even without its scheme", () => {
  const header = "VALEUR-EXEMPLE";
  const record: McpServerRecord = {
    id: "httptest",
    enabled: true,
    name: "Catalogue",
    transport: {
      type: "http",
      url: "https://catalogue.invalid",
      headers: [{ name: "Authorization", value: "Bearer " + header }],
    },
  };
  expect(
    publicTools(record, [
      { name: "reports", inputs: ["day", header] },
      { name: "reports-" + header },
    ]),
  ).toEqual([{ name: "reports", inputs: ["day"] }]);
});
