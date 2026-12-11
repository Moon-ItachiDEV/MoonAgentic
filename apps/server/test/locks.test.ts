import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { ClientMessage, ServerMessage } from "@moonagentic/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { Agents } from "../src/agents.ts";
import { SEEDED_DEFAULTS_SETTING } from "../src/bots.ts";
import { ATTACHMENTS_PATH, createHttpServer } from "../src/http.ts";
import { Hub } from "../src/hub.ts";
import {
  COMPUTER_ACTOR,
  type LockStorage,
  MAX_TRIES,
  ProjectLocks,
  TRIES_WINDOW_MS,
} from "../src/locks.ts";
import { Store } from "../src/store.ts";
import { diskFullError, git, initGitRepo, TestClient, useCleanup, writeFiles } from "./helpers.ts";

const cleanup = useCleanup();
afterEach(() => vi.restoreAllMocks());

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
  it("needs a 6-digit code, keeps only its hash, and changes it only with the current one", () => {
    const storage = memory();
    const locks = new ProjectLocks(storage);
    expect(() => locks.lock("p1")).toThrow(/code/);
    expect(() => locks.setPin("12345")).toThrow(/6 chiffres/);
    expect(() => locks.setPin("12345a")).toThrow(/6 chiffres/);
    locks.setPin("482913");
    expect(locks.hasPin()).toBe(true);
    expect(JSON.stringify([...storage.settings])).not.toContain("482913");
    locks.lock("p1");
    expect([locks.isLocked("p1"), locks.any()]).toEqual([true, true]);

    expect(() => locks.setPin("222222")).toThrow(/actuel/);
    expect(() => locks.setPin("222222", "333333")).toThrow(/actuel/);
    locks.setPin("222222", "482913");
    expect(() => locks.unlock("p1", "482913")).toThrow(/incorrect/);
    locks.unlock("p1", "222222");
    expect(locks.isLocked("p1")).toBe(false);
  });

  it("remembers what is locked across restarts, and fails closed on damaged lists only when a PIN is set", () => {
    const storage = memory();
    const first = new ProjectLocks(storage);
    first.setPin("482913");
    first.lock("p2");
    first.lock("p1");
    const again = new ProjectLocks(storage);
    expect(again.lockedProjects()).toEqual(["p1", "p2"]);
    again.forget("p1");
    expect(new ProjectLocks(storage).lockedProjects()).toEqual(["p2"]);

    // Damaged lock.projects with PIN set locks every project until unlocked with the PIN.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const everyProject = () => ["p1", "p2", "p3"];
    for (const damaged of [{ p1: true }, "p1", null, ["p1", 42]]) {
      storage.settings.set("lock.projects", damaged);
      const locks = new ProjectLocks(storage, undefined, everyProject);
      expect(locks.lockedProjects()).toEqual(["p1", "p2", "p3"]);
      expect(() => locks.unlock("p2", "000000")).toThrow(/Code incorrect/);
    }
    const locks = new ProjectLocks(storage, undefined, everyProject);
    locks.unlock("p2", "482913");
    expect(storage.settings.get("lock.projects")).toEqual(["p1", "p3"]);
    expect(new ProjectLocks(storage, undefined, everyProject).lockedProjects()).toEqual([
      "p1",
      "p3",
    ]);

    // Without a PIN, a damaged list locks nothing (nothing could open it).
    const noPin = memory();
    noPin.settings.set("lock.projects", { p1: true });
    expect(new ProjectLocks(noPin, undefined, () => ["p1", "p2"]).any()).toBe(false);
  });

  it("rate-limits wrong PINs across restarts, resets counter on success, isolates devices, migrates legacy arrays, and resets all", () => {
    let now = 1_000_000;
    const storage = memory();
    const locks = new ProjectLocks(storage, () => now);
    locks.setPin("123456");
    locks.lock("p1");
    for (let i = 0; i < MAX_TRIES - 1; i++)
      expect(() => locks.unlock("p1", "000000")).toThrow(/incorrect/);
    // Success resets the counter.
    locks.unlock("p1", "123456");
    locks.lock("p1");
    for (let i = 0; i < MAX_TRIES; i++)
      expect(() => locks.unlock("p1", "000000")).toThrow(/incorrect/);
    expect(() => locks.unlock("p1", "123456")).toThrow(/Réessaie dans 5 min/);
    // Persists across restart.
    expect(() => new ProjectLocks(storage, () => now).unlock("p1", "123456")).toThrow(/Réessaie/);
    now += TRIES_WINDOW_MS - 60_000;
    expect(() => locks.unlock("p1", "123456")).toThrow(/Réessaie dans 1 min/);
    now += 60_000;
    locks.unlock("p1", "123456");
    expect(locks.isLocked("p1")).toBe(false);

    // Per-device isolation: phone-1 locked out does not block phone-2 or computer.
    locks.lock("p1");
    locks.lock("p2");
    for (let i = 0; i < MAX_TRIES; i++) {
      expect(() => locks.unlock("p1", "000000", "phone-1")).toThrow(/incorrect/);
    }
    expect(() => locks.unlock("p1", "123456", "phone-1")).toThrow(/Réessaie/);
    locks.unlock("p1", "123456", "phone-2");
    expect(locks.isLocked("p1")).toBe(false);
    locks.lock("p1");
    locks.unlock("p1", "123456", COMPUTER_ACTOR);
    expect(locks.isLocked("p1")).toBe(false);

    // Reset clears PIN, locks, and failure buckets across reload.
    locks.lock("p1");
    locks.reset();
    expect([locks.hasPin(), locks.any(), locks.lockedProjects()]).toEqual([false, false, []]);
    const reloaded = new ProjectLocks(storage, () => now);
    expect([reloaded.hasPin(), reloaded.any()]).toEqual([false, false]);

    // Legacy failure array migrates into the computer bucket only.
    const legacy = memory();
    legacy.setSetting("lock.failures", [1_000_000, 1_000_001, 1_000_002, 1_000_003, 1_000_004]);
    const migrated = new ProjectLocks(legacy, () => 1_000_010);
    migrated.setPin("123456");
    migrated.lock("p1");
    expect(() => migrated.unlock("p1", "123456", COMPUTER_ACTOR)).toThrow(/Réessaie/);
    migrated.unlock("p1", "123456", "phone-2");
    expect(migrated.isLocked("p1")).toBe(false);
  });
});

function hubOn(opts: {
  dataDir?: string;
  worktreesDir: string;
  homeDir: string;
  hermesRunner?: ConstructorParameters<typeof Hub>[2] extends infer O
    ? O extends { hermesRunner?: infer R }
      ? R
      : never
    : never;
}) {
  mkdirSync(opts.homeDir, { recursive: true });
  const store = new Store(":memory:");
  const agents = new Agents({ demo: true });
  if (opts.hermesRunner) {
    const origLaunch = agents.launch.bind(agents);
    vi.spyOn(agents, "launch").mockImplementation((id) =>
      origLaunch(id === "hermes" ? "demo" : id),
    );
  }
  const hub = new Hub(store, agents, { ...opts, prWatchMs: 0 });
  const client = new TestClient();
  hub.connect(client);
  cleanup.first(async () => {
    await hub.close();
    store.close();
  });
  let req = 0;
  const act = (msg: ClientMessage, as: TestClient = client) => hub.handle(as, msg);
  const lock = async (projectId: string) => {
    if (!hub.locks.hasPin()) {
      await act({ type: "lock.setPin", requestId: `pin-${++req}`, pin: "123456" });
    }
    await act({ type: "lock.project", requestId: `lock-${++req}`, projectId });
  };
  const unlock = (projectId: string, pin = "123456") =>
    act({ type: "lock.unlock", requestId: `unlock-${++req}`, projectId, pin });
  const thread = (
    projectId: string,
    text: string,
    extra: Partial<Parameters<Hub["createThread"]>[0]> = {},
  ) => hub.createThread({ projectId, agentId: "demo", permissionMode: "full", text, ...extra });
  return { store, hub, client, act, lock, unlock, thread };
}

