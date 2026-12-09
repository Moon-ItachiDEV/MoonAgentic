import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { redact } from "./redact.ts";

/** Where the server stands, as the window and the tray icon show it. */
export type ServerState =
  | { kind: "starting" }
  | { kind: "ready"; url: string }
  | { kind: "restarting"; reason: string }
  | { kind: "stopping" }
  | { kind: "stopped" }
  /** It cannot start on its data folder, whatever the tries: it is not started again. */
  | { kind: "failed"; reason: string };

/**
 * What one line the server prints says about it, if anything: ready, why it failed, or that
 * it starts again, which says less than a reason already given.
 */
export type LineEvent = { ready: string } | { failed: string } | { restarting: string } | undefined;

const READY = /^MoonAgentic est prêt : (https?:\/\/\S+)/;
const CRASHED = /^Le serveur s'est arrêté sur une erreur/;
const PORT_TAKEN =
  /^(?:Error:\s*listen EADDRINUSE\b|Le port \d+ est déjà pris \(EADDRINUSE\)|\s*code:\s*'EADDRINUSE')/;
/** Printed by a server that found another MoonAgentic on its data folder (instance.ts). */
const ALREADY_RUNNING = /^MoonAgentic tourne déjà sur ce dossier de données/;
/** Printed by a server that cannot open its database (cannot-start.ts), with what to do. */
const CANNOT_START = /^MoonAgentic ne peut pas démarrer : (.+)/;
/** Printed by the supervisor when the server stopped answering (supervisor.ts). */
const UNRESPONSIVE = /^Le serveur ne répond plus/;
/** The launcher's exit code then: starting it again would meet the same database. */
export const CANNOT_START_CODE = 4;

/** How often a server that is ready tells its supervisor it still answers. */
export const HEARTBEAT_MS = 10_000;
/** Silent this long once ready, the server is taken for stuck and restarted. */
export const HEARTBEAT_LIMIT_MS = 60_000;
/** Days of server daily log files kept, matching `apps/server/src/supervisor.ts`. */
const LOG_DAYS = 14;
const MAX_LOG_DAY_BYTES = 50 * 1024 * 1024;
const LOG_FILE = /^moonagentic-(\d{4}-\d{2}-\d{2})\.log$/;
/** Caps an unterminated line held in memory so a broken stream cannot grow forever. */
const MAX_LINE_BUFFER = 64 * 1024;
const LINE_CUT = "[ligne coupée]";

const pad2 = (n: number) => String(n).padStart(2, "0");
const dayOf = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const timeOf = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;

const isHeartbeat = (message: unknown): boolean =>
  !!message &&
  typeof message === "object" &&
  typeof (message as { heartbeat?: unknown }).heartbeat === "number";

/** One daily server log file in `dir`, redacted and pruned after 14 days. */
class ServerDailyLog {
  private readonly dir: string;
  private day = "";
  private bytes = 0;
  private full = false;
  private pruneDue = false;

  constructor(dir: string) {
    this.dir = dir;
  }

  file(now = new Date()): string {
    return path.join(this.dir, `moonagentic-${dayOf(now)}.log`);
  }

  write(line: string, now = new Date()): void {
    if (!line) return;
    try {
      if (dayOf(now) !== this.day) this.rotate(now);
      if (this.full) {
        if (this.pruneDue) this.prune();
        return;
      }
      const stamp = timeOf(now);
      let chunk = `${stamp} ${redact(line)}\n`;
      if (this.bytes + Buffer.byteLength(chunk) > MAX_LOG_DAY_BYTES) {
        this.full = true;
        chunk = `${stamp} Journal plein pour aujourd'hui : la suite reprend demain.\n`;
      }
      appendFileSync(this.file(now), chunk, { mode: 0o600 });
      this.bytes += Buffer.byteLength(chunk);
      if (this.pruneDue) this.prune();
    } catch {
      // Never stop the shell for a log write error.
    }
  }

