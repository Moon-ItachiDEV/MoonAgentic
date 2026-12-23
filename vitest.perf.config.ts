import { defineConfig } from "vitest/config";
import e2e from "./vitest.e2e.config.ts";

// Manual experiment, isolated from the checks that gate delivery.
export default defineConfig({
  test: {
    ...e2e.test,
    include: ["bench/performance/run.bench.ts"],
    maxWorkers: 1,
    testTimeout: 3 * 60 * 60_000,
  },
});
