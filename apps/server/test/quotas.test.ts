import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import type { ServerMessage } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as Q from "../src/quotas.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const tmp = () => cleanup.dir("quotas-");
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b);
const has = (a: unknown, b: object) => expect(a).toMatchObject(b);
const scriptAt = (name: string, code: string) => {
  const file = path.join(tmp(), name);
  writeFileSync(file, code);
  return { command: process.execPath, args: [file] };
};
const okR = (usedPercent: number): Q.QuotaReading => ({
  state: "ok",
  windows: [{ label: "5 h", short: "5 h", usedPercent }],
  extras: [],
});
const badR = (note: string, over: Partial<Q.QuotaReading> = {}): Q.QuotaReading => ({
  state: "unreadable",
  windows: [],
  extras: [],
  note,
  ...over,
});
const win = (label: string, short: string, usedPercent: number, extra = {}) => ({
  label,
  short,
  usedPercent,
  ...extra,
});

describe("Claude Code's quotas", () => {
  const usage = {
    five_hour: { utilization: 62, resets_at: "2026-11-23T13:20:00Z" },
    seven_day: { utilization: 31.4, resets_at: "2026-11-30T08:00:00Z" },
    seven_day_opus: { utilization: 48, resets_at: null },
    seven_day_sonnet: null,
    extra_usage: { is_enabled: false },
  };
  const sub = {
    subscriptionType: "Claude Max",
    tokenSource: "claude.ai",
    apiProvider: "firstParty",
  };
  const ans = { subscription_type: "max", rate_limits_available: true, rate_limits: usage };

  it("parses windows, extra credits, model_scoped entries, and non-finite/huge values", () => {
    const r5 = Date.parse("2026-11-23T13:20:00Z");
    const r7 = Date.parse("2026-11-30T08:00:00Z");
    has(Q.parseClaudeUsage(usage, "Abonnement Max"), {
      state: "ok",
      plan: "Abonnement Max",
      extras: [{ label: "Crédits en plus", value: "Désactivés" }],
      windows: [
        win("Session de 5 h", "5 h", 62, { resetsAt: r5 }),
        win("Semaine, tous modèles", "semaine", 31.4, { resetsAt: r7 }),
        win("Semaine, Opus", "semaine Opus", 48, { model: "Opus" }),
      ],
    });
    eq(Q.parseClaudeUsage({}).state, "unreadable");
    const filt = Q.parseClaudeUsage({
      five_hour: { utilization: Number.NaN },
      seven_day: { utilization: Number.POSITIVE_INFINITY },
      seven_day_opus: { utilization: 12 },
      extra_usage: { is_enabled: true, utilization: Number.NaN },
    });
    eq([filt.state, filt.windows.length], ["ok", 1]);
    eq(filt.extras, [{ label: "Crédits en plus", value: "Activés" }]);
    const scoped = Q.parseClaudeUsage({
      ...usage,
      model_scoped: [
        { display_name: "Fable", utilization: 100, resets_at: "2026-11-28T08:00:00Z" },
        { display_name: "", utilization: 40, resets_at: null },
        { display_name: "Haiku", utilization: null, resets_at: null },
      ],
    });
    eq(
      scoped.windows.map((w) => [w.label, w.model]),
      [
        ["Session de 5 h", undefined],
        ["Semaine, tous modèles", undefined],
        ["Semaine, Opus", "Opus"],
        ["Semaine, Fable", "Fable"],
      ],
    );
    const rF = Date.parse("2026-11-28T08:00:00Z");
    has(scoped.windows.at(-1)!, { short: "semaine Fable", usedPercent: 100, resetsAt: rF });
    const cl = Q.parseClaudeUsage({ five_hour: { utilization: Number.MAX_VALUE } });
    const cx = Q.parseCodexLimits({ rateLimits: { primary: { usedPercent: 2e307 } } });
    const ag = Q.parseAntigravityQuota({
      groups: [{ displayName: "Gemini", buckets: [{ window: "5h", remainingFraction: -1e307 }] }],
    });
    for (const r of [cl, cx, ag]) {
      const share = r.windows[0]?.usedPercent;
      expect(Number.isFinite(share) && share! >= 0, String(share)).toBe(true);
    }
    expect(JSON.parse(JSON.stringify(ag.windows[0])).usedPercent).toBeTypeOf("number");
  });

  it("handles account kinds, transient failures, 429 backoff, aborts, and timeouts", async () => {
    let asked = 0;
    const ok = await Q.readClaudeQuota(async () => (++asked, { account: sub, usage: ans }));
    eq([asked, ok.state, ok.plan, ok.windows.length], [1, "ok", "Abonnement Max", 3]);
    const un = { subscription_type: null, rate_limits_available: false, rate_limits: null };
    const kinds: [Record<string, string>, string, RegExp][] = [
      [
        { subscriptionType: "Claude API", apiProvider: "firstParty" },
        "unreadable",
        /pas connecté.*login/,
      ],
      [
        { apiKeySource: "ANTHROPIC_API_KEY", apiProvider: "firstParty" },
        "none",
        /ANTHROPIC_API_KEY/,
      ],
      [{ apiProvider: "bedrock" }, "none", /Amazon Bedrock/],
      [{ tokenSource: "CLAUDE_CODE_OAUTH_TOKEN" }, "unreadable", /ne donne pas les limites/],
    ];
    for (const [acc, state, re] of kinds) {
      has(Q.claudeReading(acc, un), { state, note: expect.stringMatching(re) });
    }
    const empty = Q.claudeReading(sub, {
      subscription_type: "max",
      rate_limits_available: true,
      rate_limits: null,
    });
    has(empty, { state: "unreadable", transient: true });
    expect(empty.retryAfterMs).toBeGreaterThan(0);
    const dedup = Q.claudeReading(sub, {
      rate_limits_available: true,
      rate_limits: {
        ...usage,
        model_scoped: [{ display_name: "opus", utilization: 99, resets_at: null }],
      },
    });
    expect(dedup.windows.filter((w) => w.model?.toLowerCase() === "opus")).toHaveLength(1);
    const err = (m: string) => Q.readClaudeQuota(async () => Promise.reject(new Error(m)));
    has(await err("API Error: 429 rate_limit_error"), {
      transient: true,
      retryAfterMs: expect.any(Number),
    });
    const unsup = await err("Unsupported control request\nstack");
    has(unsup, {
      state: "unreadable",
      transient: true,
      note: "Claude Code n'a pas donné ses limites : Unsupported control request",
    });
    const ac = new AbortController();
    ac.abort();
    await expect(Q.probeClaude(ac.signal)).rejects.toThrow(/annulée/);
    let stopped = false;
    const slow = await Q.readClaudeQuota(
      (s) =>
        new Promise((_r, j) =>
          s.addEventListener("abort", () => ((stopped = true), j(new Error("aborted")))),
        ),
      undefined,
      50,
    );
    has(slow, { state: "unreadable", transient: true, note: expect.stringMatching(/à temps/) });
    eq(stopped, true);
  });
});

