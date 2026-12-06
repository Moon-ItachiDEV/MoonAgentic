import type { QueuedMessage } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { queueState, turnUnderWay } from "./queue.ts";

const queue = (n: number): QueuedMessage[] =>
  Array.from({ length: n }, (_, i) => ({ id: `m${i}`, text: `Message ${i}`, at: i }));

describe("messages that wait", () => {
  it("detects active turns and labels queued vs paused states", () => {
    const statuses = ["running", "waiting", "idle", "error"] as const;
    expect(statuses.map((status) => turnUnderWay({ status }))).toEqual([true, true, false, false]);

    expect(queueState({ status: "running" })).toMatchObject({ count: 0, paused: false });
    expect(queueState({ status: "running", queue: queue(1) })).toEqual({
      count: 1,
      label: "En file · 1",
      paused: false,
    });
    expect(queueState({ status: "waiting", queue: queue(3) }).label).toBe("En file · 3");
    expect(queueState({ status: "idle", queue: queue(2) })).toEqual({
      count: 2,
      label: "En attente · 2",
      paused: true,
    });
    const err = queueState({ status: "error", queue: queue(1) });
    expect(err).toEqual({ count: 1, label: "En attente · 1 · tour échoué", paused: true });
  });
});
