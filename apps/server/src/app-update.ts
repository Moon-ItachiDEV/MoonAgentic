// MoonAgentic's own updates, as every device sees them. The desktop app does the looking and
// the downloading (it knows its version and replaces itself); a clone started with
// `pnpm start` is looked at here, with git. Nothing installs until the user asks, from any
// device, and then once no thread is at work unless they said « now ».
import { existsSync } from "node:fs";
import path from "node:path";
import {
  type AppInfo,
  type AppKind,
  type AppUpdate,
  MAX_UPDATE_NOTES,
  type ServerMessage,
  UPDATE_EVERY_MS,
  UPDATE_QUICK_MS,
  type UpdateNote,
  type UpdateReceipt,
} from "@moonagentic/protocol";
import { git } from "./git.ts";

/** What the desktop app says of itself, through its channel with the server. */
export interface DesktopReport {
  platform: string;
  version: string;
  /** Installed from an installer: only then can it replace itself. */
  packaged: boolean;
  openAtLogin?: boolean;
  preventSleep?: boolean;
  temporarySettings?: true;
  sleepPolicy?: AppInfo["sleepPolicy"];
  update: Omit<AppUpdate, "install" | "working" | "phase" | "behind">;
}

/** What the server asks of the desktop app. */
export type ToShell =
  | import("./desktop-activity.ts").TrayData
  | { moon: "hello" }
  | { moon: "check" }
  | { moon: "install"; version: string }
  | { moon: "share.scope"; nonce: string; root?: string }
  | {
      moon: "settings";
      openAtLogin?: boolean;
      preventSleep?: boolean;
      retrySave?: true;
      sleepPolicy?: AppInfo["sleepPolicy"];
    }
  | {
      moon: "notice.show";
      notice: { title: string; body: string; tag: string; threadId: string };
      mutedAs: string;
    }
  | { moon: "notice.close"; tag: string };

/** The desktop app's channel: the IPC one, through the supervisor. */
export interface ShellChannel {
  desktop?: boolean;
  send(message: ToShell): void;
  onMessage(listener: (message: unknown) => void): void;
}

/** A clone of MoonAgentic's repository, looked at with git. */
export interface GitSource {
  version(): Promise<string>;
  check(): Promise<{ version: string; behind: number; notes: UpdateNote[] }>;
}

interface Settings {
  checks: boolean;
  notify: boolean;
}

export interface SettingsStore {
  getSetting<T>(key: string, fallback: T): T;
  setSetting(key: string, value: unknown): void;
}

const RECEIPT = "app.update.receipt";
const SETTINGS = "app.settings";
/** The version every device was told of: told once. */
const NOTIFIED = "app.notified";
/** How often an install that waits looks at the threads again, and a look is found due. */
const TICK_MS = 5_000;
/** A look asked of the desktop app that never came back is asked again after this. */
const ASK_AGAIN_MS = 10 * 60_000;
/**
 * The longest the desktop app may take to act on « install » before the server takes it for
 * failed and starts work again: a message lost, or a shell busy elsewhere, held every
 * thread for good (N39). Its own stop and the copy of the server take well under it.
 */
export const INSTALL_LIMIT_MS = 2 * 60_000;

const text = (value: unknown, max: number): string | undefined =>
  typeof value === "string" && value.length > 0 ? value.slice(0, max) : undefined;
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const bool = (value: unknown): boolean | undefined =>
  typeof value === "boolean" ? value : undefined;
const STATES = new Set(["none", "checking", "downloading", "ready", "available", "failed"]);

/** The notes as kept: titles of one line, numbers that are numbers, not too many. */
export function readNotes(value: unknown): UpdateNote[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const notes: UpdateNote[] = [];
  for (const note of value.slice(0, MAX_UPDATE_NOTES)) {
    const title = text((note as { title?: unknown })?.title, 300)
      ?.split(/\r?\n/)[0]
      ?.trim();
    if (!title) continue;
    const n = (note as { number?: unknown }).number;
    notes.push({
      title,
      ...(Number.isInteger(n) && (n as number) > 0 ? { number: n as number } : {}),
    });
  }
  return notes;
}

