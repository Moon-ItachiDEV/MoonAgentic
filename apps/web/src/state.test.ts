import {
  type Bot,
  type Item,
  packSnapshot,
  type ServerMessage,
  type Thread,
} from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { initialState, reduce } from "./state.ts";

const thread = (id: string, title = id): Thread => ({
  id,
  projectId: "p",
  title,
  agentId: "demo",
  status: "idle",
  permissionMode: "supervised",
  createdAt: 1,
  updatedAt: 1,
});
const user = (id: string, text: string): Item => ({ id, kind: "user", text, at: 1 });
/** A timeline as it comes on opening: from its item numbered `first`, `earlier` ones before. */
const opened = (threadId: string, items: Item[], first = 1, earlier = 0) =>
  ({ type: "items", threadId, items, first, earlier, epoch: "e1", rev: 0 }) satisfies ServerMessage;

describe("client state", () => {
  it("takes the snapshot, then keeps the newest thread first", () => {
    let state = reduce(initialState, {
      type: "snapshot",
      snapshot: {
        coordinator: { routes: {} },
        favorites: {},
        requests: [],
        questions: [],
        mcpServers: [],
        agents: [],
        projects: [],
        threads: [thread("a")],
        quotas: [],
      },
    });
    expect(state.ready).toBe(true);
    state = reduce(state, { type: "thread", thread: thread("b") });
    state = reduce(state, { type: "thread", thread: { ...thread("a"), pinned: true } });
    expect(state.threads.map((t) => [t.id, !!t.pinned])).toEqual([
      ["b", false],
      ["a", true],
    ]);
  });

  it("gives each thread its own commands back from a snapshot that sent each list once", () => {
    const listed = [{ name: "revue", description: "Relit" }];
    const state = reduce(initialState, {
      type: "snapshot",
      snapshot: packSnapshot({
        coordinator: { routes: {} },
        favorites: {},
        requests: [],
        questions: [],
        mcpServers: [],
        agents: [],
        projects: [],
        threads: [
          { ...thread("a"), commands: listed },
          thread("b"),
          { ...thread("c"), commands: [...listed] },
        ],
        quotas: [],
      }),
    });
    expect(state.threads.map((t) => t.commands)).toEqual([listed, undefined, listed]);
    expect(state.threads.some((t) => "commandList" in t)).toBe(false);
    expect("commandLists" in state).toBe(false);
  });

  it("forgets a deleted thread, and a removed project with its threads", () => {
    let state = reduce(initialState, {
      type: "snapshot",
      snapshot: {
        coordinator: { routes: {} },
        favorites: {},
        requests: [],
        questions: [],
        mcpServers: [],
        agents: [],
        projects: [
          { id: "p", name: "p", path: "/p", createdAt: 1 },
          { id: "q", name: "q", path: "/q", createdAt: 1 },
        ],
        threads: [thread("a"), thread("b"), { ...thread("c"), projectId: "q" }],
        quotas: [],
      },
    });
    state = reduce(state, opened("a", [user("u1", "Un")]));
    state = reduce(state, opened("b", [user("u2", "Deux")]));
    state = reduce(state, { type: "threadRemoved", threadId: "a" });
    expect(state.threads.map((t) => t.id)).toEqual(["b", "c"]);
    expect(state.items.a).toBeUndefined();
    expect(Object.keys(state.held)).toEqual(["b"]);
    state = reduce(state, { type: "projectRemoved", projectId: "p" });
    expect(state.projects.map((p) => p.id)).toEqual(["q"]);
    expect(state.threads.map((t) => t.id)).toEqual(["c"]);
    expect(state.held).toEqual({});
  });

  it("leaves nothing of the threads a new snapshot leaves out, as when a project is locked", () => {
    const snapshot = (threads: Thread[], lockPin?: boolean) =>
      ({
        type: "snapshot",
        snapshot: {
          coordinator: { routes: {} },
          favorites: {},
          requests: [],
          questions: [],
          mcpServers: [],
          agents: [],
          projects: [],
          threads,
          quotas: [],
          ...(lockPin ? { lockPin } : {}),
        },
      }) satisfies ServerMessage;
    let state = reduce(initialState, snapshot([thread("a"), thread("b")]));
    expect(state.lockPin).toBe(false);
    state = reduce(state, opened("a", [user("u1", "Secret")]));
    state = reduce(state, opened("b", [user("u2", "Public")]));
    state = reduce(state, { type: "review", threadId: "a", files: [] });
    state = reduce(state, snapshot([thread("b")], true));
    expect(state.lockPin).toBe(true);
    expect(Object.keys(state.items)).toEqual(["b"]);
    expect(Object.keys(state.held)).toEqual(["b"]);
    expect(state.reviews).toEqual({});
  });

  it("adds items at the end and streams text into the right one", () => {
    let state = reduce(initialState, opened("t", [user("u1", "Un")]));
    state = reduce(state, {
      type: "item",
      threadId: "t",
      item: { id: "a1", kind: "agent", text: "Bon", at: 2 },
      seq: 2,
      rev: 1,
    });
    const beforeAppend = state.items.t!;
    state = reduce(state, { type: "append", threadId: "t", itemId: "a1", text: "jour", rev: 2 });
    expect(state.items.t?.map((i) => ("text" in i ? i.text : ""))).toEqual(["Un", "Bonjour"]);
    // Untouched items keep their exact reference so memoized rows stay still during streaming.
    expect(state.items.t?.[0]).toBe(beforeAppend[0]);
    // The mark to come back with follows what was taken in.
    expect(state.held.t).toEqual({ first: 1, earlier: 0, epoch: "e1", rev: 2 });
    // An append targeting an unknown item still updates rev without cloning the timeline.
    const itemsBeforeMissing = state.items.t;
    const afterMissing = reduce(state, {
      type: "append",
      threadId: "t",
      itemId: "unknown",
      text: "x",
      rev: 3,
    });
    expect(afterMissing.items.t).toBe(itemsBeforeMissing);
    expect(afterMissing.held.t?.rev).toBe(3);
    // A thread not open here is not tracked item by item.
    expect(
      reduce(state, { type: "item", threadId: "x", item: user("u", "x"), seq: 1, rev: 1 }),
    ).toBe(state);
  });

  it("holds the end of a long timeline, and takes the pages before it", () => {
    const texts = (s: typeof initialState) => s.items.t?.map((i) => ("text" in i ? i.text : ""));
    // Items 1 to 40 stay on the server.
    let state = reduce(initialState, opened("t", [user("u41", "41"), user("u42", "42")], 41, 40));
    // An old item that changes is not the timeline's next one: it stays where it is.
    state = reduce(state, { type: "item", threadId: "t", item: user("u7", "7"), seq: 7, rev: 1 });
    expect(texts(state)).toEqual(["41", "42"]);
    expect(state.held.t?.rev).toBe(1);
    // One held changes in place, a new one comes at the end.
    state = reduce(state, {
      type: "changes",
      threadId: "t",
      items: [
        { item: user("u3", "3 bis"), seq: 3 },
        { item: user("u42", "42 bis"), seq: 42 },
        { item: user("u43", "43"), seq: 43 },
      ],
      rev: 5,
    });
    expect(texts(state)).toEqual(["41", "42 bis", "43"]);
    expect(state.held.t).toMatchObject({ first: 41, earlier: 40, rev: 5 });

    // The page just before what is held goes before it.
    const page: ServerMessage = {
      type: "page",
      requestId: "r",
      threadId: "t",
      items: [user("u39", "39"), user("u40", "40")],
      before: 41,
      first: 39,
      earlier: 38,
    };
    state = reduce(state, page);
    expect(texts(state)).toEqual(["39", "40", "41", "42 bis", "43"]);
    expect(state.held.t).toMatchObject({ first: 39, earlier: 38, rev: 5 });
    // The same page again, or one for another place, changes nothing.
    expect(reduce(state, page)).toBe(state);
    // Now that it is held, item 39 changes in place.
    state = reduce(state, {
      type: "item",
      threadId: "t",
      item: user("u39", "39 bis"),
      seq: 39,
      rev: 6,
    });
    expect(texts(state)?.[0]).toBe("39 bis");
    // The timeline sent again replaces what was held.
    state = reduce(state, { ...opened("t", [user("u43", "43")], 43, 42), rev: 9 });
    expect(texts(state)).toEqual(["43"]);
    expect(state.held.t).toEqual({ first: 43, earlier: 42, epoch: "e1", rev: 9 });
  });

  it("keeps reviews, and shows errors only when no request waits for them", () => {
    let state = reduce(initialState, {
      type: "review",
      threadId: "t",
      files: [],
      omitted: 3,
    });
    expect(state.reviews.t).toEqual({ files: [], omitted: 3 });
    expect(reduce(state, { type: "error", requestId: "r", message: "x" }).notice).toBeNull();
    state = reduce(state, { type: "error", message: "Oups" });
    expect(state.notice).toBe("Oups");
    // Replies to requests change nothing by themselves.
    expect(reduce(state, { type: "files", requestId: "r", files: ["a"] })).toBe(state);
  });

  it("knows when the server saves nothing, from the snapshot or from the news of it", () => {
    const full = "Disque plein : plus rien n'est enregistré";
    const snapshot = {
      coordinator: { routes: {} },
      favorites: {},
      requests: [],
      questions: [],
      mcpServers: [],
      agents: [],
      projects: [],
      threads: [],
      quotas: [],
    };
    expect(initialState.storageError).toBeNull();
    let state = reduce(initialState, { type: "storage", error: full });
    expect(state.storageError).toBe(full);
    state = reduce(state, { type: "storage", error: null });
    expect(state.storageError).toBeNull();
    // A screen that connects meanwhile learns it from its snapshot, and a later one unlearns it.
    state = reduce(state, { type: "snapshot", snapshot: { ...snapshot, storageError: full } });
    expect(state.storageError).toBe(full);
    expect(reduce(state, { type: "snapshot", snapshot }).storageError).toBeNull();
  });
});

