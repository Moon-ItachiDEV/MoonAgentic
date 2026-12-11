import { statSync } from "node:fs";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { Worker } from "node:worker_threads";

/** How often the size of the write-ahead log is looked at while writes happen. */
const LOOK_EVERY_MS = 1000;
/** Slowest idle polling cadence once writes stop (snaps back to 1s on any change). */
const IDLE_LOOK_MS = 15_000;
/** Retire the checkpoint worker thread after this much idle time so its V8 isolate is freed. */
const WORKER_IDLE_MS = 60_000;
/** From this size, the log is copied into the database: SQLite's own threshold. */
const CHECKPOINT_BYTES = 4 * 1024 * 1024;
/**
 * From this many free pages, a look gives as many back to the disk: a few milliseconds of
 * work each time, where all of a large removal at once would hold the server.
 */
export const SHRINK_PAGES = 1024;
/** The longest a closing database waits for the copy under way. */
const CLOSE_WAIT_MS = 10_000;

/**
 * Its own connection to the database, on a thread of its own, that copies the log into it
 * when asked. Plain JavaScript, so that it runs wherever the server runs.
 */
const WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const closed = new Int32Array(workerData.closed);
let db;
const open = () => {
  if (db) return db;
  db = new DatabaseSync(workerData.file);
  db.exec("PRAGMA busy_timeout = 1000; PRAGMA journal_size_limit = " + workerData.sizeLimit);
  return db;
};
const notifyClosed = () => {
  Atomics.store(closed, 0, 1);
  Atomics.notify(closed, 0);
};
process.once("exit", notifyClosed);
parentPort.on("message", (message) => {
  if (message === "checkpoint" || message === "truncate") {
    let ok = false;
    let busy = 1;
    try {
      const conn = open();
      const row = conn.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
      busy = Number(row?.busy ?? 0);
      if (busy === 0 && message === "truncate") {
        // Shrink an overgrown WAL file without waiting on active readers.
        conn.exec("PRAGMA busy_timeout = 0");
        try {
          const shrunk = conn.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
          busy = Number(shrunk?.busy ?? 0);
        } finally {
          conn.exec("PRAGMA busy_timeout = 1000");
        }
      }
      ok = true;
    } catch {
      try {
        db?.close();
      } catch {}
      db = undefined;
    }
    parentPort.postMessage({ ok, busy });
    return;
  }
  try {
    db?.close();
  } catch {}
  db = undefined;
  notifyClosed();
  parentPort.close();
});
`;

/**
 * Copies the write-ahead log into the database away from the server's thread. SQLite does
 * it on the write that makes the log long enough, and waits there for the disk: on a
 * Windows disk, that held the server two seconds in the middle of a thread's removal.
 */
export class Checkpoints {
  private readonly wal: string;
  private timer: NodeJS.Timeout | undefined;
  private workerIdleTimer: NodeJS.Timeout | undefined;
  private delayMs = LOOK_EVERY_MS;
  private closed = new SharedArrayBuffer(4);
  private stopped = false;
  private worker?: Worker;
  /** Idle workers currently closing SQLite so close() can still wait for their handle to release. */
  private readonly retiring = new Set<{ worker: Worker; closed: SharedArrayBuffer }>();
  /** A copy under way, or a thread that could not start: the server's thread does it then. */
  private busy = false;
  private failed = false;
  /** When the log last changed, as seen before the last copy. */
  private copied = 0;
  /** How many rows the server had changed at the last look. */
  private seen = -1;

  private readonly file: string;
  private readonly db: DatabaseSync;
  private readonly freelistStmt: StatementSync;
  private readonly changesStmt: StatementSync;

  constructor(file: string, db: DatabaseSync) {
    this.file = file;
    this.db = db;
    this.wal = `${file}-wal`;
    // A log grown big by one long write is cut back to this once copied.
    db.exec(`PRAGMA wal_autocheckpoint = 0; PRAGMA journal_size_limit = ${CHECKPOINT_BYTES * 2}`);
    this.freelistStmt = db.prepare("PRAGMA freelist_count");
    this.changesStmt = db.prepare("SELECT total_changes() AS n");
    this.schedule();
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.stopped) return;
      this.look();
      this.schedule();
    }, this.delayMs);
    this.timer.unref();
  }

  private armWorkerIdle(): void {
    if (this.workerIdleTimer) clearTimeout(this.workerIdleTimer);
    if (!this.worker || this.stopped) return;
    this.workerIdleTimer = setTimeout(() => {
      this.workerIdleTimer = undefined;
      if (this.busy || !this.worker) return;
      const idle = this.worker;
      const closed = this.closed;
      this.worker = undefined;
      const entry = { worker: idle, closed };
      this.retiring.add(entry);
      idle.removeAllListeners();
      idle.on("error", () => this.retiring.delete(entry));
      idle.once("exit", () => this.retiring.delete(entry));
      idle.postMessage("close");
    }, WORKER_IDLE_MS);
    this.workerIdleTimer.unref();
  }

  /**
   * Copies the log when it is long and changed since the last copy. An overgrown log is cut back
   * only once nothing has written to it since the last look: cutting it waits for every write,
   * and on a Windows disk a write waited longer than the server's patience, and failed.
   */
  look(): void {
    // Never while the thread copies: both would want to write, and the server would wait.
    if (this.busy) return;
    // Giving pages back writes to the log, without counting as rows changed.
    const shrunk = this.shrink();
    let changed: number;
    let quiet: boolean;
    let size: number;
    try {
      const stat = statSync(this.wal);
      // Every write is the server's, on this connection: the count of rows it changed says if
      // it wrote, where a file's time can lag behind its writes.
      const writes = Number((this.changesStmt.get() as { n: number }).n);
      quiet = writes === this.seen && !shrunk;
      this.seen = writes;
      size = stat.size;
      changed = stat.mtimeMs;
    } catch {
      this.delayMs = Math.min(IDLE_LOOK_MS, this.delayMs * 2);
      return;
    }
    if (size < CHECKPOINT_BYTES) {
      this.delayMs = quiet ? Math.min(IDLE_LOOK_MS, this.delayMs * 2) : LOOK_EVERY_MS;
      return;
    }
    this.delayMs = LOOK_EVERY_MS;
    const cut = quiet && size > CHECKPOINT_BYTES * 2;
    if (changed === this.copied && !cut) return;
    const mode = cut ? "truncate" : "checkpoint";
    const worker = this.thread();
    if (!worker) {
      // Without a thread of its own, as SQLite would have done: the log must not grow forever.
      try {
        const row = this.db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get() as
          { busy?: number } | undefined;
        if (!row?.busy) this.copied = changed;
      } catch {}
      return;
    }
    if (this.workerIdleTimer) {
      clearTimeout(this.workerIdleTimer);
      this.workerIdleTimer = undefined;
    }
    this.busy = true;
    worker.once("message", (reply: { ok?: boolean; busy?: number }) => {
      this.busy = false;
      if (reply?.ok && !reply.busy) this.copied = changed;
      this.armWorkerIdle();
    });
    worker.postMessage(mode);
  }

  /** Gives free pages back to the disk, a stretch at a time, when many are left; true if so. */
  private shrink(): boolean {
    if (this.db.isTransaction) return false;
    try {
      const { freelist_count: free } = this.freelistStmt.get() as {
        freelist_count: number;
      };
      if (free < SHRINK_PAGES) return false;
      this.db.exec(`PRAGMA incremental_vacuum(${SHRINK_PAGES})`);
      const { freelist_count: after } = this.freelistStmt.get() as {
        freelist_count: number;
      };
      return after < free;
    } catch {
      // Held by another program, or a full disk: tried again at the next look.
      return false;
    }
  }

  private thread(): Worker | undefined {
    if (this.worker || this.failed) return this.worker;
    try {
      this.closed = new SharedArrayBuffer(4);
      const worker = new Worker(WORKER, {
        eval: true,
        workerData: {
          file: this.file,
          closed: this.closed,
          sizeLimit: CHECKPOINT_BYTES * 2,
        },
      });
      worker.unref();
      const gone = () => {
        if (this.worker === worker) this.worker = undefined;
        this.busy = false;
        this.failed = true;
      };
      worker.on("error", gone);
      worker.on("exit", gone);
      this.worker = worker;
    } catch {
      this.failed = true;
    }
    return this.worker;
  }

  /** Stops copying; every worker's SQLite connection is closed before this returns. */
  close(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.workerIdleTimer) clearTimeout(this.workerIdleTimer);
    this.workerIdleTimer = undefined;
    const worker = this.worker;
    if (worker) {
      this.worker = undefined;
      worker.removeAllListeners();
      worker.on("error", () => undefined);
      worker.postMessage("close");
      // The database's folder may be removed right after: on Windows, an open file stops it.
      if (Atomics.wait(new Int32Array(this.closed), 0, 0, CLOSE_WAIT_MS) === "timed-out") {
        void worker.terminate();
      }
    }
    for (const entry of this.retiring) {
      this.retiring.delete(entry);
      if (Atomics.wait(new Int32Array(entry.closed), 0, 0, CLOSE_WAIT_MS) === "timed-out") {
        void entry.worker.terminate();
      }
    }
  }
}
