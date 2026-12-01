import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { ServerMessage } from "@moonagentic/protocol";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { Agents } from "../src/agents.ts";
import { ATTACHMENTS_PATH, createHttpServer } from "../src/http.ts";
import { type Client, Hub } from "../src/hub.ts";
import {
  COMPUTER_ACTOR,
  type LockStorage,
  MAX_TRIES,
  ProjectLocks,
  TRIES_WINDOW_MS,
} from "../src/locks.ts";
import { Store } from "../src/store.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function memory(): LockStorage & { settings: Map<string, unknown> } {
  const settings = new Map<string, unknown>();
  return {
    settings,
    getSetting: <T>(key: string, fallback: T) =>
      settings.has(key) ? (settings.get(key) as T) : fallback,
    setSetting: (key, value) => void settings.set(key, value),
  };
}

describe("project locks", () => {
  it("needs a code of 6 digits, set before any project is locked", () => {
    const locks = new ProjectLocks(memory());
    expect(() => locks.lock("p1")).toThrow(/code/);
    expect(() => locks.setPin("12345")).toThrow(/6 chiffres/);
    expect(() => locks.setPin("12345a")).toThrow(/6 chiffres/);
    locks.setPin("123456");
    expect(locks.hasPin()).toBe(true);
    locks.lock("p1");
    expect(locks.isLocked("p1")).toBe(true);
    expect(locks.any()).toBe(true);
  });

  it("keeps a hash of the code, never the code itself", () => {
    const storage = memory();
    new ProjectLocks(storage).setPin("482913");
    expect(JSON.stringify([...storage.settings])).not.toContain("482913");
  });

  it("changes the code only with the current one", () => {
    const locks = new ProjectLocks(memory());
    locks.setPin("111111");
    expect(() => locks.setPin("222222")).toThrow(/actuel/);
    expect(() => locks.setPin("222222", "333333")).toThrow(/actuel/);
    locks.setPin("222222", "111111");
    locks.lock("p1");
    expect(() => locks.unlock("p1", "111111")).toThrow(/incorrect/);
    locks.unlock("p1", "222222");
    expect(locks.isLocked("p1")).toBe(false);
  });

  it("remembers what is locked when the server starts again", () => {
    const storage = memory();
    const first = new ProjectLocks(storage);
    first.setPin("123456");
    first.lock("p2");
    first.lock("p1");
    const again = new ProjectLocks(storage);
    expect(again.lockedProjects()).toEqual(["p1", "p2"]);
    again.forget("p1");
    expect(new ProjectLocks(storage).lockedProjects()).toEqual(["p2"]);
  });

  it("locks every project when the saved list cannot be read, rather than opening them", () => {
    const storage = memory();
    const first = new ProjectLocks(storage);
    first.setPin("482913");
    first.lock("p1");
    const everyProject = () => ["p1", "p2", "p3"];
    for (const damaged of [{ p1: true }, "p1", null, ["p1", 42]]) {
      storage.settings.set("lock.projects", damaged);
      const locks = new ProjectLocks(storage, undefined, everyProject);
      expect(locks.lockedProjects()).toEqual(["p1", "p2", "p3"]);
      expect(() => locks.unlock("p2", "000000")).toThrow(/Code incorrect/);
    }
    // The code opens each one again, and what is saved from there is a sound list.
    const locks = new ProjectLocks(storage, undefined, everyProject);
    locks.unlock("p2", "482913");
    expect(storage.settings.get("lock.projects")).toEqual(["p1", "p3"]);
    expect(new ProjectLocks(storage, undefined, everyProject).lockedProjects()).toEqual([
      "p1",
      "p3",
    ]);
  });

  it("locks nothing on a list it cannot read when no code is set: nothing could open it", () => {
    const storage = memory();
    storage.settings.set("lock.projects", { p1: true });
    const locks = new ProjectLocks(storage, undefined, () => ["p1", "p2"]);
    expect(locks.any()).toBe(false);
  });

  it("refuses every code for a while after too many wrong ones", () => {
    let now = 1_000_000;
    const locks = new ProjectLocks(memory(), () => now);
    locks.setPin("123456");
    locks.lock("p1");
    for (let i = 0; i < MAX_TRIES; i++) {
      expect(() => locks.unlock("p1", "000000")).toThrow(/incorrect/);
    }
    // The right code too, so that guessing gets nowhere.
    expect(() => locks.unlock("p1", "123456")).toThrow(/Réessaie dans 5 min/);
    now += TRIES_WINDOW_MS - 60_000;
    expect(() => locks.unlock("p1", "123456")).toThrow(/Réessaie dans 1 min/);
    now += 60_000;
    locks.unlock("p1", "123456");
    expect(locks.isLocked("p1")).toBe(false);
  });

  it("keeps counting the wrong codes when the server starts again", () => {
    const storage = memory();
    const now = () => 1_000_000;
    const first = new ProjectLocks(storage, now);
    first.setPin("123456");
    first.lock("p1");
    for (let i = 0; i < MAX_TRIES; i++) expect(() => first.unlock("p1", "000000")).toThrow();
    const again = new ProjectLocks(storage, now);
    expect(() => again.unlock("p1", "123456")).toThrow(/Réessaie/);
  });

  it("counts again from zero after the right code", () => {
    const locks = new ProjectLocks(memory());
    locks.setPin("123456");
    locks.lock("p1");
    for (let i = 0; i < MAX_TRIES - 1; i++) expect(() => locks.unlock("p1", "000000")).toThrow();
    locks.unlock("p1", "123456");
    locks.lock("p1");
    for (let i = 0; i < MAX_TRIES - 1; i++) expect(() => locks.unlock("p1", "000000")).toThrow();
    locks.unlock("p1", "123456");
  });

  it("isolates failed PIN attempts per device and supports legacy failure arrays", () => {
    const storage = memory();
    const now = () => 1_000_000;
    const locks = new ProjectLocks(storage, now);
    locks.setPin("123456");
    locks.lock("p1");
    for (let i = 0; i < MAX_TRIES; i++) {
      expect(() => locks.unlock("p1", "000000", "phone-1")).toThrow(/incorrect/);
    }
    // phone-1 is rate-limited, but another phone and the computer are unaffected.
    expect(() => locks.unlock("p1", "123456", "phone-1")).toThrow(/Réessaie/);
    locks.unlock("p1", "123456", "phone-2");
    expect(locks.isLocked("p1")).toBe(false);
    locks.lock("p1");
    locks.unlock("p1", "123456", COMPUTER_ACTOR);
    expect(locks.isLocked("p1")).toBe(false);

    // Legacy array persisted by an older server version migrates into the computer bucket.
    const legacy = memory();
    legacy.setSetting("lock.failures", [1_000_000, 1_000_001, 1_000_002, 1_000_003, 1_000_004]);
    const migrated = new ProjectLocks(legacy, () => 1_000_010);
    migrated.setPin("123456");
    migrated.lock("p1");
    expect(() => migrated.unlock("p1", "123456", COMPUTER_ACTOR)).toThrow(/Réessaie/);
    migrated.unlock("p1", "123456", "phone-2");
    expect(migrated.isLocked("p1")).toBe(false);
  });

  it("resets the PIN, unlocks all projects, and clears failure buckets", () => {
    const storage = memory();
    const locks = new ProjectLocks(storage, () => 1_000_000);
    locks.setPin("123456");
    locks.lock("p1");
    locks.lock("p2");
    for (let i = 0; i < MAX_TRIES; i++) {
      expect(() => locks.unlock("p1", "000000", "phone-1")).toThrow();
    }
    locks.reset();
    expect(locks.hasPin()).toBe(false);
    expect(locks.any()).toBe(false);
    expect(locks.lockedProjects()).toEqual([]);
    const reloaded = new ProjectLocks(storage, () => 1_000_000);
    expect(reloaded.hasPin()).toBe(false);
    expect(reloaded.any()).toBe(false);
  });
});

