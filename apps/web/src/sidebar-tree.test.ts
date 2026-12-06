import type { Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { childrenOf, conversationsByProject, lineStatus } from "./sidebar-tree.ts";
import { makeThread } from "./test-helpers.ts";

let at = 0;
const thread = (id: string, extra?: Partial<Thread>) =>
  makeThread({ id, title: id, projectId: "p", createdAt: at++, ...extra });
const ids = (list?: Thread[]) => list?.map((t) => t.id);

describe("sidebar-tree", () => {
  it("resolves lineStatus priority across child reviewers", () => {
    const review = thread("review");
    const run = thread("c2", { status: "running" });
    const queued = thread("q", { status: "running", inLine: true });
    expect(lineStatus(review, [thread("c1"), run])).toBe("running");
    expect(lineStatus(review, [run, thread("r", { status: "waiting" })])).toBe("waiting");
    expect(lineStatus(review, [thread("c1", { status: "error" })])).toBe("error");
    expect(lineStatus(review, [thread("c1")])).toBeUndefined();
    expect(lineStatus(review, [queued])).toBe("queued");
    expect(lineStatus(review, [queued, run])).toBe("running");
  });

  it("groups top-level conversations, children, orphans, and cyclic parent references", () => {
    const threads = [
      thread("review"),
      thread("r0", { parentId: "review", role: "reviewer" }),
      thread("r1", { parentId: "review", role: "reviewer" }),
      thread("solo"),
      thread("orphan", { parentId: "deleted" }),
      thread("other", { projectId: "q" }),
    ];
    const byProject = conversationsByProject(threads);
    expect(ids(byProject.get("p"))).toEqual(["review", "solo", "orphan"]);
    expect(ids(byProject.get("q"))).toEqual(["other"]);
    expect(ids(childrenOf(threads).get("review"))).toEqual(["r0", "r1"]);

    const cyclic = [
      thread("a", { parentId: "b" }),
      thread("b", { parentId: "a" }),
      thread("self", { parentId: "self" }),
      thread("c"),
    ];
    expect(ids(conversationsByProject(cyclic).get("p"))).toEqual(["a", "b", "self", "c"]);
    expect([...childrenOf(cyclic).keys()]).toEqual([]);
  });
});
