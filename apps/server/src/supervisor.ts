import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, fstatSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { CANNOT_START } from "./cannot-start.ts";
import { ALREADY_RUNNING } from "./instance.ts";
import { redact } from "./redact.ts";

/** Days of log files kept. */
export const LOG_DAYS = 14;
/**
 * The most one day's file holds: an agent or an error repeating in a loop all night would
 * otherwise fill the disk. Past it, the day's lines are dropped, saying so once.
 */
export const MAX_LOG_DAY_BYTES = 50 * 1024 * 1024;
const LOG_FILE = /^moonagentic-(\d{4}-\d{2}-\d{2})\.log$/;
/** Crashes closer together than this count as a run of them, each waiting longer. */
const CRASH_WINDOW_MS = 10 * 60_000;
/** The longest wait before starting again, so a server that keeps failing still comes back. */
export const MAX_RESTART_DELAY_MS = 60_000;
/** How long the server may take to stop when asked, before it is ended. */
const STOP_LIMIT_MS = 20_000;
/** How long a server's output may stay open after its exit, before it is taken as read. */
const OUTPUT_LIMIT_MS = 2_000;
/** How often a server that is ready tells its supervisor it still answers. */
export const HEARTBEAT_MS = 10_000;
/**
 * Silent this long once ready, the server is taken for stuck (a loop, a stopped process) and
 * ended, then started again: long enough for a slow disk or a long copy, not for a night.
 */
export const HEARTBEAT_LIMIT_MS = 60_000;
/** The start of the line said then, which the desktop app looks for. */
export const UNRESPONSIVE_LINE = "Le serveur ne répond plus";

/** A message from the server that says it still answers. */
const isHeartbeat = (message: unknown): boolean =>
  !!message &&
  typeof message === "object" &&
  typeof (message as { heartbeat?: unknown }).heartbeat === "number";

/** Caps an unterminated line held in memory so a broken stream cannot grow forever. */
const MAX_LINE_BUFFER = 64 * 1024;

const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeOf = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

export { redact };

const currentStdStreams = (): string[] => {
  const streams: string[] = [];
  for (const fd of [1, 2]) {
    try {
      const stat = fstatSync(fd);
      streams.push(`${stat.dev}:${stat.ino}`);
    } catch {
      // closed or unavailable descriptor
    }
  }
  return streams;
};

/**
 * True when stdout/stderr goes directly into a service manager's persistent journal (per
 * `systemd.exec(5)`: fd 1 or 2 matches `JOURNAL_STREAM=<dev>:<ino>`, or NSSM) or the operator
 * explicitly set `MOONAGENTIC_REDACT_STDOUT=1`. Checking the actual stream avoids false positives
 * in terminals and CI runners that inherit systemd variables while piping child output.
 */
export function shouldRedactOutput(
  env: NodeJS.ProcessEnv = process.env,
  stdStreams: () => string[] = currentStdStreams,
): boolean {
  if (env.MOONAGENTIC_REDACT_STDOUT === "1" || env.MOONAGENTIC_REDACT_STDOUT === "true") {
    return true;
  }
  if (env.MOONAGENTIC_REDACT_STDOUT === "0" || env.MOONAGENTIC_REDACT_STDOUT === "false") {
    return false;
  }
  if (env.NSSM_SERVICE_NAME) return true;
  const journal = env.JOURNAL_STREAM?.trim();
  return Boolean(journal && stdStreams().includes(journal));
}

/** Ends a line too long to be kept whole: what followed it is not written. */
export const LINE_CUT = "[ligne coupée]";

/**
 * Reassembles pipe chunks into complete lines before redacting or logging, so a secret split
 * across two reads never escapes in clear text. A line longer than what is held is written by
 * its start only: its rest, which may begin with the end of a secret cut in two, is not.
 */
export function createLineBuffer(onLine: (line: string) => void): {
  push(chunk: Buffer | string): void;
  flush(): void;
} {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  // In the rest of a line already cut, until its end.
  let skipping = false;
  const emit = (text: string) => {
    if (!text) return;
    pending += text;
    const parts = pending.split(/\r?\n/);
    pending = parts.pop() ?? "";
    for (const line of parts) {
      if (skipping) skipping = false;
      else onLine(line);
    }
    if (pending.length >= MAX_LINE_BUFFER) {
      if (!skipping) onLine(`${pending} ${LINE_CUT}`);
      pending = "";
      skipping = true;
    }
  };
  return {
    push: (chunk) => emit(typeof chunk === "string" ? chunk : decoder.write(chunk)),
    flush: () => {
      emit(decoder.end());
      if (pending && !skipping) onLine(pending);
      pending = "";
      skipping = false;
    },
  };
}

