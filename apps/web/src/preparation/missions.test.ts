import { describe, expect, it } from "vitest";
import { resolveSubmission } from "../commands.ts";
import { resolveMission, type Version } from "./missions.ts";
import { parseLexicon, suggestTerms, inertSpeech } from "./lexicon.ts";

const mission: Version = {
  id: "test",
  version: 2,
  saved: 123,
  name: "Évaluation",
  body: "Relis {{cible:branche}} et contrôle {{cible:branche}}",
  result: "{{preuve}}",
  needs: "{{contexte?}}",
  exclude: "Ne publie rien.",
};
describe("mission forms", () => {
  it("reconstructs five missions with ten distinct inputs each", () => {
    let n = 0;
    for (const [kind, value] of [
      ["branche", "feat/test"],
      ["url", "https://example.test/"],
      ["chemin", "src/app."],
      ["entier", "20"],
      ["date", "2026-03-1"],
    ] as const) {
      const tpl = { ...mission, body: mission.body.replaceAll("branche", kind) };
      for (let i = 0; i < 10; i++) {
        const cible = value + i;
        const proof = "/lock {{cible}} $ARGUMENTS " + i;
        const v = resolveMission(tpl, { cible, preuve: proof });
        expect(v.text.split(cible)).toHaveLength(3);
        expect(v.text).toContain(proof);
        expect(resolveSubmission(v.text, [])).toMatchObject({ kind: "send", text: v.text });
        expect(resolveMission(tpl, { cible, preuve: "   " }).errors.get("preuve")).toBeTruthy();
        expect(resolveMission(tpl, { preuve: proof }).text).toBe("");
        n++;
      }
    }
    expect(n).toBe(50);
  });
  it("refuses ambiguous, missing and malformed fields", () => {
    for (const body of ["{{abc:def}}", "{{mal", "{{s:texte}} {{s:entier}}", "{{foo?}}{{foo}}"]) {
      expect(resolveMission({ ...mission, body }, {}).problem).toBeTruthy();
    }
    for (const [kind, value] of [
      ["branche", "a/.lock"],
      ["chemin", "../b"],
      ["entier", "3.1"],
      ["date", "2025-02-29"],
      ["url", "file:///tmp"],
    ]) {
      expect(
        resolveMission(
          { ...mission, body: `{{v:${kind}}}` },
          { v: value!, preuve: "ok" },
        ).errors.has("v"),
      ).toBe(true);
    }
    expect(
      resolveMission({ ...mission, body: "{{constructor}}" }, {}).errors.get("constructor"),
    ).toBeTruthy();
  });
});
describe("project dictation review", () => {
  it("offers corrections without rewriting until accepted and leaves paths as text", () => {
    const { words } = parseLexicon(
      "source app point té esse = src/app.ts\nbranche feature slash frais = branche feature/frais\nsvelte kit = SvelteKit",
    );
    let before = 0,
      after = 0,
      total = 0;
    for (const [noun, goal] of [
      ["source app point té esse", "src/app.ts"],
      ["src/app.ts", "src/app.ts"],
      ["branche feature slash frais", "branche feature/frais"],
      ["svelte kit", "SvelteKit"],
      ["/lock", "/lock"],
      ["/revue 42", "/revue 42"],
    ] as const) {
      for (const prefix of ["", "Compare", "Review", "Ne lance pas", "Relis"]) {
        const heard = (prefix + " " + noun).trim(),
          expected = (prefix + " " + goal).trim();
        if (heard !== expected) before++;
        const accepted = suggestTerms(heard, words)
          .reverse()
          .reduce((s, t) => s.slice(0, t.from) + t.target + s.slice(t.to), heard);
        if (accepted !== expected) after++;
        expect(inertSpeech(accepted)).not.toMatch(/^\//);
        expect(accepted).not.toContain("@");
        total++;
      }
    }
    expect({ before, after, total }).toEqual({ before: 15, after: 0, total: 30 });
  });
  it("resolves composed and decomposed accents at the original offsets, never within a reference", () => {
    const { words, errors } = parseLexicon("dépôt = repo\nde\u0301po\u0302t = autre\napp = app.ts");
    expect(errors).toHaveLength(1);
    const s = "🙂 DE\u0301PO\u0302T puis dépôt, @src/app, @\u0022mon app.ts\u0022 et app.ts";
    const terms = suggestTerms(s, words);
    expect(terms.map((t) => [s.slice(t.from, t.to), t.target])).toEqual([
      ["DE\u0301PO\u0302T", "repo"],
      ["dépôt", "repo"],
    ]);
  });
  it("offers only relative local paths as references and rejects hidden mention tokens", () => {
    const { words, errors } = parseLexicon(
      "app = src/app.ts\nwin = C:\\projet\\file.ts\nlien = https://example.test/a.ts\nnom = garde @dossier\nagent = lance $action\nexterne = ../dossier",
    );
    expect(words.filter((w) => w.path).map((w) => w.target)).toEqual(["src/app.ts"]);
    expect(errors).toHaveLength(2);
  });
  it("quotes metacharacters, matches whole words and prefers specific names", () => {
    const { words, errors } = parseLexicon(
      "source = root\nSOURCE app = src/app\nC++ = cpp\nsource = double\nwrong",
    );
    expect(errors).toHaveLength(2);
    expect(suggestTerms("resSource édits source app et C++", words).map((s) => s.target)).toEqual([
      "src/app",
      "cpp",
    ]);
  });
});
