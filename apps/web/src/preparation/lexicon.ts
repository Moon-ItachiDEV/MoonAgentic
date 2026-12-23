import { preparationText } from "../i18n/messages/preparation.ts";
import { messageTokens } from "../commands.ts";

export interface Term {
  heard: string;
  target: string;
  path: boolean;
}
export function parseLexicon(text: string) {
  const words: Term[] = [];
  const errors: string[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    if (!line.trim()) continue;
    const eq = line.indexOf("=");
    const heard = line.slice(0, eq).trim().normalize("NFC"),
      target = line.slice(eq + 1).trim();
    if (
      eq < 1 ||
      !heard ||
      !target ||
      heard.length > 120 ||
      target.length > 256 ||
      /(?:^|[\s(])[@$]/.test(target) ||
      words.some((w) => w.heard.toLowerCase() === heard.toLowerCase())
    ) {
      errors.push(preparationText("lineNeedsFixingTakesUnique", index + 1));
    } else {
      words.push({
        heard,
        target,
        path:
          !/^[/\\]|[:"<>]|(^|[/\\])\.\.([/\\]|$)/.test(target) && /[/\\]|\.\w{1,12}$/.test(target),
      });
    }
  }
  if (words.length > 100) errors.push(preparationText("limit100Terms"));
  return { words: words.slice(0, 100), errors };
}
export function suggestTerms(text: string, terms: Term[]) {
  const hits: (Term & { from: number; to: number; original: string })[] = [];
  const choices = new Map(terms.map((term) => [term.heard.toLowerCase(), term]));
  // Match both normalization forms in place. Normalizing the whole input
  // would move the caret and replace the wrong substring after an accent.
  const escaped = [...new Set([...choices.keys()].flatMap((k) => [k, k.normalize("NFD")]))]
    .sort((a, b) => b.length - a.length)
    .map((s) => s.replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&"));
  if (!escaped.length) return hits;
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}\\p{M}_@$])(?:${escaped.join("|")})(?![\\p{L}\\p{N}\\p{M}_])`,
    "giu",
  );
  let offset = 0;
  for (const token of messageTokens(text)) {
    if (!token.kind)
      for (const hit of token.text.matchAll(pattern)) {
        const term = choices.get(hit[0].normalize("NFC").toLowerCase());
        if (!term || term.target === hit[0]) continue;
        const from = offset + hit.index;
        // An accepted expansion (app → app.ts) must not grow with each click.
        if (term.target.length > hit[0].length && text.startsWith(term.target, from)) continue;
        hits.push({ ...term, from, to: from + hit[0].length, original: hit[0] });
        if (hits.length === 50) return hits;
      }
    offset += token.text.length;
  }
  return hits;
}
/** Recognition output must not turn a future Enter key into a local action. */
export function inertSpeech(value: string) {
  return /^\s*\//.test(value) ? preparationText("dictation") + value.trim() : value;
}
