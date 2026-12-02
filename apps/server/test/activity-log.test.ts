import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ServerMessage, Thread } from "@moonagentic/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { ActivityLog } from "../src/activity-log.ts";
import { Agents } from "../src/agents.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const thread = (patch: Partial<Thread> = {}): Thread => ({
  id: "t1",
  projectId: "p1",
  title: "Corriger le bouton",
  agentId: "claude",
  status: "idle",
  permissionMode: "supervised",
  createdAt: 1_000,
  updatedAt: 1_000,
  ...patch,
});

function memoryLog(start = 10_000) {
  const store = new Store(":memory:");
  cleanups.push(() => store.close());
  let now = start;
  const added: string[] = [];
  const log = new ActivityLog(store, { now: () => now, onAdded: (e) => added.push(e.title) });
  return {
    store,
    log,
    added,
    tick: (ms: number) => (now += ms),
    lines: (hidden: string[] = []) =>
      log.list({ hidden, projectOf: (id) => store.projectOfThread(id) }).entries,
  };
}

describe("activity history", () => {
  it("writes down the threads and devices already there, once, at their real dates", () => {
    const { log, store, lines } = memoryLog();
    const devices = [{ id: "d1", name: "iPhone", createdAt: 500 }];
    log.start(
      [
        thread(),
        thread({ id: "t2", openedBy: "coord", createdAt: 2_000 }),
        // Neither a coordinator nor a bot's conversation nor a reviewer is a line.
        thread({ id: "c", kind: "coordinator" }),
        thread({ id: "b", bot: "hermes" }),
        thread({ id: "r", parentId: "t1", role: "reviewer" }),
      ],
      devices,
    );
    // A second start writes nothing more.
    new ActivityLog(store).start([thread({ id: "t3", createdAt: 3_000 })], devices);

    expect(lines().map((e) => [e.title, e.by, e.at])).toEqual([
      ["Fil ouvert", "seul", 2_000],
      ["Fil ouvert", "toi", 1_000],
      ["Appareil associé : iPhone", "toi", 500],
    ]);
  });

  it("tells a turn's end with how long it took, a failure with its error, a stop once", () => {
    const { log, lines, tick } = memoryLog();
    log.start([thread()], []);
    log.threadChanged(thread({ status: "running" }));
    tick(90_000);
    log.threadChanged(thread({ status: "waiting" }));
    log.threadChanged(thread({ status: "running" }));
    tick(30_000);
    log.threadChanged(thread({ status: "idle" }));
    expect(lines()[0]).toMatchObject({ title: "Tour terminé", by: "seul", ms: 120_000 });

    log.threadChanged(thread({ status: "running" }));
    log.threadChanged(thread({ status: "error", error: "Quota épuisé" }));
    expect(lines()[0]).toMatchObject({
      title: "Tour en échec",
      undone: true,
      text: "Quota épuisé",
    });

    log.threadChanged(thread({ status: "running" }));
    tick(5_000);
    log.stoppedByUser("t1");
    log.threadChanged(thread({ status: "idle" }));
    const [stopped, before] = lines();
    expect(stopped).toMatchObject({ title: "Tour arrêté", by: "toi", undone: true, ms: 5_000 });
    expect(before?.title).toBe("Tour en échec");
  });

  it("tells who opened and who merged a pull request, and a closed one as undone", () => {
    const { log, lines } = memoryLog();
    const pr = (state: "open" | "merged" | "closed", number = 7) => ({
      url: `https://github.com/o/r/pull/${number}`,
      number,
      state,
      checks: "none" as const,
    });
    log.start([thread()], []);
    // Opened by its agent after the user allowed it: one line, not a second when GitHub says so.
    log.hint("t1", "approuve");
    log.pullRequestOpened(thread(), "https://github.com/o/r/pull/7", true);
    log.threadChanged(thread({ pr: pr("open") }));
    log.hint("t1", "toi");
    log.threadChanged(thread({ pr: pr("merged") }));
    // Opened outside MoonAgentic, closed on GitHub.
    log.threadChanged(thread({ pr: pr("open", 8) }));
    log.threadChanged(thread({ pr: pr("closed", 8) }));

    expect(lines().map((e) => [e.title, e.by, e.undone ?? false])).toEqual([
      ["PR #8 fermée sans fusion", "github", true],
      ["PR #8 ouverte", "seul", false],
      ["PR #7 fusionnée", "toi", false],
      ["PR #7 ouverte", "approuve", false],
      ["Fil ouvert", "toi", false],
    ]);
  });

  it("says nothing of a pull request the thread took over", () => {
    const { log, lines } = memoryLog();
    log.start([thread()], []);
    log.threadChanged(
      thread({
        workspace: { path: "/w", branch: "b", pullRequest: 9 },
        pr: { url: "https://github.com/o/r/pull/9", number: 9, state: "open", checks: "none" },
      }),
    );
    expect(lines().map((e) => e.title)).toEqual(["Fil ouvert"]);
  });

  it("tells a new version since the last start, not the first one seen", () => {
    const { log, lines } = memoryLog();
    log.versionSeen("0.1.27");
    log.versionSeen("0.1.27");
    expect(lines()).toEqual([]);
    log.versionSeen("0.1.28");
    expect(lines()[0]).toMatchObject({
      kind: "release",
      title: "Mise à jour vers v0.1.28",
      text: "Version précédente : v0.1.27",
    });
  });

  it("leaves out locked projects, and a thread moved into one since", () => {
    const { log, lines, store } = memoryLog();
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-activity-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    store.addProject({ id: "p1", name: "A", path: dir, createdAt: 1 });
    store.addProject({ id: "p2", name: "B", path: dir, createdAt: 1 });
    store.addThread(thread({ id: "t1", projectId: "p1" }));
    log.start([], []);
    log.threadChanged(thread({ id: "t1", projectId: "p1" }));
    log.threadChanged(thread({ id: "t2", projectId: "p2", createdAt: 2_000 }));
    log.github({ state: "signedIn", login: "moon" });

    expect(lines(["p2"]).map((e) => e.threadId ?? e.title)).toEqual([
      "Connecté à GitHub : moon",
      "t1",
    ]);
    store.moveThread("t1", "p2");
    expect(lines(["p2"]).map((e) => e.threadId ?? e.title)).toEqual(["Connecté à GitHub : moon"]);
  });

  it("pages from newest to oldest without losing a line of the same time", () => {
    const { log, lines } = memoryLog();
    log.start([], []);
    for (let i = 0; i < 100; i++) log.device({ state: "revoked", id: `d${i}`, name: `n${i}` });
    const first = log.list({ hidden: [], projectOf: () => undefined });
    expect(first.more).toBe(true);
    const last = first.entries.at(-1)!;
    const next = log.list({
      hidden: [],
      projectOf: () => undefined,
      before: { at: last.at, id: last.id },
    });
    expect(next.more).toBe(false);
    const all = [...first.entries, ...next.entries].map((e) => e.id);
    expect(new Set(all).size).toBe(100);
    expect(lines()).toHaveLength(first.entries.length);
  });
});

