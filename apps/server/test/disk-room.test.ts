// What MoonAgentic keeps, on disk and in memory, on a server left on for weeks: schema
// backups, reclaimed space, folder listings, archived timeline logs, orphans, and ignored files.
import {
  closeSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import type { ServerMessage } from "@moonagentic/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import { Checkpoints, SHRINK_PAGES } from "../src/checkpoints.ts";
import { Listings, LISTINGS_KEPT, listFiles, listings } from "../src/files.ts";
import { MAX_KEPT_IGNORED_TOTAL, saveCheckpoint } from "../src/git.ts";
import { Hub } from "../src/hub.ts";
import { freePages, MIGRATIONS, migrate, Store } from "../src/store.ts";
import { TimelineLog } from "../src/timeline.ts";
import * as sweep from "../src/worktree-sweep.ts";
import { dropOldOrphans, ORPHAN_KEEP_MS, orphanRef } from "../src/worktree-sweep.ts";
import { git, initGitRepo, useCleanup } from "./helpers.ts";

vi.mock("../src/worktree-sweep.ts", async (original) => {
  const real = await original<typeof import("../src/worktree-sweep.ts")>();
  return { ...real, dropOldOrphans: vi.fn(real.dropOldOrphans) };
});

const cleanup = useCleanup();
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const tempDir = () => cleanup.dir("moonagentic-room-");

const openStore = (dir: string) => {
  const file = path.join(dir, "state.sqlite");
  const store = new Store(file);
  cleanup.first(() => store.close());
  return { file, store };
};

const readItem = (id: string, text: string) => ({
  id,
  kind: "tool" as const,
  title: "lecture",
  toolKind: "read" as const,
  status: "completed" as const,
  content: [{ type: "text" as const, text }],
  at: 1,
});

function fill(store: Store, projectId: string, threads: number, from = 0): void {
  const big = "y".repeat(100_000);
  for (let t = from; t < from + threads; t++) {
    store.addThread({
      id: `t${t}`,
      projectId,
      title: "t",
      agentId: "demo",
      status: "idle",
      permissionMode: "full",
      createdAt: 1,
      updatedAt: 1,
    });
    store.transaction(() => {
      for (let i = 0; i < 20; i++)
        store.putItem(`t${t}`, readItem(`tool:${i}`, `${t}:${i}:${big}`));
    });
  }
}

function hubIn(dir: string) {
  const store = new Store(path.join(dir, "state.sqlite"));
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(dir, "wt"),
    homeDir: dir,
    prWatchMs: 0,
  });
  cleanup.first(async () => {
    await hub.close();
    store.close();
  });
  const sent: ServerMessage[] = [];
  const client = { send: (m: ServerMessage) => void sent.push(m) };
  hub.connect(client);
  return { store, hub, sent, client };
}

describe("copies faites avant une mise à jour du schéma", () => {
  it("ne garde que la dernière copie de migration, même à l'ouverture d'une base à jour", () => {
    const dir = tempDir();
    const file = path.join(dir, "state.sqlite");
    const db = new DatabaseSync(file);
    migrate(db, ":memory:", MIGRATIONS.slice(0, 3));
    db.prepare(
      "INSERT INTO projects (id, name, path, created_at) VALUES ('p', 'p', '/p', 1)",
    ).run();
    let now = 1_790_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => (now += 1000));
    for (const upTo of [4, 5, 6]) migrate(db, file, MIGRATIONS.slice(0, upTo));
    db.close();
    writeFileSync(path.join(dir, "autre.sqlite.v3-1.bak"), "x");
    writeFileSync(path.join(dir, "state.sqlite.v5-notes.bak"), "x");
    new Store(file).close();
    expect(
      readdirSync(dir)
        .filter((n) => n.endsWith(".bak"))
        .sort(),
    ).toEqual([
      "autre.sqlite.v3-1.bak",
      "state.sqlite.v5-notes.bak",
      expect.stringMatching(/^state\.sqlite\.v6-\d+\.bak$/),
    ]);

    const dir2 = tempDir();
    const file2 = path.join(dir2, "state.sqlite");
    new Store(file2).close();
    for (const name of ["v3-1000", "v5-3000", "v4-2000"])
      writeFileSync(path.join(dir2, `state.sqlite.${name}.bak`), "x");
    new Store(file2).close();
    expect(readdirSync(dir2).filter((n) => n.endsWith(".bak"))).toEqual([
      "state.sqlite.v5-3000.bak",
    ]);
  });
});

