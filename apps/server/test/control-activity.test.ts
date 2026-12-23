import type { Thread, WorkSuspension } from "@moonagentic/protocol";
import { expect, it } from "vitest";
import { activityRows, selectActivity } from "../src/hub/control-activity.ts";

it("never confirms a running, delegated or disconnected unacknowledged turn", () => {
  const t: Thread = {
    id: "t",
    title: "A",
    projectId: "p",
    agentId: "demo",
    permissionMode: "supervised",
    createdAt: 1,
    updatedAt: 2,
    status: "idle",
  };
  for (const state of ["confirmed", "requested", "unknown"] as WorkSuspension["state"][]) {
    for (const active of [true, false])
      for (const pending of [true, false])
        for (const helper of ["h", undefined]) {
          const [row] = activityRows(
            [{ ...t, suspension: { id: "hold", at: 1, state, resume: "turn" } }],
            [],
            () => ({ busy: false, active, pending, helper }),
          );
          expect(row?.state === "confirmed").toBe(state === "confirmed" && !active && !helper);
          if (state === "requested" && !pending) expect(row?.state).toBe("unknown");
          if (row && row.state !== "confirmed")
            expect(() =>
              selectActivity([row], { confirm: true, mode: "resume", rows: [row] }),
            ).toThrow();
        }
  }
});
