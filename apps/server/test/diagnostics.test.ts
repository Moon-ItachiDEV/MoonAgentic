import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtifactLinks } from "../src/artifacts.ts";
import { Attachments } from "../src/attachments.ts";
import { Devices } from "../src/devices.ts";
import {
  type AgentProcessRef,
  DiagnosticsMonitor,
  formatBytes,
  formatUptime,
  parsePosixPs,
  parseWindowsProcesses,
  type ProcessInfo,
  readLogTail,
  sumProcessTreeBytes,
} from "../src/diagnostics.ts";
import { createHttpServer } from "../src/http.ts";
import type { Hub } from "../src/hub.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function tempDirs() {
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-diag-"));
  const dataDir = path.join(root, "data");
  const logDir = path.join(dataDir, "logs");
  const worktreesDir = path.join(dataDir, "worktrees");
  mkdirSync(logDir, { recursive: true });
  mkdirSync(worktreesDir, { recursive: true });
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  return { root, dataDir, logDir, worktreesDir };
}

describe("process-tree memory parsing", () => {
  it("parses POSIX ps output (KiB to bytes) and ignores invalid lines", () => {
    const out = [
      "  100     1  102400",
      "  101   100   51200",
      "  bad   line",
      "",
      "  200   101   25600",
    ].join("\n");
    expect(parsePosixPs(out)).toEqual([
      { pid: 100, ppid: 1, bytes: 102400 * 1024 },
      { pid: 101, ppid: 100, bytes: 51200 * 1024 },
      { pid: 200, ppid: 101, bytes: 25600 * 1024 },
    ]);
  });

  it("parses Windows Get-CimInstance CSV output (WorkingSetSize in bytes)", () => {
    const out = [
      "4200,1000,268435456\r",
      "4201,4200,134217728\r",
      "not,a,process\r",
      "4202,4201,0\r",
    ].join("\n");
    expect(parseWindowsProcesses(out)).toEqual([
      { pid: 4200, ppid: 1000, bytes: 268435456 },
      { pid: 4201, ppid: 4200, bytes: 134217728 },
      { pid: 4202, ppid: 4201, bytes: 0 },
    ]);
  });

  it("sums an agent's full descendant tree and guards against PID cycles", () => {
    const procs: ProcessInfo[] = [
      { pid: 10, ppid: 1, bytes: 100_000_000 },
      { pid: 11, ppid: 10, bytes: 50_000_000 },
      { pid: 12, ppid: 11, bytes: 25_000_000 },
      { pid: 99, ppid: 1, bytes: 999_000_000 },
      // Cycle between 30 and 31
      { pid: 30, ppid: 31, bytes: 10 },
      { pid: 31, ppid: 30, bytes: 20 },
    ];
    expect(sumProcessTreeBytes(10, procs)).toEqual({ bytes: 175_000_000, count: 3 });
    expect(sumProcessTreeBytes(999, procs)).toEqual({ bytes: 0, count: 0 });
    expect(sumProcessTreeBytes(30, procs)).toEqual({ bytes: 30, count: 2 });
  });

  it("formats byte sizes and uptimes in French", () => {
    expect(formatBytes(0)).toBe("0 o");
    expect(formatBytes(512 * 1024)).toBe("512 Ko");
    expect(formatBytes(250 * 1024 ** 2)).toBe("250 Mo");
    expect(formatBytes(16 * 1024 ** 3)).toBe("16,0 Go");
    expect(formatUptime(42)).toBe("42 s");
    expect(formatUptime(125)).toBe("2 min 5 s");
    expect(formatUptime(3_660)).toBe("1 h 1 min");
    expect(formatUptime(90_000)).toBe("1 j 1 h 0 min");
  });
});

