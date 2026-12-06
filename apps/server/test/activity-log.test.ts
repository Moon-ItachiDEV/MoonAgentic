import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { ActivityLog } from "../src/activity-log.ts";
import { Agents } from "../src/agents.ts";
import { Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { TestClient, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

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
  cleanup.add(() => store.close());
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
  it("writes down existing threads and devices once at their real dates", () => {
    const { log, store, lines } = memoryLog();
    const devices = [{ id: "d1", name: "iPhone", createdAt: 500 }];
    log.start(
      [
        thread(),
        thread({ id: "t2", openedBy: "coord", createdAt: 2_000 }),
        thread({ id: "c", kind: "coordinator" }),
        thread({ id: "b", bot: "hermes" }),
        thread({ id: "r", parentId: "t1", role: "reviewer" }),
      ],
      devices,
    );
    new ActivityLog(store).start([thread({ id: "t3", createdAt: 3_000 })], devices);
    expect(lines().map((e) => [e.title, e.by, e.at])).toEqual([
      ["Fil ouvert", "seul", 2_000],
      ["Fil ouvert", "toi", 1_000],
      ["Appareil associé : iPhone", "toi", 500],
    ]);
  });

  it("records turn completion with duration, failure with error, and user stops once", () => {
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
    log.stoppedByUser("t1");
    log.threadChanged(thread({ status: "idle" }));
    const [stopped, before] = lines();
    expect(stopped).toMatchObject({ title: "Tour arrêté", by: "toi", undone: true, ms: 5_000 });
    expect(before?.title).toBe("Tour en échec");
  });

  it("tracks PR opens, merges, closes, ignores takeover PRs and non-work threads", () => {
    const { log, lines } = memoryLog();
    const pr = (state: "open" | "merged" | "closed", number = 7) => ({
      url: `https://github.com/o/r/pull/${number}`,
      number,
      state,
      checks: "none" as const,
    });
    const coord = thread({ id: "c1", kind: "coordinator" });
    log.start([thread(), coord], []);

    // Non-work coordinator handover, permission, PR open, and takeover PR are ignored.
    log.threadChanged({ ...coord, kind: undefined, archived: true });
    log.permission(
      coord,
      { id: "p", kind: "permission", title: "cmd", options: [], outcome: null, at: 1 },
      { optionId: "allow", name: "Autoriser", kind: "allow_once" },
      false,
    );
    log.pullRequestOpened(coord, "https://github.com/o/r/pull/12", true);
    const takeover = memoryLog();
    takeover.log.start([thread()], []);
    takeover.log.threadChanged(
      thread({
        workspace: { path: "/w", branch: "b", pullRequest: 9 },
        pr: pr("open", 9),
      }),
    );
    expect(takeover.lines().map((e) => e.title)).toEqual(["Fil ouvert"]);

    log.hint("t1", "approuve", "open");
    log.pullRequestOpened(thread(), "https://github.com/o/r/pull/7", true);
    log.threadChanged(thread({ pr: pr("open") }));
    log.hint("t1", "toi", "merge");
    log.threadChanged(thread({ pr: pr("merged") }));
    log.threadChanged(thread({ pr: pr("open", 8) }));
    log.threadChanged(thread({ pr: pr("closed", 8) }));
    log.threadChanged(thread({ pr: pr("merged", 9) }));

    expect(lines().map((e) => [e.title, e.by, e.undone ?? false])).toEqual([
      ["PR #9 fusionnée", "github", false],
      ["PR #8 fermée sans fusion", "github", true],
      ["PR #8 ouverte", "seul", false],
      ["PR #7 fusionnée", "toi", false],
      ["PR #7 ouverte", "approuve", false],
      ["Fil ouvert", "toi", false],
    ]);
  });

  it("logs version upgrades (not first version) and redacts secrets in permission titles", () => {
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
    expect(lines()[0]).toMatchObject({ title: "Autorisé", by: "approuve", access: "supervised" });
    expect(lines()[0]?.text).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
  });

  it("leaves out locked projects (including moved/deleted threads) and pages past hidden or same-time rows", () => {
    const { log, lines, store } = memoryLog();
    const dir = cleanup.dir("moonagentic-activity-");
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
    store.deleteThread("t1");
    expect(lines(["p2"]).map((e) => e.threadId ?? e.title)).toEqual(["Connecté à GitHub : moon"]);

    // Paging past 70 hidden moved-thread rows still reaches the older visible entry.
    for (let i = 0; i < 70; i++) {
      store.addActivity({
        id: `m:${i}`,
        at: 20_000 + i,
        kind: "run",
        by: "seul",
        title: `Tour ${i}`,
        projectId: "p1",
        threadId: "t-hidden",
      });
    }
    const page = log.list({
      hidden: ["p2"],
      projectOf: (id) => (id === "t-hidden" ? "p2" : undefined),
    });
    expect(page.entries.map((e) => e.title)).toEqual(["Connecté à GitHub : moon"]);
    expect(page.more).toBe(false);

    // Paging 100 entries sharing the same timestamp loses none.
    const paged = memoryLog();
    paged.log.start([], []);
    for (let i = 0; i < 100; i++)
      paged.log.device({ state: "revoked", id: `d${i}`, name: `n${i}` });
    const first = paged.log.list({ hidden: [], projectOf: () => undefined });
    expect(first.more).toBe(true);
    const last = first.entries.at(-1)!;
    const next = paged.log.list({
      hidden: [],
      projectOf: () => undefined,
      before: { at: last.at, id: last.id },
    });
    expect(next.more).toBe(false);
    expect(new Set([...first.entries, ...next.entries].map((e) => e.id)).size).toBe(100);
    expect(paged.lines()).toHaveLength(first.entries.length);
  });
});

describe("activity history in the hub", () => {
  it("writes a thread's opening, permission answer and turn, and suppresses broadcasts once locked", async () => {
    const dir = cleanup.dir("moonagentic-test-");
    mkdirSync(path.join(dir, ".home"));
    const store = new Store(":memory:");
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
    });
    cleanup.first(async () => {
      await hub.close();
      store.close();
    });
    const client = new TestClient();
    hub.connect(client);
    const projectId = hub.createProject("demo", dir);

    const asked = client.next(
      (m) => m.type === "item" && m.item.kind === "permission" && m.item.outcome === null,
    );
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Corrige la réponse",
    });
    client.openThreadIds = new Set([threadId]);
    const request = (await asked) as Extract<
      typeof asked extends Promise<infer T> ? T : never,
      { type: "item" }
    >;
    hub.respondToPermission(request.threadId, request.item.id, "allow");
    await hub.whenIdle(threadId);

    expect(hub.activityPage().entries.map((e) => [e.title, e.by])).toEqual([
      ["Tour terminé", "seul"],
      ["Autorisé", "approuve"],
      ["Fil ouvert", "toi"],
    ]);
    expect(client.messages.some((m) => m.type === "history")).toBe(true);

    hub.locks.setPin("123456");
    hub.locks.lock(projectId);
    expect(hub.activityPage().entries).toEqual([]);
    const beforePings = client.messages.filter((m) => m.type === "history").length;
    await hub.setArchived(threadId, true);
    expect(client.messages.filter((m) => m.type === "history").length).toBe(beforePings);
  });
});
