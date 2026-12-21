// On Windows a file just closed can stay locked for a while (antivirus, indexer). The folders
// git's throwaway index lives in are then left behind: what git said still counts.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { restoreCheckpoint, reviewChanges, saveCheckpoint } from "../src/git.ts";
import * as H from "./helpers.ts";

const cleanup = H.useCleanup();

const lock = vi.hoisted(() => {
  const state = { on: false, refused: 0 };
  const held = (target: unknown) => {
    if (!state.on || !/moonagentic-(index|paths)-/.test(String(target))) return;
    state.refused++;
    throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${target}'`), {
      code: "EBUSY",
    });
  };
  return { state, held };
});
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const rmSync: typeof fs.rmSync = (target, options) => {
    lock.held(target);
    fs.rmSync(target, options);
  };
  return { ...fs, rmSync };
});
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  const rm: typeof fs.rm = async (target, options) => {
    lock.held(target);
    await fs.rm(target, options);
  };
  return { ...fs, rm };
});
afterEach(() => {
  lock.state.on = false;
  lock.state.refused = 0;
});

it("still shows the changes and goes back to a checkpoint when its scratch folders are locked", async () => {
  const root = cleanup.dir("moonagentic-scratch-");
  // What stays locked stays in here, and goes with the test.
  vi.stubEnv(process.platform === "win32" ? "TEMP" : "TMPDIR", root);
  cleanup.first(() => vi.unstubAllEnvs());
  const dir = path.join(root, "copie");
  H.initGitRepo(dir, { "notes.md": "Une ligne.\n" });
  const base = H.git(dir, "rev-parse", "HEAD");
  lock.state.on = true;
  const before = await saveCheckpoint(dir, "refs/moonagentic/t/avant");
  writeFileSync(path.join(dir, "notes.md"), "Relire ce passage.\n");
  writeFileSync(path.join(dir, "autre.md"), "Garder ce fichier.\n");
  const { files } = await reviewChanges(dir, base);
  expect(files.map((f) => f.path).sort()).toEqual(["autre.md", "notes.md"]);
  await restoreCheckpoint(dir, before);
  expect((await reviewChanges(dir, base)).files).toEqual([]);
  expect(lock.state.refused).toBeGreaterThan(3);
});
