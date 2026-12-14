import { ClientMessage } from "@moonagentic/protocol/schemas";
import { messageSearchState, type Item } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { fuzzyMatch, recentMatches } from "./quick-actions.ts";
import { exportArchive, exportPaths } from "./data-export.ts";
import { threadMarkdown, exportFileName } from "./export.ts";
import { makeThread, makeProject } from "./test-helpers.ts";

const t = (id: string) => makeThread({ id, projectId: id, agentId: "demo", title: "Dossier" });
const p = (id: string, name: string) => makeProject({ id, name, path: "/tmp/" + id });
it("agrees with the runtime search limit for trimmed code points, with or without a thread", () => {
  for (const token of ["a", "é", "e\u0301", "🚀", "🇫🇷", "👨‍👩‍👦", "𐐀", "é🚀"])
    for (const size of [
      2, 3, 39, 40, 41, 49, 50, 51, 66, 67, 99, 100, 101, 150, 199, 200, 201, 202,
    ])
      for (const pad of ["", "  "])
        for (const scoped of [false, true]) {
          const query = pad + token.repeat(size) + pad;
          const accepted = ClientMessage.safeParse({
            type: "search",
            requestId: "s",
            query,
            ...(scoped ? { threadId: "t" } : {}),
          }).success;
          expect(messageSearchState(query) === "long").toBe(!accepted);
        }
  expect(messageSearchState("🌙🌙")).toBe("short");
  expect(messageSearchState("🌙🌙🌙")).toBe("ready");
});
describe("search by title", () => {
  it.each([
    ["🌒", "Nouvelle 🌒"],
    ["𐐨genda", "𐐀genda"],
    ["Cafe\u0301", "Café"],
    ["É", "E\u0301toile"],
    ["b🚀e", "Boussole 🚀 et lune"],
    ["👩‍💻", "En route 👩‍💻"],
  ])("retrieves %s as typed in %s", (q, name) => expect(fuzzyMatch(q, name)).toBe(true));
  it("keeps the normal subsequence semantics", () => {
    expect(fuzzyMatch("tbs", "Tabliers")).toBe(true);
    expect(fuzzyMatch("tbs", "stable")).toBe(false);
    expect(fuzzyMatch("tbs", "")).toBe(false);
    expect(fuzzyMatch("", "")).toBe(true);
    expect(fuzzyMatch("tbs", "TBS")).toBe(true);
    expect(fuzzyMatch("🐈", "🐕")).toBe(false);
    expect(fuzzyMatch("\ud83d", "🐕")).toBe(false);
    expect(fuzzyMatch("\udc15", "🐕")).toBe(false);
  });
});
describe("transcript provenance", () => {
  const markdown = (item: Item) => threadMarkdown(t("t"), [item], []);
  const user = { id: "u", kind: "user", text: "Bonjour", at: 1 } as const;
  it.each(["planner", "bot", "hermes", "remarks", "pr"] as const)(
    "distinguishes %s from a typed message",
    (from) => {
      const result = markdown({ ...user, from });
      expect(result).not.toContain("## Toi");
      expect(result).toContain("Bonjour");
    },
  );
  it("labels generated briefs and keeps ordinary user messages", () => {
    expect(markdown({ ...user, byTeam: true })).not.toContain("## Toi");
    expect(markdown(user)).toContain("## Toi");
  });
  it.each(["pending", "in_progress", "completed", "failed"] as const)(
    "only a completed tool is checked (%s)",
    (status) => {
      const m = markdown({
        kind: "tool",
        id: "a",
        title: "Lire le fichier",
        toolKind: "read",
        at: 2,
        status,
        content: [],
      });
      expect(m.includes("✓")).toBe(status === "completed");
      expect(m.includes("✗")).toBe(status === "failed");
    },
  );
});
describe("portable archive", () => {
  const reserved = /^(?:con|nul|prn|aux|(?:com|lpt)[1-9¹²³]) *(?:[.]|$)/i;
  it.each(["CON.rendu", "AUX.txt", "PrN.pdf", "COM2.log", "Lpt1.essai", "COM¹.csv", "CON .txt"])(
    "makes %s a portable folder",
    (name) => {
      const result = exportPaths([t("t")], [p("t", name)]).get("t")!;
      expect(result.split("/")[0]).not.toMatch(reserved);
    },
  );
  it("guards standalone markdown downloads", () => {
    for (const name of ["NUL", "con", "PRN", "aux", "COM1", "LPT9"])
      expect(exportFileName(name)).not.toMatch(reserved);
    expect(exportFileName("Com12")).toBe("com12.md");
  });
  it("does not merge canonically equivalent project names", () => {
    const results = exportPaths([t("a"), t("b")], [p("a", "Démo"), p("b", "De\u0301mo")]);
    expect(new Set([...results.values()].map((k) => k.normalize("NFC").toLowerCase())).size).toBe(
      2,
    );
  });
  it("round-trips an archive path truncated just before an emoji", async () => {
    const projects = [p("t", "a".repeat(59) + "🌓")],
      threads = [t("t")];
    const entry = exportPaths(threads, projects).get("t")!;
    expect(new TextDecoder().decode(new TextEncoder().encode(entry))).toBe(entry);
    const zip = await exportArchive({
      projects,
      threads,
      agents: [],
      page: async () => ({ items: [], first: 1, earlier: 0 }),
    });
    expect(new TextDecoder().decode(zip)).toContain(entry);
  });
});

it("keeps an exact title first, even after 16 newer notes", () => {
  const exact = { title: "Étoile", updatedAt: 1 };
  const newer = Array.from({ length: 16 }, (_, i) => ({
    title: "Étoile - note " + i,
    updatedAt: 2 + i,
  }));
  const rows = [...newer, exact];
  expect(recentMatches(rows, "e\u0301toile", 12)).toEqual([exact, ...newer.slice(5).reverse()]);
  expect(rows[0]?.updatedAt).toBe(2);
});