function setup(extra: Pick<Parameters<typeof hubOn>[0], "hermesRunner"> = {}) {
  const dir = cleanup.dir("moonagentic-lock-");
  for (const sub of ["secret", "open"]) mkdirSync(path.join(dir, sub));
  const ctx = hubOn({
    worktreesDir: path.join(dir, ".worktrees"),
    homeDir: path.join(dir, ".home"),
    ...extra,
  });
  const secret = ctx.hub.createProject("secret", path.join(dir, "secret"));
  const open = ctx.hub.createProject("open", path.join(dir, "open"));
  return {
    dir,
    ...ctx,
    secret,
    open,
    lock: (id = secret) => ctx.lock(id),
    unlock: (id = secret, pin = "123456") => ctx.unlock(id, pin),
  };
}

async function startHttp(hub: Hub, token: string) {
  const server = createHttpServer({ hub, token });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.first(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  return (server.address() as AddressInfo).port;
}

describe("a locked project on the wire", () => {
  it("hides its threads, timelines, activity, /log, and search hits", async () => {
    const { hub, store, client, secret, open, act, thread } = setup();
    const hidden = thread(secret, "mot introuvable ailleurs");
    const shown = thread(open, "plan public", { openedBy: "coordo-1" });
    await hub.whenIdle(hidden);
    await hub.whenIdle(shown);
    await expect
      .poll(
        () =>
          (
            store.db.prepare(`SELECT count(*) AS n FROM search_docs WHERE stale = 1`).get() as {
              n: number;
            }
          ).n,
      )
      .toBe(0);

    await act({ type: "search", requestId: "s0", query: "introuvable" });
    expect(client.last("searched").hits.some((h) => h.threadId === hidden)).toBe(true);
    const activityTotal = async (requestId: string) => {
      await act({ type: "activity", requestId, tzOffset: 0, days: 2 });
      return client.last("activity").days.reduce((n, d) => n + d.count, 0);
    };
    const allActivity = await activityTotal("a1");

    await act({ type: "lock.setPin", requestId: "r1", pin: "123456" });
    expect(client.last("snapshot").snapshot.lockPin).toBe(true);
    await act({ type: "lock.project", requestId: "r2", projectId: secret });
    expect(client.last("done")).toEqual({ type: "done", requestId: "r2" });

    const { snapshot } = client.last("snapshot");
    expect(snapshot.threads.map((t) => t.id)).toEqual([shown]);
    expect(snapshot.projects.find((p) => p.id === secret)).toMatchObject({ locked: true });
    expect(snapshot.projects.find((p) => p.id === open)?.locked).toBeUndefined();

    const leftActivity = await activityTotal("a2");
    expect(leftActivity).toBeGreaterThan(0);
    expect(leftActivity).toBeLessThan(allActivity);

    // News of locked threads never leak, even while running.
    const from = client.messages.length;
    await act({ type: "thread.send", threadId: shown, text: "encore" });
    const extra = thread(secret, "x");
    await hub.whenIdle(shown);
    await hub.whenIdle(extra);
    expect(
      client.messages
        .slice(from)
        .filter(
          (m) =>
            ("threadId" in m && (m.threadId === hidden || m.threadId === extra)) ||
            (m.type === "thread" && m.thread.projectId === secret),
        ),
    ).toEqual([]);

    // Opening, paging, searching, and /log hide the locked project.
    const before = client.messages.length;
    await act({ type: "thread.open", threadId: hidden });
    expect(client.messages.slice(before)).toEqual([]);
    await expect(
      act({ type: "thread.page", requestId: "p1", threadId: hidden, before: 1 }),
    ).rejects.toThrow(/verrouillé/);
    await act({ type: "search", requestId: "s2", query: "introuvable" });
    expect(client.last("searched").hits).toEqual([]);
    expect(hub.journalOf(hidden)).toBeUndefined();
    expect(hub.journalOf("unknown")).toBeUndefined();
    expect(hub.journalOf(shown)?.ids).toEqual([shown, "coordo-1"]);
    store.addThread({
      id: "calme",
      projectId: open,
      title: "Calme",
      agentId: "demo",
      status: "idle",
      permissionMode: "full",
      createdAt: 1,
      updatedAt: 1,
    });
    expect(hub.journalOf("calme")).toEqual({ ids: ["calme"] });
  });

  it("keeps a conversation hidden once it moved into a project locked afterwards", async () => {
    const { dir, hub, client, secret, open, act, lock, unlock, thread } = setup();
    mkdirSync(path.join(dir, "Discussions"));
    const discussions = hub.createProject("Discussions", path.join(dir, "Discussions"));
    const moved = thread(discussions, "mot introuvable ailleurs");
    await hub.whenIdle(moved);
    await lock(secret);
    await act({ type: "thread.open", threadId: moved });
    expect(client.last("items").threadId).toBe(moved);

    await act({ type: "thread.move", threadId: moved, projectId: open });
    await lock(open);

    expect(hub.lockedThread(moved)).toBe(true);
    const before = client.messages.length;
    await act({ type: "thread.open", threadId: moved });
    expect(client.messages.slice(before)).toEqual([]);
    await expect(act({ type: "thread.send", threadId: moved, text: "encore" })).rejects.toThrow(
      /verrouillé/,
    );
    await act({ type: "search", requestId: "s1", query: "introuvable" });
    expect(client.last("searched").hits).toEqual([]);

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

    await unlock(open);
    const opening = client.messages.length;
    await act({ type: "thread.open", threadId: moved });
    expect(client.messages.slice(opening)).toContainEqual(
      expect.objectContaining({ threadId: moved }),
    );
    await hub.cancel(moved);
    await hub.whenIdle(moved);
  });

  it("unlocks for every window, checks PIN without unlocking, and blocks removing a locked project", async () => {
    const { hub, client, secret, act, lock, unlock, thread } = setup();
    const hidden = thread(secret, "bonjour");
    const other = new TestClient();
    hub.connect(other);

    await expect(act({ type: "lock.check", requestId: "k0", pin: "123456" })).rejects.toThrow(
      /Aucun code/,
    );
    await lock(secret);
    expect(other.last("snapshot").snapshot.threads).toEqual([]);

    await expect(act({ type: "lock.check", requestId: "k3", pin: "000000" })).rejects.toThrow(
      /incorrect/,
    );
    await act({ type: "lock.check", requestId: "k4", pin: "123456" });
    expect(client.last("done").requestId).toBe("k4");
    expect(hub.locks.isLocked(secret)).toBe(true);

    await expect(
      act({ type: "project.remove", requestId: "rm", projectId: secret }),
    ).rejects.toThrow(/verrouillé/);
    await expect(unlock(secret, "999999")).rejects.toThrow(/incorrect/);
    expect(other.last("snapshot").snapshot.threads).toEqual([]);

    await unlock(secret);
    expect(other.last("snapshot").snapshot.threads.map((t) => t.id)).toEqual([hidden]);
    await act({ type: "thread.open", threadId: hidden });
    await lock(secret);
    expect(hub.locks.isLocked(secret)).toBe(true);
  });

  it("reserves lock PIN/reset to the computer while letting paired devices manage custom agents and MCP", async () => {
    const { hub, client, secret, open, act, lock, thread } = setup();
    const phone = new TestClient("phone-1");
    hub.connect(phone);
    expect(client.last("snapshot").snapshot.pairedDevice).toBeUndefined();
    expect(phone.last("snapshot").snapshot.pairedDevice).toBe(true);

    for (const msg of [
      { type: "lock.setPin", requestId: "p1", pin: "123456" },
      { type: "lock.reset", requestId: "p2" },
    ] as const) {
      await expect(act(msg, phone)).rejects.toThrow(/Seul l'ordinateur/);
    }

    await act(
      {
        type: "agent.addCustom",
        requestId: "p3",
        agent: { name: "custom-phone", command: "node", args: ["-e", "1"] },
      },
      phone,
    );
    await act({ type: "agent.removeCustom", agentId: phone.last("created").id }, phone);
    await act(
      {
        type: "mcp.add",
        requestId: "p4",
        server: {
          name: "phone-mcp",
          transport: { type: "stdio", command: "node", args: ["-e", "1"], env: [] },
        },
      },
      phone,
    );
    const mcpId = phone.last("created").id;
    await act({ type: "mcp.setEnabled", id: mcpId, enabled: false }, phone);
    await act({ type: "mcp.setScope", id: mcpId, projectIds: [open], allRoles: false }, phone);
    await act({ type: "mcp.remove", id: mcpId }, phone);

    const hidden = thread(secret, "secret-fil");
    await lock(secret);
    for (let i = 0; i < MAX_TRIES; i++) {
      await expect(
        act(
          { type: "lock.unlock", requestId: `bad-${i}`, projectId: secret, pin: "000000" },
          phone,
        ),
      ).rejects.toThrow(/incorrect/);
    }
    await expect(
      act({ type: "lock.unlock", requestId: "blocked", projectId: secret, pin: "123456" }, phone),
    ).rejects.toThrow(/Réessaie/);

    await act({ type: "lock.reset", requestId: "c3" });
    expect(client.last("snapshot").snapshot.lockPin).toBeUndefined();
    expect(client.last("snapshot").snapshot.pairedDevice).toBeUndefined();
    expect(phone.last("snapshot").snapshot.pairedDevice).toBe(true);
    expect(client.last("snapshot").snapshot.threads.map((t) => t.id)).toContain(hidden);
    expect(phone.last("snapshot").snapshot.threads.map((t) => t.id)).toContain(hidden);
    await expect(act({ type: "lock.project", requestId: "c4", projectId: open })).rejects.toThrow(
      /code/,
    );
  });

  it("blocks /lock bypasses via overlapping paths, symlinks, shared git repos, and dataDir", async () => {
    const dir = cleanup.dir("moonagentic-lock-paths-");
    const dataDir = path.join(dir, "moon-data");
    const projectsRoot = path.join(dir, "projects");
    const repoDir = path.join(projectsRoot, "secret-repo");
    const subDir = path.join(repoDir, "packages", "app");
    const wtDir = path.join(projectsRoot, "secret-wt");
    const safeDir = path.join(projectsRoot, "safe");
    mkdirSync(path.join(dataDir, "worktrees"), { recursive: true });
    mkdirSync(safeDir, { recursive: true });
    initGitRepo(repoDir, { "README.md": "secret\n" });
    mkdirSync(subDir, { recursive: true });
    git(repoDir, "worktree", "add", "-b", "side", wtDir);

    const { hub, lock, unlock } = hubOn({
      dataDir,
      worktreesDir: path.join(dataDir, "worktrees"),
      homeDir: path.join(dir, ".home"),
    });
    expect(() => hub.createProject("data", dataDir)).toThrow(/données internes/);
    expect(() => hub.createProject("parent", dir)).toThrow(/données internes/);
    expect(() => hub.createProject("wt", path.join(dataDir, "worktrees"))).toThrow(
      /données internes|appartient à MoonAgentic/,
    );

    const secretId = hub.createProject("secret-repo", repoDir);
    await lock(secretId);
    for (const [name, p, pattern] of [
      ["same", repoDir, /verrouillé/],
      ["sub", subDir, /verrouillé/],
      ["parent", projectsRoot, /verrouillé/],
      ["other-wt", wtDir, /dépôt git.*verrouillé/],
    ] as const) {
      expect(() => hub.createProject(name, p)).toThrow(pattern);
    }
    if (process.platform !== "win32") {
      const link = path.join(projectsRoot, "alias");
      symlinkSync(repoDir, link);
      expect(() => hub.createProject("alias", link)).toThrow(/verrouillé/);
    }
    expect(hub.createProject("safe", safeDir)).toBeTruthy();
    await unlock(secretId);
    expect(hub.createProject("sub", subDir)).toBeTruthy();
  });

  it("locks with a project every project whose folder holds it or sits in it, and opens them together", async () => {
    const { dir, hub, secret, open, act, lock, unlock } = setup();
    const locked = () =>
      hub
        .snapshot()
        .projects.filter((p) => p.locked)
        .map((p) => p.id)
        .sort();
    await lock(secret);
    expect(locked()).toEqual([secret]);
    await unlock(secret);

    const whole = hub.createProject("tout", dir);
    await lock(secret);
    expect(locked()).toEqual([secret, whole, open].sort());
    await expect(
      act({ type: "files.search", requestId: "f", projectId: whole, query: "secret", limit: 20 }),
    ).rejects.toThrow(/verrouillé/);
    await unlock(secret);
    expect(locked()).toEqual([]);
  });

  it("holds back what a request asked just before the lock would tell of the project", async () => {
    const { dir, hub, secret, act, lock, unlock } = setup();
    writeFiles(path.join(dir, "secret"), {
      "AGENTS.md": "# règles SECRET-7f3a\n",
      "SECRET-7f3a-plan.txt": "x\n",
    });
    await act({ type: "lock.setPin", requestId: "pin", pin: "123456" });
    const phone = new TestClient("phone");
    hub.connect(phone);
    const asked = [
      act({ type: "project.setup", requestId: "s", projectId: secret }, phone),
      act(
        { type: "files.search", requestId: "f", projectId: secret, query: "plan", limit: 20 },
        phone,
      ),
    ];
    await lock(secret);
    const lockedAt = phone.messages.findLastIndex((m) => m.type === "snapshot");
    const outcomes = await Promise.allSettled(asked);
    const after = phone.messages.slice(lockedAt + 1);
    expect(after.map((m) => m.type)).toEqual([]);
    expect(JSON.stringify(after)).not.toContain("SECRET-7f3a");
    expect(outcomes.map((o) => o.status === "rejected" && (o.reason as Error).message)).toEqual([
      "Ce projet est verrouillé : saisis le code pour l'ouvrir.",
      "Ce projet est verrouillé : saisis le code pour l'ouvrir.",
    ]);
    await unlock(secret);
    await act({ type: "project.setup", requestId: "s2", projectId: secret }, phone);
    expect(phone.last("projectSetup").requestId).toBe("s2");
  });

  it("serves a thread's images only by the thread's exact id: another spelling names no thread", async () => {
    const { dir, hub, secret, act, lock, thread } = setup();
    const hidden = thread(secret, "plan secret");
    await hub.whenIdle(hidden);
    const origin = `http://127.0.0.1:${await startHttp(hub, "jeton")}`;
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const image = hub.attachments.add(png, "secret.png");
    await act({ type: "thread.send", threadId: hidden, text: "image", attachments: [image.id] });
    await hub.whenIdle(hidden);
    const get = async (threadId: string) => {
      const res = await fetch(`${origin}${ATTACHMENTS_PATH}/${threadId}/${image.id}`, {
        headers: { authorization: "Bearer jeton" },
      });
      await res.arrayBuffer();
      return res.status;
    };
    const upper = hidden.toUpperCase();
    expect(upper).not.toBe(hidden);
    const folder = path.join(dir, "attachments");
    if (!existsSync(path.join(folder, upper))) {
      symlinkSync(path.join(folder, hidden), path.join(folder, upper));
    }
    expect([await get(hidden), await get(upper)]).toEqual([200, 404]);
    await lock(secret);
    expect([await get(hidden), await get(upper)]).toEqual([404, 404]);
  });

  it("leaves Hermes's actions in a locked project out of its status, as it is renamed", async () => {
    const { hub, secret, lock } = setup();
    await lock(secret);
    const log = [
      { what: "Message au fil · Offre", project: "secret", projectId: secret, at: 2 },
      { what: "Message au fil · Prix", project: "nom d'avant", at: 1 },
      { what: "Message au coordinateur", project: "open", at: 0 },
    ];
    const shown = (hub as unknown as { shown: (m: ServerMessage) => ServerMessage | null }).shown({
      type: "hermes",
      hermes: { ...hub.hermes.status(), log },
    });
    expect(shown?.type === "hermes" && shown.hermes.log).toEqual([log[2]]);
  });

  it("allows unrelated projects and discussionsProject() inside a git-versioned home directory", async () => {
    const dir = cleanup.dir("moonagentic-lock-home-git-");
    const homeDir = path.join(dir, "home");
    const dataDir = path.join(dir, "moon-data");
    const notesDir = path.join(homeDir, "notes");
    const otherDir = path.join(homeDir, "other");
    mkdirSync(path.join(dataDir, "worktrees"), { recursive: true });
    initGitRepo(homeDir, { ".profile": "export FOO=1\n" });
    mkdirSync(notesDir, { recursive: true });
    mkdirSync(otherDir, { recursive: true });

    const { hub, lock } = hubOn({
      dataDir,
      worktreesDir: path.join(dataDir, "worktrees"),
      homeDir,
    });
    const notesId = hub.createProject("notes", notesDir);
    await lock(notesId);
    expect(() => hub.createProject("home", homeDir)).toThrow(/verrouillé/);
    expect(hub.createProject("other", otherDir)).toBeTruthy();
    expect(hub.discussionsProject()).toBeTruthy();
  });

  it("blocks MCP mutations that explicitly target a locked project while allowing global and open-only MCP servers", async () => {
    const { client, secret, open, act, lock } = setup();
    const stdio = { type: "stdio" as const, command: "node", args: [], env: [] };
    const add = async (name: string, projectIds?: string[]) => {
      await act({
        type: "mcp.add",
        requestId: name,
        server: { name, transport: stdio, ...(projectIds ? { projectIds } : {}) },
      });
      return client.last("created").id;
    };
    const globalId = await add("global-srv");
    const openId = await add("open-srv", [open]);
    const secretSrvId = await add("secret-srv", [secret]);
    await lock(secret);

    const blocked: ClientMessage[] = [
      {
        type: "mcp.add",
        requestId: "m4",
        server: { name: "s2", transport: stdio, projectIds: [secret] },
      },
      { type: "mcp.setScope", id: openId, projectIds: [open, secret], allRoles: false },
      { type: "mcp.setEnabled", id: secretSrvId, enabled: false },
      { type: "mcp.setScope", id: secretSrvId, projectIds: [open], allRoles: false },
      { type: "mcp.remove", id: secretSrvId },
    ];
    for (const msg of blocked) {
      await expect(act(msg)).rejects.toThrow(/verrouillé/);
    }

    await act({ type: "mcp.add", requestId: "m3", server: { name: "g2", transport: stdio } });
    await act({ type: "mcp.setEnabled", id: globalId, enabled: false });
    await act({ type: "mcp.setScope", id: openId, projectIds: null, allRoles: false });
    await act({ type: "mcp.setEnabled", id: openId, enabled: false });
    await act({ type: "mcp.remove", id: globalId });
    await act({ type: "mcp.remove", id: openId });
  });

  describe("an MCP server's projects while one is locked", () => {
    const stdio = { type: "stdio" as const, command: "node", args: [], env: [] };
    const ready = async (scoped?: "secret" | "both") => {
      const ctx = setup();
      const projectIds =
        scoped === "secret" ? [ctx.secret] : scoped === "both" ? [ctx.secret, ctx.open] : undefined;
      await ctx.act({
        type: "mcp.add",
        requestId: "a",
        server: { name: "srv", transport: stdio, ...(projectIds ? { projectIds } : {}) },
      });
      const id = ctx.client.last("created").id;
      await ctx.lock(ctx.secret);
      const scope = (ids: string[] | null, exceptProjectIds?: string[], allRoles = false) =>
        ctx.act({
          type: "mcp.setScope",
          id,
          projectIds: ids,
          allRoles,
          ...(exceptProjectIds ? { exceptProjectIds } : {}),
        });
      const info = () => ctx.hub.catalog.mcpServerInfos().find((s) => s.id === id)!;
      return { ...ctx, id, scope, info };
    };

    it("cuts a global server from an open project, never from the locked one, then gives it back", async () => {
      const { scope, info, secret, open } = await ready();
      await scope(null, [open]);
      expect(info().projectIds).toBeUndefined();
      expect(info().exceptProjectIds).toEqual([open]);
      await scope(null);
      expect(info().exceptProjectIds).toBeUndefined();
      for (const call of [scope([open]), scope(null, [secret]), scope([])]) {
        await expect(call).rejects.toThrow(/verrouillé/);
      }
    });

    it("never hands the locked project's own server to another project", async () => {
      const { act, id, scope, secret, open } = await ready("secret");
      for (const p of [
        scope([secret, open]),
        scope(null),
        scope([secret], undefined, true),
        act({ type: "mcp.remove", id }),
      ]) {
        await expect(p).rejects.toThrow(/verrouillé/);
      }
    });

    it("lets a shared server leave an open project, but not become global, so that it stays guarded", async () => {
      const { act, id, scope, info, secret, open } = await ready("both");
      for (const p of [scope(null), scope(null, [open]), scope([open])]) {
        await expect(p).rejects.toThrow(/verrouillé/);
      }
      await scope([secret]);
      expect(info().projectIds).toEqual([secret]);
      await expect(act({ type: "mcp.remove", id })).rejects.toThrow(/verrouillé/);
    });
  });

  it("hides locked-only MCP servers, locked projectRoutes, and locked localClones", async () => {
    const dir = cleanup.dir("moonagentic-lock-meta-");
    const secretDir = path.join(dir, "secret-repo");
    const openDir = path.join(dir, "open-repo");
    initGitRepo(secretDir, { "README.md": "secret\n" });
    initGitRepo(openDir, { "README.md": "open\n" });
    git(secretDir, "remote", "add", "origin", "https://github.com/acme/top-secret-repo.git");
    git(openDir, "remote", "add", "origin", "https://github.com/acme/public-repo.git");

    const { hub, client, act, lock, unlock } = hubOn({
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
    });
    const secret = hub.createProject("secret-repo", secretDir);
    const open = hub.createProject("open-repo", openDir);
    const stdio = { type: "stdio" as const, command: "node", args: [], env: [] };
    await act({
      type: "mcp.add",
      requestId: "m-sec",
      server: { name: "only-secret-mcp", transport: stdio, projectIds: [secret] },
    });
    await act({
      type: "mcp.add",
      requestId: "m-open",
      server: { name: "open-mcp", transport: stdio, projectIds: [open] },
    });
    await act({
      type: "mcp.add",
      requestId: "m-both",
      server: { name: "shared-mcp", transport: stdio, projectIds: [secret, open] },
    });
    await act({
      type: "coordinator.setRoute",
      kind: "bug",
      agentId: "demo",
      projectId: secret,
    });

    await lock(secret);
    const lockedSnap = client.last("snapshot").snapshot;
    expect(lockedSnap.mcpServers.map((s) => s.name).sort()).toEqual(["open-mcp", "shared-mcp"]);
    expect(lockedSnap.coordinator.projectRoutes?.[secret]).toBeUndefined();

    // mcpServers broadcasts while locked never reveal locked-only servers.
    await act({
      type: "mcp.add",
      requestId: "m-pub",
      server: { name: "pub-mcp", transport: stdio },
    });
    expect(client.last("mcpServers").servers.map((s) => s.name)).not.toContain("only-secret-mcp");

    // local.clones hides locked projects and their GitHub remotes.
    await act({ type: "local.clones", requestId: "lc1" });
    const clones = client.last("localClones").clones;
    expect(clones.some((c) => c.projectId === secret)).toBe(false);
    expect(JSON.stringify(clones)).not.toContain("top-secret-repo");
    expect(clones.some((c) => c.projectId === open)).toBe(true);

    await unlock(secret);
    expect(client.last("snapshot").snapshot.mcpServers.map((s) => s.name)).toContain(
      "only-secret-mcp",
    );
  });

  it("hides and blocks bots over WS and HTTP when Discussions is locked", async () => {
    const { store, hub, client, act, lock, unlock } = setup({
      hermesRunner: async () => ({ code: 0, out: "", err: "" }),
    });
    // Skip background Dr EggBot Hermes CLI provisioning in this lock test.
    store.setSetting(SEEDED_DEFAULTS_SETTING, ["dr-eggbot"]);
    await act({ type: "bots.open", requestId: "bo1" });
    const [mainBot] = hub.bots.list();
    expect(mainBot).toBeTruthy();
    const discussionsId = hub.discussionsProject();
    const port = await startHttp(hub, "bot-lock-token");

    await lock(discussionsId);
    expect(client.last("snapshot").snapshot.bots ?? []).toEqual([]);
    for (const msg of [
      { type: "bots.open", requestId: "bo2" },
      { type: "bot.files", requestId: "bf1", botId: mainBot!.id },
      { type: "bot.templates", requestId: "bt1" },
      { type: "bot.routines", requestId: "br1", botId: mainBot!.id },
    ] as const) {
      await expect(act(msg)).rejects.toThrow(/verrouillé/);
    }
    for (const targetBotId of [mainBot!.id, "unknown-bot-id"]) {
      const upload = await fetch(
        `http://127.0.0.1:${port}/api/bots/${encodeURIComponent(targetBotId)}/files`,
        {
          method: "POST",
          headers: { authorization: "Bearer bot-lock-token", "x-file-name": "note.txt" },
          body: "secret",
        },
      );
      expect(upload.status, targetBotId).toBe(403);
    }

    await unlock(discussionsId);
    expect(client.last("snapshot").snapshot.bots?.length).toBeGreaterThan(0);
  });

  it("skips locked projects in skills.checkUpdates and blocks cross-project generatedFolders leaks", async () => {
    const dir = cleanup.dir("moonagentic-lock-gen-");
    const homeDir = path.join(dir, "home");
    const secretDir = path.join(dir, "secret");
    const openDir = path.join(dir, "open");
    mkdirSync(secretDir, { recursive: true });
    mkdirSync(openDir, { recursive: true });
    writeFiles(path.join(secretDir, ".claude", "skills", "priv-skill"), {
      "SKILL.md": "---\nname: priv-skill\ndescription: priv\n---\n",
    });

    const store = new Store(":memory:");
    const checkedRepos: string[] = [];
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir,
      prWatchMs: 0,
      skillsRemoteCommit: async (repo) => {
        checkedRepos.push(repo);
        return "abc123";
      },
    });
    const client = new TestClient();
    hub.connect(client);
    cleanup.first(async () => {
      await hub.close();
      store.close();
    });

    const secret = hub.createProject("secret", secretDir);
    const open = hub.createProject("open", openDir);
    const act = (msg: ClientMessage) => hub.handle(client, msg);

    // Register a GitHub-tracked skill inside the secret project.
    (
      hub as unknown as {
        skillRecords: { set: (r: unknown) => void };
      }
    ).skillRecords.set({
      name: "priv-skill",
      projectId: secret,
      installedAt: 1,
      source: {
        kind: "github",
        repo: "acme/secret-skills",
        commit: "old",
        skillPath: "priv-skill",
      },
    });

    const secretThread = hub.createThread({
      projectId: secret,
      agentId: "demo",
      permissionMode: "full",
      text: "hello secret",
    });
    await hub.whenIdle(secretThread);
    store.setSessionId(secretThread, "locked-session-42");

    // Files generated in shared agent folders belonging to the locked thread (via session dir,
    // structured tool.images, and plain tool.content text).
    const brainFile = path.join(
      homeDir,
      ".gemini",
      "antigravity-cli",
      "brain",
      "locked-session-42",
      "secret-chart.png",
    );
    const codexFile = path.join(homeDir, ".codex", "generated_images", "019a", "secret-img.png");
    const toolTextFile = path.join(
      homeDir,
      ".codex",
      "generated_images",
      "019c",
      "secret-tool-text.png",
    );
    writeFiles(path.dirname(brainFile), { "secret-chart.png": "PNG-SECRET" });
    writeFiles(path.dirname(codexFile), { "secret-img.png": "PNG-CODEX" });
    writeFiles(path.dirname(toolTextFile), { "secret-tool-text.png": "PNG-TEXT" });
    store.putItem(secretThread, {
      id: "tool-gen-1",
      kind: "tool",
      title: "generate_image",
      toolKind: "other",
      status: "completed",
      content: [{ type: "text", text: `Saved ${toolTextFile}` }],
      images: [codexFile],
      at: Date.now(),
    });

    const openThread = hub.createThread({
      projectId: open,
      agentId: "demo",
      permissionMode: "full",
      text: "hello open",
    });
    await hub.whenIdle(openThread);
    store.setSessionId(openThread, "open-session-99");
    // Unowned recent file dropped in the shared generated folder after openThread was created:
    // must NOT be readable or publishable by openThread while a project is locked.
    const unownedFresh = path.join(
      homeDir,
      ".codex",
      "generated_images",
      "019z",
      "unowned-fresh.png",
    );
    writeFiles(path.dirname(unownedFresh), { "unowned-fresh.png": "PNG-UNOWNED" });
    // Simulate an unlocked thread whose answer echoes locked and unowned shared file paths.
    store.putItem(openThread, {
      id: "agent-leak-try",
      kind: "agent",
      text: `See ${codexFile}, ${brainFile}, ${toolTextFile}, and ${unownedFresh}`,
      at: Date.now(),
    });

    await act({ type: "lock.setPin", requestId: "p1", pin: "123456" });
    await act({ type: "lock.project", requestId: "l1", projectId: secret });

    // skills.checkUpdates without a name skips locked projects.
    await act({ type: "skills.checkUpdates", requestId: "scu1" });
    expect(checkedRepos).toEqual([]);

    const pub = (
      hub as unknown as {
        publishArtifact: (tid: string, input: { title: string; path: string }) => Promise<unknown>;
      }
    ).publishArtifact.bind(hub);

    // Neither file.open nor publish_artifact from the unlocked thread may read locked or unowned
    // files from shared generatedFolders (even when mtime >= thread.createdAt or echoed in text).
    for (const [idx, blocked] of [codexFile, brainFile, toolTextFile, unownedFresh].entries()) {
      await expect(
        act({ type: "file.open", requestId: `fo${idx}`, threadId: openThread, ref: blocked }),
        blocked,
      ).rejects.toThrow(/ne peut pas être ouvert/);
      await expect(
        pub(openThread, { title: `vol-${idx}`, path: blocked }),
        blocked,
      ).rejects.toThrow(/ne peut pas être publié/);
    }

    // Files positively owned by the unlocked thread (via its ACP session folder or its own
    // structured tool.images output) still open and publish cleanly while secret is locked.
    const ownSessionFile = path.join(
      homeDir,
      ".gemini",
      "antigravity-cli",
      "brain",
      "open-session-99",
      "open-diagram.png",
    );
    const ownToolFile = path.join(homeDir, ".codex", "generated_images", "019b", "open-own.png");
    writeFiles(path.dirname(ownSessionFile), { "open-diagram.png": "PNG-SESSION" });
    writeFiles(path.dirname(ownToolFile), { "open-own.png": "PNG-OPEN" });
    store.putItem(openThread, {
      id: "tool-open-gen",
      kind: "tool",
      title: "generate_image",
      toolKind: "other",
      status: "completed",
      content: [],
      images: [ownToolFile],
      at: Date.now(),
    });
    await expect(
      pub(openThread, { title: "session", path: ownSessionFile }),
    ).resolves.toMatchObject({ kind: "image" });
    await expect(pub(openThread, { title: "propre", path: ownToolFile })).resolves.toMatchObject({
      kind: "image",
    });

    // artifacts.delete referencing a locked thread is refused.
    await expect(
      act({
        type: "artifacts.delete",
        requestId: "ad1",
        items: [{ threadId: secretThread, path: "a.html" }],
      }),
    ).rejects.toThrow(/verrouillé/);
  });

  it("excludes locked projects in SQL search before LIMIT so visible hits are never crowded out", async () => {
    const { store, client, secret, open, act, lock } = setup();
    const now = Date.now();
    for (const [id, projectId, title, at] of [
      ["t-open", open, "Public", now],
      ["t-secret", secret, "Secret", now + 1],
    ] as const) {
      store.addThread({
        id,
        projectId,
        title,
        agentId: "demo",
        status: "idle",
        permissionMode: "full",
        createdAt: at,
        updatedAt: at,
      });
    }
    store.putItem("t-open", {
      id: "u-open",
      kind: "user",
      text: "motclef commun visible",
      at: now,
    });
    for (let i = 0; i < 35; i++) {
      store.putItem("t-secret", {
        id: `u-sec-${i}`,
        kind: "user",
        text: `motclef commun cache ${i}`,
        at: now + 10 + i,
      });
    }
    await lock(secret);
    await act({ type: "search", requestId: "s1", query: "motclef" });
    expect(client.last("searched").hits.map((h) => h.threadId)).toEqual(["t-open"]);
  });

  it("hides and protects locked project branches on a shared git repository", async () => {
    const dir = cleanup.dir("moonagentic-lock-branches-");
    const repo = path.join(dir, "repo");
    const secretSub = path.join(repo, "secret");
    const openSub = path.join(repo, "open");
    initGitRepo(repo, { "README.md": "shared\n" });
    mkdirSync(secretSub, { recursive: true });
    mkdirSync(openSub, { recursive: true });

    const { store, hub, client, act, lock, thread } = hubOn({
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
    });
    const secretId = hub.createProject("secret", secretSub);
    const openId = hub.createProject("open", openSub);
    const secretThread = thread(secretId, "x", { isolated: true, title: "Titre Top Secret" });
    await hub.whenIdle(secretThread);
    const secretBranch = store.getThread(secretThread)!.workspace!.branch;
    await hub.setArchived(secretThread, true);
    await lock(secretId);

    await act({ type: "project.branches", requestId: "b1", projectId: openId });
    const listed = client.last("projectBranches");
    expect(listed.branches.map((b) => b.name)).not.toContain(secretBranch);
    expect(JSON.stringify(listed)).not.toContain("Titre Top Secret");

    await act({
      type: "project.deleteBranches",
      requestId: "b2",
      projectId: openId,
      branches: [secretBranch],
    });
    expect(client.last("branchesDeleted").deleted).toEqual([]);
    expect(git(repo, "branch", "--list", secretBranch)).toContain(secretBranch);
  });
});

