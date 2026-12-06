import type { Item } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { light, TOOL_INLINE_CHARS } from "../src/timeline.ts";

type Tool = Extract<Item, { kind: "tool" }>;
const t0 = { id: "t1", kind: "tool", title: "Lire", toolKind: "read" } as const;
const tool = (content: Tool["content"]): Tool => ({ ...t0, status: "completed", at: 1, content });

describe("what the timeline carries", () => {
  it("keeps small tools inline, omits large text/diff payloads without mutating, leaves other items", () => {
    const small = tool([{ type: "text", text: "x".repeat(TOOL_INLINE_CHARS) }]);
    expect(light(small)).toBe(small);

    const large = tool([{ type: "text", text: "x".repeat(TOOL_INLINE_CHARS + 1) }]);
    expect(light(large)).toEqual({ ...large, content: [], omitted: TOOL_INLINE_CHARS + 1 });
    // The copy alone is lighter: what is stored keeps everything.
    expect(large.content).toHaveLength(1);

    // A change to a file counts both sides, and several small pieces add up.
    const d1 = {
      type: "diff" as const,
      path: "a.ts",
      oldText: "a".repeat(1200),
      newText: "b".repeat(1200),
    };
    expect(light(tool([d1]))).toMatchObject({ content: [], omitted: 2404 });
    const t900 = { type: "text" as const, text: "y".repeat(900) };
    expect(light(tool([t900, t900, t900]))).toMatchObject({ content: [], omitted: 2700 });
    const created = tool([{ type: "diff", path: "neuf.ts", oldText: null, newText: "ok" }]);
    expect(light(created)).toBe(created);

    const answer: Item = { id: "a1", kind: "agent", text: "z".repeat(50_000), at: 1 };
    expect(light(answer)).toBe(answer);
  });
});
