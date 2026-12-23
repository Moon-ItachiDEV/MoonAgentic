import type { Item } from "@moonagentic/protocol";
import { expect, it } from "vitest";
import { readZip, decode } from "./backup/zip.ts";
import { exportArchive } from "./data-export.ts";
import { threadMarkdown } from "./export.ts";
import { makeThread, makeProject } from "./test-helpers.ts";

const thread = makeThread({ id: "t", projectId: "p", title: "Relecture" });
const project = makeProject({ id: "p", name: "Démo" });
const bots = [{ id: "b", name: "Vénus" }];

async function both(items: Item[]) {
  const single = threadMarkdown(thread, items, [], bots);
  const data = await exportArchive({
    projects: [project],
    threads: [thread],
    agents: [],
    bots,
    page: async () => ({ first: 1, earlier: 0, items }),
  });
  const files = await readZip(new Uint8Array(data));
  const [{ file }] = JSON.parse(decode(files.get("fils.json")!));
  return [single, decode(files.get(file)!)];
}

it("preserves authors, order and message bodies in both exports", async () => {
  const entries: [Partial<Extract<Item, { kind: "user" }>>, string][] = [
    [{}, "Toi"],
    [{ from: "coordinator" }, "Coordinateur"],
    [{ from: "goal" }, "Objectif (relance automatique)"],
    [{ from: "pr" }, "Pull request · correction automatique"],
    [{ from: "remarks" }, "Pull request · remarques de revue"],
    [{ from: "hermes" }, "Hermes"],
    [{ from: "threads" }, "MoonAgentic (nouvelles des fils)"],
    [{ from: "bot" }, "Message d’un bot"],
    [{ from: "planner" }, "Planner · tâche planifiée"],
    [{ byTeam: true }, "MoonAgentic · revue"],
    [{ from: "bot", fromBot: "b" }, "Message du bot Vénus"],
    [{ from: "bot", fromBot: "removed" }, "Message d’un bot"],
  ];
  const items = entries.map(([props], i) => ({
    id: "u" + i,
    kind: "user" as const,
    at: i + 1,
    text: `  Consigne ${i}\n\n  Corps 🌗  `,
    ...props,
  }));
  const expected =
    "# Relecture\n\n" +
    entries.map(([, title], i) => `## ${title}\n\n${items[i]!.text}`).join("\n\n") +
    "\n";
  for (const doc of await both(items)) expect(doc).toBe(expected);
});
it("keeps the trailing whitespace of the final message in both exports", async () => {
  for (const doc of await both([{ id: "a", kind: "user", at: 1, text: "dernier message  \n" }]))
    expect(doc).toBe("# Relecture\n\n## Toi\n\ndernier message  \n\n");
});
it("records the status at export time, even while the work continues", async () => {
  const items: Extract<Item, { kind: "tool" }>[] = (
    ["pending", "in_progress", "completed", "failed"] as const
  ).map((status, i) => ({
    id: "e" + i,
    kind: "tool",
    toolKind: "read",
    title: "Étape " + i,
    status,
    content: [],
    at: i,
  }));
  const before = await both(items);
  items[0]!.status = "in_progress";
  items[1]!.status = "completed";
  const after = await both(items);
  for (const doc of before)
    expect(doc).toBe(
      "# Relecture\n\n> En attente · Étape 0\n\n> En cours · Étape 1\n\n> ✓ Terminé · Étape 2\n\n> ✗ Échec · Étape 3\n",
    );
  for (const doc of after)
    expect(doc).toBe(
      "# Relecture\n\n> En cours · Étape 0\n\n> ✓ Terminé · Étape 1\n\n> ✓ Terminé · Étape 2\n\n> ✗ Échec · Étape 3\n",
    );
});
