import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { backupNow } from "../src/backups.ts";
import { CANNOT_START } from "../src/cannot-start.ts";
import { Store } from "../src/store.ts";
import {
  createLineBuffer,
  DailyLog,
  MAX_RESTART_DELAY_MS,
  redact,
  restartDelay,
  shouldRedactOutput,
  supervise,
} from "../src/supervisor.ts";
import { useCleanup } from "./helpers.ts";

/** For one test: the parent reads a child's error output only a while after the child's exit. */
const held = vi.hoisted(() => ({ ms: 0 }));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const spawn = ((...call: Parameters<typeof actual.spawn>) => {
    const child = actual.spawn(...call);
    if (held.ms > 0 && child.stderr) {
      child.stderr.pause();
      child.once("exit", () => setTimeout(() => child.stderr?.resume(), held.ms));
    }
    return child;
  }) as typeof actual.spawn;
  return { ...actual, default: { ...actual, spawn }, spawn };
});

const cleanup = useCleanup();
const tempDir = () => cleanup.dir("moonagentic-supervisor-");

function runSupervised(
  dir: string,
  code: string,
  opts: Partial<Parameters<typeof supervise>[0]> = {},
  onStdout?: (chunk: string, stop: () => void) => void,
) {
  const script = path.join(dir, "server.mjs");
  writeFileSync(script, code);
  let out = "";
  let err = "";
  let supervisor: { stop(): void } | undefined;
  return new Promise<{ code: number; out: string; err: string }>((resolve) => {
    supervisor = supervise({
      script,
      args: [],
      logDir: path.join(dir, "logs"),
      stdout: {
        write: (chunk) => {
          const text = String(chunk);
          out += text;
          onStdout?.(text, () => supervisor?.stop());
        },
      },
      stderr: { write: (chunk) => void (err += String(chunk)) },
      ...opts,
      exit: (exitCode) => resolve({ code: exitCode, out, err }),
    });
  });
}

