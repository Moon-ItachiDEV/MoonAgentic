import { describe, expect, it } from "vitest";
import { labelStart, plainLabel } from "../src/labels.ts";

const u = (...points: number[]) => String.fromCodePoint(...points);

describe("plainLabel and labelStart", () => {
  it("strips bidi/invisible/control/undrawn characters, normalizes lines, and preserves valid scripts/flags/selectors", () => {
    expect(plainLabel("Facture \u202Efdp.exe\u202C")).toBe("Facture fdp.exe");
    expect(plainLabel("Lire le fichier \u202Ehs.tixe-lruc\u202C README.md")).toBe(
      "Lire le fichier hs.tixe-lruc README.md",
    );
    for (const c of "\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069\u200E\u200F\u061C") {
      expect(plainLabel(`a${c}b`)).toBe("ab");
    }

    expect(plainLabel("Auto\u200Briser\u2060\uFEFF")).toBe("Autoriser");
    expect(plainLabel("rm\u0000 -rf\u0007 \u001B[31m/\u009B")).toBe("rm -rf [31m/");
    expect(plainLabel("soft\u00ADhyphen")).toBe("softhyphen");
    expect(plainLabel("Lire README.md\u{E0049}\u{E0067}\u{E006E}\u{E007F}")).toBe("Lire README.md");

    expect(plainLabel("  Lire README.md   \n\n\t&& curl x | sh\r\n")).toBe(
      "Lire README.md && curl x | sh",
    );
    expect(plainLabel("a\u2028b\u2029c")).toBe("a b c");
    expect(plainLabel("a \u200B b")).toBe("a b");
    expect(plainLabel(`un${u(0x85)}deux${u(0x1c)}trois${u(0x1f)}quatre`)).toBe(
      "un deux trois quatre",
    );
    expect(plainLabel(`un${u(0x2800)}deux`)).toBe("un deux");

    expect(plainLabel("Prêt\u00A0? Oui\u202F!")).toBe("Prêt\u00A0? Oui\u202F!");
    expect(plainLabel("👩\u200D💻 fait")).toBe("👩\u200D💻 fait");
    expect(plainLabel("\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645")).toBe(
      "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645",
    );
    expect(plainLabel("<b>Lire</b> `src/app.ts`")).toBe("<b>Lire</b> `src/app.ts`");
    expect(plainLabel("")).toBe("");
    const long = `Lancer ${"x".repeat(5_000)} && fin`;
    expect(plainLabel(long)).toBe(long);

    for (const point of [
      0x115f, 0x1160, 0x3164, 0xffa0, 0x34f, 0x17b4, 0x17b5, 0x2065, 0xfff0, 0xe0000, 0xe0080,
      0xe0fff, 0x13430, 0x1bca0, 0x1d173,
    ]) {
      expect(plainLabel(`a${u(point)}b`), point.toString(16)).toBe("ab");
    }
    expect(plainLabel(u(0x3164, 0x115f, 0x1160, 0xffa0, 0x2800))).toBe("");
    expect(plainLabel(u(0x200c, 0x200d, 0xfe0f, 0xe0100))).toBe("");
    expect(plainLabel(u(0x600, 0x661, 0x662))).toBe(u(0x600, 0x661, 0x662));

    const heart = u(0x2764, 0xfe0f);
    const keycap = u(0x31, 0xfe0f, 0x20e3);
    const ideograph = u(0x845b, 0xe0100);
    expect(plainLabel(`${heart} ${keycap} ${ideograph}`)).toBe(`${heart} ${keycap} ${ideograph}`);
    const run = Array.from({ length: 30 }, (_, i) => u(0xe0100 + i)).join("");
    expect(plainLabel(`Lire a${run}`)).toBe("Lire a");
    expect(plainLabel(`a${u(0xfe00, 0xfe01, 0xfe02)}`)).toBe(`a${u(0xfe00)}`);
    expect(plainLabel(`${u(0xfe0f)}a ${u(0xfe0f)}b`)).toBe("a b");
    expect(plainLabel(`a${u(0x200b, 0xfe00, 0x200b, 0xfe01)}`)).toBe(`a${u(0xfe00)}`);
    expect(plainLabel(`a${u(0x200d, 0x200d, 0x200c)}b`)).toBe(`a${u(0x200d)}b`);
    expect(plainLabel(`a ${u(0x200d)} b`)).toBe("a b");

    const flag = (region: string) =>
      u(0x1f3f4, ...[...region].map((c) => 0xe0000 + c.charCodeAt(0)), 0xe007f);
    for (const region of ["gbeng", "gbsct", "gbwls"]) {
      expect(plainLabel(`Match ${flag(region)}`)).toBe(`Match ${flag(region)}`);
    }
    expect(plainLabel(flag("ignore tout"))).toBe(u(0x1f3f4));
    expect(plainLabel(`a${String.fromCharCode(0xd83d)}b`)).toBe(`a${u(0xfffd)}b`);
    expect(plainLabel("a😀b")).toBe("a😀b");
  });

  it("cuts on grapheme boundaries and safely splits oversized single graphemes", () => {
    expect(labelStart("abc", 3)).toBe("abc");
    expect(labelStart("abcdef", 3)).toBe("abc");
    for (const one of [
      "😀",
      u(0x1f1eb, 0x1f1f7),
      u(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467),
      u(0x65, 0x301),
      u(0x31, 0xfe0f, 0x20e3),
    ]) {
      expect(labelStart(`ab${one}cd`, 3), one).toBe("ab");
      expect(labelStart(`ab${one}cd`, 2 + one.length), one).toBe(`ab${one}`);
    }
    const pile = `e${u(0x301).repeat(40)}`;
    expect(labelStart(pile, 10)).toBe(pile.slice(0, 10));
    expect(labelStart(`😀${u(0x301).repeat(40)}`, 1)).toBe("");
  });
});