describe("la place de ce qui est retiré", () => {
  it("rend sa place au disque et aux sauvegardes lors de la suppression d'un projet ou d'un fil", async () => {
    const dir = tempDir();
    const { file, store } = openStore(dir);
    expect(store.db.prepare("PRAGMA auto_vacuum").get()).toEqual({ auto_vacuum: 2 });
    store.addProject({ id: "gros", name: "gros", path: dir, createdAt: 1 });
    store.addProject({ id: "petit", name: "petit", path: dir, createdAt: 2 });
    fill(store, "gros", 40);
    fill(store, "petit", 5, 40);
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const before = statSync(file).size;
    store.deleteProject("gros");
    // Direct deleteProject bounds synchronous shrink to SHRINK_PAGES so it never stalls the loop.
    expect(freePages(store.db)).toBeGreaterThan(0);
    while (store.shrink(SHRINK_PAGES)) {}
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(freePages(store.db)).toBe(0);
    expect(statSync(file).size).toBeLessThan(before / 3);
    const copy = path.join(dir, "copie.sqlite");
    await store.backup(copy);
    expect(statSync(copy).size).toBeLessThan(before / 3);
    expect(store.listThreads()).toHaveLength(5);

    const { store: s2 } = openStore(tempDir());
    s2.addProject({ id: "p", name: "p", path: dir, createdAt: 1 });
    fill(s2, "p", 3);
    const pages = () =>
      (s2.db.prepare("PRAGMA page_count").get() as { page_count: number }).page_count;
    const beforePages = pages();
    s2.deleteThread("t0");
    // Default shrink() is also bounded to SHRINK_PAGES; looping drains all remaining free pages.
    while (s2.shrink()) {}
    expect(freePages(s2.db)).toBe(0);
    expect(pages()).toBeLessThan(beforePages * 0.8);
  }, 60_000);

  it("compacte une ancienne base une fois à l'ouverture, et rend les pages libres par bouts", () => {
    const dir = tempDir();
    const file = path.join(dir, "state.sqlite");
    const legacy = new DatabaseSync(file);
    legacy.exec("PRAGMA journal_mode = WAL");
    migrate(legacy, ":memory:");
    expect(legacy.prepare("PRAGMA auto_vacuum").get()).toEqual({ auto_vacuum: 0 });
    legacy.exec(
      `INSERT INTO projects (id, name, path, created_at) VALUES ('p', 'p', '/p', 1);
       INSERT INTO threads (id, project_id, title, agent_id, status, permission_mode, created_at, updated_at)
         VALUES ('a', 'p', 'a', 'demo', 'idle', 'full', 1, 1), ('b', 'p', 'b', 'demo', 'idle', 'full', 1, 1);`,
    );
    const item = legacy.prepare("INSERT INTO items (thread_id, id, seq, data) VALUES (?, ?, ?, ?)");
    for (let i = 0; i < 200; i++)
      item.run(
        i % 2 ? "a" : "b",
        `agent:${i}`,
        i + 1,
        JSON.stringify({ id: `agent:${i}`, kind: "agent", text: "z".repeat(20_000), at: 1 }),
      );
    legacy.exec("DELETE FROM threads WHERE id = 'b'; PRAGMA wal_checkpoint(TRUNCATE)");
    expect(freePages(legacy)).toBeGreaterThan(400);
    legacy.close();
    const { store } = openStore(dir);
    expect(store.db.prepare("PRAGMA auto_vacuum").get()).toEqual({ auto_vacuum: 2 });
    expect(freePages(store.db)).toBe(0);
    expect(store.listItems("a")).toHaveLength(100);

    const dir2 = tempDir();
    const { store: s2 } = openStore(dir2);
    const checkpoints = (s2 as unknown as { checkpoints: Checkpoints }).checkpoints;
    clearInterval((checkpoints as unknown as { timer: NodeJS.Timeout }).timer);
    s2.addProject({ id: "p", name: "p", path: dir2, createdAt: 1 });
    fill(s2, "p", 4);
    for (const t of ["t1", "t2", "t3"]) s2.removeItemsFrom(t, "tool:0");
    const free = freePages(s2.db);
    expect(free).toBeGreaterThan(SHRINK_PAGES);
    checkpoints.look();
    expect(freePages(s2.db)).toBe(free - SHRINK_PAGES);
    for (let i = 0; i < 20 && freePages(s2.db) >= SHRINK_PAGES; i++) checkpoints.look();
    expect(freePages(s2.db)).toBeLessThan(SHRINK_PAGES);
  });
});

