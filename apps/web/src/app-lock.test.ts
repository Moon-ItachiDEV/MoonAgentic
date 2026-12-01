import { afterEach, describe, expect, it, vi } from "vitest";
import { shouldLock } from "./app-lock.ts";

const MIN = 60_000;

describe("when the app locks by itself", () => {
  it("never does unless asked to", () => {
    expect(shouldLock("never", 100 * MIN, 0, 0)).toBe(false);
  });

  it("locks as soon as it is out of sight when set to at once", () => {
    expect(shouldLock("0", 10, 0, undefined)).toBe(false);
    expect(shouldLock("0", 10, 0, 5)).toBe(true);
  });

  it("locks once nothing was done for the time chosen, in sight or not", () => {
    expect(shouldLock("5", 4 * MIN, 0, undefined)).toBe(false);
    expect(shouldLock("5", 5 * MIN, 0, undefined)).toBe(true);
    expect(shouldLock("5", 6 * MIN, 0, 1 * MIN)).toBe(true);
    expect(shouldLock("60", 59 * MIN, 0, 1)).toBe(false);
  });
});

describe("the lock on this device", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  /** A device's storage; `full`: no new key is taken, a key there may still change. */
  function storage(full: () => boolean = () => false, refuses: () => boolean = () => false) {
    const held = new Map<string, string>();
    const api = {
      getItem: (k: string) => held.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (refuses() || (full() && !held.has(k))) {
          throw new DOMException("QuotaExceededError", "QuotaExceededError");
        }
        held.set(k, v);
      },
      removeItem: (k: string) => void held.delete(k),
    };
    return { held, api };
  }

  /** The page loaded again on the same device: a new copy of the module. */
  async function load(api: unknown) {
    vi.resetModules();
    vi.stubGlobal("localStorage", api);
    return (await import("./app-lock.ts")).appLock;
  }

  it("locks every window of the app on the device, and opens them together", async () => {
    const { api } = storage();
    const heard: ((event: { key: string; newValue: string | null }) => void)[] = [];
    // Each window's channel, as the browser links those of one name.
    const channels: { name: string; onmessage: ((e: { data: unknown }) => void) | null }[] = [];
    vi.stubGlobal("window", {
      addEventListener: (type: string, listener: (typeof heard)[number]) => {
        if (type === "storage") heard.push(listener);
      },
    });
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
    const first = await load(api);
    const second = await load(api);
    first.lock();
    expect([first.locked(), second.locked()]).toEqual([true, true]);
    first.unlock();
    expect([first.locked(), second.locked()]).toEqual([false, false]);
    // Told by the storage alone, as a browser without the channel does.
    channels.length = 0;
    for (const listener of heard) listener({ key: "moonagentic.appLocked", newValue: "1" });
    expect(second.locked()).toBe(true);
  });

  it("stays locked after a reload when the storage has grown full", async () => {
    let full = false;
    const { api } = storage(() => full);
    const before = await load(api);
    full = true;
    before.lock();
    expect((await load(api)).locked()).toBe(true);
  });

  it("stays locked after a reload when the storage takes nothing: a cookie keeps it", async () => {
    const { api } = storage(undefined, () => true);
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
    const before = await load(api);
    before.lock();
    const after = await load(api);
    expect(after.locked()).toBe(true);
    after.unlock();
    expect((await load(api)).locked()).toBe(false);
  });

  it("keeps other open tabs locked when a new tab loads from the lock cookie with an empty storage", async () => {
    const { held, api } = storage();
    const heard: ((event: { key: string; newValue: string | null }) => void)[] = [];
    const notifyingApi = {
      ...api,
      setItem: (k: string, v: string) => {
        api.setItem(k, v);
        for (const listener of heard) listener({ key: k, newValue: v });
      },
    };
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
    vi.stubGlobal("window", {
      addEventListener: (type: string, listener: (typeof heard)[number]) => {
        if (type === "storage") heard.push(listener);
      },
    });
    const first = await load(notifyingApi);
    first.lock();
    expect(first.locked()).toBe(true);
    // Simulate localStorage missing the key while the lock cookie remains set.
    held.delete("moonagentic.appLocked");
    const second = await load(notifyingApi);
    expect(second.locked()).toBe(true);
    expect(held.get("moonagentic.appLocked")).toBe("1");
    expect(first.locked()).toBe(true);
  });
});
