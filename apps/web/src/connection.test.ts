import {
  MAX_FRAME_BYTES,
  MAX_MESSAGE_CHARS,
  type Snapshot,
  TOO_BIG_TO_SEND,
} from "@moonagentic/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as C from "./connection.ts";
import { Connection } from "./connection.ts";
import { HIDDEN_FRAME_MS } from "./frame.ts";
import {
  makeAgentItem,
  makeProject,
  makeSnapshot,
  makeThread,
  stubStorage,
} from "./test-helpers.ts";

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readonly url: string;
  readyState = 0;
  readonly sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(url: URL | string) {
    this.url = String(url);
    FakeWebSocket.instances.push(this);
  }
  send = (data: string) => void this.sent.push(data);
  open = () => ((this.readyState = 1), this.onopen?.());
  emitMessage = (data: string) => this.onmessage?.({ data });
  emit = (msg: unknown) => this.emitMessage(JSON.stringify(msg));
  close = () => undefined;
  closeNow = (code = 1006) => ((this.readyState = 3), this.onclose?.({ code }));
}

type FetchInit = { headers?: Record<string, string>; signal?: AbortSignal };
type FetchImpl = (input: string, init?: FetchInit) => Response | Promise<Response>;
type ConnOpts = { askTimeoutMs?: number; pingMs?: number };
interface EnvOptions {
  href?: string;
  token?: string | null;
  storage?: Record<string, string>;
  session?: Record<string, string>;
  withSession?: boolean;
  withWindow?: boolean;
  fakeTimers?: boolean;
  fetch?: FetchImpl;
}

