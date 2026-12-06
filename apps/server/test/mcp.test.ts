import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { preparePrivateDataDir } from "../src/data-dir.ts";
import { decode } from "../src/http.ts";
import { acpMcpServers, type McpServerRecord } from "../src/mcp.ts";
import {
  defaultMcpSecretStore,
  extractMcpSecrets,
  fileMcpSecretStore,
  hydrateMcpSecrets,
  stripMcpSecrets,
} from "../src/mcp-secrets.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
afterEach(() => vi.restoreAllMocks());

const servers: McpServerRecord[] = [
  {
    id: "1",
    name: "fichiers",
    enabled: true,
    transport: { type: "stdio", command: "npx", args: ["srv"], env: [{ name: "T", value: "v" }] },
  },
  {
    id: "2",
    name: "web",
    enabled: true,
    transport: {
      type: "http",
      url: "https://mcp.example.com",
      headers: [{ name: "Authorization", value: "Bearer x" }],
    },
  },
  {
    id: "3",
    name: "coupé",
    enabled: false,
    transport: { type: "http", url: "https://off.example.com", headers: [] },
  },
];

describe("acpMcpServers and decode", () => {
  it("filters enabled HTTP MCP servers by capability and validates decoded messages & secret names", () => {
    const stdio = {
      name: "fichiers",
      command: "npx",
      args: ["srv"],
      env: [{ name: "T", value: "v" }],
    };
    expect(acpMcpServers(servers, { http: true })).toEqual([
      stdio,
      {
        type: "http",
        name: "web",
        url: "https://mcp.example.com",
        headers: [{ name: "Authorization", value: "Bearer x" }],
      },
    ]);
    expect(acpMcpServers(servers, { http: false })).toEqual([stdio]);

    expect(
      decode(JSON.stringify({ type: "mcp.add", requestId: "r1", server: { name: "web" } })),
    ).toEqual({
      error: { type: "error", requestId: "r1", message: "Message invalide." },
    });
    expect(decode("{")).toEqual({ error: { type: "error", message: "Message illisible." } });

    const long = "a".repeat(200_001);
    for (const message of [
      { type: "thread.send", requestId: "r2", threadId: "t1", text: long },
      { type: "thread.create", requestId: "r2", projectId: "p", agentId: "demo", text: long },
    ]) {
      expect(decode(JSON.stringify(message))).toEqual({
        error: {
          type: "error",
          requestId: "r2",
          message: "Message trop long : 200 000 caractères au plus.",
        },
      });
    }
    expect(
      "message" in
        decode(JSON.stringify({ type: "thread.send", threadId: "t1", text: "a".repeat(200_000) })),
    ).toBe(true);

    const add = (transport: unknown) =>
      decode(JSON.stringify({ type: "mcp.add", requestId: "r", server: { name: "x", transport } }));
    const env = (names: string[]) =>
      add({
        type: "stdio",
        command: "x",
        args: [],
        env: names.map((name) => ({ name, value: "" })),
      });
    const headers = (names: string[]) =>
      add({
        type: "http",
        url: "https://x.dev",
        headers: names.map((name) => ({ name, value: "" })),
      });
    expect(env(["GITHUB_TOKEN"])).toHaveProperty("message");
    expect(env(["export GITHUB_TOKEN"])).toHaveProperty("error");
    expect(env(["A", "A"])).toHaveProperty("error");
    expect(headers(["X-Token"])).toHaveProperty("message");
    expect(headers(["X Token"])).toHaveProperty("error");
    expect(headers(["Authorization", "authorization"])).toHaveProperty("error");
  });
});