describe("defaults and project settings", () => {
  it("keeps thread defaults, project icon/tint, and writes AGENTS.md/memory except on locked projects", async () => {
    const { dir, store, hub, secret, open, act, lock } = setup();
    const other = new TestClient();
    hub.connect(other);
    expect(other.last("snapshot").snapshot.defaults).toBeUndefined();
    await act({ type: "defaults.set", permissionMode: "full" });
    expect(other.last("defaults").defaults).toEqual({ permissionMode: "full", isolated: true });
    await act({ type: "defaults.set", isolated: false });
    expect(other.last("defaults").defaults).toEqual({ permissionMode: "full", isolated: false });
    const later = new TestClient();
    hub.connect(later);
    expect(later.last("snapshot").snapshot.defaults).toEqual({
      permissionMode: "full",
      isolated: false,
    });

    await act({ type: "project.setLook", projectId: open, icon: "🚀", color: "mint" });
    expect(other.last("project").project).toMatchObject({ id: open, icon: "🚀", color: "mint" });
    other.messages.length = 0;
    hub.connect(other);
    expect(other.last("snapshot").snapshot.projects.find((p) => p.id === open)).toMatchObject({
      icon: "🚀",
      color: "mint",
    });
    await act({ type: "project.setLook", projectId: open, icon: null, color: null });
    expect([other.last("project").project.icon, other.last("project").project.color]).toEqual([
      undefined,
      undefined,
    ]);

    await act(
      { type: "project.saveRules", requestId: "w1", projectId: open, text: "Règles partagées" },
      other,
    );
    expect(other.last("projectSetup")).toMatchObject({
      requestId: "w1",
      projectId: open,
      setup: { rules: { text: "Règles partagées", exists: true }, claude: "missing" },
    });
    await act(
      {
        type: "project.saveMemory",
        requestId: "m1",
        projectId: open,
        text: "- Utiliser pnpm test",
      },
      other,
    );
    expect(other.last("projectSetup")).toMatchObject({
      requestId: "m1",
      projectId: open,
      setup: { memory: { text: "- Utiliser pnpm test" } },
    });

    await lock(secret);
    for (const msg of [
      { type: "project.setup", requestId: "s1", projectId: secret },
      { type: "project.saveRules", requestId: "w2", projectId: secret, text: "Non" },
      { type: "project.saveMemory", requestId: "m2", projectId: secret, text: "Secret" },
    ] as const) {
      await expect(act(msg)).rejects.toThrow(/verrouillé/);
    }
    expect(existsSync(path.join(dir, "secret", "AGENTS.md"))).toBe(false);
    expect(store.getProjectMemory(secret).text).toBe("");
  });
});