/** The desktop app's report, checked; undefined when the message is not one. */
export function readReport(message: unknown): DesktopReport | undefined {
  if (!message || typeof message !== "object") return undefined;
  const m = message as { moon?: unknown; desktop?: Record<string, unknown> };
  if (m.moon !== "desktop" || !m.desktop || typeof m.desktop !== "object") return undefined;
  const d = m.desktop;
  const u = (d.update ?? {}) as Record<string, unknown>;
  const platform = text(d.platform, 20);
  const version = text(d.version, 40);
  if (!platform || !version || typeof d.packaged !== "boolean") return undefined;
  if (typeof u.state !== "string" || !STATES.has(u.state)) return undefined;
  const url = text(u.url, 500);
  const notes = readNotes(u.notes);
  const update: DesktopReport["update"] = { state: u.state as AppUpdate["state"] };
  const checkedAt = num(u.checkedAt);
  const size = num(u.size);
  const progress = num(u.progress);
  const newer = text(u.version, 40);
  const error = text(u.error, 500);
  if (checkedAt !== undefined) update.checkedAt = checkedAt;
  if (newer) update.version = newer;
  if (size !== undefined) update.size = size;
  if (progress !== undefined) update.progress = Math.min(1, progress);
  if (notes?.length) update.notes = notes;
  // Only a page on GitHub: it is shown as a link to follow.
  if (url && url.startsWith("https://github.com/")) update.url = url;
  if (error) update.error = error;
  const openAtLogin = bool(d.openAtLogin);
  const preventSleep = bool(d.preventSleep);
  return {
    platform,
    version,
    packaged: d.packaged,
    ...(openAtLogin !== undefined ? { openAtLogin } : {}),
    ...(preventSleep !== undefined ? { preventSleep } : {}),
    ...(d.temporarySettings === true ? { temporarySettings: true as const } : {}),
    ...(d.sleepPolicy === "always" ||
    d.sleepPolicy === "work" ||
    d.sleepPolicy === "ac" ||
    d.sleepPolicy === "work-ac"
      ? { sleepPolicy: d.sleepPolicy }
      : {}),
    update,
  };
}

/** The pull requests merged into `main` since this clone's commit, from `git log`. */
export function gitNotes(log: string): UpdateNote[] {
  const notes: UpdateNote[] = [];
  for (const record of log.split("\x1e")) {
    const [subject = "", body = ""] = record.replace(/^\s+/, "").split("\x1f");
    if (!subject.trim()) continue;
    const merge = /^Merge pull request #(\d+)\b/.exec(subject);
    const title = merge
      ? body
          .split(/\r?\n/)
          .find((l) => l.trim())
          ?.trim()
      : subject.trim();
    notes.push({
      title: title || subject.trim(),
      ...(merge ? { number: Number(merge[1]) } : {}),
    });
    if (notes.length >= MAX_UPDATE_NOTES) break;
  }
  return notes;
}

/** The clone MoonAgentic runs from, when it runs from one. */
export function gitSource(root: string): GitSource | undefined {
  if (!existsSync(path.join(root, ".git"))) return undefined;
  const run = (args: string[], timeout?: number) =>
    git(root, args, undefined, timeout).then((out) => out.trim());
  return {
    version: () => run(["rev-parse", "--short", "HEAD"]),
    async check() {
      await run(["fetch", "--quiet", "origin", "main"], 2 * 60_000);
      const behind = Number(await run(["rev-list", "--count", "HEAD..origin/main"])) || 0;
      const version = await run(["rev-parse", "--short", "origin/main"]);
      const log = await run([
        "log",
        "--first-parent",
        "-n",
        String(MAX_UPDATE_NOTES),
        "--format=%s%x1f%b%x1e",
        "HEAD..origin/main",
      ]);
      return { version, behind, notes: gitNotes(log) };
    },
  };
}

