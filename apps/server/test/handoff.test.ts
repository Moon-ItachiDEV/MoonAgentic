import { handoffRevision, type Thread } from "@moonagentic/protocol";
import { expect, it } from "vitest";
import { verifyHandoff, type Handoff } from "../src/hub/handoff.ts";

const options = (...ids: string[]) => ids.map((id) => ({ id, name: id }));
const stages = ["agent", "model", "mode", "effort"];
it.each(Array.from({ length: 12 }, (_, i) => i))(
  "restarts at the first divergence in transfer %i, even on a silent refusal or a changed earlier step",
  async (index) => {
    for (const stop of stages) {
      let t: Thread = {
        id: "t",
        title: "T",
        permissionMode: "supervised",
        projectId: "p",
        agentId: "old",
        model: "old",
        status: "idle",
        createdAt: 1,
        updatedAt: 1,
      };
      const agentId = "provider-" + index,
        model = "model-" + index;
      const want: Handoff = {
        type: "thread.handoff",
        threadId: t.id,
        expected: handoffRevision(t),
        requestId: "req",
        agentId,
        model,
        targetName: "provider",
        settings: { effort: "high" },
        planning: true,
        confirmHistory: true,
      };
      const calls: string[] = [];
      let refusal = true;
      const apply = (stage: string, patch: Partial<Thread>) => {
        calls.push(stage);
        if (refusal && stage === stop) {
          if (index % 2) throw new Error("refus");
          return;
        }
        t = { ...t, ...patch };
      };
      const observe = async () => ({
        model: t.model,
        settings: [
          {
            id: "mode",
            kind: "mode" as const,
            current: t.settings?.mode ?? "agent",
            choices: options("agent", "plan"),
          },
          {
            id: "effort",
            kind: "effort" as const,
            current: t.settings?.effort ?? "low",
            choices: options("low", "high"),
          },
        ],
      });
      const ctl: Parameters<typeof verifyHandoff>[1] = {
        read: () => t,
        name: () => "provider",
        allows: () => true,
        planning: () => true,
        open: observe,
        current: observe,
        switch: async () => apply("agent", { agentId, model: "original" }),
        model: async (m) => apply("model", { model: m }),
        setting: async (k, v) => apply(k, { settings: { ...t.settings, [k]: v } }),
      };
      expect(await verifyHandoff(want, ctl)).toMatchObject({
        phase: stop,
        error: expect.any(String),
      });
      expect(calls.splice(0)).toEqual(stages.slice(0, stages.indexOf(stop) + 1));
      refusal = false;
      expect(await verifyHandoff({ ...want, expected: handoffRevision(t) }, ctl)).toMatchObject({
        phase: "done",
        planning: true,
        agentId,
        model,
        settings: { mode: "plan", effort: "high" },
      });
      expect(calls.splice(0)).toEqual(stages.slice(stages.indexOf(stop)));
      t = { ...t, settings: { mode: "plan", effort: "low" } };
      const reply = await verifyHandoff(
        { ...want, expected: handoffRevision(t) },
        {
          ...ctl,
          setting: async () => {
            t = { ...t, model: "reverted", settings: { mode: "plan", effort: "high" } };
          },
        },
      );
      expect(reply).toMatchObject({ phase: "model", model: "reverted", error: expect.any(String) });
    }
  },
);
