// Runtime crash & performance diagnostics: tracks system + per-agent process-tree RAM,
// event-loop stalls, slow git / agent startups, client UI errors, and builds a redacted
// diagnostic report safe to copy or share (respecting /lock).
import { execFile } from "node:child_process";
import {
  closeSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { ServerJournal } from "@moonagentic/protocol";
import { redact } from "./redact.ts";

type LoopHistogram = ReturnType<typeof monitorEventLoopDelay>;

/** One OS process entry, enough to sum an agent's whole process tree. */
export interface ProcessInfo {
  pid: number;
  ppid: number;
  bytes: number;
}

/** One live agent session exposed by Hub — strictly no project names, thread titles or paths. */
export interface AgentProcessRef {
  agentId: string;
  model?: string;
  pid?: number;
  running: boolean;
}

export interface AgentMemSummary {
  agentId: string;
  model?: string;
  running: boolean;
  bytes: number;
  processes: number;
}

export interface PerfSample {
  at: number;
  uptimeSec: number;
  sysTotalBytes: number;
  sysFreeBytes: number;
  sysUsedBytes: number;
  sysUsedRatio: number;
  serverRssBytes: number;
  serverHeapUsedBytes: number;
  serverExternalBytes?: number;
  eventLoopP99Ms: number;
  eventLoopMaxMs: number;
  dbBytes: number;
  walBytes: number;
  worktrees: number;
  runningTurns: number;
  liveAgents: number;
  startingAgents: number;
  agentsTotalBytes: number;
  agents: AgentMemSummary[];
}

export type SlowEventKind =
  | "git"
  | "agent-start"
  | "event-loop"
  | "agent-exit"
  | "ui-freeze"
  | "runtime-warning"
  | "ram-guard";

export interface SlowEvent {
  at: number;
  kind: SlowEventKind;
  detail: string;
  ms?: number;
}

export interface ClientErrorInput {
  source?: unknown;
  message?: unknown;
  stack?: unknown;
  route?: unknown;
}

export interface ClientErrorEntry {
  at: number;
  device: string;
  source: string;
  route?: string;
  message: string;
  stack?: string;
}

export interface DiagnosticsOptions {
  dataDir: string;
  logDir: string;
  worktreesDir: string;
  getAgents: () => AgentProcessRef[];
  getRunningTurns: () => number;
  getStartingAgents: () => number;
  hasLockedProjects: () => boolean;
  /** Pauses idle agent sessions when RAM pressure rises; returns how many were paused. */
  evictIdleAgents?: (excludeThreadId?: string) => number;
  /** Called only on state transitions when system RAM enters or exits the critical zone. */
  onMemoryNotice?: (notice: string | null) => void;
  appVersion?: string;
  /** Override for deterministic tests. */
  sampleProcesses?: () => Promise<ProcessInfo[]>;
  now?: () => number;
  memInfo?: () => { total: number; free: number };
  serverMem?: () => { rss: number; heapUsed: number; external?: number };
  log?: (line: string) => void;
  error?: (line: string) => void;
  /** Periodic check interval; 0 disables background timers (useful in unit tests). */
  sampleIntervalMs?: number;
  lagCheckMs?: number;
}

const PROCESS_SCAN_TIMEOUT_MS = 5_000;
const PROCESS_SCAN_MAX_BUFFER = 4 * 1024 * 1024;
const SAMPLE_INTERVAL_MS = 60_000;
const ACTIVE_LOG_INTERVAL_MS = 5 * 60_000;
const HIGH_RAM_LOG_INTERVAL_MS = 2 * 60_000;
const LAG_CHECK_MS = 10_000;
const LAG_WARN_MS = 250;
const LAG_LOG_COOLDOWN_MS = 60_000;
const ACTIVITY_DEBOUNCE_MS = 2_000;
const HIGH_RAM_RATIO = 0.8;
const LOW_FREE_RAM_BYTES = 1.5 * 1024 ** 3;
/** RAM Guard evicts idle agent processes above this usage ratio or below this free-RAM floor. */
export const RAM_GUARD_EVICT_RATIO = 0.85;
export const RAM_GUARD_EVICT_FREE_BYTES = 2 * 1024 ** 3;
/** RAM Guard raises a discreet UI banner above this critical ratio / below this free-RAM floor. */
export const RAM_GUARD_CRITICAL_RATIO = 0.9;
export const RAM_GUARD_CRITICAL_FREE_BYTES = 1.25 * 1024 ** 3;
/** Hysteresis recovery threshold so the UI banner clears cleanly without flickering. */
export const RAM_GUARD_RECOVER_RATIO = 0.82;
export const RAM_GUARD_RECOVER_FREE_BYTES = 1.75 * 1024 ** 3;
const MAX_HISTORY = 40;
const MAX_SLOW_EVENTS = 40;
const MAX_CLIENT_ERRORS = 30;
const CLIENT_ERROR_WINDOW_MS = 60_000;
const CLIENT_ERROR_MAX_PER_WINDOW = 10;
const CLIENT_ERROR_DEDUP_MS = 10_000;
const MAX_TAIL_READ_BYTES = 256 * 1024;

const pad2 = (n: number) => String(n).padStart(2, "0");
const localDay = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const localTime = (at: number) => {
  const d = new Date(at);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};

/** Formats a byte count into French human-readable units (Ko / Mo / Go). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 o";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1).replace(".", ",")} Go`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} Mo`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} Ko`;
  return `${Math.round(bytes)} o`;
}

/** Formats a duration in seconds as `Xh Ym` or `Ym Zs`. */
export function formatUptime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const mins = Math.floor((total % 3_600) / 60);
  const secs = total % 60;
  if (days > 0) return `${days} j ${hours} h ${mins} min`;
  if (hours > 0) return `${hours} h ${mins} min`;
  if (mins > 0) return `${mins} min ${secs} s`;
  return `${secs} s`;
}

/** Parses `ps -eo pid=,ppid=,rss=` output on Linux/macOS (rss is in KiB). */
export function parsePosixPs(output: string): ProcessInfo[] {
  const list: ProcessInfo[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(raw);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const rssKiB = Number(m[3]);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid) || !Number.isFinite(rssKiB)) continue;
    list.push({ pid, ppid, bytes: rssKiB * 1024 });
  }
  return list;
}