const BASE = "http://127.0.0.1:4747";
const TOK_KEY = "moonagentic.token";
const OFF_KEY = "moonagentic.token.offered";
const DRAFT_KEY = "moonagentic.drafts";
const TIMEOUT_MSG = "Le serveur MoonAgentic n'a pas répondu à temps.";
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const timers = () => vi.getTimerCount();
const st = (c: Connection) => c.getState();
const wsList = () => FakeWebSocket.instances;
const lastWs = () => FakeWebSocket.instances.at(-1)!;
const pong = (s: FakeWebSocket) => s.emit({ type: "pong" });
const okTicket = (ticket: string) =>
  new Response(JSON.stringify({ ticket }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
const res = (status: number) => new Response(null, { status });
const bearer = (init?: FetchInit) => (init?.headers?.authorization ?? "").replace(/^Bearer /, "");
const sentOn = (s: FakeWebSocket) =>
  s.sent.map(
    (r) => JSON.parse(r) as { type: string; requestId?: string; sendId?: string; text?: string },
  );
const sentTypes = (s: FakeWebSocket) => sentOn(s).map((m) => m.type);
const sends = (s: FakeWebSocket) => sentOn(s).filter((m) => m.type === "thread.send");
const snap = (epoch?: string, over: Partial<Snapshot> = {}) => ({
  type: "snapshot",
  snapshot: { ...makeSnapshot(over), ...(epoch ? { epoch } : {}) },
});
const askSearch = (c: Connection, requestId: string, query = "z", ms?: number) =>
  c.ask({ type: "search", requestId, query }, ms);
const sendText = (c: Connection, text: string, sendId?: string, threadId = "t") =>
  c.send({ type: "thread.send", threadId, text, ...(sendId ? { sendId } : {}) });
const ticketOf = (s: FakeWebSocket) => new URL(s.url).searchParams.get("ticket");

function mockBrowserEnv(opts: EnvOptions = {}) {
  if (opts.fakeTimers !== false) vi.useFakeTimers();
  FakeWebSocket.instances = [];
  const initLocal: Record<string, string> = { ...opts.storage };
  const token = opts.token === undefined ? "secret-token" : opts.token;
  if (token !== null) initLocal[TOK_KEY] = token;
  const local = stubStorage("localStorage", initLocal);
  const setSpy = vi.spyOn(localStorage, "setItem");
  const tab =
    opts.withSession || opts.session ? stubStorage("sessionStorage", opts.session ?? {}) : null;
  const replaced: string[] = [];
  vi.stubGlobal("location", { href: opts.href ?? `${BASE}/` });
  vi.stubGlobal("history", {
    state: null,
    replaceState: (_s: unknown, _t: string, u: URL) => replaced.push(u.href),
  });
  const winListeners = new Map<string, ((e?: unknown) => void)[]>();
  if (opts.withWindow) {
    const on = (t: string, fn: (e?: unknown) => void) =>
      winListeners.set(t, [...(winListeners.get(t) ?? []), fn]);
    vi.stubGlobal("window", { addEventListener: on });
    vi.stubGlobal("document", { addEventListener: () => undefined, visibilityState: "visible" });
  }
  let tickets = 0;
  const defFetch = async (u: string) =>
    u === "/api/ws-ticket" ? okTicket(`ticket-${++tickets}`) : res(204);
  const fetchMock = vi.fn(opts.fetch ?? defFetch);
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("WebSocket", FakeWebSocket);
  return {
    local,
    tab,
    replaced,
    fetchMock,
    saved: () => setSpy.mock.calls as [string, string][],
    emitWin: (t: string, e?: unknown) => winListeners.get(t)?.forEach((fn) => fn(e)),
  };
}

async function setupConn(options: ConnOpts = {}, envOpts: EnvOptions = {}, open = false) {
  const env = mockBrowserEnv(envOpts);
  const conn = new Connection({ pingMs: 0, ...options });
  await tick();
  const socket = lastWs();
  if (open) socket.open();
  return { conn, socket, env };
}
const openConn = (options: ConnOpts = {}, envOpts: EnvOptions = {}) =>
  setupConn(options, envOpts, true);
const expectTimeout = async (promise: Promise<unknown>, ms: number) => {
  const rejected = expect(promise).rejects.toThrow(TIMEOUT_MSG);
  await tick(ms - 1);
  expect(timers()).toBe(1);
  await tick(1);
  await rejected;
  expect(timers()).toBe(0);
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("readTokens and link-token onboarding", () => {
  const BAD = "/t/abc#token=%E2%80%AEjeton";
  it.each<[string, string | null, string | null, string]>([
    ["/reglages/remote#token=frag-123&k=v", "kept-000", "frag-123", "/reglages/remote#k=v"],
    ["/?token=old-456", null, "old-456", "/"],
    [BAD, "kept-000", null, "/t/abc"],
  ])("readTokens scrubs %s without saving", (path, kept, offered, cleaned) => {
    const env = mockBrowserEnv({ href: `${BASE}${path}`, token: kept, fakeTimers: false });
    expect(C.readTokens()).toEqual({ offered, kept });
    expect([env.saved(), env.replaced]).toEqual([[], [`${BASE}${cleaned}`]]);
  });

  type Str = string | null;
  const linkCases: [string, Str, string, Str, string[], Str, Str][] = [
    ["/#token=new-token", "old-token", "new-token", null, ["new-token"], "new-token", "new-token"],
    [
      "/t/abc#token=agent-tok",
      "owner-tok",
      "owner-tok",
      null,
      ["agent-tok", "owner-tok"],
      null,
      "owner-tok",
    ],
    ["/#token=wrong", null, "owner-tok", null, ["wrong"], null, null],
    ["/t/abc", null, "new-token", "new-token", ["new-token"], "new-token", "new-token"],
    [BAD, null, "new-token", "new-token", ["new-token"], "new-token", "new-token"],
  ];
  it.each(linkCases)(
    "link token %s",
    async (path, kept, valid, offered, triedExp, savedTok, accepted) => {
      const tried: string[] = [];
      const env = mockBrowserEnv({
        href: `${BASE}${path}`,
        token: kept,
        withSession: true,
        session: offered ? { [OFF_KEY]: offered } : {},
        fetch: async (u, init) => {
          if (u !== "/api/ws-ticket") return res(204);
          const given = bearer(init);
          tried.push(given);
          return given === valid ? okTicket(`ticket-for-${given}`) : res(401);
        },
      });
      const conn = new Connection({ pingMs: 0 });
      await tick();
      expect([tried, env.saved(), env.tab!.size]).toEqual([
        triedExp,
        savedTok ? [[TOK_KEY, savedTok]] : [],
        0,
      ]);
      if (!accepted) {
        expect([st(conn).status, wsList().length]).toEqual(["unauthorized", 0]);
      } else {
        expect(st(conn).status).not.toBe("unauthorized");
        expect(lastWs().url).toContain(`ticket=ticket-for-${accepted}`);
        expect(conn.getToken()).toBe(accepted);
      }
    },
  );

  it("holds offered token in sessionStorage while pending, and saves only once reachable", async () => {
    const pending = mockBrowserEnv({
      href: `${BASE}/#token=new-token`,
      token: "old-token",
      withSession: true,
      fetch: () => new Promise<Response>(() => undefined),
    });
    new Connection({ pingMs: 0 });
    await tick();
    expect([pending.saved(), [...pending.tab!]]).toEqual([[], [[OFF_KEY, "new-token"]]]);
    let reachable = false;
    const retry = mockBrowserEnv({
      href: `${BASE}/#token=new-token`,
      token: null,
      fetch: async () => {
        if (!reachable) throw new TypeError("Failed to fetch");
        return okTicket("ticket-1");
      },
    });
    const conn = new Connection({ pingMs: 0 });
    await tick();
    expect([st(conn).status, retry.saved()]).toEqual(["closed", []]);
    reachable = true;
    await tick(1_000);
    expect([retry.saved(), wsList().length]).toEqual([[[TOK_KEY, "new-token"]], 1]);

    mockBrowserEnv({ href: `${BASE}/#token=priv-tok`, token: null });
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("private");
    });
    const priv = new Connection({ pingMs: 0 });
    await tick();
    expect(priv.getToken()).toBe("priv-tok");
  });
});

describe("Connection heartbeat, wake, and notices", () => {
  it.each([
    ["401 from /api/ws-ticket", "bad-token", () => res(401), true],
    ["non-ASCII token without fetch", "…", () => res(200), false],
  ])("marks unauthorized on %s", async (_label, token, fetch, callsFetch) => {
    const env = mockBrowserEnv({ token, fetch });
    const conn = new Connection({ pingMs: 0 });
    await tick();
    expect([st(conn).status, wsList().length]).toEqual(["unauthorized", 0]);
    if (!callsFetch) expect(env.fetchMock).not.toHaveBeenCalled();
  });

  it("uses single-use ticket URL, pings while open, and reconnects on missed pong", async () => {
    const { conn, socket } = await openConn({ pingMs: C.PING_MS });
    expect(socket.url).toBe("ws://127.0.0.1:4747/ws?ticket=ticket-1");
    expect(socket.url).not.toContain("secret-token");
    await tick(C.PING_MS);
    expect(sentTypes(socket)).toEqual(["ping"]);
    pong(socket);
    await tick(C.PONG_TIMEOUT_MS);
    expect(st(conn).status).toBe("open");
    await tick(C.PING_MS);
    expect(st(conn).status).toBe("closed");
    await tick(1_000);
    expect(wsList()).toHaveLength(2);
    socket.closeNow();
    await tick();
    expect(wsList()).toHaveLength(2);
  });

  it("retries immediately on wake and replaces silently dropped socket on return", async () => {
    const { conn, socket } = await openConn();
    socket.closeNow();
    await tick(1_000);
    lastWs().closeNow();
    await tick();
    const before = wsList().length;
    conn.wake();
    await tick();
    expect(wsList()).toHaveLength(before + 1);
    lastWs().open();
    expect(st(conn).status).toBe("open");
    conn.wake();
    expect(sentTypes(lastWs())).toEqual(["ping"]);
    const { conn: c2, socket: s2 } = await openConn({ pingMs: C.PING_MS });
    await tick(C.PING_MS);
    c2.wake();
    expect(sentTypes(s2).filter((t) => t === "ping")).toHaveLength(2);
    await tick(C.WAKE_PONG_MS + 10);
    expect(wsList()).toHaveLength(2);
    expect(C.WAKE_PONG_MS).toBeLessThan(C.PONG_TIMEOUT_MS);
    const next = wsList()[1]!;
    next.open();
    c2.wake();
    pong(next);
    await tick(C.WAKE_PONG_MS * 2);
    expect([wsList().length, st(c2).status]).toEqual([2, "open"]);
  });

  it("auto-dismisses notices with own timers and clears NOT_SENT once reconnected", async () => {
    const { conn, socket } = await openConn();
    conn.notify("MoonAgentic verrouillé");
    await tick(C.noticeMs("MoonAgentic verrouillé") - 1);
    expect(st(conn).notice).toBe("MoonAgentic verrouillé");
    conn.notify("secret verrouillé");
    await tick(C.noticeMs("secret verrouillé") - 1);
    expect(st(conn).notice).toBe("secret verrouillé");
    await tick(1);
    expect(st(conn).notice).toBeNull();
    conn.notify("Branche poussée");
    await tick(1_000);
    conn.dismissNotice();
    conn.notify("Déverrouillé");
    await tick(C.noticeMs("Déverrouillé") - 1);
    expect([st(conn).notice, C.noticeMs("x".repeat(200))]).toEqual(["Déverrouillé", 10_000]);
    expect(C.noticeMs("x".repeat(80))).toBeGreaterThan(C.noticeMs("x"));
    socket.closeNow();
    await tick();
    expect([conn.send({ type: "thread.cancel", threadId: "t" }), st(conn).notice]).toEqual([
      false,
      C.notSent(),
    ]);
    conn.dismissNotice();
    expect([conn.send({ type: "thread.open", threadId: "t" }), st(conn).notice]).toEqual([
      false,
      null,
    ]);
    conn.send({ type: "thread.cancel", threadId: "t" });
    await tick(1_000);
    lastWs().open();
    expect(st(conn).notice).toBeNull();
  });
});

const create = {
  type: "thread.create" as const,
  requestId: "req-1",
  projectId: "p",
  agentId: "demo",
  permissionMode: "full" as const,
  text: "Corrige le bug et pousse",
};
describe("Connection requests, epochs, limits, and timelines", () => {
  const creates = (s: FakeWebSocket) => sentOn(s).filter((m) => m.type === "thread.create");

  it("refcounts thread.open/leave and handles default, injectable, per-call, and long ask timeouts", async () => {
    expect([C.ASK_TIMEOUT_MS, C.askTimeoutFor("search")]).toEqual([60_000, 60_000]);
    expect(C.askTimeoutFor("project.clone")).toBeGreaterThan(15 * 60_000);
    expect(C.askTimeoutFor("workspace.ship")).toBeGreaterThan(5 * 60_000);
    expect(C.askTimeoutFor("workspace.mergePr")).toBeGreaterThan(2 * 60_000);
    expect(C.askTimeoutFor("artifacts.delete")).toBe(C.askTimeoutFor("artifacts.list"));
    expect(C.askTimeoutFor("workspace.mergePr", 10 * 60_000)).toBe(10 * 60_000);

    const { conn, socket } = await openConn();
    const nonPing = () => sentOn(socket).filter((m) => m.type !== "ping");
    conn.send({ type: "thread.open", threadId: "t" });
    conn.send({ type: "thread.open", threadId: "t" });
    conn.send({ type: "thread.leave", threadId: "t" });
    expect(nonPing().map((m) => m.type)).toEqual(["thread.open", "thread.open"]);
    conn.send({ type: "thread.leave", threadId: "t" });
    expect(nonPing().at(-1)).toEqual({ type: "thread.leave", threadId: "t" });

    await expectTimeout(askSearch(conn, "req-default", "test"), 60_000);
    expect(() =>
      socket.emit({ type: "searched", requestId: "req-default", hits: [] }),
    ).not.toThrow();
    let shipErr: unknown;
    const shipReq = {
      type: "workspace.ship" as const,
      requestId: "req-ship",
      threadId: "t1",
      message: "m",
      pr: true,
      files: ["a.ts"],
    };
    const ship = conn.request(shipReq).catch((e: unknown) => ((shipErr = e), undefined));
    await tick(5 * 60_000);
    expect(shipErr).toBeUndefined();
    socket.emit({ type: "shipped", requestId: "req-ship", url: "https://github.com/o/r/pull/1" });
    await expect(ship).resolves.toBe("https://github.com/o/r/pull/1");
    expect(shipErr).toBeUndefined();

    const { conn: c2, socket: s2 } = await openConn({ askTimeoutMs: 500 });
    await expectTimeout(askSearch(c2, "req-1", "a"), 500);
    await expectTimeout(askSearch(c2, "req-2", "b", 150), 150);
    const ok = askSearch(c2, "req-ok", "x");
    expect(timers()).toBe(1);
    s2.emit({ type: "searched", requestId: "req-ok", hits: [] });
    await expect(ok).resolves.toEqual({ type: "searched", requestId: "req-ok", hits: [] });
    expect(timers()).toBe(0);
    const err = expect(askSearch(c2, "req-err", "y")).rejects.toThrow("Refusé");
    expect(timers()).toBe(1);
    s2.emit({ type: "error", requestId: "req-err", message: "Refusé" });
    await err;
    expect(timers()).toBe(0);
    await tick(2_000);
    expect(timers()).toBe(0);
  });

  it("replays a request on same epoch, and rejects on new epoch or timeout while closed", async () => {
    const { conn, socket } = await openConn({ askTimeoutMs: 5_000 });
    socket.emit(snap("run-1"));
    const asked = conn.request(create);
    socket.closeNow();
    expect(st(conn).status).toBe("closed");
    await tick(1_000);
    const next = lastWs();
    expect(next).not.toBe(socket);
    next.open();
    expect(creates(next)).toEqual([]);
    next.emit(snap("run-1"));
    expect(creates(next)).toEqual([create]);
    next.emit({ type: "created", requestId: "req-1", id: "t-1" });
    await expect(asked).resolves.toBe("t-1");
    const rej2 = expect(conn.request(create)).rejects.toThrow(C.lostUnknown());
    next.closeNow();
    await tick(1_000);
    const third = lastWs();
    third.open();
    third.emit(snap("run-2"));
    await rej2;
    expect([creates(third), timers()]).toEqual([[], 0]);
    const rej3 = expect(askSearch(conn, "req-close")).rejects.toThrow(C.lostUnknown());
    third.closeNow();
    expect(st(conn).status).toBe("closed");
    await tick(5_000);
    await rej3;
  });

  // Review of PR #283: refused at /api/auth (4001) or reconnection ticket (1006).
  it.each<[string, number, (u: string) => boolean, number]>([
    ["/api/auth immediately on 4001", 4001, () => true, 0],
    ["/api/auth after 4001", 4001, () => true, 10_000],
    ["reconnection ticket after 1006", 1006, (u) => u === "/api/ws-ticket", 10_000],
  ])("rejects pending requests when refused at %s", async (_name, code, refuses, advanceMs) => {
    const { conn, socket } = await openConn({ askTimeoutMs: 60_000 });
    socket.emit(snap("run-1"));
    const rejected = expect(askSearch(conn, "q")).rejects.toThrow(C.lostUnknown());
    const failFetch = vi.fn(async (u: string) => res(refuses(u) ? 401 : 204));
    vi.stubGlobal("fetch", failFetch);
    socket.closeNow(code);
    if (advanceMs > 0) await tick(advanceMs);
    await rejected;
    expect([st(conn).status, timers()]).toEqual(["unauthorized", 0]);
  });

  it("blocks over-limit messages, rejects offline ask without timers, and ignores malformed JSON", async () => {
    const { conn: offline } = await setupConn({ askTimeoutMs: 5_000 });
    const before = timers();
    await expect(askSearch(offline, "req-offline", "w")).rejects.toThrow(C.notSent());
    expect(st(offline).notice).toBe(C.notSent());
    offline.dismissNotice();
    expect(timers()).toBe(before);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { conn, socket } = await openConn({ askTimeoutMs: 1_000 });
    const tooLong = "Message trop long : 200 000 caractères au plus.";
    expect([
      sendText(conn, "x".repeat(MAX_MESSAGE_CHARS + 1)),
      st(conn).notice,
      sends(socket),
    ]).toEqual([false, tooLong, []]);
    const qReq = {
      type: "thread.queue" as const,
      requestId: "q",
      threadId: "t",
      text: "x".repeat(MAX_MESSAGE_CHARS + 1),
    };
    await expect(conn.ask(qReq)).rejects.toThrow(tooLong);
    expect(sentTypes(socket)).not.toContain("thread.queue");
    conn.dismissNotice();
    expect([
      sendText(conn, "x".repeat(MAX_MESSAGE_CHARS)),
      sends(socket).length,
      st(conn).notice,
    ]).toEqual([true, 1, null]);
    expect(() => socket.emitMessage("{trame invalide")).not.toThrow();
    expect(() => socket.emitMessage("null")).not.toThrow();
    expect([warn.mock.calls.length, st(conn).status]).toEqual([1, "open"]);
    const ok = askSearch(conn, "req-after", "ok");
    socket.emit({ type: "searched", requestId: "req-after", hits: [] });
    await expect(ok).resolves.toEqual({ type: "searched", requestId: "req-after", hits: [] });
  });

  it("resumes a thread with its since mark and batches append notifications once per frame", async () => {
    const { conn, socket } = await openConn();
    conn.send({ type: "thread.open", threadId: "t1" });
    expect(sentOn(socket)).toEqual([{ type: "thread.open", threadId: "t1" }]);
    const init = [makeAgentItem("i8", "Huit"), makeAgentItem("i9", "Neuf")];
    socket.emit({
      type: "items",
      threadId: "t1",
      items: init,
      first: 8,
      earlier: 7,
      epoch: "e1",
      rev: 3,
    });
    socket.emit({ type: "append", threadId: "t1", itemId: "i9", text: " !", rev: 4 });
    socket.closeNow();
    await tick(1_000);
    const again = lastWs();
    expect(again).not.toBe(socket);
    again.open();
    expect(sentOn(again)).toEqual([
      { type: "thread.open", threadId: "t1", since: { epoch: "e1", rev: 4, first: 8 } },
    ]);
    const ch = [{ item: makeAgentItem("i10", "Dix"), seq: 10 }];
    again.emit({ type: "changes", threadId: "t1", items: ch, rev: 6 });
    const texts = () => st(conn).items["t1"]!.map((i) => (i as { text: string }).text);
    expect(texts()).toEqual(["Huit", "Neuf !", "Dix"]);
    expect(st(conn).held["t1"]).toEqual({ first: 8, earlier: 7, epoch: "e1", rev: 6 });
    conn.send({ type: "thread.leave", threadId: "t1" });
    conn.send({ type: "thread.open", threadId: "t1" });
    expect(sentOn(again).at(-1)).toEqual({
      type: "thread.open",
      threadId: "t1",
      since: { epoch: "e1", rev: 6, first: 8 },
    });
    let told = 0;
    conn.subscribe(() => (told += 1));
    for (const text of ["Bon", "jour", " à", " toi"])
      again.emit({ type: "append", threadId: "t1", itemId: "i10", text, rev: 7 });
    expect([texts().at(-1), told]).toEqual(["DixBonjour à toi", 0]);
    await tick(HIDDEN_FRAME_MS);
    expect(told).toBe(1);
    await tick(HIDDEN_FRAME_MS * 5);
    expect(told).toBe(1);
    again.emit({ type: "append", threadId: "t1", itemId: "i10", text: ".", rev: 8 });
    again.emit({ type: "thread", thread: makeThread({ id: "t1", status: "idle" }) });
    expect([told, texts().at(-1)]).toEqual([2, "DixBonjour à toi."]);
    await tick(HIDDEN_FRAME_MS * 5);
    expect(told).toBe(2);
  });
});

it("keeps the strictest notification choice across rapid edits and ignores earlier receipts", async () => {
  const { conn, socket } = await openConn();
  socket.emit(snap("start"));
  const initial = conn.notificationSettings();
  const edit = (hideContent: boolean) => {
    conn.saveNotificationSettings({ ...conn.notificationSettings(), hideContent });
    const sent = JSON.parse(socket.sent.at(-1)!);
    expect(sent.type).toBe("notifications.set");
    return { type: "notifications", changeId: sent.changeId, settings: sent.settings };
  };
  const mask = edit(true);
  expect(conn.notificationSettings().hideContent).toBe(true);
  expect(st(conn).notificationEdit?.hideContent).toBe(true);
  expect(st(conn).notifications).toBe(initial);
  const reveal = edit(false);
  expect(reveal.changeId).not.toBe(mask.changeId);
  expect(conn.notificationSettings().hideContent).toBe(false);
  expect(st(conn).notificationEdit?.hideContent).toBe(true);
  socket.emit(mask);
  expect(conn.notificationSettings().hideContent).toBe(false);
  socket.emit({ ...reveal, changeId: "another-window" });
  expect(st(conn).notificationEdit?.hideContent).toBe(true);
  socket.emit(reveal);
  expect(st(conn).notificationEdit).toBeUndefined();
  expect(st(conn).notifications.hideContent).toBe(false);
  edit(true);
  socket.closeNow();
  expect(st(conn).notificationEdit).toBeUndefined();
  conn.saveNotificationSettings({ ...initial, hideContent: true });
  expect(st(conn).notificationEdit).toBeUndefined();
});

it("tracks every decision during a burst, coalesces paints and flushes on project removal", async () => {
  const { conn, socket } = await openConn();
  socket.emit(snap("start"));
  const thread = makeThread({ id: "pending" });
  const transitions: string[] = [];
  const views = vi.fn();
  const off = conn.onTransition(() =>
    transitions.push(st(conn).threads.find((t) => t.id === thread.id)?.status ?? "gone"),
  );
  conn.subscribe(views);
  for (let i = 0; i < 50; i++) {
    socket.emit({ type: "thread", thread: { ...thread, status: "waiting" } });
    socket.emit({ type: "thread", thread: { ...thread, status: "idle" } });
  }
  expect(transitions).toEqual(Array.from({ length: 50 }, () => ["waiting", "idle"]).flat());
  expect(views).toHaveBeenCalledTimes(1);
  await tick(HIDDEN_FRAME_MS);
  expect(views).toHaveBeenCalledTimes(2);
  off();
  socket.emit({ type: "thread", thread: { ...thread, status: "waiting" } });
  socket.emit({ type: "thread", thread: { ...thread, status: "error" } });
  expect(views).toHaveBeenCalledTimes(3);
  socket.emit({ type: "projectRemoved", projectId: thread.projectId });
  expect(views).toHaveBeenCalledTimes(4);
  expect(st(conn).threads.some((t) => t.id === thread.id)).toBe(false);
  await tick(HIDDEN_FRAME_MS * 2);
  expect(views).toHaveBeenCalledTimes(4);
  expect(transitions).toHaveLength(100);
});

// Audit of 2026-11-25, N25.
describe("silent drops, frame byte limits, and confirmation tracking", () => {
  it("uses a fresh ticket after every desktop wake and never replays requests, decisions or text", async () => {
    const { conn, socket, env } = await openConn();
    let live = socket;
    for (let i = 0; i < 30; i++) {
      live.emit(snap("same"));
      live.emit({ type: "ws.ticket", ticket: "cached", ttlMs: 600000 });
      expect(sendText(conn, "pending " + i)).toBe(true);
      expect(
        conn.send({ type: "permission.respond", threadId: "t", itemId: "r", optionId: "allow" }),
      ).toBe(true);
      const rejected = expect(conn.request(create)).rejects.toThrow(C.lostUnknown());
      expect(conn.desktopSleep()).toBe(3);
      await rejected;
      live.closeNow();
      env.emitWin("focus");
      await tick(2000);
      expect(lastWs()).toBe(live);
      expect(st(conn).ready).toBe(false);
      conn.desktopResume();
      await tick();
      const next = lastWs();
      expect(next).not.toBe(live);
      expect(next.url).not.toContain("cached");
      next.open();
      next.emit(snap("same"));
      expect(sentTypes(next)).toEqual([]);
      expect(st(conn).ready).toBe(true);
      live = next;
    }
  });

  it("replays single or 120 unconfirmed actions identically on the next connection", async () => {
    const { conn, socket } = await openConn();
    expect(sendText(conn, "Bonjour")).toBe(true);
    const [sent, ping] = sentOn(socket);
    expect(sent).toMatchObject({ type: "thread.send", text: "Bonjour" });
    expect([Boolean(sent!.sendId), ping]).toEqual([true, { type: "ping" }]);
    await tick(C.CONFIRM_MS);
    expect(st(conn).status).not.toBe("open");
    await tick(10);
    const next = lastWs();
    expect(next).not.toBe(socket);
    next.open();
    expect(sends(next)[0]).toEqual(sent);
    pong(next);
    for (let i = 0; i < 120; i += 1) expect(sendText(conn, `m${i}`)).toBe(true);
    await tick(C.CONFIRM_MS + 10);
    const third = lastWs();
    expect(third).not.toBe(next);
    third.open();
    expect(sends(third).map((m) => m.text)).toEqual(Array.from({ length: 120 }, (_, i) => `m${i}`));
  });

  // Review of PR #283: measures exact frame bytes including sendId.
  it("enforces MAX_FRAME_BYTES with sendId included and rejects oversized frames", async () => {
    const { conn, socket } = await openConn();
    const sized = (msg: { text: string }, bytes: number) => {
      const room = bytes - JSON.stringify({ ...msg, text: "" }).length;
      return "\u001b".repeat(Math.floor(room / 6)) + "x".repeat(room % 6);
    };
    const exact = { type: "thread.send" as const, threadId: "t", text: "", sendId: "gros" };
    exact.text = sized(exact, MAX_FRAME_BYTES);
    expect(new TextEncoder().encode(JSON.stringify(exact)).byteLength).toBe(MAX_FRAME_BYTES);
    expect([conn.send(exact), socket.sent.includes(JSON.stringify(exact))]).toEqual([true, true]);
    expect(conn.send({ ...exact, text: `${exact.text}x`, sendId: "trop" })).toBe(false);
    expect([st(conn).notice, socket.sent.some((f) => f.includes('"trop"'))]).toEqual([
      TOO_BIG_TO_SEND,
      false,
    ]);
    conn.dismissNotice();
    const bare = { type: "thread.send" as const, threadId: "t", text: "" };
    bare.text = sized(bare, MAX_FRAME_BYTES - 10);
    const before = socket.sent.length;
    expect([conn.send(bare), st(conn).notice, socket.sent.length]).toEqual([
      false,
      TOO_BIG_TO_SEND,
      before,
    ]);
    const { conn: c2, socket: s2 } = await openConn();
    expect(sendText(c2, "\u001b".repeat(MAX_MESSAGE_CHARS), "gros")).toBe(false);
    expect([st(c2).notice, c2.waitsForConfirmation("gros"), s2.sent]).toEqual([
      TOO_BIG_TO_SEND,
      false,
      [],
    ]);
    const files = Array.from({ length: 5000 }, (_, i) => `${"d/".repeat(110)}${i}`);
    const big = {
      type: "workspace.ship" as const,
      requestId: "s",
      threadId: "t",
      message: "m",
      pr: false,
      files,
    };
    await expect(c2.ask(big)).rejects.toThrow(TOO_BIG_TO_SEND);
    expect(s2.sent).toEqual([]);
    c2.dismissNotice();
    expect([sendText(c2, "é".repeat(MAX_MESSAGE_CHARS)), sends(s2).length]).toEqual([true, 1]);
  });

  it("tracks confirmation per pong, resets deadline on partial confirm, and replays ordered actions", async () => {
    const { conn, socket } = await openConn();
    conn.send({ type: "permission.respond", threadId: "t", itemId: "p", optionId: "oui" });
    const sendId = sentOn(socket)[0]!.sendId!;
    expect(conn.waitsForConfirmation(sendId)).toBe(true);
    pong(socket);
    expect(conn.waitsForConfirmation(sendId)).toBe(false);
    expect(conn.confirmedSince(sendId)).toBeTypeOf("number");
    await tick(C.CONFIRM_MS * 2);
    expect(wsList()).toHaveLength(1);
    socket.closeNow();
    await tick(1_000);
    lastWs().open();
    expect(sentTypes(lastWs())).not.toContain("permission.respond");

    const { conn: c2, socket: s2 } = await openConn({ pingMs: C.PING_MS });
    await tick(C.PING_MS);
    c2.send({ type: "question.respond", threadId: "t", itemId: "q", answers: [{ picks: ["a"] }] });
    const qId = sentOn(s2).find((m) => m.type === "question.respond")!.sendId!;
    pong(s2);
    expect(c2.waitsForConfirmation(qId)).toBe(true);
    pong(s2);
    expect(c2.waitsForConfirmation(qId)).toBe(false);

    const { conn: c3, socket: s3 } = await openConn();
    sendText(c3, "Un");
    const firstId = sentOn(s3)[0]!.sendId!;
    await tick(C.CONFIRM_MS - 500);
    sendText(c3, "Deux");
    const secondId = sends(s3).find((m) => m.text === "Deux")!.sendId!;
    await tick(400);
    pong(s3);
    expect([c3.waitsForConfirmation(firstId), c3.waitsForConfirmation(secondId)]).toEqual([
      false,
      true,
    ]);
    await tick(1_000);
    expect([wsList().length, st(c3).status]).toEqual([1, "open"]);
    await tick(C.CONFIRM_MS);
    expect(wsList()).toHaveLength(2);
    const n3 = wsList()[1]!;
    n3.open();
    expect(sends(n3).map((m) => m.text)).toEqual(["Deux"]);

    const { conn: c4, socket: s4 } = await openConn();
    c4.send({ type: "thread.setArchived", threadId: "t", archived: false });
    sendText(c4, "Relance");
    await tick(C.CONFIRM_MS + 10);
    const n4 = lastWs();
    expect(n4).not.toBe(s4);
    n4.open();
    expect(sentTypes(n4).filter((t) => t !== "ping")).toEqual([
      "thread.setArchived",
      "thread.send",
    ]);

    const { conn: c5, socket: s5 } = await setupConn();
    await tick(10_000);
    expect(st(c5).status).toBe("closed");
    s5.open();
    expect(st(c5).status).toBe("closed");
  });
});

describe("tickets, revocation, renewal, drafts, and initial page load", () => {
  it("reuses fresh spare tickets, fetches expired/used ones, and aborts silent ticket hangs", async () => {
    const { socket } = await openConn();
    socket.emit({ type: "ws.ticket", ticket: "spare-1", ttlMs: 60_000 });
    const asked = vi.mocked(fetch).mock.calls.length;
    socket.closeNow();
    await tick(1_000);
    expect(lastWs()).not.toBe(socket);
    expect([ticketOf(lastWs()), vi.mocked(fetch).mock.calls.length]).toEqual(["spare-1", asked]);

    const { socket: s2 } = await openConn();
    s2.emit({ type: "ws.ticket", ticket: "spare-1", ttlMs: 10_000 });
    await tick(6_000);
    s2.closeNow();
    await tick(1_000);
    const next = lastWs();
    expect(ticketOf(next)).toMatch(/^ticket-/);
    next.closeNow();
    await tick(5_000);
    expect(ticketOf(lastWs())).toMatch(/^ticket-/);

    let tries = 0;
    mockBrowserEnv({
      fetch: (u, init) =>
        new Promise<Response>((resolve, reject) => {
          if (u !== "/api/ws-ticket") return resolve(res(204));
          if (++tries > 3) return resolve(okTicket("t2"));
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });
    const conn = new Connection({ pingMs: 0 });
    await tick(3 * C.TICKET_TIMEOUT_MS + 100);
    expect(tries).toBe(4);
    lastWs().open();
    expect(st(conn).status).toBe("open");
  });

  // Audit of 2026-11-25, N30.
  it.each(["receipt", "close"] as const)(
    "ends a confirmed revocation immediately even if the network fails after %s",
    async (signal) => {
      const { conn, socket, env } = await openConn(
        {},
        {
          token: "device-1",
          storage: { [DRAFT_KEY]: JSON.stringify({ d: { text: "confidentiel", at: 1 } }) },
          fetch: async (u) => {
            if (u === "/api/ws-ticket") return okTicket("device-1");
            throw new Error("offline");
          },
        },
      );
      socket.emit(snap("epoch", { pairedDevice: true, threads: [makeThread({ id: "work" })] }));
      sendText(conn, "pending");
      if (signal === "receipt") socket.emit({ type: "device.removed", receipt: "x".repeat(43) });
      else socket.closeNow(4003);
      await tick(50);
      expect(st(conn).status).toBe("unauthorized");
      expect(conn.getToken()).toBe("");
      expect(st(conn).threads).toEqual([]);
      expect(conn.outstanding()).toBe(0);
      expect(env.local.has(TOK_KEY)).toBe(false);
      expect(env.local.has(DRAFT_KEY)).toBe(false);
      expect(
        env.fetchMock.mock.calls.filter(([url]) => url === "/api/revocation/ack"),
      ).toHaveLength(signal === "receipt" ? 1 : 0);
      await tick(30000);
      expect(FakeWebSocket.instances).toHaveLength(1);
    },
  );

  it("never acknowledges a cleanup when local storage retains a draft or an old version", async () => {
    for (const key of [DRAFT_KEY, "moonagentic.draftVersion.pending"]) {
      const { conn, socket, env } = await openConn(
        {},
        { token: "live-phone", storage: { [key]: "stuck" } },
      );
      socket.emit(snap("epoch", { pairedDevice: true }));
      vi.spyOn(localStorage, "removeItem").mockImplementation((item) => {
        if (item !== key) env.local.delete(item);
      });
      socket.emit({ type: "device.removed", receipt: "x".repeat(43) });
      expect(st(conn).status).toBe("unauthorized");
      expect(env.local.has(key)).toBe(true);
      expect(env.fetchMock.mock.calls.some(([url]) => url === "/api/revocation/ack")).toBe(false);
    }
  });

  it("erases every local database without loading a chunk, and only then acknowledges", async () => {
    // The host was updated or its network cut: no other part of the app loads any more.
    const chunks = ["./preparation/file-store.ts", "./studio/storage.ts", "./backup/profiles.ts"];
    for (const chunk of chunks)
      vi.doMock(chunk, () => {
        throw new Error("Failed to fetch dynamically imported module");
      });
    try {
      for (const refused of [false, true]) {
        const erased: { name: string; done: { onsuccess?: () => void; onerror?: () => void } }[] =
          [];
        vi.stubGlobal("indexedDB", {
          deleteDatabase(name: string) {
            const done = {};
            erased.push({ name, done });
            return done;
          },
        });
        const { conn, socket, env } = await openConn({}, { token: "live-phone" });
        const acks = () =>
          env.fetchMock.mock.calls.filter(([url]) => url === "/api/revocation/ack").length;
        socket.emit(snap("epoch", { pairedDevice: true }));
        socket.emit({ type: "device.removed", receipt: "x".repeat(43) });
        await tick(50);
        expect(st(conn).status).toBe("unauthorized");
        expect(erased.map((e) => e.name).sort()).toEqual([
          "moonagentic.artifact-studio",
          "moonagentic.local-media",
          "moonagentic.read-only-profiles",
        ]);
        // Another window still holds one: nothing is said to be erased yet.
        for (const { done } of erased.slice(1)) done.onsuccess?.();
        await tick(50);
        expect(acks()).toBe(0);
        if (refused) erased[0]!.done.onerror?.();
        else erased[0]!.done.onsuccess?.();
        await tick(50);
        expect(acks()).toBe(refused ? 0 : 1);
      }
    } finally {
      for (const chunk of chunks) vi.doUnmock(chunk);
    }
  });

  it("never resends the revoked connection's actions under another tab's new token", async () => {
    const { conn, socket, env } = await openConn({}, { token: "old-device", withWindow: true });
    socket.emit(snap("epoch", { pairedDevice: true }));
    sendText(conn, "pending on old device");
    env.local.set(TOK_KEY, "fresh-device");
    env.local.set(DRAFT_KEY, JSON.stringify({ x: { text: "fresh draft", at: 2 } }));
    env.emitWin("storage", { key: TOK_KEY, newValue: "fresh-device" });
    socket.emit({ type: "device.removed", receipt: "y".repeat(43) });
    socket.closeNow(4003);
    await tick(1500);
    expect(lastWs()).not.toBe(socket);
    lastWs().open();
    expect(sends(lastWs())).toEqual([]);
    expect(conn.getToken()).toBe("fresh-device");
    expect(env.local.get(TOK_KEY)).toBe("fresh-device");
    expect(env.local.get(DRAFT_KEY)).toContain("fresh draft");
    expect(env.fetchMock.mock.calls.some(([url]) => url === "/api/revocation/ack")).toBe(false);
  });

  it("revokes on 4003 (persisting across reload, clearing drafts/pending) and adopts renewed tokens", async () => {
    const revEnv: EnvOptions = {
      token: "phone-token",
      storage: { [DRAFT_KEY]: JSON.stringify({ t1: { text: "Secret", at: 1 } }) },
      fetch: async (u) => (u === "/api/ws-ticket" ? okTicket("t1") : res(401)),
    };
    const { conn, socket, env } = await openConn({}, revEnv);
    sendText(conn, "Avant révocation", undefined, "t1");
    const sendId = sentOn(socket)[0]!.sendId!;
    expect(conn.waitsForConfirmation(sendId)).toBe(true);
    socket.closeNow(4003);
    await tick();
    expect([st(conn).status, conn.pairError]).toEqual(["unauthorized", C.deviceRemoved()]);
    expect([
      env.local.has(TOK_KEY),
      env.local.has(DRAFT_KEY),
      conn.waitsForConfirmation(sendId),
    ]).toEqual([false, false, false]);
    const reloaded = new Connection({ pingMs: 0 });
    expect([st(reloaded).status, reloaded.pairError]).toEqual(["unauthorized", C.deviceRemoved()]);

    const tickets: string[] = [];
    let current = "old-token";
    const renEnv: EnvOptions = {
      token: "old-token",
      withWindow: true,
      fetch: async (u, init) => {
        const tok = bearer(init);
        if (tok !== current) return res(401);
        return u === "/api/ws-ticket" ? (tickets.push(tok), okTicket(`t-${tok}`)) : res(204);
      },
    };
    const r = await openConn({}, renEnv);
    current = "new-token-pending";
    r.env.local.set(TOK_KEY, current);
    r.socket.closeNow(4001);
    await tick();
    current = "new-token";
    r.env.local.set(TOK_KEY, current);
    r.env.emitWin("storage", { key: TOK_KEY, newValue: "new-token" });
    await tick(1_000);
    expect(tickets.at(-1)).toBe("new-token");
    lastWs().open();
    expect(st(r.conn).status).toBe("open");
  });

  it.each([
    ["/api/auth", true],
    ["/api/ws-ticket", false],
  ])("retries when another tab renews while %s is in flight", async (endpoint, afterOpen) => {
    let resolveStale: ((r: Response) => void) | undefined;
    const tickets: string[] = [];
    const env = mockBrowserEnv({
      token: "old-token",
      withWindow: true,
      fetch: (u, init) => {
        const tok = bearer(init);
        if (u === endpoint && tok === "old-token") {
          if (endpoint === "/api/ws-ticket") tickets.push(tok);
          return new Promise<Response>((r) => (resolveStale = r));
        }
        const ok = u === "/api/ws-ticket" ? (tickets.push(tok), okTicket(`t-${tok}`)) : res(204);
        return Promise.resolve(ok);
      },
    });
    const conn = new Connection({ pingMs: 0 });
    await tick();
    if (afterOpen) {
      wsList()[0]!.open();
      wsList()[0]!.closeNow(4001);
      await tick();
    }
    expect(resolveStale).toBeDefined();
    env.local.set(TOK_KEY, "new-token");
    env.emitWin("storage", { key: TOK_KEY, newValue: "new-token" });
    resolveStale!(res(401));
    await tick(afterOpen ? 1_000 : 0);
    expect(st(conn).status).not.toBe("unauthorized");
    expect(tickets.at(-1)).toBe("new-token");
    if (!afterOpen) expect(tickets).toEqual(["old-token", "new-token"]);
    lastWs().open();
    expect(st(conn).status).toBe("open");
  });

  it("prunes removed thread/project drafts and keeps initial ticket fetch stable across pageshow/focus", async () => {
    const drafts = JSON.stringify({
      t1: { text: "B1", at: 1 },
      t2: { text: "B2", at: 2 },
      t3: { text: "B3", at: 3 },
    });
    const { socket, env } = await openConn({}, { storage: { [DRAFT_KEY]: drafts } });
    const threads = [
      makeThread({ id: "t1", projectId: "p1", title: "T1" }),
      makeThread({ id: "t2", projectId: "p1", title: "T2" }),
      makeThread({ id: "t3", projectId: "p2", title: "T3" }),
    ];
    const projects = [makeProject({ id: "p1", name: "P1", path: "/p1" })];
    socket.emit(snap(undefined, { projects, threads }));
    const keys = () => Object.keys(JSON.parse(env.local.get(DRAFT_KEY)!) as object);
    socket.emit({ type: "threadRemoved", threadId: "t1" });
    expect(keys().sort()).toEqual(["t2", "t3"]);
    socket.emit({ type: "projectRemoved", projectId: "p1" });
    expect(keys()).toEqual(["t3"]);

    let [ticketCalls, aborted] = [0, 0];
    let resolveTicket: ((r: Response) => void) | undefined;
    const winEnv = mockBrowserEnv({
      withWindow: true,
      fetch: (u, init) => {
        if (u !== "/api/ws-ticket") return Promise.resolve(res(204));
        ticketCalls += 1;
        return new Promise<Response>((resolve, reject) => {
          resolveTicket = resolve;
          const onAbort = () => ((aborted += 1), reject(new Error("aborted")));
          init?.signal?.addEventListener("abort", onAbort);
        });
      },
    });
    const conn = new Connection({ pingMs: 0 });
    expect(ticketCalls).toBe(1);
    winEnv.emitWin("pageshow", { persisted: false });
    winEnv.emitWin("focus");
    expect([aborted, ticketCalls]).toEqual([0, 1]);
    winEnv.emitWin("pageshow", { persisted: true });
    expect(aborted).toBe(1);
    await tick(10);
    expect(ticketCalls).toBe(2);
    resolveTicket!(okTicket("ok"));
    await tick();
    lastWs().open();
    expect(st(conn).status).toBe("open");
  });

  it("correlates thread.send and thread.setArchived requests without double-sending on reconnect (#365, #379)", async () => {
    const { conn, socket } = await openConn();
    socket.emit(snap("e1"));

    // 1. thread.send via request() attaches a sendId, rejects on server error (leaving caller's draft intact).
    const refused = conn.request({
      type: "thread.send",
      requestId: "r-send-err",
      threadId: "t1",
      text: "Brouillon précieux",
    });
    const sentErr = sentOn(socket).find((m) => m.type === "thread.send");
    expect(sentErr?.sendId).toBeTruthy();
    expect(sentErr?.requestId).toBe("r-send-err");
    socket.emit({ type: "pong" });
    socket.emit({ type: "error", requestId: "r-send-err", message: "Fil occupé." });
    await expect(refused).rejects.toThrow("Fil occupé.");
    expect(st(conn).notice).toBeNull();

    // 2. Unconfirmed thread.send on a dead connection is resent ONCE via unconfirmed (not again on snapshot).
    const pendingSend = conn.request({
      type: "thread.send",
      requestId: "r-send-ok",
      threadId: "t1",
      text: "Après coupure",
    });
    const firstSendId = sentOn(socket)
      .filter((m) => m.type === "thread.send")
      .at(-1)!.sendId!;
    await tick(C.CONFIRM_MS + 10);
    const s2 = lastWs();
    expect(s2).not.toBe(socket);
    s2.open();
    s2.emit(snap("e1"));
    const resent = sends(s2);
    expect(resent).toHaveLength(1);
    expect(resent[0]!.sendId).toBe(firstSendId);
    expect(resent[0]!.requestId).toBe("r-send-ok");
    s2.emit({ type: "pong" });
    s2.emit({ type: "done", requestId: "r-send-ok" });
    await expect(pendingSend).resolves.toBe("");

    // 3. Confirmed thread.setArchived whose connection drops mid-work re-asks on snapshot and finishes cleanly.
    expect(C.askTimeoutFor("thread.setArchived")).toBe(3 * 60_000);
    const archiving = conn.request({
      type: "thread.setArchived",
      requestId: "r-arch",
      threadId: "t1",
      archived: true,
    });
    s2.emit({ type: "pong" });
    s2.closeNow();
    await tick(1_000);
    const s3 = lastWs();
    s3.open();
    // Not in unconfirmed anymore (already ponged), so onopen doesn't send it — snapshot askAgain does.
    expect(sentTypes(s3)).not.toContain("thread.setArchived");
    s3.emit(snap("e1"));
    expect(sentTypes(s3)).toContain("thread.setArchived");
    s3.emit({ type: "error", requestId: "r-arch", message: "Worktree occupé." });
    await expect(archiving).rejects.toThrow("Worktree occupé.");

    // 4. A timed-out unconfirmed thread.send is evicted from unconfirmed so it never ghost-replays later.
    const { conn: c4, socket: s4 } = await openConn({ askTimeoutMs: 500 });
    s4.emit(snap("e1"));
    const timedOut = c4.request({
      type: "thread.send",
      requestId: "r-timeout",
      threadId: "t1",
      text: "Ne jamais fantômer",
    });
    const expiredSendId = sentOn(s4).find((m) => m.type === "thread.send")!.sendId!;
    s4.closeNow();
    const caught = timedOut.catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    await tick(600);
    expect(await caught).toBe(C.lostUnknown());
    expect(c4.waitsForConfirmation(expiredSendId)).toBe(false);
    await tick(1_000);
    const s5 = lastWs();
    s5.open();
    s5.emit(snap("e1"));
    expect(sends(s5)).toEqual([]);

    // 5. Saved draft is cleared as soon as our own user:sent append arrives (before `done`),
    //    so reloading right after the bubble appears never resurrects it; an error keeps the draft.
    const {
      conn: c6,
      socket: s6,
      env: e6,
    } = await openConn(
      {},
      { storage: { [DRAFT_KEY]: JSON.stringify({ t1: { text: "Brouillon", at: 1 } }) } },
    );
    s6.emit(snap("e1"));
    const pErr = c6.request({
      type: "thread.send",
      requestId: "r-keep",
      threadId: "t1",
      text: "Brouillon",
    });
    s6.emit({ type: "error", requestId: "r-keep", message: "Refusé" });
    await expect(pErr).rejects.toThrow("Refusé");
    expect(JSON.parse(e6.local.get(DRAFT_KEY)!) as Record<string, unknown>).toHaveProperty("t1");

    const pOk = c6.request({
      type: "thread.send",
      requestId: "r-clear",
      threadId: "t1",
      text: "Brouillon",
    });
    const okSendId = sentOn(s6)
      .filter((m) => m.type === "thread.send")
      .at(-1)!.sendId!;
    // Before `done` arrives, the server's `item` for our sendId clears the stored draft.
    s6.emit({
      type: "item",
      threadId: "t1",
      rev: 1,
      item: { id: `user:sent-owner-${okSendId}`, kind: "user", text: "Brouillon", at: 2 },
    });
    expect(JSON.parse(e6.local.get(DRAFT_KEY)!)).toEqual({});
    s6.emit({ type: "done", requestId: "r-clear" });
    await expect(pOk).resolves.toBe("");

    // A newer draft written after the bubble appears must survive the final acknowledgement.
    const saveDraft = (text: string) =>
      e6.local.set(DRAFT_KEY, JSON.stringify({ t1: { text, at: 3 } }));
    const draft = () => JSON.parse(e6.local.get(DRAFT_KEY)!).t1?.text;
    saveDraft("  A  ");
    const third = c6.request(
      { type: "thread.send", requestId: "r-late", threadId: "t1", text: "A" },
      "  A  ",
    );
    const last = sentOn(s6)
      .filter((m) => m.type === "thread.send")
      .at(-1)!;
    expect(last).not.toHaveProperty("draftText");
    s6.emit({
      type: "item",
      threadId: "t1",
      rev: 2,
      item: { id: `user:sent-owner-${last.sendId}`, kind: "user", text: "A", at: 4 },
    });
    expect(draft()).toBeUndefined();
    saveDraft("B");
    s6.emit({ type: "done", requestId: "r-late" });
    await expect(third).resolves.toBe("");
    expect(draft()).toBe("B");
  });
});

it("waits for the new host snapshot even after the socket has reopened", async () => {
  const { conn, socket } = await openConn();
  expect(conn.hasCurrentSnapshot()).toBe(false);
  socket.emit(snap("start"));
  expect(conn.hasCurrentSnapshot()).toBe(true);
  socket.closeNow();
  expect(conn.hasCurrentSnapshot()).toBe(false);
  await tick(1200);
  const reopened = lastWs();
  expect(reopened).not.toBe(socket);
  reopened.open();
  expect(st(conn).ready).toBe(true);
  expect(conn.hasCurrentSnapshot()).toBe(false);
  socket.emit(snap("old"));
  expect(conn.hasCurrentSnapshot()).toBe(false);
  reopened.emit(snap("next"));
  expect(conn.hasCurrentSnapshot()).toBe(true);
});