describe("readLogTail", () => {
  it("reads only the end of a file and redacts tokens and API keys", () => {
    const { logDir } = tempDirs();
    const file = path.join(logDir, "sample.log");
    const lines = [
      "08:00:00 démarrage http://localhost:4747/#token=secret-token-123",
      "08:00:01 Authorization: Bearer abcdef1234567890",
      "08:00:02 github ghp_1234567890abcdef and sk-ant-abcdef1234567890",
      "08:00:03 tout va bien",
    ];
    writeFileSync(file, lines.join("\n") + "\n", "utf8");

    const tail = readLogTail(file, 3);
    expect(tail).toHaveLength(3);
    expect(tail[0]).toContain("Bearer …");
    expect(tail[0]).not.toContain("abcdef1234567890");
    expect(tail[1]).toContain("ghp_…");
    expect(tail[1]).toContain("sk-ant-…");
    expect(tail[2]).toBe("08:00:03 tout va bien");

    // Small read cap drops a truncated first line cleanly without crashing.
    const smallTail = readLogTail(file, 10, 40);
    expect(smallTail.at(-1)).toBe("08:00:03 tout va bien");
  });
});

describe("DiagnosticsMonitor", () => {
  it("tracks multi-agent 16 Go RAM peaks, slow events, client errors and respects /lock", async () => {
    const { dataDir, logDir, worktreesDir } = tempDirs();
    writeFileSync(path.join(dataDir, "state.sqlite"), Buffer.alloc(4096));
    writeFileSync(path.join(dataDir, "state.sqlite-wal"), Buffer.alloc(2048));
    mkdirSync(path.join(worktreesDir, "wt-1"));
    mkdirSync(path.join(worktreesDir, "wt-2"));

    let now = new Date("2026-04-15T14:30:00").getTime();
    let locked = false;
    let total = 16 * 1024 ** 3;
    let free = 9 * 1024 ** 3;
    let agents: AgentProcessRef[] = [
      { agentId: "claude", model: "opus", pid: 1000, running: true },
      { agentId: "codex", model: "gpt-5", pid: 2000, running: true },
      { agentId: "gemini", model: "neon", pid: 3000, running: false },
    ];
    const processes: ProcessInfo[] = [
      { pid: 1000, ppid: 1, bytes: 400 * 1024 ** 2 },
      { pid: 1001, ppid: 1000, bytes: 500 * 1024 ** 2 },
      { pid: 2000, ppid: 1, bytes: 600 * 1024 ** 2 },
      { pid: 3000, ppid: 1, bytes: 300 * 1024 ** 2 },
    ];
    const logs: string[] = [];
    const errs: string[] = [];

    const monitor = new DiagnosticsMonitor({
      dataDir,
      logDir,
      worktreesDir,
      appVersion: "0.1.5",
      getAgents: () => agents,
      getRunningTurns: () => agents.filter((a) => a.running).length,
      getStartingAgents: () => 0,
      hasLockedProjects: () => locked,
      sampleProcesses: async () => processes,
      now: () => now,
      memInfo: () => ({ total, free }),
      serverMem: () => ({ rss: 150 * 1024 ** 2, heapUsed: 60 * 1024 ** 2 }),
      log: (l) => logs.push(l),
      error: (l) => errs.push(l),
      sampleIntervalMs: 0,
      lagCheckMs: 0,
    });
    cleanups.push(() => monitor.stop());

    // First sample: 2 active turns / 3 live agents, 7/16 Go used.
    const first = await monitor.sampleNow();
    expect(first.runningTurns).toBe(2);
    expect(first.liveAgents).toBe(3);
    expect(first.worktrees).toBe(2);
    expect(first.agentsTotalBytes).toBe(1800 * 1024 ** 2);
    expect(first.agents[0]).toMatchObject({
      agentId: "claude",
      model: "opus",
      running: true,
      bytes: 900 * 1024 ** 2,
      processes: 2,
    });

    // Second sample: higher RAM pressure (14/16 Go used) with 1 active agent.
    now += 60_000;
    free = 2 * 1024 ** 3;
    agents = [{ agentId: "claude", model: "opus", pid: 1000, running: true }];
    await monitor.sampleNow();

    monitor.recordSlow("git", "git lent (push, 4500 ms)", 4500);
    monitor.recordSlow("agent-exit", "codex arrêté : token=should-hide");
    expect(logs.at(-1)).toContain("git lent (push, 4500 ms)");
    expect(errs.at(-1)).toContain("token=…");
    expect(errs.at(-1)).not.toContain("should-hide");

    // Client error deduplication and redaction.
    expect(
      monitor.recordClientError(
        {
          source: "react",
          message: "Crash Bearer supersecret12345",
          route: "/thread/abc?token=secret999#hash",
          stack: "at App (app.js:1:1)",
        },
        "iPhone",
      ),
    ).toBe(true);
    // Duplicate within 10s is ignored.
    expect(
      monitor.recordClientError(
        { source: "react", message: "Crash Bearer supersecret12345" },
        "iPhone",
      ),
    ).toBe(false);

    // Write today's server and desktop logs to verify inclusion + /lock hiding.
    writeFileSync(
      path.join(logDir, "moonagentic-2026-04-15.log"),
      "14:29:00 [perf] RAM 7,0/16,0 Go\n14:29:05 secret token=abc123\n",
      "utf8",
    );
    writeFileSync(
      path.join(logDir, "desktop-2026-04-15.log"),
      "14:28:00 [renderer] processus arrêté : reason=crashed\n",
      "utf8",
    );

    writeFileSync(
      path.join(logDir, "boite-noire.log"),
      "2026-04-15 14:20:00 Arrêt précédent INATTENDU : Windows a redémarré\n",
      "utf8",
    );

    const unlocked = await monitor.buildReport();
    expect(unlocked.text).toContain("Version : 0.1.5");
    expect(unlocked.text).toContain("RAM totale : 16,0 Go");
    expect(unlocked.text).toContain("Pic multi-agents");
    expect(unlocked.text).toContain("2 actifs / 3 ouverts");
    expect(unlocked.text).toContain("Pic RAM système");
    expect(unlocked.text).toContain("git lent (push, 4500 ms)");
    expect(unlocked.text).toContain("[iPhone / react] (/thread/abc)");
    expect(unlocked.text).toContain("Bearer …");
    expect(unlocked.text).toContain("[Serveur : moonagentic-2026-04-15.log]");
    expect(unlocked.text).toContain("[App de bureau : desktop-2026-04-15.log]");
    expect(unlocked.text).not.toContain("supersecret12345");
    expect(unlocked.text).not.toContain("abc123");
    expect(unlocked.text).not.toContain("secret999");

    // When /lock is active, raw server & desktop logs and agent-exit details are excluded while safe metrics remain.
    locked = true;
    const withLock = await monitor.buildReport();
    expect(withLock.text).toContain("Journaux bruts masqués tant qu'un projet est verrouillé");
    expect(withLock.text).toContain("codex arrêté : détails masqués (/lock)");
    expect(withLock.text).not.toContain("moonagentic-2026-04-15.log");
    expect(withLock.text).not.toContain("desktop-2026-04-15.log");
    expect(withLock.text).toContain("Pic multi-agents");
    // The black box says nothing of a project: it stays, so a freeze can be read while locked.
    expect(unlocked.text).toContain("--- Boîte noire de l'ordinateur (app de bureau) ---");
    expect(withLock.text).toContain("Arrêt précédent INATTENDU : Windows a redémarré");
  });

  it("rate-limits client error reports to 10 per minute", () => {
    const { dataDir, logDir, worktreesDir } = tempDirs();
    const monitor = new DiagnosticsMonitor({
      dataDir,
      logDir,
      worktreesDir,
      getAgents: () => [],
      getRunningTurns: () => 0,
      getStartingAgents: () => 0,
      hasLockedProjects: () => false,
      log: () => undefined,
      error: () => undefined,
      sampleIntervalMs: 0,
      lagCheckMs: 0,
    });
    cleanups.push(() => monitor.stop());

    for (let i = 0; i < 10; i++) {
      expect(monitor.recordClientError({ source: "window", message: `err-${i}` }, "pc")).toBe(true);
    }
    expect(monitor.recordClientError({ source: "window", message: "err-11" }, "pc")).toBe(false);
  });

  it("never spawns OS process scans while agents are idle or between 5-minute active logs", async () => {
    const { dataDir, logDir, worktreesDir } = tempDirs();
    let now = new Date("2026-04-15T15:00:00").getTime();
    let scans = 0;
    let running = 0;
    let free = 10 * 1024 ** 3;
    const total = 16 * 1024 ** 3;
    const logs: string[] = [];

    const monitor = new DiagnosticsMonitor({
      dataDir,
      logDir,
      worktreesDir,
      getAgents: () => [{ agentId: "claude", pid: 1234, running: running > 0 }],
      getRunningTurns: () => running,
      getStartingAgents: () => 0,
      hasLockedProjects: () => false,
      sampleProcesses: async () => {
        scans += 1;
        return [{ pid: 1234, ppid: 1, bytes: 200 * 1024 ** 2 }];
      },
      now: () => now,
      memInfo: () => ({ total, free }),
      serverMem: () => ({ rss: 100 * 1024 ** 2, heapUsed: 40 * 1024 ** 2 }),
      log: (l) => logs.push(l),
      error: () => undefined,
      sampleIntervalMs: 0,
      lagCheckMs: 0,
    });
    cleanups.push(() => monitor.stop());

    // Open idle agent (runningTurns = 0): zero process scans across multiple minutes.
    await monitor.tick();
    now += 60_000;
    await monitor.tick();
    now += 5 * 60_000;
    await monitor.tick();
    expect(scans).toBe(0);
    expect(logs).toHaveLength(0);

    // Active agent (runningTurns = 1): scans once on the first active log, then skips minutes 1-4.
    running = 1;
    await monitor.tick();
    expect(scans).toBe(1);
    expect(logs).toHaveLength(1);

    now += 60_000;
    free = 8 * 1024 ** 3; // RAM rises (still < 80%): peak tracked in memory with 0 process scans.
    await monitor.tick();
    expect(scans).toBe(1);

    // At +5 min, scans and logs again.
    now += 4 * 60_000;
    await monitor.tick();
    expect(scans).toBe(2);
    expect(logs).toHaveLength(2);

    // High RAM (>= 80%): immediately triggers a scan and ALERTE RAM log.
    now += 60_000;
    free = 2 * 1024 ** 3;
    await monitor.tick();
    expect(scans).toBe(3);
    expect(logs.at(-1)).toContain("[perf] ALERTE RAM");
  });
});

