import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ArtifactLinks } from "../src/artifacts.ts";
import { Attachments } from "../src/attachments.ts";
import { Devices } from "../src/devices.ts";
import * as D from "../src/diagnostics.ts";
import { createHttpServer } from "../src/http.ts";
import type { Hub } from "../src/hub.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const j = path.join;
const M = 1024 ** 2;
const G = 1024 ** 3;
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b);
const has = (a: unknown, b: object) => expect(a).toMatchObject(b);

function makeMonitor(over: Partial<ConstructorParameters<typeof D.DiagnosticsMonitor>[0]> = {}) {
  const root = cleanup.dir("moonagentic-diag-");
  const dataDir = j(root, "data");
  const logDir = j(dataDir, "logs");
  const worktreesDir = j(dataDir, "worktrees");
  mkdirSync(logDir, { recursive: true });
  mkdirSync(worktreesDir, { recursive: true });
  const monitor = new D.DiagnosticsMonitor({
    dataDir,
    logDir,
    worktreesDir,
    getAgents: () => [],
    getRunningTurns: () => 0,
    getStartingAgents: () => 0,
    hasLockedProjects: () => false,
    sampleProcesses: async () => [],
    log: () => undefined,
    error: () => undefined,
    sampleIntervalMs: 0,
    lagCheckMs: 0,
    ...over,
  });
  cleanup.add(() => monitor.stop());
  return { dataDir, logDir, worktreesDir, monitor };
}

