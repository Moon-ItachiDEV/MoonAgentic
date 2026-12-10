// What the server takes from a window for the settings kept for every device.
import { ClientMessage } from "@moonagentic/protocol/schemas";
import { describe, expect, it } from "vitest";

const ok = (message: unknown) => ClientMessage.safeParse(message).success;

describe("settings kept by the server", () => {
  it("accepts valid thread defaults and rejects invalid or removed team messages", () => {
    const m = { agentId: "claude" };
    const team = { requestId: "r", projectId: "p", task: "t", lead: m, coder: m, coders: 1 };
    const start = { type: "team.start", ...team, permissionMode: "full" };
    expect(ok({ type: "defaults.set", permissionMode: "full" })).toBe(true);
    expect(ok({ type: "defaults.set", isolated: false })).toBe(true);
    expect(ok({ type: "defaults.set", permissionMode: "root" })).toBe(false);
    expect(ok({ type: "project.reorder", order: ["p2", "p1"] })).toBe(true);
    expect(ok({ type: "project.reorder", order: [] })).toBe(true);
    expect(ok({ type: "project.reorder", order: [""] })).toBe(false);
    expect(ok({ type: "project.reorder", order: "p1" })).toBe(false);
    expect(ok({ type: "teamPresets.set", presets: null })).toBe(false);
    expect(ok(start)).toBe(false);
    expect(ok({ type: "team.stop", threadId: "t" })).toBe(false);
  });
});
