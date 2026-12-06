// Audit of 2026-11-25, N5, N6, N16, N23: what the server does on a big database or a big
// file, while its one thread also answers every screen. Nothing may hold it for long.
import { closeSync, mkdtempSync, openSync, writeFileSync, writeSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Item, Thread } from "@moonagentic/protocol";
import { afterAll, describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { Checkpoints } from "../src/checkpoints.ts";
import { reviewChanges } from "../src/git.ts";
import { Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { git, initGitRepo, TestClient, useCleanup } from "./helpers.ts";
import { removeTempDir } from "./temp-dir.ts";

const cleanup = useCleanup(30_000);
const STALL_MS = 200;
const SPREAD_MS = process.env.CI ? 15_000 : 0;
const TRIES_MS = 400_000;

async function longestStall<T>(
  work: () => Promise<T>,
): Promise<{ result: T; stall: number; slowest: string }> {
  let last = performance.now();
  let stall = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    stall = Math.max(stall, now - last);
    last = now;
  }, 5);
  const calls: [string, number][] = [];
  const restore: (() => void)[] = [];
  for (const [owner, label] of [
    [Store.prototype, "Store"],
    [Checkpoints.prototype, "Checkpoints"],
  ] as const) {
    for (const name of Object.getOwnPropertyNames(owner)) {
      const method = Object.getOwnPropertyDescriptor(owner, name)?.value as unknown;
      if (name === "constructor" || typeof method !== "function") continue;
      const timed = function (this: unknown, ...args: unknown[]) {
        const start = performance.now();
        try {
          return (method as (...a: unknown[]) => unknown).apply(this, args);
        } finally {
          calls.push([`${label}.${name}`, performance.now() - start]);
        }
      };
      Object.defineProperty(owner, name, { value: timed, configurable: true, writable: true });
      restore.push(() =>
        Object.defineProperty(owner, name, { value: method, configurable: true, writable: true }),
      );
    }
  }
  try {
    const result = await work();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const slowest = calls
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([n, ms]) => `${n} ${Math.round(ms)} ms`)
      .join(", ");
    return { result, stall: Math.round(stall), slowest: `les appels les plus lents : ${slowest}` };
  } finally {
    clearInterval(timer);
    for (const undo of restore) undo();
  }
}

async function leastStall<S, R>(
  setup: () => S | Promise<S>,
  work: (state: S) => Promise<R>,
  limit = STALL_MS,
): Promise<S & { stall: number; result: R; slowest: string }> {
  let best: (S & { stall: number; result: R; slowest: string }) | undefined;
  for (let tries = 0; tries < 5 && !(best && best.stall < limit); tries++) {
    if (tries) await new Promise((resolve) => setTimeout(resolve, tries * SPREAD_MS));
    const state = await setup();
    const { result, stall, slowest } = await longestStall(() => work(state));
    if (!best || stall < best.stall) best = { ...state, stall, result, slowest };
  }
  return best!;
}

const COMMANDS = Array.from({ length: 25 }, (_, i) => ({
  name: `commande-${i}`,
  description: `Ce que fait la commande ${i} : une description d'une ligne comme en donnent les agents`,
}));

