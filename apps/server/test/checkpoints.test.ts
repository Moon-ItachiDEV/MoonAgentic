// Neon, on the PR 8: the log cut back while the server writes holds its writes, and on a Windows
// disk a thread's removal failed there with « database is locked ».
import { existsSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checkpoints } from "../src/checkpoints.ts";
import { Store } from "../src/store.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
afterEach(() => vi.restoreAllMocks());

describe("WAL checkpoints and clean database shutdown", () => {
  it("checkpoints while writes continue and truncates once idle", async () => {
    const dir = cleanup.dir("moonagentic-checkpoints-");
    const file = path.join(dir, "state.sqlite");
    const db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT)");
    const checkpoints = new Checkpoints(file, db);
    cleanup.first(() => {
      checkpoints.close();
      db.close();
    });
    const inside = checkpoints as unknown as { timer: NodeJS.Timeout; busy: boolean };
    clearInterval(inside.timer);
    const asked = vi.spyOn(Worker.prototype, "postMessage");
    const insert = db.prepare("INSERT INTO t (v) VALUES (?)");
    const megabyte = "x".repeat(1024 * 1024);
    const look = async () => {
      checkpoints.look();
      while (inside.busy) await new Promise((resolve) => setTimeout(resolve, 10));
    };
    for (let i = 0; i < 2; i++) {
      db.exec("BEGIN");
      for (let j = 0; j < 9; j++) insert.run(megabyte);
      db.exec("COMMIT");
      expect(statSync(`${file}-wal`).size).toBeGreaterThan(8 * 1024 * 1024);
      await look();
    }
    expect(asked.mock.calls.map(([message]) => message)).not.toContain("truncate");
    expect(asked.mock.calls.map(([message]) => message)).toContain("checkpoint");
    await look();
    expect(asked.mock.calls.map(([message]) => message)).toContain("truncate");
    expect(statSync(`${file}-wal`).size).toBe(0);
  }, 60_000);

  it("releases all database file handles immediately on close even right after a checkpoint", async () => {
    const dir = cleanup.dir("moonagentic-closed-");
    const file = path.join(dir, "state.sqlite");
    const store = new Store(file);
    let open = true;
    cleanup.first(() => {
      if (open) store.close();
    });
    const checkpoints = (store as unknown as { checkpoints: Checkpoints }).checkpoints;
    const inside = checkpoints as unknown as {
      timer: NodeJS.Timeout;
      busy: boolean;
      worker?: Worker;
    };
    clearInterval(inside.timer);
    store.db.exec("CREATE TABLE big (v TEXT)");
    const insert = store.db.prepare("INSERT INTO big (v) VALUES (?)");
    const megabyte = "x".repeat(1024 * 1024);
    store.db.exec("BEGIN");
    for (let i = 0; i < 6; i++) insert.run(megabyte);
    store.db.exec("COMMIT");
    checkpoints.look();
    expect(inside.worker).toBeDefined();
    while (inside.busy) await new Promise((resolve) => setTimeout(resolve, 10));
    store.close();
    open = false;
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(dir)).toBe(false);
  }, 30_000);

  it.runIf(process.platform === "win32")("is told apart from one still open on Windows", () => {
    const dir = cleanup.dir("moonagentic-open-");
    const db = new DatabaseSync(path.join(dir, "state.sqlite"));
    db.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('x')");
    cleanup.first(() => db.close());
    expect(() => rmSync(dir, { recursive: true, force: true })).toThrow(/EPERM|EBUSY/);
  });
});
