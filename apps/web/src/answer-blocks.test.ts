import { Marked } from "marked";
import { describe, expect, it } from "vitest";
import { answerBlocks } from "./answer-blocks.ts";
import { localFiles, markedRef } from "./local-files.ts";

const marked = new Marked(localFiles, {
  renderer: { checkbox: ({ checked }) => (checked ? "<span>[x]</span> " : "<span>[ ]</span> ") },
  walkTokens(token) {
    if (token.type === "link" && token.href.startsWith("fil:")) token.href = "#" + token.href;
  },
});
const inOnePiece = (text: string) => marked.parse(text, { async: false, gfm: true, breaks: true });

const WRITTEN =
  "# Titre\n\n" +
  "Un paragraphe avec du **gras**, du `code`, un [lien](https://example.com) et un [fil](fil:abc-123).\n" +
  "Une seconde ligne du même paragraphe.\n\n" +
  "Titre souligné\n---\n\n" +
  "- un point\n- un autre, avec `du code`\n  - un point dedans\n\n- un point après une ligne vide\n\n" +
  "1. premier\n2. second\n\n" +
  "> une citation\n> sur deux lignes\n\n" +
  "| Fichier | Rôle |\n| --- | --- |\n| `app.ts` | le point d'entrée |\n\n" +
  "```ts\nexport const noms: Array<string> = [];\n\n## pas un titre\n```\n\n" +
  "    du code en retrait\n\n---\n\n- [ ] à faire\n- [x] fait\n\nFin, avec `<b>` qui n'est que du code.";

const AS_A_WHOLE =
  "Voir [la doc][doc] et [pingouin.png](C:\\Users\\a\\pingouin.png).\n\n" +
  "Fichier enregistré : [pingouin.png](C:\\Users\\a\\pingouin.png)\n\n" +
  "![Pingouin](C:\\Users\\a\\pingouin.png)\n\n[doc]: https://example.com/doc\n\nFin.";

const WITH_HTML =
  "Avant.\n\n<details>\n<summary>Voir</summary>\n\nDedans, avec du **gras**.\n\n</details>\n\nAprès.";

describe("an answer cut into blocks", () => {
  it("shows task states without creating controls, including mixed and nested lists", () => {
    const text = "- [x] Compiler\n- [ ] Relire\n- [X] Tester\n  - [ ] Vérifier\n- Ordinaire";
    for (let i = 0; i <= text.length; i++) {
      const prefix = text.slice(0, i);
      const html = answerBlocks(prefix).join("");
      expect(html, prefix).toBe(inOnePiece(prefix));
      expect(html, prefix).not.toContain("<input");
    }
    const html = answerBlocks(text).join("");
    expect(html).not.toContain("<input");
    expect(html).toContain("<span>[x]</span> Compiler");
    expect(html).toContain("<span>[ ]</span> Relire");
    expect(html).toContain("<span>[x]</span> Tester");
    expect(html).toContain("<span>[ ]</span> Vérifier");
    expect(html).toContain("<li>Ordinaire</li>");
  });

  it("rewrites thread links after parsing, never examples in code", () => {
    const literal = "[thread](fil:abc-123)";
    const examples = ["`" + literal + "`", "```md\n" + literal + "\n```", "    " + literal];
    for (const code of examples) {
      const text = code + "\n\n" + literal;
      const html = answerBlocks(text).join("");
      expect(html.replace(/<code[^>]*>/g, "<code>")).toContain("<code>" + literal);
      expect(html).toContain('href="#fil:abc-123"');
      expect(html).not.toContain("[thread](#fil:");
    }
  });

  it("matches full-document HTML at every streaming prefix and only mutates the last block", () => {
    for (const text of [WRITTEN, AS_A_WHOLE, WITH_HTML, `${WRITTEN}\n\n${AS_A_WHOLE}`]) {
      for (let len = 0; len <= text.length; len++) {
        const sub = text.slice(0, len);
        expect(answerBlocks(sub).join(""), JSON.stringify(sub)).toBe(inOnePiece(sub));
      }
    }
    const blocks = answerBlocks(WRITTEN);
    expect(blocks.map((b) => /^<(\w+)/.exec(b)?.[1])).toEqual([
      "h1",
      "p",
      "h2",
      "ul",
      "ol",
      "blockquote",
      "table",
      "pre",
      "pre",
      "hr",
      "ul",
      "p",
    ]);
    expect(blocks[7]).toContain("## pas un titre");

    let before = answerBlocks("");
    for (let len = 1; len <= WRITTEN.length; len++) {
      const now = answerBlocks(WRITTEN.slice(0, len));
      const settled = Math.max(0, before.length - 1);
      expect(now.slice(0, settled), JSON.stringify(WRITTEN.slice(0, len))).toEqual(
        before.slice(0, settled),
      );
      before = now;
    }
    expect(before).toHaveLength(12);
  });

  it("merges open HTML, resolves whole-document links/images, and survives pathological Markdown", () => {
    const htmlBlocks = answerBlocks(WITH_HTML);
    expect(htmlBlocks).toHaveLength(2);
    expect(htmlBlocks[0]).toBe("<p>Avant.</p>\n");
    expect(htmlBlocks[1]).toMatch(/^<details>[\s\S]*<strong>gras<\/strong>[\s\S]*<\/details>/);
    expect(htmlBlocks[1]).toContain("<p>Après.</p>");
    expect([
      answerBlocks("Début.\n\nUn <b>gras jamais fermé.\n\nSuite.\n\nFin.").length,
      answerBlocks("| a |\n| --- |\n| <b>x |\n\nSuite.").length,
      answerBlocks("```html\n<b>\n```\n\nPuis `<b>`.\n\nFin.").length,
      answerBlocks("Début.\n\n- un point\n\n<FrameSet rows='*'>\n\nSuite.").length,
    ]).toEqual([2, 1, 3, 1]);

    expect(answerBlocks("Voir [la doc][doc].\n\nSuite.")[0]).toBe("<p>Voir [la doc][doc].</p>\n");
    expect(answerBlocks("Voir [la doc][doc].\n\nSuite.\n\n[doc]: https://example.com/doc")).toEqual(
      ['<p>Voir <a href="https://example.com/doc">la doc</a>.</p>\n', "<p>Suite.</p>\n"],
    );
    const linked = "[pingouin.png](pingouin.png)\n\nSuite.";
    expect(answerBlocks(linked)[0]).toContain("<img");
    const shown = answerBlocks(`${linked}\n\n![Autre](autre.png)`);
    expect(shown[0]).not.toContain("<img");
    expect(shown[0]).toContain("<a ");
    expect(shown[2]).toContain("<img");

    const deep = answerBlocks(`Voici :\n\n${">".repeat(20_000)} <b>fin</b>`);
    expect(deep[0]).toBe("<p>Voici :</p>\n");
    expect(deep[1]).toContain("&gt;&gt;&gt;");
    expect(deep.join("")).not.toContain("<b>");
    const [link] = answerBlocks("Voir [le fichier](notes\ud83d.md) puis [l'autre](a\udc00b.md).");
    expect(markedRef(link!.match(/href="([^"]+)"/)![1]!)).toBe("notes\ufffd.md");
    expect(link).toContain(encodeURIComponent("a\ufffdb.md"));
    expect(markedRef(answerBlocks("[x](🌙.md)")[0]!.match(/href="([^"]+)"/)![1]!)).toBe("🌙.md");
  });
});
