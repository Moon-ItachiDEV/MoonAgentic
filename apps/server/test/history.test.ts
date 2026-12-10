import { ORIGIN_MARK, REPLY_MARK, type Item } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import {
  historyBefore,
  historyDelta,
  parentPlanContext,
  projectMemoryContext,
} from "../src/history.ts";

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

  it("formats whole parent history for helpers with custom header, stripped reply guide, and plan context", () => {
    const parentItems: Item[] = [
      {
        id: "u0",
        kind: "user",
        from: "coordinator",
        text: `Corrige le filtre.${REPLY_MARK}Tu ouvres ta pull request avec open_pull_request.${ORIGIN_MARK}> Garde les filtres actifs`,
        at: 1,
      },
      {
        id: "u1",
        kind: "user",
        from: "coordinator",
        text: `Précision sans origine.${REPLY_MARK}Consigne de réponse à retirer.`,
        at: 2,
      },
      {
        id: "u2",
        kind: "user",
        text: `Note utilisateur avec marqueur littéral :${REPLY_MARK}Garder ce texte utilisateur intact.`,
        at: 2.5,
      },
      { id: "a0", kind: "agent", text: "J'ai corrigé filter.ts.", at: 3 },
    ];
    const out = historyBefore(parentItems, undefined, name, undefined, {
      threadId: "parent-1",
      header: "Contexte parent personnalisé.",
      stripReplyGuide: true,
    })!;
    expect(out.startsWith("Contexte parent personnalisé.")).toBe(true);
    expect(out).toContain("Corrige le filtre.");
    expect(out).toContain("> Garde les filtres actifs");
    expect(out).toContain("Précision sans origine.");
    expect(out).toContain("Garder ce texte utilisateur intact.");
    expect(out).toContain("Agent : J'ai corrigé filter.ts.");
    expect(out).not.toContain("open_pull_request");
    expect(out).not.toContain("Consigne de réponse à retirer.");

    expect(parentPlanContext(undefined)).toBeUndefined();
    expect(parentPlanContext([])).toBeUndefined();
    expect(
      parentPlanContext([
        { content: "Corriger le bug", status: "completed" },
        { content: "Écrire les tests", status: "in_progress", by: "Sonnet 5.5" },
        { content: "Ouvrir la PR", status: "pending" },
      ]),
    ).toBe(
      [
        "Plan actuel du fil parent :",
        "- [fait] Corriger le bug",
        "- [en cours · Sonnet 5.5] Écrire les tests",
        "- [à faire] Ouvrir la PR",
      ].join("\n"),
    );
  });

  it("keeps long original briefs up to 12k chars and escapes leading slash commands without altering paths or URLs", () => {
    const longSpec = `SPEC_START ${"a".repeat(6_000)} SPEC_END`;
    const longFollowUp = `FOLLOW_START ${"b".repeat(3_000)} FOLLOW_END`;
    const out = historyBefore(
      [
        { id: "u0", kind: "user", text: longSpec, at: 1 },
        { id: "u1", kind: "user", text: longFollowUp, at: 2 },
        {
          id: "u2",
          kind: "user",
          text: "/plan\n  /goal fix tests\nVérifie /home/antigravity/app.ts et https://github.com/org/repo",
          at: 3,
        },
        { id: "a2", kind: "agent", text: "Ok\n/compact\n/src/index.ts", at: 4 },
        { id: "u3", kind: "user", text: "Suite", at: 5 },
      ],
      "u3",
      name,
    )!;
    // Original brief > 2000 chars kept intact; later user turn still clipped at 2000.
    expect(out).toContain("SPEC_START");
    expect(out).toContain("SPEC_END");
    expect(out).toContain("FOLLOW_START");
    expect(out).not.toContain("FOLLOW_END");
    // Slash commands neutralized with word joiner; paths and URLs preserved verbatim.
    expect(out).toContain("Utilisateur : /\u2060plan\n  /\u2060goal fix tests");
    expect(out).toContain("Agent : Ok\n/\u2060compact\n/src/index.ts");
    expect(out).toContain("/home/antigravity/app.ts");
    expect(out).toContain("https://github.com/org/repo");

    // Extremely long original brief (> 12k) is still bounded.
    const hugeOrigin = `BEGIN ${"z".repeat(15_000)} END_MARKER`;
    const clipped = historyBefore(
      [
        { id: "u0", kind: "user", text: hugeOrigin, at: 1 },
        { id: "u1", kind: "user", text: "Suite", at: 2 },
      ],
      "u1",
      name,
    )!;
    expect(clipped).toContain("BEGIN");
    expect(clipped).not.toContain("END_MARKER");
  });

  it("formats only unseen delta entries between lastSeenItemId and the new turn, ignoring handoff-only gaps", () => {
    const timeline: Item[] = [
      { id: "u1", kind: "user", text: "Brief initial", at: 1 },
      { id: "a1", kind: "agent", text: "Réponse de Claude", at: 2 },
      { id: "h1", kind: "handoff", from: "claude", to: "gemini", at: 3 },
      { id: "u2", kind: "user", text: "/review Ajoute les tests", at: 4 },
      { id: "a2", kind: "agent", text: "Gemini a ajouté 5 tests.", at: 5 },
      { id: "h2", kind: "handoff", from: "gemini", to: "claude", at: 6 },
      { id: "u3", kind: "user", text: "Vérifie le diff", at: 7 },
    ];
    const delta = historyDelta(timeline, "a1", "u3", name, undefined, { threadId: "t-9" })!;
    expect(delta).toContain("Tu reprends ta session précédente");
    expect(delta).not.toContain("Brief initial");
    expect(delta).not.toContain("Réponse de Claude");
    expect(delta).toContain("(claude passe le relais à gemini.)");
    expect(delta).toContain("Utilisateur : /\u2060review Ajoute les tests");
    expect(delta).toContain("Agent : Gemini a ajouté 5 tests.");
    expect(delta).toContain("(gemini passe le relais à claude.)");
    expect(delta).not.toContain("Vérifie le diff");

    // No-op gap (adjacent or handoff-only) or unknown watermark -> undefined.
    expect(historyDelta(timeline, "a1", "h1", name)).toBeUndefined();
    expect(historyDelta(timeline, "missing", "u3", name)).toBeUndefined();
    expect(
      historyDelta(
        [
          { id: "u1", kind: "user", text: "Un", at: 1 },
          { id: "a1", kind: "agent", text: "Ok", at: 2 },
          { id: "h1", kind: "handoff", from: "a", to: "b", at: 3 },
          { id: "u2", kind: "user", text: "Deux", at: 4 },
        ],
        "a1",
        "u2",
        name,
      ),
    ).toBeUndefined();

    // Long delta (> 40k chars) keeps newest entries and includes read_thread hint.
    const huge: Item[] = [
      { id: "a1", kind: "agent", text: "Avant absence", at: 0 },
      ...Array.from({ length: 30 }, (_, n): Item => ({
        id: `b:${n}`,
        kind: "agent",
        text: `Delta ${n} ${"k".repeat(2_500)}`,
        at: n + 1,
      })),
      { id: "u-back", kind: "user", text: "De retour", at: 100 },
    ];
    const truncated = historyDelta(huge, "a1", "u-back", name, undefined, { threadId: "t-9" })!;
    expect(truncated).toMatch(
      /\(\d+ messages intermédiaires omis pendant ton absence\. Tu peux relire les messages précédents avec read_thread \(thread_id : "t-9"\)\.\)/,
    );
    expect(truncated).toContain("Agent : Delta 29 ");
    expect(truncated).not.toContain("Agent : Delta 0 ");
    expect(truncated.length).toBeLessThan(45_000);
  });
});
