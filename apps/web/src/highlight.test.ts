import { Marked } from "marked";
import { describe, expect, it } from "vitest";
import { answerBlocks } from "./answer-blocks.ts";
import { highlightClass, highlights } from "./highlight.ts";
import { localFiles } from "./local-files.ts";

const marked = new Marked(localFiles, highlights);
const html = (text: string) => marked.parse(text, { async: false, gfm: true, breaks: true });

describe("the highlighter of an answer", () => {
  it("marks a word or two with the level written after `==`", () => {
    expect(html("Il te reste ==38 %== ce soir.")).toBe(
      '<p>Il te reste <mark data-hl="info">38 %</mark> ce soir.</p>\n',
    );
    expect(html("La PR est ==+prête à fusionner==.")).toContain(
      '<mark data-hl="ok">prête à fusionner</mark>',
    );
    expect(html("Le test ==!échoue parfois== la nuit.")).toContain(
      '<mark data-hl="warn">échoue parfois</mark>',
    );
    expect(html("Elle ==!!efface la connexion== GitHub.")).toContain(
      '<mark data-hl="crit">efface la connexion</mark>',
    );
  });

  it("keeps the Markdown written inside, and works in lists and tables", () => {
    expect(html("==!!le jeton **disparaît**==")).toContain(
      '<mark data-hl="crit">le jeton <strong>disparaît</strong></mark>',
    );
    expect(html("- un point ==+vert==")).toContain('<li>un point <mark data-hl="ok">vert</mark>');
    expect(html("| a |\n| - |\n| ==!x== |")).toContain('<td><mark data-hl="warn">x</mark></td>');
  });

  it("leaves alone what only looks like it: comparisons, code, signs of equality", () => {
    for (const text of [
      "Si a == b == c, rien.",
      "Écris `==!!pas ça==` tel quel.",
      "```\nx ==!!y==\n```",
      "=== titre ===",
      "== ==",
      "==!==",
      "Deux lignes ==sur\nune autre==.",
    ]) {
      expect(html(text), text).not.toContain("<mark");
    }
  });

  it("reads the same block by block as whole, at every point of an answer being written", () => {
    const text =
      "Elle ==!!efface la connexion== GitHub, alors que la #257 en demande deux.\n\n" +
      "- Le test ==!échoue parfois== : il dépend de l'horloge.\n- Rien d'autre.\n\n" +
      "La PR #319 est ==+prête à fusionner==, il reste ==38 %== de quota.";
    for (let len = 0; len <= text.length; len++) {
      const sub = text.slice(0, len);
      expect(answerBlocks(sub).join(""), JSON.stringify(sub)).toBe(html(sub));
    }
  });

  it("draws each known level with its class, and anything else as a highlight to note", () => {
    expect(highlightClass("crit")).toBe("hl hl-crit");
    expect(highlightClass("ok")).toBe("hl hl-ok");
    expect(highlightClass(null)).toBe("hl hl-info");
    expect(highlightClass('x" onclick="')).toBe("hl hl-info");
  });
});
