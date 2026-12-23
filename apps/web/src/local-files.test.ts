import { Marked } from "marked";
import { describe, expect, it } from "vitest";
import { isLocalRef, localFiles, markedRef, refName, writtenRef } from "./local-files.ts";

const md = (text: string, opts: { gfm?: boolean; breaks?: boolean } = {}) =>
  new Marked(localFiles).parse(text, { async: false, ...opts }) as string;
const gfm = (text: string) => md(text, { gfm: true });
const brk = (text: string) => md(text, { breaks: true });

describe("local files in answers", () => {
  it("classifies local refs, keeps Windows backslashes, marks local links, and names files", () => {
    for (const s of [
      "C:\\Users\\a\\.gemini\\antigravity\\brain\\x\\pingouin_1795.jpg",
      "C:/Users/a/pingouin.jpg",
      "file:///C:/Users/a/pingouin.jpg",
      "/home/a/pingouin.jpg",
      "pingouin_mange.jpg",
      "./images/plan.png",
    ])
      expect(isLocalRef(s), s).toBe(true);
    for (const s of [
      "https://example.com/a.png",
      "mailto:a@b.c",
      "data:image/png;base64,AA",
      "#titre",
      "//example.com/a.png",
      "\\\\serveur\\partage\\a.png",
      "",
    ])
      expect(isLocalRef(s), s).toBe(false);

    const winP = "C:\\Users\\alexa\\.gemini\\brain\\p_1.jpg";
    for (const [raw, href, exp] of [
      [`![Pingouin](${winP})`, "C:\\Users\\alexa.gemini\\brain\\p_1.jpg", winP],
      ['[a](<C:\\a b\\c.png> "titre")', "x", "C:\\a b\\c.png"],
      ["![a](<C:/mon dossier/é.png>)", "C:/mon%20dossier/%C3%A9.png", "C:/mon dossier/é.png"],
      ["[![alt](C:\\a\\b.png)](C:\\a\\c.png)", "x", "C:\\a\\c.png"],
      ["[a][1]", "images/a.png", "images/a.png"],
    ] as const)
      expect(writtenRef({ raw, href })).toBe(exp);

    const win = "C:\\Users\\alexa\\.gemini\\antigravity\\brain\\c1\\pingouin_mange_1795.jpg";
    const fileUrl = "file:///C:/Users/alexa/Mon%20Projet/pingouin_mange.jpg";
    const html = md(
      `![Pingouin](${win})\n\n[pingouin_mange.jpg](${fileUrl})\n\n` +
        "[le site](https://example.com) ![logo](https://example.com/logo.png)\n\n[![Agrandir](C:\\a\\b.png)](C:\\a\\b.png)",
    );
    const refs = [...html.matchAll(/(?:src|href)="([^"]*)"/g)].map((m) =>
      markedRef(m[1]!.replaceAll("&amp;", "&")),
    );
    expect(refs).toEqual([win, fileUrl, undefined, undefined, "C:\\a\\b.png", "C:\\a\\b.png"]);
    expect(refName("C:\\Users\\a\\pingouin.jpg")).toBe("pingouin.jpg");
    expect(refName("file:///C:/a/b.png?x=1")).toBe("b.png");
  });

  it("keeps explicitly different image paths with the same basename", () => {
    for (const [image, file] of [
      ["avant/page.png", "apres/page.png"],
      ["avant/page.png", "page.png"],
      ["avec un espace/page.png", "autre dossier/page.png"],
      ["./Page.png", "page.png"],
      ["C:/a/page.png", "C:/b/page.png"],
      ["C:\\a\\page.png", "C:\\b\\page.png"],
      ["/a/Page.png", "/a/page.png"],
      ["https://example.com/page.png", "apres/page.png"],
      ["https://example.com/page.png", "page.png"],
    ] as const) {
      const out = brk(`![A](<${image}>)\n\nAprès : [page.png](<${file}>)`);
      expect(out, file).toContain("Après");
      expect(out, file).toContain(encodeURIComponent(file));
    }
    const duplicate = "![A](avant/page.png)\n\nFichier : [page.png](avant/page.png)";
    expect(brk(duplicate)).not.toContain("Fichier");
  });

  it("promotes sole linked local image and drops lines repeating an already-shown image", () => {
    const alone = gfm("Voici l'image :\n\n[naruto_1795.jpg](naruto_1795.jpg)");
    expect(alone).toContain('<img src="#moon-file:naruto_1795.jpg" alt="naruto_1795.jpg"');
    expect(alone).not.toContain("<a ");
    expect(gfm("[a.png](https://example.com/a.png)")).toContain("<a ");
    expect(gfm("[notes](notes.md)")).toContain("<a ");
    const both = gfm("![lune](C:/a/lune.png)\n\n- [lune.png](lune.png)");
    expect(both.match(/<img /g)).toHaveLength(1);
    expect(both).toContain('<a href="#moon-file:lune.png"');

    const p = "C:\\Users\\a\\.gemini\\antigravity-cli\\brain\\1\\naruto_1.jpg";
    for (const r of [
      `Fichier enregistré :\n[naruto_1.jpg](<${p}>)`,
      `Fichier enregistré : [naruto_1.jpg](<${p}>)`,
      `[naruto_1.jpg](<${p}>)`,
    ]) {
      const out = brk(`Voici l'image :\n\n![Naruto](<${p}>)\n\n${r}`);
      expect(out, r).not.toContain("<a");
      expect(out, r).not.toContain("Fichier enregistré");
      expect(out.match(/<img/g), r).toHaveLength(1);
    }
    // The bare name is only known to be a duplicate once its server
    // address is the same as the displayed image (answer-fidelity.e2e).
    for (const k of [
      `![N](<${p}>)\n\nFichier enregistré :\n[naruto_1.jpg](naruto_1.jpg)`,
      `![N](<${p}>)\n\nOuvre [naruto_1.jpg](naruto_1.jpg) pour la voir en grand.`,
      `![N](<${p}>)\n\nFichier enregistré : [autre.jpg](autre.jpg)`,
      `![N](<${p}>)\n\n[le rapport](rapport.pdf)`,
    ])
      expect(brk(k), k).toContain("<a");
    expect(brk("Fichier enregistré :\n[naruto_1.jpg](naruto_1.jpg)")).toContain("<img");
  });
});
