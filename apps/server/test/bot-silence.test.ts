import { describe, expect, it } from "vitest";
import { saysNothing } from "../src/bot-silence.ts";

// The cases are those of Hermes's own rule (gateway/response_filters.py, Hermes 0.23.4).
describe("a routine that chose to say nothing", () => {
  it("is a marker for the whole answer, whatever its case, its spaces or its dress", () => {
    for (const answer of [
      "[SILENT]",
      "  [silent]\n",
      "SILENT",
      "NO_REPLY",
      "no reply",
      "[ SILENT ]",
      "[SILENT ]",
      "*NO_REPLY*",
      "[SILENT].",
      "`[SILENT]`",
      "```\n[SILENT]\n```",
      "```text\n[SILENT]\n```",
      "[\u200bSILENT]",
      "[静默]",
    ]) {
      expect(saysNothing(answer), JSON.stringify(answer)).toBe(true);
    }
  });

  it("is a marker opening the answer before a note, or alone on its first or last line", () => {
    for (const answer of [
      "[SILENT] Rien de neuf ce matin.",
      "[silent] nothing new this tick",
      "`[SILENT]` rien à signaler",
      "[SILENT]\n\nAucun changement sur les trois sites.",
      "Aucun changement sur les trois sites.\n\n[SILENT]",
      "Aucun changement.\nNO_REPLY",
      "Aucun changement.\n\n`[SILENT]`\n",
    ]) {
      expect(saysNothing(answer), JSON.stringify(answer)).toBe(true);
    }
  });

  it("is « [SILENT] » mistyped or cut short, when it is the whole answer", () => {
    for (const answer of [
      "[SLENT]",
      "[SLIENT]",
      "[SILEN]",
      "[SILENTT]",
      "[",
      "[S",
      "[SIL",
      "[SILENT",
    ]) {
      expect(saysNothing(answer), JSON.stringify(answer)).toBe(true);
    }
  });

  it("is not a marker in the middle of what is said, nor a word that looks like one", () => {
    for (const answer of [
      "",
      "   ",
      "Trois nouveautés ce matin.",
      "Silent retry succeeded",
      "Le marqueur [SILENT] n'a pas servi : voici le rapport.",
      "La tâche a répondu NO_REPLY hier, pas aujourd'hui.",
      "Rapport.\nLe mot SILENT apparaît ici, au milieu.\nFin du rapport.",
      "[URGENT]",
      "[SILVER]",
      "[SLENT] trois mots de plus",
      "[URGENT] Le site est tombé.",
      "[]",
      "```\n[SILENT]\nmais la suite compte\n```",
    ]) {
      expect(saysNothing(answer), JSON.stringify(answer)).toBe(false);
    }
  });
});