/** Wait before the next start, given how many crashes came close together. */
export const restartDelay = (crashes: number) =>
  Math.min(MAX_RESTART_DELAY_MS, 1_000 * 2 ** Math.max(0, crashes - 1));

/**
 * One file a day in `dir`, the oldest deleted past `days`, each at most `maxBytes`; a line
 * that cannot be written is lost.
 */
export class DailyLog {
  private readonly dir: string;
  private readonly days: number;
  private readonly maxBytes: number;
  private day = "";
  private pruneDue = false;
  /** What today's file holds, counted from its size when the day began here. */
  private bytes = 0;
  private full = false;

  constructor(dir: string, days = LOG_DAYS, maxBytes = MAX_LOG_DAY_BYTES) {
    this.dir = dir;
    this.days = days;
    this.maxBytes = maxBytes;
  }

  /** The file today's lines go to. */
  file(now = new Date()): string {
    return path.join(this.dir, `moonagentic-${dayOf(now)}.log`);
  }

  write(text: string, now = new Date()): void {
    try {
      if (dayOf(now) !== this.day) this.rotate(now);
      const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
      if (!lines.length) return;
      if (this.full) {
        // A restart on a day already full still deletes the oldest days.
        if (this.pruneDue) this.prune();
        return;
      }
      const stamp = timeOf(now);
      let chunk = lines.map((l) => `${stamp} ${redact(l)}\n`).join("");
      if (this.bytes + Buffer.byteLength(chunk) > this.maxBytes) {
        this.full = true;
        chunk = `${stamp} Journal plein pour aujourd'hui : la suite reprend demain.\n`;
      }
      appendFileSync(this.file(now), chunk, { mode: 0o600 });
      this.bytes += Buffer.byteLength(chunk);
      // Once today's file exists, so that it counts among the days kept.
      if (this.pruneDue) this.prune();
    } catch {
      // A full disk or a locked file must not stop the server that is logging.
    }
  }

  private rotate(now: Date): void {
    this.day = dayOf(now);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.pruneDue = true;
    // A restart during the day carries on with what the file already holds.
    try {
      this.bytes = statSync(this.file(now)).size;
    } catch {
      this.bytes = 0;
    }
    this.full = this.bytes >= this.maxBytes;
  }

  private prune(): void {
    this.pruneDue = false;
    const files = readdirSync(this.dir)
      .filter((name) => LOG_FILE.test(name))
      .sort()
      .reverse();
    for (const old of files.slice(this.days)) rmSync(path.join(this.dir, old), { force: true });
  }
}

/** A message between the desktop app and the server, which the supervisor passes on. */
export const isShellMessage = (message: unknown): boolean =>
  !!message &&
  typeof message === "object" &&
  typeof (message as { moon?: unknown }).moon === "string";

export interface SuperviseOptions {
  /** The server's script, run with this Node. */
  script: string;
  args: string[];
  logDir: string;
  /** Started by the desktop app: its messages and the server's are passed on both ways. */
  relay?: boolean;
  /** Called once the supervisor is done, with the exit code to end with. */
  exit?: (code: number) => void;
  /** Redact secrets before forwarding child output to stdout/stderr (e.g. under systemd). */
  redactOutput?: boolean;
  stdout?: { write(chunk: string | Buffer): unknown };
  stderr?: { write(chunk: string | Buffer): unknown };
  /** For tests: how long a server that is ready may stay silent. */
  heartbeatLimitMs?: number;
  /** How long a server's output may stay open after its exit; OUTPUT_LIMIT_MS when left out. */
  outputLimitMs?: number;
}

/**
 * Runs the server and starts it again whenever it ends on a failure, sooner the first time,
 * later when failures follow each other. Everything it prints also goes to a log file. Stops
 * with it when asked to (Ctrl+C), when it ends on its own without a failure, or when it found
 * another MoonAgentic running on its data folder.
 */
