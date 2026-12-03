import type { ActivityEntry } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { ago, byDay, counts, keeps, matches, metaOf, sentence } from "./activity-view.ts";

const line = (patch: Partial<ActivityEntry>): ActivityEntry => ({
  id: "x",
  at: new Date(2026, 11, 2, 18, 44).getTime(),
  kind: "thread",
  by: "seul",
  title: "Fil ouvert",
  ...patch,
});

describe("Réglages › Activité", () => {
  it("files each line under one filter of who did it, the undone ones apart", () => {
    const lines = [
      line({ by: "seul" }),
      line({ by: "toi" }),
      line({ by: "approuve" }),
      line({ by: "toi", undone: true }),
      line({ by: "github" }),
    ];
    expect(counts(lines)).toEqual({ all: 5, seul: 1, toi: 2, undone: 1 });
    expect(keeps("seul", line({ by: "seul", undone: true }))).toBe(false);
  });

  it("names what happened and to what, a request by what it asked", () => {
    expect(sentence(line({ threadTitle: "Corriger le bouton" }))).toBe(
      "Fil ouvert – Corriger le bouton",
    );
    const asked = line({
      kind: "permission",
      title: "Autorisé",
      text: "git push",
      threadTitle: "T",
    });
    expect(sentence(asked)).toBe("Autorisé : git push");
    expect(metaOf({ ...asked, by: "approuve" }, "ADE")).toEqual(["Approuvé par toi", "T"]);
    expect(metaOf(line({}), "ADE")).toEqual(["Seul", "ADE"]);
  });

  it("finds a line by its words without their accents, or its project", () => {
    expect(matches(line({ threadTitle: "Écran partagé" }), "ecran")).toBe(true);
    expect(matches(line({}), "ade", "ADE")).toBe(true);
    expect(matches(line({}), "zzz")).toBe(false);
  });

  it("groups the lines by day: today, yesterday, then the date", () => {
    const now = new Date(2026, 11, 2, 20, 0).getTime();
    const days = byDay(
      [
        line({ id: "a" }),
        line({ id: "b", at: new Date(2026, 11, 1, 9, 0).getTime() }),
        line({ id: "c", at: new Date(2026, 10, 30, 9, 0).getTime() }),
        line({ id: "d", at: new Date(2025, 10, 30, 9, 0).getTime() }),
      ],
      now,
    );
    expect(days.map((d) => d.label)).toEqual([
      "Aujourd'hui",
      "Hier",
      "Lundi 30 novembre",
      "Dimanche 30 novembre 2025",
    ]);
    expect(ago(now - 12 * 60_000, now)).toBe("il y a 12 min");
  });
});