describe("skill runs of a locked project", () => {
  const poll = <T>(read: () => T) => expect.poll(read, { timeout: 5_000, interval: 20 });
  const runSkill = (
    env: ReturnType<typeof setup>,
    runId: string,
    projectId: string,
    lines: string[],
  ) => {
    const script = path.join(env.dir, `${runId}.mjs`);
    writeFileSync(script, `${lines.join("\n")}\n`);
    return env.act({
      type: "skills.run",
      requestId: `req-${runId}`,
      runId,
      projectId,
      command: `"${process.execPath}" "${script}"`,
      confirmed: true,
    });
  };
  const hasRun = (
    client: TestClient,
    runId: string,
    pred: (m: Extract<ServerMessage, { type: "skillRun" }>) => boolean,
  ) => client.messages.some((m) => m.type === "skillRun" && m.runId === runId && pred(m));

  it("hides runs/logs from skills.list, refuses dismiss on locked runs, and restores visibility on unlock", async () => {
    const env = setup();
    const { client, secret, open, act, lock, unlock } = env;
    await runSkill(env, "secret-run", secret, ["console.log('SECRET_SKILL_LOG_123');"]);
    await runSkill(env, "open-run", open, ["console.log('PUBLIC_SKILL_LOG_456');"]);
    await poll(
      () =>
        hasRun(client, "secret-run", (m) => m.ended !== undefined) &&
        hasRun(client, "open-run", (m) => m.ended !== undefined),
    ).toBe(true);

    await lock(secret);
    const afterLock = client.messages.length;
    await act({ type: "skills.list", requestId: "s1" });
    const lockedReply = client.last("skills");
    expect((lockedReply.runs ?? []).map((r) => r.runId)).toEqual(["open-run"]);
    expect((lockedReply.runs ?? []).some((r) => r.projectId === secret)).toBe(false);
    expect(JSON.stringify(lockedReply)).not.toContain("SECRET_SKILL_LOG_123");

    await expect(act({ type: "skills.runDismiss", runId: "secret-run" })).rejects.toThrow(
      /verrouillé/,
    );
    expect(
      client.messages
        .slice(afterLock)
        .filter((m) => m.type === "skillRun" && m.runId === "secret-run" && m.dismissed === true),
    ).toEqual([]);
    await act({ type: "skills.runDismiss", runId: "open-run" });

    await unlock(secret);
    await act({ type: "skills.list", requestId: "s2" });
    const unlockedRuns = client.last("skills").runs ?? [];
    expect(unlockedRuns.map((r) => r.runId)).toEqual(["secret-run"]);
    expect(unlockedRuns[0]?.output).toContain("SECRET_SKILL_LOG_123");
  });

  it("drops live skillRun broadcast frames while a project is locked", async () => {
    const env = setup();
    const { dir, client, secret, act, lock, unlock } = env;
    const triggerFile = path.join(dir, "trigger.flag");
    const doneFile = path.join(dir, "done.flag");
    await runSkill(env, "live-secret", secret, [
      "import { existsSync, writeFileSync } from 'node:fs';",
      `const trigger = ${JSON.stringify(triggerFile)}, done = ${JSON.stringify(doneFile)};`,
      "console.log('READY');",
      "const t = setInterval(() => { if (!existsSync(trigger)) return; clearInterval(t); console.log('LIVE_SECRET_LINE'); writeFileSync(done, 'ok'); process.exit(0); }, 20);",
    ]);
    await poll(() => hasRun(client, "live-secret", (m) => !!m.output?.includes("READY"))).toBe(
      true,
    );

    await lock(secret);
    const afterLock = client.messages.length;
    writeFileSync(triggerFile, "go");
    await poll(() => existsSync(doneFile)).toBe(true);
    await new Promise((r) => setTimeout(r, 80));

    const after = client.messages.slice(afterLock);
    expect(after.filter((m) => m.type === "skillRun" && m.runId === "live-secret")).toEqual([]);
    expect(JSON.stringify(after)).not.toContain("LIVE_SECRET_LINE");

    await unlock(secret);
    await act({ type: "skills.list", requestId: "s-live" });
    const liveRun = (client.last("skills").runs ?? []).find((r) => r.runId === "live-secret");
    expect(liveRun?.output).toContain("LIVE_SECRET_LINE");
    expect(liveRun?.ended?.code).toBe(0);
  });

  it("refuses skills.runInput, skills.runStop, and skills.move targeting a locked project", async () => {
    const env = setup();
    const { dir, client, secret, open, act, lock, unlock } = env;
    const stdinFile = path.join(dir, "stdin-received.txt");
    const killedFile = path.join(dir, "killed.flag");
    writeFiles(path.join(dir, "open", ".claude", "skills", "open-skill"), {
      "SKILL.md": "---\nname: open-skill\ndescription: x\n---\n",
    });

    await runSkill(env, "secret-live", secret, [
      "import { writeFileSync } from 'node:fs';",
      `const out = ${JSON.stringify(stdinFile)}, killed = ${JSON.stringify(killedFile)};`,
      "process.on('SIGTERM', () => { writeFileSync(killed, 'SIGTERM'); process.exit(143); });",
      "console.log('WAITING_FOR_STDIN');",
      "process.stdin.setEncoding('utf8');",
      "let data = ''; process.stdin.on('data', (c) => { data += c; });",
      "process.stdin.on('end', () => { writeFileSync(out, data); process.exit(0); });",
    ]);
    await poll(() =>
      hasRun(client, "secret-live", (m) => !!m.output?.includes("WAITING_FOR_STDIN")),
    ).toBe(true);

    await lock(secret);
    for (const msg of [
      { type: "skills.runInput", runId: "secret-live", text: "INJECTED_WITHOUT_PIN", end: true },
      { type: "skills.runStop", runId: "secret-live" },
      { type: "skills.move", requestId: "mv", name: "open-skill", projectId: open, to: secret },
    ] as const) {
      await expect(act(msg)).rejects.toThrow(/verrouillé/);
    }
    await new Promise((r) => setTimeout(r, 80));
    expect([existsSync(stdinFile), existsSync(killedFile)]).toEqual([false, false]);

    await unlock(secret);
    await act({ type: "skills.list", requestId: "s-after" });
    expect(
      (client.last("skills").runs ?? []).find((r) => r.runId === "secret-live")?.ended,
    ).toBeUndefined();
  });

  it("never replays cached setup, files or skills of a project locked since over WebSocket", async () => {
    const { dir, store, hub, secret, open } = setup();
    writeFiles(dir, {
      "secret/AGENTS.md": "TOP_SECRET_RULE_XYZ\n",
      "secret/secret-file.txt": "classified\n",
      "open/open-file.txt": "public\n",
      "secret/.claude/skills/secret-skill/SKILL.md":
        "---\nname: secret-skill\ndescription: secret\n---\n",
    });
    store.setProjectMemory(secret, "TOP_SECRET_MEMORY_ABC");

    const port = await startHttp(hub, "lock-replay-token");
    const connectWs = async () => {
      const { ticket } = (await (
        await fetch(`http://127.0.0.1:${port}/api/ws-ticket`, {
          method: "POST",
          headers: { authorization: "Bearer lock-replay-token" },
        })
      ).json()) as { ticket: string };
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=${ticket}`);
      cleanup.first(() => ws.terminate());
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      await new Promise<void>((r) => ws.once("message", () => r()));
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

    const ws1 = await connectWs();
    const setupReq = { type: "project.setup", requestId: "req-setup-1", projectId: secret };
    const skillsReq = { type: "skills.list", requestId: "req-skills-1" };
    const setupBefore = await ask(ws1, setupReq);
    expect(setupBefore.type).toBe("projectSetup");
    expect(JSON.stringify(setupBefore)).toContain("TOP_SECRET_MEMORY_ABC");
    expect(
      await ask(ws1, {
        type: "files.search",
        requestId: "rf1",
        projectId: secret,
        query: "secret-file",
      }),
    ).toMatchObject({ type: "files", files: ["secret-file.txt"] });
    const skillsBefore = await ask(ws1, skillsReq);
    expect(skillsBefore.type === "skills" && skillsBefore.skills.map((s) => s.name)).toContain(
      "secret-skill",
    );

    await ask(ws1, { type: "lock.setPin", requestId: "req-pin", pin: "123456" });
    await ask(ws1, { type: "lock.project", requestId: "req-lock", projectId: secret });

    const ws2 = await connectWs();
    const replaySetup = await ask(ws2, setupReq);
    expect(replaySetup).toMatchObject({ type: "error", requestId: "req-setup-1" });
    expect(JSON.stringify(replaySetup)).toMatch(/verrouillé/);
    expect(JSON.stringify(replaySetup)).not.toContain("TOP_SECRET_MEMORY_ABC");
    expect(JSON.stringify(replaySetup)).not.toContain("TOP_SECRET_RULE_XYZ");

    expect(
      await ask(ws2, { type: "files.search", requestId: "rf1", projectId: open, query: "" }),
    ).toMatchObject({ type: "files", files: ["open-file.txt"] });
    const replaySkills = await ask(ws2, skillsReq);
    expect(replaySkills.type === "skills" && replaySkills.skills.map((s) => s.name)).not.toContain(
      "secret-skill",
    );
  });
});

describe("locks kept in a real database", () => {
  const realStore = () => {
    const store = new Store(path.join(cleanup.dir("moonagentic-locks-db-"), "state.sqlite"));
    cleanup.first(() => store.close());
    return store;
  };

  it("keeps counting wrong codes saved in the older list format across a restart", () => {
    const store = realStore();
    let now = 10 * TRIES_WINDOW_MS;
    new ProjectLocks(store, () => now).setPin("482913");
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
      if (key === "lock.projects") throw diskFullError();
      write(key, value);
    };
    expect(() => locks.unlock("p1", "482913")).toThrow(/database or disk is full/);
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
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const restarted = new ProjectLocks(store, Date.now, () => ["p1", "p2"]);
    expect(restarted.hasPin()).toBe(true);
    expect(restarted.lockedProjects()).toEqual(["p1", "p2"]);
    expect(() => restarted.unlock("p1", "482913")).toThrow(/illisible/);
    restarted.reset();
    expect(restarted.lockedProjects()).toEqual([]);
    expect(restarted.hasPin()).toBe(false);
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

describe("Discussions /lock hardening and cached activity replay (#377, #394, #397)", () => {
  it("hides Hermes bot memory and blocks memory.forget/move when Discussions is locked (#377)", async () => {
    const { store, hub, client, act, lock, unlock } = setup({
      hermesRunner: async () => ({ code: 0, out: "", err: "" }),
    });
    store.setSetting(SEEDED_DEFAULTS_SETTING, ["dr-eggbot"]);
    const origList = hub.catalog.list.bind(hub.catalog);
    vi.spyOn(hub.catalog, "list").mockImplementation(() => [
      ...origList().filter((a) => a.id !== "hermes"),
      { id: "hermes", name: "Hermes", short: "Hermes", available: true },
    ]);

    const discussionsId = hub.discussionsProject();
    const defaultHome = path.join(cleanup.dir("moonagentic-hermes-lock-"), "default");
    vi.spyOn(hub.bots, "home").mockResolvedValue(defaultHome);
    mkdirSync(path.join(defaultHome, "memories"), { recursive: true });
    const memFile = path.join(defaultHome, "memories", "MEMORY.md");
    const userFile = path.join(defaultHome, "memories", "USER.md");
    writeFileSync(memFile, "Secret bot memory note\n");
    writeFileSync(userFile, "Secret user profile note\n");

    await act({ type: "memory.list", requestId: "m-before" });
    const before = client.last("memory").memory;
    const hermesEntries = before.groups
      .flatMap((g) => g.entries)
      .filter((e) => e.source === "hermes");
    expect(hermesEntries.length).toBeGreaterThanOrEqual(2);
    const memEntry = hermesEntries.find((e) => e.text.includes("Secret bot memory note"))!;
    const userEntry = hermesEntries.find((e) => e.text.includes("Secret user profile note"))!;
    expect(memEntry).toBeTruthy();
    expect(userEntry).toBeTruthy();

    await lock(discussionsId);
    await act({ type: "memory.list", requestId: "m-locked" });
    const lockedMem = client.last("memory").memory;
    expect(lockedMem.groups.some((g) => g.kind === "hermes")).toBe(false);
    expect(lockedMem.groups.flatMap((g) => g.entries).some((e) => e.source === "hermes")).toBe(
      false,
    );
    expect(JSON.stringify(lockedMem)).not.toContain("Secret bot memory note");
    expect(JSON.stringify(lockedMem)).not.toContain("Secret user profile note");

    await expect(
      act({ type: "memory.forget", requestId: "mf-1", entryId: memEntry.id }),
    ).rejects.toThrow(/verrouillé/);
    await expect(
      act({ type: "memory.forget", requestId: "mf-2", entryId: userEntry.id }),
    ).rejects.toThrow(/verrouillé/);
    await expect(
      act({ type: "memory.move", requestId: "mm-1", entryId: memEntry.id, scope: "global" }),
    ).rejects.toThrow(/verrouillé/);

    expect(existsSync(memFile)).toBe(true);
    expect(existsSync(userFile)).toBe(true);

    await unlock(discussionsId);
    await act({ type: "memory.list", requestId: "m-after" });
    expect(JSON.stringify(client.last("memory").memory)).toContain("Secret bot memory note");
  });

  it("refuses renaming Discussions and keeps its guards intact even if renamed in DB (#394)", async () => {
    const { store, hub, act, lock } = setup({
      hermesRunner: async () => ({ code: 0, out: "", err: "" }),
    });
    store.setSetting(SEEDED_DEFAULTS_SETTING, ["dr-eggbot"]);
    const discussionsId = hub.discussionsProject();

    await expect(
      act({ type: "project.rename", projectId: discussionsId, name: "PasDiscussions" }),
    ).rejects.toThrow(/Discussions ne se renomme pas/);
    expect(store.getProject(discussionsId)?.name).toBe("Discussions");

    // Defense in depth: even if an older DB already had Discussions renamed, its ID stays recognized.
    store.renameProject(discussionsId, "AncienNom");
    await expect(
      act({ type: "project.setArchived", projectId: discussionsId, archived: true }),
    ).rejects.toThrow(/Discussions ne s'archive pas/);
    await lock(discussionsId);
    await expect(act({ type: "bot.templates", requestId: "bt-renamed" })).rejects.toThrow(
      /verrouillé/,
    );
    await expect(
      act({ type: "bot.templateDelete", requestId: "btd-renamed", templateId: "x" }),
    ).rejects.toThrow(/verrouillé/);
  });

  it("invalidates cached activity responses when a project is locked (#397)", async () => {
    const { hub, secret, open, lock, thread } = setup();
    const tSecret = thread(secret, "message secret");
    const tOpen = thread(open, "message ouvert");
    await hub.whenIdle(tSecret);
    await hub.whenIdle(tOpen);

    const token = "activity-replay-token";
    const port = await startHttp(hub, token);
    const askOverWs = async (requestId: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
        headers: { authorization: `Bearer ${token}` },
      });
      try {
        await new Promise<void>((resolve, reject) => {
          ws.once("open", () => resolve());
          ws.once("error", reject);
        });
        const reply = new Promise<Extract<ServerMessage, { type: "activity" }>>(
          (resolve, reject) => {
            ws.on("message", (raw) => {
              const msg = JSON.parse(String(raw)) as ServerMessage;
              if (msg.type === "activity" && msg.requestId === requestId) resolve(msg);
            });
            ws.once("error", reject);
          },
        );
        ws.send(JSON.stringify({ type: "activity", requestId, days: 30, tzOffset: 0 }));
        return await reply;
      } finally {
        ws.close();
      }
    };

    const totalOf = (m: Extract<ServerMessage, { type: "activity" }>) =>
      m.days.reduce((sum, d) => sum + d.count, 0);

    const before = await askOverWs("act-replay-1");
    expect(totalOf(before)).toBeGreaterThanOrEqual(2);

    await lock(secret);
    const fresh = await askOverWs("act-fresh-2");
    const replayed = await askOverWs("act-replay-1");
    expect(totalOf(fresh)).toBeLessThan(totalOf(before));
    expect(totalOf(replayed)).toBe(totalOf(fresh));
  });
});
