// Audit of 2026-11-25, N4: a server that cannot open its database says why and what to do,
// and ends with a code that stops the relaunches; one that runs tells its supervisor so.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CANNOT_START, cannotStart } from "../src/cannot-start.ts";
import { Store } from "../src/store.ts";
import { useCleanup } from "./helpers.ts";

const SERVER = fileURLToPath(new URL("../src/server.ts", import.meta.url));
const cleanup = useCleanup();

function dataDir(fill?: (store: Store) => void): string {
  const dir = cleanup.dir("moonagentic-start-");
  const store = new Store(path.join(dir, "state.sqlite"));
  store.addProject({ id: "p", name: "p", path: dir, createdAt: 1 });
  fill?.(store);
  store.close();
  return dir;
}

interface Run {
  code: number | null;
  out: string;
  messages: unknown[];
}

function run(dir: string, until?: (run: Run) => boolean): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER, "--demo", "--port", "0", "--data-dir", dir], {
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: { ...process.env, MOONAGENTIC_HOME: dir },
    });
    const result: Run = { code: null, out: "", messages: [] };
    const look = () => {
      if (until?.(result) && child.connected) child.disconnect();
    };
    child.stdout?.on("data", (chunk: Buffer) => ((result.out += chunk.toString()), look()));
    child.stderr?.on("data", (chunk: Buffer) => ((result.out += chunk.toString()), look()));
    child.on("message", (message) => (result.messages.push(message), look()));
    const limit = setTimeout(() => child.kill("SIGKILL"), 30_000);
    child.on("exit", (code) => {
      clearTimeout(limit);
      resolve({ ...result, code });
    });
  });
}

describe("database startup guards and supervisor heartbeats (N4)", { timeout: 40_000 }, () => {
  it("exits with CANNOT_START on newer schema or damaged database, and heartbeats when healthy", async () => {
    const newer = dataDir((store) => store.db.exec("PRAGMA user_version = 99"));
    const r1 = await run(newer);
    expect(r1.code, r1.out).toBe(CANNOT_START);
    expect(r1.out).toMatch(
      /MoonAgentic ne peut pas démarrer : .*version plus récente de MoonAgentic.*Mets MoonAgentic à jour/,
    );

    const damagedDir = dataDir((store) => {
      for (let i = 0; i < 200; i++)
        store.addThread({
          id: `t${i}`,
          projectId: "p",
          title: "x".repeat(2000),
          agentId: "demo",
          status: "idle",
          permissionMode: "full",
          createdAt: 1,
          updatedAt: 1,
        });
    });
    const file = path.join(damagedDir, "state.sqlite");
    truncateSync(file, Math.floor(statSync(file).size / 2));
    mkdirSync(path.join(damagedDir, "backups"));
    writeFileSync(path.join(damagedDir, "backups", "state-2026-11-24.sqlite"), "");
    const r2 = await run(damagedDir);
    expect(r2.code, r2.out).toBe(CANNOT_START);
    expect(r2.out).toContain("MoonAgentic ne peut pas démarrer : sa base de données est abîmée");
    expect(r2.out).toContain(path.join(damagedDir, "backups", "state-2026-11-24.sqlite"));

    const healthy = dataDir();
    const r3 = await run(healthy, (now) =>
      now.messages.some((m) => typeof (m as { heartbeat?: unknown }).heartbeat === "number"),
    );
    expect(r3.out).toContain("MoonAgentic est prêt");
    expect(r3.code).toBe(0);
  });

  it("instructs removing stale WAL/SHM files beside a damaged database", () => {
    const dir = cleanup.dir("moonagentic-start-");
    const file = path.join(dir, "state.sqlite");
    const backups = path.join(dir, "backups");
    mkdirSync(backups);
    writeFileSync(path.join(backups, "state-2026-11-24.sqlite"), "");
    const damaged = Object.assign(new Error("database disk image is malformed"), { errcode: 11 });
    const said = cannotStart(damaged, file, backups);
    expect(said).toContain(`${file}-wal`);
    expect(said).toContain(`${file}-shm`);
    expect(said).toContain(path.join(backups, "state-2026-11-24.sqlite"));
  });

  it.skipIf(process.platform === "win32")(
    "shows stale WAL overwrites a restored backup unless -wal/-shm are removed first",
    () => {
      const diedAfterBackup = () => {
        const dir = cleanup.dir("moonagentic-start-");
        const file = path.join(dir, "state.sqlite");
        const backup = path.join(dir, "state-2026-11-24.sqlite");
        const db = new DatabaseSync(file);
        db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
        const insert = db.prepare("INSERT INTO t (v) VALUES (?)");
        for (let i = 0; i < 300; i++) insert.run(`avant-${i}-${"x".repeat(200)}`);
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        db.exec(`VACUUM INTO '${backup}'`);
        db.close();
        spawnSync(process.execPath, [
          "-e",
          `const { DatabaseSync } = require("node:sqlite");
          const db = new DatabaseSync(${JSON.stringify(file)});
          db.exec("PRAGMA wal_autocheckpoint = 0; DELETE FROM t WHERE id % 2 = 0");
          const update = db.prepare("UPDATE t SET v = ? WHERE id = ?");
          for (let i = 1; i < 300; i += 2) update.run("après-" + i + "-" + "y".repeat(500), i);
          process.kill(process.pid, "SIGKILL");`,
        ]);
        return { file, backup };
      };
      const rows = (file: string) => {
        const db = new DatabaseSync(file);
        try {
          return db.prepare("SELECT count(*) AS n, sum(v LIKE 'avant-%') AS before FROM t").get();
        } finally {
          db.close();
        }
      };

      const left = diedAfterBackup();
      expect(statSync(`${left.file}-wal`).size).toBeGreaterThan(0);
      copyFileSync(left.backup, left.file);
      expect(rows(left.file)).not.toEqual({ n: 300, before: 300 });

      const removed = diedAfterBackup();
      rmSync(`${removed.file}-wal`, { force: true });
      rmSync(`${removed.file}-shm`, { force: true });
      copyFileSync(removed.backup, removed.file);
      expect(rows(removed.file)).toEqual({ n: 300, before: 300 });
    },
  );
});
