import { describe, expect, it } from "vitest";
import { saysNothing } from "../src/bot-silence.ts";

const check = (want: boolean, ...cases: string[]) =>
  cases.forEach((a) => expect(saysNothing(a), JSON.stringify(a)).toBe(want));

// The cases are those of Hermes's own rule (gateway/response_filters.py, Hermes 0.23.4).
describe("a routine that chose to say nothing", () => {
  it("recognises whole-answer, opening/closing, and mistyped silence markers", () => {
    check(true, "[SILENT]", "  [silent]\n", "SILENT", "NO_REPLY", "no reply", "[ SILENT ]");
    check(true, "[SILENT ]", "*NO_REPLY*", "[SILENT].", "`[SILENT]`", "```\n[SILENT]\n```");
    check(true, "```text\n[SILENT]\n```", "[\u200bSILENT]", "[静默]");
    check(true, "[SILENT] Rien de neuf ce matin.", "[silent] nothing new this tick");
    check(true, "`[SILENT]` rien à signaler", "[SILENT]\n\nAucun changement sur les trois sites.");
    check(true, "Aucun changement sur les trois sites.\n\n[SILENT]", "Aucun changement.\nNO_REPLY");
    check(true, "Aucun changement.\n\n`[SILENT]`\n");
    check(true, "[SLENT]", "[SLIENT]", "[SILEN]", "[SILENTT]", "[", "[S", "[SIL", "[SILENT");
  });

  it("ignores markers mid-text and words that merely look like one", () => {
    check(false, "", "   ", "Trois nouveautés ce matin.", "Silent retry succeeded");
    check(false, "Le marqueur [SILENT] n'a pas servi : voici le rapport.");
    check(false, "La tâche a répondu NO_REPLY hier, pas aujourd'hui.");
    check(false, "Rapport.\nLe mot SILENT apparaît ici, au milieu.\nFin du rapport.");
    check(false, "[URGENT]", "[SILVER]", "[SLENT] trois mots de plus", "[]");
    check(false, "[URGENT] Le site est tombé.", "```\n[SILENT]\nmais la suite compte\n```");
  });
});
