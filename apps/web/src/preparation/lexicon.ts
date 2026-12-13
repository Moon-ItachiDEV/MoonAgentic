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
    const heard = line.slice(0, eq).trim(),
      target = line.slice(eq + 1).trim();
    if (
      eq < 1 ||
      !heard ||
      !target ||
      heard.length > 120 ||
      target.length > 256 ||
      /^\s*[@$]/.test(target) ||
      words.some((w) => w.heard.toLowerCase() === heard.toLowerCase())
    ) {
      errors.push(
        `Ligne ${index + 1} à corriger. Il faut une expression unique et une écriture sans préfixe @ ou $.`,
      );
    } else {
      words.push({
        heard,
        target,
        path:
          !/^[/\\]|["<>]|(^|[/\\])\.\.([/\\]|$)/.test(target) && /[/\\]|\.\w{1,12}$/.test(target),
      });
    }
  }
  if (words.length > 100) errors.push("Limite de 100 termes.");
  return { words: words.slice(0, 100), errors };
}
export function suggestTerms(text: string, terms: Term[]) {
  const hits: (Term & { from: number; to: number; original: string })[] = [];
  const choices = new Map(terms.map((term) => [term.heard.toLowerCase(), term]));
  const escaped = [...choices.keys()]
    .sort((a, b) => b.length - a.length)
    .map((s) => s.replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&"));
  if (!escaped.length) return hits;
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_@$])(?:${escaped.join("|")})(?![\\p{L}\\p{N}_])`,
    "giu",
  );
  for (const hit of text.matchAll(pattern)) {
    const term = choices.get(hit[0].toLowerCase());
    if (term && term.target !== hit[0])
      hits.push({ ...term, from: hit.index, to: hit.index + hit[0].length, original: hit[0] });
    if (hits.length === 50) break;
  }
  return hits;
}
/** Recognition output must not turn a future Enter key into a local action. */
export function inertSpeech(value: string) {
  return /^\s*\//.test(value) ? "Dictée — " + value.trim() : value;
}