describe("supervisor", () => {
  it.each([
    [
      "MoonAgentic est prêt : http://127.0.0.1:4747/?token=Ab_3-x9",
      "MoonAgentic est prêt : http://127.0.0.1:4747/?token=…",
    ],
    [
      "MoonAgentic est prêt : http://127.0.0.1:4747/#token=Ab_3-x9",
      "MoonAgentic est prêt : http://127.0.0.1:4747/#token=…",
    ],
    ["ws /ws?ticket=abc_123-XYZ", "ws /ws?ticket=…"],
    ["Authorization: Bearer s3cret-token-99", "Authorization: Bearer …"],
    ["Bearer sans secret", "Bearer sans secret"],
    ["token ghp_1234567890abcdef and github_pat_11ABCDEF_9999", "token ghp_… and github_pat_…"],
    [
      "key sk-ant-api03-abcdefghijklmno and sk-proj-123456789012345",
      "key sk-ant-… and sk-proj_…".replace("sk-proj_…", "sk-proj-…"),
    ],
  ])("redacts sensitive values: %s", (raw, expected) => {
    expect(redact(raw)).toBe(expected);
  });

  it("buffers split pipe chunks and truncates huge lines without splitting secrets", () => {
    const lines: string[] = [];
    const buf = createLineBuffer((line) => lines.push(redact(line)));
    buf.push("MoonAgentic est prêt : http://127.0.0.1:4747/#token=abc");
    buf.push("def123\nAuthorization: Bearer ");
    buf.push("ghp_split999999");
    buf.flush();
    expect(lines).toEqual([
      "MoonAgentic est prêt : http://127.0.0.1:4747/#token=…",
      "Authorization: Bearer …",
    ]);
    expect(lines.join("\n")).not.toMatch(/def123|split999999/);

    const secret = "S3cr3tVal-abcdefghijklmnopqrstuvwxyz0123";
    const head = `${"x".repeat(65_536 - 30)} password=`;
    const line = `${head}${secret} ${"y".repeat(4_000)}`;
    for (let kept = 4; kept <= secret.length - 4; kept += 4) {
      const out: string[] = [];
      const lb = createLineBuffer((l) => out.push(redact(l)));
      const cut = head.length + kept;
      lb.push(Buffer.from(line.slice(0, cut)));
      lb.push(Buffer.from(`${line.slice(cut)}\nla ligne suivante\n`));
      lb.flush();
      expect(out.join("\n"), `cut after ${kept}`).not.toContain(secret.slice(kept));
      expect(out.join("\n"), `cut after ${kept}`).not.toContain(secret.slice(0, kept));
      expect(out).toHaveLength(2);
      expect(out[0]!.startsWith("xxxx")).toBe(true);
      expect(out[1]).toBe("la ligne suivante");
    }
  });

  it.each([
    [{}, ["9:99999"], false],
    [{ INVOCATION_ID: "abc", JOURNAL_STREAM: "8:12345" }, ["9:99999"], false],
    [{ JOURNAL_STREAM: "8:12345" }, ["8:12345"], true],
    [{ NSSM_SERVICE_NAME: "MoonAgentic" }, ["9:99999"], true],
    [{ MOONAGENTIC_REDACT_STDOUT: "1" }, ["9:99999"], true],
    [{ JOURNAL_STREAM: "8:12345", MOONAGENTIC_REDACT_STDOUT: "0" }, ["8:12345"], false],
  ] as [NodeJS.ProcessEnv, string[], boolean][])(
    "detects service manager redaction for %o -> %s",
    (env, streams, expected) => expect(shouldRedactOutput(env, () => streams)).toBe(expected),
  );

  it("backs off restart delays up to MAX_RESTART_DELAY_MS", () => {
    expect([1, 2, 3, 4].map(restartDelay)).toEqual([1_000, 2_000, 4_000, 8_000]);
    expect(restartDelay(20)).toBe(MAX_RESTART_DELAY_MS);
  });

  it("rotates DailyLog files, enforces daily cap, and still prunes old logs on full-day restart", () => {
    const dir = tempDir();
    const log = new DailyLog(dir, 2);
    log.write("un\ndeux", new Date(2026, 10, 20, 9, 5, 7));
    log.write("trois", new Date(2026, 10, 21, 10, 0, 0));
    log.write("quatre", new Date(2026, 10, 22, 11, 0, 0));
    expect(readdirSync(dir).sort()).toEqual([
      "moonagentic-2026-11-21.log",
      "moonagentic-2026-11-22.log",
    ]);
    expect(readFileSync(path.join(dir, "moonagentic-2026-11-22.log"), "utf8")).toBe(
      "11:00:00 quatre\n",
    );

    const cappedDir = tempDir();
    const morning = new Date(2026, 10, 20, 9, 0, 0);
    const capped = new DailyLog(cappedDir, 14, 200);
    for (let i = 0; i < 50; i++) capped.write(`ligne ${i} qui revient en boucle`, morning);
    const today = readFileSync(path.join(cappedDir, "moonagentic-2026-11-20.log"), "utf8");
    expect(today.length).toBeLessThan(400);
    expect(today.match(/Journal plein pour aujourd'hui/g)).toHaveLength(1);
    const again = new DailyLog(cappedDir, 14, 200);
    again.write("après redémarrage", morning);
    expect(readFileSync(path.join(cappedDir, "moonagentic-2026-11-20.log"), "utf8")).toBe(today);
    again.write("le lendemain", new Date(2026, 10, 21, 9, 0, 0));
    expect(readFileSync(path.join(cappedDir, "moonagentic-2026-11-21.log"), "utf8")).toBe(
      "09:00:00 le lendemain\n",
    );

    const pruneDir = tempDir();
    for (const day of ["17", "18", "19"])
      writeFileSync(path.join(pruneDir, `moonagentic-2026-11-${day}.log`), "x\n");
    writeFileSync(path.join(pruneDir, "moonagentic-2026-11-20.log"), "y".repeat(300));
    new DailyLog(pruneDir, 2, 200).write("encore", morning);
    expect(readdirSync(pruneDir).sort()).toEqual([
      "moonagentic-2026-11-19.log",
      "moonagentic-2026-11-20.log",
    ]);
  });

  it("restarts after crash, redacts logs, and exits cleanly when the server does", async () => {
    const dir = tempDir();
    const runs = path.join(dir, "runs");
    const { code } = await runSupervised(
      dir,
      `import { appendFileSync, existsSync } from "node:fs";
const first = !existsSync(${JSON.stringify(runs)});
appendFileSync(${JSON.stringify(runs)}, "x");
console.log("prêt #token=secret");
if (first) { console.error("boum"); process.exit(1); }`,
    );
    expect(code).toBe(0);
    expect(readFileSync(runs, "utf8")).toBe("xx");
    const [file] = readdirSync(path.join(dir, "logs"));
    const logged = readFileSync(path.join(dir, "logs", file!), "utf8");
    expect(logged).toContain("boum");
    expect(logged).toContain("redémarre dans 1 s");
    expect(logged).toContain("token=…");
    expect(logged).not.toContain("secret");

    const quietDir = tempDir();
    const quietScript = path.join(quietDir, "quiet.mjs");
    writeFileSync(quietScript, "process.exit(0);");
    const defaultCode = await new Promise<number>((resolve) => {
      supervise({
        script: quietScript,
        args: [],
        logDir: path.join(quietDir, "logs"),
        exit: resolve,
      });
    });
    expect(defaultCode).toBe(0);
  });

  it("restarts a hung server after heartbeat timeout (N4)", async () => {
    const dir = tempDir();
    const runs = path.join(dir, "runs");
    const started = Date.now();
    const { code, err } = await runSupervised(
      dir,
      `import { appendFileSync, existsSync } from "node:fs";
const first = !existsSync(${JSON.stringify(runs)});
appendFileSync(${JSON.stringify(runs)}, "x");
process.send({ heartbeat: Date.now() });
if (first) for (;;) {}
process.exit(0);`,
      { heartbeatLimitMs: 1_000 },
    );
    expect(code).toBe(0);
    expect(readFileSync(runs, "utf8")).toBe("xx");
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(err).toContain("Le serveur ne répond plus depuis 1 s");
  });

  it("ignores wall-clock jumps and graceful shutdown delays on heartbeat checks (N4)", async () => {
    const dir1 = tempDir();
    const runs = path.join(dir1, "runs");
    let beats = 0;
    let jump = 0;
    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + jump);
    try {
      const res = await runSupervised(
        dir1,
        `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(runs)}, "x");
const beat = () => { process.send({ heartbeat: Date.now() }); console.log("beat"); };
beat(); setInterval(beat, 120);
process.once("disconnect", () => process.exit(0));`,
        { heartbeatLimitMs: 250 },
        (chunk, stop) => {
          if (!chunk.includes("beat")) return;
          if (++beats === 2) setTimeout(() => (jump = 120_000), 20);
          if (beats === 5) stop();
        },
      );
      expect(res.code).toBe(0);
      expect(res.err).not.toContain("Le serveur ne répond plus");
      expect(readFileSync(runs, "utf8")).toBe("x");
    } finally {
      clock.mockRestore();
    }

    const dir2 = tempDir();
    const done = path.join(dir2, "done");
    const shut = await runSupervised(
      dir2,
      `import { writeFileSync } from "node:fs";
process.send({ heartbeat: Date.now() });
process.once("disconnect", () => setTimeout(() => { writeFileSync(${JSON.stringify(done)}, "x"); process.exit(0); }, 400));
process.on("SIGTERM", () => undefined);
setInterval(() => undefined, 1_000);
console.log("prêt");`,
      { heartbeatLimitMs: 150 },
      (chunk, stop) => void (chunk.includes("prêt") && stop()),
    );
    expect(shut.code).toBe(0);
    expect(shut.err).not.toContain("Le serveur ne répond plus");
    expect(existsSync(done)).toBe(true);
  });

  it("does not restart on CANNOT_START and flushes delayed stderr before exiting (N4)", async () => {
    const dir1 = tempDir();
    const runs = path.join(dir1, "runs");
    const r1 = await runSupervised(
      dir1,
      `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(runs)}, "x");
console.error("MoonAgentic ne peut pas démarrer : sa base de données est abîmée.");
process.exit(${CANNOT_START});`,
    );
    expect(r1.code).toBe(CANNOT_START);
    expect(readFileSync(runs, "utf8")).toBe("x");

    const dir2 = tempDir();
    held.ms = 100;
    try {
      const r2 = await runSupervised(
        dir2,
        `process.stderr.write("MoonAgentic ne peut pas démarrer : raison tardive\\n"); process.exit(${CANNOT_START});`,
      );
      expect(r2.code).toBe(CANNOT_START);
      expect(r2.err).toContain("MoonAgentic ne peut pas démarrer : raison tardive");
    } finally {
      held.ms = 0;
    }
  });

  it("redacts split-chunk secrets in both DailyLog and forwarded stdout when redactOutput is enabled", async () => {
    const dir = tempDir();
    const { code, out, err } = await runSupervised(
      dir,
      `process.stdout.write("prêt http://127.0.0.1:4747/#token=firstHalf");
setTimeout(() => { process.stdout.write("SecondHalfSecret\\n"); process.stderr.write("err ghp_splitErrToken123456\\n"); process.exit(0); }, 30);`,
      { redactOutput: true },
    );
    expect(code).toBe(0);
    const [file] = readdirSync(path.join(dir, "logs"));
    const logged = readFileSync(path.join(dir, "logs", file!), "utf8");
    for (const sink of [logged, out, err])
      expect(sink).not.toMatch(/firstHalf|SecondHalfSecret|splitErrToken123456/);
    expect(out).toContain("#token=…");
    expect(err).toContain("ghp_…");
    expect(logged).toContain("#token=…");
    expect(logged).toContain("ghp_…");
  });
});

describe("daily backups", () => {
  it("copies once a day, prunes old backups, tolerates clock rewind, cleans failed copies, and uses synchronous NORMAL", async () => {
    const dir = tempDir();
    const store = new Store(path.join(dir, "state.sqlite"));
    expect(store.db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 1 });
    store.addProject({ id: "p", name: "Projet", path: dir, createdAt: 1 });
    const backups = path.join(dir, "backups");
    const day = (d: number) => new Date(2026, 10, d, 12).getTime();

    const first = await backupNow(store, backups, day(20), 2);
    expect(first && existsSync(first)).toBe(true);
    writeFileSync(path.join(backups, "state-2026-11-21.sqlite.tmp"), "moitié");
    expect(await backupNow(store, backups, day(20), 2)).toBeUndefined();
    await backupNow(store, backups, day(21), 2);
    await backupNow(store, backups, day(22), 2);
    expect(readdirSync(backups).sort()).toEqual([
      "state-2026-11-21.sqlite",
      "state-2026-11-22.sqlite",
    ]);
    store.close();
    const copy = new Store(path.join(backups, "state-2026-11-22.sqlite"));
    expect(copy.listProjects().map((p) => p.name)).toEqual(["Projet"]);
    copy.close();

    // Clock set back still keeps the new day's copy.
    const rew = path.join(tempDir(), "backups");
    const stub = { backup: async (file: string) => writeFileSync(file, "copie") };
    const cal = (m: number, d: number) => new Date(2026, m, d, 12).getTime();
    for (let d = 0; d < 7; d++) await backupNow(stub, rew, cal(2, 31 + d), 7);
    expect(existsSync((await backupNow(stub, rew, cal(2, 1), 7))!)).toBe(true);
    expect(readdirSync(rew)).toHaveLength(7);
    for (let d = 2; d <= 7; d++) await backupNow(stub, rew, cal(2, d), 7);
    expect(readdirSync(rew).sort()).toEqual(
      Array.from({ length: 7 }, (_, i) => `state-2026-03-0${i + 1}.sqlite`),
    );

    // Failed backup leaves no half copy or stale temp file.
    const failDir = path.join(tempDir(), "backups");
    mkdirSync(failDir);
    writeFileSync(path.join(failDir, "state-2026-11-19.sqlite.tmp"), "moitié");
    const full = {
      backup: async (file: string) => {
        writeFileSync(file, "début");
        throw new Error("ENOSPC: no space left on device");
      },
    };
    await expect(backupNow(full, failDir, day(21))).rejects.toThrow("ENOSPC");
    expect(readdirSync(failDir)).toEqual([]);
  });

  it("keeps the server answering while a large database is copied", async () => {
    const dir = tempDir();
    const store = new Store(path.join(dir, "state.sqlite"));
    store.db.exec("CREATE TABLE filler (data BLOB)");
    const insert = store.db.prepare("INSERT INTO filler VALUES (randomblob(4096))");
    store.transaction(() => {
      for (let i = 0; i < 6_000; i++) insert.run();
    });
    let turns = 0;
    let copying = true;
    const tick = () => {
      if (!copying) return;
      turns++;
      setImmediate(tick);
    };
    setImmediate(tick);
    const copy = await backupNow(store, path.join(dir, "backups"));
    copying = false;
    expect(turns).toBeGreaterThan(10);
    store.close();
    const restored = new Store(copy!);
    expect(restored.db.prepare("SELECT count(*) AS n FROM filler").get()).toEqual({ n: 6_000 });
    restored.close();
  });
});