  private rotate(now: Date): void {
    this.day = dayOf(now);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.pruneDue = true;
    try {
      this.bytes = statSync(this.file(now)).size;
    } catch {
      this.bytes = 0;
    }
    this.full = this.bytes >= MAX_LOG_DAY_BYTES;
  }

  private prune(): void {
    this.pruneDue = false;
    const files = readdirSync(this.dir)
      .filter((name) => LOG_FILE.test(name))
      .sort()
      .reverse();
    for (const old of files.slice(LOG_DAYS)) rmSync(path.join(this.dir, old), { force: true });
  }
}

export function readLine(line: string): LineEvent {
  const ready = READY.exec(line);
  if (ready?.[1]) return { ready: ready[1] };
  if (ALREADY_RUNNING.test(line)) {
    return {
      failed:
        "MoonAgentic tourne déjà, sans doute lancé dans un terminal. Ferme-le : l'app prend " +
        "le relais d'elle-même.",
    };
  }
  if (PORT_TAKEN.test(line)) {
    return {
      failed:
        "Le port est déjà pris, sans doute par MoonAgentic lancé dans un terminal. Ferme-le : " +
        "le serveur d'ici réessaie de lui-même.",
    };
  }
  const cannot = CANNOT_START.exec(line);
  if (cannot?.[1]) return { failed: cannot[1].trim() };
  if (UNRESPONSIVE.test(line))
    return { restarting: "Le serveur ne répondait plus : il a été arrêté et redémarre." };
  if (CRASHED.test(line))
    return { restarting: "Le serveur s'est arrêté sur une erreur et redémarre." };
  return undefined;
}

/** The longest wait before starting the server again, after it ended by itself. */
export const MAX_RESTART_DELAY_MS = 60_000;
/** How long the server may take to stop its agents when asked, before it is ended. */
export const STOP_LIMIT_MS = 25_000;
/** How long the server's output may stay open after its exit, before it is taken as read. */
const OUTPUT_LIMIT_MS = 2_000;
/** A server that ran this long before ending does not count as failing again. */
const STEADY_MS = 10 * 60_000;

export const restartDelay = (failures: number) =>
  Math.min(MAX_RESTART_DELAY_MS, 1_000 * 2 ** Math.max(0, failures - 1));

export interface ServerProcessOptions {
  /** The program to run the script with: Electron itself, made to act as Node. */
  command: string;
  /** The server's script (`apps/server/src/server.ts`), supervised directly without an extra wrapper process. */
  script: string;
  /** Optional V8 / Node flags placed before `script` (e.g. `--max-semi-space-size=2`). */
  nodeArgs?: string[];
  args: string[];
  /** Read at each start, so that a PATH found later (see shell-path.ts) reaches the server. */
  env: () => NodeJS.ProcessEnv;
  onState: (state: ServerState) => void;
  /** What the server says to the shell: the version it found, an install to run. */
  onMessage?: (message: unknown) => void;
  /** When set, writes redacted server stdout/stderr to daily `moonagentic-YYYY-MM-DD.log` files. */
  logDir?: string;
  /** How long a server that already sent a heartbeat may stay silent before restart. */
  heartbeatLimitMs?: number;
  platform?: NodeJS.Platform;
  /** How long its output may stay open after its exit; OUTPUT_LIMIT_MS when left out. */
  outputLimitMs?: number;
  /** Optional backoff function used when restarting after a crash; defaults to `restartDelay`. */
  restartDelay?: (failures: number) => number;
}

/**
 * Keeps MoonAgentic's server running directly inside Electron's main process: logs its redacted
 * output, watches its IPC heartbeat for hangs, and restarts it with backoff after crashes.
 */
export class ServerProcess {
  private readonly options: ServerProcessOptions;
  private readonly log: ServerDailyLog | undefined;
  private child: ChildProcess | undefined;
  private wanted = false;
  private failures = 0;
  private timer: NodeJS.Timeout | undefined;
  private watch: NodeJS.Timeout | undefined;
  private current: ServerState = { kind: "stopped" };
  /** Counts stops: a restart started before the latest one does not start again. */
  private stops = 0;
  /** Why the current run failed, as one of its lines said. */
  private failed: string | undefined;

