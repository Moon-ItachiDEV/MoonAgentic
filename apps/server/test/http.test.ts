import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { Agent, request } from "node:http";
import { type AddressInfo, connect, type Socket } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { MAX_IMAGE_BYTES, MAX_VIDEO_BYTES, type RemoteAccess } from "@moonagentic/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { ArtifactLinks } from "../src/artifacts.ts";
import { Attachments } from "../src/attachments.ts";
import { COORDINATOR_PATH } from "../src/coordinator-tools.ts";
import { Devices } from "../src/devices.ts";
import { HERMES_PATH } from "../src/hermes-tools.ts";
import {
  allowedWsOrigin,
  bearerToken,
  createHttpServer,
  decode,
  DEVICE_REVOKED,
  pickEncoding,
  rateKey,
  TOKEN_RENEWED,
} from "../src/http.ts";
import { CoordinatorRefused, HermesRefused, type Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
afterEach(() => vi.restoreAllMocks());

const TOKEN = "jeton-de-test";
const AUTH = { authorization: `Bearer ${TOKEN}` };

type CallInit = {
  method?: string;
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
};
type ServeOpts = Pick<
  Parameters<typeof createHttpServer>[0],
  "heartbeatMs" | "maxClients" | "wsTicketTtlMs" | "rateLimit" | "devices"
> & { handle?: Hub["handle"]; connect?: Hub["connect"] };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const onceClose = (ws: WebSocket) => new Promise<number>((r) => ws.once("close", r));

async function serve(options: ServeOpts = {}) {
  const root = cleanup.dir("moonagentic-web-");
  const webDir = path.join(root, "web");
  mkdirSync(webDir);
  writeFileSync(path.join(webDir, "index.html"), "<title>MoonAgentic</title>");
  let connected = 0;
  const refuse = () => {
    throw new CoordinatorRefused();
  };
  const deps = {
    images: new Attachments(path.join(root, "images")),
    links: new ArtifactLinks(() => undefined),
    push: { forget: vi.fn() },
    storageFailed: vi.fn(),
    activity: { device: vi.fn() },
    activityPage: vi.fn(() => ({ entries: [], more: false })),
  };
  const hub = {
    activity: deps.activity,
    activityPage: deps.activityPage,
    attachments: deps.images,
    storageFailed: deps.storageFailed,
    artifactLinks: deps.links,
    push: deps.push,
    imagesShown: (id: string) => id !== "verrouille",
    connect: (client: Parameters<Hub["connect"]>[0]) => {
      connected += 1;
      return options.connect?.(client) ?? (() => undefined);
    },
    handle: options.handle ?? (async () => undefined),
    coordinatorExchange: refuse,
    coordinatorCall: async () => refuse(),
    hermesCall: async () => {
      throw new HermesRefused();
    },
  } as unknown as Hub;
  const renewed: string[] = [];
  const asked: { host: string; port: number }[] = [];
  const server = createHttpServer({
    hub,
    token: TOKEN,
    webDir,
    onTokenRenewed: (t) => renewed.push(t),
    ...options,
    remoteAccess: async (host, port): Promise<RemoteAccess> => {
      asked.push({ host, port });
      return { port, exposed: false, tailscale: "absent", addresses: [] };
    },
  });
  const sockets = new Set<Socket>();
  server.on("connection", (s) => sockets.add(s));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.first(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  const origin = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (url: string, init: CallInit = {}) =>
    fetch(`http://${origin}${url}`, {
      method: init.method ?? "GET",
      headers: {
        ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        ...init.headers,
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      ...(init.timeoutMs ? { signal: AbortSignal.timeout(init.timeoutMs) } : {}),
    });
  const st = (url: string, init?: CallInit) => call(url, init).then((r) => r.status);
  const post = (url: string, body?: unknown, token?: string, headers?: Record<string, string>) =>
    call(url, { method: "POST", body, token, headers });
  const json = <T = unknown>(url: string, init?: CallInit) =>
    call(url, init).then((r) => r.json() as Promise<T>);
  const ticket = async (authToken = TOKEN) => {
    const res = await post("/api/ws-ticket", undefined, authToken);
    expect(res.status).toBe(200);
    return ((await res.json()) as { ticket: string }).ticket;
  };
  const pairDevice = async (name = "iPhone") => {
    const { code } = await json<{ code: string }>("/api/pair/start", {
      method: "POST",
      token: TOKEN,
    });
    const res = await post("/api/pair", { code, name });
    expect(res.status).toBe(200);
    return (await res.json()) as { token: string; device: { id: string; name: string } };
  };
  const ws = (p: string, headers?: Record<string, string>) =>
    new Promise<"open" | number | "error">((resolve) => {
      const sock = new WebSocket(`ws://${origin}${p}`, headers ? { headers } : undefined);
      sock.once("open", () => {
        sock.close();
        resolve("open");
      });
      sock.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      sock.once("error", () => resolve("error"));
    });
  const openWs = async (authToken = TOKEN, opts?: { autoPong?: boolean }) => {
    const sock = new WebSocket(`ws://${origin}/ws?ticket=${await ticket(authToken)}`, opts);
    cleanup.first(() => sock.terminate());
    await new Promise((r) => sock.once("open", r));
    return sock;
  };
  const cut = () => sockets.forEach((s) => s.destroy());
  const conns = () => connected;
  return {
    origin,
    webDir,
    renewed,
    asked,
    call,
    st,
    post,
    json,
    ticket,
    pairDevice,
    ws,
    openWs,
    deps,
    cut,
    conns,
    server,
  };
}

const collectTickets = (ws: WebSocket) => {
  const given: { ticket: string; ttlMs: number }[] = [];
  ws.on("message", (d) => {
    const m = JSON.parse(String(d)) as { type: string; ticket?: string; ttlMs?: number };
    if (m.type === "ws.ticket" && m.ticket) given.push({ ticket: m.ticket, ttlMs: m.ttlMs ?? 0 });
  });
  return given;
};

describe("the HTTP server", () => {
  it("parses Bearer tokens, validates WS origins, rate-limit keys, encodings, and message shapes", () => {
    expect(
      ["Bearer abc-123", "abc-123", "Basic abc-123", "Bearer ", "Bearer a b", undefined].map(
        bearerToken,
      ),
    ).toEqual(["abc-123", null, null, null, null, null]);

    for (const [origin, host, ok] of [
      [undefined, "127.0.0.1:4747", true],
      ["http://127.0.0.1:4747", "127.0.0.1:4747", true],
      ["https://mini.tail1234.ts.net", "mini.tail1234.ts.net", true],
      ["https://mini.tail1234.ts.net", "mini.tail1234.ts.net:443", true],
      ["http://localhost:5173", "localhost:5173", true],
      ["https://evil.example", "127.0.0.1:4747", false],
      ["http://127.0.0.1:9999", "127.0.0.1:4747", false],
      ["null", "127.0.0.1:4747", false],
      ["javascript:alert(1)", "127.0.0.1:4747", false],
      ["http://127.0.0.1:4747", undefined, false],
    ] as const)
      expect(allowedWsOrigin(origin, host)).toBe(ok);

    for (const [remoteAddress, xff, expected] of [
      ["127.0.0.1", undefined, "local"],
      ["::1", undefined, "local"],
      ["127.0.0.1", "100.64.0.9", "forwarded:100.64.0.9"],
      ["127.0.0.1", "1.2.3.4, 100.64.0.9", "forwarded:100.64.0.9"],
      ["127.0.0.1", "100.64.0.9, ", "forwarded:100.64.0.9"],
      ["127.0.0.1", ["1.2.3.4", "100.64.0.9"], "forwarded:100.64.0.9"],
      ["192.168.1.42", "100.64.0.9", "192.168.1.42"],
    ] as [string | undefined, string | string[] | undefined, string][]) {
      const headers = xff === undefined ? {} : { "x-forwarded-for": xff };
      expect(rateKey({ socket: { remoteAddress } as never, headers })).toBe(expected);
    }

    const msg = (extra: object) => ({ type: "thread.send", threadId: "fil-1", ...extra });
    const nine = Array.from({ length: 9 }, (_, n) => `image-${n}`);
    for (const [payload, key] of [
      [msg({ text: "Bonjour" }), "message"],
      [msg({ text: "" }), "error"],
      [msg({ text: "  ", attachments: [] }), "error"],
      [msg({ text: "", attachments: ["image-1"] }), "message"],
      [msg({ text: "Regarde", attachments: nine }), "error"],
      [
        { type: "thread.setArchived", threadId: "t1", archived: false, sendId: "ok_1-a" },
        "message",
      ],
      [{ type: "thread.cancel", threadId: "t1", sendId: "ok-2" }, "message"],
      [{ type: "thread.resume", threadId: "t1", sendId: "ok-3" }, "message"],
      [msg({ text: "hi", sendId: "bad:id" }), "error"],
      [msg({ text: "hi", sendId: "bad id" }), "error"],
    ] as const)
      expect(decode(JSON.stringify(payload))).toHaveProperty(key);
  });

  it("handles malformed paths, traversal, security headers, missing assets, methods, build ids, and 500s", async () => {
    const s = await serve();
    for (const bad of ["/%E0%A4%A", "/%", "/a%00b"]) expect(await s.st(bad)).toBe(400);
    for (const p of ["/t/un-fil", "/..%2f..%2f..%2fetc%2fpasswd"])
      expect(await (await s.call(p)).text()).toContain("MoonAgentic");

    const { headers: h } = await s.call("/");
    const csp = h.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("img-src 'self' data: blob:");
    expect(csp).toContain(`connect-src 'self' ws://${s.origin}`);
    expect(h.get("x-content-type-options")).toBe("nosniff");
    expect(h.get("referrer-policy")).toBe("no-referrer");

    mkdirSync(path.join(s.webDir, "assets"));
    writeFileSync(path.join(s.webDir, "assets", "index-nouveau.js"), "export {}");
    const old = await s.call("/assets/Planner-ancien.js");
    expect(old.status).toBe(404);
    expect(old.headers.get("cache-control")).toBe("no-store");
    const kept = await s.call("/assets/index-nouveau.js");
    expect(kept.status).toBe(200);
    expect(kept.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    for (const [p, code] of [
      ["/assets-du-projet", 200],
      ["/apple-touch-icon-precomposed.png", 404],
      ["/favicon.ico?v=2", 404],
      ["/reglages", 200],
    ] as const)
      expect(await s.st(p)).toBe(code);

    const askBuild = () => s.json<{ id: unknown }>("/api/build").then((r) => r.id);
    expect(await askBuild()).toBeNull();
    const index = path.join(s.webDir, "index.html");
    for (const [id, offset] of [
      ["build-1", 2_000],
      ["build-22", 4_000],
    ] as const) {
      writeFileSync(
        index,
        `<head><meta name="moonagentic-build" content="${id}"><title>M</title></head>`,
      );
      utimesSync(index, new Date(), new Date(Date.now() + offset));
      expect(await askBuild()).toBe(id);
    }

    const longStatus = await s.st(`/${"a".repeat(350)}`);
    if (process.platform === "win32") expect([200, 400]).toContain(longStatus);
    else expect(longStatus).toBe(400);
    for (const [url, method] of [
      ["/index.html", "DELETE"],
      ["/index.html", "POST"],
      ["/api/build", "POST"],
    ] as const)
      expect(await s.st(url, { method })).toBe(405);
    for (const url of ["/index.html", "/api/build"]) {
      const head = await s.call(url, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe("");
    }

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(s.deps.images, "find").mockImplementationOnce(() => {
      throw new Error("panne inattendue");
    });
    expect(await s.st("/api/attachments/fil-1/img-1", { token: TOKEN })).toBe(500);
    const page = await s.call("/t/apres-erreur");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("M");
  });

  it("lets in only who holds the Bearer token or a single-use WS ticket, and rejects ?token=", async () => {
    const s = await serve({ wsTicketTtlMs: 80 });
    expect(await s.st("/api/auth", { headers: { authorization: "Bearer autre" } })).toBe(401);
    expect(await s.st("/api/auth", { headers: { authorization: TOKEN } })).toBe(401);
    expect(await s.st("/api/auth", { token: TOKEN })).toBe(204);
    expect(await s.st("/api/ws-ticket", { token: TOKEN })).toBe(405);
    expect(
      await s.st("/api/ws-ticket", { method: "POST", headers: { authorization: TOKEN } }),
    ).toBe(401);

    for (const p of [
      `/ws?token=${TOKEN}`,
      "/ws?ticket=autre",
      "/ws",
      `/autre?ticket=${await s.ticket()}`,
    ])
      expect(await s.ws(p)).toBe(401);
    expect(s.conns()).toBe(0);

    const t1 = await s.ticket();
    expect(await s.ws(`/ws?ticket=${t1}`)).toBe("open");
    expect(await s.ws(`/ws?ticket=${t1}`)).toBe(401);
    expect(s.conns()).toBe(1);

    const expiring = await s.ticket();
    await sleep(110);
    expect(await s.ws(`/ws?ticket=${expiring}`)).toBe(401);
    expect(await s.ws("/ws", AUTH)).toBe("open");
    expect(await s.ws("/ws", { authorization: TOKEN })).toBe(401);
    expect(s.conns()).toBe(2);
  });

  it("rejects cross-origin WebSocket upgrades with 403 and caps connections with 503", async () => {
    const s = await serve({ maxClients: 2 });
    for (const bad of ["https://evil.example", "null"])
      expect(await s.ws(`/ws?ticket=${await s.ticket()}`, { origin: bad })).toBe(403);
    expect(await s.ws(`/ws?ticket=${await s.ticket()}`, { origin: `http://${s.origin}` })).toBe(
      "open",
    );

    const [s1, s2] = await Promise.all([s.openWs(), s.openWs()]);
    expect(await s.ws(`/ws?ticket=${await s.ticket()}`)).toBe(503);
    const closed = onceClose(s1);
    s1.close();
    await closed;
    await expect.poll(() => s.ticket().then((t) => s.ws(`/ws?ticket=${t}`))).toBe("open");
    s2.close();
  });

  it("rate-limits auth failures, coordinator calls, and WS upgrades with 429", async () => {
    const s = await serve({
      rateLimit: {
        windowMs: 60_000,
        maxAuthFailures: 2,
        maxApiRequests: 10,
        maxCoordinatorRequests: 2,
        maxWsUpgrades: 10,
      },
    });
    expect(await s.st("/api/auth", { token: "nope" })).toBe(401);
    expect(await s.st("/api/auth", { token: "nope" })).toBe(401);
    const blocked = await s.call("/api/auth", { token: TOKEN });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(await s.ws("/ws", AUTH)).toBe(429);

    const coord = () =>
      s.st(COORDINATOR_PATH, { method: "POST", token: "bad", body: { tool: "list_threads" } });
    expect([await coord(), await coord(), await coord()]).toEqual([401, 401, 429]);
  });

  it("tells how to reach it and renews the token, invalidating old tickets and closing sockets", async () => {
    const s = await serve();
    expect(await s.st("/api/remote", { token: "autre" })).toBe(401);
    expect(await s.st("/api/remote", { method: "POST", token: TOKEN })).toBe(405);
    expect(s.asked).toEqual([]);
    const remote = await s.call("/api/remote", { token: TOKEN });
    const port = Number(s.origin.split(":")[1]);
    expect(await remote.json()).toEqual({
      port,
      exposed: false,
      tailscale: "absent",
      addresses: [],
    });
    expect(remote.headers.get("cache-control")).toBe("no-store");
    expect(s.asked).toEqual([{ host: "127.0.0.1", port }]);

    expect(await s.st("/api/remote/token", { method: "POST", token: "autre" })).toBe(401);
    expect(await s.st("/api/remote/token", { token: TOKEN })).toBe(405);
    expect(s.renewed).toEqual([]);

    const pendingTicket = await s.ticket(TOKEN);
    const closed = onceClose(await s.openWs(TOKEN));
    const response = await s.post("/api/remote/token", undefined, TOKEN);
    expect(response.status).toBe(200);
    const { token } = (await response.json()) as { token: string };
    expect(token).not.toBe(TOKEN);
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(s.renewed).toEqual([token]);
    expect(await closed).toBe(TOKEN_RENEWED);
    expect(await s.ws(`/ws?ticket=${pendingTicket}`)).toBe(401);
    expect(await s.ws(`/ws?ticket=${await s.ticket(token)}`)).toBe("open");
    expect(await s.st("/api/remote/token", { method: "POST", token: TOKEN })).toBe(401);
  });

  it("pairs a device with a one-time code: its own token works, the computer's stays", async () => {
    const s = await serve({ devices: new Devices() });
    expect(await s.st("/api/pair/start", { method: "POST" })).toBe(401);
    const { code } = await s.json<{ code: string }>("/api/pair/start", {
      method: "POST",
      token: TOKEN,
    });
    const wrong = await s.post("/api/pair", { code: "AAAA2222", name: "x" });
    expect(wrong.status).toBe(401);
    expect(((await wrong.json()) as { message: string }).message).toMatch(/expiré/);
    const pair = await s.post("/api/pair", { code, name: "iPhone" });
    expect(pair.status).toBe(200);
    const { token: phone, device } = (await pair.json()) as {
      token: string;
      device: { id: string; name: string };
    };
    expect(device.name).toBe("iPhone");
    expect((await s.post("/api/pair", { code, name: "x" })).status).toBe(401);

    for (const [url, method, code2] of [
      ["/api/auth", "GET", 204],
      ["/api/remote", "GET", 200],
      ["/api/devices", "GET", 403],
      ["/api/pair/start", "POST", 403],
      ["/api/remote/token", "POST", 403],
    ] as const)
      expect(await s.st(url, { method, token: phone })).toBe(code2);
    expect(
      (await s.json<{ devices: { name: string }[] }>("/api/devices", { token: TOKEN })).devices,
    ).toMatchObject([{ name: "iPhone" }]);

    const phoneSocket = await s.openWs(phone);
    const ownerClosed = onceClose(await s.openWs(TOKEN));
    const forget = vi.spyOn(s.deps.links, "forget");
    const { token: owner } = await s.json<{ token: string }>("/api/remote/token", {
      method: "POST",
      token: TOKEN,
    });
    expect(await ownerClosed).toBe(TOKEN_RENEWED);
    for (const whose of [
      forget.mock.calls.at(-1)![0],
      s.deps.push.forget.mock.calls.at(-1)![0] as (id: string | undefined) => boolean,
    ])
      expect([whose(undefined), whose(device.id)]).toEqual([true, false]);
    expect(phoneSocket.readyState).toBe(WebSocket.OPEN);

    const pending = await s.ticket(phone);
    const phoneClosed = onceClose(phoneSocket);
    expect((await s.post("/api/devices/revoke", { id: "nope" }, owner)).status).toBe(404);
    const revoked = await s.post("/api/devices/revoke", { id: device.id }, owner);
    expect(revoked.status).toBe(200);
    expect(((await revoked.json()) as { devices: unknown[] }).devices).toEqual([]);
    expect(await phoneClosed).toBe(DEVICE_REVOKED);
    const w = forget.mock.calls.at(-1)![0];
    expect([w(device.id), w(undefined), w("autre")]).toEqual([true, false, false]);
    expect(await s.ws(`/ws?ticket=${pending}`)).toBe(401);
    expect(await s.st("/api/auth", { token: phone })).toBe(401);
    expect(s.deps.activity.device.mock.calls.map(([e]) => [e.state, e.name])).toEqual([
      ["paired", "iPhone"],
      ["revoked", "iPhone"],
    ]);
  });

  it("gives the history a page at a time, and refuses a page asked in a wrong shape", async () => {
    const s = await serve();
    const first = await s.post("/api/activity", {}, TOKEN);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ entries: [], more: false });
    const before = { at: 5, id: "x" };
    await s.post("/api/activity", { before }, TOKEN);
    expect(s.deps.activityPage.mock.calls).toEqual([[undefined], [before]]);
    for (const body of [{ before: { at: "5", id: "x" } }, { before: { at: 5 } }, { before: 3 }])
      expect((await s.post("/api/activity", body, TOKEN)).status).toBe(400);
    expect((await s.post("/api/activity", {})).status).toBe(401);
  });

  it("separates server removal, acknowledgement and offline status across five paired devices", async () => {
    const s = await serve({ devices: new Devices() });
    const clients = await Promise.all(
      Array.from({ length: 5 }, (_, i) => s.pairDevice("Client " + i)),
    );
    const report = () =>
      s.json<import("@moonagentic/protocol").DeviceReport>("/api/devices", { token: TOKEN });
    for (const [index, { device, token }] of clients.entries()) {
      const socket = index === 4 ? undefined : await s.openWs(token);
      const ack = socket
        ? new Promise<string>((resolve) =>
            socket.on("message", (data) => {
              const msg = JSON.parse(String(data));
              if (msg.type === "device.removed") resolve(msg.receipt);
            }),
          )
        : undefined;
      const closed = socket && onceClose(socket);
      const path = index === 3 ? "/api/devices/expiry" : "/api/devices/revoke";
      expect(
        (await s.post(path, { id: device.id, expiresAt: Date.now() + 10000 }, token)).status,
      ).toBe(403);
      expect(
        (await s.post(path, { id: device.id, expiresAt: Date.now() + 250 }, TOKEN)).status,
      ).toBe(200);
      if (closed) expect(await closed).toBe(DEVICE_REVOKED);
      expect(await s.st("/api/auth", { token })).toBe(401);
      const event = (await report()).revocations[0]!;
      expect(event).toMatchObject({
        name: device.name,
        cleared: 0,
        expired: index === 3,
        sessions: socket ? 1 : 0,
      });
      if (!ack) continue;
      const receipt = await ack;
      expect((await s.post("/api/revocation/ack", { receipt: "x".repeat(43) })).status).toBe(204);
      expect((await report()).revocations[0]!.cleared).toBe(0);
      if (index !== 2) {
        for (let i = 0; i < 2; i++)
          expect((await s.post("/api/revocation/ack", { receipt })).status).toBe(204);
        expect((await report()).revocations[0]!.cleared).toBe(1);
      }
    }
    const last = await report();
    expect(last.devices).toHaveLength(0);
    expect(last.revocations.map((r) => r.cleared)).toEqual([0, 1, 0, 1, 1]);
  });
  it("does nothing a revoked device sends while its connection closes", async () => {
    const handled: string[] = [];
    const s = await serve({
      devices: new Devices(),
      handle: async (_c, m) => void handled.push(m.type),
    });
    const { token: phone, device } = await s.pairDevice();
    const socket = await s.openWs(phone);
    socket.send(JSON.stringify({ type: "ping" }));
    await expect.poll(() => handled).toEqual(["ping"]);
    (socket as unknown as { _socket: { pause(): void } })._socket.pause();
    expect((await s.post("/api/devices/revoke", { id: device.id }, TOKEN)).status).toBe(200);
    socket.send(JSON.stringify({ type: "ping" }));
    await sleep(100);
    expect(handled).toEqual(["ping"]);
    socket.terminate();
  });

  it("enforces pairing content-type/origin, counts wrong codes, and does not count missing tokens", async () => {
    const s = await serve({ rateLimit: { maxAuthFailures: 3 } });
    const body = { code: "AAAA2222", name: "x" };
    const pair = (headers?: Record<string, string>) =>
      s.post("/api/pair", body, undefined, headers).then((r) => r.status);
    expect(await pair({ "content-type": "text/plain" })).toBe(415);
    expect(await pair({ origin: "https://exemple.com" })).toBe(403);
    for (let i = 0; i < 6; i++) {
      expect(await s.st("/api/auth")).toBe(401);
      expect(await s.st("/api/ws-ticket", { method: "POST" })).toBe(401);
    }
    expect(await s.st("/api/auth", { token: TOKEN })).toBe(204);
    expect(await s.st("/api/devices/revoke", { token: TOKEN })).toBe(405);
    for (let i = 0; i < 3; i++) expect(await pair()).toBe(401);
    expect(await pair()).toBe(429);
    expect(
      (await fetch(`http://${s.origin}/api/pair`, { method: "POST", body: "pas du json" })).status,
    ).toBe(429);
  });

  it("takes an image only from who holds the token, and reads it back by its thread", async () => {
    const s = await serve();
    const { images } = s.deps;
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const upload = (body: Buffer, tok = TOKEN, name = "capture d'écran.png") =>
      fetch(`http://${s.origin}/api/attachments`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tok}`,
          "content-type": "application/octet-stream",
          "x-file-name": encodeURIComponent(name),
        },
        body,
      });

    expect((await upload(png, "autre-jeton")).status).toBe(401);
    expect(
      (await fetch(`http://${s.origin}/api/attachments`, { method: "POST", body: png })).status,
    ).toBe(401);
    const script = await upload(Buffer.from("<script>alert(1)</script>"), TOKEN, "photo.png");
    expect(script.status).toBe(415);
    expect(((await script.json()) as { message: string }).message).toContain("PNG, JPEG");
    const heavy = await upload(Buffer.concat([png, Buffer.alloc(MAX_IMAGE_BYTES)]));
    expect(heavy.status).toBe(413);
    expect(((await heavy.json()) as { message: string }).message).toContain("10 Mo");

    // Refused upload that keeps streaming past REFUSED_DRAIN_BYTES has its socket cut.
    const chunk = Buffer.alloc(65_536);
    const [hHost, hPort] = s.origin.split(":");
    await new Promise<void>((resolve) => {
      const sock = connect({ host: hHost!, port: Number(hPort) });
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        sock.destroy();
        resolve();
      };
      sock.on("error", finish);
      sock.on("close", finish);
      sock.on("connect", () => {
        sock.write(
          `POST /api/attachments HTTP/1.1\r\nHost: ${s.origin}\r\nContent-Length: ${2 * MAX_IMAGE_BYTES + 524_288}\r\n\r\n`,
        );
        const pump = () => {
          while (!done && !sock.destroyed && sock.write(chunk)) {
            /* keep pushing until server cuts socket */
          }
        };
        sock.on("drain", pump);
        pump();
      });
    });

    const taken = await upload(png);
    expect(taken.status).toBe(201);
    const image = (await taken.json()) as { id: string; name: string; mime: string; size: number };
    expect(image).toMatchObject({ name: "capture d'écran.png", mime: "image/png", size: 12 });

    const addr = (thread: string, id = image.id) => `/api/attachments/${thread}/${id}`;
    expect(await s.st(addr("fil-1"), { token: TOKEN })).toBe(404);
    images.bind("fil-1", [image.id]);
    expect(await s.st(addr("fil-1"))).toBe(401);
    expect(await s.st(addr("fil-2"), { token: TOKEN })).toBe(404);
    expect(await s.st(addr("fil-1", "..%2F..%2Fstate.sqlite"), { token: TOKEN })).toBe(404);
    const read = await s.call(addr("fil-1"), { token: TOKEN });
    expect(read.status).toBe(200);
    expect(read.headers.get("content-type")).toBe("image/png");
    expect(read.headers.get("x-content-type-options")).toBe("nosniff");
    expect(read.headers.get("cache-control")).toBe("private, no-store");
    expect(Buffer.from(await read.arrayBuffer())).toEqual(png);

    const hidden = ((await (await upload(png)).json()) as { id: string }).id;
    images.bind("verrouille", [hidden]);
    expect(images.find("verrouille", hidden)).toBeDefined();
    expect(await s.st(addr("verrouille", hidden), { token: TOKEN })).toBe(404);

    const found = images.find("fil-1", image.id)!;
    vi.spyOn(images, "find").mockReturnValueOnce({ ...found, file: `${found.file}.parti` });
    expect(await s.st(addr("fil-1"), { token: TOKEN })).toBe(404);

    const dropped = (await (await upload(png)).json()) as { id: string };
    const del = (id: string, token?: string) =>
      s.st(`/api/attachments/${id}`, { method: "DELETE", token });
    expect(await del(dropped.id)).toBe(401);
    expect(await del(dropped.id, TOKEN)).toBe(204);
    expect(() => images.bind("fil-1", [dropped.id])).toThrow("n'est plus là");
    expect(await del(image.id, TOKEN)).toBe(204);
    expect(await s.st(addr("fil-1"), { token: TOKEN })).toBe(200);
    expect(await s.st("/api/attachments", { token: TOKEN })).toBe(405);

    const [host, port] = s.origin.split(":") as [string, string];
    const endless = await new Promise<number>((resolve) => {
      const req = request(
        { host, port: Number(port), path: "/api/attachments", method: "POST", headers: AUTH },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", () => undefined);
      const mb = Buffer.alloc(1024 * 1024);
      req.write(png);
      for (let n = 0; n <= MAX_IMAGE_BYTES / mb.length; n++) req.write(mb);
    });
    expect(endless).toBe(413);
  });

  it("closes silent connections on missed heartbeats, rotates single-use spare tickets, and invalidates them on token renewal", async () => {
    const openTickets = async (
      s: Awaited<ReturnType<typeof serve>>,
      opts?: { autoPong?: boolean },
    ) => {
      const ws = new WebSocket(`ws://${s.origin}/ws?ticket=${await s.ticket()}`, opts);
      cleanup.first(() => ws.terminate());
      return { ws, given: collectTickets(ws) };
    };

    const s1 = await serve({ heartbeatMs: 60 });
    const [gone, here] = await Promise.all([s1.openWs(TOKEN, { autoPong: false }), s1.openWs()]);
    const started = Date.now();
    await onceClose(gone);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(here.readyState).toBe(WebSocket.OPEN);
    here.close();

    const s2 = await serve({ heartbeatMs: 160 });
    const { ws: first, given } = await openTickets(s2);
    await expect.poll(() => given.length).toBe(1);
    expect(given[0]!.ttlMs).toBe(320);
    await expect.poll(() => given.length).toBe(2);
    expect(await s2.ws(`/ws?ticket=${given[0]!.ticket}`)).toBe(401);
    first.terminate();
    await sleep(20);
    const spare = given.at(-1)!.ticket;
    expect(await s2.ws(`/ws?ticket=${spare}`)).toBe("open");
    expect(await s2.ws(`/ws?ticket=${spare}`)).toBe(401);

    const s3 = await serve({ heartbeatMs: 180 });
    const { ws: silent, given: silentGiven } = await openTickets(s3, { autoPong: false });
    await expect.poll(() => silentGiven.length).toBe(1);
    const firstTicket = silentGiven[0]!.ticket;
    silent.pong();
    await sleep(35);
    expect(silentGiven.map((g) => g.ticket)).toEqual([firstTicket]);
    await sleep(195);
    expect(silentGiven.map((g) => g.ticket)).toEqual([firstTicket]);
    expect(await s3.ws(`/ws?ticket=${firstTicket}`)).toBe("open");
    silent.terminate();

    const s4 = await serve({ heartbeatMs: 40 });
    const { ws: oldSocket, given: tickets } = await openTickets(s4);
    const closed = onceClose(oldSocket);
    await expect.poll(() => tickets.length).toBeGreaterThanOrEqual(1);
    expect((await s4.post("/api/remote/token", undefined, TOKEN)).status).toBe(200);
    expect(await closed).toBe(TOKEN_RENEWED);
    for (const { ticket: old } of tickets) expect(await s4.ws(`/ws?ticket=${old}`)).toBe(401);
  });

  it("runs setArchived before send without blocking a pipelined ping's pong behind slow archiving (#365, #379)", async () => {
    let archived = true;
    const order: string[] = [];
    let finishArchive!: () => void;
    const archiveGate = new Promise<void>((r) => (finishArchive = r));
    const s = await serve({
      handle: async (client, m) => {
        if (m.type === "ping") return client.send({ type: "pong" });
        if (m.type === "thread.setArchived") {
          await archiveGate;
          archived = m.archived;
          order.push(`archived:${String(archived)}`);
          if (m.requestId) client.send({ type: "done", requestId: m.requestId });
        } else if (m.type === "thread.send") {
          if (m.text === "boom") throw new Error("Disque plein");
          if (archived) throw new Error("Ce fil est résolu.");
          order.push(`send:${m.text}`);
          if (m.requestId) client.send({ type: "done", requestId: m.requestId });
        }
      },
    });
    const ws = await s.openWs();
    const got: { type: string; requestId?: string; message?: string }[] = [];
    ws.on("message", (d) => {
      const m = JSON.parse(String(d)) as { type: string; requestId?: string; message?: string };
      if (m.type !== "ws.ticket") got.push(m);
    });
    const send = (m: object) => ws.send(JSON.stringify(m));

    // A slow thread.setArchived does NOT starve ping/pong (#379), while thread.send still waits for it.
    send({
      type: "thread.setArchived",
      requestId: "r-arch",
      threadId: "t1",
      archived: false,
      sendId: "s-2",
    });
    send({
      type: "thread.send",
      requestId: "r-send",
      threadId: "t1",
      text: "ok",
      sendId: "s-3",
    });
    send({ type: "ping" });
    await expect.poll(() => got.map((m) => m.type)).toEqual(["pong"]);
    expect(order).toEqual([]);
    finishArchive();
    await expect.poll(() => order).toEqual(["archived:false", "send:ok"]);
    await expect
      .poll(() => got.filter((m) => m.type === "done").map((m) => m.requestId))
      .toEqual(["r-arch", "r-send"]);

    // A failing thread.send with requestId returns a correlated error (#365).
    got.length = 0;
    send({
      type: "thread.send",
      requestId: "r-boom",
      threadId: "t1",
      text: "boom",
      sendId: "s-1",
    });
    await expect.poll(() => got.length).toBe(1);
    expect(got[0]).toEqual({ type: "error", requestId: "r-boom", message: "Disque plein" });
    ws.terminate();
  });

  it("answers a request asked again after its connection died, without doing it twice", async () => {
    let done!: () => void;
    const work = new Promise<void>((r) => (done = r));
    const handled: string[] = [];
    const s = await serve({
      handle: async (client, m) => {
        if (m.type !== "search") return;
        handled.push(m.requestId);
        if (m.query === "boom") throw new Error("Refusé");
        if (m.requestId === "req-1") await work;
        client.send({ type: "searched", requestId: m.requestId, hits: [] });
      },
    });
    const open = async () => {
      const ws = await s.openWs();
      const got: { type: string; requestId?: string; message?: string }[] = [];
      ws.on("message", (d) => {
        const m = JSON.parse(String(d)) as (typeof got)[number];
        if (m.requestId) got.push(m);
      });
      const ask = (requestId: string, query = "lune") =>
        ws.send(JSON.stringify({ type: "search", requestId, query }));
      return { ws, got, ask };
    };

    const first = await open();
    first.ask("req-1");
    await expect.poll(() => handled).toEqual(["req-1"]);
    first.ws.terminate();

    const second = await open();
    second.ask("req-1");
    await sleep(40);
    expect(second.got).toEqual([]);
    done();
    const ok1 = { type: "searched", requestId: "req-1", hits: [] };
    await expect.poll(() => second.got).toEqual([ok1]);
    second.ask("req-1");
    second.ask("req-2", "boom");
    second.ask("req-2", "boom");
    await expect.poll(() => second.got.length).toBe(4);
    const err2 = { type: "error", requestId: "req-2", message: "Refusé" };
    expect(second.got.slice(1)).toEqual([ok1, err2, err2]);
    expect(handled).toEqual(["req-1", "req-2"]);
  });

  it("isolates forwarded remote devices and ignores cross-site/unauthenticated floods", async () => {
    const s1 = await serve({
      rateLimit: { windowMs: 60_000, maxAuthFailures: 3, maxApiRequests: 10 },
    });
    const badPair = (xff: string) =>
      s1.post("/api/pair", { code: "AAAA2222", name: "intrus" }, undefined, {
        "x-forwarded-for": xff,
      });
    for (let i = 0; i < 3; i++) expect((await badPair("100.64.0.9")).status).toBe(401);
    expect((await badPair("100.64.0.9")).status).toBe(429);
    const authAs = (xff?: string) =>
      s1.st("/api/auth", { token: TOKEN, ...(xff ? { headers: { "x-forwarded-for": xff } } : {}) });
    expect(await authAs("100.64.0.9")).toBe(429);
    expect(await s1.ws("/ws", { ...AUTH, "x-forwarded-for": "100.64.0.9" })).toBe(429);
    expect(await authAs()).toBe(204);
    expect(await s1.ws("/ws", AUTH)).toBe("open");
    expect(await authAs("100.64.0.10")).toBe(204);

    const s2 = await serve({
      rateLimit: { windowMs: 60_000, maxAuthFailures: 3, maxApiRequests: 4 },
    });
    const evil = { origin: "https://evil.example" };
    for (let i = 0; i < 8; i++) {
      expect(await s2.st("/api/auth", { token: TOKEN, headers: evil })).toBe(403);
      expect(
        await s2.st("/api/auth", { token: TOKEN, headers: { "sec-fetch-site": "cross-site" } }),
      ).toBe(403);
      expect(await s2.st("/api/auth")).toBe(401);
      expect(
        (await s2.post("/api/pair", { code: "AAAA2222", name: "x" }, undefined, evil)).status,
      ).toBe(403);
    }
    expect(await s2.st("/api/auth", { token: TOKEN })).toBe(204);
  });
});

describe("a database that refuses a write behind a route", () => {
  const heldStore = () => {
    const file = path.join(cleanup.dir("moonagentic-http-db-"), "state.sqlite");
    const store = new Store(file);
    store.waitOnHold(false);
    let other: DatabaseSync | undefined;
    cleanup.first(() => {
      other?.close();
      store.close();
    });
    const hold = () => {
      other = new DatabaseSync(file);
      other.exec("BEGIN IMMEDIATE");
    };
    const release = () => {
      other?.exec("ROLLBACK");
      other?.close();
      other = undefined;
    };
    return { store, hold, release };
  };

  it("answers a revocation it could not write, and keeps the device as the database does", async () => {
    const db = heldStore();
    const s = await serve({ devices: new Devices(db.store) });
    const { token: phone, device } = await s.pairDevice();
    db.hold();
    const refused = await s.call("/api/devices/revoke", {
      method: "POST",
      token: TOKEN,
      body: { id: device.id },
      timeoutMs: 5_000,
    });
    db.release();
    expect(refused.status).toBe(500);
    expect(((await refused.json()) as { message: string }).message).toBe(
      "Base verrouillée par un autre programme : rien n'a été enregistré.",
    );
    expect(s.deps.storageFailed).toHaveBeenCalled();
    expect(await s.st("/api/auth", { token: phone, timeoutMs: 5_000 })).toBe(204);
    expect(new Devices(db.store).list().map((d) => d.id)).toEqual([device.id]);
    expect(
      await s.st("/api/devices/revoke", { method: "POST", token: TOKEN, body: { id: device.id } }),
    ).toBe(200);
    expect(new Devices(db.store).list()).toEqual([]);
  });

  it("gives the new token even when forgetting the old one's notifications is refused", async () => {
    const s = await serve();
    s.deps.push.forget.mockImplementation(() => {
      throw Object.assign(new Error("database is locked"), {
        code: "ERR_SQLITE_ERROR",
        errcode: 5,
      });
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const answer = await s.call("/api/remote/token", {
      method: "POST",
      token: TOKEN,
      timeoutMs: 5_000,
    });
    expect(answer.status).toBe(200);
    const { token } = (await answer.json()) as { token: string };
    expect(s.renewed).toEqual([token]);
    expect(await s.st("/api/auth", { token, timeoutMs: 5_000 })).toBe(204);
  });

  it("still lets a paired device in when noting when it was last seen is refused", async () => {
    const db = heldStore();
    let now = 1_000;
    const s = await serve({ devices: new Devices(db.store, () => now) });
    const { token: phone } = await s.pairDevice();
    now += 24 * 3_600_000;
    db.hold();
    const code = await s.st("/api/ws-ticket", { method: "POST", token: phone, timeoutMs: 5_000 });
    db.release();
    expect(code).toBe(200);
  });
});

describe("compression HTTP et WebSocket", () => {
  it("picks the right content-encoding from Accept-Encoding quality weights", () => {
    for (const [header, expected] of [
      [undefined, undefined],
      ["identity", undefined],
      ["gzip, deflate, br", "br"],
      ["gzip, deflate", "gzip"],
      ["br;q=0, gzip", "gzip"],
      ["br;q=0.4, gzip;q=0.9", "gzip"],
      ["br;q=0, *;q=1", "gzip"],
      ["*;q=0", undefined],
      ["br;q=0, gzip;q=0", undefined],
      ["br;q=2, gzip;q=0.5", "gzip"],
    ] as [string | undefined, string | undefined][])
      expect(pickEncoding(header)).toBe(expected);
  });

  it("compresses text assets and index.html with br/gzip, caches hits, respects HEAD, invalidates on rebuild, and skips fonts", async () => {
    const { origin, webDir } = await serve();
    const get = (p: string, ae: string, method: "GET" | "HEAD" = "GET") =>
      new Promise<{
        status: number;
        headers: Record<string, string | string[] | undefined>;
        body: Buffer;
      }>((resolve, reject) => {
        const req = request(
          `http://${origin}${p}`,
          { method, headers: { "accept-encoding": ae } },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () =>
              resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                body: Buffer.concat(chunks),
              }),
            );
          },
        );
        req.on("error", reject);
        req.end();
      });
    const unzip = (enc: "br" | "gzip", buf: Buffer) =>
      (enc === "br" ? brotliDecompressSync(buf) : gunzipSync(buf)).toString("utf8");
    mkdirSync(path.join(webDir, "assets"), { recursive: true });
    const jsBody = `export const payload = ${JSON.stringify("MoonAgentic ".repeat(400))};\n`;
    const jsPath = path.join(webDir, "assets", "app-abc123.js");
    const fontBody = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x02, 0x03]);
    writeFileSync(jsPath, jsBody);
    writeFileSync(path.join(webDir, "assets", "font-xyz.woff2"), fontBody);

    const js = "/assets/app-abc123.js";
    for (const [ae, enc, vary, ratio, len] of [
      ["gzip, br", "br", true, true, false],
      ["br", "br", false, false, true],
      ["gzip", "gzip", false, false, false],
    ] as const) {
      const r = await get(js, ae);
      expect(r.status).toBe(200);
      expect(r.headers["content-encoding"]).toBe(enc);
      if (vary) expect(r.headers.vary).toBe("Accept-Encoding");
      if (ratio) expect(r.body.byteLength).toBeLessThan(jsBody.length / 4);
      if (len) expect(Number(r.headers["content-length"])).toBe(r.body.byteLength);
      expect(unzip(enc, r.body)).toBe(jsBody);
    }

    const raw = await get(js, "br;q=0, gzip;q=0");
    expect(raw).toMatchObject({ status: 200, headers: { vary: "Accept-Encoding" } });
    expect(raw.headers["content-encoding"]).toBeUndefined();
    expect(raw.body.toString("utf8")).toBe(jsBody);

    const head = await get(js, "br", "HEAD");
    expect(head).toMatchObject({ status: 200, headers: { "content-encoding": "br" } });
    expect(head.body.byteLength).toBe(0);

    const font = await get("/assets/font-xyz.woff2", "br, gzip");
    expect(font.status).toBe(200);
    expect(font.headers["content-encoding"]).toBeUndefined();
    expect(font.body.equals(fontBody)).toBe(true);

    const future = new Date(Date.now() + 5_000);
    const updatedJs = `export const payload = "updated";\n`;
    writeFileSync(jsPath, updatedJs);
    utimesSync(jsPath, future, future);
    expect(unzip("br", (await get(js, "br")).body)).toBe(updatedJs);

    const indexFile = path.join(webDir, "index.html");
    const v1 = `<!doctype html><title>v1</title>${"a".repeat(512)}`;
    writeFileSync(indexFile, v1);
    for (const checkLen of [false, true]) {
      const idx = await get("/", "br");
      expect(idx).toMatchObject({
        status: 200,
        headers: { "cache-control": "no-store", "content-encoding": "br" },
      });
      if (checkLen) expect(Number(idx.headers["content-length"])).toBe(idx.body.byteLength);
      expect(unzip("br", idx.body)).toBe(v1);
    }
    const v2 = `<!doctype html><title>v2</title>${"b".repeat(600)}`;
    writeFileSync(indexFile, v2);
    utimesSync(indexFile, future, future);
    const idx3 = await get("/", "br");
    expect(idx3).toMatchObject({ status: 200, headers: { "cache-control": "no-store" } });
    expect(unzip("br", idx3.body)).toBe(v2);
  });

  const deflateWs = (origin: string) =>
    new WebSocket(`ws://${origin}/ws`, { headers: AUTH, perMessageDeflate: true });

  it("negotiates WebSocket perMessageDeflate while still enforcing maxPayload on inflated frames", async () => {
    const { origin } = await serve();
    const negotiated = await new Promise<string>((resolve, reject) => {
      const ws = deflateWs(origin);
      ws.on("upgrade", (res) => resolve(String(res.headers["sec-websocket-extensions"] ?? "")));
      ws.on("open", () => ws.close());
      ws.on("error", reject);
    });
    expect(negotiated).toContain("permessage-deflate");

    const closeCode = await new Promise<number>((resolve, reject) => {
      const ws = deflateWs(origin);
      ws.on("open", () => ws.send(JSON.stringify({ type: "ping", pad: "a".repeat(1_200_000) })));
      ws.on("close", resolve);
      ws.on("error", reject);
    });
    expect(closeCode).toBe(1009);
  });

  it("compresses a WebSocket message only from 1024 characters, and never the reconnect ticket", async () => {
    const big = { type: "error", message: "MoonAgentic ".repeat(400) } as const;
    const { origin } = await serve({
      connect: (c) => {
        c.send({ type: "pong" });
        c.send(big);
        c.send({ type: "pong" });
        return () => undefined;
      },
    });
    const read: { type: string }[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = deflateWs(origin);
      ws.on("message", (d) => {
        read.push(JSON.parse(String(d)) as { type: string });
        if (read.length >= 4) {
          ws.close();
          resolve();
        }
      });
      ws.on("error", reject);
    });
    const frames: { compressed: boolean; length: number }[] = [];
    const req =
      `GET /ws HTTP/1.1\r\nHost: ${origin}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
      `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n` +
      `Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits\r\nAuthorization: Bearer ${TOKEN}\r\n\r\n`;
    const extensions = await new Promise<string>((resolve, reject) => {
      const socket = connect(Number(origin.split(":")[1]), "127.0.0.1");
      let buf = Buffer.alloc(0);
      let answered: string | undefined;
      socket.on("connect", () => socket.write(req));
      socket.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (answered === undefined) {
          const end = buf.indexOf("\r\n\r\n");
          if (end < 0) return;
          answered =
            /sec-websocket-extensions: (.*)/i.exec(buf.subarray(0, end).toString())?.[1] ?? "";
          buf = buf.subarray(end + 4);
        }
        while (buf.length >= 2) {
          const low = buf[1]! & 0x7f;
          const at = low === 126 ? 4 : 2;
          if (buf.length < at) return;
          const len = low === 126 ? buf.readUInt16BE(2) : low;
          if (buf.length < at + len) return;
          if ((buf[0]! & 0x0f) === 1)
            frames.push({ compressed: (buf[0]! & 0x40) !== 0, length: len });
          buf = buf.subarray(at + len);
          if (frames.length >= 4) {
            socket.destroy();
            return resolve(answered);
          }
        }
      });
      socket.on("error", reject);
    });
    expect(extensions).toContain("permessage-deflate");
    expect(extensions).not.toContain("server_no_context_takeover");
    expect(read.map((m) => m.type)).toEqual(["pong", "error", "pong", "ws.ticket"]);
    expect(read[1]).toEqual(big);
    expect(frames.map((f) => f.compressed)).toEqual([false, true, false, false]);
    expect(frames[0]!.length).toBe(JSON.stringify({ type: "pong" }).length);
    expect(frames[1]!.length).toBeLessThan(JSON.stringify(big).length / 10);
    expect(frames[3]!.length).toBe(JSON.stringify(read[3]).length);
    expect(frames[3]!.length).toBeLessThan(1024);
  });

  it("says when its last words have left: a server stopped right after still delivered them", async () => {
    const big = { type: "error", message: "MoonAgentic ".repeat(400) } as const;
    const stopAfter = async (wait: boolean) => {
      const served = await serve({
        connect: (c) => {
          c.send(big);
          void (wait ? c.flushed!() : Promise.resolve()).then(() => served.cut());
          return () => undefined;
        },
      });
      const read: unknown[] = [];
      await new Promise<void>((resolve) => {
        const ws = deflateWs(served.origin);
        ws.on("message", (d) => read.push(JSON.parse(String(d))));
        ws.on("close", () => resolve());
        ws.on("error", () => resolve());
      });
      return read;
    };
    expect(await stopAfter(false)).toEqual([]);
    expect((await stopAfter(true))[0]).toEqual(big);
  });

  it("streams video uploads, sidecar frames, Range playback tickets, /lock cutoff, and CSP media-src", async () => {
    const s = await serve();
    const { images } = s.deps;
    const mp4 = Buffer.concat([
      Buffer.from([
        0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02,
        0x00, 0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
      ]),
      Buffer.from("0123456789abcdef".repeat(16)),
    ]);
    const jpg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    ]);

    // CSP allows blob: media for browser-side video frame extraction.
    const index = await s.call("/");
    expect(index.headers.get("content-security-policy")).toContain("media-src 'self' blob:");

    // Stream upload MP4 video.
    const up = await fetch(`http://${s.origin}/api/attachments`, {
      method: "POST",
      headers: {
        ...AUTH,
        "content-type": "video/mp4",
        "x-file-name": encodeURIComponent("demo.mp4"),
      },
      body: mp4,
    });
    expect(up.status).toBe(201);
    const created = (await up.json()) as { id: string; mime: string; size: number };
    expect(created).toMatchObject({ mime: "video/mp4", size: mp4.length });

    // Upload poster sidecar frame with video metadata.
    const frameRes = await fetch(`http://${s.origin}/api/attachments/${created.id}/frame`, {
      method: "POST",
      headers: {
        ...AUTH,
        "content-type": "image/jpeg",
        "x-frame-kind": "poster",
        "x-frame-at": "0.1",
        "x-video-meta": encodeURIComponent(
          JSON.stringify({ duration: 9.5, width: 1280, height: 720, hasAudio: false }),
        ),
      },
      body: jpg,
    });
    expect(frameRes.status).toBe(200);
    expect(await frameRes.json()).toMatchObject({
      id: created.id,
      duration: 9.5,
      width: 1280,
      height: 720,
      hasAudio: false,
      frames: [{ id: "poster", kind: "poster", at: 0.1 }],
    });

    images.bind("fil-video", [created.id]);

    // Fetch poster sidecar frame.
    const poster = await s.call(`/api/attachments/fil-video/${created.id}/poster`, {
      token: TOKEN,
    });
    expect(poster.status).toBe(200);
    expect(poster.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await poster.arrayBuffer())).toEqual(jpg);

    // Issue short-lived playback ticket and stream via HTTP Range without Bearer header.
    const ticketRes = await fetch(
      `http://${s.origin}/api/attachments/fil-video/${created.id}/ticket`,
      { method: "POST", headers: AUTH },
    );
    expect(ticketRes.status).toBe(200);
    const { url } = (await ticketRes.json()) as { url: string };
    expect(url).toMatch(/^\/api\/attachments\/t\//);

    const head = await fetch(`http://${s.origin}${url}`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("accept-ranges")).toBe("bytes");
    expect(head.headers.get("content-length")).toBe(String(mp4.length));
    expect(head.headers.get("cache-control")).toBe("private, no-store");

    const partial = await fetch(`http://${s.origin}${url}`, {
      headers: { range: "bytes=24-39" },
    });
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe(`bytes 24-39/${mp4.length}`);
    expect(Buffer.from(await partial.arrayBuffer())).toEqual(mp4.subarray(24, 40));

    const badRange = await fetch(`http://${s.origin}${url}`, {
      headers: { range: `bytes=${mp4.length + 10}-${mp4.length + 20}` },
    });
    expect(badRange.status).toBe(416);

    // Locked project cuts off ticket playback and frame reads immediately.
    const lockedUp = await fetch(`http://${s.origin}/api/attachments`, {
      method: "POST",
      headers: { ...AUTH, "content-type": "video/mp4", "x-file-name": "secret.mp4" },
      body: mp4,
    });
    const locked = (await lockedUp.json()) as { id: string };
    images.bind("verrouille", [locked.id]);
    const lockedTicket = await fetch(
      `http://${s.origin}/api/attachments/verrouille/${locked.id}/ticket`,
      { method: "POST", headers: AUTH },
    );
    expect(lockedTicket.status).toBe(404);
    const directTicket = images.issueTicket("verrouille", locked.id);
    expect(
      (await fetch(`http://${s.origin}/api/attachments/t/${directTicket.ticket}`)).status,
    ).toBe(404);
  });

  it("keeps the connection of a file refused midway, and lets its sender read why", async () => {
    const s = await serve();
    const [host, port] = s.origin.split(":");
    // One connection, kept: what follows a refusal is asked on the very one that was refused.
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    cleanup.add(() => agent.destroy());
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const send = (body: Buffer) =>
      new Promise<number>((resolve, reject) => {
        const req = request(
          {
            host,
            port: Number(port),
            path: "/api/attachments",
            method: "POST",
            agent,
            headers: {
              ...AUTH,
              "content-type": "application/octet-stream",
              "content-length": body.length,
            },
          },
          (res) => {
            res.resume();
            // Answered once the answer is read and the whole file has left: cut before that,
            // the sender has a network failure in place of the reason.
            res.on("end", () => {
              const done = () => resolve(res.statusCode ?? 0);
              if (req.writableFinished) done();
              else req.once("finish", done);
            });
          },
        );
        req.on("error", reject);
        req.end(body);
      });

    // Neither an image nor a video: refused at its first bytes, the rest still on its way.
    expect(await send(Buffer.alloc(1024 * 1024, 0x41))).toBe(415);
    expect(await send(png)).toBe(201);
    // An image far too heavy, of the weight a video may have: read to its end all the same.
    const heavy = Buffer.concat([png, Buffer.alloc(MAX_VIDEO_BYTES - 5 * 1024 * 1024)]);
    expect(await send(heavy)).toBe(413);
    expect(await send(png)).toBe(201);
  });

  it("survives an abrupt TCP reset on a rejected WebSocket upgrade without uncaughtException (#354)", async () => {
    const s = await serve();
    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => uncaught.push(err);
    process.on("uncaughtException", onUncaught);
    try {
      const port = Number(s.origin.split(":")[1]);
      await new Promise<void>((resolve) => {
        const sock = connect(port, "127.0.0.1", () => {
          sock.write(
            `GET /ws HTTP/1.1\r\nHost: ${s.origin}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
              `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
          );
          // Abrupt TCP RST right as the server rejects the unauthenticated upgrade.
          sock.resetAndDestroy();
          setTimeout(resolve, 80);
        });
        sock.on("error", () => undefined);
      });
      // Also test direct error emission on the server-side socket during upgrade.
      const res = await s.call("/", { token: TOKEN });
      expect(res.status).toBe(200);
      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtException", onUncaught);
    }
  });

  it("handles non-string tool objects and non-object JSON bodies on local bridge routes without crashing (#355)", async () => {
    const s = await serve();
    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => uncaught.push(err);
    process.on("uncaughtException", onUncaught);
    try {
      for (const route of [COORDINATOR_PATH, HERMES_PATH]) {
        const objTool = await fetch(`http://${s.origin}${route}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ tool: { toString: 1 } }),
        });
        expect([400, 401]).toContain(objTool.status);

        for (const bad of ["null", "[]", '"str"']) {
          const res = await fetch(`http://${s.origin}${route}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: bad,
          });
          expect(res.status).toBe(400);
        }
      }
      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtException", onUncaught);
    }
  });

  it("destroys rejected WebSocket upgrade sockets once the HTTP error finishes even if the client never closes", async () => {
    const s = await serve();
    const port = Number(s.origin.split(":")[1]);
    const closed = await new Promise<boolean>((resolve) => {
      const sock = connect({ port, host: "127.0.0.1", allowHalfOpen: true }, () => {
        sock.write(
          `GET /ws HTTP/1.1\r\nHost: ${s.origin}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
            `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
        );
      });
      // Keep client write-half open after server sends 401 FIN: server must destroy the socket.
      sock.on("data", () => {
        setTimeout(() => {
          s.server.getConnections((_err, count) => {
            sock.destroy();
            resolve(count === 0);
          });
        }, 120);
      });
      sock.on("error", () => undefined);
    });
    expect(closed).toBe(true);
  });
});
