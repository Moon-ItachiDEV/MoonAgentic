import type { Item } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { mascotExpression } from "./mascot.ts";

const tool = (toolKind: string, title: string, status: "in_progress" | "completed" | "failed") =>
  ({ id: "t", kind: "tool", title, toolKind, status, content: [], at: 0 }) as Item;
const perm = (title: string) =>
  ({ id: "p", kind: "permission", title, outcome: null, at: 0 }) as unknown as Item;

describe("the moon's face", () => {
  it("reflects reading, coding, review, testing, success, error, and idle states", () => {
    const cases: [Item | undefined, string][] = [
      [tool("read", "Read src/a.ts", "in_progress"), "reading"],
      [tool("search", "grep foo", "in_progress"), "reading"],
      [tool("edit", "Edit src/a.ts", "in_progress"), "coding"],
      [{ id: "a", kind: "agent", text: "…", at: 0 }, "coding"],
      [{ id: "b", kind: "thought", text: "…", at: 0 }, "review"],
      [tool("execute", "pnpm test", "in_progress"), "testing"],
      [tool("execute", "pnpm test", "completed"), "success"],
      [tool("execute", "pnpm test", "failed"), "error"],
      [tool("edit", "Edit src/a.ts", "failed"), "error"],
      // A command that is not a test run does not earn a smile.
      [tool("execute", "git status", "completed"), "coding"],
      [undefined, "idle"],
      [perm("Modifier a.ts ?"), "idle"],
    ];
    for (const [item, want] of cases) expect(mascotExpression(item)).toBe(want);
  });
});
