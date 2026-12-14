import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AppInfo, ServerMessage } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import {
  AppUpdates,
  type AppUpdatesOptions,
  type DesktopReport,
  gitNotes,
  gitSource,
  INSTALL_LIMIT_MS,
  readReport,
  type ToShell,
} from "../src/app-update.ts";
import { backupBeforeUpdate } from "../src/backups.ts";
import { Store } from "../src/store.ts";
import { git, initGitRepo, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const flush = () => new Promise((r) => setTimeout(r, 0));

const ready = (over: Partial<DesktopReport["update"]> = {}) => ({
  moon: "desktop",
  desktop: {
    platform: "win32",
    version: "0.1.5",
    packaged: true,
    openAtLogin: true,
    update: { state: "ready", version: "0.1.6", size: 1000, checkedAt: 0, ...over },
  },
});

function setup(over: Partial<AppUpdatesOptions> = {}) {
  const settings = new Map<string, unknown>();
  const toShell: ToShell[] = [];
  const told: { title: string; body: string }[] = [];
  const backups: string[] = [];
  const sent: AppInfo[] = [];
  let listener: (m: unknown) => void = () => undefined;
  let working = 0,
    paused = 0,
    resumed = 0,
    clock = 1_000;
  const app = new AppUpdates({
    settings: {
      getSetting: <T>(k: string, fb: T) => (settings.has(k) ? settings.get(k) : fb) as T,
      setSetting: (k, v) => void settings.set(k, v),
    },
    broadcast: (m: ServerMessage) => m.type === "app" && void sent.push(m.app),
    working: () => working,
    backup: async (v) => void backups.push(v),
    notify: (title, body) => told.push({ title, body }),
    pause: () => paused++,
    resume: () => resumed++,
    shell: { send: (m) => toShell.push(m), onMessage: (l) => (listener = l) },
    tickMs: 60_000,
    now: () => clock,
    ...over,
  });
  cleanup.add(() => app.close());
  const count = (moon: ToShell["moon"]) => toShell.filter((m) => m.moon === moon).length;
  return {
    app,
    toShell,
    told,
    backups,
    sent,
    up: () => app.info().update,
    checks: () => count("check"),
    installs: () => count("install"),
    report: (m: unknown) => listener(m),
    setWorking: (n: number) => (working = n),
    paused: () => paused,
    resumed: () => resumed,
    advance: (ms: number) => (clock += ms),
    now: () => clock,
    tick: () => (app as unknown as { tick(): void }).tick(),
  };
}

describe("what the desktop app says", () => {
  it("keeps a valid report with sanitized fields and parses git log notes", () => {
    const r = readReport({
      moon: "desktop",
      desktop: {
        platform: "win32",
        version: "0.1.5",
        packaged: true,
        update: {
          state: "available",
          url: "https://evil.example/",
          notes: [
            { title: "Une\nligne", number: 12 },
            { title: "" },
            { title: "Sans", number: -1 },
          ],
          progress: 3,
        },
      },
    });
    expect(r?.update).toEqual({
      state: "available",
      progress: 1,
      notes: [{ title: "Une", number: 12 }, { title: "Sans" }],
    });
    const bads = [
      { moon: "desktop", desktop: { platform: "win32", version: "1" } },
      { moon: "other" },
      ready({ state: "nope" as never }),
    ];
    for (const bad of bads) expect(readReport(bad)).toBeUndefined();
    const log =
      "Merge pull request #130 from x/y\x1fDisque et gels\n\nplus\x1e\nCorrige une faute\x1f\x1e";
    expect(gitNotes(log)).toEqual([
      { title: "Disque et gels", number: 130 },
      { title: "Corrige une faute" },
    ]);
  });
});

describe("AppUpdates", () => {
  it("shows a temporary desktop preference and retries the current value without sending an old toggle", () => {
    const t = setup(),
      desktop = ready();
    t.report({
      ...desktop,
      desktop: { ...desktop.desktop, temporarySettings: true, preventSleep: false },
    });
    expect(t.app.info()).toMatchObject({ temporarySettings: true, preventSleep: false });
    t.app.setSettings({ retrySave: true });
    expect(t.toShell.at(-1)).toEqual({ moon: "settings", retrySave: true });
    t.report({ ...desktop, desktop: { ...desktop.desktop, preventSleep: false } });
    expect(t.app.info().temporarySettings).toBeUndefined();
    t.report({ ...desktop, desktop: { ...desktop.desktop, temporarySettings: "false" } });
    expect(t.app.info().temporarySettings).toBeUndefined();
    t.app.close();
  });
  it("says hello, learns desktop platform, forwards settings, and notifies once per ready version", () => {
    const t = setup();
    expect([t.toShell, t.app.info().kind]).toEqual([[{ moon: "hello" }], "other"]);
    expect(() => t.app.setSettings({ preventSleep: true })).toThrow(/app de bureau/);
    t.report(ready({ state: "available", version: "0.1.6" }));
    expect(t.told).toEqual([]);
    t.report(ready());
    t.report(ready());
    expect(t.app.info()).toMatchObject({
      kind: "windows",
      version: "0.1.5",
      openAtLogin: true,
      update: { state: "ready", version: "0.1.6" },
    });
    expect(t.told).toEqual([
      { title: "Mise à jour 0.1.6 prête", body: "Touche pour choisir quand l'installer." },
    ]);
    t.report(ready({ version: "0.1.7" }));
    expect(t.told).toHaveLength(2);
    t.app.setSettings({ preventSleep: true });
    expect(t.toShell.at(-1)).toEqual({ moon: "settings", preventSleep: true });
    t.app.setSettings({ preventSleep: false, sleepPolicy: "work-ac" });
    expect(t.toShell.at(-1)).toEqual({
      moon: "settings",
      preventSleep: false,
      sleepPolicy: "work-ac",
    });
    const report = ready();
    t.report({
      ...report,
      desktop: { ...report.desktop, preventSleep: false, sleepPolicy: "work-ac" },
    });
    expect(t.app.info()).toMatchObject({ preventSleep: false, sleepPolicy: "work-ac" });
    t.report({
      ...report,
      desktop: { ...report.desktop, preventSleep: false, sleepPolicy: "prototype" },
    });
    expect(t.app.info().sleepPolicy).toBeUndefined();
    t.report({
      moon: "desktop",
      desktop: { platform: "darwin", version: "0.1.5", packaged: true, update: { state: "none" } },
    });
    expect(t.app.info().kind).toBe("mac");

    const muted = setup();
    muted.app.setSettings({ notify: false });
    muted.report(ready());
    expect(muted.told).toEqual([]);
  });

  it("handles idle/now install lifecycle, broadcast flush, cancellation, and readiness guards", async () => {
    // 1. Wait for working threads on 'idle', back up, install, forbid cancel once started.
    const t = setup();
    t.report(ready());
    t.setWorking(2);
    t.app.requestInstall("idle", "depuis iPhone");
    await flush();
    expect(t.up()).toMatchObject({ install: { when: "idle", by: "depuis iPhone" }, working: 2 });
    expect([t.app.switching, t.backups]).toEqual([false, []]);
    t.setWorking(1);
    t.tick();
    await flush();
    expect(t.up().working).toBe(1);
    t.setWorking(0);
    t.tick();
    expect([t.app.switching, t.paused()]).toEqual([true, 1]);
    await flush();
    expect([t.backups, t.up().phase, t.toShell.at(-1)]).toEqual([
      ["0.1.6"],
      "installing",
      { moon: "install", version: "0.1.6" },
    ]);
    expect(() => t.app.cancel()).toThrow(/déjà commencé/);

    // 2. Wait for broadcast flush on 'now', guard readiness, and allow cancel while waiting.
    let left = () => {};
    const n = setup({ said: () => new Promise<void>((r) => (left = r)) });
    expect(() => n.app.requestInstall("now", "x")).toThrow(/Aucune version/);
    n.report(ready({ state: "available" }));
    expect(() => n.app.requestInstall("now", "x")).toThrow(/Aucune version/);
    n.report(ready());
    n.setWorking(3);
    n.app.requestInstall("now", "sur cet ordinateur");
    await flush();
    expect([n.sent.at(-1)?.update.phase, n.installs()]).toEqual(["installing", 0]);
    left();
    await flush();
    expect(n.toShell.at(-1)).toEqual({ moon: "install", version: "0.1.6" });

    const c = setup();
    c.report(ready());
    c.setWorking(1);
    c.app.requestInstall("idle", "x");
    c.app.cancel();
    c.setWorking(0);
    c.tick();
    await flush();
    expect([c.up().install, c.installs()]).toEqual([undefined, 0]);
  });

  it("resumes on backup failure, desktop installer failure, or 2-min timeout (N39) and clears stale errors", async () => {
    const b = setup({ backup: () => Promise.reject(new Error("disque plein")) });
    b.report(ready());
    b.app.requestInstall("now", "x");
    await flush();
    expect([b.installs(), b.app.switching, b.resumed()]).toEqual([0, false, 1]);
    expect(b.up()).toMatchObject({ state: "ready", error: expect.stringMatching(/disque plein/) });

    const f = setup();
    f.report(ready());
    f.app.requestInstall("now", "x");
    await flush();
    expect(f.app.switching).toBe(true);
    f.report(ready({ state: "failed", error: "L'installeur n'a pas démarré." }));
    expect([f.app.switching, f.resumed()]).toEqual([false, 1]);
    expect(f.up()).toMatchObject({ state: "failed", error: "L'installeur n'a pas démarré." });

    const t = setup();
    t.report(ready());
    t.app.requestInstall("now", "x");
    await flush();
    await flush();
    expect(t.toShell.at(-1)).toEqual({ moon: "install", version: "0.1.6" });
    t.advance(INSTALL_LIMIT_MS - 1_000);
    t.tick();
    expect(t.app.switching).toBe(true);
    t.advance(1_000);
    t.tick();
    expect([t.app.switching, t.resumed()]).toEqual([false, 1]);
    expect(t.up().error).toMatch(/n'a pas lancé l'installation en 2 min/);
    await flush();
    expect(t.installs()).toBe(1);

    t.setWorking(1);
    t.app.requestInstall("idle", "x");
    expect(t.up()).toMatchObject({ state: "ready", install: { when: "idle" } });
    expect([t.up().error, t.sent.at(-1)?.update.error]).toEqual([undefined, undefined]);
  });

  it("survives fifteen scheduled upgrades with active work, low disk space or relaunch on the previous build", async () => {
    for (let i = 0; i < 15; i++) {
      const table = new Map<string, unknown>();
      const settings: AppUpdatesOptions["settings"] = {
        getSetting: <T>(k: string, fb: T) => (table.has(k) ? table.get(k) : fb) as T,
        setSetting: (k, value) => void table.set(k, value),
      };
      const disk = i % 3 === 1,
        launch = i % 3 === 2;
      const t = setup({
        settings,
        ...(disk
          ? {
              backup: async () => {
                throw Error("ENOSPC · espace insuffisant");
              },
            }
          : {}),
      });
      t.report(ready());
      const target = "0.1.6",
        at = t.now() + (i + 1) * 60000;
      t.setWorking(2);
      expect(() => t.app.requestInstall("idle", "local", "other", at)).toThrow(/changé/);
      expect(() => t.app.requestInstall("now", "local", target, at)).toThrow(/créneau/);
      expect(t.installs()).toBe(0);
      t.app.requestInstall("idle", "local", target, at);
      expect(t.up().install).toMatchObject({ notBefore: at, until: at + 3600000 });
      t.setWorking(0);
      t.advance(at - t.now() - 1);
      t.tick();
      expect([t.paused(), t.installs()]).toEqual([0, 0]);
      t.setWorking(1);
      t.advance(1);
      t.tick();
      expect([t.paused(), t.installs()]).toEqual([0, 0]);
      t.setWorking(0);
      t.tick();
      await flush();
      expect(t.installs()).toBe(disk ? 0 : 1);
      if (disk) expect(t.resumed()).toBe(1);
      t.app.close();
      const restarted = setup({ settings });
      const info = ready({ state: "none" });
      restarted.report({
        ...info,
        desktop: { ...info.desktop, version: disk || launch ? "0.1.5" : target },
      });
      expect(restarted.app.info().recovery).toMatchObject({
        target,
        from: "0.1.5",
        ...(disk
          ? { status: "failed", failure: "backup" }
          : launch
            ? { status: "failed", failure: "version" }
            : { status: "resumed" }),
      });
      expect(restarted.installs()).toBe(0);
    }
  });

  it("never substitutes a new version, exceeds the approved slot or interrupts a job that started during backup", async () => {
    const late = setup();
    late.report(ready());
    late.app.requestInstall("idle", "local", "0.1.6", late.now() + 1000);
    late.advance(3601000);
    late.tick();
    expect(late.app.info().recovery?.failure).toBe("late");
    expect(late.installs()).toBe(0);
    const changed = setup();
    changed.report(ready());
    changed.app.requestInstall("idle", "local", "0.1.6", changed.now() + 1000);
    changed.report(ready({ version: "0.1.7" }));
    changed.advance(1001);
    changed.tick();
    expect(changed.installs()).toBe(0);
    expect(changed.app.info().recovery?.failure).toBe("changed");
    for (const during of ["backup", "said"] as const) {
      let finish = () => {};
      const t = setup({
        [during]: () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      });
      t.report(ready());
      t.app.requestInstall("idle", "local");
      await flush();
      t.setWorking(1);
      finish();
      await flush();
      expect(t.installs()).toBe(0);
      expect(t.app.info().recovery?.failure).toBe("busy");
      expect(t.resumed()).toBe(1);
    }
  });

  it("schedules periodic, client-connect, and failed-fetch update checks without spamming", () => {
    const t = setup({ everyMs: 1_000_000 });
    t.report(ready({ state: "none", checkedAt: 1_000 }));
    expect(t.checks()).toBe(0);
    t.advance(1_000_000);
    t.tick();
    t.tick();
    expect(t.checks()).toBe(1);
    t.app.setSettings({ checks: false });
    t.advance(60 * 60_000);
    t.tick();
    expect(t.checks()).toBe(1);

    const d = setup();
    d.report(ready({ state: "none", checkedAt: 1_000 }));
    d.advance(29 * 60_000);
    d.tick();
    expect(d.checks()).toBe(0);
    d.advance(60_000);
    d.tick();
    expect(d.checks()).toBe(1);

    const c = setup({ everyMs: 6 * 60 * 60_000 });
    c.report(ready({ state: "none", checkedAt: 1_000 }));
    c.advance(5 * 60_000);
    c.app.onClientConnect();
    expect(c.checks()).toBe(0);
    c.advance(5 * 60_000);
    c.app.onClientConnect();
    c.app.onClientConnect();
    expect(c.checks()).toBe(1);
    c.report(ready({ state: "none", checkedAt: 1_000 }));
    c.app.setSettings({ checks: false });
    c.advance(60 * 60_000);
    c.app.onClientConnect();
    expect(c.checks()).toBe(1);

    const r = setup({ everyMs: 6 * 60 * 60_000 });
    r.report(
      ready({ state: "failed", checkedAt: 1_000, version: undefined, error: "fetch failed" }),
    );
    r.advance(10 * 60_000);
    r.tick();
    expect(r.checks()).toBe(1);
    r.report(ready({ state: "failed", checkedAt: r.now(), error: "Empreinte" }));
    r.advance(60 * 60_000);
    r.tick();
    expect(r.checks()).toBe(1);
  });

  it("follows a clone's main branch", async () => {
    const t = setup({
      shell: undefined,
      git: {
        version: async () => "abc1234",
        check: async () => ({ version: "def5678", behind: 2, notes: [{ title: "X", number: 4 }] }),
      },
    });
    await flush();
    t.tick();
    await flush();
    expect(t.app.info()).toMatchObject({
      kind: "git",
      version: "abc1234",
      update: { state: "available", version: "def5678", behind: 2 },
    });
    expect(t.told[0]).toEqual({
      title: "Nouvelle version sur main",
      body: "2 commits à récupérer avec git pull.",
    });
    expect(() => t.app.requestInstall("now", "x")).toThrow(/Aucune version/);
  });
});

describe("gitSource and backupBeforeUpdate", () => {
  it("counts commits behind main and lists merged pull requests", async () => {
    const origin = cleanup.dir("moonagentic-origin-");
    initGitRepo(origin);
    const clone = path.join(cleanup.dir("moonagentic-clone-"), "c");
    git(path.dirname(clone), "clone", "-q", origin, clone);
    git(origin, "checkout", "-q", "-b", "feature");
    writeFileSync(path.join(origin, "b.txt"), "b");
    git(origin, "add", ".");
    git(origin, "commit", "-q", "-m", "Ajoute b");
    git(origin, "checkout", "-q", "main");
    const msg = "Merge pull request #7 from me/feature\n\nAjoute le fichier b";
    git(origin, "merge", "-q", "--no-ff", "feature", "-m", msg);
    const source = gitSource(clone)!;
    expect(gitSource(origin + "-nowhere")).toBeUndefined();
    expect(await source.version()).toMatch(/^[0-9a-f]{7,}$/);
    expect(await source.check()).toMatchObject({
      behind: 2,
      notes: [{ title: "Ajoute le fichier b", number: 7 }],
    });
  });

  it("keeps only the latest pre-update backup beside daily backups", async () => {
    const dir = cleanup.dir("moonagentic-backups-");
    const store = new Store(path.join(dir, "state.sqlite"));
    cleanup.first(() => store.close());
    const backups = path.join(dir, "backups");
    await backupBeforeUpdate(store, backups, "0.1.5");
    writeFileSync(path.join(backups, "state-2026-11-24.sqlite"), "");
    const file = await backupBeforeUpdate(store, backups, "0.1.6/../x");
    expect(path.basename(file)).toBe("state-avant-0.1.6..x.sqlite");
    expect(readdirSync(backups).sort()).toEqual([
      "state-2026-11-24.sqlite",
      "state-avant-0.1.6..x.sqlite",
    ]);
  });
});
