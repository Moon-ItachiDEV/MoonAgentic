import { describe, expect, it } from "vitest";
import {
  createUiErrorReporter,
  installLongTaskObserver,
  normalizeUiError,
  type UiErrorReport,
} from "./diagnostics.ts";

describe("web diagnostics error reporter", () => {
  it("normalizes values, deduplicates/throttles reports, and swallows transport failures", () => {
    const fromErr = normalizeUiError(new Error("boom"), "\n  in Settings");
    expect(fromErr.message).toBe("boom");
    expect(fromErr.stack).toContain("in Settings");
    expect(normalizeUiError("simple")).toEqual({ message: "simple" });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(normalizeUiError(circular).message).toBe("[object Object]");

    let now = 1_000;
    const sent: UiErrorReport[] = [];
    const opts = { now: () => now, route: () => "/settings" };
    const report = createUiErrorReporter((r) => sent.push(r), opts);
    expect(report("window", new Error("ResizeObserver loop limit exceeded"))).toBe(false);
    expect(report("react", new Error("crash A"))).toBe(true);
    // Duplicate within 15s is ignored; different errors go through up to 5 per minute.
    now += 5_000;
    const seq: [UiErrorReport["source"], unknown, boolean][] = [
      ["react", new Error("crash A"), false],
      ["window", new Error("crash B"), true],
      ["window", new Error("crash C"), true],
      ["window", new Error("crash D"), true],
      ["promise", "crash E", true],
      ["window", new Error("crash F"), false],
    ];
    for (const [src, err, want] of seq) expect(report(src, err)).toBe(want);
    expect(sent).toHaveLength(5);
    expect(sent[0]).toMatchObject({ source: "react", message: "crash A", route: "/settings" });
    // After the 60s window passes, reporting resumes.
    now += 61_000;
    expect(report("window", new Error("crash G"))).toBe(true);
    const broken = createUiErrorReporter(() => {
      throw new Error("network down");
    });
    expect(broken("window", new Error("oops"))).toBe(false);
  });

  it("reports main-thread UI freezes via PerformanceObserver longtask without polling", () => {
    let cb: ((list: { getEntries: () => unknown[] }) => void) | undefined;
    let disconnected = false;
    class FakeObserver {
      static supportedEntryTypes = ["longtask"];
      constructor(fn: (list: { getEntries: () => unknown[] }) => void) {
        cb = fn;
      }
      observe() {}
      disconnect() {
        disconnected = true;
      }
    }
    const reported: [string, unknown][] = [];
    const stop = installLongTaskObserver((src, err) => (reported.push([src, err]), true), {
      Observer: FakeObserver as unknown as typeof PerformanceObserver,
    });
    cb?.({
      getEntries: () => [
        { duration: 300 },
        { duration: 2450, attribution: [{ containerSrc: "http://localhost/app.js?token=secret" }] },
        { duration: 1600, attribution: [{ name: "self" }] },
      ],
    });
    expect(reported).toEqual([
      ["ui-freeze", "Gel interface : 2450 ms (http://localhost/app.js)"],
      ["ui-freeze", "Gel interface : 1600 ms (self)"],
    ]);
    stop();
    expect(disconnected).toBe(true);

    class Unsupported {
      static supportedEntryTypes = ["paint"];
      observe() {
        throw new Error("should not observe");
      }
      disconnect() {}
    }
    expect(() =>
      installLongTaskObserver(() => true, {
        Observer: Unsupported as unknown as typeof PerformanceObserver,
      })(),
    ).not.toThrow();
  });
});
