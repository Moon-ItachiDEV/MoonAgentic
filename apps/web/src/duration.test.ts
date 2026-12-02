import { describe, expect, it } from "vitest";
import { clock } from "./duration.ts";

describe("clock", () => {
  it("reads as a clock does", () => {
    expect(clock(58_400)).toBe("58 s");
    expect(clock(373_000)).toBe("6 min 13");
    expect(clock(3_840_000)).toBe("1 h 04");
  });
});
