import type { Item } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { historyBefore, projectMemoryContext } from "../src/history.ts";

const name = (id: string) => id;

describe("historyBefore", () => {
  it("tells the agent the conversation moved into a project", () => {
    const items: Item[] = [
      { id: "u0", kind: "user", text: "Une question", at: 1 },
      { id: "m", kind: "moved", projectId: "p", name: "MoonAgentic", at: 2 },
      { id: "u1", kind: "user", text: "Suite", at: 3 },
    ];
    expect(historyBefore(items, "u1", name, undefined, { threadId: "t" })).toContain(
      "(La conversation a été déplacée dans le projet MoonAgentic.)",
    );
  });

  it("calls « Utilisateur » the user's own words only, and every other message by who wrote it", () => {
    const user = (id: string, text: string, more: Partial<Extract<Item, { kind: "user" }>> = {}) =>
      ({ id, kind: "user", text, at: 1, ...more }) as Item;
    const items: Item[] = [
      user("u1", "Le brief", { from: "coordinator" }),
      user("u2", "Un message de Veille", { from: "bot", fromBot: "veille" }),
      user("u3", "La consigne de l'équipe", { byTeam: true }),
      user("u4", "Continue l'objectif", { from: "goal" }),
      user("u5", "Corrige la CI", { from: "pr" }),
      user("u6", "Les remarques", { from: "remarks" }),
      user("u7", "Nouvelles des fils", { from: "threads" }),
      user("u8", "Écrit sur Discord", { from: "hermes" }),
      user("u9", "Écrit ici"),
      user("u10", "la suite"),
    ];
    const told = historyBefore(items, "u10", name)!;
    expect([...told.matchAll(/^Utilisateur[^:]* : (.*)$/gm)].map((m) => m[1])).toEqual([
      "Écrit sur Discord",
      "Écrit ici",
    ]);
    expect(told).toContain("Coordinateur du projet (pas l'utilisateur lui-même) : Le brief");
    expect(told).toContain("Un autre bot (pas l'utilisateur lui-même) : Un message de Veille");
    expect(told).toContain("Moteur de l'équipe (MoonAgentic) : La consigne de l'équipe");
    expect(told).toContain("MoonAgentic (objectif, relance automatique) : Continue l'objectif");
    expect(told).toContain("MoonAgentic (pull request, correction automatique) : Corrige la CI");
    expect(told).toContain("MoonAgentic (pull request, remarques de relecture) : Les remarques");
    expect(told).toContain("MoonAgentic : Nouvelles des fils");
  });

  it("keeps the full short conversation without duplication or omission markers", () => {
    const items: Item[] = [
      { id: "u0", kind: "user", text: "Demande initiale", at: 1 },
      { id: "a0", kind: "agent", text: "Première réponse", at: 2 },
      { id: "u1", kind: "user", text: "Suite", at: 3 },
    ];
    const history = historyBefore(items, "u1", name, undefined, { threadId: "t-1" })!;
    expect(history).toContain("Utilisateur : Demande initiale");
    expect(history).toContain("Agent : Première réponse");
    expect(history).not.toContain("omis");
    expect(history).not.toContain("coupé");
    expect(history.match(/Utilisateur : Demande initiale/g)).toHaveLength(1);
  });

  it("preserves the original user request alongside the most recent messages when truncated", () => {
    const items: Item[] = [
      { id: "u0", kind: "user", text: "Refaire l'export PDF sans casser Safari", at: 0 },
      ...Array.from({ length: 40 }, (_, n): Item => ({
        id: `a:${n}`,
        kind: "agent",
        text: `Étape ${n} ${"x".repeat(2_500)}`,
        at: n + 1,
      })),
      { id: "u-now", kind: "user", text: "Et les marges ?", at: 100 },
    ];
    const history = historyBefore(items, "u-now", name, undefined, { threadId: "t-42" })!;
    // Original user goal is preserved at the top, followed by omitted count + read_thread hint, then latest messages.
    expect(history).toContain("Utilisateur : Refaire l'export PDF sans casser Safari");
    expect(history).toMatch(
      /\(\d+ messages intermédiaires omis\. Tu peux relire les messages précédents avec read_thread \(thread_id : "t-42"\)\.\)/,
    );
    expect(history).toContain("Agent : Étape 39 ");
    expect(history).not.toContain("Agent : Étape 0 ");
    expect(history).not.toContain("(Le début de la conversation est coupé.)");
    expect(history.length).toBeLessThan(45_000);
    // Original request appears once and strictly before the latest kept turn.
    expect(history.indexOf("Refaire l'export PDF")).toBeLessThan(history.indexOf("Étape 39"));
  });

  it("omits the read_thread hint when no threadId is provided", () => {
    const items: Item[] = [
      { id: "u0", kind: "user", text: "Objectif de départ", at: 0 },
      ...Array.from({ length: 30 }, (_, n): Item => ({
        id: `a:${n}`,
        kind: "agent",
        text: `Tour ${n} ${"y".repeat(2_500)}`,
        at: n + 1,
      })),
      { id: "u-now", kind: "user", text: "Suite", at: 100 },
    ];
    const history = historyBefore(items, "u-now", name)!;
    expect(history).toContain("Utilisateur : Objectif de départ");
    expect(history).toMatch(/\(\d+ messages intermédiaires omis\.\)/);
    expect(history).not.toContain("read_thread");
  });
});

describe("projectMemoryContext", () => {
  it("returns undefined for empty or whitespace memory and formats non-empty notes", () => {
    expect(projectMemoryContext("")).toBeUndefined();
    expect(projectMemoryContext("   \n\t  ")).toBeUndefined();
    const formatted = projectMemoryContext("- Toujours lancer pnpm test\n")!;
    expect(formatted).toContain("Mémoire partagée du projet");
    expect(formatted).toContain("- Toujours lancer pnpm test");
  });
});