export interface AppUpdatesOptions {
  settings: SettingsStore;
  broadcast: (message: ServerMessage) => void;
  /** How many threads are at work now. */
  working: () => number;
  /** Copies the database before the app is replaced with that version. */
  backup: (version: string) => Promise<void>;
  /** Tells every device something: a newer version is ready. */
  notify: (title: string, body: string) => void;
  /**
   * Settles once what was broadcast has left for every device: the desktop app stops the
   * server as soon as it is asked to install, and the devices must have read « installing ».
   */
  said?: () => Promise<void>;
  /** Stops what would start new work while the app is being replaced. */
  pause?: () => void;
  /** Starts it again when the app is not replaced after all. */
  resume?: () => void;
  shell?: ShellChannel;
  git?: GitSource;
  /** The server's own version, when nothing else says one. */
  version?: string;
  everyMs?: number;
  /** See `UPDATE_QUICK_MS`. */
  quickMs?: number;
  tickMs?: number;
  now?: () => number;
}

/** Errors the user can read, never a stack. */
const describe = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 300);

export class AppUpdates {
  private readonly options: AppUpdatesOptions;
  private readonly now: () => number;
  private desktop: DesktopReport | undefined;
  private gitVersion: string | undefined;
  private gitUpdate: AppUpdate = { state: "none" };
  private gitChecking: Promise<void> | undefined;
  /** When the desktop app was last asked to look, while it has not answered. */
  private askedAt: number | undefined;
  private install: AppUpdate["install"];
  private receipt?: UpdateReceipt;
  private working: number | undefined;
  private phase: AppUpdate["phase"];
  /** When « install » was sent to the desktop app. */
  private installingSince: number | undefined;
  private cachedSettings: Settings | undefined;
  private readonly tickMs: number;
  private timer: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(options: AppUpdatesOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.tickMs = options.tickMs ?? TICK_MS;
    options.shell?.onMessage((message) => this.fromShell(message));
    // Asked at each start: a server started again after a crash knows nothing yet.
    options.shell?.send({ moon: "hello" });
    if (options.git) {
      options.git
        .version()
        .then((v) => {
          this.gitVersion = v;
          this.changed();
        })
        .catch(() => undefined);
    }
    this.schedule();
  }

  private settings(): Settings {
    if (!this.cachedSettings) {
      const saved = this.options.settings.getSetting<Partial<Settings>>(SETTINGS, {});
      this.cachedSettings = { checks: saved.checks ?? true, notify: saved.notify ?? true };
    }
    return this.cachedSettings;
  }

