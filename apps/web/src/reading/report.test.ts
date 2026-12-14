import { expect, it } from "vitest";
import { setLocale } from "../i18n/locale.ts";
import { sections, paragraphs, Reader } from "./report.ts";

it("does not list short, fenced or quoted headings and preserves repeated sections on append", () => {
  expect(sections("# Bref")).toEqual([]);
  for (let i = 0; i < 10; i++) {
    const body = `# Bilan\n\n${"texte ".repeat(4800 + i)}\n\n~~~md\n# Exemple\n~~~\n\n> ## Citation\n\n## Tests\n\nDébut\n\n## Tests\n\nFin`;
    const headings = sections(body);
    expect(headings.map((h) => [h.label, h.depth, h.ordinal])).toEqual([
      ["Bilan", 1, 1],
      ["Tests", 2, 1],
      ["Tests", 2, 2],
    ]);
    expect(sections(body + " en cours\n\n## Limites").slice(0, 3)).toEqual(headings);
  }
});
it("announces both states in tight and loose checklists, without changing ordinary items", () => {
  const list =
    "- [X] **Compiler**\n  - [x] Tester\n  - [ ] Publier\n- Conserver les preuves\n- \\[x\\] Exemple";
  const loose = "- [x] Un\n\n  Suite\n\n- [ ] Deux";
  expect(paragraphs(list)).toEqual([
    "Terminée. Compiler",
    "Terminée. Tester",
    "À faire. Publier",
    "Conserver les preuves",
    "[x] Exemple",
  ]);
  expect(paragraphs(loose)).toEqual(["Terminée. Un", "Suite", "À faire. Deux"]);
  try {
    setLocale({ language: "en", region: "en-US" });
    expect(paragraphs(list).slice(0, 3)).toEqual([
      "Done. Compiler",
      "Done. Tester",
      "To do. Publier",
    ]);
    expect(paragraphs("| A |\n|---|\n| test |")).toEqual(["Table, 1 column, 1 row."]);
  } finally {
    setLocale({ language: "fr", region: "fr-FR" });
  }
});
it("reads only on request, pauses, jumps, handles stale end events and stops on disposal", () => {
  for (let i = 0; i < 10; i++) {
    const body = `# Rapport ${i}\n\nTexte [local](https://example.org).\n\n~~~\nsecret\n~~~\n\n- Un\n- Deux\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nConclusion.`;
    const lines = paragraphs(body);
    expect(lines).toEqual([
      `Rapport ${i}`,
      "Texte local.",
      "Un",
      "Deux",
      "Tableau, 2 colonnes, 1 ligne.",
      "Conclusion.",
    ]);
    expect(paragraphs(body, true)).toContain("secret");
    expect(paragraphs(body, true)).toContain("1, 2");
    const read: string[] = [];
    let cancel = 0;
    let end = () => {};
    const r = new Reader(
      lines,
      {
        speak: (text, done) => {
          read.push(text);
          end = done;
        },
        cancel: () => {
          cancel++;
        },
      },
      () => {},
    );
    expect(read).toEqual([]);
    r.play();
    end();
    r.pause();
    end();
    expect(read).toEqual(lines.slice(0, 2));
    r.play();
    r.move(1);
    r.move(1);
    expect(read.slice(2)).toEqual(lines.slice(1, 4));
    r.dispose();
    end();
    expect(read.at(-1)).toBe("Deux");
    expect(cancel).toBe(4);
  }
});

it("does not start a later paragraph when a failed engine emits a late end", () => {
  const heard: string[] = [];
  let end = () => {};
  let fail = () => {};
  const reader = new Reader(
    ["Un", "Deux"],
    {
      speak(text, next, error) {
        heard.push(text);
        end = next;
        fail = error;
      },
      cancel() {},
    },
    () => {},
  );
  reader.play();
  fail();
  end();
  expect(heard).toEqual(["Un"]);
  reader.play();
  expect(heard).toEqual(["Un", "Un"]);
  end();
  expect(heard).toEqual(["Un", "Un", "Deux"]);
});