describe("preparePrivateDataDir and McpSecretStore", () => {
  it.skipIf(process.platform === "win32")("locks the folder and its secrets to their owner", () => {
    const dir = cleanup.dir("moonagentic-data-");
    writeFileSync(path.join(dir, "state.sqlite-wal"), "", { mode: 0o644 });
    writeFileSync(path.join(dir, "mcp-secrets.json"), "{}", { mode: 0o644 });
    preparePrivateDataDir(dir);
    preparePrivateDataDir(path.join(dir, "new"));
    const mode = (file: string) => statSync(path.join(dir, file)).mode & 0o777;
    expect([
      mode("."),
      mode("state.sqlite"),
      mode("state.sqlite-wal"),
      mode("mcp-secrets.json"),
      mode("new"),
      mode("new/state.sqlite"),
    ]).toEqual([0o700, 0o600, 0o600, 0o600, 0o700, 0o600]);
  });

  it("stores, deletes, and preserves __proto__/constructor MCP secrets owner-only", async () => {
    const dir = cleanup.dir("moonagentic-mcp-secrets-");
    const file = path.join(dir, "mcp-secrets.json");
    const store = fileMcpSecretStore(file);
    await store.load();
    expect(store.error()).toBeUndefined();
    expect(store.get("s1")).toEqual({});
    await store.set("s1", { TOKEN: "clé-secrète-€" });
    expect(existsSync(file)).toBe(true);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    const reopened = fileMcpSecretStore(file);
    await reopened.load();
    expect(reopened.get("s1")).toEqual({ TOKEN: "clé-secrète-€" });
    await reopened.delete("s1");
    expect(existsSync(file)).toBe(false);

    const protoServers: McpServerRecord[] = [
      {
        id: "s1",
        name: "outil",
        enabled: true,
        transport: {
          type: "stdio",
          command: "npx",
          args: ["srv"],
          env: [
            { name: "__proto__", value: "VALEUR" },
            { name: "constructor", value: "autre" },
          ],
        },
      },
      {
        id: "s2",
        name: "distant",
        enabled: true,
        transport: {
          type: "http",
          url: "https://example.com/mcp",
          headers: [{ name: "__proto__", value: "jeton" }],
        },
      },
    ];
    for (const server of protoServers) {
      await store.set(server.id, extractMcpSecrets(server));
      const check = fileMcpSecretStore(file);
      await check.load();
      expect(hydrateMcpSecrets(stripMcpSecrets(server), check.get(server.id))).toEqual(server);
    }
  });

  it("recovers half-written vaults and sets permanently corrupt vaults aside without data loss", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    // 1. Corrupt file reports error gracefully without crashing.
    const corruptFile = path.join(cleanup.dir("moonagentic-mcp-corrupt-"), "mcp-secrets.json");
    writeFileSync(corruptFile, "{not-valid-json");
    const corrupt = fileMcpSecretStore(corruptFile);
    await expect(corrupt.load()).resolves.toBeUndefined();
    expect(corrupt.error()).toContain("Impossible de lire les secrets MCP");
    expect(corrupt.get("s1")).toEqual({});

    // 2. Half-written file recovered before write preserves existing secrets.
    const rereadFile = path.join(cleanup.dir("moonagentic-mcp-reread-"), "mcp-secrets.json");
    const whole = JSON.stringify({ a: { API_KEY: "secret-de-a" } });
    writeFileSync(rereadFile, whole.slice(0, 20));
    const reread = fileMcpSecretStore(rereadFile);
    await reread.load();
    expect(reread.error()).toContain("Impossible de lire les secrets MCP");
    writeFileSync(rereadFile, whole);
    await reread.set("c", { API_KEY: "secret-de-c" });
    expect(reread.error()).toBeUndefined();
    const afterReread = fileMcpSecretStore(rereadFile);
    await afterReread.load();
    expect([afterReread.get("a"), afterReread.get("c")]).toEqual([
      { API_KEY: "secret-de-a" },
      { API_KEY: "secret-de-c" },
    ]);

    // 3. Permanently unreadable file is preserved on delete and moved aside on set.
    const asideDir = cleanup.dir("moonagentic-mcp-aside-");
    const asideFile = path.join(asideDir, "mcp-secrets.json");
    writeFileSync(asideFile, "{pas du json");
    const asideStore = fileMcpSecretStore(asideFile);
    await asideStore.load();
    await asideStore.delete("a");
    expect(readFileSync(asideFile, "utf8")).toBe("{pas du json");
    await asideStore.set("c", { API_KEY: "secret-de-c" });
    const aside = readdirSync(asideDir).filter((f) => f.startsWith("mcp-secrets.json.illisible-"));
    expect(aside).toHaveLength(1);
    expect(readFileSync(path.join(asideDir, aside[0]!), "utf8")).toBe("{pas du json");
    expect(asideStore.error()).toContain("Impossible de lire les secrets MCP");
    const afterAside = fileMcpSecretStore(asideFile);
    await afterAside.load();
    expect(afterAside.get("c")).toEqual({ API_KEY: "secret-de-c" });
  });

  it.runIf(process.platform === "win32")(
    "seals MCP secrets with Windows DPAPI asynchronously",
    async () => {
      const dir = cleanup.dir("moonagentic-mcp-dpapi-");
      const dbFile = path.join(dir, "state.sqlite");
      const store = defaultMcpSecretStore(dbFile, "win32");
      await store.set("s1", { TOKEN: "clé-windows-€-123" });
      expect(readFileSync(path.join(dir, "mcp-secrets.dpapi"), "utf8")).not.toContain(
        "clé-windows",
      );
      const reopened = defaultMcpSecretStore(dbFile, "win32");
      await reopened.load();
      expect(reopened.error()).toBeUndefined();
      expect(reopened.get("s1")).toEqual({ TOKEN: "clé-windows-€-123" });
      await reopened.delete("s1");
      expect(existsSync(path.join(dir, "mcp-secrets.dpapi"))).toBe(false);
    },
  );
});
