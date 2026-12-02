import type { Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { childrenOf, conversationsByProject, lineStatus, projectOpen } from "./sidebar-tree.ts";

let at = 0;
const thread = (id: string, extra: Partial<Thread> = {}): Thread =>
  ({ id, title: id, projectId: "p", status: "idle", createdAt: at++, ...extra }) as Thread;

describe("lineStatus", () => {
  it("shows a folded review at work or waiting through its reviewers", () => {
    const review = thread("review");
    expect(lineStatus(review, [thread("c1"), thread("c2", { status: "running" })])).toBe("running");
    expect(
      lineStatus(review, [thread("c1", { status: "running" }), thread("r", { status: "waiting" })]),
    ).toBe("waiting");
    expect(lineStatus(review, [thread("c1", { status: "error" })])).toBe("error");
    expect(lineStatus(review, [thread("c1")])).toBeUndefined();
    const queued = thread("q", { status: "running", inLine: true });
    expect(lineStatus(review, [queued])).toBe("queued");
    expect(lineStatus(review, [queued, thread("c2", { status: "running" })])).toBe("running");
  });
});

describe("conversationsByProject", () => {
  it("counts a review once, and a thread whose parent is gone on its own", () => {
    const threads = [
      thread("review"),
      thread("r0", { parentId: "review", role: "reviewer" }),
      thread("r1", { parentId: "review", role: "reviewer" }),
      thread("solo"),
      thread("orphan", { parentId: "deleted" }),
      thread("other", { projectId: "q" }),
    ];
    const byProject = conversationsByProject(threads);
    expect(byProject.get("p")?.map((t) => t.id)).toEqual(["review", "solo", "orphan"]);
    expect(byProject.get("q")?.map((t) => t.id)).toEqual(["other"]);
    expect(
      childrenOf(threads)
        .get("review")
        ?.map((t) => t.id),
    ).toEqual(["r0", "r1"]);
  });

  it("lists threads that name each other as their parent, as a damaged database may hold", () => {
    const threads = [
      thread("a", { parentId: "b" }),
      thread("b", { parentId: "a" }),
      thread("self", { parentId: "self" }),
      thread("c"),
    ];
    expect(
      conversationsByProject(threads)
        .get("p")
        ?.map((t) => t.id),
    ).toEqual(["a", "b", "self", "c"]);
    expect([...childrenOf(threads).keys()]).toEqual([]);
  });
});

describe("projectOpen", () => {
  it("unfolds the only project, and keeps the user's choice", () => {
    expect(projectOpen(undefined, true)).toBe(true);
    expect(projectOpen(undefined, false)).toBe(false);
    expect(projectOpen(false, true)).toBe(false);
    expect(projectOpen(true, false)).toBe(true);
  });
});
