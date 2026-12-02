import type { Item, Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { isReviewerThread, reviewerFeed } from "./reviewer-feed.ts";

const thread = (extra: Partial<Thread> = {}): Thread =>
  ({ id: "t", title: "t", projectId: "p", status: "idle", ...extra }) as Thread;
const user = (id: string, byTeam = false): Item => ({
  id,
  kind: "user",
  text: id,
  ...(byTeam ? { byTeam: true as const } : {}),
  at: 0,
});
const agent = (id: string): Item => ({ id, kind: "agent", text: id, at: 0 });
const tool = (id: string, questions = false): Item => ({
  id,
  kind: "tool",
  title: id,
  toolKind: "read",
  status: "completed",
  content: [],
  ...(questions ? { questions: [{ question: "?", options: ["a"] }] } : {}),
  at: 0,
});
const permission = (id: string): Item => ({
  id,
  kind: "permission",
  title: id,
  options: [],
  outcome: null,
  at: 0,
});

describe("reviewerFeed", () => {
  it("folds a reviewer's brief and steps, and keeps its last word cut short", () => {
    const items = [user("brief", true), agent("a1"), tool("read"), permission("ok?"), agent("a2")];
    expect(reviewerFeed(thread({ role: "reviewer", parentId: "review" }), items)).toEqual([
      { kind: "detail", key: "brief", indices: [0, 1, 2] },
      { kind: "item", index: 3 },
      { kind: "item", index: 4, clamp: true },
    ]);
  });

  it("keeps the user's own message and every answer to it, folding only the tools", () => {
    const items = [
      user("brief", true),
      agent("done"),
      user("why?"),
      tool("grep"),
      agent("because"),
    ];
    expect(reviewerFeed(thread({ role: "reviewer", parentId: "review" }), items)).toEqual([
      { kind: "detail", key: "brief", indices: [0] },
      { kind: "item", index: 1, clamp: true },
      { kind: "item", index: 2 },
      { kind: "detail", key: "grep", indices: [3] },
      { kind: "item", index: 4 },
    ]);
  });

  it("takes a reviewer's first message for the review's, from before the mark", () => {
    const items = [user("old brief"), agent("ok")];
    expect(reviewerFeed(thread({ role: "reviewer", parentId: "review" }), items)[0]).toEqual({
      kind: "detail",
      key: "old brief",
      indices: [0],
    });
    // The end of a longer thread does not start with the thread's first message.
    expect(reviewerFeed(thread({ role: "reviewer", parentId: "review" }), items, true)[0]).toEqual({
      kind: "item",
      index: 0,
    });
  });

  it("keeps a question the agent asks in sight", () => {
    const items = [user("brief", true), tool("ask", true)];
    expect(reviewerFeed(thread({ role: "reviewer", parentId: "review" }), items)).toEqual([
      { kind: "detail", key: "brief", indices: [0] },
      { kind: "item", index: 1 },
    ]);
  });

  it("is only for a review's reviewers", () => {
    expect(isReviewerThread(thread())).toBe(false);
    expect(isReviewerThread(thread({ prReview: {} } as Partial<Thread>))).toBe(false);
    expect(isReviewerThread(thread({ role: "reviewer", parentId: "review" }))).toBe(true);
  });
});

describe("reviewerFeed, turn after turn", () => {
  it("folds the review's turns that follow each other, keeping each one's last word", () => {
    const items = [user("brief", true), agent("p"), user("again", true), tool("t"), agent("h")];
    expect(reviewerFeed(thread({ role: "reviewer", parentId: "review" }), items)).toEqual([
      { kind: "detail", key: "brief", indices: [0] },
      { kind: "item", index: 1, clamp: true },
      { kind: "detail", key: "again", indices: [2, 3] },
      { kind: "item", index: 4, clamp: true },
    ]);
  });
});

describe("reviewerFeed keeps the order things happened in", () => {
  it("puts the detail between the answers it came between", () => {
    const items = [
      user("brief", true),
      user("why?"),
      agent("I check"),
      tool("read"),
      agent("here"),
    ];
    expect(reviewerFeed(thread({ role: "reviewer", parentId: "review" }), items)).toEqual([
      { kind: "detail", key: "brief", indices: [0] },
      { kind: "item", index: 1 },
      { kind: "item", index: 2 },
      { kind: "detail", key: "read", indices: [3] },
      { kind: "item", index: 4 },
    ]);
  });

  it("puts the steps after a permission below it, where the work goes on", () => {
    const items = [user("brief", true), tool("a"), permission("ok?"), tool("b"), tool("c")];
    expect(reviewerFeed(thread({ role: "reviewer", parentId: "review" }), items)).toEqual([
      { kind: "detail", key: "brief", indices: [0, 1] },
      { kind: "item", index: 2 },
      { kind: "detail", key: "b", indices: [3, 4] },
    ]);
  });
});
