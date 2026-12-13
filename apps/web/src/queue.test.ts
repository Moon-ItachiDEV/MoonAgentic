import { queueRevision, queueTurns, type QueuedMessage } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { queueState, turnUnderWay } from "./queue.ts";

const queue = (n: number): QueuedMessage[] =>
  Array.from({ length: n }, (_, i) => ({ id: `m${i}`, text: `Message ${i}`, at: i }));

describe("messages that wait", () => {
  it("groups consecutive coordinator briefs and invalidates previews on handoff", () => {
    for (const helper of [undefined, "test"])
      for (const agentId of ["demo", "relay"])
        for (const from of ["coordinator", "bot", "hermes"] as const) {
          const messages = queue(4);
          messages[0]!.from = from;
          messages[1]!.from = "coordinator";
          const t = {
            id: "thread",
            projectId: "p",
            status: "idle" as const,
            permissionMode: "full" as const,
            helper,
            agentId,
            queue: messages,
          };
          expect(queueTurns(messages)).toEqual(
            from === "coordinator" ? [1, 1, 2, 3] : [1, 2, 3, 4],
          );
          expect(queueRevision(t)).not.toBe(queueRevision({ ...t, model: "new" }));
          expect(queueRevision(t)).not.toBe(queueRevision({ ...t, agentId: "next" }));
          expect(queueRevision(t)).not.toBe(queueRevision({ ...t, queue: messages.toReversed() }));
          expect(queueRevision(t)).not.toBe(queueRevision({ ...t, status: "running" }));
          expect(queueRevision(t)).not.toBe(queueRevision({ ...t, projectId: "another" }));
          expect(queueRevision(t)).not.toBe(queueRevision({ ...t, permissionMode: "supervised" }));
          expect(queueRevision(t)).not.toBe(
            queueRevision({
              ...t,
              suspension: { id: "stop", at: 1, resume: "queue", state: "requested" },
            }),
          );
          expect(queueRevision(t)).not.toContain("Message ");
        }
  });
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
