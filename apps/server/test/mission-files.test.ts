import { writeFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { type Thread, type ClientMessage } from "@moonagentic/protocol";
import { Store } from "../src/store.ts";
import { git } from "../src/git.ts";
import { missionFiles } from "../src/hub/mission-files.ts";
import { initGitRepo, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
type Ask = Extract<ClientMessage, { type: "thread.missionFiles" }>;
it("observes a shared directory and two real worktrees, bounds the result and changes assignments twice without changing Git", async () => {
  const root = cleanup.dir("moon-scope-"),
    dir = path.join(root, "main"),
    branch = path.join(root, "separate");
  initGitRepo(dir, { "dir/main.ts": "base\n" });
  const base = (await git(dir, ["rev-parse", "HEAD"])).trim();
  await git(dir, ["worktree", "add", "-b", "isolated", branch, base]);
  const store = new Store(":memory:");
  cleanup.first(async () => {
    store.close();
  });
  store.addProject({ id: "p", name: "Plan", path: dir, createdAt: 1 });
  const t: Thread = {
    id: "a",
    title: "A",
    projectId: "p",
    agentId: "demo",
    permissionMode: "full",
    createdAt: 1,
    updatedAt: 2,
    status: "idle",
  };
  store.addThread(t);
  store.addThread({ ...t, id: "b" });
  store.addThread({ ...t, id: "c", workspace: { base, path: branch, branch: "isolated" } });
  writeFileSync(path.join(dir, "dir/main.ts"), "user");
  writeFileSync(path.join(branch, "dir/main.ts"), "agent");
  for (let i = 0; i < 125; i++) writeFileSync(path.join(dir, "f" + i), "x");
  const host = {
    store,
    folderOf: (_: string, id?: string) => (id === "c" ? branch : dir),
    lockedThread: () => false,
  };
  const ask = (other: string, change?: Ask["change"]) =>
    missionFiles(host, {
      type: "thread.missionFiles",
      threadId: "a",
      other,
      requestId: "req",
      change,
    });
  const status = () => Promise.all([dir, branch].map((d) => git(d, ["status", "--short"])));
  const before = await status();
  expect((await ask("b")).shared).toBe(true);
  const observed = await ask("c");
  expect(observed.shared).toBe(false);
  expect(observed.sides[0]?.changes).toHaveLength(120);
  expect(observed.sides[0]?.omitted).toBe(6);
  expect(observed.sides[1]?.changes).toEqual(["dir/main.ts"]);
  const first = observed.sides.map(({ id, expected }) => ({
    id,
    expected,
    note: "attendre",
    paths: ["dir\\main.ts"],
    readOnly: false,
  }));
  const written = await ask("c", first);
  expect(written.sides[0]?.paths).toEqual(["dir/main.ts"]);
  const second = written.sides.map(({ id, expected }) => ({
    id,
    expected,
    note: "lire",
    paths: ["dir/a.ts"],
    readOnly: id === "a",
  }));
  await expect(ask("c", [second[0]!, first[1]!])).rejects.toThrow("modifié");
  expect((await ask("c")).sides).toEqual(written.sides);
  await expect(ask("b", second)).rejects.toThrow("sélection");
  expect((await ask("c", second)).sides.map((x) => x.readOnly)).toEqual([true, false]);
  expect(await status()).toEqual(before);
  host.lockedThread = () => true;
  await expect(ask("c")).rejects.toThrow("disponible");
});
