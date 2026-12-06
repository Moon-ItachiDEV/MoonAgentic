import type { ActivityEntry } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as AV from "./activity-view.ts";

const at = (y: number, m: number, d: number, h = 9, min = 0) => new Date(y, m, d, h, min).getTime();
const line = (patch: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id: "x",
  at: at(2026, 11, 2, 18, 44),
  kind: "thread",
  by: "seul",
  title: "Fil ouvert",
  ...patch,
});

describe("Réglages › Activité", () => {
  it("counts/filters entries, builds sentences/meta, matches text, and groups by day", () => {
    const bys: ActivityEntry[] = [
      line({ by: "seul" }),
      line({ by: "toi" }),
      line({ by: "approuve" }),
      line({ by: "toi", undone: true }),
      line({ by: "github" }),
    ];
    expect(AV.counts(bys)).toEqual({ all: 5, seul: 1, toi: 2, undone: 1 });
    expect(AV.keeps("seul", line({ by: "seul", undone: true }))).toBe(false);

    const s = AV.sentence(line({ threadTitle: "Corriger le bouton" }));
    expect(s).toBe("Fil ouvert – Corriger le bouton");
    const asked = line({
      kind: "permission",
      title: "Autorisé",
      text: "git push",
      threadTitle: "T",
    });
    expect(AV.sentence(asked)).toBe("Autorisé : git push");
    expect(AV.metaOf({ ...asked, by: "approuve" }, "ADE")).toEqual(["Approuvé par toi", "T"]);
    expect(AV.metaOf(line(), "ADE")).toEqual(["Seul", "ADE"]);

    expect(AV.matches(line({ threadTitle: "Écran partagé" }), "ecran")).toBe(true);
    expect([AV.matches(line(), "ade", "ADE"), AV.matches(line(), "zzz")]).toEqual([true, false]);

    const now = at(2026, 11, 2, 20);
    const dated = [
      line({ id: "a" }),
      line({ id: "b", at: at(2026, 11, 1) }),
      line({ id: "c", at: at(2026, 10, 30) }),
      line({ id: "d", at: at(2025, 10, 30) }),
    ];
    const days = AV.byDay(dated, now).map((d) => d.label);
    expect(days).toEqual(["Aujourd'hui", "Hier", "Lundi 30 novembre", "Dimanche 30 novembre 2025"]);
    expect(AV.ago(now - 12 * 60_000, now)).toBe("il y a 12 min");
  });
});