function seeded(
  threads: number,
  inP0: number,
  items: number | ((threadIndex: number) => number) = 5,
  persistCleanup = false,
) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-freeze-"));
  const store = new Store(path.join(dir, "state.sqlite"));
  store.addProject({ id: "p0", name: "p0", path: dir, createdAt: 1 });
  store.addProject({ id: "p1", name: "p1", path: dir, createdAt: 2 });
  const now = Date.now();
  store.transaction(() => {
    for (let t = 0; t < threads; t++) {
      const thread: Thread = {
        id: `fil-${t}`,
        projectId: t < inP0 ? "p0" : "p1",
        title: `Fil numéro ${t} sur un sujet ou un autre`,
        agentId: "demo",
        status: "idle",
        permissionMode: "full",
        commands: COMMANDS,
        summary: "Le début de ce que l'agent a dit en dernier, pour les listes de fils.",
        createdAt: now - (threads - t) * 60_000,
        updatedAt: now - (threads - t) * 60_000,
      };
      store.addThread(thread);
      const count = typeof items === "function" ? items(t) : items;
      for (let i = 0; i < count; i++) {
        const item: Item =
          i % 10 === 0
            ? { id: `m${i}`, kind: "user", text: `Question ${i} du fil ${t}`, at: now + i }
            : { id: `m${i}`, kind: "agent", text: `réponse ${i} `.repeat(60), at: now + i };
        store.putItem(thread.id, item);
      }
    }
  });
  store.indexSearch();
  store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const { user_version: version } = store.db.prepare("PRAGMA user_version").get() as {
    user_version: number;
  };
  store.db.exec(`PRAGMA user_version = ${version}`);
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(dir, "worktrees"),
    homeDir: dir,
    prWatchMs: 0,
  });
  const close = async () => {
    await hub.close();
    store.close();
    removeTempDir(dir);
  };
  if (!persistCleanup) cleanup.add(close);
  return { hub, store, close };
}

describe("removing a project or a long thread (N5)", { timeout: TRIES_MS }, () => {
  it("removes 100 threads among 2 000 without holding the server", async () => {
    const { store, stall, slowest } = await leastStall(
      async () => {
        const made = seeded(2000, 100);
        await made.hub.recovered;
        return made;
      },
      ({ hub }) => hub.removeProject("p0"),
    );
    expect(stall, slowest).toBeLessThan(STALL_MS);
    expect(store.getProject("p0")).toBeUndefined();
    expect(store.listThreads().filter((t) => t.projectId === "p0")).toEqual([]);
    expect(store.listThreads()).toHaveLength(1900);
  });

  it("deletes a thread of 20 000 messages without holding the server", async () => {
    const { store, stall, slowest } = await leastStall(
      async () => {
        const made = seeded(2, 0, (t) => (t === 0 ? 20_000 : 5));
        await made.hub.recovered;
        return made;
      },
      ({ hub }) => hub.deleteThread("fil-0"),
    );
    expect(stall, slowest).toBeLessThan(STALL_MS);
    expect(store.getThread("fil-0")).toBeUndefined();
    expect(store.listItems("fil-0")).toEqual([]);
    expect(store.searchItems("du fil 0", 30)).toEqual([]);
    expect(store.searchItems("du fil 1", 30).length).toBeGreaterThan(0);
  });
});

describe("searching a big database (N23)", { timeout: TRIES_MS }, () => {
  let shared: ReturnType<typeof seeded> | undefined;
  const getShared = () => (shared ??= seeded(300, 0, 50, true));
  afterAll(async () => {
    await shared?.close();
    shared = undefined;
  }, 30_000);

  it.each([
    ["answers two letters with nothing, without reading every message", "ré"],
    ["uses the trigram index even for GLOB metacharacters like ???", "???"],
  ])("%s", async (_label, query) => {
    const { screen, stall, slowest } = await leastStall(
      () => ({ ...getShared(), screen: new TestClient() }),
      ({ hub, screen }) => hub.handle(screen, { type: "search", requestId: "r", query }),
      50,
    );
    expect(screen.messages.at(-1)).toMatchObject({ type: "searched", hits: [] });
    expect(stall, slowest).toBeLessThan(50);
  });

  it("finds what was just said while the index is still being filled, without waiting for it", async () => {
    const { screen, stall, slowest } = await leastStall(
      () => {
        const made = getShared();
        made.store.db.exec("DELETE FROM search_fts; UPDATE search_docs SET stale = 1");
        made.store.putItem("fil-299", {
          id: "dernier",
          kind: "user",
          text: "Un mot rarissime : zygomatique",
          at: Date.now(),
        });
        return { ...made, screen: new TestClient() };
      },
      ({ hub, screen }) =>
        hub.handle(screen, { type: "search", requestId: "r", query: "zygomatique" }),
    );
    expect(stall, slowest).toBeLessThan(STALL_MS);
    const reply = screen.messages.at(-1);
    expect(reply).toMatchObject({ type: "searched" });
    expect(reply?.type === "searched" && reply.hits.map((h) => h.itemId)).toEqual(["dernier"]);
  });
});

