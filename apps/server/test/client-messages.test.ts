// What the server takes from a window for the settings kept for every device.
import { ClientMessage } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";

const ok = (message: unknown) => ClientMessage.safeParse(message).success;

describe("settings kept by the server", () => {
  it("takes the defaults of a new thread, nothing else", () => {
    expect(ok({ type: "defaults.set", permissionMode: "full" })).toBe(true);
    expect(ok({ type: "defaults.set", isolated: false })).toBe(true);
    expect(ok({ type: "defaults.set", permissionMode: "root" })).toBe(false);
  });

  it("refuses what the teams of agents sent, since removed", () => {
    const member = { agentId: "claude" };
    expect(ok({ type: "teamPresets.set", presets: null })).toBe(false);
    expect(
      ok({
        type: "team.start",
        requestId: "r",
        projectId: "p",
        task: "t",
        lead: member,
        coder: member,
        coders: 1,
        permissionMode: "full",
      }),
    ).toBe(false);
    expect(ok({ type: "team.stop", threadId: "t" })).toBe(false);
  });
});