/** Parses `PID,PPID,WorkingSetSize` CSV lines from Windows `Get-CimInstance Win32_Process`. */
export function parseWindowsProcesses(output: string): ProcessInfo[] {
  const list: ProcessInfo[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*$/.exec(raw);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const bytes = Number(m[3]);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid) || !Number.isFinite(bytes)) continue;
    list.push({ pid, ppid, bytes });
  }
  return list;
}

/** Sums memory across `rootPid` and every descendant process, guarded against PID cycles. */
export function sumProcessTreeBytes(
  rootPid: number,
  processes: ProcessInfo[],
): { bytes: number; count: number } {
  const byPid = new Map<number, ProcessInfo>();
  const children = new Map<number, number[]>();
  for (const proc of processes) {
    byPid.set(proc.pid, proc);
    let kids = children.get(proc.ppid);
    if (!kids) {
      kids = [];
      children.set(proc.ppid, kids);
    }
    kids.push(proc.pid);
  }
  if (!byPid.has(rootPid)) return { bytes: 0, count: 0 };
  const visited = new Set<number>([rootPid]);
  const queue = [rootPid];
  let bytes = 0;
  let count = 0;
  while (queue.length > 0) {
    const pid = queue.shift()!;
    const proc = byPid.get(pid);
    if (!proc) continue;
    bytes += Math.max(0, proc.bytes);
    count += 1;
    for (const kid of children.get(pid) ?? []) {
      if (!visited.has(kid)) {
        visited.add(kid);
        queue.push(kid);
      }
    }
  }
  return { bytes, count };
}

/**
 * Parses Linux `/proc/meminfo` into available bytes (`MemAvailable`), avoiding false RAM
 * pressure from libuv's `os.freemem()` (which excludes reclaimable page cache on Linux).
 */
export function parseLinuxMemInfo(content: string): number | undefined {
  const match = /^MemAvailable:\s*(\d+)\s*kB\b/im.exec(content);
  if (!match) return undefined;
  const kib = Number(match[1]);
  if (!Number.isFinite(kib) || kib < 0) return undefined;
  return kib * 1024;
}