class TestClient implements Client {
  readonly deviceId?: string;
  openThreadIds?: Set<string>;
  readonly messages: ServerMessage[] = [];
  constructor(deviceId?: string) {
    if (deviceId) this.deviceId = deviceId;
  }
  send(message: ServerMessage): void {
    this.messages.push(message);
  }
  last<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage, { type: T }> {
    const found = this.messages.findLast((m) => m.type === type);
    if (!found) throw new Error(`no ${type}`);
    return found as Extract<ServerMessage, { type: T }>;
  }
}

function setup() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-lock-"));
  mkdirSync(path.join(dir, ".home"));
  mkdirSync(path.join(dir, "secret"));
  mkdirSync(path.join(dir, "open"));
  const store = new Store(path.join(dir, "state.sqlite"));
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(dir, ".worktrees"),
    homeDir: path.join(dir, ".home"),
  });
  const client = new TestClient();
  hub.connect(client);
  cleanups.push(async () => {
    await hub.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const secret = hub.createProject("secret", path.join(dir, "secret"));
  const open = hub.createProject("open", path.join(dir, "open"));
  const thread = (projectId: string, text: string) =>
    hub.createThread({ projectId, agentId: "demo", permissionMode: "full", text });
  return { dir, store, hub, client, secret, open, thread };
}

describe("a locked project on the wire", () => {
  it("leaves its threads and timelines out of everything sent", async () => {
    const { hub, client, secret, open, thread } = setup();
    const hidden = thread(secret, "plan secret");
    const shown = thread(open, "plan public");
    await hub.handle(client, { type: "lock.setPin", requestId: "r1", pin: "123456" });
    expect(client.last("snapshot").snapshot.lockPin).toBe(true);
    await hub.handle(client, { type: "lock.project", requestId: "r2", projectId: secret });
    expect(client.last("done")).toEqual({ type: "done", requestId: "r2" });

    const { snapshot } = client.last("snapshot");
    expect(snapshot.threads.map((t) => t.id)).toEqual([shown]);
    expect(snapshot.projects.find((p) => p.id === secret)).toMatchObject({ locked: true });
    expect(snapshot.projects.find((p) => p.id === open)?.locked).toBeUndefined();

    // News of the locked thread does not get out, even when its agent keeps working.
    const from = client.messages.length;
    await hub.whenIdle(shown);
    await hub.handle(client, { type: "thread.send", threadId: shown, text: "encore" });
    hub.createThread({ projectId: secret, agentId: "demo", permissionMode: "full", text: "x" });
    await new Promise((r) => setTimeout(r, 300));
    const leaked = client.messages
      .slice(from)
      .filter(
        (m) =>
          ("threadId" in m && m.threadId === hidden) ||
          (m.type === "thread" && m.thread.projectId === secret),
      );
    expect(leaked).toEqual([]);

    // Neither do the answers asked for it.
    const before = client.messages.length;
    await hub.handle(client, { type: "thread.open", threadId: hidden });
    expect(client.messages.slice(before)).toEqual([]);
    await expect(
      hub.handle(client, { type: "thread.page", requestId: "p1", threadId: hidden, before: 1 }),
    ).rejects.toThrow(/verrouillé/);
  });

  it("leaves its messages out of the activity map", async () => {
    const { hub, client, secret, open, thread } = setup();
    const hidden = thread(secret, "secret");
    const shown = thread(open, "public");
    await hub.whenIdle(hidden);
    await hub.whenIdle(shown);
    const total = async (requestId: string) => {
      await hub.handle(client, { type: "activity", requestId, tzOffset: 0, days: 2 });
      return client.last("activity").days.reduce((n, d) => n + d.count, 0);
    };
    const all = await total("a1");
    await hub.handle(client, { type: "lock.setPin", requestId: "r1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "r2", projectId: secret });
    const left = await total("a2");
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(all);
  });

  it("gives /log nothing of a locked project's thread, and the ids of an open one", async () => {
    const { hub, client, secret, open, thread } = setup();
    const hidden = thread(secret, "plan secret");
    const shown = hub.createThread({
      projectId: open,
      agentId: "demo",
      permissionMode: "full",
      text: "plan public",
      openedBy: "coordo-1",
    });
    await hub.handle(client, { type: "lock.setPin", requestId: "r1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "r2", projectId: secret });
    expect(hub.journalOf(hidden)).toBeUndefined();
    expect(hub.journalOf("unknown")).toBeUndefined();
    expect(hub.journalOf(shown)?.ids).toEqual([shown, "coordo-1"]);
  });

  it("filters search hits", async () => {
    const { hub, client, secret, thread } = setup();
    const hidden = thread(secret, "mot introuvable ailleurs");
    await new Promise((r) => setTimeout(r, 300));
    await hub.handle(client, { type: "search", requestId: "s1", query: "introuvable" });
    expect(client.last("searched").hits.some((h) => h.threadId === hidden)).toBe(true);

    await hub.handle(client, { type: "lock.setPin", requestId: "r1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "r2", projectId: secret });
    await hub.handle(client, { type: "search", requestId: "s2", query: "introuvable" });
    expect(client.last("searched").hits).toEqual([]);
  });

  it("keeps a conversation hidden once it moved into a project locked afterwards", async () => {
    const { dir, hub, client, secret, open } = setup();
    mkdirSync(path.join(dir, "Discussions"));
    const discussions = hub.createProject("Discussions", path.join(dir, "Discussions"));
    const moved = hub.createThread({
      projectId: discussions,
      agentId: "demo",
      permissionMode: "full",
      text: "mot introuvable ailleurs",
    });
    await hub.whenIdle(moved);
    // Another project is locked already: the thread is looked at while still in Discussions.
    await hub.handle(client, { type: "lock.setPin", requestId: "r1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "r2", projectId: secret });
    await hub.handle(client, { type: "thread.open", threadId: moved });
    expect(client.last("items").threadId).toBe(moved);

    await hub.handle(client, { type: "thread.move", threadId: moved, projectId: open });
    await hub.handle(client, { type: "lock.project", requestId: "r3", projectId: open });

    // What its images are served by.
    expect(hub.lockedThread(moved)).toBe(true);
    const before = client.messages.length;
    await hub.handle(client, { type: "thread.open", threadId: moved });
    expect(client.messages.slice(before)).toEqual([]);
    await expect(
      hub.handle(client, { type: "thread.send", threadId: moved, text: "encore" }),
    ).rejects.toThrow(/verrouillé/);
    await hub.handle(client, { type: "search", requestId: "s1", query: "introuvable" });
    expect(client.last("searched").hits).toEqual([]);

    // Its agent goes on working: nothing of it reaches a window that had it open, neither
    // its timeline nor what it asks to be allowed.
    const from = client.messages.length;
    hub.setPermissionMode(moved, "supervised");
    hub.send(moved, "/autorisations");
    await expect
      .poll(() => hub.snapshot().requests.map((r) => r.threadId), { timeout: 10_000 })
      .toContain(moved);
    const news = client.messages.slice(from);
    expect(news.filter((m) => "threadId" in m && m.threadId === moved)).toEqual([]);
    expect(news.flatMap((m) => (m.type === "requests" ? m.requests : []))).toEqual([]);
    const later = new TestClient();
    hub.connect(later);
    expect(later.last("snapshot").snapshot.requests).toEqual([]);

    // The code opens it again, like the rest of its project.
    await hub.handle(client, {
      type: "lock.unlock",
      requestId: "r4",
      projectId: open,
      pin: "123456",
    });
    const opening = client.messages.length;
    await hub.handle(client, { type: "thread.open", threadId: moved });
    expect(client.messages.slice(opening)).toContainEqual(
      expect.objectContaining({ threadId: moved }),
    );
    await hub.cancel(moved);
    await hub.whenIdle(moved);
  });

  it("shows it all again once the code is given, to every window", async () => {
    const { hub, client, secret, thread } = setup();
    const hidden = thread(secret, "bonjour");
    const other = new TestClient();
    hub.connect(other);
    await hub.handle(client, { type: "lock.setPin", requestId: "r1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "r2", projectId: secret });
    expect(other.last("snapshot").snapshot.threads).toEqual([]);

    await expect(
      hub.handle(client, {
        type: "lock.unlock",
        requestId: "r3",
        projectId: secret,
        pin: "999999",
      }),
    ).rejects.toThrow(/incorrect/);
    expect(other.last("snapshot").snapshot.threads).toEqual([]);
    await hub.handle(client, {
      type: "lock.unlock",
      requestId: "r4",
      projectId: secret,
      pin: "123456",
    });
    expect(other.last("snapshot").snapshot.threads.map((t) => t.id)).toEqual([hidden]);
    await hub.handle(client, { type: "thread.open", threadId: hidden });
  });

  it("checks the code for a device locked as a whole, and changes nothing", async () => {
    const { hub, client, secret } = setup();
    await expect(
      hub.handle(client, { type: "lock.check", requestId: "k0", pin: "123456" }),
    ).rejects.toThrow(/Aucun code/);
    await hub.handle(client, { type: "lock.setPin", requestId: "k1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "k2", projectId: secret });
    await expect(
      hub.handle(client, { type: "lock.check", requestId: "k3", pin: "000000" }),
    ).rejects.toThrow(/incorrect/);
    await hub.handle(client, { type: "lock.check", requestId: "k4", pin: "123456" });
    expect(client.last("done").requestId).toBe("k4");
    // The right code opens the screen only: the project stays locked.
    expect(hub.locks.isLocked(secret)).toBe(true);
  });

  it("forgets the lock of a project removed", async () => {
    const { hub, client, secret } = setup();
    await hub.handle(client, { type: "lock.setPin", requestId: "r1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "r2", projectId: secret });
    await hub.handle(client, {
      type: "lock.unlock",
      requestId: "r3",
      projectId: secret,
      pin: "123456",
    });
    await hub.handle(client, { type: "lock.project", requestId: "r4", projectId: secret });
    expect(hub.locks.isLocked(secret)).toBe(true);
    // Removing it needs the code first, like anything else done to it.
    await expect(
      hub.handle(client, { type: "project.remove", requestId: "r5", projectId: secret }),
    ).rejects.toThrow(/verrouillé/);
  });

  it("reserves lock PIN/reset to the computer while letting paired devices manage custom agents and MCP", async () => {
    const { hub, client, secret, open, thread } = setup();
    const phone = new TestClient("phone-1");
    hub.connect(phone);
    expect(client.last("snapshot").snapshot.pairedDevice).toBeUndefined();
    expect(phone.last("snapshot").snapshot.pairedDevice).toBe(true);

    // Paired devices cannot set the initial PIN, change it, or reset it.
    await expect(
      hub.handle(phone, { type: "lock.setPin", requestId: "p1", pin: "123456" }),
    ).rejects.toThrow(/Seul l'ordinateur/);
    await expect(hub.handle(phone, { type: "lock.reset", requestId: "p2" })).rejects.toThrow(
      /Seul l'ordinateur/,
    );

    // Paired devices can still manage custom agents and MCP servers as before.
    await hub.handle(phone, {
      type: "agent.addCustom",
      requestId: "p3",
      agent: { name: "custom-phone", command: "node", args: ["-e", "1"] },
    });
    const customId = phone.last("created").id;
    await hub.handle(phone, { type: "agent.removeCustom", agentId: customId });
    await hub.handle(phone, {
      type: "mcp.add",
      requestId: "p4",
      server: {
        name: "phone-mcp",
        transport: { type: "stdio", command: "node", args: ["-e", "1"], env: [] },
      },
    });
    const mcpId = phone.last("created").id;
    await hub.handle(phone, { type: "mcp.setEnabled", id: mcpId, enabled: false });
    await hub.handle(phone, {
      type: "mcp.setScope",
      id: mcpId,
      projectIds: [open],
      allRoles: false,
    });
    await hub.handle(phone, { type: "mcp.remove", id: mcpId });

    // The computer sets the PIN, locks a project; failed phone tries do not block the computer.
    const hidden = thread(secret, "secret-fil");
    await hub.handle(client, { type: "lock.setPin", requestId: "c1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "c2", projectId: secret });
    for (let i = 0; i < MAX_TRIES; i++) {
      await expect(
        hub.handle(phone, {
          type: "lock.unlock",
          requestId: `bad-${i}`,
          projectId: secret,
          pin: "000000",
        }),
      ).rejects.toThrow(/incorrect/);
    }
    await expect(
      hub.handle(phone, {
        type: "lock.unlock",
        requestId: "blocked",
        projectId: secret,
        pin: "123456",
      }),
    ).rejects.toThrow(/Réessaie/);

    // The computer can reset the PIN and unlock all projects cleanly.
    await hub.handle(client, { type: "lock.reset", requestId: "c3" });
    expect(client.last("snapshot").snapshot.lockPin).toBeUndefined();
    expect(client.last("snapshot").snapshot.pairedDevice).toBeUndefined();
    expect(phone.last("snapshot").snapshot.pairedDevice).toBe(true);
    expect(client.last("snapshot").snapshot.threads.map((t) => t.id)).toContain(hidden);
    expect(phone.last("snapshot").snapshot.threads.map((t) => t.id)).toContain(hidden);

    // Locking open still works only after computer sets a new PIN.
    await expect(
      hub.handle(client, { type: "lock.project", requestId: "c4", projectId: open }),
    ).rejects.toThrow(/code/);
  });

  it("blocks /lock bypasses via overlapping paths, symlinks, shared git repos, and dataDir", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-lock-paths-"));
    const dataDir = path.join(dir, "moon-data");
    const projectsRoot = path.join(dir, "projects");
    const repoDir = path.join(projectsRoot, "secret-repo");
    const subDir = path.join(repoDir, "packages", "app");
    const wtDir = path.join(projectsRoot, "secret-wt");
    const safeDir = path.join(projectsRoot, "safe");
    mkdirSync(path.join(dataDir, "worktrees"), { recursive: true });
    mkdirSync(subDir, { recursive: true });
    mkdirSync(safeDir, { recursive: true });
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, stdio: "ignore", windowsHide: true });
    git(repoDir, "init", "-b", "main");
    git(repoDir, "config", "user.name", "Test");
    git(repoDir, "config", "user.email", "test@example.com");
    writeFileSync(path.join(repoDir, "README.md"), "secret\n");
    git(repoDir, "add", ".");
    git(repoDir, "commit", "-m", "init");
    git(repoDir, "worktree", "add", "-b", "side", wtDir);

    const store = new Store(path.join(dataDir, "state.sqlite"));
    const hub = new Hub(store, new Agents({ demo: true }), {
      dataDir,
      worktreesDir: path.join(dataDir, "worktrees"),
      homeDir: path.join(dir, ".home"),
    });
    const client = new TestClient();
    hub.connect(client);
    cleanups.push(async () => {
      await hub.close();
      store.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });

    // MoonAgentic's own dataDir, its parent, and its subdirectories can never be added as projects.
    expect(() => hub.createProject("data", dataDir)).toThrow(/données internes/);
    expect(() => hub.createProject("parent", dir)).toThrow(/données internes/);
    expect(() => hub.createProject("wt", path.join(dataDir, "worktrees"))).toThrow(
      /données internes|appartient à MoonAgentic/,
    );

    const secretId = hub.createProject("secret-repo", repoDir);
    await hub.handle(client, { type: "lock.setPin", requestId: "l1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "l2", projectId: secretId });

    // Re-adding the locked folder, its parent, a subfolder, a symlink, or another git worktree fails.
    expect(() => hub.createProject("same", repoDir)).toThrow(/verrouillé/);
    expect(() => hub.createProject("sub", subDir)).toThrow(/verrouillé/);
    expect(() => hub.createProject("parent", projectsRoot)).toThrow(/verrouillé/);
    expect(() => hub.createProject("other-wt", wtDir)).toThrow(/dépôt git.*verrouillé/);
    if (process.platform !== "win32") {
      const link = path.join(projectsRoot, "alias");
      symlinkSync(repoDir, link);
      expect(() => hub.createProject("alias", link)).toThrow(/verrouillé/);
    }

    // Unrelated sibling folders remain allowed.
    expect(hub.createProject("safe", safeDir)).toBeTruthy();

    // After unlocking, subfolder can be opened normally.
    await hub.handle(client, {
      type: "lock.unlock",
      requestId: "l3",
      projectId: secretId,
      pin: "123456",
    });
    expect(hub.createProject("sub", subDir)).toBeTruthy();
  });

  it("locks with a project every project whose folder holds it or sits in it, and opens them together", async () => {
    const { dir, hub, client, secret, open } = setup();
    const locked = () =>
      hub
        .snapshot()
        .projects.filter((p) => p.locked)
        .map((p) => p.id)
        .sort();
    await hub.handle(client, { type: "lock.setPin", requestId: "p", pin: "123456" });
    // Side by side, the two folders share nothing: `open` stays open.
    await hub.handle(client, { type: "lock.project", requestId: "l1", projectId: secret });
    expect(locked()).toEqual([secret]);
    await hub.handle(client, {
      type: "lock.unlock",
      requestId: "u1",
      projectId: secret,
      pin: "123456",
    });

    // A project made of the folder that holds `secret` would list its files: it is locked with it,
    // and so is `open`, which sits in that folder too.
    const whole = hub.createProject("tout", dir);
    await hub.handle(client, { type: "lock.project", requestId: "l2", projectId: secret });
    expect(locked()).toEqual([secret, whole, open].sort());
    await expect(
      hub.handle(client, {
        type: "files.search",
        requestId: "f",
        projectId: whole,
        query: "secret",
        limit: 20,
      }),
    ).rejects.toThrow(/verrouillé/);
    await hub.handle(client, {
      type: "lock.unlock",
      requestId: "u2",
      projectId: secret,
      pin: "123456",
    });
    expect(locked()).toEqual([]);
  });

  it("holds back what a request asked just before the lock would tell of the project", async () => {
    const { dir, hub, client, secret } = setup();
    writeFileSync(path.join(dir, "secret", "AGENTS.md"), "# règles SECRET-7f3a\n");
    writeFileSync(path.join(dir, "secret", "SECRET-7f3a-plan.txt"), "x\n");
    await hub.handle(client, { type: "lock.setPin", requestId: "pin", pin: "123456" });
    const phone = new TestClient("phone");
    hub.connect(phone);
    // The phone asks; before the server has read the folder, the computer locks the project.
    const asked = [
      hub.handle(phone, { type: "project.setup", requestId: "s", projectId: secret }),
      hub.handle(phone, {
        type: "files.search",
        requestId: "f",
        projectId: secret,
        query: "plan",
        limit: 20,
      }),
    ];
    await hub.handle(client, { type: "lock.project", requestId: "lock", projectId: secret });
    const lockedAt = phone.messages.findLastIndex((m) => m.type === "snapshot");
    const outcomes = await Promise.allSettled(asked);
    const after = phone.messages.slice(lockedAt + 1);
    expect(after.map((m) => m.type)).toEqual([]);
    expect(JSON.stringify(after)).not.toContain("SECRET-7f3a");
    // Each request ends, with the lock's words and nothing of the project.
    expect(outcomes.map((o) => o.status === "rejected" && (o.reason as Error).message)).toEqual([
      "Ce projet est verrouillé : saisis le code pour l'ouvrir.",
      "Ce projet est verrouillé : saisis le code pour l'ouvrir.",
    ]);
    // Opened again, the same questions are answered.
    await hub.handle(client, {
      type: "lock.unlock",
      requestId: "u",
      projectId: secret,
      pin: "123456",
    });
    await hub.handle(phone, { type: "project.setup", requestId: "s2", projectId: secret });
    expect(phone.last("projectSetup").requestId).toBe("s2");
  });

  it("serves a thread's images only by the thread's exact id: another spelling names no thread", async () => {
    const { dir, hub, client, secret, thread } = setup();
    const hidden = thread(secret, "plan secret");
    await hub.whenIdle(hidden);
    const server = createHttpServer({ hub, token: "jeton" });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.unshift(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const image = hub.attachments.add(png, "secret.png");
    await hub.handle(client, {
      type: "thread.send",
      threadId: hidden,
      text: "image",
      attachments: [image.id],
    });
    await hub.whenIdle(hidden);
    const get = async (threadId: string) => {
      const reply = await fetch(`${origin}${ATTACHMENTS_PATH}/${threadId}/${image.id}`, {
        headers: { authorization: "Bearer jeton" },
      });
      await reply.arrayBuffer();
      return reply.status;
    };
    // macOS and Windows find a folder by its name in any case; here a link of the other
    // spelling stands for that.
    const upper = hidden.toUpperCase();
    expect(upper).not.toBe(hidden);
    const folder = path.join(dir, "attachments");
    if (!existsSync(path.join(folder, upper))) {
      symlinkSync(path.join(folder, hidden), path.join(folder, upper));
    }
    expect(await get(hidden)).toBe(200);
    expect(await get(upper)).toBe(404);
    await hub.handle(client, { type: "lock.setPin", requestId: "pin", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "lock", projectId: secret });
    expect(await get(hidden)).toBe(404);
    expect(await get(upper)).toBe(404);
  });

  it("leaves Hermes's actions in a locked project out of its status, as it is renamed", async () => {
    const { hub, client, secret } = setup();
    await hub.handle(client, { type: "lock.setPin", requestId: "pin", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "lock", projectId: secret });
    const status = hub.hermes.status();
    const log = [
      { what: "Message au fil · Offre", project: "secret", projectId: secret, at: 2 },
      { what: "Message au fil · Prix", project: "nom d'avant", at: 1 },
      { what: "Message au coordinateur", project: "open", at: 0 },
    ];
    const shown = (hub as unknown as { shown: (m: ServerMessage) => ServerMessage | null }).shown({
      type: "hermes",
      hermes: { ...status, log },
    });
    expect(shown?.type === "hermes" && shown.hermes.log).toEqual([log[2]]);
  });

  it("allows unrelated projects and discussionsProject() inside a git-versioned home directory", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-lock-home-git-"));
    const homeDir = path.join(dir, "home");
    const dataDir = path.join(dir, "moon-data");
    const notesDir = path.join(homeDir, "notes");
    const otherDir = path.join(homeDir, "other");
    mkdirSync(path.join(dataDir, "worktrees"), { recursive: true });
    mkdirSync(notesDir, { recursive: true });
    mkdirSync(otherDir, { recursive: true });
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, stdio: "ignore", windowsHide: true });
    // Home directory itself is a git repo (e.g. dotfiles), while projects inside it are plain folders.
    git(homeDir, "init", "-b", "main");
    git(homeDir, "config", "user.name", "Test");
    git(homeDir, "config", "user.email", "test@example.com");
    writeFileSync(path.join(homeDir, ".profile"), "export FOO=1\n");
    git(homeDir, "add", ".profile");
    git(homeDir, "commit", "-m", "dotfiles");

    const store = new Store(path.join(dataDir, "state.sqlite"));
    const hub = new Hub(store, new Agents({ demo: true }), {
      dataDir,
      worktreesDir: path.join(dataDir, "worktrees"),
      homeDir,
    });
    const client = new TestClient();
    hub.connect(client);
    cleanups.push(async () => {
      await hub.close();
      store.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });

    const notesId = hub.createProject("notes", notesDir);
    await hub.handle(client, { type: "lock.setPin", requestId: "h1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "h2", projectId: notesId });

    // Locking `notes` must still block its parent (`homeDir`) and subfolders, but allow siblings and Discussions.
    expect(() => hub.createProject("home", homeDir)).toThrow(/verrouillé/);
    expect(hub.createProject("other", otherDir)).toBeTruthy();
    expect(hub.discussionsProject()).toBeTruthy();
  });

  it("blocks MCP mutations that explicitly target a locked project while allowing global and open-only MCP servers", async () => {
    const { hub, client, secret, open } = setup();
    const stdio = { type: "stdio" as const, command: "node", args: [], env: [] };
    // Register one global server, one scoped to `open`, and one scoped to `secret` before locking.
    await hub.handle(client, {
      type: "mcp.add",
      requestId: "m1",
      server: { name: "global-srv", transport: stdio },
    });
    const globalId = client.last("created").id;
    await hub.handle(client, {
      type: "mcp.add",
      requestId: "m2",
      server: { name: "open-srv", transport: stdio, projectIds: [open] },
    });
    const openId = client.last("created").id;
    await hub.handle(client, {
      type: "mcp.add",
      requestId: "m2s",
      server: { name: "secret-srv", transport: stdio, projectIds: [secret] },
    });
    const secretSrvId = client.last("created").id;

    await hub.handle(client, { type: "lock.setPin", requestId: "l1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "l2", projectId: secret });

    // Explicitly targeting a locked project in projectIds is refused.
    await expect(
      hub.handle(client, {
        type: "mcp.add",
        requestId: "m4",
        server: { name: "s2", transport: stdio, projectIds: [secret] },
      }),
    ).rejects.toThrow(/verrouillé/);
    await expect(
      hub.handle(client, {
        type: "mcp.setScope",
        id: openId,
        projectIds: [open, secret],
        allRoles: false,
      }),
    ).rejects.toThrow(/verrouillé/);
    await expect(
      hub.handle(client, { type: "mcp.setEnabled", id: secretSrvId, enabled: false }),
    ).rejects.toThrow(/verrouillé/);
    await expect(
      hub.handle(client, {
        type: "mcp.setScope",
        id: secretSrvId,
        projectIds: [open],
        allRoles: false,
      }),
    ).rejects.toThrow(/verrouillé/);
    await expect(hub.handle(client, { type: "mcp.remove", id: secretSrvId })).rejects.toThrow(
      /verrouillé/,
    );

    // Global and open-project MCP operations remain allowed while another project is locked.
    await hub.handle(client, {
      type: "mcp.add",
      requestId: "m3",
      server: { name: "g2", transport: stdio },
    });
    await hub.handle(client, { type: "mcp.setEnabled", id: globalId, enabled: false });
    await hub.handle(client, {
      type: "mcp.setScope",
      id: openId,
      projectIds: null,
      allRoles: false,
    });
    await hub.handle(client, { type: "mcp.setEnabled", id: openId, enabled: false });
    await hub.handle(client, { type: "mcp.remove", id: globalId });
    await hub.handle(client, { type: "mcp.remove", id: openId });
  });

  // Neon's reviews of PR #192 and #193: a locked project neither loses nor gains a server,
  // and its own servers are out of reach, whatever the steps taken to get there.
  describe("an MCP server's projects while one is locked", () => {
    const stdio = { type: "stdio" as const, command: "node", args: [], env: [] };
    const ready = async (scoped?: "secret" | "both") => {
      const ctx = setup();
      const { hub, client, secret, open } = ctx;
      const projectIds =
        scoped === "secret" ? [secret] : scoped === "both" ? [secret, open] : undefined;
      await hub.handle(client, {
        type: "mcp.add",
        requestId: "a",
        server: { name: "srv", transport: stdio, ...(projectIds ? { projectIds } : {}) },
      });
      const id = client.last("created").id;
      await hub.handle(client, { type: "lock.setPin", requestId: "l1", pin: "123456" });
      await hub.handle(client, { type: "lock.project", requestId: "l2", projectId: secret });
      const scope = (projectIds: string[] | null, exceptProjectIds?: string[], allRoles = false) =>
        hub.handle(client, {
          type: "mcp.setScope",
          id,
          projectIds,
          allRoles,
          ...(exceptProjectIds ? { exceptProjectIds } : {}),
        });
      const info = () => ctx.hub.catalog.mcpServerInfos().find((s) => s.id === id)!;
      return { ...ctx, id, scope, info };
    };

    it("cuts a global server from an open project, the locked one keeping it, then gives it back", async () => {
      const { scope, info, open } = await ready();
      await scope(null, [open]);
      expect(info().projectIds).toBeUndefined();
      expect(info().exceptProjectIds).toEqual([open]);
      await scope(null);
      expect(info().exceptProjectIds).toBeUndefined();
    });

    it("never takes a global server from the locked project", async () => {
      const { scope, secret, open } = await ready();
      await expect(scope([open])).rejects.toThrow(/verrouillé/);
      await expect(scope(null, [secret])).rejects.toThrow(/verrouillé/);
      await expect(scope([])).rejects.toThrow(/verrouillé/);
    });

    it("never hands the locked project's own server to another project", async () => {
      const { hub, client, id, scope, secret, open } = await ready("secret");
      await expect(scope([secret, open])).rejects.toThrow(/verrouillé/);
      await expect(scope(null)).rejects.toThrow(/verrouillé/);
      await expect(scope([secret], undefined, true)).rejects.toThrow(/verrouillé/);
      await expect(hub.handle(client, { type: "mcp.remove", id })).rejects.toThrow(/verrouillé/);
    });

    it("lets a shared server leave an open project, but not become global, so that it stays guarded", async () => {
      const { hub, client, id, scope, info, secret, open } = await ready("both");
      await expect(scope(null)).rejects.toThrow(/verrouillé/);
      await expect(scope(null, [open])).rejects.toThrow(/verrouillé/);
      await expect(scope([open])).rejects.toThrow(/verrouillé/);
      await scope([secret]);
      expect(info().projectIds).toEqual([secret]);
      await expect(hub.handle(client, { type: "mcp.remove", id })).rejects.toThrow(/verrouillé/);
    });
  });

  it("excludes locked projects in SQL search before LIMIT so visible hits are never crowded out", async () => {
    const { hub, store, client, secret, open } = setup();
    const now = Date.now();
    store.addThread({
      id: "t-open",
      projectId: open,
      title: "Public",
      agentId: "demo",
      status: "idle",
      permissionMode: "full",
      createdAt: now,
      updatedAt: now,
    });
    store.addThread({
      id: "t-secret",
      projectId: secret,
      title: "Secret",
      agentId: "demo",
      status: "idle",
      permissionMode: "full",
      createdAt: now + 1,
      updatedAt: now + 1,
    });
    store.putItem("t-open", {
      id: "u-open",
      kind: "user",
      text: "motclef commun visible",
      at: now,
    });
    // Write 35 newer matching messages in the secret project (> default LIMIT 30).
    for (let i = 0; i < 35; i++) {
      store.putItem("t-secret", {
        id: `u-sec-${i}`,
        kind: "user",
        text: `motclef commun cache ${i}`,
        at: now + 10 + i,
      });
    }
    await hub.handle(client, { type: "lock.setPin", requestId: "l1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "l2", projectId: secret });
    await hub.handle(client, { type: "search", requestId: "s1", query: "motclef" });
    expect(client.last("searched").hits.map((h) => h.threadId)).toEqual(["t-open"]);
  });

  it("hides and protects locked project branches on a shared git repository", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-lock-branches-"));
    const repo = path.join(dir, "repo");
    const secretSub = path.join(repo, "secret");
    const openSub = path.join(repo, "open");
    mkdirSync(secretSub, { recursive: true });
    mkdirSync(openSub, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repo, stdio: "ignore", windowsHide: true });
    git("init", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    writeFileSync(path.join(repo, "README.md"), "shared\n");
    git("add", ".");
    git("commit", "-m", "init");

    const store = new Store(path.join(dir, "state.sqlite"));
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
    });
    const client = new TestClient();
    hub.connect(client);
    cleanups.push(async () => {
      await hub.close();
      store.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });

    // Both projects exist in the same repo before locking.
    const secretId = hub.createProject("secret", secretSub);
    const openId = hub.createProject("open", openSub);
    const secretThread = hub.createThread({
      projectId: secretId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      title: "Titre Top Secret",
      text: "x",
    });
    await hub.whenIdle(secretThread);
    const secretBranch = store.getThread(secretThread)!.workspace!.branch;
    await hub.setArchived(secretThread, true);

    await hub.handle(client, { type: "lock.setPin", requestId: "l1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "l2", projectId: secretId });

    // Listing branches on `open` leaks neither the locked branch name nor its thread title.
    await hub.handle(client, { type: "project.branches", requestId: "b1", projectId: openId });
    const listed = client.last("projectBranches");
    expect(listed.branches.map((b) => b.name)).not.toContain(secretBranch);
    expect(JSON.stringify(listed)).not.toContain("Titre Top Secret");

    // Trying to delete the locked project's branch via `open` is refused and leaves git untouched.
    await hub.handle(client, {
      type: "project.deleteBranches",
      requestId: "b2",
      projectId: openId,
      branches: [secretBranch],
    });
    expect(client.last("branchesDeleted").deleted).toEqual([]);
    const refs = execFileSync("git", ["branch", "--list", secretBranch], {
      cwd: repo,
      encoding: "utf8",
      windowsHide: true,
    });
    expect(refs).toContain(secretBranch);
  });
});

describe("what the server keeps for every device", () => {
  it("keeps the defaults of a new thread, those not given staying as they were", async () => {
    const { hub, client } = setup();
    const other = new TestClient();
    hub.connect(other);
    expect(other.last("snapshot").snapshot.defaults).toBeUndefined();
    await hub.handle(client, { type: "defaults.set", permissionMode: "full" });
    expect(other.last("defaults").defaults).toEqual({ permissionMode: "full", isolated: true });
    await hub.handle(client, { type: "defaults.set", isolated: false });
    expect(other.last("defaults").defaults).toEqual({ permissionMode: "full", isolated: false });
    const later = new TestClient();
    hub.connect(later);
    expect(later.last("snapshot").snapshot.defaults).toEqual({
      permissionMode: "full",
      isolated: false,
    });
  });

  it("keeps the user's teams, and goes back to the suggested ones on null", async () => {
    const { hub, client } = setup();
    const other = new TestClient();
    hub.connect(other);
    const presets = [
      { id: "mine", label: "La mienne", roles: { lead: { agentId: "demo" }, reviewer: null } },
    ];
    await hub.handle(client, { type: "teamPresets.set", presets });
    expect(other.last("teamPresets").presets).toEqual(presets);
    const later = new TestClient();
    hub.connect(later);
    expect(later.last("snapshot").snapshot.teamPresets).toEqual(presets);
    await hub.handle(client, { type: "teamPresets.set", presets: null });
    expect(other.last("teamPresets").presets).toBeNull();
    hub.connect(later);
    expect(later.last("snapshot").snapshot.teamPresets).toBeUndefined();
  });
});

describe("a project's settings", () => {
  it("keeps its icon and tint for every window, and puts the folder back", async () => {
    const { hub, client, open } = setup();
    const other = new TestClient();
    hub.connect(other);
    await hub.handle(client, {
      type: "project.setLook",
      projectId: open,
      icon: "🚀",
      color: "mint",
    });
    expect(other.last("project").project).toMatchObject({ id: open, icon: "🚀", color: "mint" });
    other.messages.length = 0;
    hub.connect(other);
    expect(other.last("snapshot").snapshot.projects.find((p) => p.id === open)).toMatchObject({
      icon: "🚀",
      color: "mint",
    });
    await hub.handle(client, { type: "project.setLook", projectId: open, icon: null, color: null });
    const plain = other.last("project").project;
    expect(plain.icon).toBeUndefined();
    expect(plain.color).toBeUndefined();
  });

  it("writes its AGENTS.md from the app, but nothing of a locked project", async () => {
    const { dir, store, hub, client, secret, open } = setup();
    await hub.handle(client, {
      type: "project.saveRules",
      requestId: "w1",
      projectId: open,
      text: "Règles partagées",
    });
    expect(client.last("projectSetup")).toMatchObject({
      requestId: "w1",
      projectId: open,
      setup: { rules: { text: "Règles partagées", exists: true }, claude: "missing" },
    });
    await hub.handle(client, {
      type: "project.saveMemory",
      requestId: "m1",
      projectId: open,
      text: "- Utiliser pnpm test",
    });
    expect(client.last("projectSetup")).toMatchObject({
      requestId: "m1",
      projectId: open,
      setup: { memory: { text: "- Utiliser pnpm test" } },
    });
    await hub.handle(client, { type: "lock.setPin", requestId: "r1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "r2", projectId: secret });
    await expect(
      hub.handle(client, { type: "project.setup", requestId: "s1", projectId: secret }),
    ).rejects.toThrow(/verrouillé/);
    await expect(
      hub.handle(client, {
        type: "project.saveRules",
        requestId: "w2",
        projectId: secret,
        text: "Non",
      }),
    ).rejects.toThrow(/verrouillé/);
    await expect(
      hub.handle(client, {
        type: "project.saveMemory",
        requestId: "m2",
        projectId: secret,
        text: "Secret",
      }),
    ).rejects.toThrow(/verrouillé/);
    expect(existsSync(path.join(dir, "secret", "AGENTS.md"))).toBe(false);
    expect(store.getProjectMemory(secret).text).toBe("");
  });
});

describe("skill runs of a locked project", () => {
  const nodeScript = (dir: string, filename: string, lines: string[]) => {
    const script = path.join(dir, filename);
    writeFileSync(script, `${lines.join("\n")}\n`);
    return `"${process.execPath}" "${script}"`;
  };

  const waitFor = async (predicate: () => boolean, label: string, timeoutMs = 5_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`Timed out waiting for ${label}`);
  };

  const lockSecret = async (hub: Hub, client: TestClient, secret: string) => {
    await hub.handle(client, { type: "lock.setPin", requestId: "pin-1", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "lock-1", projectId: secret });
  };

  it("hides a locked project's runs and logs from skills.list, and shows them again after unlock", async () => {
    const { dir, hub, client, secret, open } = setup();
    await hub.handle(client, {
      type: "skills.run",
      requestId: "run-sec",
      runId: "secret-run",
      projectId: secret,
      command: nodeScript(dir, "secret-log.mjs", ["console.log('SECRET_SKILL_LOG_123');"]),
      confirmed: true,
    });
    await hub.handle(client, {
      type: "skills.run",
      requestId: "run-open",
      runId: "open-run",
      projectId: open,
      command: nodeScript(dir, "open-log.mjs", ["console.log('PUBLIC_SKILL_LOG_456');"]),
      confirmed: true,
    });
    await waitFor(
      () =>
        client.messages.some(
          (m) => m.type === "skillRun" && m.runId === "secret-run" && m.ended !== undefined,
        ) &&
        client.messages.some(
          (m) => m.type === "skillRun" && m.runId === "open-run" && m.ended !== undefined,
        ),
      "both skill runs to end",
    );

    await lockSecret(hub, client, secret);

    await hub.handle(client, { type: "skills.list", requestId: "s1" });
    const lockedReply = client.last("skills");
    const lockedRuns = lockedReply.runs ?? [];
    expect(lockedRuns.map((r) => r.runId)).toEqual(["open-run"]);
    expect(lockedRuns.some((r) => r.projectId === secret)).toBe(false);
    expect(JSON.stringify(lockedReply)).not.toContain("SECRET_SKILL_LOG_123");

    await hub.handle(client, {
      type: "lock.unlock",
      requestId: "unlock-1",
      projectId: secret,
      pin: "123456",
    });
    await hub.handle(client, { type: "skills.list", requestId: "s2" });
    const unlockedRuns = client.last("skills").runs ?? [];
    expect(unlockedRuns.map((r) => r.runId)).toEqual(["secret-run", "open-run"]);
    expect(unlockedRuns.find((r) => r.runId === "secret-run")?.output).toContain(
      "SECRET_SKILL_LOG_123",
    );
  });

  it("drops live skillRun broadcast frames while a project is locked", async () => {
    const { dir, hub, client, secret } = setup();
    const triggerFile = path.join(dir, "trigger.flag");
    const doneFile = path.join(dir, "done.flag");
    await hub.handle(client, {
      type: "skills.run",
      requestId: "run-live",
      runId: "live-secret",
      projectId: secret,
      command: nodeScript(dir, "live-secret.mjs", [
        "import { existsSync, writeFileSync } from 'node:fs';",
        `const trigger = ${JSON.stringify(triggerFile)};`,
        `const done = ${JSON.stringify(doneFile)};`,
        "console.log('READY');",
        "const timer = setInterval(() => {",
        "  if (existsSync(trigger)) {",
        "    clearInterval(timer);",
        "    console.log('LIVE_SECRET_LINE');",
        "    writeFileSync(done, 'ok');",
        "    process.exit(0);",
        "  }",
        "}, 20);",
      ]),
      confirmed: true,
    });
    await waitFor(
      () =>
        client.messages.some(
          (m) =>
            m.type === "skillRun" &&
            m.runId === "live-secret" &&
            (m.output?.includes("READY") ?? false),
        ),
      "live-secret READY output",
    );

    await lockSecret(hub, client, secret);
    const afterLock = client.messages.length;

    writeFileSync(triggerFile, "go");
    await waitFor(() => existsSync(doneFile), "live-secret process to finish");
    await new Promise((r) => setTimeout(r, 250));

    const afterMessages = client.messages.slice(afterLock);
    expect(afterMessages.filter((m) => m.type === "skillRun" && m.runId === "live-secret")).toEqual(
      [],
    );
    expect(JSON.stringify(afterMessages)).not.toContain("LIVE_SECRET_LINE");

    // Once unlocked, the completed run and its buffered output are visible again.
    await hub.handle(client, {
      type: "lock.unlock",
      requestId: "unlock-live",
      projectId: secret,
      pin: "123456",
    });
    await hub.handle(client, { type: "skills.list", requestId: "s-live" });
    const liveRun = (client.last("skills").runs ?? []).find((r) => r.runId === "live-secret");
    expect(liveRun?.output).toContain("LIVE_SECRET_LINE");
    expect(liveRun?.ended?.code).toBe(0);
  });

  it("refuses skills.runDismiss on a locked project's run while allowing open project runs", async () => {
    const { dir, hub, client, secret, open } = setup();
    await hub.handle(client, {
      type: "skills.run",
      requestId: "run-sec-end",
      runId: "secret-ended",
      projectId: secret,
      command: nodeScript(dir, "secret-ended.mjs", ["console.log('SECRET_ENDED_LOG');"]),
      confirmed: true,
    });
    await hub.handle(client, {
      type: "skills.run",
      requestId: "run-open-end",
      runId: "open-ended",
      projectId: open,
      command: nodeScript(dir, "open-ended.mjs", ["console.log('OPEN_ENDED_LOG');"]),
      confirmed: true,
    });
    await waitFor(
      () =>
        client.messages.some(
          (m) => m.type === "skillRun" && m.runId === "secret-ended" && m.ended !== undefined,
        ) &&
        client.messages.some(
          (m) => m.type === "skillRun" && m.runId === "open-ended" && m.ended !== undefined,
        ),
      "ended runs",
    );

    await lockSecret(hub, client, secret);
    const afterLock = client.messages.length;

    await expect(
      hub.handle(client, { type: "skills.runDismiss", runId: "secret-ended" }),
    ).rejects.toThrow(/verrouillé/);
    expect(
      client.messages
        .slice(afterLock)
        .filter((m) => m.type === "skillRun" && m.runId === "secret-ended" && m.dismissed === true),
    ).toEqual([]);

    // Open project runs remain dismissible while another project is locked.
    await hub.handle(client, { type: "skills.runDismiss", runId: "open-ended" });

    await hub.handle(client, {
      type: "lock.unlock",
      requestId: "unlock-dismiss",
      projectId: secret,
      pin: "123456",
    });
    await hub.handle(client, { type: "skills.list", requestId: "s-after-dismiss" });
    expect((client.last("skills").runs ?? []).map((r) => r.runId)).toEqual(["secret-ended"]);
  });

  it("refuses skills.runInput on a locked project's running command without PIN", async () => {
    const { dir, hub, client, secret } = setup();
    const stdinFile = path.join(dir, "stdin-received.txt");
    await hub.handle(client, {
      type: "skills.run",
      requestId: "run-input",
      runId: "secret-stdin",
      projectId: secret,
      command: nodeScript(dir, "secret-stdin.mjs", [
        "import { writeFileSync } from 'node:fs';",
        `const out = ${JSON.stringify(stdinFile)};`,
        "console.log('WAITING_FOR_STDIN');",
        "process.stdin.setEncoding('utf8');",
        "let data = '';",
        "process.stdin.on('data', (chunk) => { data += chunk; });",
        "process.stdin.on('end', () => {",
        "  writeFileSync(out, data);",
        "  process.exit(0);",
        "});",
      ]),
      confirmed: true,
    });
    await waitFor(
      () =>
        client.messages.some(
          (m) =>
            m.type === "skillRun" &&
            m.runId === "secret-stdin" &&
            (m.output?.includes("WAITING_FOR_STDIN") ?? false),
        ),
      "secret-stdin to start",
    );

    await lockSecret(hub, client, secret);

    await expect(
      hub.handle(client, {
        type: "skills.runInput",
        runId: "secret-stdin",
        text: "INJECTED_WITHOUT_PIN",
        end: true,
      }),
    ).rejects.toThrow(/verrouillé/);
    await new Promise((r) => setTimeout(r, 300));
    expect(existsSync(stdinFile)).toBe(false);
  });

  it("refuses skills.runStop on a locked project's running command without PIN", async () => {
    const { dir, hub, client, secret } = setup();
    const killedFile = path.join(dir, "killed.flag");
    await hub.handle(client, {
      type: "skills.run",
      requestId: "run-stop",
      runId: "secret-running",
      projectId: secret,
      command: nodeScript(dir, "secret-running.mjs", [
        "import { writeFileSync } from 'node:fs';",
        `const killed = ${JSON.stringify(killedFile)};`,
        "process.on('SIGTERM', () => {",
        "  writeFileSync(killed, 'SIGTERM');",
        "  process.exit(143);",
        "});",
        "console.log('RUNNING_LONG');",
        "setTimeout(() => {}, 30_000);",
      ]),
      confirmed: true,
    });
    await waitFor(
      () =>
        client.messages.some(
          (m) =>
            m.type === "skillRun" &&
            m.runId === "secret-running" &&
            (m.output?.includes("RUNNING_LONG") ?? false),
        ),
      "secret-running to start",
    );

    await lockSecret(hub, client, secret);

    await expect(
      hub.handle(client, { type: "skills.runStop", runId: "secret-running" }),
    ).rejects.toThrow(/verrouillé/);
    await new Promise((r) => setTimeout(r, 300));
    expect(existsSync(killedFile)).toBe(false);

    await hub.handle(client, {
      type: "lock.unlock",
      requestId: "unlock-stop",
      projectId: secret,
      pin: "123456",
    });
    await hub.handle(client, { type: "skills.list", requestId: "s-after-stop" });
    const secretRun = (client.last("skills").runs ?? []).find((r) => r.runId === "secret-running");
    expect(secretRun?.ended).toBeUndefined();
  });

  it("refuses skills.move into a locked project", async () => {
    const { dir, hub, client, secret, open } = setup();
    const skillDir = path.join(dir, "open", ".claude", "skills", "open-skill");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: open-skill\ndescription: x\n---\n");
    await lockSecret(hub, client, secret);
    await expect(
      hub.handle(client, {
        type: "skills.move",
        requestId: "move-into-locked",
        name: "open-skill",
        projectId: open,
        to: secret,
      }),
    ).rejects.toThrow(/verrouillé/);
  });

  it("never replays cached setup, files or skills of a project locked since over WebSocket", async () => {
    const { dir, store, hub, secret, open } = setup();
    writeFileSync(path.join(dir, "secret", "AGENTS.md"), "TOP_SECRET_RULE_XYZ\n");
    writeFileSync(path.join(dir, "secret", "secret-file.txt"), "classified\n");
    writeFileSync(path.join(dir, "open", "open-file.txt"), "public\n");
    const secretSkill = path.join(dir, "secret", ".claude", "skills", "secret-skill");
    mkdirSync(secretSkill, { recursive: true });
    writeFileSync(
      path.join(secretSkill, "SKILL.md"),
      "---\nname: secret-skill\ndescription: secret\n---\n",
    );
    store.setProjectMemory(secret, "TOP_SECRET_MEMORY_ABC");

    const server = createHttpServer({ hub, token: "lock-replay-token" });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.unshift(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const port = (server.address() as AddressInfo).port;
    const connect = async () => {
      const res = await fetch(`http://127.0.0.1:${port}/api/ws-ticket`, {
        method: "POST",
        headers: { authorization: "Bearer lock-replay-token" },
      });
      const { ticket } = (await res.json()) as { ticket: string };
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=${ticket}`);
      cleanups.unshift(() => ws.terminate());
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      await new Promise<void>((resolve) => ws.once("message", () => resolve()));
      return ws;
    };
    const ask = (ws: WebSocket, msg: Record<string, unknown> & { requestId: string }) =>
      new Promise<ServerMessage>((resolve) => {
        const onMsg = (raw: WebSocket.RawData) => {
          const parsed = JSON.parse(raw.toString()) as ServerMessage;
          if ("requestId" in parsed && parsed.requestId === msg.requestId) {
            ws.off("message", onMsg);
            resolve(parsed);
          }
        };
        ws.on("message", onMsg);
        ws.send(JSON.stringify(msg));
      });

    const ws1 = await connect();
    const setupBefore = await ask(ws1, {
      type: "project.setup",
      requestId: "req-setup-1",
      projectId: secret,
    });
    expect(setupBefore.type).toBe("projectSetup");
    expect(JSON.stringify(setupBefore)).toContain("TOP_SECRET_MEMORY_ABC");
    const filesBefore = await ask(ws1, {
      type: "files.search",
      requestId: "req-files-1",
      projectId: secret,
      query: "secret-file",
    });
    expect(filesBefore).toMatchObject({ type: "files", files: ["secret-file.txt"] });
    const skillsBefore = await ask(ws1, { type: "skills.list", requestId: "req-skills-1" });
    expect(skillsBefore.type).toBe("skills");
    if (skillsBefore.type === "skills") {
      expect(skillsBefore.skills.map((s) => s.name)).toContain("secret-skill");
    }

    await ask(ws1, { type: "lock.setPin", requestId: "req-pin", pin: "123456" });
    await ask(ws1, { type: "lock.project", requestId: "req-lock", projectId: secret });

    const ws2 = await connect();
    const replaySetup = await ask(ws2, {
      type: "project.setup",
      requestId: "req-setup-1",
      projectId: secret,
    });
    expect(replaySetup).toMatchObject({ type: "error", requestId: "req-setup-1" });
    expect(JSON.stringify(replaySetup)).toMatch(/verrouillé/);
    expect(JSON.stringify(replaySetup)).not.toContain("TOP_SECRET_MEMORY_ABC");
    expect(JSON.stringify(replaySetup)).not.toContain("TOP_SECRET_RULE_XYZ");

    // Even replaying the old requestId with an open projectId must never return secret's files.
    const replayFiles = await ask(ws2, {
      type: "files.search",
      requestId: "req-files-1",
      projectId: open,
      query: "",
    });
    expect(replayFiles).toMatchObject({ type: "files", files: ["open-file.txt"] });

    // Replaying a global skills.list filters out the newly locked project's skills.
    const replaySkills = await ask(ws2, { type: "skills.list", requestId: "req-skills-1" });
    expect(replaySkills.type).toBe("skills");
    if (replaySkills.type === "skills") {
      expect(replaySkills.skills.map((s) => s.name)).not.toContain("secret-skill");
    }
  });
});

describe("locks kept in a real database", () => {
  const realStore = () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-locks-db-"));
    const store = new Store(path.join(dir, "state.sqlite"));
    cleanups.push(() => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });
    return store;
  };
  /** What node:sqlite throws on a full disk. */
  const diskFull = () => {
    const failure = new Error("database or disk is full") as Error & {
      code: string;
      errcode: number;
    };
    failure.code = "ERR_SQLITE_ERROR";
    failure.errcode = 13;
    return failure;
  };

  it("keeps counting wrong codes saved in the older list format across a restart", () => {
    const store = realStore();
    let now = 10 * TRIES_WINDOW_MS;
    new ProjectLocks(store, () => now).setPin("482913");
    // What an earlier version saved: the times of the wrong codes, as a list.
    store.setSetting(
      "lock.failures",
      Array.from({ length: MAX_TRIES }, (_, n) => now - n),
    );

    const restarted = new ProjectLocks(store, () => now);
    now += 1;

    expect(() => restarted.setPin("111111", "482913")).toThrow(/Trop de codes faux/);
  });

  it("keeps a project locked when the database refuses to write that it is open", () => {
    const store = realStore();
    const locks = new ProjectLocks(store);
    locks.setPin("482913");
    locks.lock("p1");
    const write = store.setSetting.bind(store);
    store.setSetting = (key, value) => {
      if (key === "lock.projects") throw diskFull();
      write(key, value);
    };

    expect(() => locks.unlock("p1", "482913")).toThrow(/database or disk is full/);
    // What a screen that connects now is shown: the same as the database.
    expect(locks.isLocked("p1")).toBe(true);
    expect(() => locks.lock("p2")).toThrow(/database or disk is full/);
    expect(locks.isLocked("p2")).toBe(false);
    expect(() => locks.reset()).toThrow(/database or disk is full/);
    expect(locks.lockedProjects()).toEqual(["p1"]);
  });

  it("stays locked when both the code and the list are damaged", () => {
    const store = realStore();
    const locks = new ProjectLocks(store);
    locks.setPin("482913");
    locks.lock("p1");
    store.db.prepare(`UPDATE settings SET value = '{"salt":"AAA' WHERE key = 'lock.pin'`).run();
    store.db.prepare(`UPDATE settings SET value = '["p1"' WHERE key = 'lock.projects'`).run();
    const said: unknown[] = [];
    const error = console.error;
    console.error = (...line: unknown[]) => void said.push(line);
    try {
      const restarted = new ProjectLocks(store, Date.now, () => ["p1", "p2"]);
      expect(restarted.hasPin()).toBe(true);
      expect(restarted.lockedProjects()).toEqual(["p1", "p2"]);
      // No code opens it: only a reset on the computer.
      expect(() => restarted.unlock("p1", "482913")).toThrow(/illisible/);
      restarted.reset();
      expect(restarted.lockedProjects()).toEqual([]);
      expect(restarted.hasPin()).toBe(false);
    } finally {
      console.error = error;
    }
  });

  it.each<[string, unknown]>([
    ["a text", "bad"],
    ["an empty record", {}],
    ["a hash of the wrong size", { salt: "AAAA", hash: "AAAA" }],
  ])("refuses every code, in words, when the saved code is %s", (_, saved) => {
    const store = realStore();
    store.setSetting("lock.pin", saved);
    const locks = new ProjectLocks(store);

    expect(locks.hasPin()).toBe(true);
    expect(() => locks.unlock("p1", "482913")).toThrow(
      "Le code de verrouillage enregistré est illisible : réinitialise-le depuis l'ordinateur.",
    );
  });
});