class TestClient implements Client {
  readonly messages: ServerMessage[] = [];
  send(message: ServerMessage): void {
    this.messages.push(message);
  }
}

describe("activity history in the hub", () => {
  function setup() {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-test-"));
    mkdirSync(path.join(dir, ".home"));
    const store = new Store(path.join(dir, "state.sqlite"));
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
    });
    const client = new TestClient();
    hub.connect(client);
    const projectId = hub.createProject("demo", dir);
    cleanups.push(async () => {
      await hub.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });
    return { hub, client, projectId };
  }

  it("writes a thread's opening, the user's answer to a request and its turn, hidden once locked", async () => {
    const { hub, client, projectId } = setup();
    const asked = new Promise<{ threadId: string; itemId: string }>((resolve) => {
      const send = client.send.bind(client);
      client.send = (m) => {
        send(m);
        if (m.type === "item" && m.item.kind === "permission" && m.item.outcome === null)
          resolve({ threadId: m.threadId, itemId: m.item.id });
      };
    });
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Corrige la réponse",
    });
    (client as Client).openThreadIds = new Set([threadId]);
    const request = await asked;
    hub.respondToPermission(request.threadId, request.itemId, "allow");
    await hub.whenIdle(threadId);

    const titles = hub.activityPage().entries.map((e) => [e.title, e.by]);
    expect(titles).toEqual([
      ["Tour terminé", "seul"],
      ["Autorisé", "approuve"],
      ["Fil ouvert", "toi"],
    ]);
    // Each line is only a word to the windows: they ask for what they may see.
    expect(client.messages.some((m) => m.type === "history")).toBe(true);

    hub.locks.setPin("123456");
    hub.locks.lock(projectId);
    expect(hub.activityPage().entries).toEqual([]);
  });
});

describe("activity history and secrets", () => {
  it("keeps no token a command allowed or an error held", () => {
    const store = new Store(":memory:");
    cleanups.push(() => store.close());
    const log = new ActivityLog(store);
    log.start([thread()], []);
    log.permission(
      thread(),
      {
        id: "i",
        kind: "permission",
        title: "Lancer GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789 gh pr list",
        options: [],
        outcome: null,
        at: 1,
      },
      { optionId: "allow", name: "Autoriser", kind: "allow_once" },
      false,
    );
    const [line] = log.list({ hidden: [], projectOf: () => undefined }).entries;
    expect(line).toMatchObject({ title: "Autorisé", by: "approuve", access: "supervised" });
    expect(line?.text).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
  });
});
