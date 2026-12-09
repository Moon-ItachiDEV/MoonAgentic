import type { Item, Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { isReviewerThread, reviewerFeed } from "./reviewer-feed.ts";
import { makeAgentItem, makeThread, makeUserItem } from "./test-helpers.ts";

const reviewer = makeThread({
  id: "t",
  projectId: "p",
  title: "t",
  role: "reviewer",
  parentId: "review",
});
const user = (id: string, byTeam = false): Item => ({
  ...makeUserItem(id, id, 0),
  ...(byTeam ? { byTeam: true as const } : {}),
});
const agent = (id: string) => makeAgentItem(id, id, 0);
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
const perm = (id: string): Item => ({
  id,
  kind: "permission",
  title: id,
  options: [],
  outcome: null,
  at: 0,
});
const det = (key: string, ...indices: number[]) => ({ kind: "detail", key, indices });
const row = (index: number, clamp?: true) => ({ kind: "item", index, ...(clamp ? { clamp } : {}) });

describe("reviewerFeed", () => {
  it.each<[string, Item[], unknown[]]>([
    [
      "folds brief and steps, clamping last answer",
      [user("brief", true), agent("a1"), tool("read"), perm("ok?"), agent("a2")],
      [det("brief", 0, 1, 2), row(3), row(4, true)],
    ],
    [
      "keeps user message and unclamped answer, folding tools only",
      [user("brief", true), agent("done"), user("why?"), tool("grep"), agent("because")],
      [det("brief", 0), row(1, true), row(2), det("grep", 3), row(4)],
    ],
    [
      "keeps agent question visible",
      [user("brief", true), tool("ask", true)],
      [det("brief", 0), row(1)],
    ],
    [
      "folds consecutive review turns while clamping each turn's last word",
      [user("brief", true), agent("p"), user("again", true), tool("t"), agent("h")],
      [det("brief", 0), row(1, true), det("again", 2, 3), row(4, true)],
    ],
    [
      "preserves detail order between user answers",
      [user("brief", true), user("why?"), agent("I check"), tool("read"), agent("here")],
      [det("brief", 0), row(1), row(2), det("read", 3), row(4)],
    ],
    [
      "places steps after a permission below it",
      [user("brief", true), tool("a"), perm("ok?"), tool("b"), tool("c")],
      [det("brief", 0, 1), row(2), det("b", 3, 4)],
    ],
    [
      "keeps user-cancelled turn marker visible",
      [user("brief", true), tool("a"), { id: "c1", kind: "cancelled", at: 0 }],
      [det("brief", 0, 1), row(2)],
    ],
  ])("%s", (_name, items, expected) => {
    expect(reviewerFeed(reviewer, items)).toEqual(expected);
  });

  it("handles legacy unmarked first brief, truncated timelines, and isReviewerThread", () => {
    const items = [user("old brief"), agent("ok")];
    expect([reviewerFeed(reviewer, items)[0], reviewerFeed(reviewer, items, true)[0]]).toEqual([
      det("old brief", 0),
      row(0),
    ]);
    expect([
      isReviewerThread(makeThread()),
      isReviewerThread(makeThread({ prReview: {} } as Partial<Thread>)),
      isReviewerThread(reviewer),
    ]).toEqual([false, false, true]);
  });
});