describe("githubLogin", () => {
  it("numbers each sign-in ending, and other replies leave it alone", () => {
    let state = reduce(initialState, { type: "githubLogin", state: "done", login: "moon" });
    expect(state.githubLogin).toEqual({ seq: 1, state: "done", login: "moon" });
    state = reduce(state, { type: "done", requestId: "r" });
    state = reduce(state, { type: "files", requestId: "r", files: [] });
    expect(state.githubLogin?.seq).toBe(1);
    state = reduce(state, { type: "githubLogin", state: "cancelled" });
    expect(state.githubLogin).toEqual({ seq: 2, state: "cancelled" });
  });

  it("keeps the commands installing skills the server sends, and drops one put away", () => {
    let state = reduce(initialState, {
      type: "skillRun",
      runId: "r1",
      started: { command: "npx impeccable install", startedAt: 1 },
    });
    state = reduce(state, { type: "skillRun", runId: "r1", output: "Detected harnesses:\n" });
    expect(state.skillRuns.r1).toEqual({
      output: "Detected harnesses:\n",
      started: { command: "npx impeccable install", startedAt: 1 },
    });
    // A reload: the list the server keeps takes the place of what was known.
    state = reduce(state, {
      type: "skills",
      requestId: "q",
      skills: [],
      runs: [
        {
          runId: "r2",
          command: "npx x",
          projectId: "p",
          startedAt: 2,
          output: "fin",
          ended: { code: 0, added: [], changed: [] },
        },
      ],
    });
    expect(Object.keys(state.skillRuns)).toEqual(["r2"]);
    expect(state.skillRuns.r2!.started).toEqual({ command: "npx x", projectId: "p", startedAt: 2 });
    state = reduce(state, { type: "skillRun", runId: "r2", dismissed: true });
    expect(state.skillRuns).toEqual({});
  });
});