describe("Codex's quotas", () => {
  const limits = {
    rateLimits: {
      primary: { usedPercent: 18, windowDurationMins: 300, resetsAt: 1_795_000_000 },
      secondary: { usedPercent: 86, windowDurationMins: 10_080, resetsAt: 1_795_400_000 },
      planType: "plus",
    },
  };

  it("parses windows, rateLimitsByLimitId, apiKey, and signed-out states", () => {
    has(Q.parseCodexLimits(limits), {
      state: "ok",
      plan: "ChatGPT Plus",
      windows: [
        win("Session de 5 h", "5 h", 18, { resetsAt: 1_795_000_000_000 }),
        win("Semaine", "semaine", 86, { resetsAt: 1_795_400_000_000 }),
      ],
    });
    const byId = {
      rateLimits: limits.rateLimits,
      rateLimitsByLimitId: {
        codex: {
          primary: { usedPercent: 3, windowDurationMins: 1440 },
          secondary: { usedPercent: 12, windowDurationMins: 30 },
        },
      },
    };
    eq(Q.parseCodexLimits(byId).windows, [
      win("Fenêtre de 1 j", "1 j", 3),
      win("Fenêtre de 30 min", "30 min", 12),
    ]);
    eq(Q.parseCodexLimits(limits, { account: { type: "apiKey" } }).state, "none");
    has(Q.parseCodexLimits({}, { account: null }), {
      state: "unreadable",
      note: expect.stringMatching(/codex login/),
    });
    eq(
      Q.parseCodexLimits({ rateLimits: { primary: { usedPercent: Number.NaN } } }).state,
      "unreadable",
    );
  });

  it("speaks app-server JSON-RPC and handles signed-out, missing, init error, crash, and timeout", async () => {
    const codex = scriptAt(
      "codex.mjs",
      `import rl from "node:readline";
if (process.argv[2] !== "app-server") process.exit(2);
let p = "init";
const out = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
rl.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (p === "init") return m.method === "initialize" ? ((p = "ack"), out({ id: m.id, result: {} })) : out({ id: m.id, error: { message: "Not initialized" } });
  if (p === "ack") return m.method === "initialized" ? (p = "ready") : out({ id: m.id, error: { message: "Not initialized" } });
  if (m.id === undefined) return;
  if (m.method === "account/read" && m.params === undefined) return out({ id: m.id, error: { code: -32600, message: "missing params" } });
  out({ method: "configWarning", params: {} });
  out({ id: 1, method: "item/tool/requestUserInput", params: {} });
  out({ id: m.id, result: m.method === "account/read" ? { account: { type: "chatgpt", planType: "pro" } } : m.method === "account/rateLimits/read" ? ${JSON.stringify(limits)} : null });
});`,
    );
    const ans = await Q.askCodex(codex, ["account/read", "account/rateLimits/read"]);
    eq(ans["account/read"], { account: { type: "chatgpt", planType: "pro" } });
    const ok = await Q.readCodexQuota(codex);
    eq([ok.state, ok.windows.map((w) => w.usedPercent)], ["ok", [18, 86]]);
    const signedOut = scriptAt(
      "codex-out.mjs",
      `import rl from "node:readline";
rl.createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l); if (m.id === undefined) return;
  const r = m.method === "initialize" ? { result: {} } : m.method === "account/read" ? { result: { account: null, requiresOpenaiAuth: true } } : { error: { code: -32600, message: "codex account authentication required to read rate limits" } };
  process.stdout.write(JSON.stringify({ id: m.id, ...r }) + "\\n");
});`,
    );
    const out = await Q.readCodexQuota(signedOut);
    has(out, { state: "unreadable", note: expect.stringMatching(/codex login/) });
    eq(out.transient, undefined);
    expect((await Q.readCodexQuota(undefined)).note).toMatch(/introuvable/);
    const badInit = scriptAt(
      "bad-init.mjs",
      `import rl from "node:readline"; rl.createInterface({ input: process.stdin }).once("line", (l) => process.stdout.write(JSON.stringify({ id: JSON.parse(l).id, error: { message: "bad protocol" } }) + "\\n"));`,
    );
    await expect(Q.askCodex(badInit, ["account/read"], 5_000)).rejects.toThrow(/bad protocol/);
    const crash = scriptAt("crash.mjs", `console.error("fatal boom"); process.exit(1);`);
    await expect(Q.askCodex(crash, ["account/read"], 5_000)).rejects.toThrow(/fatal boom/);
    const silent = scriptAt("silent.mjs", "setTimeout(() => {}, 60_000);");
    const to = await Q.readCodexQuota(silent, (c, m, _t, s) => Q.askCodex(c, m, 300, s));
    has(to, { state: "unreadable", transient: true, note: expect.stringMatching(/à temps/) });
  });
});

