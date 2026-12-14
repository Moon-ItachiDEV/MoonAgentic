// A long thread comes to a screen by its end, a page at a time, and a screen that was away
// gets what changed only.
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Item } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { Hub } from "../src/hub.ts";
import { PAGE_ITEMS, Store } from "../src/store.ts";
import { TimelineLog, TOOL_INLINE_CHARS } from "../src/timeline.ts";
import { TestClient, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

const said = (n: number, kind: "user" | "agent" = "agent"): Item => ({
  id: `m${n}`,
  kind,
  text: `Message ${n}`,
  at: n,
});

/** In-memory store with one thread of `count` messages, user speaking every `turn` items. */
function longThread(count: number, turn = 10) {
  const store = new Store(":memory:");
  cleanup.add(() => store.close());
  store.addProject({ id: "p", name: "Projet", path: "/tmp/pages", createdAt: 1 });
  store.addThread({
    id: "t",
    projectId: "p",
    title: "Long fil",
    agentId: "demo",
    status: "idle",
    permissionMode: "full",
    createdAt: 1,
    updatedAt: 1,
  });
  store.db.exec("BEGIN");
  for (let n = 1; n <= count; n++) store.putItem("t", said(n, n % turn === 1 ? "user" : "agent"));
  store.db.exec("COMMIT");
  return store;
}

const ids = (items: Item[]) => items.map((i) => i.id);
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `m${from + i}`);

describe("a timeline read by pages", () => {
  it("reads a bounded interval and fills the gap without duplicating the live tail", () => {
    const store = longThread(6000, 2);
    const end = store.pageItems("t");
    const start = store.excerptItems("t", end.first, { focus: "m13" });
    expect(ids(start.items)).toEqual(range(1, 120));
    expect(start.excerpt.missing).toBe(5760);
    const middle = store.excerptItems("t", end.first, { focus: "m3001" });
    expect(middle.items).toHaveLength(120);
    expect(middle.earlier).toBe(2940);
    expect(middle.items[60]?.id).toBe("m3001");
    const sequence = ids(start.items);
    let at = start.excerpt;
    while (at.missing) {
      const page = store.excerptItems("t", end.first, { after: at.last });
      expect(page.excerpt.missing).toBeLessThan(at.missing);
      sequence.push(...ids(page.items));
      at = page.excerpt;
    }
    expect([...sequence, ...ids(end.items)]).toEqual(range(1, 6000));
    expect(() => store.excerptItems("other", end.first, { focus: "m13" })).toThrow();
    expect(() => store.excerptItems("t", end.first, { focus: "m6000" })).toThrow();
  });
  it("numbers items, keeps an item's seq on update, and handles short/empty timelines", () => {
    const store = longThread(3);
    expect(store.putItem("t", said(4))).toBe(4);
    const changed: Item = { id: "m2", kind: "agent", text: "Changé", at: 2 };
    expect(store.putItem("t", changed)).toBe(2);
    expect(store.getItemAt("t", "m2")).toEqual({ item: changed, seq: 2 });
    expect(store.getItemAt("t", "absent")).toBeUndefined();

    const full = longThread(PAGE_ITEMS).pageItems("t");
    expect(ids(full.items)).toEqual(range(1, PAGE_ITEMS));
    expect(full).toMatchObject({ first: 1, earlier: 0 });
    expect(longThread(0).pageItems("t")).toEqual({ items: [], first: 0, earlier: 0 });
  });

  it("pages backward from turn boundaries, aligns or cuts long turns, and supports reach", () => {
    const store = longThread(500);
    const end = store.pageItems("t");
    expect(ids(end.items)).toEqual(range(381, 500));
    expect(end).toMatchObject({ first: 381, earlier: 380 });
    expect(end.items[0]?.kind).toBe("user");

    const before = store.pageItems("t", end.first);
    expect(ids(before.items)).toEqual(range(261, 380));
    expect(before).toMatchObject({ first: 261, earlier: 260 });

    const start = store.pageItems("t", 101);
    expect(ids(start.items)).toEqual(range(1, 100));
    expect(start).toMatchObject({ first: 1, earlier: 0 });
    expect(store.pageItems("t", 1)).toEqual({ items: [], first: 1, earlier: 0 });

    // Reach jumps back past target item's turn; items already in page or absent keep normal boundary.
    const short = longThread(600, 2).pageItems("t", 241, "m13");
    expect(short).toMatchObject({ first: 1, earlier: 0 });
    expect(ids(short.items)).toEqual(range(1, 240));
    const reached = store.pageItems("t", 381, "m207");
    expect(ids(reached.items)).toEqual(range(191, 380));
    expect(reached).toMatchObject({ first: 191, earlier: 190 });
    expect(store.pageItems("t", 381, "m300").first).toBe(261);
    expect(store.pageItems("t", 381, "absent").first).toBe(261);

    // Turn alignment (50-item turns) and hard cut (single 1000-item turn).
    expect(longThread(500, 50).pageItems("t")).toMatchObject({ first: 351, earlier: 350 });
    const one = longThread(1000, 5000).pageItems("t");
    expect(one).toMatchObject({ first: 881, earlier: 880 });
    expect(one.items).toHaveLength(PAGE_ITEMS);
  });
});

