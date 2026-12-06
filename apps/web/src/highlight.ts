// The highlighter of an answer: a word or two an agent marks so it is seen first, in one of
// four colours, each with its meaning. `==mot==` is to note, `==+mot==` went well (a pull
// request ready to merge), `==!mot==` asks for attention, `==!!mot==` is an error.
import type { MarkedExtension, Tokens } from "marked";

/** The meaning of each highlight, as the page knows it: the same names in its styles. */
export const HIGHLIGHTS = ["info", "ok", "warn", "crit"] as const;
export type Highlight = (typeof HIGHLIGHTS)[number];

const LEVEL: Record<string, Highlight> = { "": "info", "+": "ok", "!": "warn", "!!": "crit" };

/**
 * `==` then the level, then the words, then `==`. The words neither start nor end with a
 * space, start with no sign of a level, stay on one line, and sit at non-word boundaries:
 * `a == b == c`, `a==b && c==d`, `numpy==1.26 et pandas==2.1` and `===titre==` stay untouched.
 */
const BOUNDARY = /[\p{L}\p{N}_=]$/u;
const MARKED = /^==(!!|!|\+)?(?=[^\s=!+])([^\n]*?[^\s=])==(?![\p{L}\p{N}_=])/u;

interface HighlightToken extends Tokens.Generic {
  type: "highlight";
  level: Highlight;
  tokens: Tokens.Generic[];
}

export const highlights: MarkedExtension = {
  extensions: [
    {
      name: "highlight",
      level: "inline",
      start: (src) => src.indexOf("=="),
      tokenizer(src, tokens) {
        const before = tokens.at(-1)?.raw;
        if (before && BOUNDARY.test(before)) return undefined;
        const match = MARKED.exec(src);
        if (!match) return undefined;
        return {
          type: "highlight",
          raw: match[0],
          level: LEVEL[match[1] ?? ""] ?? "info",
          tokens: this.lexer.inlineTokens(match[2]!),
        } satisfies HighlightToken;
      },
      renderer(token) {
        const { level, tokens } = token as HighlightToken;
        return `<mark data-hl="${level}">${this.parser.parseInline(tokens)}</mark>`;
      },
    },
  ],
};

/** A highlight short enough to keep on one line: a word or two, as agents are told. */
export const SHORT_HIGHLIGHT = 32;

/** The class that draws a highlight of this level, or none for a level the page does not know. */
export function highlightClass(level: string | null): string {
  const known = (HIGHLIGHTS as readonly string[]).includes(level ?? "") ? level : "info";
  return `hl hl-${known}`;
}