describe("bots", () => {
  it("takes them from the snapshot, then from each change", () => {
    const nova: Bot = {
      id: "b1",
      name: "Nova",
      shape: "rond",
      color: "bleu",
      profile: "nova",
      threadId: "t1",
      personality: "",
      accesses: [],
      notify: true,
      createdAt: 1,
    };
    const empty = {
      coordinator: { routes: {} },
      favorites: {},
      requests: [],
      questions: [],
      mcpServers: [],
      agents: [],
      projects: [],
      threads: [],
      quotas: [],
    };
    expect(initialState.bots).toEqual([]);
    let state = reduce(initialState, { type: "snapshot", snapshot: { ...empty, bots: [nova] } });
    expect(state.bots.map((b) => b.name)).toEqual(["Nova"]);
    state = reduce(state, { type: "bots", bots: [{ ...nova, name: "Atlas" }] });
    expect(state.bots.map((b) => b.name)).toEqual(["Atlas"]);
    // A server without bots says none.
    expect(reduce(state, { type: "snapshot", snapshot: empty }).bots).toEqual([]);
  });

  it("counts each change of a bot's routines, so its pages ask for them again", () => {
    let state = reduce(initialState, { type: "botRoutinesChanged", botId: "b1" });
    state = reduce(state, { type: "botRoutinesChanged", botId: "b1" });
    state = reduce(state, { type: "botRoutinesChanged", botId: "b2" });
    expect(state.botRoutinesRev).toEqual({ b1: 2, b2: 1 });
  });
});