function worktreeWithBigFile(mb: number) {
  const root = cleanup.dir("moonagentic-bigfile-");
  const repo = path.join(root, "repo");
  initGitRepo(repo, { "data.csv": "entete\n", "petit.txt": "un\n" });
  const base = git(repo, "rev-parse", "HEAD");
  const dir = path.join(root, "wt");
  git(repo, "worktree", "add", "-q", "-b", "moon/x", dir);
  const chunk = Buffer.from(`${"x".repeat(70)},12345678\n`.repeat(13_107));
  const fd = openSync(path.join(dir, "data.csv"), "w");
  for (let i = 0; i < mb; i++) writeSync(fd, chunk);
  closeSync(fd);
  writeFileSync(path.join(dir, "petit.txt"), "deux\n");
  return { dir, base };
}

describe("reviewing a very big text file (N6)", { timeout: TRIES_MS }, () => {
  it("shows the start of a 50 MB file, marked cut, without holding the server", async () => {
    const { result, stall, slowest } = await leastStall(
      () => worktreeWithBigFile(50),
      ({ dir, base }) => reviewChanges(dir, base),
    );
    expect(stall, slowest).toBeLessThan(STALL_MS);
    const [big, small] = result.files;
    expect(big).toMatchObject({ path: "data.csv", truncated: true, added: 655_350, removed: 1 });
    expect(big!.patch.split("\n").length).toBeLessThanOrEqual(2000);
    expect(big!.patch).toMatch(/^@@ /);
    expect(small).toMatchObject({ path: "petit.txt", patch: "@@ -1 +1 @@\n-un\n+deux" });
  });

  it("shows a 300 MB file cut, instead of failing on git's output", async () => {
    const { dir, base } = worktreeWithBigFile(300);
    const result = await reviewChanges(dir, base);
    expect(result.files.map((f) => [f.path, !!f.truncated])).toEqual([
      ["data.csv", true],
      ["petit.txt", false],
    ]);
  });

  it("marks single-line minified files as truncated and bounds wide multi-line patches in bytes", async () => {
    const repo = path.join(cleanup.dir("moonagentic-widefile-"), "repo");
    initGitRepo(repo, { "bundle.min.js": "a\n", "wide.jsonl": "a\n" });
    const base = git(repo, "rev-parse", "HEAD");
    writeFileSync(path.join(repo, "bundle.min.js"), `${"a".repeat(99_998)}🚀${"b".repeat(50_000)}`);
    const wideLines = [
      ...Array.from({ length: 40 }, (_, i) => `{"i":${i},"v":"${"z".repeat(80_000)}"}`),
      '{"tail":"must-not-jump-gap"}',
    ];
    writeFileSync(path.join(repo, "wide.jsonl"), `${wideLines.join("\n")}\n`);

    const result = await reviewChanges(repo, base);
    const minified = result.files.find((f) => f.path === "bundle.min.js")!;
    expect(minified.truncated).toBe(true);
    const addedLine = minified.patch.split("\n").find((l) => l.startsWith("+"))!;
    expect(addedLine.length).toBeLessThanOrEqual(100_000);
    const lastCode = addedLine.charCodeAt(addedLine.length - 1);
    expect(lastCode < 0xd800 || lastCode > 0xdbff).toBe(true);

    const wide = result.files.find((f) => f.path === "wide.jsonl")!;
    expect(wide.truncated).toBe(true);
    expect(wide.patch.length).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(wide.patch).not.toContain("must-not-jump-gap");
  });
});