function sampleLinuxAvailableMem(): number | undefined {
  try {
    return parseLinuxMemInfo(readFileSync("/proc/meminfo", "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Parses macOS `vm_stat` output into reclaimable/available bytes (`free + inactive + speculative`),
 * avoiding false RAM pressure from libuv's `os.freemem()` (which excludes file cache on macOS).
 */
export function parseDarwinVmStat(output: string): number | undefined {
  const pageMatch = /page size of (\d+) bytes/i.exec(output);
  const pageSize = pageMatch ? Number(pageMatch[1]) : 4096;
  if (!Number.isFinite(pageSize) || pageSize <= 0) return undefined;
  const pagesOf = (label: string): number | undefined => {
    const m = new RegExp(`^${label}:\\s+(\\d+)\\.?$`, "im").exec(output);
    return m ? Number(m[1]) : undefined;
  };
  const free = pagesOf("Pages free");
  const inactive = pagesOf("Pages inactive");
  const speculative = pagesOf("Pages speculative") ?? 0;
  if (free === undefined || inactive === undefined) return undefined;
  return (free + inactive + speculative) * pageSize;
}

function sampleDarwinAvailableMem(): Promise<number | undefined> {
  return new Promise((resolve) => {
    execFile("vm_stat", [], { timeout: 2_000, maxBuffer: 64 * 1024 }, (err, stdout) => {
      if (err || !stdout) return resolve(undefined);
      resolve(parseDarwinVmStat(stdout));
    });
  });
}

/** Reads the OS process table once, non-blocking and with a short timeout; returns [] on error. */
export function sampleProcessTable(
  platform: NodeJS.Platform = process.platform,
): Promise<ProcessInfo[]> {
  return new Promise((resolve) => {
    const command = platform === "win32" ? "powershell.exe" : "ps";
    const args =
      platform === "win32"
        ? [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId),$($_.ParentProcessId),$($_.WorkingSetSize)" }',
          ]
        : ["-eo", "pid=,ppid=,rss="];
    execFile(
      command,
      args,
      {
        timeout: PROCESS_SCAN_TIMEOUT_MS,
        maxBuffer: PROCESS_SCAN_MAX_BUFFER,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error || !stdout) return resolve([]);
        resolve(platform === "win32" ? parseWindowsProcesses(stdout) : parsePosixPs(stdout));
      },
    );
  });
}

function fileSizeSafe(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

function countDirEntriesSafe(dir: string): number {
  try {
    return readdirSync(dir).length;
  } catch {
    return 0;
  }
}

/**
 * Reads the tail of a log file (capped at `maxReadBytes`) without redacting lines yet, so
 * callers scanning thousands of lines can filter before redacting only what will be returned.
 */
function readRawLogTail(
  file: string,
  maxLines = 120,
  maxReadBytes = MAX_TAIL_READ_BYTES,
): string[] {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const size = fstatSync(fd).size;
    if (size <= 0) return [];
    const start = Math.max(0, size - maxReadBytes);
    const length = size - start;
    const buf = Buffer.allocUnsafe(length);
    // A read may give less than asked: read on until the end, or the newest lines are lost.
    let read = 0;
    while (read < length) {
      const got = readSync(fd, buf, read, length - read, start + read);
      if (got <= 0) break;
      read += got;
    }
    const text = buf.subarray(0, read).toString("utf8");
    const hasCr = text.includes("\r");
    const raw = text.split("\n");
    // If we started mid-file, drop the first line which may be truncated mid-character.
    if (start > 0 && raw.length > 0) raw.shift();
    const lines: string[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      let line = raw[i]!;
      if (hasCr) {
        if (line.endsWith("\r")) line = line.slice(0, -1);
        // Normalize bare CR to space so a single log line cannot forge line breaks in Markdown
        // or split a quoted secret before redaction.
        if (line.includes("\r")) line = line.replace(/\r/g, " ");
      }
      if (line.length > 0) lines.push(line);
    }
    return lines.length > maxLines ? lines.slice(-maxLines) : lines;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
  }
}

/**
 * Reads only the tail of a log file (capped at `maxReadBytes`) so a large daily log never
 * spikes memory, redacting every line as defense-in-depth.
 */
export function readLogTail(
  file: string,
  maxLines = 120,
  maxReadBytes = MAX_TAIL_READ_BYTES,
): string[] {
  return readRawLogTail(file, maxLines, maxReadBytes).map((line) => redact(line));
}

function ramPressureLabel(usedRatio: number, freeBytes: number): string {
  if (usedRatio >= 0.9 || freeBytes < 1024 ** 3) return "critique (risque de swap / lenteurs)";
  if (usedRatio >= HIGH_RAM_RATIO || freeBytes < 2 * 1024 ** 3) return "élevée";
  if (usedRatio >= 0.65) return "soutenue";
  return "confortable";
}

function formatSampleLine(sample: PerfSample, prefix = "[perf]"): string {
  const pct = Math.round(sample.sysUsedRatio * 100);
  const ram = `RAM ${formatBytes(sample.sysUsedBytes)}/${formatBytes(sample.sysTotalBytes)} (${pct} %, libre ${formatBytes(sample.sysFreeBytes)})`;
  const srv = `serveur ${formatBytes(sample.serverRssBytes)}`;
  const agentParts = sample.agents.map((a) => {
    const model = a.model ? oneLine(a.model) : "";
    return `${oneLine(a.agentId)}${model ? `/${model}` : ""} ${formatBytes(a.bytes)}${a.running ? "" : " (veille)"}`;
  });
  const agents =
    sample.liveAgents > 0 || sample.runningTurns > 0 || sample.startingAgents > 0
      ? `agents ${sample.runningTurns} actif${sample.runningTurns > 1 ? "s" : ""} / ${sample.liveAgents} ouvert${sample.liveAgents > 1 ? "s" : ""}${sample.startingAgents > 0 ? ` (+${sample.startingAgents} démarrage)` : ""}${sample.agentsTotalBytes > 0 ? ` (${formatBytes(sample.agentsTotalBytes)}${agentParts.length ? " : " + agentParts.join(", ") : ""})` : ""}`
      : "agents 0";
  const lag = `boucle p99 ${Math.round(sample.eventLoopP99Ms)} ms`;
  return `${prefix ? `${prefix} ` : ""}${ram} · ${srv} · ${agents} · ${lag}`;
}

/**
 * At most `max` characters of a text, masked before it is cut: a secret cut in two would no
 * longer be known for one. What is read is bounded first, at a space when there is one, so
 * that a payload made long is not read whole; a text with no space is kept up to the bound.
 */
function sanitizeText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  let text = value.replace(/\r\n/g, "\n");
  const bound = max * 4 + 256;
  if (text.length > bound) {
    const cut = text.slice(0, bound);
    const word = /\S+$/.exec(cut);
    text = word && word.index > 0 ? cut.slice(0, word.index) : cut;
  }
  return redact(text).trim().slice(0, max);
}

/** Keeps a log field strictly on one line so it can never inject a second stdout line. */
const oneLine = (text: string): string => text.replace(/[\r\n]+/g, " ").trim();

function sanitizeRoute(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = oneLine(sanitizeText(value.split(/[?#]/)[0] ?? "", 80));
  return clean || undefined;
}

const nsToMs = (ns: number) => (Number.isFinite(ns) && ns > 0 ? ns / 1e6 : 0);

/**
 * Monitors server/multi-agent memory pressure, event-loop stalls, slow operations and UI
 * errors, writing concise `[perf]` and `[client-error]` lines to the daily server log and
 * building redacted diagnostic reports on demand.
 */
export class DiagnosticsMonitor {
  private readonly options: DiagnosticsOptions;
  private readonly now: () => number;
  private readonly startedAt: number;
  private readonly log: (line: string) => void;
  private readonly logError: (line: string) => void;
  private readonly sampleProcesses: () => Promise<ProcessInfo[]>;
  private readonly memInfo: () => { total: number; free: number };
  private readonly serverMem: () => { rss: number; heapUsed: number; external?: number };

  private readonly history: PerfSample[] = [];
  private readonly slowEvents: SlowEvent[] = [];
  private readonly clientErrors: ClientErrorEntry[] = [];
  private readonly clientErrorTimes: number[] = [];

  private peakRam: PerfSample | undefined;
  private peakMultiAgent: PerfSample | undefined;
  private peakServerRssBytes = 0;
  private peakAgentsBytes = 0;
  private peakLagMs = 0;
  private lastLagP99Ms = 0;
  private lastLagMaxMs = 0;

  private lastActiveLogAt = 0;
  private lastHighRamLogAt = 0;
  private lastLagLogAt = 0;
  private loggedMaxConcurrency = 0;

  private inFlightProcessScan: Promise<ProcessInfo[]> | undefined;
  private darwinFreeMem: number | undefined;
  private inFlightDarwinMem: Promise<number | undefined> | undefined;
  private readonly customMemInfo: boolean;
  private histogram: LoopHistogram | undefined;
  private lagTimer: NodeJS.Timeout | undefined;
  private sampleTimer: NodeJS.Timeout | undefined;
  private readonly lagMs: number;
  private activityTimer: NodeJS.Timeout | undefined;
  private memoryCritical = false;
  private closed = false;

  constructor(options: DiagnosticsOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
    this.log = options.log ?? ((line) => console.log(line));
    this.logError = options.error ?? ((line) => console.error(line));
    this.sampleProcesses = options.sampleProcesses ?? (() => sampleProcessTable());
    this.customMemInfo = options.memInfo !== undefined;
    this.memInfo =
      options.memInfo ??
      (() => {
        const total = os.totalmem();
        let free: number;
        if (process.platform === "darwin" && this.darwinFreeMem !== undefined) {
          free = this.darwinFreeMem;
        } else if (process.platform === "linux") {
          const avail = sampleLinuxAvailableMem();
          free = avail !== undefined ? Math.min(avail, total) : os.freemem();
        } else {
          free = os.freemem();
        }
        return { total, free };
      });
    if (!this.customMemInfo && process.platform === "darwin") {
      void this.refreshDarwinMem();
    }
    this.serverMem =
      options.serverMem ??
      (() => {
        const m = process.memoryUsage();
        return { rss: m.rss, heapUsed: m.heapUsed, external: m.external };
      });

    this.lagMs = options.lagCheckMs ?? LAG_CHECK_MS;
    this.syncLagWatch();

    const sampleMs = options.sampleIntervalMs ?? SAMPLE_INTERVAL_MS;
    if (sampleMs > 0) {
      this.sampleTimer = setInterval(() => this.watch(() => this.tick()), sampleMs);
      this.sampleTimer.unref();
    }
  }

  private refreshDarwinMem(): Promise<number | undefined> {
    if (this.customMemInfo || process.platform !== "darwin") return Promise.resolve(undefined);
    this.inFlightDarwinMem ??= sampleDarwinAvailableMem()
      .then((bytes) => {
        if (bytes !== undefined) this.darwinFreeMem = Math.min(bytes, os.totalmem());
        return this.darwinFreeMem;
      })
      .catch(() => this.darwinFreeMem)
      .finally(() => {
        this.inFlightDarwinMem = undefined;
      });
    return this.inFlightDarwinMem;
  }

  /** Enables event-loop lag monitoring only while turns or agents are active so idle wakes 0×/s. */
  private syncLagWatch(): void {
    if (this.closed || this.lagMs <= 0) return;
    const active = this.options.getRunningTurns() > 0 || this.options.getAgents().length > 0;
    if (active) {
      if (!this.lagTimer) {
        this.histogram ??= monitorEventLoopDelay({ resolution: 100 });
        this.histogram.reset();
        this.histogram.enable();
        this.lagTimer = setInterval(() => this.watch(() => this.checkLag()), this.lagMs);
        this.lagTimer.unref();
      }
    } else if (this.lagTimer) {
      clearInterval(this.lagTimer);
      this.lagTimer = undefined;
      this.histogram?.disable();
      this.lastLagP99Ms = 0;
      this.lastLagMaxMs = 0;
    }
  }

  /**
   * Runs one of the monitor's own measures from a timer. One that fails is said and dropped:
   * the monitor only watches, and what it reads (an agent's settings, the process table) must
   * never be what stops the server.
   */
  private watch(measure: () => void | Promise<void>): void {
    const failed = (error: unknown) =>
      this.logError(`[perf] mesure abandonnée : ${oneLine(String(error))}`);
    try {
      void Promise.resolve(measure()).catch(failed);
    } catch (error) {
      failed(error);
    }
  }

  /** Stops all timers and event-loop monitoring cleanly. */
  stop(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.lagTimer);
    this.lagTimer = undefined;
    clearInterval(this.sampleTimer);
    clearTimeout(this.activityTimer);
    this.histogram?.disable();
  }

  private checkLag(): void {
    if (!this.histogram || this.closed) return;
    const p99 = nsToMs(this.histogram.percentile(99));
    const max = nsToMs(this.histogram.max);
    this.histogram.reset();
    this.lastLagP99Ms = p99;
    this.lastLagMaxMs = max;
    if (max > this.peakLagMs) this.peakLagMs = max;
    const at = this.now();
    if (max >= LAG_WARN_MS && at - this.lastLagLogAt >= LAG_LOG_COOLDOWN_MS) {
      this.lastLagLogAt = at;
      this.recordSlow(
        "event-loop",
        `gel boucle d'événements : max ${Math.round(max)} ms (p99 ${Math.round(p99)} ms)`,
        Math.round(max),
      );
    }
    this.syncLagWatch();
  }

  /** Called when turns start or finish so multi-agent bursts are captured even if brief. */
  onActivityChanged(): void {
    if (this.closed) return;
    this.syncLagWatch();
    const running = this.options.getRunningTurns();
    if (running < 2 || running <= this.loggedMaxConcurrency) return;
    if (this.activityTimer) return;
    this.activityTimer = setTimeout(() => {
      this.activityTimer = undefined;
      if (this.closed) return;
      this.watch(() => this.captureActivityPeak());
    }, ACTIVITY_DEBOUNCE_MS);
    this.activityTimer.unref();
  }

  /**
   * RAM Guard: when system RAM is tight (>= 85% used or < min(2 GiB, 20%)), pauses idle agent
   * sessions immediately to reclaim memory without losing any thread; when RAM hits critical
   * (>= 90% or < min(1.25 GiB, 12%)), raises a discreet UI notice with hysteresis recovery.
   */
  guardMemory(excludeThreadId?: string): { evicted: number; critical: boolean } {
    if (this.closed) return { evicted: 0, critical: false };
    // On macOS, libuv's os.freemem() excludes inactive file cache and reads <5% on healthy Macs.
    // Wait for async vm_stat before evaluating RAM Guard thresholds so healthy Macs never misfire.
    if (!this.customMemInfo && process.platform === "darwin" && this.darwinFreeMem === undefined) {
      void this.refreshDarwinMem();
      return { evicted: 0, critical: this.memoryCritical };
    }
    const { total, free } = this.memInfo();
    if (total <= 0) return { evicted: 0, critical: false };
    const safeFree = Math.max(0, Math.min(free, total));
    const usedRatio = (total - safeFree) / total;
    const evictFloor = Math.min(RAM_GUARD_EVICT_FREE_BYTES, total * 0.2);
    const critFloor = Math.min(RAM_GUARD_CRITICAL_FREE_BYTES, total * 0.12);
    const recoverFloor = Math.min(RAM_GUARD_RECOVER_FREE_BYTES, total * 0.18);

    const needsEvict = usedRatio >= RAM_GUARD_EVICT_RATIO || safeFree < evictFloor;
    const isCritical = usedRatio >= RAM_GUARD_CRITICAL_RATIO || safeFree < critFloor;
    const recovered = usedRatio <= RAM_GUARD_RECOVER_RATIO && safeFree >= recoverFloor;

    let evicted = 0;
    if (needsEvict && this.options.evictIdleAgents) {
      evicted = this.options.evictIdleAgents(excludeThreadId);
      if (evicted > 0) {
        this.recordSlow(
          "ram-guard",
          `RAM Guard : ${evicted} agent${evicted > 1 ? "s" : ""} en veille mis en pause (${formatBytes(safeFree)} libres sur ${formatBytes(total)})`,
        );
      }
    }

    if (isCritical) {
      if (!this.memoryCritical) {
        this.memoryCritical = true;
        this.options.onMemoryNotice?.(
          `Mémoire vive presque saturée (${formatBytes(safeFree)} libres sur ${formatBytes(total)}) — les agents en veille sont mis en pause automatiquement.`,
        );
      }
    } else if (this.memoryCritical && recovered) {
      this.memoryCritical = false;
      this.options.onMemoryNotice?.(null);
    }

    return { evicted, critical: this.memoryCritical };
  }

  private async captureActivityPeak(): Promise<void> {
    await this.refreshDarwinMem();
    this.guardMemory();
    const sample = await this.sampleNow();
    const concurrency = sample.runningTurns;
    const at = sample.at;
    const highRam =
      sample.sysUsedRatio >= HIGH_RAM_RATIO || sample.sysFreeBytes < LOW_FREE_RAM_BYTES;
    if (highRam && at - this.lastHighRamLogAt >= HIGH_RAM_LOG_INTERVAL_MS) {
      this.lastHighRamLogAt = at;
      this.lastActiveLogAt = at;
      this.log(formatSampleLine(sample, "[perf] ALERTE RAM"));
      return;
    }
    if (concurrency >= 2 && concurrency > this.loggedMaxConcurrency) {
      this.loggedMaxConcurrency = concurrency;
      this.lastActiveLogAt = at;
      this.log(formatSampleLine(sample, "[perf] pic multi-agents"));
    }
  }

  /** Periodic lightweight check; spawns an OS process scan only when a log or alert is due. */
  async tick(): Promise<void> {
    if (this.closed) return;
    await this.refreshDarwinMem();
    if (this.closed) return;
    this.guardMemory();
    const { total, free } = this.memInfo();
    const usedRatio = total > 0 ? Math.max(0, (total - free) / total) : 0;
    const highRam = usedRatio >= HIGH_RAM_RATIO || free < LOW_FREE_RAM_BYTES;
    const runningTurns = this.options.getRunningTurns();
    const working = runningTurns > 0;
    const at = this.now();

    // Idle agents (waiting in the pool with no running turn) never trigger PowerShell/ps scans.
    if (!working && !highRam) return;

    const needsHighRamLog = highRam && at - this.lastHighRamLogAt >= HIGH_RAM_LOG_INTERVAL_MS;
    const needsActiveLog = working && at - this.lastActiveLogAt >= ACTIVE_LOG_INTERVAL_MS;
    const isNewPeak = runningTurns >= 2 && runningTurns > this.loggedMaxConcurrency;

    if (!needsHighRamLog && !needsActiveLog && !isNewPeak) {
      // Track new RAM peaks in memory without spawning any child process.
      if (usedRatio > (this.peakRam?.sysUsedRatio ?? -1)) {
        await this.sampleNow({ skipProcessScan: true });
      }
      return;
    }

    const sample = await this.sampleNow();
    if (needsHighRamLog) {
      this.lastHighRamLogAt = sample.at;
      this.lastActiveLogAt = sample.at;
      this.log(formatSampleLine(sample, "[perf] ALERTE RAM"));
    } else if (isNewPeak) {
      this.loggedMaxConcurrency = runningTurns;
      this.lastActiveLogAt = sample.at;
      this.log(formatSampleLine(sample, "[perf] pic multi-agents"));
    } else if (needsActiveLog) {
      this.lastActiveLogAt = sample.at;
      this.log(formatSampleLine(sample, "[perf]"));
    }
  }

  private scanProcessesOnce(): Promise<ProcessInfo[]> {
    this.inFlightProcessScan ??= this.sampleProcesses()
      .catch(() => [])
      .finally(() => {
        this.inFlightProcessScan = undefined;
      });
    return this.inFlightProcessScan;
  }

  /** Collects a live performance & multi-agent memory sample and updates session peaks. */
  async sampleNow(options?: {
    forceProcessScan?: boolean;
    skipProcessScan?: boolean;
  }): Promise<PerfSample> {
    await this.refreshDarwinMem();
    const at = this.now();
    const { total, free } = this.memInfo();
    const sysTotalBytes = Math.max(0, total);
    const sysFreeBytes = Math.max(0, Math.min(free, sysTotalBytes));
    const sysUsedBytes = Math.max(0, sysTotalBytes - sysFreeBytes);
    const sysUsedRatio = sysTotalBytes > 0 ? sysUsedBytes / sysTotalBytes : 0;
    const mem = this.serverMem();
    const refs = this.options.getAgents();
    const runningTurns = this.options.getRunningTurns();
    const startingAgents = this.options.getStartingAgents();

    const needsProcessScan =
      !options?.skipProcessScan &&
      (options?.forceProcessScan || refs.some((r) => r.pid !== undefined));
    const processes = needsProcessScan ? await this.scanProcessesOnce() : [];

    const agents: AgentMemSummary[] = refs.map((ref) => {
      const tree =
        ref.pid !== undefined ? sumProcessTreeBytes(ref.pid, processes) : { bytes: 0, count: 0 };
      return {
        agentId: ref.agentId,
        ...(ref.model ? { model: ref.model } : {}),
        running: ref.running,
        bytes: tree.bytes,
        processes: tree.count,
      };
    });
    const agentsTotalBytes = agents.reduce((sum, a) => sum + a.bytes, 0);

    const dbPath = path.join(this.options.dataDir, "state.sqlite");
    const sample: PerfSample = {
      at,
      uptimeSec: Math.max(0, Math.floor((at - this.startedAt) / 1000)),
      sysTotalBytes,
      sysFreeBytes,
      sysUsedBytes,
      sysUsedRatio,
      serverRssBytes: mem.rss,
      serverHeapUsedBytes: mem.heapUsed,
      ...(mem.external !== undefined ? { serverExternalBytes: mem.external } : {}),
      eventLoopP99Ms: this.lastLagP99Ms,
      eventLoopMaxMs: this.lastLagMaxMs,
      dbBytes: fileSizeSafe(dbPath),
      walBytes: fileSizeSafe(`${dbPath}-wal`),
      worktrees: countDirEntriesSafe(this.options.worktreesDir),
      runningTurns,
      liveAgents: refs.length,
      startingAgents,
      agentsTotalBytes,
      agents,
    };

    this.history.push(sample);
    if (this.history.length > MAX_HISTORY) this.history.shift();

    if (mem.rss > this.peakServerRssBytes) this.peakServerRssBytes = mem.rss;
    if (agentsTotalBytes > this.peakAgentsBytes) this.peakAgentsBytes = agentsTotalBytes;
    if (!this.peakRam || sample.sysUsedRatio > this.peakRam.sysUsedRatio) {
      this.peakRam = sample;
    }
    if (
      !this.peakMultiAgent ||
      sample.runningTurns > this.peakMultiAgent.runningTurns ||
      (sample.runningTurns === this.peakMultiAgent.runningTurns &&
        sample.liveAgents > this.peakMultiAgent.liveAgents) ||
      (sample.runningTurns === this.peakMultiAgent.runningTurns &&
        sample.liveAgents === this.peakMultiAgent.liveAgents &&
        sample.sysUsedBytes > this.peakMultiAgent.sysUsedBytes)
    ) {
      this.peakMultiAgent = sample;
    }

    return sample;
  }

  /** Records a slow operation, UI freeze, warning, or unexpected agent exit in memory and daily log. */
  recordSlow(kind: SlowEventKind, detail: string, ms?: number): void {
    const clean = oneLine(sanitizeText(detail, 300));
    if (!clean) return;
    const entry: SlowEvent = {
      at: this.now(),
      kind,
      detail: clean,
      ...(ms !== undefined ? { ms } : {}),
    };
    this.slowEvents.push(entry);
    if (this.slowEvents.length > MAX_SLOW_EVENTS) this.slowEvents.shift();
    if (kind === "agent-exit") this.logError(`[agent-exit] ${clean}`);
    else if (kind === "runtime-warning") this.logError(`[runtime-warning] ${clean}`);
    else this.log(`[perf] ${clean}`);
  }

  /** Records a browser / phone UI error or freeze, rate-limited and redacted before logging. */
  recordClientError(input: ClientErrorInput, device: string): boolean {
    const at = this.now();
    // The rate first: what is refused is not read.
    while (
      this.clientErrorTimes.length > 0 &&
      at - this.clientErrorTimes[0]! > CLIENT_ERROR_WINDOW_MS
    ) {
      this.clientErrorTimes.shift();
    }
    if (this.clientErrorTimes.length >= CLIENT_ERROR_MAX_PER_WINDOW) return false;

    const message = sanitizeText(input.message, 400);
    if (!message) return false;
    const source = oneLine(sanitizeText(input.source, 32)) || "ui";
    const stack = sanitizeText(input.stack, 1500) || undefined;
    const route = sanitizeRoute(input.route);
    const cleanDevice = oneLine(sanitizeText(device, 60)) || "client";

    const last = this.clientErrors.at(-1);
    if (
      last &&
      last.source === source &&
      last.message === message &&
      at - last.at < CLIENT_ERROR_DEDUP_MS
    ) {
      return false;
    }

    this.clientErrorTimes.push(at);
    const entry: ClientErrorEntry = {
      at,
      device: cleanDevice,
      source,
      ...(route ? { route } : {}),
      message,
      ...(stack ? { stack } : {}),
    };
    this.clientErrors.push(entry);
    if (this.clientErrors.length > MAX_CLIENT_ERRORS) this.clientErrors.shift();

    const firstLine = oneLine(message.split(/[\r\n]/)[0] ?? message);
    if (source === "ui-freeze") {
      this.slowEvents.push({
        at,
        kind: "ui-freeze",
        detail: `(${cleanDevice}) ${firstLine}`.slice(0, 300),
      });
      if (this.slowEvents.length > MAX_SLOW_EVENTS) this.slowEvents.shift();
    }
    this.logError(
      `[client-error] (${cleanDevice}, ${source}${route ? `, ${route}` : ""}) ${firstLine}`,
    );
    return true;
  }

  /** Builds a complete, redacted plain-text diagnostic report ready to copy or download. */
  async buildReport(): Promise<{ text: string; generatedAt: number }> {
    const current = await this.sampleNow({ forceProcessScan: true });
    const generatedAt = current.at;
    const cpus = os.cpus();
    const cpuModel = cpus[0]?.model?.trim() ?? "inconnu";
    const locked = this.options.hasLockedProjects();
    const lines: string[] = [];

    lines.push("=== MoonAgentic — Diagnostic ===");
    lines.push(`Généré le : ${new Date(generatedAt).toISOString()}`);
    if (this.options.appVersion) lines.push(`Version : ${this.options.appVersion}`);
    lines.push(
      `Machine : ${process.platform} ${os.release()} (${process.arch}) · Node ${process.version}`,
    );
    lines.push(
      `CPU : ${cpus.length} cœurs (${cpuModel}) · RAM totale : ${formatBytes(current.sysTotalBytes)}`,
    );
    lines.push(`Uptime serveur : ${formatUptime(current.uptimeSec)}`);

    lines.push("");
    lines.push("--- État actuel ---");
    lines.push(
      `RAM système : ${formatBytes(current.sysUsedBytes)} / ${formatBytes(current.sysTotalBytes)} (${Math.round(current.sysUsedRatio * 100)} %, libre ${formatBytes(current.sysFreeBytes)}) — charge ${ramPressureLabel(current.sysUsedRatio, current.sysFreeBytes)}`,
    );
    const ext =
      current.serverExternalBytes && current.serverExternalBytes > 0
        ? ` · natif ${formatBytes(current.serverExternalBytes)}`
        : "";
    lines.push(
      `Serveur MoonAgentic : RSS ${formatBytes(current.serverRssBytes)} · heap ${formatBytes(current.serverHeapUsedBytes)}${ext}`,
    );
    lines.push(
      `Stockage : base ${formatBytes(current.dbBytes)} · WAL ${formatBytes(current.walBytes)} · worktrees ${current.worktrees}`,
    );
    lines.push(
      `Boucle d'événements : p99 ${Math.round(current.eventLoopP99Ms)} ms · max fenêtre ${Math.round(current.eventLoopMaxMs)} ms · pic session ${Math.round(this.peakLagMs)} ms`,
    );
    lines.push(
      `Agents : ${current.runningTurns} tour${current.runningTurns > 1 ? "s" : ""} actif${current.runningTurns > 1 ? "s" : ""} · ${current.liveAgents} session${current.liveAgents > 1 ? "s" : ""} ouverte${current.liveAgents > 1 ? "s" : ""}${current.startingAgents > 0 ? ` · ${current.startingAgents} en démarrage` : ""} · RAM agents cumulée ${formatBytes(current.agentsTotalBytes)}`,
    );
    if (current.agents.length > 0) {
      for (const a of current.agents) {
        const label = a.model ? `${a.agentId} (${a.model})` : a.agentId;
        const state = a.running ? "au travail" : "en veille";
        const procs = a.processes > 0 ? `, ${a.processes} proc.` : "";
        lines.push(`  - ${label} : ${formatBytes(a.bytes)} (${state}${procs})`);
      }
    }

    lines.push("");
    lines.push("--- Pics observés depuis le démarrage (multi-agents / RAM) ---");
    if (this.peakMultiAgent) {
      lines.push(
        `Pic multi-agents (${localTime(this.peakMultiAgent.at)}) : ${formatSampleLine(this.peakMultiAgent, "")}`,
      );
    }
    if (this.peakRam) {
      lines.push(
        `Pic RAM système (${localTime(this.peakRam.at)}) : ${formatSampleLine(this.peakRam, "")}`,
      );
    }
    lines.push(
      `Pic RAM serveur : ${formatBytes(this.peakServerRssBytes)} · Pic RAM agents cumulée : ${formatBytes(this.peakAgentsBytes)} · Pic gel boucle : ${Math.round(this.peakLagMs)} ms`,
    );

    if (this.history.length > 1) {
      lines.push("");
      lines.push("--- Historique récent de charge ---");
      for (const s of this.history.slice(-15)) {
        lines.push(`${localTime(s.at)} ${formatSampleLine(s, "")}`);
      }
    }

    lines.push("");
    lines.push("--- Lenteurs et incidents serveur ---");
    if (this.slowEvents.length === 0) {
      lines.push("Aucun incident ou lenteur notable depuis le démarrage.");
    } else {
      for (const ev of this.slowEvents.slice(-20)) {
        const detail =
          locked &&
          (ev.kind === "agent-exit" || ev.kind === "ui-freeze" || ev.kind === "runtime-warning")
            ? ev.kind === "agent-exit"
              ? `${ev.detail.split(":")[0]?.trim() ?? ev.kind} : détails masqués (/lock)`
              : "détails masqués (/lock)"
            : ev.detail;
        lines.push(`${localTime(ev.at)} [${ev.kind}] ${detail}`);
      }
    }

    lines.push("");
    lines.push("--- Erreurs côté interface (navigateur / téléphone) ---");
    if (this.clientErrors.length === 0) {
      lines.push("Aucune erreur interface signalée depuis le démarrage.");
    } else if (locked) {
      // One may name a locked project's thread, written before the lock: none is shown.
      const n = this.clientErrors.length;
      lines.push(
        `${n} erreur${n > 1 ? "s" : ""} d'interface masquée${n > 1 ? "s" : ""} tant qu'un projet est verrouillé (/lock).`,
      );
    } else {
      for (const err of this.clientErrors.slice(-15)) {
        const route = err.route ? ` (${err.route})` : "";
        lines.push(`${localTime(err.at)} [${err.device} / ${err.source}]${route} ${err.message}`);
        if (err.stack) {
          const stackLines = err.stack.split("\n").slice(0, 6);
          for (const sl of stackLines) lines.push(`    ${sl}`);
        }
      }
    }

    lines.push("");
    lines.push("--- Connexion GitHub (aujourd'hui et hier) ---");
    // Its lines name no project or repository: shown even while one is locked.
    const github = this.githubLines();
    if (github.length > 0) lines.push(...github);
    else lines.push("Aucun événement de la connexion GitHub aujourd'hui ni hier.");

    lines.push("");
    lines.push("--- Boîte noire de l'ordinateur (app de bureau) ---");
    // Measures of the computer and how MoonAgentic last stopped: nothing of a project, so shown
    // even while one is locked.
    const box = readLogTail(path.join(this.options.logDir, "boite-noire.log"), 120);
    if (box.length > 0) lines.push(...box);
    else lines.push("Aucune boîte noire : elle n'est tenue que par l'app de bureau.");

    lines.push("");
    lines.push("--- Extraits des journaux du jour ---");
    if (locked) {
      lines.push(
        "Journaux bruts masqués tant qu'un projet est verrouillé (/lock). Déverrouille tes projets si tu souhaites les inclure.",
      );
    } else {
      const day = localDay(generatedAt);
      const genDate = new Date(generatedAt);
      const yesterday = localDay(
        new Date(genDate.getFullYear(), genDate.getMonth(), genDate.getDate() - 1, 12).getTime(),
      );
      const serverLog = readLogTail(path.join(this.options.logDir, `moonagentic-${day}.log`), 120);
      const desktopLog = readLogTail(path.join(this.options.logDir, `desktop-${day}.log`), 60);
      if (serverLog.length > 0) {
        lines.push(`[Serveur : moonagentic-${day}.log]`);
        lines.push(...serverLog);
      } else {
        lines.push(
          `[Serveur : aucun fichier moonagentic-${day}.log trouvé dans le dossier des journaux]`,
        );
      }
      if (desktopLog.length > 0) {
        lines.push("");
        lines.push(`[App de bureau : desktop-${day}.log]`);
        lines.push(...desktopLog);
      }
      const prevDesktop = readLogTail(
        path.join(this.options.logDir, `desktop-${yesterday}.log`),
        40,
      );
      if (prevDesktop.length > 0) {
        lines.push("");
        lines.push(`[App de bureau (hier) : desktop-${yesterday}.log]`);
        lines.push(...prevDesktop);
      }
      const prevServerIncidents = readRawLogTail(
        path.join(this.options.logDir, `moonagentic-${yesterday}.log`),
        JOURNAL_SCAN_LINES,
        JOURNAL_SCAN_BYTES,
      )
        .filter((l) =>
          /\[perf\] ALERTE|\[perf\] RAM Guard|\[agent-exit\]|\[client-error\]|\[runtime-warning\]|\[fil\] .*arrêté par l'utilisateur|Erreur imprévue|Base de données|gel boucle/i.test(
            l,
          ),
        )
        .slice(-40)
        .map((l) => redact(l));
      if (prevServerIncidents.length > 0) {
        lines.push("");
        lines.push(`[Serveur (incidents d'hier) : moonagentic-${yesterday}.log]`);
        lines.push(...prevServerIncidents);
      }
    }

    // Final redaction pass as defense-in-depth.
    const text = lines.map((line) => redact(line)).join("\n") + "\n";
    return { text, generatedAt };
  }

  /**
   * The GitHub sign-in's lines (`[github] …`: read, signed in, refused, erased and why) from
   * yesterday's and today's files, oldest first: they say when and why it was lost.
   */
  githubLines(): string[] {
    const now = new Date(this.now());
    const days = [
      localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12).getTime()),
      localDay(now.getTime()),
    ];
    const found: string[] = [];
    days.forEach((day, i) => {
      const file = path.join(this.options.logDir, `moonagentic-${day}.log`);
      for (const raw of readRawLogTail(file, JOURNAL_SCAN_LINES, JOURNAL_SCAN_BYTES)) {
        if (!GITHUB_LINE.test(raw)) continue;
        found.push(clip(`${i === 0 ? `${shortDay(day)} ` : ""}${redact(raw)}`));
      }
    });
    return found.slice(-GITHUB_LINES);
  }

  /**
   * What « /log » shows: the server's lines that name one of `ids` (a thread, the coordinator
   * that opened it), from today's and yesterday's files, then the end of today's. While a
   * project is locked, the end of the file is left out: it may speak of that project. The
   * lines on the thread asked for stay, the thread being one the window may see.
   */
  journal(ids: readonly string[], locked: boolean): Omit<ServerJournal, "running"> {
    const at = this.now();
    const today = localDay(at);
    // The calendar's day before, not 24 hours before: a day of 23 or 25 hours (a change of
    // time) would give today again, or the day before yesterday.
    const now = new Date(at);
    const yesterday = localDay(
      new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12).getTime(),
    );
    const file = (day: string) => path.join(this.options.logDir, `moonagentic-${day}.log`);
    const named = ids.filter((id) => id.length >= 6);
    const collect = (lines: readonly string[], limit: number, prefix = ""): string[] => {
      // Scan newest-first and redact only matching candidates, then re-verify the match on the
      // redacted line so a hit inside a masked secret is dropped without redacting the whole file.
      const found: string[] = [];
      for (let i = lines.length - 1; i >= 0 && found.length < limit; i -= 1) {
        const raw = lines[i]!;
        if (!named.some((id) => raw.includes(id))) continue;
        const safe = redact(raw);
        if (!named.some((id) => safe.includes(id))) continue;
        found.push(clip(prefix ? `${prefix}${safe}` : safe));
      }
      return found.reverse();
    };
    let about: string[] = [];
    let recent: string[] = [];
    if (named.length) {
      // Read today's log once and reuse it for both `about` and `recent`.
      const todayLines = readRawLogTail(file(today), JOURNAL_SCAN_LINES, JOURNAL_SCAN_BYTES);
      const todayAbout = collect(todayLines, JOURNAL_ABOUT_LINES);
      const remaining = JOURNAL_ABOUT_LINES - todayAbout.length;
      const yesterdayAbout =
        remaining > 0
          ? collect(
              readRawLogTail(file(yesterday), JOURNAL_SCAN_LINES, JOURNAL_SCAN_BYTES),
              remaining,
              `${shortDay(yesterday)} `,
            )
          : [];
      about = [...yesterdayAbout, ...todayAbout];
      recent = locked
        ? []
        : todayLines.slice(-JOURNAL_RECENT_LINES).map((line) => clip(redact(line)));
    } else if (!locked) {
      recent = readRawLogTail(file(today), JOURNAL_RECENT_LINES).map((line) => clip(redact(line)));
    }
    return {
      generatedAt: at,
      ...(this.options.appVersion ? { version: this.options.appVersion } : {}),
      about,
      recent,
      github: this.githubLines(),
      masked: locked,
    };
  }
}

const JOURNAL_SCAN_BYTES = 2 * 1024 * 1024;
const JOURNAL_SCAN_LINES = 20_000;
const JOURNAL_ABOUT_LINES = 40;
const JOURNAL_RECENT_LINES = 60;
const JOURNAL_LINE_CHARS = 600;
/** Anchored match for `GithubAccount` lines (`HH:MM:SS [github] …`), never mid-line mentions. */
const GITHUB_LINE = /^(?:\d{2}:\d{2}:\d{2} )?\[github\] /;
const GITHUB_LINES = 30;

/** `2026-11-27` as `27/11`. */
const shortDay = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;
/** A line kept to what a screen reads: a stack or a JSON dump is cut. */
const clip = (line: string) => {
  if (line.length <= JOURNAL_LINE_CHARS) return line;
  // Not between the two halves of an emoji.
  const end = /[\uD800-\uDBFF]/.test(line[JOURNAL_LINE_CHARS - 1]!)
    ? JOURNAL_LINE_CHARS - 1
    : JOURNAL_LINE_CHARS;
  return `${line.slice(0, end)}…`;
};