  constructor(options: ServerProcessOptions) {
    this.options = options;
    this.log = options.logDir ? new ServerDailyLog(options.logDir) : undefined;
  }

  get state(): ServerState {
    return this.current;
  }

  start(): void {
    if (this.wanted) return;
    this.wanted = true;
    this.log?.write("—— MoonAgentic démarre ——");
    this.launch();
  }

  /** Stops the server and its agents; resolves once it is gone. */
  async stop(): Promise<void> {
    this.stops += 1;
    this.wanted = false;
    clearTimeout(this.timer);
    clearInterval(this.watch);
    this.watch = undefined;
    const child = this.child;
    // A launch that failed (no program there) left no process to wait for.
    if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      this.child = undefined;
      return this.set({ kind: "stopped" });
    }
    this.set({ kind: "stopping" });
    await new Promise<void>((resolve) => {
      const limit = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, STOP_LIMIT_MS);
      child.once("exit", () => {
        clearTimeout(limit);
        resolve();
      });
      // Closing the channel asks the server to stop its agents and exit: the one way that works
      // on Windows too. On Unix the signal says the same.
      if (child.connected) child.disconnect();
      if ((this.options.platform ?? process.platform) !== "win32") child.kill("SIGTERM");
    });
    this.set({ kind: "stopped" });
  }

  /** Says something to the server, when one runs; lost otherwise, as it asks again at start. */
  send(message: object): void {
    const child = this.child;
    if (child?.connected) child.send(message, undefined, undefined, () => undefined);
  }

  async restart(): Promise<void> {
    const stopped = this.stop();
    const stops = this.stops;
    await stopped;
    // Quitting while this restart waited stops for good.
    if (stops !== this.stops) return;
    this.failures = 0;
    this.start();
  }

  private set(state: ServerState): void {
    this.current = state;
    this.options.onState(state);
  }

  private launch(): void {
    this.timer = undefined;
    clearInterval(this.watch);
    this.watch = undefined;
    this.set({ kind: "starting" });
    const startedAt = Date.now();
    const child = spawn(
      this.options.command,
      [...(this.options.nodeArgs ?? []), this.options.script, ...this.options.args],
      {
        env: this.options.env(),
        // Closing the channel asks the server to stop; it also carries IPC and heartbeats.
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        windowsHide: true,
      },
    );
    this.child = child;
    // Watch heartbeats once the server sends its first one: slow migrations do not trigger a kill.
    const limit = this.options.heartbeatLimitMs ?? HEARTBEAT_LIMIT_MS;
    let lastBeat: number | undefined;
    if (limit > 0) {
      const every = Math.max(20, Math.min(HEARTBEAT_MS, limit / 4));
      let lastLook = Date.now();
      const watch = setInterval(() => {
        if (this.child !== child) {
          clearInterval(watch);
          return;
        }
        const now = Date.now();
        // After sleep or clock jump, grant a full heartbeat window before declaring a hang.
        const jumped = now - lastLook > every * 2 || now < lastLook;
        lastLook = now;
        if (lastBeat === undefined) return;
        if (jumped) lastBeat = now;
        if (!this.wanted || now - lastBeat < limit) return;
        clearInterval(watch);
        if (this.watch === watch) this.watch = undefined;
        const msg = `Le serveur ne répond plus depuis ${Math.round(limit / 1000)} s : il est arrêté, puis relancé.${
          this.log ? ` Journal : ${this.log.file()}` : ""
        }`;
        this.log?.write(msg);
        this.failed = "Le serveur ne répondait plus : il a été arrêté et redémarre.";
        this.set({ kind: "restarting", reason: this.failed });
        child.kill("SIGKILL");
      }, every);
      watch.unref();
      this.watch = watch;
    }
    child.on("message", (message) => {
      if (isHeartbeat(message)) {
        lastBeat = Date.now();
        return;
      }
      this.options.onMessage?.(message);
    });
    const lines = (stream: NodeJS.ReadableStream | null) => {
      // A character cut between two reads (the « ê » of « prêt ») is put back whole.
      const decoder = new StringDecoder("utf8");
      let rest = "";
      let skipping = false;
      // A run already replaced by the next one, or ended, no longer says where the server stands.
      const read = (line: string) => {
        if (this.child !== child) return;
        if (line) this.log?.write(line);
        this.line(line);
      };
      const feed = (text: string) => {
        if (!text) return;
        // A progress line rewritten with \r ends there too.
        const parts = (rest + text).split(/\r\n|\r|\n/);
        rest = parts.pop() ?? "";
        for (const line of parts) {
          if (skipping) skipping = false;
          else read(line);
        }
        if (rest.length >= MAX_LINE_BUFFER) {
          if (!skipping) read(`${rest} ${LINE_CUT}`);
          rest = "";
          skipping = true;
        }
      };
      stream?.on("data", (chunk: Buffer) => feed(decoder.write(chunk)));
      // A last line that has no end of line is read too.
      stream?.on("end", () => {
        feed(decoder.end());
        if (rest && !skipping) read(rest);
        rest = "";
        skipping = false;
      });
    };
    lines(child.stdout);
    lines(child.stderr);
    // What this run said went wrong, kept for when it ends: "already running" says more than
    // "the server stopped".
    this.failed = undefined;
    let ended = false;
    const end = (code: number | null, said?: string) => {
      if (ended) return;
      ended = true;
      // Stopped, then started again before this one's output closed: the new run is the one
      // that counts.
      if (this.child !== child) return;
      clearInterval(this.watch);
      this.watch = undefined;
      this.child = undefined;
      if (!this.wanted) return;
      if (code === CANNOT_START_CODE) {
        // Its database cannot be opened: the reason it gave stays, with what to do.
        return this.set({
          kind: "failed",
          reason: this.failed ?? "Le serveur ne peut pas démarrer sur ce dossier de données.",
        });
      }
      this.failures = Date.now() - startedAt > STEADY_MS ? 1 : this.failures + 1;
      const delay = (this.options.restartDelay ?? restartDelay)(this.failures);
      const retry = `il repart dans ${Math.round(delay / 1000)} s.`;
      const failed = said ?? this.failed;
      this.log?.write(
        `Le serveur s'est arrêté (${code === null ? "signal" : `code ${code}`}) : ${retry}`,
      );
      this.set({
        kind: "restarting",
        reason: failed ? `${failed} Nouvel essai : ${retry}` : `Le serveur s'est arrêté : ${retry}`,
      });
      this.timer = setTimeout(() => this.launch(), delay);
    };
    // A program that cannot be run says so here, and never exits: it is tried again too.
    child.on("error", (error) => {
      // Once running, an error is a signal or a message that could not go: the exit says the rest.
      if (child.pid === undefined) end(null, `Impossible de lancer le serveur : ${error.message}.`);
    });
    // Once its output is read to the end, not at its exit: the line that says why it ended
    // may be read after the exit, and would otherwise be taken for a restart under way. The
    // wait has a limit: an output something else keeps open does not hold the restart back.
    child.once("exit", (code) => {
      clearInterval(this.watch);
      const outLimit = setTimeout(() => end(code), this.options.outputLimitMs ?? OUTPUT_LIMIT_MS);
      child.once("close", () => {
        clearTimeout(outLimit);
        end(code);
      });
    });
  }

  private line(line: string): void {
    const event = readLine(line);
    if (!event) return;
    if ("ready" in event) {
      this.failed = undefined;
      this.set({ kind: "ready", url: event.ready });
    } else if ("failed" in event) {
      // Startup-only failures (port taken, already running, DB version) cannot happen once
      // the server is already listening: never let runtime output knock it out of ready.
      if (this.state.kind === "ready") return;
      this.failed = event.failed;
      this.set({ kind: "restarting", reason: event.failed });
    } else {
      // The reason the server gave, if it gave one, says more than « it starts again »; the
      // next run has its own.
      this.set({ kind: "restarting", reason: this.failed ?? event.restarting });
      this.failed = undefined;
    }
  }
}
