import type { MoonBranch } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { branchNote, deletedLine } from "./branch-cleanup.ts";

const b0: MoonBranch = { name: "moon/x-aaaaaa", at: 0, state: "merged", ahead: 0 };
const note = (over: Partial<MoonBranch>, want: string) =>
  expect(branchNote({ ...b0, ...over })).toBe(want);

describe("branch cleanup wording", () => {
  it("describes branch state/usage and summarizes deleted vs kept counts", () => {
    note({}, "Aucun fil ne s'en sert");
    note({ thread: { id: "t", title: "Corrige", archived: true } }, "Fil « Corrige », archivé");
    note(
      { state: "inUse", thread: { id: "t", title: "Corrige" } },
      "Le fil « Corrige » travaille dessus",
    );
    note({ state: "inUse" }, "Ouverte dans un dossier de travail");
    note({ state: "unmerged", ahead: 1 }, "1 commit pas fusionné");
    const unm = { state: "unmerged" as const, ahead: 3, thread: { id: "t", title: "A" } };
    note(unm, "3 commits pas fusionnés · fil « A »");

    expect(deletedLine(1, 0)).toBe("1 branche supprimée.");
    expect(deletedLine(4, 0)).toBe("4 branches supprimées.");
    expect(deletedLine(2, 1)).toBe("2 branches supprimées, 1 branche gardée :");
    expect(deletedLine(0, 2)).toBe("Rien n'a été supprimé, 2 branches gardées :");
  });
});