describe("what changed in a timeline", () => {
  it("tracks touched items since a rev, handles reset, and bounds history to 300 entries", () => {
    const log = new TimelineLog();
    expect(log.since(0)).toEqual([]);
    expect(log.touch("a")).toBe(1);
    expect(log.touch("b")).toBe(2);
    expect(log.touch("a")).toBe(3);
    expect(log.since(0)).toEqual(["b", "a"]);
    expect(log.since(2)).toEqual(["a"]);
    expect(log.since(3)).toEqual([]);
    expect(log.since(4)).toBeUndefined();

    expect(log.reset()).toBe(4);
    expect(log.since(3)).toBeUndefined();
    expect(log.since(4)).toEqual([]);
    log.touch("c");
    expect(log.since(4)).toEqual(["c"]);

    const capped = new TimelineLog();
    for (let n = 1; n <= 301; n++) capped.touch(`i${n}`);
    expect(capped.since(0)).toBeUndefined();
    expect(capped.since(1)).toHaveLength(300);
    for (let n = 0; n < 1000; n++) capped.touch("i301");
    expect(capped.since(1)).toHaveLength(300);
  });
});

describe("a long thread on a screen", () => {
  function setup(count: number) {
    const dir = cleanup.dir("moonagentic-pages-");
    mkdirSync(path.join(dir, ".home"));
    const store = longThread(count);
    store.db.prepare("UPDATE projects SET path = ? WHERE id = 'p'").run(dir);
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
    });
    cleanup.first(() => hub.close());
    const client = new TestClient();
    hub.connect(client);
    return { store, hub, client };
  }

  it("opens on the end of the thread, hands out pages (omitting huge tools), and exports whole", async () => {
    const { store, hub, client } = setup(500);
    store.putItem("t", {
      id: "m300",
      kind: "tool",
      title: "Lire",
      toolKind: "read",
      status: "completed",
      content: [{ type: "text", text: "x".repeat(TOOL_INLINE_CHARS + 1) }],
      at: 300,
    });
    await hub.handle(client, { type: "thread.open", threadId: "t" });
    const opened = client.last("items");
    expect(ids(opened.items)).toEqual(range(381, 500));
    expect(opened).toMatchObject({ first: 381, earlier: 380, rev: 0 });

    await hub.handle(client, { type: "thread.page", requestId: "r1", threadId: "t", before: 381 });
    const page = client.last("page");
    expect(page).toMatchObject({ requestId: "r1", before: 381, first: 261, earlier: 260 });
    expect(ids(page.items)).toEqual(range(261, 380));
    expect(page.items[39]).toMatchObject({ id: "m300", content: [], omitted: 2001 });

    await hub.handle(client, {
      type: "thread.page",
      requestId: "r2",
      threadId: "t",
      before: 261,
      reach: "m42",
    });
    expect(client.last("page")).toMatchObject({ requestId: "r2", first: 31, earlier: 30 });

    await hub.handle(client, {
      type: "thread.page",
      requestId: "r3",
      threadId: "t",
      before: 501,
      size: 1000,
      apart: true,
    });
    const whole = client.last("page");
    expect(whole).toMatchObject({ requestId: "r3", first: 1, earlier: 0, apart: true });
    expect(ids(whole.items)).toEqual(range(1, 500));
    expect(whole.items[299]).toMatchObject({ omitted: 2001 });
    await expect(
      hub.handle(client, { type: "thread.page", requestId: "r4", threadId: "x", before: 1 }),
    ).rejects.toThrow("Fil introuvable");
  });

  it("numbers live items and catches up an away screen with deltas or full reload on reset", async () => {
    const { store, hub, client } = setup(500);
    await hub.handle(client, { type: "thread.open", threadId: "t" });
    const { epoch, first } = client.last("items");
    await hub.handle(client, { type: "thread.leave", threadId: "t" });

    hub.send("t", "Encore une question");
    await hub.whenIdle("t");
    const stored = store.listItems("t");
    expect(stored.length).toBeGreaterThan(502);

    await hub.handle(client, {
      type: "thread.open",
      threadId: "t",
      since: { epoch, rev: 0, first },
    });
    const changes = client.last("changes");
    expect(changes.items.map((c) => c.item.id)).toEqual(ids(stored.slice(500)));
    expect(changes.items.map((c) => c.seq)).toEqual(stored.slice(500).map((_, n) => 501 + n));
    expect(changes.items.at(-1)?.item).toEqual(stored.at(-1));
    expect(changes.rev).toBeGreaterThan(stored.length - 500);
    expect(client.messages.filter((m) => m.type === "items")).toHaveLength(1);

    hub.send("t", "Et une autre");
    await hub.whenIdle("t");
    const live = client.messages.filter((m) => m.type === "item" || m.type === "append");
    expect(live.length).toBeGreaterThan(2);
    expect(live[0]).toMatchObject({ type: "item", seq: stored.length + 1, rev: changes.rev + 1 });
    expect(live.map((m) => m.rev)).toEqual(live.map((_, n) => changes.rev + 1 + n));
    const now = live.at(-1)!.rev;

    await hub.handle(client, {
      type: "thread.open",
      threadId: "t",
      since: { epoch, rev: now, first },
    });
    expect(client.last("changes")).toMatchObject({ items: [], rev: now });

    await hub.switchAgent("t", "demo-2");
    const handoff = store.lastItem("t")!;
    expect(handoff.kind).toBe("handoff");
    await hub.handle(client, {
      type: "thread.open",
      threadId: "t",
      since: { epoch, rev: now, first: store.getItemAt("t", handoff.id)!.seq + 1 },
    });
    expect(client.last("changes").items).toEqual([]);

    const before = client.messages.filter((m) => m.type === "items").length;
    await hub.switchAgent("t", "demo");
    expect(client.messages.filter((m) => m.type === "items")).toHaveLength(before + 1);
    const cut = client.last("items");
    expect(cut.items.some((i) => i.kind === "handoff")).toBe(false);
    for (const since of [
      { epoch, rev: now, first },
      { epoch: "autre", rev: cut.rev, first },
    ]) {
      await hub.handle(client, { type: "thread.open", threadId: "t", since });
    }
    expect(client.messages.filter((m) => m.type === "items")).toHaveLength(before + 3);
    await hub.handle(client, {
      type: "thread.open",
      threadId: "t",
      since: { epoch, rev: cut.rev, first: cut.first },
    });
    expect(client.last("changes")).toMatchObject({ items: [], rev: cut.rev });
  });

  it("rejects thread.page while the thread is being deleted in batches", async () => {
    const { hub, client } = setup(2500);
    const deleting = hub.deleteThread("t");
    await expect(
      hub.handle(client, {
        type: "thread.page",
        requestId: "r-del",
        threadId: "t",
        before: 2501,
        size: 1000,
        apart: true,
      }),
    ).rejects.toThrow("en cours de suppression");
    await deleting;
  });
});
