import { describe, expect, it } from "vitest";
import { ClientMessage } from "./schemas.ts";

describe("protocol schema compatibility and Unicode search", () => {
  it("accepts thread.restore without expected for cached clients", () => {
    expect(
      ClientMessage.safeParse({
        type: "thread.restore",
        requestId: "r1",
        threadId: "t1",
        itemId: "i1",
      }).success,
    ).toBe(true);
  });

  it("counts Unicode code points rather than UTF-16 code units in search queries", () => {
    const emojis150 = "😀".repeat(150);
    const emojis201 = "😀".repeat(201);
    expect(emojis150.length).toBe(300);
    expect(
      ClientMessage.safeParse({ type: "search", requestId: "s1", query: emojis150 }).success,
    ).toBe(true);
    expect(
      ClientMessage.safeParse({ type: "search", requestId: "s2", query: emojis201 }).success,
    ).toBe(false);
  });
});
