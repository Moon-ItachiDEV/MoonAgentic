import type { MemoryEntry, MemoryGroup, MemoryOverview } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as M from "./memory-view.ts";
import { initialState, reduce } from "./state.ts";

const entry = (id: string, text = "x", extra: Partial<MemoryEntry> = {}): MemoryEntry => ({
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
const view = (...entries: MemoryEntry[]): MemoryOverview => ({
  groups: [group("a", entries)],
  review: [],
  scopes: [],
});

describe("Réglages › Mémoire", () => {
  it("bumps memoryRev, searches groups, detects fresh entries, and formats sources/ages/today labels", () => {
    const s = reduce(reduce(initialState, { type: "memoryChanged" }), { type: "memoryChanged" });
    expect(s.memoryRev).toBe(2);

    const groups = [
      group("a", [entry("1", "Écrire en français"), entry("2", "Tags en minuscules")]),
      group("b", [
        entry("3", "Note", { file: { name: "equipe.md", path: "/x/equipe.md", modifiedAt: 1 } }),
      ]),
    ];
    expect(M.searchGroups(groups, "  ")).toBe(groups);
    expect(
      M.searchGroups(groups, "ecrire FRANCAIS").map((g) => g.entries.map((e) => e.id)),
    ).toEqual([["1"]]);
    expect(M.searchGroups(groups, "équipe").map((g) => g.id)).toEqual(["b"]);
    expect(M.searchGroups(groups, "rien")).toEqual([]);

    const useBefore = view(entry("1", "Un", { uses: 2 }), entry("2", "Deux"));
    const useAfter = view(
      entry("1", "Un", { uses: 3 }),
      entry("2", "Deux"),
      entry("3", "Trois", { uses: 1 }),
    );
    const wBefore = view(entry("1", "Un"), entry("2", "Deux"));
    const wAfter = view(
      entry("1", "Un", { uses: 4 }),
      entry("2", "Deux, mieux dit"),
      entry("3", "Trois"),
    );
    expect(M.freshlyUsed(undefined, useAfter)).toEqual([]);
    expect(M.freshlyUsed(useBefore, useAfter)).toEqual(["1", "3"]);
    expect(M.freshlyWritten(undefined, wAfter)).toEqual([]);
    expect(M.freshlyWritten(wBefore, wAfter)).toEqual(["2", "3"]);

    const userNote = entry("1", "x", { learned: { by: "user" } });
    const fileNote = entry("1", "x", {
      learned: { by: "agent", agent: "Claude Code" },
      file: { name: "role.md", path: "/m/role.md", modifiedAt: 1 },
    });
    expect([M.entryIcon(userNote), M.entrySource(userNote)]).toEqual(["person", "Toi"]);
    expect(M.entrySource(entry("1", "x", { learned: { by: "coordinator" } }))).toBe("Coordinateur");
    expect([M.entryIcon(fileNote), M.entrySource(fileNote)]).toEqual(["file", "role.md"]);
    expect([M.entryIcon(entry("1")), M.entrySource(entry("1"))]).toEqual(["book", ""]);

    const now = 10 * 24 * 3600_000;
    const ages = [20_000, 5 * 60_000, 3 * 3600_000, 2 * 24 * 3600_000];
    expect(ages.map((d) => M.shortWhen(now - d, now))).toEqual([
      "maintenant",
      "5 min",
      "3 h",
      "2 j",
    ]);

    const noon = new Date(2026, 11, 2, 12).getTime();
    const morning = new Date(2026, 11, 2, 8).getTime();
    const yesterday = new Date(2026, 11, 1, 23, 50).getTime();
    const file = { name: "a.md", path: "/a.md", modifiedAt: morning };
    expect(M.writtenToday(entry("1", "x", { learned: { by: "user", at: morning } }), noon)).toBe(
      true,
    );
    expect(M.writtenToday(entry("1", "x", { learned: { by: "user", at: yesterday } }), noon)).toBe(
      false,
    );
    expect(M.writtenToday(entry("1", "x", { file }), noon)).toBe(true);
    expect(M.writtenToday(entry("1"), noon)).toBe(false);
    expect(M.todayLabel(entry("1", "x", { file }), noon)).toBe("Modifiée à 08:00");
    expect(
      M.todayLabel(entry("1", "x", { learned: { by: "user", at: noon - 20_000 } }), noon),
    ).toBe("Ajoutée à l'instant");
  });
});
