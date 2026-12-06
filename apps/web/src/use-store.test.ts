import { describe, expect, it } from "vitest";
import { initialState, reduce } from "./state.ts";
import { makeAgentItem, makeProject, makeSnapshot, makeThread } from "./test-helpers.ts";
import { nextShellState } from "./use-store.ts";

describe("nextShellState", () => {
  it("keeps shell reference across append/item updates and replaces it when a shell field changes", () => {
    const snapshot = makeSnapshot({
      projects: [makeProject({ name: "Demo", path: "/demo" })],
      threads: [makeThread({ title: "Fil 1", status: "running", permissionMode: "full" })],
    });
    const base = reduce(initialState, { type: "snapshot", snapshot });
    const loaded = reduce(base, {
      type: "items",
      threadId: "t1",
      items: [makeAgentItem("a1", "Bonjour", 1)],
      epoch: "e1",
      rev: 1,
      first: 1,
      earlier: 0,
    });

    const s0 = nextShellState(undefined, loaded);
    const afterAppend = reduce(loaded, {
      type: "append",
      threadId: "t1",
      itemId: "a1",
      text: " le monde",
      rev: 2,
    });
    expect(afterAppend).not.toBe(loaded);
    expect(nextShellState(s0, afterAppend)).toBe(s0);

    const item = makeAgentItem("a2", "Suite", 2);
    const afterItem = reduce(afterAppend, { type: "item", threadId: "t1", item, seq: 2, rev: 3 });
    expect(nextShellState(s0, afterItem)).toBe(s0);

    const thread = { ...loaded.threads[0]!, status: "idle" as const };
    const s1 = nextShellState(s0, reduce(loaded, { type: "thread", thread }));
    expect(s1).not.toBe(s0);
    expect(s1.threads[0]!.status).toBe("idle");
  });
});
