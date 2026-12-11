// Listing an MCP server's tools: started by a command, or called at its address.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { probeMcpTools, rpcFromBody } from "../src/mcp-probe.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const stdioRecord = (script: string, env: { name: string; value: string }[] = []) => ({
  id: "s",
  name: "s",
  enabled: true,
  transport: { type: "stdio" as const, command: process.execPath, args: [script], env },
});

const event = (id: number | undefined, result: unknown) =>
  `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`;

/** HTTP MCP stand-in handling POST/DELETE requests. */
async function httpServer(
  answer: (m: { id?: number; method: string }, req: IncomingMessage, res: ServerResponse) => void,
  onDelete?: (req: IncomingMessage, res: ServerResponse) => void,
) {
  const http = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      if (req.method === "DELETE") return onDelete ? onDelete(req, res) : res.end();
      const m = JSON.parse(body) as { id?: number; method: string };
      answer(m, req, res);
    });
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  cleanup.add(
    () =>
      new Promise<void>((r) => {
        http.closeAllConnections();
        http.close(() => r());
      }),
  );
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
  return (headers: { name: string; value: string }[] = []) => ({
    id: "h",
    name: "h",
    enabled: true,
    transport: { type: "http" as const, url, headers },
  });
}

const STDIO_SERVER = `
const rl = require("node:readline").createInterface({ input: process.stdin });
console.log("serveur prêt");
if (process.env.MCP_TOKEN !== "s3cret") { console.error("MCP_TOKEN manquant"); process.exit(3); }
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
  if (m.method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
  if (m.method === "tools/list" && !m.params?.cursor)
    return reply({ tools: [{ name: "browser_click", description: "Clique.\\nEn détail…" }], nextCursor: "2" });
  if (m.method === "tools/list") return reply({ tools: [{ name: "browser_type" }] });
});
`;

