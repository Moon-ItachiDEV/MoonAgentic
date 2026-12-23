// Who gets an MCP server: the threads of its projects, and a review's reviewers when said.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { mcpPolicyKey } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { Hub } from "../src/hub.ts";
import { mcpInfo, mcpServersFor, type McpServerRecord } from "../src/mcp.ts";
import { Store } from "../src/store.ts";
import { TestClient, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

const server = (name: string, more: Partial<McpServerRecord> = {}): McpServerRecord => ({
  id: name,
  name,
  enabled: true,
  transport: { type: "stdio", command: name, args: [], env: [] },
  ...more,
});
const names = (list: McpServerRecord[]) => list.map((s) => s.name);

describe("mcpServersFor", () => {
  const servers = [
    server("partout"),
    server("projet-a", { projectIds: ["a"] }),
    server("a-et-b", { projectIds: ["a", "b"], allRoles: true }),
    server("nulle-part", { projectIds: [] }),
    server("tous-les-roles", { allRoles: true }),
  ];

  it("filters servers by project, role, and agent, and formats mcpInfo", () => {
    expect(names(mcpServersFor(servers, { agentId: "claude", projectId: "a" }))).toEqual([
      "partout",
      "projet-a",
      "a-et-b",
      "tous-les-roles",
    ]);
    expect(names(mcpServersFor(servers, { agentId: "claude", projectId: "b" }))).toEqual([
      "partout",
      "a-et-b",
      "tous-les-roles",
    ]);
    expect(names(mcpServersFor(servers, { agentId: "claude", projectId: "c" }))).toEqual([
      "partout",
      "tous-les-roles",
    ]);
    expect(
      names(mcpServersFor(servers, { agentId: "claude", projectId: "a", role: "reviewer" })),
    ).toEqual(["a-et-b", "tous-les-roles"]);
    expect(
      names(mcpServersFor(servers, { agentId: "claude", projectId: "c", role: "reviewer" })),
    ).toEqual(["tous-les-roles"]);

    const perAgent = [
      server("tous"),
      server("claude-seul", { agentIds: ["claude"] }),
      server("aucun", { agentIds: [] }),
    ];
    expect(names(mcpServersFor(perAgent, { agentId: "claude", projectId: "a" }))).toEqual([
      "tous",
      "claude-seul",
    ]);
    expect(names(mcpServersFor(perAgent, { agentId: "codex", projectId: "a" }))).toEqual(["tous"]);
    expect(mcpInfo(perAgent[1]!)).toMatchObject({ agentIds: ["claude"] });
    expect(mcpInfo(perAgent[0]!)).not.toHaveProperty("agentIds");
    expect(mcpInfo(server("partout"))).not.toHaveProperty("projectIds");
    expect(mcpInfo(server("partout"))).not.toHaveProperty("allRoles");
    expect(mcpInfo(servers[2]!)).toMatchObject({ projectIds: ["a", "b"], allRoles: true });
    expect(mcpInfo(servers[3]!)).toMatchObject({ projectIds: [] });
  });
});

describe("MCP servers by project", () => {
  it("scopes servers by project, role, exclusions, and project removal without leaking secrets", async () => {
    const dir = cleanup.dir("moonagentic-mcp-scope-");
    for (const name of [".home", "a", "b"]) mkdirSync(path.join(dir, name));
    const store = new Store(":memory:");
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
    });
    const client = new TestClient();
    hub.connect(client);
    cleanup.first(async () => {
      await hub.close();
      store.close();
    });
    const a = hub.createProject("a", path.join(dir, "a"));
    const b = hub.createProject("b", path.join(dir, "b"));

    const given = async (projectId: string, role?: "reviewer") => {
      const threadId = hub.createThread({
        projectId,
        agentId: "demo",
        permissionMode: "full",
        text: "Un",
        ...(role ? { role } : {}),
      });
      const said = () => store.listItems(threadId).find((i) => i.kind === "agent");
      await expect
        .poll(() => !!said() && store.getThread(threadId)?.status !== "running", {
          timeout: 10_000,
        })
        .toBe(true);
      await hub.handle(client, { type: "thread.cancel", threadId });
      await hub.whenIdle(threadId);
      const reply = said();
      const text = reply && "text" in reply ? reply.text : "";
      return /Serveurs MCP reçus : ([^.]*)\./.exec(text)?.[1] ?? "";
    };
    const stdio = (command: string): McpServerRecord["transport"] => ({
      type: "stdio",
      command,
      args: [],
      env: [{ name: "TOKEN", value: "s3cret" }],
    });

    const allId = await hub.addMcpServer({ name: "partout", transport: stdio("x") });
    const forA = await hub.addMcpServer({
      name: "pour-a",
      transport: stdio("y"),
      projectIds: [a, "inconnu", a],
    });
    expect(hub.snapshot().mcpServers).toMatchObject([
      { name: "partout" },
      { name: "pour-a", projectIds: [a] },
    ]);
    expect(hub.snapshot().mcpServers[0]).not.toHaveProperty("projectIds");

    expect(await given(a)).toBe("partout, pour-a");
    expect(await given(b)).toBe("partout");
    expect(await given(a, "reviewer")).toBe("");
    const current = () => hub.catalog.mcpServerInfos().find((s) => s.id === allId)!;
    const initial = mcpPolicyKey(current());
    const apply = {
      type: "mcp.applyScope" as const,
      id: allId,
      expected: initial,
      requestId: "draft",
      projectIds: [a],
      agentIds: ["demo"],
      allRoles: true,
    };
    const broadcasts = () => client.messages.filter((m) => m.type === "mcpServers").length;
    const before = broadcasts();
    await hub.handle(client, apply);
    expect(broadcasts()).toBe(before + 1);
    expect(current()).toMatchObject({ projectIds: [a], agentIds: ["demo"], allRoles: true });
    await expect(
      hub.handle(client, { ...apply, requestId: "late", projectIds: [b] }),
    ).rejects.toThrow("portée a changé");
    expect(broadcasts()).toBe(before + 1);
    expect(current().projectIds).toEqual([a]);
    await hub.handle(client, {
      ...apply,
      requestId: "undo",
      expected: mcpPolicyKey(current()),
      projectIds: null,
      agentIds: null,
      allRoles: false,
    });
    expect(mcpPolicyKey(current())).toBe(initial);

    await hub.handle(client, {
      type: "mcp.setScope",
      id: forA,
      projectIds: [a, b],
      allRoles: true,
    });
    expect(client.last("mcpServers")).toMatchObject({
      servers: [{ name: "partout" }, { name: "pour-a", projectIds: [a, b], allRoles: true }],
    });
    expect(await given(b)).toBe("partout, pour-a");
    expect(await given(b, "reviewer")).toBe("pour-a");

    await hub.handle(client, { type: "mcp.setScope", id: forA, projectIds: null, allRoles: false });
    expect(hub.snapshot().mcpServers[1]).not.toHaveProperty("projectIds");
    expect(hub.snapshot().mcpServers[1]).not.toHaveProperty("allRoles");
    expect(await given(b, "reviewer")).toBe("");
    expect(JSON.stringify([hub.snapshot(), client.messages])).not.toContain("s3cret");

    // Exclusions (`exceptProjectIds`) and project removal: `pour-a` scoped solely to `a` becomes empty,
    // while `partout` excluding `a` drops the dead exclusion and stays available everywhere else.
    await hub.handle(client, { type: "mcp.setScope", id: forA, projectIds: [a], allRoles: false });
    await hub.handle(client, {
      type: "mcp.setScope",
      id: allId,
      projectIds: null,
      exceptProjectIds: [a, "inconnu"],
      allRoles: false,
    });
    expect(hub.snapshot().mcpServers[0]).toMatchObject({ exceptProjectIds: [a] });
    expect(hub.snapshot().mcpServers[0]).not.toHaveProperty("projectIds");
    expect(await given(a)).toBe("pour-a");
    expect(await given(b)).toBe("partout");

    await hub.removeProject(a);
    expect(hub.snapshot().mcpServers[0]).not.toHaveProperty("exceptProjectIds");
    expect(hub.snapshot().mcpServers[1]).toMatchObject({
      id: forA,
      name: "pour-a",
      projectIds: [],
    });
    expect(await given(b)).toBe("partout");

    await hub.handle(client, { type: "mcp.setScope", id: forA, projectIds: [b], allRoles: false });
    await hub.removeProject(b);
    expect(hub.snapshot().mcpServers[1]).toMatchObject({ id: forA, projectIds: [] });
  }, 40_000);

  it("keeps MCP tools whose names match non-secret stdio env values while still scrubbing secrets", async () => {
    const { publicTools } = await import("../src/mcp.ts");
    const server: McpServerRecord = {
      id: "m1",
      name: "fs",
      enabled: true,
      transport: {
        type: "stdio",
        command: "node",
        args: [],
        env: [
          { name: "DEBUG", value: "1" },
          { name: "MODE", value: "read" },
          { name: "ENV", value: "dev" },
          { name: "PORT", value: "80" },
          { name: "API_TOKEN", value: "s3cret" },
          { name: "CUSTOM_BLOB", value: "verylongopaquevalue123" },
        ],
      },
    };
    expect(
      publicTools(server, [
        { name: "read_file", inputs: ["path", "dev_mode"] },
        { name: "get_v1" },
        { name: "dev_server_80" },
        { name: "leak_s3cret" },
        { name: "leak_verylongopaquevalue123" },
      ]),
    ).toEqual([
      { name: "read_file", inputs: ["path", "dev_mode"] },
      { name: "get_v1" },
      { name: "dev_server_80" },
    ]);
  });

  it("blocks agentIds/allRoles changes on global MCP servers reaching a locked project and tolerates reordered agentIds", async () => {
    const dir = cleanup.dir("moon-mcp-lock-");
    const a = path.join(dir, "a");
    const b = path.join(dir, "b");
    mkdirSync(a);
    mkdirSync(b);
    const store = new Store(":memory:");
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
    });
    const client = new TestClient();
    hub.connect(client);
    cleanup.first(async () => {
      await hub.close();
      store.close();
    });
    const pa = hub.createProject("A", a);
    const pb = hub.createProject("B", b);
    const globalId = await hub.addMcpServer({
      name: "glob",
      transport: { type: "stdio", command: "x", args: [], env: [] },
    });
    const sharedId = await hub.addMcpServer({
      name: "shared",
      transport: { type: "stdio", command: "y", args: [], env: [] },
      projectIds: [pa, pb],
      agentIds: ["demo", "other"],
    });
    await hub.handle(client, { type: "lock.setPin", requestId: "pin", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "lk", projectId: pa });
    const gInfo = hub.catalog.mcpServerInfos().find((s) => s.id === globalId)!;
    const sInfo = hub.catalog.mcpServerInfos().find((s) => s.id === sharedId)!;
    await expect(
      hub.handle(client, {
        type: "mcp.applyScope",
        requestId: "g1",
        id: globalId,
        expected: mcpPolicyKey(gInfo),
        projectIds: null,
        agentIds: [],
        allRoles: false,
      }),
    ).rejects.toThrow(/verrouillé/i);
    await expect(
      hub.handle(client, {
        type: "mcp.applyScope",
        requestId: "g2",
        id: globalId,
        expected: mcpPolicyKey(gInfo),
        projectIds: null,
        agentIds: null,
        allRoles: true,
      }),
    ).rejects.toThrow(/verrouillé/i);
    // Same agentIds in a different order on a shared locked+unlocked server must succeed.
    await hub.handle(client, {
      type: "mcp.applyScope",
      requestId: "s1",
      id: sharedId,
      expected: mcpPolicyKey(sInfo),
      projectIds: [pa, pb],
      agentIds: ["other", "demo"],
      allRoles: false,
    });
  }, 40_000);
});
