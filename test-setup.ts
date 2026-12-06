import { afterAll, afterEach, vi } from "vitest";

// Keep shared workers clean under `isolate: false`: no spy, stubbed global, or fake timer leaks.
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

afterAll(() => {
  vi.unstubAllGlobals();
});