describe("diagnostics HTTP endpoints", () => {
  it("authenticates GET /api/diagnostics and POST /api/client-error", async () => {
    const { dataDir, logDir, worktreesDir } = tempDirs();
    const monitor = new DiagnosticsMonitor({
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
    });
    cleanups.push(() => monitor.stop());

    const devices = new Devices();
    const hub = {
      attachments: new Attachments(path.join(dataDir, "attachments")),
      artifactLinks: new ArtifactLinks(() => undefined),
      push: { forget: () => undefined },
      lockedThread: () => false,
      connect: () => () => undefined,
      handle: async () => undefined,
    } as unknown as Hub;
    const token = "diag-secret-token";
    const server = createHttpServer({ hub, token, devices, diagnostics: monitor });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    // Unauthenticated requests are rejected.
    const unauth = await fetch(`${base}/api/diagnostics`);
    expect(unauth.status).toBe(401);

    // Wrong content-type on client-error is rejected.
    const badCt = await fetch(`${base}/api/client-error`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "text/plain" },
      body: "oops",
    });
    expect(badCt.status).toBe(415);

    // Valid client error is accepted with 204 and appears in GET /api/diagnostics.
    const posted = await fetch(`${base}/api/client-error`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        source: "window",
        message: "TypeError: cannot read x",
        route: "/settings",
      }),
    });
    expect(posted.status).toBe(204);

    const res = await fetch(`${base}/api/diagnostics`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { text: string; generatedAt: number };
    expect(body.generatedAt).toBeGreaterThan(0);
    expect(body.text).toContain("[ordinateur / window] (/settings) TypeError: cannot read x");
  });
});