describe("Antigravity's quotas", () => {
  const bkt = (bucketId: string, w: string, rem: number, resetTime?: string) => ({
    bucketId,
    window: w,
    remainingFraction: rem,
    ...(resetTime ? { resetTime } : {}),
  });
  const summary = {
    response: {
      groups: [
        {
          displayName: "Gemini Models",
          description:
            "Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Orchestrator (Neon), Gemini 3.8 Flash",
          buckets: [
            bkt("gemini-weekly", "weekly", 0.95480776, "2026-11-30T20:03:15Z"),
            bkt("gemini-5h", "5h", 0.860996, "2026-11-24T01:03:15Z"),
          ],
        },
        {
          displayName: "Claude and GPT models",
          description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B",
          buckets: [bkt("3p-weekly", "weekly", 1), bkt("3p-5h", "5h", 1)],
        },
      ],
    },
  };
  const status = {
    userStatus: {
      planStatus: { planInfo: { planName: "Pro" } },
      userTier: { id: "g1-ultra-tier", name: "Google AI Ultra" },
    },
  };
  const fakeSrv = async (token: string, answer: unknown = summary) => {
    const asked: string[] = [];
    const srv = createServer((req, res) => {
      asked.push(req.url ?? "");
      res.setHeader("Content-Type", "application/json");
      if (req.headers["x-codeium-csrf-token"] !== token) {
        res.statusCode = 401;
        return void res.end(
          JSON.stringify({ code: "unauthenticated", message: "missing CSRF token" }),
        );
      }
      res.end(JSON.stringify(req.url?.endsWith("/GetUserStatus") ? status : answer));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    cleanup.add(() => new Promise<void>((r) => srv.close(() => r())));
    return { port: (srv.address() as { port: number }).port, asked };
  };
  const mk = (home: string, ...parts: string[]) => {
    const d = path.join(home, ...parts);
    mkdirSync(d, { recursive: true });
    return d;
  };
  const logLines = (https: number, http: number) =>
    `I1124 server.go:1] Language server listening on random port at ${https} for HTTPS (gRPC)\n` +
    `I1124 server.go:2] Language server listening on random port at ${http} for HTTP\n`;

  it("parses groups/windows/models and extracts HTTP port from agy logs", () => {
    const gem = ["Gemini 4 Neon", "Gemini 4 Carbon", "Orchestrator (Neon)", "Gemini 3.8 Flash"];
    const third = ["Claude Opus 5.5", "Claude Sonnet 5.5", "GPT-OSS 120B"];
    const r5 = Date.parse("2026-11-24T01:03:15Z");
    const rW = Date.parse("2026-11-30T20:03:15Z");
    has(Q.parseAntigravityQuota(summary, status), {
      state: "ok",
      plan: "Google AI Ultra",
      windows: [
        win("Session de 5 h, Gemini", "5 h Gemini", 13.9, {
          model: "Gemini",
          models: gem,
          resetsAt: r5,
        }),
        win("Semaine, Gemini", "semaine Gemini", 4.5, {
          model: "Gemini",
          models: gem,
          resetsAt: rW,
        }),
        win("Session de 5 h, Claude et GPT", "5 h Claude et GPT", 0, {
          model: "Claude et GPT",
          models: third,
        }),
        win("Semaine, Claude et GPT", "semaine Claude et GPT", 0, {
          model: "Claude et GPT",
          models: third,
        }),
      ],
    });
    const bads = [
      { response: { groups: [] } },
      undefined,
      { groups: [{ displayName: "G", buckets: [{ window: "5h" }, null, "x"] }] },
    ];
    for (const bad of bads) eq(Q.parseAntigravityQuota(bad).state, "unreadable");
    const noSt = Q.parseAntigravityQuota(summary);
    eq([noSt.plan, noSt.state], [undefined, "ok"]);
    const custom = Q.parseAntigravityQuota({
      groups: [
        {
          displayName: "G",
          buckets: [
            { window: "monthly", displayName: "Mensuel", remainingFraction: 0.5 },
            { window: "daily", remainingFraction: 0.25 },
          ],
        },
      ],
    });
    eq(
      custom.windows?.map((w) => w.label),
      ["Mensuel, G", "daily, G"],
    );
    eq(Q.agyLogPort(logLines(51000, 51001)), 51001);
    eq(Q.agyLogPort("nothing here"), undefined);
    eq(Q.agyLogPort("listening on random port at 51000 for HTTPS (gRPC)"), undefined);
  });

  it("queries hub/CLI servers, spawns/stops agy, and handles errors/cancel", async () => {
    const h1 = tmp();
    const s1 = await fakeSrv("secret-token");
    const d1 = mk(h1, ".gemini", "antigravity", "daemon");
    writeFileSync(
      path.join(d1, "hub_1.json"),
      JSON.stringify({ pid: 2 ** 30, httpPort: 1, csrfToken: "old" }),
    );
    writeFileSync(path.join(d1, "hub_2.json"), "{ not json");
    const live = { pid: process.pid, httpPort: s1.port, csrfToken: "secret-token" };
    writeFileSync(path.join(d1, `hub_${s1.port}.json`), JSON.stringify(live));
    eq(await Q.agyHubServers(h1), [{ port: s1.port, csrf: "secret-token" }]);
    const r1 = await Q.readAntigravityQuota({ home: h1, agy: null });
    has(r1, { state: "ok", plan: "Google AI Ultra" });
    expect(r1.windows).toHaveLength(4);
    eq(s1.asked, [
      "/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary",
      "/exa.language_server_pb.LanguageServerService/GetUserStatus",
    ]);
    const h2 = tmp();
    const s2 = await fakeSrv("");
    const d2 = mk(h2, ".gemini", "antigravity-cli", "log");
    writeFileSync(path.join(d2, `acp-server-2026-11-24-${2 ** 30}.log`), logLines(1, 2));
    writeFileSync(
      path.join(d2, `acp-server-2026-11-24-${process.pid}.log`),
      logLines(s2.port + 1, s2.port),
    );
    eq(await Q.agyCliServers(h2), [{ port: s2.port, csrf: "" }]);
    eq((await Q.readAntigravityQuota({ home: h2, agy: null })).state, "ok");
    const h3 = tmp();
    const d3 = mk(h3, ".gemini", "antigravity-cli", "log");
    const pidFile = path.join(h3, "agy.pid");
    const agy = scriptAt(
      "fake-agy.mjs",
      `import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import path from "node:path";
if (process.argv[2] !== "acp") process.exit(2);
const srv = createServer((req, res) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(req.url.endsWith("/GetUserStatus") ? {} : ${JSON.stringify(summary)})); });
let buf = "";
process.stdin.setEncoding("utf8").on("data", (c) => {
  buf += c;
  for (let e; (e = buf.indexOf("\\n")) !== -1; ) {
    const m = JSON.parse(buf.slice(0, e)); buf = buf.slice(e + 1);
    if (m.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1 } }));
    if (m.method === "session/new") process.exit(3);
    if (m.method === "session/list") srv.listen(0, "127.0.0.1", () => {
      writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      writeFileSync(path.join(${JSON.stringify(d3)}, "acp-server-2026-11-24-" + process.pid + ".log"), "Language server listening on random port at " + srv.address().port + " for HTTP\\n");
    });
  }
});`,
    );
    const r3 = await Q.readAntigravityQuota({ home: h3, agy });
    eq([r3.state, r3.windows.map((w) => w.short).includes("semaine Gemini")], ["ok", true]);
    const pid = Number(readFileSync(pidFile, "utf8"));
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    await expect.poll(alive).toBe(false);
    const h4 = tmp();
    const miss = await Q.readAntigravityQuota({ home: h4, agy: null });
    has(miss, { state: "unreadable", note: expect.stringContaining("agy introuvable") });
    expect(miss.transient).toBeFalsy();
    const slowS = scriptAt("s.mjs", "setTimeout(()=>{},60000)");
    const late = await Q.readAntigravityQuota({ home: h4, agy: slowS, startTimeoutMs: 400 });
    has(late, { state: "unreadable", transient: true, note: expect.stringContaining("à temps") });
    const crS = scriptAt("c.mjs", `console.error("fatal boom");process.exit(1)`);
    expect((await Q.readAntigravityQuota({ home: h4, agy: crS })).note).toContain("fatal boom");
    const s4 = await fakeSrv("wanted");
    const l4 = path.join(
      mk(h4, ".gemini", "antigravity-cli", "log"),
      `acp-server-x-${process.pid}.log`,
    );
    writeFileSync(l4, logLines(1, s4.port));
    const badCsrf = await Q.readAntigravityQuota({ home: h4, agy: null });
    has(badCsrf, { state: "unreadable", note: expect.stringContaining("missing CSRF token") });
    const ac = new AbortController();
    ac.abort();
    has(await Q.readAntigravityQuota({ home: tmp(), agy: null }, ac.signal), {
      state: "unreadable",
      transient: true,
    });
  });
});

describe("Quotas & toTime", () => {
  const setup = (
    available: string[],
    opts?: { active?: () => boolean; extra?: Record<string, Q.QuotaReader> },
  ) => {
    const sent: ServerMessage[] = [];
    let now = 0;
    let reads = 0;
    const quotas = new Q.Quotas({
      readers: {
        a: async () => okR(++reads),
        b: async () => Promise.reject(new Error("panne")),
        ...opts?.extra,
      },
      available: () => available,
      broadcast: (m) => sent.push(m),
      active: opts?.active,
      now: () => now,
    });
    return { quotas, sent, reads: () => reads, tick: (ms: number) => (now += ms) };
  };

  it("refreshes installed agents, handles errors/429 backoff/fixed cards, and throttles/dedupes", async () => {
    const a = setup(["a", "c"]);
    await Promise.all([a.quotas.refresh(), a.quotas.refresh()]);
    eq([a.reads(), a.quotas.list().map((q) => q.agentId)], [1, ["a"]]);
    has(a.sent.at(-1)!, { type: "quotas", quotas: [{ agentId: "a", readAt: 0 }] });
    await a.quotas.asked();
    await a.quotas.asked();
    eq(a.reads(), 1);
    a.tick(20_000);
    await a.quotas.asked("a");
    eq(a.reads(), 2);
    const b = setup(["b"]);
    await b.quotas.refresh();
    has(b.quotas.list()[0]!, { state: "unreadable", note: expect.stringMatching(/panne/) });
    eq(b.quotas.list()[0]?.readAt, undefined);
    let phase: "ok" | "429" | "ok2" = "ok";
    let cCalls = 0;
    const c = setup(["c"], {
      extra: {
        c: async () => {
          cCalls++;
          if (phase === "ok") return okR(40);
          if (phase === "429")
            return badR("Limite 429.", { transient: true, retryAfterMs: 120_000 });
          return okR(45);
        },
      },
    });
    await c.quotas.refresh();
    c.tick(60_000);
    phase = "429";
    await c.quotas.refresh();
    has(c.quotas.list()[0]!, {
      state: "ok",
      readAt: 0,
      note: "Limite 429.",
      windows: [{ usedPercent: 40 }],
    });
    c.tick(60_000);
    await c.quotas.refresh();
    eq(cCalls, 2);
    phase = "ok2";
    await c.quotas.asked("c");
    eq([cCalls, c.quotas.list()[0]?.note], [3, undefined]);
    has(c.quotas.list()[0]!, { state: "ok", readAt: 120_000, windows: [{ usedPercent: 45 }] });
    let release!: () => void;
    let fixedCalls = 0;
    const f = setup(["slow", "fixed"], {
      extra: {
        slow: () => new Promise((r) => (release = () => r(okR(10)))),
        fixed: async () => (++fixedCalls, badR("Fixe.", { fixed: true })),
      },
    });
    const p1 = f.quotas.refresh();
    eq(f.quotas.list().find((q) => q.agentId === "slow")?.state, "loading");
    release();
    await p1;
    const n1 = f.sent.length;
    f.tick(1_000);
    const p2 = f.quotas.refresh();
    release();
    await p2;
    eq([fixedCalls, f.sent.length], [1, n1 + 1]);
  });

  it("handles afterTurn recovery, idle/onClientConnect polling, abort on close, and toTime", async () => {
    let expired = true;
    let calls = 0;
    const t = setup(["claude"], {
      extra: { claude: async () => (++calls, expired ? badR("Expiré.") : okR(25)) },
    });
    await t.quotas.refresh();
    eq(t.quotas.list()[0]?.state, "unreadable");
    t.tick(10_000);
    expired = false;
    t.quotas.afterTurn("claude");
    await t.quotas.refresh("claude", 60_000);
    eq([calls, t.quotas.list()[0]?.state], [2, "ok"]);
    let active = false;
    const idle = setup(["a"], { active: () => active });
    idle.quotas.start(60_000);
    eq(idle.reads(), 0);
    active = true;
    idle.quotas.onClientConnect();
    await idle.quotas.refresh("a", 60_000);
    eq(idle.reads(), 1);
    idle.quotas.close();
    let aborted = false;
    const ab = setup(["c"], {
      extra: {
        c: (s) =>
          new Promise((r) =>
            s?.addEventListener("abort", () => ((aborted = true), r(badR("Annulé.")))),
          ),
      },
    });
    const pending = ab.quotas.refresh();
    ab.quotas.close();
    await pending;
    eq(aborted, true);
    eq(Q.toTime(1_700_000_000), 1_700_000_000_000);
    eq(Q.toTime(1_700_000_000_000), 1_700_000_000_000);
    eq(Q.toTime("2026-01-01T00:00:00Z"), Date.parse("2026-01-01T00:00:00Z"));
    eq(Q.toTime(null), undefined);
  });
});