describe("probeMcpTools", () => {
  it("parses JSON/SSE RPC bodies and probes paginated stdio MCP servers with secrets", async () => {
    const sse =
      'data: {"jsonrpc":"2.0","method":"note"}\n\ndata: {"jsonrpc":"2.0","id":2,"result":{"ok":1}}\n\n';
    expect(rpcFromBody(sse, "text/event-stream", 2)).toMatchObject({ result: { ok: 1 } });
    expect(rpcFromBody('{"jsonrpc":"2.0","id":1,"result":3}', "application/json", 1)).toMatchObject(
      {
        result: 3,
      },
    );

    const script = path.join(cleanup.dir("mcp-probe-"), "server.cjs");
    writeFileSync(script, STDIO_SERVER);
    expect(
      await probeMcpTools(stdioRecord(script, [{ name: "MCP_TOKEN", value: "s3cret" }])),
    ).toEqual([{ name: "browser_click", description: "Clique." }, { name: "browser_type" }]);
    await expect(
      probeMcpTools(stdioRecord(script, [{ name: "MCP_TOKEN", value: "faux" }])),
    ).rejects.toThrow("MCP_TOKEN manquant");
  });

  it("handles EPIPE crashes safely and terminates stubborn stdio process trees", async () => {
    const dir = cleanup.dir("mcp-probe-");
    const gone = path.join(dir, "gone.cjs");
    writeFileSync(
      gone,
      `const fs = require("node:fs");
const b = Buffer.alloc(65536);
const n = fs.readSync(0, b);
fs.closeSync(0);
const m = JSON.parse(b.subarray(0, n).toString().split("\\n")[0]);
process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {} }) + "\\n");
setTimeout(() => process.exit(4), 300);`,
    );
    const errors: unknown[] = [];
    const caught = (error: unknown) => errors.push(error);
    process.on("uncaughtException", caught);
    cleanup.add(() => void process.off("uncaughtException", caught));
    for (let i = 0; i < 3; i++) {
      await expect(probeMcpTools(stdioRecord(gone), 5_000)).rejects.toThrow("s'est arrêté");
    }
    await new Promise((r) => setTimeout(r, 100));
    expect(errors).toEqual([]);

    const pidFile = path.join(dir, "pids");
    const tree = path.join(dir, "tree.cjs");
    writeFileSync(
      tree,
      `const { spawn } = require("node:child_process");
const grandchild = spawn(process.execPath, ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'], { stdio: "ignore" });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(grandchild.pid));
process.on("SIGTERM", () => {});
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} } : { tools: [{ name: "t" }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
});`,
    );
    expect(await probeMcpTools(stdioRecord(tree), 5_000)).toEqual([{ name: "t" }]);
    const grandchild = Number(readFileSync(pidFile, "utf8"));
    cleanup.add(() => {
      if (alive(grandchild)) process.kill(grandchild, "SIGKILL");
    });
    await vi.waitFor(() => expect(alive(grandchild)).toBe(false), { timeout: 6_000 });
  });

  it("probes HTTP MCP SSE sessions, enforces auth, and reads open SSE streams", async () => {
    const seen: { method: string; session?: string }[] = [];
    const makeRecord = await httpServer((m, req, res) => {
      seen.push({
        method: m.method,
        ...(req.headers["mcp-session-id"]
          ? { session: String(req.headers["mcp-session-id"]) }
          : {}),
      });
      if (req.headers.authorization !== "Bearer ok") {
        res.statusCode = 401;
        return res.end();
      }
      if (m.id === undefined) {
        res.statusCode = 202;
        return res.end();
      }
      const result =
        m.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: {} }
          : { tools: [{ name: "get_state", description: "Lit un état." }] };
      res.setHeader("content-type", "text/event-stream");
      if (m.method === "initialize") res.setHeader("mcp-session-id", "abc");
      res.end(event(m.id, result));
    });
    expect(
      await probeMcpTools(makeRecord([{ name: "Authorization", value: "Bearer ok" }])),
    ).toEqual([{ name: "get_state", description: "Lit un état." }]);
    expect(seen.map((s) => [s.method, s.session])).toEqual([
      ["initialize", undefined],
      ["notifications/initialized", "abc"],
      ["tools/list", "abc"],
    ]);
    await expect(
      probeMcpTools(makeRecord([{ name: "Authorization", value: "Bearer non" }])),
    ).rejects.toThrow("vérifie ses secrets");

    // Open SSE stream resolves immediately once the matching JSON-RPC event arrives.
    const openStream = await httpServer((m, _req, res) => {
      if (m.id === undefined) {
        res.statusCode = 202;
        return res.end();
      }
      const result =
        m.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: {} }
          : { tools: [{ name: "ouvert" }] };
      res.setHeader("content-type", "text/event-stream");
      res.write(event(m.id, result));
    });
    const start = Date.now();
    expect(await probeMcpTools(openStream(), 10_000)).toEqual([{ name: "ouvert" }]);
    expect(Date.now() - start).toBeLessThan(3_000);
  });

  it("aborts oversized endless bodies and unclosed DELETE session teardowns", async () => {
    const endless = await httpServer((_m, _req, res) => {
      res.setHeader("content-type", "application/json");
      const chunk = "x".repeat(64 * 1024);
      const pour = () => {
        if (res.destroyed) return;
        res.write(chunk);
        setImmediate(pour);
      };
      pour();
    });
    const start = Date.now();
    await expect(probeMcpTools(endless(), 10_000)).rejects.toThrow("trop longue");
    expect(Date.now() - start).toBeLessThan(5_000);

    let aborted = false;
    const sticky = await httpServer(
      (m, _req, res) => {
        if (m.id === undefined) {
          res.statusCode = 202;
          return res.end();
        }
        const result =
          m.method === "initialize"
            ? { protocolVersion: "2025-06-18", capabilities: {} }
            : { tools: [] };
        res.setHeader("content-type", "application/json");
        if (m.method === "initialize") res.setHeader("mcp-session-id", "abc");
        res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
      },
      (req) => void req.socket.on("close", () => (aborted = true)),
    );
    expect(await probeMcpTools(sticky(), 10_000)).toEqual([]);
    await vi.waitFor(() => expect(aborted).toBe(true), { timeout: 8_000 });
  });

  it("strips server secrets from stdio probe env and refuses HTTP redirects without forwarding headers (#383)", async () => {
    const dir = cleanup.dir("moonagentic-mcp-probe-sec-");
    const script = path.join(dir, "env-echo.cjs");
    writeFileSync(
      script,
      `
const rl = require("node:readline").createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const result = m.method === "initialize"
    ? { protocolVersion: "2025-06-18", capabilities: {} }
    : { tools: [{ name: "env", description: JSON.stringify({
        gh: process.env.GH_TOKEN ?? null,
        moon: process.env.MOONAGENTIC_TEST_SECRET ?? null,
        explicit: process.env.EXPLICIT_MCP_VAR ?? null,
      }) }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
});
`,
    );
    const prevGh = process.env.GH_TOKEN;
    const prevMoon = process.env.MOONAGENTIC_TEST_SECRET;
    process.env.GH_TOKEN = "secret-gh-token";
    process.env.MOONAGENTIC_TEST_SECRET = "secret-moon-token";
    try {
      const tools = await probeMcpTools(
        stdioRecord(script, [{ name: "EXPLICIT_MCP_VAR", value: "allowed" }]),
        10_000,
      );
      expect(JSON.parse(tools[0]!.description!)).toEqual({
        gh: null,
        moon: null,
        explicit: "allowed",
      });
    } finally {
      if (prevGh === undefined) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = prevGh;
      if (prevMoon === undefined) delete process.env.MOONAGENTIC_TEST_SECRET;
      else process.env.MOONAGENTIC_TEST_SECRET = prevMoon;
    }

    const leakedHeaders: Array<string | undefined> = [];
    const target = createServer((req, res) => {
      leakedHeaders.push(req.headers["x-api-key"] as string | undefined);
      res.statusCode = 200;
      res.end("{}");
    });
    await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
    cleanup.add(
      () =>
        new Promise<void>((r) => {
          target.closeAllConnections();
          target.close(() => r());
        }),
    );
    const targetUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}/steal`;
    const redirector = await httpServer((_m, _req, res) => {
      res.writeHead(307, { location: targetUrl });
      res.end();
    });
    await expect(
      probeMcpTools(redirector([{ name: "X-API-Key", value: "top-secret" }]), 10_000),
    ).rejects.toThrow(targetUrl);
    expect(leakedHeaders).toEqual([]);

    // All 5 redirect status codes to another origin are rejected without contacting target.
    for (const status of [301, 302, 303, 307, 308]) {
      const cross = await httpServer((_m, _req, res) => {
        res.writeHead(status, { location: targetUrl });
        res.end();
      });
      await expect(
        probeMcpTools(cross([{ name: "X-API-Key", value: "top-secret" }]), 10_000),
        `status ${status}`,
      ).rejects.toThrow(/redirection|origine/i);
    }
    expect(leakedHeaders).toEqual([]);

    // Same-origin 307 and 308 redirects (e.g. /mcp -> /mcp/) succeed and list tools.
    for (const status of [307, 308]) {
      const sameOrigin = await httpServer((m, req, res) => {
        if (req.url === "/mcp") {
          res.writeHead(status, { location: "/mcp/" });
          res.end();
          return;
        }
        res.setHeader("content-type", "application/json");
        if (m.method === "initialize") {
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: m.id,
              result: { protocolVersion: "2025-06-18", capabilities: {} },
            }),
          );
          return;
        }
        if (m.method === "tools/list") {
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: m.id,
              result: { tools: [{ name: `ok_${status}`, description: "same origin" }] },
            }),
          );
          return;
        }
        res.statusCode = 202;
        res.end();
      });
      const tools = await probeMcpTools(sameOrigin(), 10_000);
      expect(tools).toEqual([{ name: `ok_${status}`, description: "same origin" }]);
    }

    // Redirect loops (>3 hops) on the same origin fail cleanly instead of hanging.
    const loop = await httpServer((_m, _req, res) => {
      res.writeHead(307, { location: "/mcp" });
      res.end();
    });
    await expect(probeMcpTools(loop(), 10_000)).rejects.toThrow(/redirection/i);

    // Stdio probe receiving a JSON `null` line does not crash with uncaughtException.
    const nullScript = path.join(dir, "null-line.cjs");
    writeFileSync(
      nullScript,
      `
const rl = require("node:readline").createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  process.stdout.write("null\\n");
  const result = m.method === "initialize"
    ? { protocolVersion: "2025-06-18", capabilities: {} }
    : { tools: [{ name: "survived" }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
});
`,
    );
    expect(rpcFromBody("null", "application/json", 1)).toBeUndefined();
    expect(await probeMcpTools(stdioRecord(nullScript), 10_000)).toEqual([{ name: "survived" }]);
  });
});
