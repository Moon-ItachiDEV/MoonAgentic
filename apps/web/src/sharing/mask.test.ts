import { afterEach, describe, expect, it, vi } from "vitest";
import { reviewedArchive } from "../data-export.ts";
import { mask, scan, scanner } from "./mask.ts";

afterEach(() => vi.restoreAllMocks());

describe("local review on copies", () => {
  it("finds 50 annotated critical markers and leaves 50 public pieces untouched, regardless of filename", () => {
    const source = Array.from({ length: 100 }, (_, i) =>
      i < 50 ? `MARQUEUR_FACTICE_${String(i).padStart(3, "0")}` : `texte public ${i}`,
    );
    const marked = source.map((s) => scan(s));
    expect(marked.slice(0, 50).filter((m) => m.length)).toHaveLength(50);
    expect(marked.slice(50).filter((m) => m.length)).toHaveLength(0);
    const copies = source.map((s, i) => mask(s, marked[i]!));
    const data = Buffer.concat(reviewedArchive(copies)).toString();
    for (const text of source.slice(0, 50)) expect(data).not.toContain(text);
    expect(data).toContain("texte public 99");
    expect(data).toContain("discussion-100.md");
    expect(source[0]).toBe("MARQUEUR_FACTICE_000");
  });
  it("handles private keys, overlapping credentials, link queries, emoji and a literal which looks like a regex", () => {
    const text =
      '🚦 Authorization: Bearer abc.0123\n"access_token": "cli_test_secret"\nhttps://service.test/run?token=mango&x=3\nuser@example.test\n/home/luc/p\n' +
      "-----BEGIN OPENSSH PRIVATE KEY-----\nno_log\n-----END OPENSSH PRIVATE KEY-----\n[in.*] [in.*]";
    const masked = mask(text, scan(text, "[in.*]"));
    for (const secret of ["abc.", "cli_test", "mango", "user@", "luc", "no_log", "[in.*]"])
      expect(masked).not.toContain(secret);
    expect(masked).toContain("🚦");
    expect(masked.endsWith("[masqué] [masqué]")).toBe(true);
    expect(scan(masked)).toEqual([]);
  });
  it("reports possible false positives and remains useful for manual review", () => {
    expect(scan("MAX_THREAD_ITEMS")[0]?.label).toMatch("Identifiant");
    expect(scan("⬡ 🗝").length).toBe(0);
    expect(mask("⬡ 🗝", scan("⬡ 🗝", "🗝"))).toBe("⬡ [masqué]");
  });
  it("reads again only the copy being edited, and finds what a full reading finds", () => {
    const find = scanner();
    const texts = Array.from(
      { length: 40 },
      (_, i) => `Fil ${i} token=abcd${i} user${i}@example.test`,
    );
    const full = (values: string[], term = "") => values.map((v) => scan(v, term));
    expect(find(texts)).toEqual(full(texts));
    const edited = texts.with(7, `${texts[7]} et password: tulipe`);
    const matchAll = vi.spyOn(String.prototype, "matchAll");
    const after = find(edited);
    expect(new Set(matchAll.mock.contexts.map(String))).toEqual(new Set([edited[7]]));
    matchAll.mockClear();
    // A term is looked for as it is typed: the rules have nothing new to read.
    const typed = ["F", "Fi", "Fil"].map((term) => find(edited, term));
    const cleared = find(edited);
    expect(matchAll).not.toHaveBeenCalled();
    matchAll.mockRestore();
    expect(after).toEqual(full(edited));
    expect(typed).toEqual(["F", "Fi", "Fil"].map((term) => full(edited, term)));
    expect(cleared).toEqual(full(edited));
  });
});
