import os from "node:os";
import { defineConfig } from "vitest/config";

const INCLUDE = [
  "apps/*/test/**/*.test.ts",
  "apps/*/src/**/*.test.ts",
  "packages/*/src/**/*.test.ts",
];

// Files that mock built-in/internal modules (`vi.mock` / `vi.resetModules`) or bind globals on
// first import stay isolated; every other unit file shares workers with `isolate: false`.
const ISOLATED = [
  "apps/desktop/test/desktop.test.ts",
  "apps/server/test/disk-room.test.ts",
  "apps/server/test/git-scratch.test.ts",
  "apps/server/test/kill-tree.test.ts",
  "apps/server/test/supervisor.test.ts",
  "apps/server/test/thread-work-kept.test.ts",
  "apps/web/src/app-lock.test.ts",
  "apps/web/src/bots/data.test.ts",
  "apps/web/src/components/ReviewCard.test.ts",
  "apps/web/src/components/ThreadView.plan.test.ts",
  "apps/web/src/router.test.ts",
  "apps/web/src/thread-model.test.ts",
  "apps/web/src/visibility.test.ts",
];

// Server tests start real agent processes and git, which take seconds on Windows runners.
// Those runners also have slow spells of a minute or two, in which a test of 3 to 5 s took
// more than 15 (CI, 2026-11-27: four runs of seven, main among them). Several files had
// been given 40 s one by one, git.test.ts after such a red run: on Windows every test now
// has them.
const testTimeout = process.platform === "win32" ? 40_000 : 15_000;

// Vitest defaults to `cores - 1` workers (which drops to 1 serial worker on 2-core machines).
// Keeping at least 2 workers lets I/O- and child-process-bound server tests overlap cleanly.
const maxWorkers = Math.max(2, Math.min(os.availableParallelism(), 6));

export default defineConfig({
  test: {
    maxWorkers,
    projects: [
      {
        test: {
          name: "unit",
          include: INCLUDE,
          exclude: ISOLATED,
          setupFiles: ["test-setup.ts"],
          pool: "forks",
          isolate: false,
          testTimeout,
        },
      },
      {
        test: {
          name: "unit-isolated",
          include: ISOLATED,
          setupFiles: ["test-setup.ts"],
          pool: "forks",
          isolate: true,
          testTimeout,
        },
      },
    ],
  },
});
