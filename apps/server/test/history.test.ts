import type { Item } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { historyBefore, projectMemoryContext } from "../src/history.ts";

const name = (id: string) => id;

describe("historyBefore and projectMemoryContext", () => {
  it("labels user/system/bot senders, moved notices, short conversations, and memory context", () => {
    const withMarkers = historyBefore(
      [
        { id: "u0", kind: "user", text: "Une question", at: 1 },
        { id: "m", kind: "moved", projectId: "p", name: "MoonAgentic", at: 2 },
        { id: "c", kind: "cancelled", at: 2 },
        { id: "u1", kind: "user", text: "Suite", at: 3 },
      ],
      "u1",
      name,
      undefined,
      { threadId: "t" },
    );
    expect(withMarkers).toContain("(La conversation a été déplacée dans le projet MoonAgentic.)");
    expect(withMarkers).toContain("(Tour arrêté par l'utilisateur.)");

    const user = (id: string, text: string, more: Partial<Extract<Item, { kind: "user" }>> = {}) =>
      ({ id, kind: "user", text, at: 1, ...more }) as Item;
    const told = historyBefore(
      [
        user("u1", "Le brief", { from: "coordinator" }),
        user("u2", "Un message de Veille", { from: "bot", fromBot: "veille" }),
        user("u3", "La consigne de la revue", { byTeam: true }),
        user("u4", "Continue l'objectif", { from: "goal" }),
        user("u5", "Corrige la CI", { from: "pr" }),
        user("u6", "Les remarques", { from: "remarks" }),
        user("u7", "Nouvelles des fils", { from: "threads" }),
        user("u8", "Écrit sur Discord", { from: "hermes" }),
        user("u9", "Écrit ici"),
        user("u10", "la suite"),
      ],
      "u10",
      name,
    )!;
    expect([...told.matchAll(/^Utilisateur[^:]* : (.*)$/gm)].map((m) => m[1])).toEqual([
      "Écrit sur Discord",
      "Écrit ici",
    ]);
    for (const expected of [
      "Coordinateur du projet (pas l'utilisateur lui-même) : Le brief",
      "Un autre bot (pas l'utilisateur lui-même) : Un message de Veille",
      "Moteur de MoonAgentic : La consigne de la revue",
      "MoonAgentic (objectif, relance automatique) : Continue l'objectif",
      "MoonAgentic (pull request, correction automatique) : Corrige la CI",
      "MoonAgentic (pull request, remarques de relecture) : Les remarques",
      "MoonAgentic : Nouvelles des fils",
    ]) {
      expect(told).toContain(expected);
    }

    const short = historyBefore(
      [
        { id: "u0", kind: "user", text: "Demande initiale", at: 1 },
        { id: "a0", kind: "agent", text: "Première réponse", at: 2 },
        { id: "u1", kind: "user", text: "Suite", at: 3 },
      ],
      "u1",
      name,
      undefined,
      { threadId: "t-1" },
    )!;
    expect(short).toContain("Utilisateur : Demande initiale");
    expect(short).toContain("Agent : Première réponse");
    expect(short).not.toContain("omis");
    expect(short).not.toContain("coupé");
    expect(short.match(/Utilisateur : Demande initiale/g)).toHaveLength(1);

    expect(projectMemoryContext("")).toBeUndefined();
    expect(projectMemoryContext("   \n\t  ")).toBeUndefined();
    const formatted = projectMemoryContext("- Toujours lancer pnpm test\n")!;
    expect(formatted).toContain("Mémoire partagée du projet");
    expect(formatted).toContain("- Toujours lancer pnpm test");
  });

  it("preserves original request when truncating long histories, with or without read_thread hint", () => {
    const long = (count: number, goal: string, fill: string): Item[] => [
      { id: "u0", kind: "user", text: goal, at: 0 },
      ...Array.from({ length: count }, (_, n): Item => ({
        id: `a:${n}`,
        kind: "agent",
        text: `Étape ${n} ${fill.repeat(2_500)}`,
        at: n + 1,
      })),
      { id: "u-now", kind: "user", text: "Suite", at: 100 },
    ];
    const withId = historyBefore(
      long(40, "Refaire l'export PDF sans casser Safari", "x"),
      "u-now",
      name,
      undefined,
      { threadId: "t-42" },
    )!;
    expect(withId).toContain("Utilisateur : Refaire l'export PDF sans casser Safari");
    expect(withId).toMatch(
      /\(\d+ messages intermédiaires omis\. Tu peux relire les messages précédents avec read_thread \(thread_id : "t-42"\)\.\)/,
    );
    expect(withId).toContain("Agent : Étape 39 ");
    expect(withId).not.toContain("Agent : Étape 0 ");
    expect(withId).not.toContain("(Le début de la conversation est coupé.)");
    expect(withId.length).toBeLessThan(45_000);
    expect(withId.indexOf("Refaire l'export PDF")).toBeLessThan(withId.indexOf("Étape 39"));

    const withoutId = historyBefore(long(30, "Objectif de départ", "y"), "u-now", name)!;
    expect(withoutId).toContain("Utilisateur : Objectif de départ");
    expect(withoutId).toMatch(/\(\d+ messages intermédiaires omis\.\)/);
    expect(withoutId).not.toContain("read_thread");
  });
});
