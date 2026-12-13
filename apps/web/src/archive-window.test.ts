import { describe, expect, it } from "vitest";
import { archiveWindow } from "./archive-window.ts";
const items = Array.from({ length: 6000 }, (_, i) => ({
  id: String(i),
  kind: i % 2 ? ("agent" as const) : ("user" as const),
}));
const reader = { threadId: "t", focus: "12", before: 0, after: 0 };

describe("archival conversation excerpts", () => {
  it("shows each target, its context and the live end, cutting only on turn boundaries", () => {
    for (const n of [0, 1, 12, 2985, 3816, 5701]) {
      const { start, gap, tail } = archiveWindow(items, { ...reader, focus: String(n) })!;
      expect(start <= n && gap > n && tail > gap).toBe(true);
      expect([start, gap, tail].map((k) => items[k]?.kind)).toEqual(["user", "user", "user"]);
      expect(gap - start + items.length - tail).toBeLessThan(250);
    }
  });
  it("can uncover both intervals and preserves the exact anchor when history is prepended", () => {
    const r = { ...reader, focus: "2014" };
    const a = archiveWindow(items, r)!;
    expect(archiveWindow(items, { ...r, before: 120, after: 120 })).toEqual({
      start: a.start - 120,
      gap: a.gap + 120,
      tail: a.tail,
    });
    expect(archiveWindow([{ id: "z", kind: "user" }, ...items], r)).toEqual({
      start: a.start + 1,
      gap: a.gap + 1,
      tail: a.tail + 1,
    });
    expect(archiveWindow(items, { ...r, before: 9000, after: 9000 })).toEqual({
      start: 0,
      gap: a.tail,
      tail: a.tail,
    });
  });
  it("keeps ordinary rendering for recent, missing, short or complex results", () => {
    expect(archiveWindow(items, { ...reader, focus: "5990" })).toBeUndefined();
    expect(archiveWindow(items, { ...reader, focus: "nope" })).toBeUndefined();
    expect(archiveWindow(items.slice(0, 999), reader)).toBeUndefined();
    for (const kind of ["plan", "permission", "tool", "thought"] as const) {
      expect(archiveWindow([...items, { id: "hidden", kind }], reader)).toBeUndefined();
    }
  });
});