async function serveDiagnostics(
  dataDir: string,
  token: string,
  diagnostics?: D.DiagnosticsMonitor,
  hubOver: Record<string, unknown> = {},
) {
  const hub = {
    attachments: new Attachments(j(dataDir, "attachments")),
    artifactLinks: new ArtifactLinks(() => undefined),
    push: { forget: () => undefined },
    lockedThread: () => false,
    hasLockedProjects: () => false,
    connect: () => () => undefined,
    handle: async () => undefined,
    ...hubOver,
  } as unknown as Hub;
  const server = createHttpServer({ hub, token, devices: new Devices(), diagnostics });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.add(() => new Promise<void>((r) => server.close(() => r())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("process-tree parsing, formatting, and readLogTail", () => {
  it("parses POSIX/Windows processes, sums trees with cycle guard, formats units, and redacts log tails", () => {
    const psOut = "  100     1  102400\n  101   100   51200\n  bad   line\n\n  200   101   25600";
    eq(D.parsePosixPs(psOut), [
      { pid: 100, ppid: 1, bytes: 102400 * 1024 },
      { pid: 101, ppid: 100, bytes: 51200 * 1024 },
      { pid: 200, ppid: 101, bytes: 25600 * 1024 },
    ]);
    const winOut = "4200,1000,268435456\r\n4201,4200,134217728\r\nnot,a,process\r\n4202,4201,0\r";
    eq(D.parseWindowsProcesses(winOut), [
      { pid: 4200, ppid: 1000, bytes: 268435456 },
      { pid: 4201, ppid: 4200, bytes: 134217728 },
      { pid: 4202, ppid: 4201, bytes: 0 },
    ]);
    const procs: D.ProcessInfo[] = [
      { pid: 10, ppid: 1, bytes: 100e6 },
      { pid: 11, ppid: 10, bytes: 50e6 },
      { pid: 12, ppid: 11, bytes: 25e6 },
      { pid: 99, ppid: 1, bytes: 999e6 },
      { pid: 30, ppid: 31, bytes: 10 },
      { pid: 31, ppid: 30, bytes: 20 },
    ];
    eq(D.sumProcessTreeBytes(10, procs), { bytes: 175e6, count: 3 });
    eq(D.sumProcessTreeBytes(999, procs), { bytes: 0, count: 0 });
    eq(D.sumProcessTreeBytes(30, procs), { bytes: 30, count: 2 });
    const meminfo = [
      "MemTotal:       16384000 kB",
      "MemFree:          512000 kB",
      "MemAvailable:    9216000 kB",
      "Buffers:          400000 kB",
      "Cached:          8000000 kB",
    ].join("\n");
    eq(D.parseLinuxMemInfo(meminfo), 9_216_000 * 1024);
    eq(D.parseLinuxMemInfo("MemAvailable: 0 kB\r\n"), 0);
    eq(D.parseLinuxMemInfo("MemTotal: 16384000 kB\nMemFree: 512000 kB\n"), undefined);
    eq(D.parseLinuxMemInfo(""), undefined);
    eq([0, 512 * 1024, 250 * M, 16 * G].map(D.formatBytes), ["0 o", "512 Ko", "250 Mo", "16,0 Go"]);
    eq([42, 125, 3_660, 90_000].map(D.formatUptime), [
      "42 s",
      "2 min 5 s",
      "1 h 1 min",
      "1 j 1 h 0 min",
    ]);
    const file = j(makeMonitor().logDir, "sample.log");
    const sample =
      "08:00:00 démarrage http://localhost:4747/#token=secret-token-123\n" +
      "08:00:01 Authorization: Bearer abcdef1234567890\n" +
      "08:00:02 github ghp_1234567890abcdef and sk-ant-abcdef1234567890\n08:00:03 tout va bien\n";
    writeFileSync(file, sample);
    const tail = D.readLogTail(file, 3);
    eq([tail.length, tail[2]], [3, "08:00:03 tout va bien"]);
    expect(tail[0]).toContain("Bearer …");
    expect(tail[0]).not.toContain("abcdef1234567890");
    eq([tail[1]?.includes("ghp_…"), tail[1]?.includes("sk-ant-…")], [true, true]);
    eq(D.readLogTail(file, 10, 40).at(-1), "08:00:03 tout va bien");
  });
});

describe("DiagnosticsMonitor & HTTP endpoints", () => {
  it("tracks RAM peaks, slow events, client errors, /lock masking, rate limits, and scan cadence", async () => {
    let now = new Date("2026-04-15T14:30:00").getTime();
    let locked = false;
    const total = 16 * G;
    let free = 9 * G;
    let agents: D.AgentProcessRef[] = [
      { agentId: "claude", model: "opus", pid: 1000, running: true },
      { agentId: "codex", model: "gpt-5", pid: 2000, running: true },
      { agentId: "gemini", model: "neon", pid: 3000, running: false },
    ];
    const processes: D.ProcessInfo[] = [
      { pid: 1000, ppid: 1, bytes: 400 * M },
      { pid: 1001, ppid: 1000, bytes: 500 * M },
      { pid: 2000, ppid: 1, bytes: 600 * M },
      { pid: 3000, ppid: 1, bytes: 300 * M },
    ];
    const logs: string[] = [];
    const errs: string[] = [];
    const { dataDir, logDir, worktreesDir, monitor } = makeMonitor({
      appVersion: "0.1.5",
      getAgents: () => agents,
      getRunningTurns: () => agents.filter((a) => a.running).length,
      hasLockedProjects: () => locked,
      sampleProcesses: async () => processes,
      now: () => now,
      memInfo: () => ({ total, free }),
      serverMem: () => ({ rss: 150 * M, heapUsed: 60 * M }),
      log: (l) => logs.push(l),
      error: (l) => errs.push(l),
    });
    writeFileSync(j(dataDir, "state.sqlite"), Buffer.alloc(4096));
    writeFileSync(j(dataDir, "state.sqlite-wal"), Buffer.alloc(2048));
    mkdirSync(j(worktreesDir, "wt-1"));
    mkdirSync(j(worktreesDir, "wt-2"));
    const first = await monitor.sampleNow();
    has(first, { runningTurns: 2, liveAgents: 3, worktrees: 2, agentsTotalBytes: 1800 * M });
    has(first.agents[0]!, {
      agentId: "claude",
      model: "opus",
      running: true,
      bytes: 900 * M,
      processes: 2,
    });
    now += 60_000;
    free = 2 * G;
    agents = [{ agentId: "claude", model: "opus", pid: 1000, running: true }];
    await monitor.sampleNow();
    monitor.recordSlow("git", "git lent (push, 4500 ms)", 4500);
    monitor.recordSlow("agent-exit", "codex arrêté : token=should-hide");
    expect(logs.at(-1)).toContain("git lent (push, 4500 ms)");
    expect(errs.at(-1)).toContain("token=…");
    expect(errs.at(-1)).not.toContain("should-hide");
    const errPayload = {
      source: "react",
      message: "Crash Bearer supersecret12345",
      route: "/thread/abc?token=secret999#hash",
      stack: "at App (app.js:1:1)",
    };
    eq(monitor.recordClientError(errPayload, "iPhone"), true);
    eq(
      monitor.recordClientError(
        { source: "react", message: "Crash Bearer supersecret12345" },
        "iPhone",
      ),
      false,
    );
    writeFileSync(
      j(logDir, "moonagentic-2026-04-15.log"),
      "14:29:00 [perf] RAM 7,0/16,0 Go\n14:29:05 secret token=abc123\n",
    );
    writeFileSync(
      j(logDir, "desktop-2026-04-15.log"),
      "14:28:00 [renderer] processus arrêté : reason=crashed\n",
    );
    writeFileSync(
      j(logDir, "boite-noire.log"),
      "2026-04-15 14:20:00 Arrêt précédent INATTENDU : Windows a redémarré\n",
    );
    const unlocked = (await monitor.buildReport()).text;
    const expectedLines = [
      "Version : 0.1.5",
      "RAM totale : 16,0 Go",
      "Pic multi-agents",
      "2 actifs / 3 ouverts",
      "Pic RAM système",
      "git lent (push, 4500 ms)",
      "[iPhone / react] (/thread/abc)",
      "Bearer …",
      "[Serveur : moonagentic-2026-04-15.log]",
      "[App de bureau : desktop-2026-04-15.log]",
      "--- Boîte noire de l'ordinateur (app de bureau) ---",
    ];
    for (const s of expectedLines) expect(unlocked).toContain(s);
    for (const secret of ["supersecret12345", "abc123", "secret999"])
      expect(unlocked).not.toContain(secret);
    locked = true;
    const withLock = (await monitor.buildReport()).text;
    const lockLines = [
      "Journaux bruts masqués tant qu'un projet est verrouillé",
      "codex arrêté : détails masqués (/lock)",
      "Pic multi-agents",
      "Arrêt précédent INATTENDU : Windows a redémarré",
    ];
    for (const s of lockLines) expect(withLock).toContain(s);
    expect(withLock).not.toMatch(/moonagentic-2026-04-15\.log|desktop-2026-04-15\.log/);
    const { monitor: rm } = makeMonitor({ sampleProcesses: undefined });
    for (let i = 0; i < 10; i++)
      eq(rm.recordClientError({ source: "window", message: `err-${i}` }, "pc"), true);
    eq(rm.recordClientError({ source: "window", message: "err-11" }, "pc"), false);
    let t = new Date("2026-04-15T15:00:00").getTime();
    let scans = 0;
    let running = 0;
    let freeMem = 10 * G;
    const tLogs: string[] = [];
    const { monitor: tm } = makeMonitor({
      getAgents: () => [{ agentId: "claude", pid: 1234, running: running > 0 }],
      getRunningTurns: () => running,
      sampleProcesses: async () => (++scans, [{ pid: 1234, ppid: 1, bytes: 200 * M }]),
      now: () => t,
      memInfo: () => ({ total, free: freeMem }),
      serverMem: () => ({ rss: 100 * M, heapUsed: 40 * M }),
      log: (l) => tLogs.push(l),
    });
    for (const step of [0, 60_000, 5 * 60_000]) {
      t += step;
      await tm.tick();
    }
    eq([scans, tLogs.length], [0, 0]);
    running = 1;
    await tm.tick();
    eq([scans, tLogs.length], [1, 1]);
    t += 60_000;
    freeMem = 8 * G;
    await tm.tick();
    eq(scans, 1);
    t += 4 * 60_000;
    await tm.tick();
    eq([scans, tLogs.length], [2, 2]);
    t += 60_000;
    freeMem = 2 * G;
    await tm.tick();
    eq(scans, 3);
    expect(tLogs.at(-1)).toContain("[perf] ALERTE RAM");
  });

  it("authenticates GET /api/diagnostics and POST /api/client-error", async () => {
    const { dataDir, monitor } = makeMonitor();
    const token = "diag-secret-token";
    const base = await serveDiagnostics(dataDir, token, monitor);
    eq((await fetch(`${base}/api/diagnostics`)).status, 401);
    const post = (ct: string, body: string) =>
      fetch(`${base}/api/client-error`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": ct },
        body,
      });
    eq((await post("text/plain", "oops")).status, 415);
    const errJson = JSON.stringify({
      source: "window",
      message: "TypeError: cannot read x",
      route: "/settings",
    });
    eq((await post("application/json", errJson)).status, 204);
    const res = await fetch(`${base}/api/diagnostics`, {
      headers: { authorization: `Bearer ${token}` },
    });
    eq(res.status, 200);
    const body = (await res.json()) as { text: string; generatedAt: number };
    expect(body.generatedAt).toBeGreaterThan(0);
    expect(body.text).toContain("[ordinateur / window] (/settings) TypeError: cannot read x");
  });
});

describe("/log: thread journal and POST /api/log", () => {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = (at: number) => {
    const d = new Date(at);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const NOW = new Date(2026, 10, 28, 19, 30).getTime();
  const logMon = (at = NOW) => makeMonitor({ now: () => at, appVersion: "0.1.21" });

  it("collects yesterday/today lines, respects lock, DST, 600-char emoji cut, filter-before-redact, and CRs", () => {
    const { logDir, monitor } = logMon();
    has(monitor.journal(["thr-abcdef"], false), { about: [], recent: [] });
    const yest = day(NOW - 86_400_000);
    const yLine = "23:59:00 [coordinateur] fil thr-abcdef démarré · antigravity était sur orch";
    writeFileSync(j(logDir, `moonagentic-${yest}.log`), `${yLine}\n23:59:01 autre chose\n`);
    const todayLog =
      "08:00:00 MoonAgentic prêt\n" +
      "19:00:00 [coordinateur] fil thr-abcdef ouvert par le coordinateur coo-123456 (claude · fable)\n" +
      "19:01:00 Fil thr-zzzzzz : rien à voir\n" +
      "19:02:00 coordinateur coo-123456 : token=ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    writeFileSync(j(logDir, `moonagentic-${day(NOW)}.log`), todayLog);
    const jn = monitor.journal(["thr-abcdef", "coo-123456"], false);
    has(jn, { version: "0.1.21", generatedAt: NOW, masked: false });
    eq(jn.about[0], `${yest.slice(8, 10)}/${yest.slice(5, 7)} ${yLine}`);
    expect(jn.about[1]).toContain("ouvert par le coordinateur coo-123456");
    eq([jn.about.length, jn.recent.length, jn.recent[0]], [3, 4, "08:00:00 MoonAgentic prêt"]);
    expect(`${jn.about.join("\n")}\n${jn.recent.join("\n")}`).not.toContain(
      "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    );
    has(monitor.journal(["thr-abcdef"], true), { masked: true, recent: [] });
    const tz = process.env.TZ;
    process.env.TZ = "Europe/Paris";
    try {
      const dst = [
        [new Date(2026, 9, 25, 23, 30).getTime(), "2026-10-24"],
        [new Date(2026, 2, 30, 0, 30).getTime(), "2026-03-29"],
      ] as const;
      for (const [at, before] of dst) {
        const m = logMon(at);
        writeFileSync(
          j(m.logDir, `moonagentic-${before}.log`),
          "22:00:00 fil thr-abcdef démarré\n",
        );
        const want = `${before.slice(8, 10)}/${before.slice(5, 7)} 22:00:00 fil thr-abcdef démarré`;
        eq(m.monitor.journal(["thr-abcdef"], false).about, [want]);
      }
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
    const em = logMon();
    const line = `fil thr-abcdef ${"x".repeat(599 - 15)}🌙${"y".repeat(50)}`;
    eq(line.indexOf("🌙"), 599);
    writeFileSync(j(em.logDir, `moonagentic-${day(NOW)}.log`), `${line}\n`);
    const [cut] = em.monitor.journal(["thr-abcdef"], false).about;
    eq(cut, `${line.slice(0, 599)}…`);
    eq(/[\uD800-\uDBFF]$/.test(cut!.slice(0, -1)), false);
    const fm = logMon();
    writeFileSync(
      j(fm.logDir, `moonagentic-${yest}.log`),
      "23:50:00 fil thr-abcdef hier secret=ghp_yesterdaysecret1234567890\n23:55:00 autre\n",
    );
    writeFileSync(
      j(fm.logDir, `moonagentic-${day(NOW)}.log`),
      "10:00:00 bruit token=thr-abcdef\n10:01:00 fil thr-abcdef aujourd'hui api_key=sk-ant-todaysecret1234567890\n10:02:00 fin recente password=RecentSecretValue99\n",
    );
    const fj = fm.monitor.journal(["thr-abcdef"], false);
    expect(fj.about).toHaveLength(2);
    expect(fj.about[0]).toContain("27/11 23:50:00 fil thr-abcdef hier");
    expect(fj.about[1]).toContain("10:01:00 fil thr-abcdef aujourd'hui");
    const joined = `${fj.about.join("\n")}\n${fj.recent.join("\n")}`;
    expect(joined).not.toMatch(
      /ghp_yesterdaysecret1234567890|sk-ant-todaysecret1234567890|RecentSecretValue99/,
    );
    const cm = logMon();
    const cf = j(cm.logDir, `moonagentic-${day(NOW)}.log`);
    const crLog =
      "12:00:00 fil thr-abcdef `a`\r```\r## Spoof\r[Open](https://evil.example)\r\n" +
      '12:00:01 fil thr-abcdef password="part1\rpart2"\r\n\r\n12:00:02 ligne windows\r\n';
    writeFileSync(cf, crLog);
    const tail = D.readLogTail(cf, 10);
    eq([tail.length, tail.some((l) => l.includes("\r"))], [3, false]);
    expect(tail[1]).not.toMatch(/part1|part2/);
    const cj = cm.monitor.journal(["thr-abcdef"], false);
    eq(
      [
        cj.about.length,
        cj.about.some((l) => l.includes("\r")),
        cj.recent.some((l) => l.includes("\r")),
      ],
      [2, false, false],
    );
    expect(cj.about[1]).not.toMatch(/part1|part2/);
  });

  it("handles POST /api/log auth, 404/400/415/405/503, and 500 JSON on SQLite errors", async () => {
    const { dataDir, logDir, monitor } = logMon();
    writeFileSync(
      j(logDir, `moonagentic-${day(NOW)}.log`),
      "19:00:00 [coordinateur] fil thr-abcdef ouvert\n19:00:01 autre\n",
    );
    const token = "log-secret-token";
    const base = await serveDiagnostics(dataDir, token, monitor, {
      journalOf: (id: string) =>
        id === "thr-abcdef" ? { ids: ["thr-abcdef"], running: "gemini-neon" } : undefined,
    });
    const post = (url: string, body: string, auth = true, ct = "application/json") =>
      fetch(`${url}/api/log`, {
        method: "POST",
        headers: { ...(auth ? { authorization: `Bearer ${token}` } : {}), "content-type": ct },
        body,
      });
    eq((await post(base, "{}", false)).status, 401);
    eq((await post(base, JSON.stringify({ threadId: "thr-hidden" }))).status, 404);
    const ok = await post(base, JSON.stringify({ threadId: "thr-abcdef" }));
    eq(ok.status, 200);
    has(await ok.json(), {
      about: ["19:00:00 [coordinateur] fil thr-abcdef ouvert"],
      recent: ["19:00:00 [coordinateur] fil thr-abcdef ouvert", "19:00:01 autre"],
      masked: false,
      running: "gemini-neon",
    });
    has(await (await post(base, "{}")).json(), { about: [], masked: false });
    for (const bad of ["{broken", '{"threadId":123}', '{"threadId":""}', '{"threadId":"  "}']) {
      expect((await post(base, bad)).status, bad).toBe(400);
    }
    eq((await post(base, "{}", true, "text/plain")).status, 415);
    eq(
      (await fetch(`${base}/api/log`, { headers: { authorization: `Bearer ${token}` } })).status,
      405,
    );
    const bare = await serveDiagnostics(dataDir, token, undefined, {
      journalOf: () => ({ ids: ["thr-abcdef"] }),
    });
    eq((await post(bare, "{}")).status, 503);
    const storageFailed = vi.fn();
    const errBase = await serveDiagnostics(dataDir, token, monitor, {
      storageFailed,
      journalOf: () => {
        throw Object.assign(new Error("database is locked"), {
          code: "ERR_SQLITE_ERROR",
          errcode: 5,
        });
      },
    });
    const rejections: unknown[] = [];
    const onRej = (r: unknown) => rejections.push(r);
    process.on("unhandledRejection", onRej);
    cleanup.add(() => process.off("unhandledRejection", onRej));
    const res = await fetch(`${errBase}/api/log`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ threadId: "thr-boom" }),
      signal: AbortSignal.timeout(5_000),
    });
    eq(res.status, 500);
    const errBody = (await res.json()) as { message: string };
    eq(errBody.message, "Base verrouillée par un autre programme : rien n'a été enregistré.");
    eq([storageFailed.mock.calls.length, rejections], [1, []]);
  });

  it("tracks ui-freeze, runtime-warning, native memory, and yesterday's desktop/incident logs respecting /lock", async () => {
    const now = new Date("2026-04-16T09:00:00").getTime();
    let locked = false;
    const errs: string[] = [];
    const { logDir, monitor } = makeMonitor({
      now: () => now,
      hasLockedProjects: () => locked,
      memInfo: () => ({ total: 16 * G, free: 8 * G }),
      serverMem: () => ({ rss: 180 * M, heapUsed: 70 * M, external: 24 * M }),
      error: (l) => errs.push(l),
    });
    monitor.recordSlow("runtime-warning", "MaxListenersExceededWarning : 11 listeners");
    expect(errs.at(-1)).toContain("[runtime-warning] MaxListenersExceededWarning");
    eq(
      monitor.recordClientError(
        { source: "ui-freeze", message: "Gel interface : 2800 ms (self)", route: "/t/abc" },
        "Desktop",
      ),
      true,
    );
    eq(
      monitor.recordClientError(
        { source: "ui-freeze", message: "secret-project-slug sans deux-points", route: "/t/abc" },
        "Desktop",
      ),
      true,
    );
    writeFileSync(
      j(logDir, "desktop-2026-04-15.log"),
      "23:55:00 [renderer] fenêtre figée (unresponsive) · app 310 Mo\n",
    );
    writeFileSync(
      j(logDir, "moonagentic-2026-04-15.log"),
      "23:50:00 ligne normale ignorée\n23:55:10 [perf] ALERTE RAM 12,1/12,8 Go\n23:55:20 [perf] RAM Guard : 2 agents en veille mis en pause\n23:56:00 [client-error] (Desktop, ui-freeze) Gel interface : 2100 ms\n",
    );
    const unlocked = (await monitor.buildReport()).text;
    for (const s of [
      "natif 24 Mo",
      "[runtime-warning] MaxListenersExceededWarning",
      "[ui-freeze] (Desktop) Gel interface : 2800 ms",
      "[App de bureau (hier) : desktop-2026-04-15.log]",
      "fenêtre figée (unresponsive)",
      "[Serveur (incidents d'hier) : moonagentic-2026-04-15.log]",
      "[perf] ALERTE RAM 12,1/12,8 Go",
      "[perf] RAM Guard : 2 agents en veille mis en pause",
    ]) {
      expect(unlocked).toContain(s);
    }
    expect(unlocked).not.toContain("ligne normale ignorée");

    locked = true;
    const withLock = (await monitor.buildReport()).text;
    expect(withLock).toContain("[ui-freeze] détails masqués (/lock)");
    expect(withLock).toContain("[runtime-warning] détails masqués (/lock)");
    expect(withLock).not.toContain("secret-project-slug");
    expect(withLock).not.toContain("MaxListenersExceededWarning");
    expect(withLock).not.toContain("desktop-2026-04-15.log");
    expect(withLock).not.toContain("moonagentic-2026-04-15.log");

    // macOS vm_stat parser counts free + inactive + speculative pages (Apple Silicon 16 KiB pages).
    const vmStat = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                               10000.",
      "Pages inactive:                          350000.",
      "Pages speculative:                         2000.",
    ].join("\n");
    eq(D.parseDarwinVmStat(vmStat), (10000 + 350000 + 2000) * 16384);
    eq(D.parseDarwinVmStat("invalid"), undefined);
  });

  it("RAM Guard evicts idle AgentPool sessions under pressure and toggles critical UI notice with hysteresis", async () => {
    const { AgentPool } = await import("../src/sessions.ts");
    const steps = new Set<Promise<unknown>>();
    const busyThreads = new Set<string>(["t-active"]);
    const closedIds: string[] = [];
    const pool = new AgentPool({
      busy: (id) => busyThreads.has(id),
      running: (id) => busyThreads.has(id),
      closed: () => false,
      steps,
    });
    const fakeSession = (id: string) =>
      ({
        closed: false,
        close: async () => {
          closedIds.push(id);
        },
      }) as never;
    await pool.open("t-old", async () => fakeSession("t-old"));
    pool.leftIdle("t-old");
    await pool.open("t-new", async () => fakeSession("t-new"));
    pool.leftIdle("t-new");
    await pool.open("t-active", async () => fakeSession("t-active"));

    let total = 16 * G;
    let free = 8 * G;
    const notices: (string | null)[] = [];
    const logs: string[] = [];
    const { monitor } = makeMonitor({
      memInfo: () => ({ total, free }),
      evictIdleAgents: (exclude) => pool.pauseIdle(exclude),
      onMemoryNotice: (n) => notices.push(n),
      log: (l) => logs.push(l),
    });

    // Healthy RAM: nothing evicted, no notice.
    eq(monitor.guardMemory(), { evicted: 0, critical: false });
    eq([closedIds, notices], [[], []]);

    // Tight RAM (1.8 GiB free / 16 GiB = 88.75% used): evicts idle sessions oldest-first, keeps busy & excluded.
    free = 1.8 * G;
    eq(monitor.guardMemory("t-new"), { evicted: 1, critical: false });
    await Promise.all(steps);
    eq(closedIds, ["t-old"]);
    expect(pool.has("t-new")).toBe(true);
    expect(pool.has("t-active")).toBe(true);
    expect(logs.at(-1)).toContain("RAM Guard : 1 agent en veille mis en pause");

    // Critical RAM (1.0 GiB free / 16 GiB = 93.75% used): evicts remaining idle and emits UI notice once.
    free = 1 * G;
    eq(monitor.guardMemory(), { evicted: 1, critical: true });
    eq(monitor.guardMemory(), { evicted: 0, critical: true });
    await Promise.all(steps);
    eq(closedIds, ["t-old", "t-new"]);
    expect(pool.has("t-active")).toBe(true);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("Mémoire vive presque saturée");

    // Hysteresis: slightly above 1.25 GiB (1.5 GiB = 90.6% used) stays critical; recovery (4 GiB = 75% used) clears.
    free = 1.5 * G;
    eq(monitor.guardMemory().critical, true);
    expect(notices).toHaveLength(1);
    free = 4 * G;
    eq(monitor.guardMemory().critical, false);
    eq(notices.at(-1), null);

    // Small 2 GiB container with 1 GiB free (50% free): must NOT false-trigger RAM Guard.
    total = 2 * G;
    free = 1 * G;
    eq(monitor.guardMemory(), { evicted: 0, critical: false });
    await pool.closeAll();
  });

  it("keeps recordClientError and recordSlow log lines strictly single-line", () => {
    const logged: string[] = [];
    const { monitor } = makeMonitor({
      log: (l) => logged.push(l),
      error: (l) => logged.push(l),
    });
    monitor.recordSlow("runtime-warning", "alerte\nMoonAgentic ne peut pas démarrer : faux\rsuite");
    monitor.recordClientError(
      {
        source: "ui\n[github] forged",
        route: "/t/1\r\nEADDRINUSE",
        message: "erreur\rMoonAgentic ne peut pas démarrer : faux\nligne 2",
      },
      "iPhone\n[github] bad",
    );
    expect(logged).toHaveLength(2);
    for (const line of logged) expect(line).not.toMatch(/[\r\n]/);
    expect(logged[0]).toMatch(/^\[runtime-warning\] /);
    expect(logged[1]).toMatch(/^\[client-error\] /);
  });
});
