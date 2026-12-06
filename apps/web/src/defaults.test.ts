import { describe, expect, it } from "vitest";
import { resolveDefaults, withChoice } from "./defaults.ts";

describe("defaults of a new thread", () => {
  it("resolves server/device/fallback defaults and applies fresh local choices briefly", () => {
    const full = { permissionMode: "full", isolated: false } as const;
    const sup = { permissionMode: "supervised", isolated: true } as const;
    expect(resolveDefaults(full, {})).toEqual(full);
    expect(resolveDefaults(sup, { permissionMode: "full" })).toEqual(sup);
    expect(resolveDefaults(null, { permissionMode: "full" })).toEqual({
      permissionMode: "full",
      isolated: true,
    });
    expect(resolveDefaults(null, {})).toEqual(sup);

    const server = { permissionMode: "full", isolated: true } as const;
    const choice = { change: { permissionMode: "supervised" } as const, at: 1000 };
    // The answer is on its way: a message sent now goes supervised, as asked.
    expect(withChoice(server, choice, 1200)).toEqual(sup);
    // No choice, or one the server never took up: the server's word.
    expect([withChoice(server, null, 1200), withChoice(server, choice, 7000)]).toEqual([
      server,
      server,
    ]);
  });
});