export function supervise(options: SuperviseOptions): { stop(): void } {
  const log = new DailyLog(options.logDir);
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const redactOut = options.redactOutput ?? shouldRedactOutput();
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const say = (line: string, error = false) => {
    const out = redactOut ? redact(line) : line;
    (error ? stderr : stdout).write(`${out}\n`);
    log.write(line);
  };
  let child: ChildProcess | undefined;
  let stopping = false;
  let crashes: number[] = [];
  let restartTimer: NodeJS.Timeout | undefined;
  const limit = options.heartbeatLimitMs ?? HEARTBEAT_LIMIT_MS;

  const start = () => {
    restartTimer = undefined;
    const started = spawn(
      process.execPath,
      [...process.execArgv, options.script, ...options.args],
      {
        // Its closing tells the server its supervisor is gone, however that happened, so it
        // never lives on alone holding the port. It also carries the desktop app's messages.
        stdio: ["inherit", "pipe", "pipe", "ipc"],
        windowsHide: true,
      },
    );
    child = started;
    // Watched from its first beat on: a start that takes long (a migration) is not a hang.
    let lastBeat: number | undefined;
    const every = Math.min(HEARTBEAT_MS, limit / 4);
    let lastLook = Date.now();
    const watch = setInterval(() => {
      const now = Date.now();
      // A look that comes long after the one before, or before it, follows a sleep or a clock
      // set again: the server gets the whole time to say it answers, counted from here.
      const jumped = now - lastLook > every * 2 || now < lastLook;
      lastLook = now;
      if (lastBeat === undefined) return;
      if (jumped) lastBeat = now;
      // Asked to stop, its channel is closed: it can no longer say it answers, and has
      // STOP_LIMIT_MS to end.
      if (stopping || now - lastBeat < limit) return;
      clearInterval(watch);
      say(
        `${UNRESPONSIVE_LINE} depuis ${Math.round(limit / 1000)} s : il est arrêté, puis relancé. Journal : ${log.file()}`,
        true,
      );
      started.kill("SIGKILL");
    }, every);
    watch.unref();
    // What the server says to the desktop app goes on up, when the app started this one.
    started.on("message", (message) => {
      if (isHeartbeat(message)) {
        lastBeat = Date.now();
        return;
      }
      if (options.relay && isShellMessage(message) && process.send && process.connected) {
        process.send(message, undefined, undefined, () => undefined);
      }
    });
    const pipeLines = (stream: { write(chunk: string | Buffer): unknown }) =>
      createLineBuffer((line) => {
        if (redactOut) stream.write(`${redact(line)}\n`);
        log.write(line);
      });
    const outBuf = pipeLines(stdout);
    const errBuf = pipeLines(stderr);
    started.stdout?.on("data", (chunk: Buffer) => {
      if (!redactOut) stdout.write(chunk);
      outBuf.push(chunk);
    });
    started.stdout?.on("end", () => outBuf.flush());
    started.stderr?.on("data", (chunk: Buffer) => {
      if (!redactOut) stderr.write(chunk);
      errBuf.push(chunk);
    });
    started.stderr?.on("end", () => errBuf.flush());
    started.once("error", (error) =>
      say(`Impossible de lancer le serveur : ${error.message}`, true),
    );
    started.once("exit", (code, signal) => {
      clearInterval(watch);
      // The line that says why it ended may be read after its exit: its output is read to
      // the end first. Not for ever: something it started may keep that output open.
      const open = [started.stdout, started.stderr].filter((s) => s && !s.readableEnded);
      if (open.length === 0) return ended(code, signal);
      let left = open.length;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(limit);
        ended(code, signal);
      };
      const limit = setTimeout(finish, options.outputLimitMs ?? OUTPUT_LIMIT_MS);
      for (const stream of open) stream?.once("end", () => --left === 0 && finish());
    });
    const ended = (code: number | null, signal: NodeJS.Signals | null) => {
      outBuf.flush();
      errBuf.flush();
      child = undefined;
      if (stopping) return exit(0);
      if (code === 0) return exit(0);
      // Another MoonAgentic holds the data folder: starting again would change nothing.
      if (code === ALREADY_RUNNING) return exit(ALREADY_RUNNING);
      // Nor on a database it cannot open: the server said why, and what to do.
      if (code === CANNOT_START) return exit(CANNOT_START);
      const now = Date.now();
      crashes = [...crashes.filter((t) => now - t < CRASH_WINDOW_MS), now];
      const delay = restartDelay(crashes.length);
      say(
        `Le serveur s'est arrêté sur une erreur (${signal ?? `code ${code}`}) : il redémarre dans ${Math.round(delay / 1000)} s. Journal : ${log.file()}`,
        true,
      );
      restartTimer = setTimeout(start, delay);
    };
  };

  const stop = () => {
    if (stopping) return;
    stopping = true;
    clearTimeout(restartTimer);
    if (options.relay) process.off("message", fromShell);
    if (!child) return exit(0);
    // Windows has no signal that lets the server stop its agents first: closing the channel
    // asks it to, there as elsewhere.
    if (child.connected) child.disconnect();
    if (process.platform !== "win32") child.kill("SIGTERM");
    setTimeout(() => {
      child?.kill("SIGKILL");
      exit(0);
    }, STOP_LIMIT_MS).unref();
  };

  // What the desktop app says to the server goes on down, to the server running now.
  const fromShell = (message: unknown) => {
    if (isShellMessage(message) && child?.connected) {
      child.send(message as object, undefined, undefined, () => undefined);
    }
  };
  if (options.relay && process.send) process.on("message", fromShell);
  log.write("—— MoonAgentic démarre ——");
  start();
  return { stop };
}
