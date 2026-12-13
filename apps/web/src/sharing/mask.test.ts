import { describe, expect, it } from "vitest";
import { reviewedArchive } from "../data-export.ts";
import { scan, mask } from "./mask.ts";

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
});
