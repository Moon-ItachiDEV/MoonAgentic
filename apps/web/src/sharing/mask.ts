import { sharingText } from "../i18n/messages/sharing.ts";
/** Suggestions only. Never persist matches or ask an external classifier about this copy. */
export interface Finding {
  from: number;
  to: number;
  label: string;
}

const rules: [() => string, RegExp][] = [
  [
    () => sharingText("privateKey"),
    /-----BEGIN [\w ]{0,32}PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]{0,32}PRIVATE KEY-----|$)/g,
  ],
  [() => sharingText("authorization"), /\b(?:bearer|basic)[ \t]+[^\s"',;]{4,}/gi],
  [
    () => sharingText("likelySecret"),
    /\b(?:[\w.-]{0,40}[_-])?(?:pass(?:word|wd)?|mot de passe|secret|token|api[_-]?key|authorization|cookie|accessToken)["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi,
  ],
  [
    () => sharingText("token"),
    /\b(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|AKIA)[a-zA-Z0-9._-]{8,}/g,
  ],
  [() => sharingText("linkWithIdentity"), /https?:\/\/[^\s/@]{1,256}@[^\s/]+/gi],
  [() => sharingText("emailAddress"), /[\w.+-]{1,64}@[\w.-]{1,160}\.[a-zA-Z]{2,24}\b/g],
  [
    () => sharingText("personalFolder"),
    /(?:\/(?:home|Users)\/|[a-z]:\\Users\\)[^/\\\r\n"']{1,100}/gi,
  ],
  [
    () => sharingText("identifierToCheck"),
    /\b[A-Z][A-Z0-9]{1,40}_[A-Z][A-Z0-9_]{1,64}_[A-Z0-9]{3,48}\b/g,
  ],
];

function byRules(source: string): Finding[] {
  const matches: Finding[] = [];
  for (const [label, pattern] of rules) {
    for (const hit of source.matchAll(pattern)) {
      if (hit[0].includes("[masqué]") && !hit[0].startsWith("-----")) continue;
      matches.push({ from: hit.index, to: hit.index + hit[0].length, label: label() });
    }
  }
  return matches;
}

function withTerm(source: string, matches: readonly Finding[], literal: string): Finding[] {
  const all = [...matches];
  if (literal.trim() && literal !== "[masqué]") {
    let at = 0;
    while ((at = source.indexOf(literal, at)) !== -1) {
      all.push({ from: at, to: at + literal.length, label: sharingText("chosenTerm") });
      at += literal.length;
    }
  }
  const spans: Finding[] = [];
  for (const hit of all.sort((a, b) => a.from - b.from || b.to - a.to)) {
    const prev = spans.at(-1);
    // Keep the entire union, e.g. a personal path inside a link.
    if (prev && prev.to > hit.from) prev.to = Math.max(prev.to, hit.to);
    else spans.push({ ...hit });
  }
  return spans;
}

export function scan(source: string, literal = ""): Finding[] {
  return withTerm(source, byRules(source), literal);
}

/** Scans a whole set of copies while one of them is edited. The rules are slow on a full
 * export: what they found is kept for each text that has not changed since the last call. */
export function scanner() {
  let known: { value: string; matches: Finding[] }[] = [];
  return (values: readonly string[], literal = ""): Finding[][] => {
    known = values.map((value, i) => {
      const before = known[i];
      return before?.value === value ? before : { value, matches: byRules(value) };
    });
    return known.map(({ value, matches }) => withTerm(value, matches, literal));
  };
}

export function mask(source: string, hits: readonly Finding[]): string {
  let pos = 0;
  const out: string[] = [];
  for (const hit of hits) {
    out.push(source.slice(pos, hit.from), "[masqué]");
    pos = hit.to;
  }
  return out.join("") + source.slice(pos);
}
