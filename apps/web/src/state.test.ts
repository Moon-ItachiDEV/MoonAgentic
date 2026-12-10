import {
  type Item,
  packSnapshot,
  type ServerMessage,
  type Snapshot,
  type Thread,
} from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { initialState, reduce } from "./state.ts";
import { makeBot, makeProject, makeSnapshot, makeThread, makeUserItem } from "./test-helpers.ts";

const thr = (id: string, over: Partial<Thread> = {}) =>
  makeThread({ id, projectId: "p", title: id, ...over });
const snap = (over: Partial<Snapshot> = {}): ServerMessage => ({
  type: "snapshot",
  snapshot: makeSnapshot(over),
});
const opened = (threadId: string, items: Item[], first = 1, earlier = 0, rev = 0) => ({
  type: "items" as const,
  threadId,
  items,
  first,
  earlier,
  epoch: "e1",
  rev,
});
const apply = (s: typeof initialState, ...msgs: ServerMessage[]) => msgs.reduce(reduce, s);
const u = makeUserItem;

describe("client state", () => {
  it("applies snapshots, keeps newest thread first, unpacks commands, and drops removed/locked state", () => {
    const s = apply(
      initialState,
      snap({ threads: [thr("a")] }),
      { type: "thread", thread: thr("b") },
      { type: "thread", thread: thr("a", { pinned: true }) },
    );
    expect([s.ready, s.threads.map((t) => `${t.id}:${!!t.pinned}`)]).toEqual([
      true,
      ["b:false", "a:true"],
    ]);

    const listed = [{ name: "revue", description: "Relit" }];
    const packed = packSnapshot(
      makeSnapshot({
        threads: [thr("a", { commands: listed }), thr("b"), thr("c", { commands: [...listed] })],
      }),
    );
    const unpacked = reduce(initialState, { type: "snapshot", snapshot: packed });
    expect(unpacked.threads.map((t) => t.commands)).toEqual([listed, undefined, listed]);
    expect([unpacked.threads.some((t) => "commandList" in t), "commandLists" in unpacked]).toEqual([
      false,
      false,
    ]);

    const projects = [
      makeProject({ id: "p", name: "p", path: "/p" }),
      makeProject({ id: "q", name: "q", path: "/q" }),
    ];
    let r = apply(
      initialState,
      snap({
        projects,
        projectOrder: ["q", "p"],
        threads: [thr("a"), thr("b"), thr("c", { projectId: "q" })],
      }),
      opened("a", [u("u1", "Un")]),
      opened("b", [u("u2", "Deux")]),
      { type: "threadRemoved", threadId: "a" },
    );
    expect([r.threads.map((t) => t.id), r.items.a, Object.keys(r.held), r.projectOrder]).toEqual([
      ["b", "c"],
      undefined,
      ["b"],
      ["q", "p"],
    ]);
    r = reduce(r, { type: "projectOrder", order: ["p", "q"] });
    expect(r.projectOrder).toEqual(["p", "q"]);
    r = reduce(r, { type: "projectRemoved", projectId: "p" });
    expect([
      r.projects.map((p) => p.id),
      r.projectOrder,
      r.threads.map((t) => t.id),
      r.held,
    ]).toEqual([["q"], ["q"], ["c"], {}]);

    let locked = apply(
      initialState,
      snap({ threads: [thr("a"), thr("b")] }),
      opened("a", [u("u1", "Secret")]),
      opened("b", [u("u2", "Public")]),
      { type: "review", threadId: "a", files: [] },
    );
    expect(locked.lockPin).toBe(false);
    locked = reduce(locked, snap({ threads: [thr("b")], lockPin: true }));
    expect([
      locked.lockPin,
      Object.keys(locked.items),
      Object.keys(locked.held),
      locked.reviews,
    ]).toEqual([true, ["b"], ["b"], {}]);
  });

  it("streams appends keeping refs, merges changes, and prepends earlier pages", () => {
    const texts = (s: typeof initialState) => s.items.t?.map((i) => ("text" in i ? i.text : ""));
    const a1: Item = { id: "a1", kind: "agent", text: "Bon", at: 2 };
    let s = apply(initialState, opened("t", [u("u1", "Un")]), {
      type: "item",
      threadId: "t",
      item: a1,
      seq: 2,
      rev: 1,
    });
    const before = s.items.t!;
    s = reduce(s, { type: "append", threadId: "t", itemId: "a1", text: "jour", rev: 2 });
    expect([texts(s), s.items.t?.[0] === before[0]]).toEqual([["Un", "Bonjour"], true]);
    expect(s.held.t).toEqual({ first: 1, earlier: 0, epoch: "e1", rev: 2 });

    const beforeMiss = s.items.t;
    const afterMiss = reduce(s, {
      type: "append",
      threadId: "t",
      itemId: "unknown",
      text: "x",
      rev: 3,
    });
    expect([afterMiss.items.t === beforeMiss, afterMiss.held.t?.rev]).toEqual([true, 3]);
    expect(reduce(s, { type: "item", threadId: "x", item: u("u", "x"), seq: 1, rev: 1 })).toBe(s);

    const oldItem: ServerMessage = {
      type: "item",
      threadId: "t",
      item: u("u7", "7"),
      seq: 7,
      rev: 1,
    };
    let p = apply(initialState, opened("t", [u("u41", "41"), u("u42", "42")], 41, 40), oldItem);
    expect([texts(p), p.held.t?.rev]).toEqual([["41", "42"], 1]);

    const ch = [
      { item: u("u3", "3 bis"), seq: 3 },
      { item: u("u42", "42 bis"), seq: 42 },
      { item: u("u43", "43"), seq: 43 },
    ];
    p = reduce(p, { type: "changes", threadId: "t", items: ch, rev: 5 });
    expect(texts(p)).toEqual(["41", "42 bis", "43"]);
    expect(p.held.t).toMatchObject({ first: 41, earlier: 40, rev: 5 });

    const page: ServerMessage = {
      type: "page",
      requestId: "r",
      threadId: "t",
      items: [u("u39", "39"), u("u40", "40")],
      before: 41,
      first: 39,
      earlier: 38,
    };
    p = reduce(p, page);
    expect(texts(p)).toEqual(["39", "40", "41", "42 bis", "43"]);
    expect(p.held.t).toMatchObject({ first: 39, earlier: 38, rev: 5 });
    expect(reduce(p, page)).toBe(p);

    p = reduce(p, { type: "item", threadId: "t", item: u("u39", "39 bis"), seq: 39, rev: 6 });
    expect(texts(p)?.[0]).toBe("39 bis");
    p = reduce(p, { ...opened("t", [u("u43", "43")], 43, 42), rev: 9 });
    expect(texts(p)).toEqual(["43"]);
    expect(p.held.t).toEqual({ first: 43, earlier: 42, epoch: "e1", rev: 9 });
  });

  it("tracks reviews, notices, storageError, githubLogin, skillRuns, and bots", () => {
    let s = reduce(initialState, { type: "review", threadId: "t", files: [], omitted: 3 });
    expect(s.reviews.t).toEqual({ files: [], omitted: 3 });
    expect(reduce(s, { type: "error", requestId: "r", message: "x" }).notice).toBeNull();
    s = reduce(s, { type: "error", message: "Oups" });
    expect(s.notice).toBe("Oups");
    expect(reduce(s, { type: "files", requestId: "r", files: ["a"] })).toBe(s);

    const full = "Disque plein : plus rien n'est enregistré";
    expect(initialState.storageError).toBeNull();
    let st = reduce(initialState, { type: "storage", error: full });
    expect(st.storageError).toBe(full);
    st = reduce(st, { type: "storage", error: null });
    expect(st.storageError).toBeNull();
    st = reduce(st, snap({ storageError: full }));
    expect([st.storageError, reduce(st, snap()).storageError]).toEqual([full, null]);

    const lowRam = "Mémoire vive presque saturée (1,0 Go libres sur 16,0 Go)";
    expect(initialState.memoryNotice).toBeNull();
    let mr = reduce(initialState, { type: "memoryNotice", notice: lowRam });
    expect(mr.memoryNotice).toBe(lowRam);
    mr = reduce(mr, { type: "memoryNotice", notice: null });
    expect(mr.memoryNotice).toBeNull();
    mr = reduce(mr, snap({ memoryNotice: lowRam }));
    expect([mr.memoryNotice, reduce(mr, snap()).memoryNotice]).toEqual([lowRam, null]);

    const started = { command: "npx impeccable install", startedAt: 1 };
    let g = apply(
      initialState,
      { type: "githubLogin", state: "done", login: "moon" },
      { type: "done", requestId: "r" },
      { type: "files", requestId: "r", files: [] },
    );
    expect(g.githubLogin).toEqual({ seq: 1, state: "done", login: "moon" });
    g = apply(
      g,
      { type: "githubLogin", state: "cancelled" },
      { type: "skillRun", runId: "r1", started },
      { type: "skillRun", runId: "r1", output: "Detected harnesses:\n" },
    );
    expect(g.githubLogin).toEqual({ seq: 2, state: "cancelled" });
    expect(g.skillRuns.r1).toEqual({ output: "Detected harnesses:\n", started });
    const run2 = {
      runId: "r2",
      command: "npx x",
      projectId: "p",
      startedAt: 2,
      output: "fin",
      ended: { code: 0, added: [], changed: [] },
    };
    g = reduce(g, { type: "skills", requestId: "q", skills: [], runs: [run2] });
    expect(Object.keys(g.skillRuns)).toEqual(["r2"]);
    expect(g.skillRuns.r2!.started).toEqual({ command: "npx x", projectId: "p", startedAt: 2 });
    expect(reduce(g, { type: "skillRun", runId: "r2", dismissed: true }).skillRuns).toEqual({});

    const nova = makeBot({ id: "b1", name: "Nova", profile: "nova", threadId: "t1" });
    expect(initialState.bots).toEqual([]);
    let b = reduce(initialState, snap({ bots: [nova] }));
    expect(b.bots.map((x) => x.name)).toEqual(["Nova"]);
    b = reduce(b, { type: "bots", bots: [{ ...nova, name: "Atlas" }] });
    expect([b.bots.map((x) => x.name), reduce(b, snap()).bots]).toEqual([["Atlas"], []]);
    const revs = apply(
      initialState,
      { type: "botRoutinesChanged", botId: "b1" },
      { type: "botRoutinesChanged", botId: "b1" },
      { type: "botRoutinesChanged", botId: "b2" },
    );
    expect(revs.botRoutinesRev).toEqual({ b1: 2, b2: 1 });
  });
});