describe("la place rendue et la copie du journal", () => {
  it("ne se font pas en même temps, et rendre des pages n'est pas un temps calme", async () => {
    const dir = tempDir();
    const { file, store } = openStore(dir);
    const checkpoints = (store as unknown as { checkpoints: Checkpoints }).checkpoints;
    const inside = checkpoints as unknown as { timer: NodeJS.Timeout; busy: boolean };
    clearInterval(inside.timer);
    store.addProject({ id: "p", name: "p", path: dir, createdAt: 1 });
    fill(store, "p", 6);
    for (const t of ["t1", "t2", "t3", "t4", "t5"]) store.removeItemsFrom(t, "tool:0");
    expect(freePages(store.db)).toBeGreaterThan(SHRINK_PAGES * 2);
    expect(statSync(`${file}-wal`).size).toBeGreaterThan(8 * 1024 * 1024);
    inside.busy = true;
    const free = freePages(store.db);
    checkpoints.look();
    expect(freePages(store.db)).toBe(free);
    inside.busy = false;
    const asked = vi.spyOn(Worker.prototype, "postMessage");
    const look = async () => {
      checkpoints.look();
      while (inside.busy) await new Promise((resolve) => setTimeout(resolve, 10));
    };
    await look();
    await look();
    expect(freePages(store.db)).toBeLessThan(free - SHRINK_PAGES);
    expect(asked.mock.calls.map(([message]) => message)).not.toContain("truncate");
  }, 60_000);

  it("supprimer un fil rend sa place par bouts bornés", async () => {
    const dir = tempDir();
    const { store, hub } = hubIn(dir);
    const id = hub.createThread({
      projectId: hub.createProject("demo", dir),
      agentId: "demo",
      permissionMode: "full",
      text: "Bonjour",
    });
    await hub.whenIdle(id);
    const big = "y".repeat(400_000);
    store.transaction(() => {
      for (let i = 0; i < 100; i++) store.putItem(id, readItem(`tool:big${i}`, `${i}:${big}`));
    });
    const real = store.shrink.bind(store);
    const calls: { pages?: number; free: number }[] = [];
    vi.spyOn(store, "shrink").mockImplementation((pages?: number) => {
      calls.push({ pages, free: freePages(store.db) });
      return real(pages);
    });
    await hub.deleteThread(id);
    expect(calls.length).toBeGreaterThan(5);
    for (const call of calls)
      expect(call.pages ?? (call.free < SHRINK_PAGES ? 0 : Infinity)).toBeLessThanOrEqual(
        SHRINK_PAGES,
      );
    expect(freePages(store.db)).toBe(0);
  });
});

