import type { MemoryEntry, MemoryGroup, MemoryOverview } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import {
  entryIcon,
  entrySource,
  freshlyUsed,
  freshlyWritten,
  lastActivity,
  searchGroups,
  shortWhen,
  writtenToday,
} from "./memory-view.ts";
import { initialState, reduce } from "./state.ts";

const entry = (id: string, text: string, extra: Partial<MemoryEntry> = {}): MemoryEntry => ({
  id,
  source: "moon",
  text,
  scope: "p",
  scopeLabel: "Projet",
  forget: true,
  move: true,
  ...extra,
});
const group = (id: string, entries: MemoryEntry[]): MemoryGroup => ({
  id,
  title: id,
  kind: "project",
  entries,
});
const view = (groups: MemoryGroup[]): MemoryOverview => ({ groups, review: [], scopes: [] });

describe("Réglages › Mémoire", () => {
  it("asks again each time the server says a note changed", () => {
    const once = reduce(initialState, { type: "memoryChanged" });
    expect(reduce(once, { type: "memoryChanged" }).memoryRev).toBe(2);
  });

  it("finds notes by their words, without accents, and keeps only the groups that have some", () => {
    const groups = [
      group("a", [entry("1", "Écrire en français"), entry("2", "Tags en minuscules")]),
      group("b", [
        entry("3", "Note", { file: { name: "equipe.md", path: "/x/equipe.md", modifiedAt: 1 } }),
      ]),
    ];
    expect(searchGroups(groups, "  ")).toBe(groups);
    expect(searchGroups(groups, "ecrire FRANCAIS").map((g) => g.entries.map((e) => e.id))).toEqual([
      ["1"],
    ]);
    expect(searchGroups(groups, "équipe").map((g) => g.id)).toEqual(["b"]);
    expect(searchGroups(groups, "rien")).toEqual([]);
  });

  it("flashes only the notes given to an agent since the last read", () => {
    const before = view([group("a", [entry("1", "Un", { uses: 2 }), entry("2", "Deux")])]);
    const after = view([
      group("a", [
        entry("1", "Un", { uses: 3 }),
        entry("2", "Deux"),
        entry("3", "Trois", { uses: 1 }),
      ]),
    ]);
    expect(freshlyUsed(undefined, after)).toEqual([]);
    expect(freshlyUsed(before, after)).toEqual(["1", "3"]);
  });

  it("says where each note comes from", () => {
    expect([
      entryIcon(entry("1", "x", { learned: { by: "user" } })),
      entrySource(entry("1", "x", { learned: { by: "user" } })),
    ]).toEqual(["person", "Toi"]);
    expect(entrySource(entry("1", "x", { learned: { by: "coordinator" } }))).toBe("Coordinateur");
    const file = entry("1", "x", {
      learned: { by: "agent", agent: "Claude Code" },
      file: { name: "role.md", path: "/m/role.md", modifiedAt: 1 },
    });
    expect([entryIcon(file), entrySource(file)]).toEqual(["file", "role.md"]);
    // A note older than the page has no author: nothing is said of it.
    expect([entryIcon(entry("1", "x")), entrySource(entry("1", "x"))]).toEqual(["book", ""]);
  });

  it("writes how long ago short enough for the end of a line", () => {
    const now = 10 * 24 * 3600_000;
    expect(shortWhen(now - 20_000, now)).toBe("maintenant");
    expect(shortWhen(now - 5 * 60_000, now)).toBe("5 min");
    expect(shortWhen(now - 3 * 3600_000, now)).toBe("3 h");
    expect(shortWhen(now - 2 * 24 * 3600_000, now)).toBe("2 j");
  });

  it("brings in live the notes written or reworded since the last read, not those only read", () => {
    const before = view([group("a", [entry("1", "Un"), entry("2", "Deux")])]);
    const after = view([
      group("a", [
        entry("1", "Un", { uses: 4 }),
        entry("2", "Deux, mieux dit"),
        entry("3", "Trois"),
      ]),
    ]);
    expect(freshlyWritten(undefined, after)).toEqual([]);
    expect(freshlyWritten(before, after)).toEqual(["2", "3"]);
  });

  it("marks what was written since midnight, and ends a line with the last thing that happened", () => {
    const noon = new Date(2026, 11, 2, 12).getTime();
    const morning = new Date(2026, 11, 2, 8).getTime();
    const yesterday = new Date(2026, 11, 1, 23, 50).getTime();
    expect(writtenToday(entry("1", "x", { learned: { by: "user", at: morning } }), noon)).toBe(
      true,
    );
    expect(writtenToday(entry("1", "x", { learned: { by: "user", at: yesterday } }), noon)).toBe(
      false,
    );
    const file = { name: "a.md", path: "/a.md", modifiedAt: morning };
    expect(writtenToday(entry("1", "x", { file }), noon)).toBe(true);
    // A note older than the page says no time: it is not « today ».
    expect(writtenToday(entry("1", "x"), noon)).toBe(false);
    expect(lastActivity(entry("1", "x", { file, lastUsed: yesterday }))).toBe(morning);
    expect(
      lastActivity(entry("1", "x", { learned: { by: "user", at: yesterday }, lastUsed: noon })),
    ).toBe(noon);
    expect(lastActivity(entry("1", "x"))).toBeUndefined();
  });
});
