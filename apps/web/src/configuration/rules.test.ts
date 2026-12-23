import type { MemoryEntry, MemoryOverview, ProjectSetup } from "@moonagentic/protocol";
import { expect, it } from "vitest";
import { localRules, potentialConflicts, withoutRule, difference } from "./rules.ts";

const setup: ProjectSetup = {
  rules: {
    text: "# Liste\r\nFormat00 exige le format texte.\r\n~~~\r\nFormat00 exige la sortie XML.\r\n~~~\r\n",
    exists: true,
  },
  rulesUpdatedAt: 999,
  memory: { text: "" },
  claude: "missing",
  skills: [],
  commands: [],
};
const entries = Array.from({ length: 10 }, (_, i) =>
  ["global", "p"].map((scope): MemoryEntry => ({
    id: scope + i,
    scope,
    scopeLabel: scope,
    source: "moon",
    text: "Format0" + i + " exige la sortie " + (scope === "p" ? "JSON" : "CSV") + " uniquement.",
    learned:
      scope === "p"
        ? { by: "thread", at: 77, words: { at: 1, text: "Noter " + i } }
        : { by: "user", at: 44 },
    forget: true,
    move: true,
  })),
).flat();
const overview = (notes: MemoryEntry[]): MemoryOverview => ({
  groups: [{ kind: "project", id: "demo", title: "Test", entries: notes }],
  review: [],
  scopes: [],
});
it("finds all ten prepared contradictions, plus two involving the repository line", () => {
  const rules = localRules(
    "p",
    setup,
    overview([...entries, { ...entries[0]!, scope: "other", id: "private" }]),
  );
  expect(rules).toHaveLength(21);
  expect(rules.filter((r) => r.at && r.scope && r.title)).toHaveLength(21);
  expect(rules.filter((r) => r.quote?.startsWith("Noter"))).toHaveLength(10);
  const { pairs } = potentialConflicts(rules);
  expect(pairs).toHaveLength(12);
  for (let i = 0; i < 10; i++)
    expect(pairs.find((p) => p.a.id === "global" + i && p.b.id === "p" + i)).toBeDefined();
  const kept = potentialConflicts(localRules("p", setup, overview(entries.slice(1)))).pairs;
  expect(kept).toHaveLength(10);
  expect(kept.some((p) => [p.a.id, p.b.id].includes("global0"))).toBe(false);
  const line = rules[20]!;
  const after = withoutRule(setup.rules.text, line);
  expect(after).toBe(setup.rules.text.replace("Format00 exige le format texte.\r\n", ""));
  expect(difference(setup.rules.text, after)).toContain("− Format00");
  expect(() => withoutRule("changement", line)).toThrow();
});
it("separates agreement, negation, language and an unknown revision", () => {
  const rules = localRules(
    "p",
    {
      ...setup,
      rules: {
        text: "Utiliser pnpm.\nNe jamais utiliser pnpm.\nToujours utiliser pnpm.\nRépondre en anglais.\nRépondre en français.",
        exists: true,
      },
    },
    overview([{ ...entries[0]!, learned: undefined }]),
  );
  expect(rules[0]?.at).toBeUndefined();
  expect(potentialConflicts(rules).pairs).toHaveLength(3);
  expect(
    potentialConflicts(
      Array.from({ length: 40 }, (_, i) => ({
        ...rules[1]!,
        id: String(i),
        text: "Sortie exige type" + i,
      })),
    ).truncated,
  ).toBe(true);
});

it("anchors only active lines, never suggests deleting examples, quotes or comments", () => {
  const lines = [
    "<!-- portable",
    "Format00 exige X.",
    "-->",
    "````md",
    "```",
    "Format00 exige Y.",
    "```",
    "````",
    "> Format00 exige Z.",
    "    Format00 exige Q.",
    "- Format00 exige A.",
    "- Format00 exige B.",
  ];
  const text = lines.join("\r\n");
  const rules = localRules("p", { ...setup, rules: { text, exists: true } }, overview([]));
  expect(rules.map((r) => r.line)).toEqual([10, 11]);
  expect(potentialConflicts(rules).pairs).toHaveLength(1);
  expect(withoutRule(text, rules[1]!)).toBe(lines.slice(0, -1).join("\r\n"));
});