describe("listes de fichiers, journaux rangés, copies orphelines et fichiers ignorés", () => {
  it("borne le cache de listings en taille et durée, sans garder les échecs", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const kept = new Listings(10_000);
    await expect(
      kept.get("/err", 10_000, () => Promise.reject(new Error("non"))),
    ).rejects.toThrow();
    expect(kept.size).toBe(0);
    let made = 0;
    const list = () => Promise.resolve([`f${made++}`]);
    for (let i = 0; i < 100; i++) await kept.get(`/d${i}`, 10_000, list);
    expect(kept.size).toBe(LISTINGS_KEPT);
    expect(await kept.get("/d99", 10_000, list)).toEqual(["f99"]);
    expect(await kept.get("/d0", 10_000, list)).toEqual(["f100"]);
    vi.advanceTimersByTime(10_001);
    expect(kept.size).toBe(0);
    vi.useRealTimers();

    const root = tempDir();
    const repo = path.join(root, "repo");
    initGitRepo(repo, { "a.txt": "a" });
    for (let i = 0; i < LISTINGS_KEPT * 3; i++) {
      const link = path.join(root, `wt-${i}`);
      symlinkSync(repo, link, "junction");
      expect(await listFiles(link)).toEqual(["a.txt"]);
    }
    expect(listings.size).toBeLessThanOrEqual(LISTINGS_KEPT);
  });

  it("libère le TimelineLog au rangement et renvoie tout le fil à un écran resté sur une ancienne révision", async () => {
    const old = new TimelineLog();
    old.touch("a");
    old.touch("b");
    const next = new TimelineLog(old.rev + 1);
    for (const id of ["c", "d", "e"]) next.touch(id);
    expect(next.since(old.rev)).toBeUndefined();
    expect(next.since(next.rev - 1)).toEqual(["e"]);

    const dir = tempDir();
    const { hub, sent, client } = hubIn(dir);
    const id = hub.createThread({
      projectId: hub.createProject("demo", dir),
      agentId: "demo",
      permissionMode: "full",
      text: "Bonjour",
    });
    await hub.whenIdle(id);
    const logs = (hub as unknown as { logs: Map<string, TimelineLog> }).logs;
    const held = logs.get(id)!.rev;
    expect(held).toBeGreaterThan(0);
    await hub.setArchived(id, true);
    expect(logs.has(id)).toBe(false);
    await hub.handle(client, { type: "thread.open", threadId: id });
    expect(sent.some((m) => m.type === "items" && m.threadId === id)).toBe(true);
    expect(logs.has(id)).toBe(false);
    await hub.setArchived(id, false);
    const epoch = (hub as unknown as { epoch: string }).epoch;
    sent.length = 0;
    await hub.handle(client, {
      type: "thread.open",
      threadId: id,
      since: { epoch, rev: held, first: 0 },
    });
    expect(sent.some((m) => m.type === "items" && m.threadId === id)).toBe(true);
    expect(sent.some((m) => m.type === "changes")).toBe(false);
  });

  it("oublie les copies orphelines > 30 jours, ne lance git que sur les dépôts, et plafonne les fichiers ignorés", async () => {
    const dir = tempDir();
    const [repo, plain] = [path.join(dir, "repo"), path.join(dir, "notes")];
    initGitRepo(repo, { "a.txt": "a" });
    mkdirSync(plain);
    const now = 1_800_000_000_000;
    const [old, recent] = [
      orphanRef("fil-12", now - ORPHAN_KEEP_MS - 1),
      orphanRef("fil-13", now - ORPHAN_KEEP_MS + 60_000),
    ];
    for (const ref of [old, recent, "refs/moonagentic/t1/cp-1"])
      git(repo, "update-ref", ref, "HEAD");
    expect(await dropOldOrphans(repo, now)).toEqual([old]);
    expect(
      git(repo, "for-each-ref", "--format=%(refname)", "refs/moonagentic/").split("\n").sort(),
    ).toEqual(["refs/moonagentic/t1/cp-1", recent].sort());

    const { hub, store } = hubIn(dir);
    hub.createProject("repo", repo);
    hub.createProject("notes", plain);
    store.addProject({ id: "gone", name: "gone", path: path.join(dir, "gone"), createdAt: 1 });
    const repoErr = path.join(dir, "repo-err");
    initGitRepo(repoErr, { "a.txt": "a" });
    hub.createProject("repo-err", repoErr);
    git(repo, "update-ref", orphanRef("fil-99", 1), "HEAD");
    const calls = vi.mocked(sweep.dropOldOrphans);
    calls.mockClear();
    const origImpl = calls.getMockImplementation();
    calls.mockImplementation(async (r) => {
      if (r === repoErr) throw new Error("boom");
      return r === repo ? ["refs/moonagentic/orphans/old"] : [];
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await (hub as unknown as { dropOldOrphans(): Promise<void> }).dropOldOrphans();
      expect(logSpy).toHaveBeenCalled();
      const asked = calls.mock.calls.map(([where]) => where);
      expect(asked).toContain(repo);
      expect(asked).not.toContain(plain);
      expect(asked).not.toContain(path.join(dir, "gone"));

      // Closing mid-loop triggers `if (this.closed) return;` inside the repo loop.
      calls.mockImplementationOnce(async () => {
        void hub.close();
        return [];
      });
      await (hub as unknown as { dropOldOrphans(): Promise<void> }).dropOldOrphans();
    } finally {
      if (origImpl) calls.mockImplementation(origImpl);
      logSpy.mockRestore();
    }

    const repo2 = path.join(tempDir(), "repo");
    initGitRepo(repo2, { ".gitignore": ".env.local\n*.dump\n" });
    writeFileSync(path.join(repo2, ".env.local"), "CLE=secret\n");
    const each = Math.floor(MAX_KEPT_IGNORED_TOTAL / 2.5);
    for (const name of ["a.dump", "b.dump", "c.dump"]) {
      const fd = openSync(path.join(repo2, name), "w");
      ftruncateSync(fd, each);
      closeSync(fd);
    }
    const tree = await saveCheckpoint(repo2, "refs/moonagentic/t/archive", true);
    expect(git(repo2, "ls-tree", "--name-only", tree).split("\n")).toEqual([
      ".env.local",
      ".gitignore",
      "a.dump",
      "b.dump",
    ]);
  }, 60_000);
});
