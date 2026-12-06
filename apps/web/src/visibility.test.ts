import { afterEach, describe, expect, it, vi } from "vitest";
import { HIDDEN_FRAME_MS, nextFrame } from "./frame.ts";
import { isPageHidden, onPageVisibility, setDesktopVisible } from "./visibility.ts";

afterEach(() => {
  setDesktopVisible(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("page visibility with desktop tray bridge", () => {
  it("tracks desktop visibility, notifies late subscribers of initial hidden state, and throttles nextFrame", async () => {
    expect(isPageHidden()).toBe(false);
    const seen: boolean[] = [];
    const off = onPageVisibility(() => seen.push(isPageHidden()));
    setDesktopVisible(false);
    expect(isPageHidden()).toBe(true);
    setDesktopVisible(false);
    setDesktopVisible(true);
    expect(isPageHidden()).toBe(false);
    off();
    expect(seen).toEqual([true, false]);

    vi.useFakeTimers();
    const raf = vi.fn(() => 1);
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    setDesktopVisible(false);
    let ran = false;
    nextFrame(() => (ran = true));
    expect([raf.mock.calls.length, ran]).toEqual([0, false]);
    vi.advanceTimersByTime(HIDDEN_FRAME_MS);
    expect(ran).toBe(true);
    setDesktopVisible(true);
    nextFrame(() => undefined);
    expect(raf).toHaveBeenCalledTimes(1);

    vi.stubGlobal("moonDesktop", {
      notify: () => undefined,
      close: () => undefined,
      onOpen: () => undefined,
      onVisible: (listener: (visible: boolean) => void) => listener(false),
    });
    vi.resetModules();
    try {
      const fresh = await import("./visibility.ts");
      const freshSeen: boolean[] = [];
      fresh.onPageVisibility(() => freshSeen.push(fresh.isPageHidden()));
      expect([freshSeen, fresh.isPageHidden()]).toEqual([[true], true]);
    } finally {
      vi.resetModules();
    }
  });
});
