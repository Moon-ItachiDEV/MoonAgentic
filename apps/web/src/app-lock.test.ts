import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shouldLock } from "./app-lock.ts";

const [MIN, KEY] = [60_000, "moonagentic.appLocked"];
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

function storage(full = () => false, refuses = () => false) {
  const held = new Map<string, string>();
  const api = {
    getItem: (k: string) => held.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (refuses() || (full() && !held.has(k)))
        throw new DOMException("QuotaExceededError", "QuotaExceededError");
      held.set(k, v);
    },
    removeItem: (k: string) => void held.delete(k),
  };
  return { held, api };
}
function stubCookieJar() {
  const jar = new Map<string, string>();
  vi.stubGlobal("document", {
    get cookie() {
      return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    },
    set cookie(line: string) {
      const [pair, ...rest] = line.split(/;\s*/);
      const [name, value] = pair!.split("=") as [string, string];
      if (rest.includes("max-age=0")) jar.delete(name);
      else jar.set(name, value);
    },
  });
}
function stubStorageEvents() {
  const heard: ((e: { key: string; newValue: string | null }) => void)[] = [];
  vi.stubGlobal("window", {
    addEventListener: (t: string, fn: (typeof heard)[number]) => t === "storage" && heard.push(fn),
  });
  return heard;
}
const load = async (api: unknown) => (
  vi.resetModules(),
  vi.stubGlobal("localStorage", api),
  (await import("./app-lock.ts")).appLock
);

describe("app-lock", () => {
  it("evaluates shouldLock and syncs lock/unlock via BroadcastChannel and storage events", async () => {
    const cases: [Parameters<typeof shouldLock>[0], number, number, number | undefined, boolean][] =
      [
        ["never", 100 * MIN, 0, 0, false],
        ["0", 10, 0, undefined, false],
        ["0", 10, 0, 5, true],
        ["5", 4 * MIN, 0, undefined, false],
        ["5", 5 * MIN, 0, undefined, true],
        ["5", 6 * MIN, 0, MIN, true],
        ["60", 59 * MIN, 0, 1, false],
      ];
    for (const [m, now, act, hid, exp] of cases) expect(shouldLock(m, now, act, hid)).toBe(exp);

    const { api } = storage();
    const heard = stubStorageEvents();
    const channels: { name: string; onmessage: ((e: { data: unknown }) => void) | null }[] = [];
    vi.stubGlobal(
      "BroadcastChannel",
      class {
        onmessage: ((e: { data: unknown }) => void) | null = null;
        readonly name: string;
        constructor(name: string) {
          this.name = name;
          channels.push(this);
        }
        postMessage(data: unknown) {
          for (const c of channels) if (c !== this && c.name === this.name) c.onmessage?.({ data });
        }
      },
    );
    const [first, second] = [await load(api), await load(api)];
    first.lock();
    expect([first.locked(), second.locked()]).toEqual([true, true]);
    first.unlock();
    expect([first.locked(), second.locked()]).toEqual([false, false]);
    channels.length = 0;
    for (const fn of heard) fn({ key: KEY, newValue: "1" });
    expect(second.locked()).toBe(true);
  });

  it("persists lock across full/refused storage via cookie and re-syncs cleared storage", async () => {
    let full = false;
    const sFull = storage(() => full);
    const before = await load(sFull.api);
    full = true;
    before.lock();
    expect((await load(sFull.api)).locked()).toBe(true);
    stubCookieJar();
    const sRefuse = storage(undefined, () => true);
    (await load(sRefuse.api)).lock();
    const after = await load(sRefuse.api);
    expect(after.locked()).toBe(true);
    after.unlock();
    expect((await load(sRefuse.api)).locked()).toBe(false);
    const { held, api } = storage();
    const heard = stubStorageEvents();
    const notifying = {
      ...api,
      setItem: (k: string, v: string) => (
        api.setItem(k, v),
        heard.forEach((fn) => fn({ key: k, newValue: v }))
      ),
    };
    const first = await load(notifying);
    first.lock();
    expect(first.locked()).toBe(true);
    held.delete(KEY);
    const second = await load(notifying);
    expect([second.locked(), held.get(KEY), first.locked()]).toEqual([true, "1", true]);
  });

  it("enforces timed auto-lock across tray hibernation when the renderer is destroyed and recreated", async () => {
    vi.useFakeTimers();
    try {
      const baseTime = new Date("2026-12-06T12:00:00Z").getTime();
      vi.setSystemTime(baseTime);
      const { api } = storage();
      const listeners = new Map<string, Set<() => void>>();
      const add = (map: Map<string, Set<() => void>>, t: string, fn: () => void) => {
        const set = map.get(t) ?? new Set();
        set.add(fn);
        map.set(t, set);
      };
      const remove = (map: Map<string, Set<() => void>>, t: string, fn: () => void) =>
        map.get(t)?.delete(fn);
      let hidden = false;
      vi.stubGlobal("document", {
        get hidden() {
          return hidden;
        },
        addEventListener: (t: string, fn: () => void) => add(listeners, t, fn),
        removeEventListener: (t: string, fn: () => void) => remove(listeners, t, fn),
      });
      const winListeners = new Map<string, Set<() => void>>();
      vi.stubGlobal("window", {
        addEventListener: (t: string, fn: () => void) => add(winListeners, t, fn),
        removeEventListener: (t: string, fn: () => void) => remove(winListeners, t, fn),
      });

      vi.resetModules();
      vi.stubGlobal("localStorage", api);
      const mod1 = await import("./app-lock.ts");
      mod1.appLock.setAfter("5");
      const stop1 = mod1.watchIdle(() => true);
      expect(mod1.appLock.locked()).toBe(false);

      // User closes window to tray: visibility hides, then Electron hibernates/destroys renderer at 2 min.
      hidden = true;
      for (const fn of listeners.get("visibilitychange") ?? []) fn();
      vi.setSystemTime(baseTime + 2 * MIN);
      for (const fn of winListeners.get("pagehide") ?? []) fn();
      stop1();
      expect(mod1.appLock.locked()).toBe(false);

      // User reopens from tray at 6 min (> 5 min): fresh renderer mounts and must lock immediately.
      hidden = false;
      vi.setSystemTime(baseTime + 6 * MIN);
      vi.resetModules();
      vi.stubGlobal("localStorage", api);
      const mod2 = await import("./app-lock.ts");
      const stop2 = mod2.watchIdle(() => true);
      expect(mod2.appLock.locked()).toBe(true);
      stop2();
    } finally {
      vi.useRealTimers();
    }
  });

  it("paints the AppLock layer (.lockl) strictly above every fixed popover, menu, and banner", () => {
    const srcDir = import.meta.dirname;
    const cssFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".css")) cssFiles.push(full);
      }
    };
    walk(srcDir);

    const appCss = readFileSync(path.join(srcDir, "v2", "app.css"), "utf8");
    const lockMatch = /\.lockl\s*\{[^}]*z-index:\s*(\d+)/.exec(appCss);
    expect(lockMatch).toBeTruthy();
    const lockZ = Number(lockMatch![1]);

    const higher: string[] = [];
    for (const file of cssFiles) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/z-index:\s*(\d+)/g)) {
        const z = Number(m[1]);
        if (
          z >= lockZ &&
          !(
            file.endsWith("app.css") &&
            m.index >= lockMatch!.index &&
            m.index <= lockMatch!.index + lockMatch![0].length
          )
        ) {
          higher.push(`${path.relative(srcDir, file)}: z-index ${z}`);
        }
      }
    }
    expect(higher).toEqual([]);
  });
});