  /** Schedules the next check: fast (5s) only while installing/waiting, else sleeps until due. */
  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.closed) return;
    let delay = this.tickMs;
    if (!this.install && !this.phase && this.askedAt === undefined) {
      const kind = this.kind();
      const maxIdle = 30 * 60_000;
      if (!this.settings().checks || kind === "other") {
        delay = Math.max(this.tickMs, maxIdle);
      } else {
        const u = kind === "git" ? this.gitUpdate : this.desktop!.update;
        const every = this.options.everyMs ?? UPDATE_EVERY_MS;
        const quick = this.options.quickMs ?? UPDATE_QUICK_MS;
        const age =
          u.state === "failed" && u.version === undefined ? Math.min(every, quick) : every;
        const remaining = u.checkedAt === undefined ? this.tickMs : u.checkedAt + age - this.now();
        delay = Math.max(this.tickMs, Math.min(maxIdle, remaining));
      }
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.tick();
      this.schedule();
    }, delay);
    this.timer.unref();
  }

  kind(): AppKind {
    const d = this.desktop;
    if (d?.packaged && d.platform === "win32") return "windows";
    if (d?.packaged && d.platform === "darwin") return "mac";
    return this.options.git ? "git" : "other";
  }

  /** True from the copy of the database until the app is gone: no new work starts. */
  get switching(): boolean {
    return this.phase !== undefined;
  }

  update(): AppUpdate {
    const kind = this.kind();
    const base: AppUpdate =
      kind === "git"
        ? this.gitUpdate
        : kind === "other"
          ? { state: "none" }
          : { ...this.desktop!.update };
    return {
      ...base,
      ...(this.install ? { install: this.install } : {}),
      ...(this.install && this.working !== undefined ? { working: this.working } : {}),
      ...(this.phase ? { phase: this.phase } : {}),
    };
  }

  info(): AppInfo {
    const { checks, notify } = this.settings();
    const d = this.desktop;
    return {
      kind: this.kind(),
      version: d?.version ?? this.gitVersion ?? this.options.version ?? "",
      checks,
      notify,
      ...(d?.openAtLogin !== undefined ? { openAtLogin: d.openAtLogin } : {}),
      ...(d?.preventSleep !== undefined ? { preventSleep: d.preventSleep } : {}),
      ...(d?.temporarySettings ? { temporarySettings: true as const } : {}),
      ...(d?.sleepPolicy ? { sleepPolicy: d.sleepPolicy } : {}),
      update: this.update(),
      ...(this.receipt ? { recovery: this.receipt } : {}),
    };
  }

  /** Looks for a newer version now, whatever the last look said. */
  check(): void {
    const kind = this.kind();
    if (kind === "windows" || kind === "mac") {
      this.askedAt = this.now();
      this.options.shell?.send({ moon: "check" });
      this.schedule();
    } else if (kind === "git") {
      void this.checkGit();
    }
  }

  /** Installs the version downloaded, once no thread is at work or at once. */
  requestInstall(when: "idle" | "now", by: string, version?: string, notBefore?: number): void {
    if (this.kind() !== "windows" || this.desktop?.update.state !== "ready") {
      throw new Error("Aucune version n'est prête à installer.");
    }
    if (this.phase) throw new Error("L'installation a déjà commencé.");
    const at = this.now();
    const target = this.desktop.update.version;
    if (!target || (version !== undefined && target !== version))
      throw Error("La version proposée a changé. Relis-la avant de confirmer.");
    if (
      notBefore !== undefined &&
      (when !== "idle" ||
        !Number.isSafeInteger(notBefore) ||
        notBefore <= at ||
        notBefore > at + 30 * 86400000)
    )
      throw Error("Choisis un créneau futur dans les trente prochains jours.");
    // Why the try before did not go is no longer what the screens should say of this one.
    if (this.desktop.update.error !== undefined) {
      const { error: _before, ...update } = this.desktop.update;
      this.desktop = { ...this.desktop, update };
    }
    const working = this.options.working();
    this.remember({ target, from: this.desktop.version, at, working, status: "scheduled" });
    this.install = {
      when,
      at,
      by,
      ...(notBefore ? { notBefore, until: notBefore + 3600000 } : {}),
    };
    this.working = working;
    this.changed();
    this.schedule();
    void this.evaluate();
  }

  cancel(): void {
    if (this.phase) throw new Error("L'installation a déjà commencé.");
    if (!this.install) return;
    this.stopped("cancelled");
    this.install = undefined;
    this.working = undefined;
    this.changed();
    this.schedule();
  }

  setSettings(patch: {
    checks?: boolean;
    notify?: boolean;
    openAtLogin?: boolean;
    preventSleep?: boolean;
    retrySave?: true;
    sleepPolicy?: AppInfo["sleepPolicy"];
  }): void {
    const current = this.settings();
    const next = {
      checks: patch.checks ?? current.checks,
      notify: patch.notify ?? current.notify,
    };
    this.options.settings.setSetting(SETTINGS, next);
    this.cachedSettings = next;
    if (
      patch.openAtLogin !== undefined ||
      patch.preventSleep !== undefined ||
      patch.sleepPolicy ||
      patch.retrySave
    ) {
      if (!this.desktop) throw new Error("Ce réglage n'existe que dans l'app de bureau.");
      this.options.shell?.send({
        moon: "settings",
        ...(patch.openAtLogin !== undefined ? { openAtLogin: patch.openAtLogin } : {}),
        ...(patch.preventSleep !== undefined ? { preventSleep: patch.preventSleep } : {}),
        ...(patch.retrySave ? { retrySave: true as const } : {}),
        ...(patch.sleepPolicy ? { sleepPolicy: patch.sleepPolicy } : {}),
      });
    }
    this.changed();
    if (next.checks && !current.checks) this.check();
    this.schedule();
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private remember(receipt: UpdateReceipt) {
    this.options.settings.setSetting(RECEIPT, receipt);
    this.receipt = receipt;
  }
  private stopped(failure: NonNullable<UpdateReceipt["failure"]>) {
    if (!this.receipt) return;
    const final: UpdateReceipt = { ...this.receipt, status: "failed", failure };
    this.receipt = final;
    try {
      this.remember(final);
    } catch {
      /* A full disk must never prevent resuming work. */
    }
  }
  private recover(version: string) {
    const previous = this.options.settings.getSetting<UpdateReceipt | undefined>(
      RECEIPT,
      undefined,
    );
    if (
      !previous ||
      typeof previous.from !== "string" ||
      typeof previous.target !== "string" ||
      !Number.isSafeInteger(previous.at) ||
      !Number.isSafeInteger(previous.working)
    )
      return;
    this.receipt = previous;
    if (previous.status === "install") {
      if (version !== previous.target) this.stopped("version");
      else {
        this.receipt = { ...previous, status: "resumed" };
        try {
          this.remember(this.receipt);
        } catch {
          /* The version can still be checked in this session. */
        }
      }
    } else if (previous.status === "scheduled" || previous.status === "backup")
      this.stopped("interrupted");
  }
  private fromShell(message: unknown): void {
    const report = readReport(message);
    if (!report || this.closed) return;
    const first = !this.desktop;
    this.desktop = report;
    if (first) this.recover(report.version);
    if (report.update.state !== "checking") this.askedAt = undefined;
    // The desktop app could not install after all: it says why, and the server goes on.
    if (this.phase === "installing" && report.update.state !== "ready") this.abort("launch");
    else if (
      this.install &&
      report.update.state !== "checking" &&
      (report.update.state !== "ready" || report.update.version !== this.receipt?.target)
    )
      this.abort("changed");
    this.changed();
    if (first) this.tick();
    this.schedule();
  }

  private async checkGit(): Promise<void> {
    const source = this.options.git;
    if (!source || this.gitChecking) return this.gitChecking;
    this.gitUpdate = { ...this.gitUpdate, state: "checking" };
    this.changed();
    this.gitChecking = source
      .check()
      .then(({ version, behind, notes }) => {
        this.gitUpdate =
          behind > 0
            ? { state: "available", checkedAt: this.now(), version, behind, notes }
            : { state: "none", checkedAt: this.now() };
      })
      .catch((error: unknown) => {
        this.gitUpdate = { state: "failed", checkedAt: this.now(), error: describe(error) };
      })
      .finally(() => {
        this.gitChecking = undefined;
        this.changed();
        this.schedule();
      });
    return this.gitChecking;
  }

  /** A look found due, and an install that waits looked at again. */
  private tick(): void {
    if (this.closed) return;
    if (
      this.phase === "installing" &&
      this.installingSince !== undefined &&
      this.now() - this.installingSince >= INSTALL_LIMIT_MS
    ) {
      this.abort("launch");
      this.failDesktop(
        `L'app de bureau n'a pas lancé l'installation en ${INSTALL_LIMIT_MS / 60_000} min : le travail reprend. Réessaie plus tard.`,
      );
    }
    void this.evaluate();
    this.lookIfOlder(this.options.everyMs ?? UPDATE_EVERY_MS);
  }

  /**
   * A device opened the app: a look that is no longer fresh is done again, so that a version
   * published since shows without waiting for the next one, nor for « Vérifier ».
   */
  onClientConnect(): void {
    if (this.closed) return;
    this.lookIfOlder(this.options.quickMs ?? UPDATE_QUICK_MS);
  }

  /**
   * Looks when the last look is older than `maxAge`. One that failed before reaching GitHub
   * (no network yet when the computer starts) is tried again sooner: waiting the whole
   * interval left the app blind for it.
   */
  private lookIfOlder(maxAge: number): void {
    if (!this.settings().checks || this.phase) return;
    const kind = this.kind();
    const quick = this.options.quickMs ?? UPDATE_QUICK_MS;
    const now = this.now();
    const due = (u: AppUpdate) => {
      if (u.checkedAt === undefined) return true;
      const age =
        u.state === "failed" && u.version === undefined ? Math.min(maxAge, quick) : maxAge;
      return now - u.checkedAt >= age;
    };
    if (kind === "windows" || kind === "mac") {
      const u = this.desktop!.update;
      if (u.state === "checking" || u.state === "downloading") return;
      if (this.askedAt !== undefined && now - this.askedAt < ASK_AGAIN_MS) return;
      if (due(u)) this.check();
    } else if (kind === "git") {
      if (!this.gitChecking && due(this.gitUpdate)) void this.checkGit();
    }
  }

  private async evaluate(): Promise<void> {
    const install = this.install;
    if (!install || this.phase || this.closed) return;
    const working = this.options.working();
    if (
      !this.receipt ||
      this.desktop?.update.version !== this.receipt.target ||
      this.desktop?.update.state !== "ready"
    ) {
      this.abort("changed");
      this.changed();
      return;
    }
    if (install.until && this.now() >= install.until) {
      this.abort("late");
      this.changed();
      return;
    }
    if (
      (install.notBefore && this.now() < install.notBefore) ||
      (install.when === "idle" && working > 0)
    ) {
      if (working !== this.working) {
        this.working = working;
        this.changed();
      }
      return;
    }
    const version = this.receipt.target;
    this.working = 0;
    this.phase = "backup";
    this.options.pause?.();
    this.changed();
    try {
      this.remember({ ...this.receipt, status: "backup", working });
      await this.options.backup(version);
    } catch (error) {
      // Without a fresh copy of the database, nothing is replaced.
      console.error("Copie de la base avant la mise à jour :", error);
      this.abort("backup");
      this.failDesktop(`La copie de la base a échoué : ${describe(error)}`);
      return;
    }
    if (this.closed || this.install !== install || this.phase !== "backup") return;
    // The target or the set of jobs can change while making the backup or flushing the banner.
    const allowed = () => {
      if (this.closed || this.install !== install) return false;
      const failure =
        this.desktop?.update.version !== version || this.desktop.update.state !== "ready"
          ? "changed"
          : install.until && this.now() >= install.until
            ? "late"
            : install.when === "idle" && this.options.working() > 0
              ? "busy"
              : undefined;
      if (failure) {
        this.abort(failure);
        this.changed();
        return false;
      }
      return true;
    };
    if (!allowed()) return;
    this.phase = "installing";
    this.installingSince = this.now();
    this.changed();
    try {
      await this.options.said?.();
      if (!allowed()) return;
      this.remember({ ...this.receipt, status: "install" });
      this.options.shell?.send({ moon: "install", version });
    } catch {
      this.abort("launch");
      this.failDesktop("Le redémarrage n’a pas pu être préparé. Le travail peut reprendre.");
    }
  }

  /** The app is not replaced after all: work starts again as before. */
  private abort(reason: NonNullable<UpdateReceipt["failure"]>): void {
    this.stopped(reason);
    const paused = !!this.phase;
    this.phase = undefined;
    this.installingSince = undefined;
    this.install = undefined;
    this.working = undefined;
    if (paused) this.options.resume?.();
  }

  /** Says on every device why the install did not go. */
  private failDesktop(error: string): void {
    if (this.desktop) {
      this.desktop = { ...this.desktop, update: { ...this.desktop.update, error } };
    }
    this.changed();
  }

  /** Every device learns of it; a version newly ready is told once, if wished. */
  private changed(): void {
    if (this.closed) return;
    const info = this.info();
    this.options.broadcast({ type: "app", app: info });
    const u = info.update;
    const readyToTell =
      info.kind === "windows"
        ? u.state === "ready"
        : u.state === "ready" || u.state === "available";
    if (!info.notify || !u.version || !readyToTell) return;
    if (this.options.settings.getSetting<string>(NOTIFIED, "") === u.version) return;
    try {
      this.options.settings.setSetting(NOTIFIED, u.version);
    } catch (error) {
      // Not kept, it would be told again at each check: better not at all until it is.
      console.error(error);
      return;
    }
    this.options.notify(
      info.kind === "git" ? "Nouvelle version sur main" : `Mise à jour ${u.version} prête`,
      info.kind === "windows"
        ? "Touche pour choisir quand l'installer."
        : info.kind === "mac"
          ? "Télécharge-la pour remplacer l'app."
          : `${u.behind ?? 0} commit${(u.behind ?? 0) > 1 ? "s" : ""} à récupérer avec git pull.`,
    );
  }
}