describe("/log: the server's journal about a thread", () => {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = (at: number) => {
    const d = new Date(at);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const NOW = new Date(2026, 10, 28, 19, 30).getTime();

  function monitorWith(logDir: string, dataDir: string, worktreesDir: string, at = NOW) {
    const monitor = new DiagnosticsMonitor({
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
      now: () => at,
      appVersion: "0.1.21",
    });
    cleanups.push(() => monitor.stop());
    return monitor;
  }

  it("gives the lines naming the thread or its coordinator, yesterday's dated, then today's end", () => {
    const { dataDir, logDir, worktreesDir } = tempDirs();
    writeFileSync(
      path.join(logDir, `moonagentic-${day(NOW - 86_400_000)}.log`),
      "23:59:00 [coordinateur] fil thr-abcdef démarré · antigravity était sur orch\n23:59:01 autre chose\n",
    );
    writeFileSync(
      path.join(logDir, `moonagentic-${day(NOW)}.log`),
      [
        "08:00:00 MoonAgentic prêt",
        "19:00:00 [coordinateur] fil thr-abcdef ouvert par le coordinateur coo-123456 (claude · fable)",
        "19:01:00 Fil thr-zzzzzz : rien à voir",
        "19:02:00 coordinateur coo-123456 : token=ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      ].join("\n"),
    );
    const journal = monitorWith(logDir, dataDir, worktreesDir).journal(
      ["thr-abcdef", "coo-123456"],
      false,
    );
    expect(journal.version).toBe("0.1.21");
    expect(journal.generatedAt).toBe(NOW);
    expect(journal.masked).toBe(false);
    expect(journal.about[0]).toBe(
      `${day(NOW - 86_400_000).slice(8, 10)}/${day(NOW - 86_400_000).slice(5, 7)} 23:59:00 [coordinateur] fil thr-abcdef démarré · antigravity était sur orch`,
    );
    expect(journal.about[1]).toContain("ouvert par le coordinateur coo-123456");
    expect(journal.about).toHaveLength(3);
    // What gives access never leaves the server.
    expect(journal.about.join("\n")).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(journal.recent).toHaveLength(4);
    expect(journal.recent[0]).toBe("08:00:00 MoonAgentic prêt");
    expect(journal.recent.join("\n")).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
  });

  it("leaves out the end of the file while a project is locked, and copes with no file", () => {
    const { dataDir, logDir, worktreesDir } = tempDirs();
    const monitor = monitorWith(logDir, dataDir, worktreesDir);
    expect(monitor.journal(["thr-abcdef"], false)).toMatchObject({ about: [], recent: [] });
    writeFileSync(
      path.join(logDir, `moonagentic-${day(NOW)}.log`),
      "19:00:00 [coordinateur] fil thr-abcdef ouvert\n19:00:01 projet verrouillé : son fil\n",
    );
    const locked = monitor.journal(["thr-abcdef"], true);
    expect(locked.masked).toBe(true);
    expect(locked.recent).toEqual([]);
    expect(locked.about).toEqual(["19:00:00 [coordinateur] fil thr-abcdef ouvert"]);
  });

  it("answers POST /api/log with the thread's lines, and 404 for a thread it may not see", async () => {
    const { dataDir, logDir, worktreesDir } = tempDirs();
    const monitor = monitorWith(logDir, dataDir, worktreesDir);
    writeFileSync(
      path.join(logDir, `moonagentic-${day(NOW)}.log`),
      "19:00:00 [coordinateur] fil thr-abcdef ouvert\n19:00:01 autre\n",
    );
    const hub = {
      attachments: new Attachments(path.join(dataDir, "attachments")),
      artifactLinks: new ArtifactLinks(() => undefined),
      push: { forget: () => undefined },
      lockedThread: () => false,
      hasLockedProjects: () => false,
      journalOf: (id: string) =>
        id === "thr-abcdef" ? { ids: ["thr-abcdef"], running: "gemini-neon" } : undefined,
      connect: () => () => undefined,
      handle: async () => undefined,
    } as unknown as Hub;
    const token = "log-secret-token";
    const server = createHttpServer({ hub, token, devices: new Devices(), diagnostics: monitor });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const { port } = server.address() as AddressInfo;
    const ask = (body: unknown, auth = true) =>
      fetch(`http://127.0.0.1:${port}/api/log`, {
        method: "POST",
        headers: {
          ...(auth ? { authorization: `Bearer ${token}` } : {}),
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });

    expect((await ask({}, false)).status).toBe(401);
    expect((await ask({ threadId: "thr-hidden" })).status).toBe(404);
    const res = await ask({ threadId: "thr-abcdef" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      about: ["19:00:00 [coordinateur] fil thr-abcdef ouvert"],
      recent: ["19:00:00 [coordinateur] fil thr-abcdef ouvert", "19:00:01 autre"],
      masked: false,
      running: "gemini-neon",
    });
    // Outside a thread: the end of the file alone.
    expect(await (await ask({})).json()).toMatchObject({ about: [], masked: false });
  });

  it("refuses what is not a request for the journal: 400, 405, 415, and 503 without diagnostics", async () => {
    const { dataDir, logDir, worktreesDir } = tempDirs();
    const hub = {
      attachments: new Attachments(path.join(dataDir, "attachments")),
      artifactLinks: new ArtifactLinks(() => undefined),
      push: { forget: () => undefined },
      lockedThread: () => false,
      hasLockedProjects: () => false,
      journalOf: () => ({ ids: ["thr-abcdef"] }),
      connect: () => () => undefined,
      handle: async () => undefined,
    } as unknown as Hub;
    const token = "log-secret-token";
    const serve = async (diagnostics?: DiagnosticsMonitor) => {
      const server = createHttpServer({ hub, token, devices: new Devices(), diagnostics });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/log`;
    };
    const url = await serve(monitorWith(logDir, dataDir, worktreesDir));
    const post = (body: string, type = "application/json") =>
      fetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": type },
        body,
      });
    for (const body of ["{broken", '{"threadId":123}', '{"threadId":""}', '{"threadId":"  "}']) {
      expect((await post(body)).status, body).toBe(400);
    }
    expect((await post("{}", "text/plain")).status).toBe(415);
    expect((await fetch(url, { headers: { authorization: `Bearer ${token}` } })).status).toBe(405);
    const bare = await serve();
    const none = await fetch(bare, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(none.status).toBe(503);
  });

  it("takes yesterday as the calendar's day before, across a change of time", () => {
    const tz = process.env.TZ;
    process.env.TZ = "Europe/Paris";
    try {
      // The evening of the day of 25 hours, then the night after the day of 23 hours.
      for (const [at, before] of [
        [new Date(2026, 9, 25, 23, 30).getTime(), "2026-10-24"],
        [new Date(2026, 2, 30, 0, 30).getTime(), "2026-03-29"],
      ] as const) {
        const { dataDir, logDir, worktreesDir } = tempDirs();
        writeFileSync(
          path.join(logDir, `moonagentic-${before}.log`),
          "22:00:00 fil thr-abcdef démarré\n",
        );
        const journal = monitorWith(logDir, dataDir, worktreesDir, at).journal(
          ["thr-abcdef"],
          false,
        );
        expect(journal.about).toEqual([
          `${before.slice(8, 10)}/${before.slice(5, 7)} 22:00:00 fil thr-abcdef démarré`,
        ]);
      }
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });

  it("cuts a long line at 600 characters, never between the two halves of an emoji", () => {
    const { dataDir, logDir, worktreesDir } = tempDirs();
    const line = `fil thr-abcdef ${"x".repeat(599 - 15)}🌙${"y".repeat(50)}`;
    expect(line.indexOf("🌙")).toBe(599);
    writeFileSync(path.join(logDir, `moonagentic-${day(NOW)}.log`), `${line}\n`);
    const [cut] = monitorWith(logDir, dataDir, worktreesDir).journal(["thr-abcdef"], false).about;
    expect(cut).toBe(`${line.slice(0, 599)}…`);
    expect(/[\uD800-\uDBFF]$/.test(cut!.slice(0, -1))).toBe(false);
  });

  it("answers POST /api/log with 500 JSON and no unhandledRejection when hub.journalOf throws", async () => {
    const { dataDir, logDir, worktreesDir } = tempDirs();
    const monitor = monitorWith(logDir, dataDir, worktreesDir);
    const storageFailed = vi.fn();
    const hub = {
      attachments: new Attachments(path.join(dataDir, "attachments")),
      artifactLinks: new ArtifactLinks(() => undefined),
      push: { forget: () => undefined },
      storageFailed,
      lockedThread: () => false,
      hasLockedProjects: () => false,
      journalOf: () => {
        const failure = new Error("database is locked") as Error & {
          code: string;
          errcode: number;
        };
        failure.code = "ERR_SQLITE_ERROR";
        failure.errcode = 5;
        throw failure;
      },
      connect: () => () => undefined,
      handle: async () => undefined,
    } as unknown as Hub;
    const token = "log-secret-token";
    const server = createHttpServer({ hub, token, devices: new Devices(), diagnostics: monitor });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const { port } = server.address() as AddressInfo;

    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);
    cleanups.push(() => {
      process.off("unhandledRejection", onRejection);
    });

    const res = await fetch(`http://127.0.0.1:${port}/api/log`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ threadId: "thr-boom" }),
      signal: AbortSignal.timeout(5_000),
    });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { message: string }).message).toBe(
      "Base verrouillée par un autre programme : rien n'a été enregistré.",
    );
    expect(storageFailed).toHaveBeenCalledTimes(1);
    expect(rejections).toEqual([]);
  });

  it("filters before redacting without losing redaction, order, or dropping hits inside secrets", () => {
    const { dataDir, logDir, worktreesDir } = tempDirs();
    writeFileSync(
      path.join(logDir, `moonagentic-${day(NOW - 86_400_000)}.log`),
      [
        "23:50:00 fil thr-abcdef hier secret=ghp_yesterdaysecret1234567890",
        "23:55:00 autre fil sans rapport",
      ].join("\n") + "\n",
    );
    writeFileSync(
      path.join(logDir, `moonagentic-${day(NOW)}.log`),
      [
        // The thread id only appears inside a redacted secret value: must not match `about`.
        "10:00:00 bruit token=thr-abcdef",
        "10:01:00 fil thr-abcdef aujourd'hui api_key=sk-ant-todaysecret1234567890",
        "10:02:00 fin recente password=RecentSecretValue99",
      ].join("\n") + "\n",
    );
    const journal = monitorWith(logDir, dataDir, worktreesDir).journal(["thr-abcdef"], false);
    expect(journal.about).toHaveLength(2);
    expect(journal.about[0]).toContain("27/11 23:50:00 fil thr-abcdef hier");
    expect(journal.about[0]).not.toContain("ghp_yesterdaysecret1234567890");
    expect(journal.about[1]).toContain("10:01:00 fil thr-abcdef aujourd'hui");
    expect(journal.about[1]).not.toContain("sk-ant-todaysecret1234567890");
    expect(journal.recent.join("\n")).not.toContain("RecentSecretValue99");
    expect(journal.recent.join("\n")).not.toContain("sk-ant-todaysecret1234567890");
  });

  it("normalizes bare carriage returns in readLogTail and journal without splitting quoted secrets", () => {
    const { dataDir, logDir, worktreesDir } = tempDirs();
    const todayFile = path.join(logDir, `moonagentic-${day(NOW)}.log`);
    writeFileSync(
      todayFile,
      [
        "12:00:00 fil thr-abcdef `a`\r```\r## Spoof\r[Open](https://evil.example)",
        '12:00:01 fil thr-abcdef password="part1\rpart2"',
        "",
        "12:00:02 ligne windows",
      ].join("\r\n") + "\r\n",
    );

    const tail = readLogTail(todayFile, 10);
    expect(tail).toHaveLength(3);
    expect(tail.some((l) => l.includes("\r"))).toBe(false);
    expect(tail[1]).not.toContain("part1");
    expect(tail[1]).not.toContain("part2");

    const journal = monitorWith(logDir, dataDir, worktreesDir).journal(["thr-abcdef"], false);
    expect(journal.about).toHaveLength(2);
    expect(journal.about.some((l) => l.includes("\r"))).toBe(false);
    expect(journal.recent.some((l) => l.includes("\r"))).toBe(false);
    expect(journal.about[1]).not.toContain("part1");
    expect(journal.about[1]).not.toContain("part2");
  });
});
