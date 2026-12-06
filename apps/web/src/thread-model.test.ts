import type { Thread } from "@moonagentic/protocol";
import { describe, expect, it, vi } from "vitest";
import { makeThread } from "./test-helpers.ts";
import { nextModelStep } from "./thread-model.ts";

const thread = (more?: Partial<Thread>) =>
  makeThread({
    id: "t",
    projectId: "p",
    agentId: "claude",
    model: "sonnet",
    settings: { effort: "medium" },
    ...more,
  });

function play(start: Thread, route: Parameters<typeof nextModelStep>[1]) {
  let now = start;
  const [sent, types]: [string[], string[]] = [[], []];
  for (let i = 0; i < 10; i++) {
    const step = nextModelStep(now, route, sent);
    if (step === "done") return { now, types };
    if (step === "wait") throw new Error("waits with nothing on the way");
    sent.push(step.key);
    types.push(step.send.type);
    const m = step.send;
    if (m.type === "thread.switchAgent")
      now = { ...now, agentId: m.agentId, model: undefined, settings: undefined };
    else if (m.type === "thread.setModel") now = { ...now, model: m.model };
    else if (m.type === "thread.setSetting")
      now = { ...now, settings: { ...now.settings, [m.settingId]: m.value } };
  }
  throw new Error("never done");
}

describe("thread model transitions", () => {
  // Neon's reviews of PR #192 and #193.
  it("plays model/agent/effort changes and respects in-flight or busy thread state", () => {
    const same = play(thread(), { agentId: "claude", model: "opus", settings: { effort: "max" } });
    expect(same.types).toEqual(["thread.setModel", "thread.setSetting"]);
    expect(same.now).toMatchObject({ model: "opus", settings: { effort: "max" } });

    const other = play(thread(), { agentId: "codex", model: "gpt", settings: { effort: "high" } });
    expect(other.types).toEqual(["thread.switchAgent", "thread.setModel", "thread.setSetting"]);
    const want = { agentId: "codex", model: "gpt", settings: { effort: "high" } };
    expect(other.now).toMatchObject(want);

    const eff = play(thread(), { agentId: "claude", model: "sonnet", settings: { effort: "low" } });
    expect(eff.types).toEqual(["thread.setSetting"]);

    const opus = { agentId: "claude", model: "opus" };
    expect(nextModelStep(thread({ status: "running" }), opus, [])).toBe("wait");
    expect(nextModelStep(thread(), opus, ["model:opus"])).toBe("wait");
    expect(nextModelStep(thread({ model: "opus" }), opus, ["model:opus"])).toBe("done");

    const keep = { agentId: "claude", model: "sonnet", settings: { effort: "max" } };
    expect(nextModelStep(thread({ model: "haiku" }), keep, ["setting:effort:max"])).toBe("done");

    const sw = { agentId: "codex", model: "gpt", settings: { effort: "max" } };
    const next = nextModelStep(thread({ agentId: "codex", model: "x" }), sw, ["agent:codex"]);
    expect(next).toMatchObject({ key: "model:gpt" });
  });

  it("lets go of what setThreadModel could not send while offline", async () => {
    vi.resetModules();
    const listeners: (() => void)[] = [];
    const sent: unknown[] = [];
    vi.doMock("./connection.ts", () => ({
      connection: {
        getState: () => ({ threads: [thread()] }),
        send: (m: unknown) => (sent.push(m), false),
        subscribe: (l: () => void) => {
          listeners.push(l);
          return () => listeners.splice(listeners.indexOf(l), 1);
        },
      },
    }));
    const { setThreadModel } = await import("./thread-model.ts");
    setThreadModel("t", { agentId: "claude", model: "opus" });
    expect([sent.length, listeners.length]).toEqual([1, 0]);
    vi.doUnmock("./connection.ts");
  });
});
