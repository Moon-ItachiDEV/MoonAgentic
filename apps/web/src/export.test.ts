import type { Item, Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { exportFileName, threadMarkdown } from "./export.ts";
import { makeAgent, makeAgentItem, makeThread, makeUserItem } from "./test-helpers.ts";

describe("thread export", () => {
  it("writes messages, plans, steps, handoffs, events, images, and exportFileName", () => {
    const thread = makeThread({
      id: "t",
      projectId: "p",
      title: "Corrige l'écran",
      agentId: "b",
      permissionMode: "supervised",
    });
    const items: Item[] = [
      makeUserItem("1", "Corrige", 1),
      { id: "2", kind: "thought", text: "secret", at: 1 },
      { id: "3", kind: "plan", entries: [{ content: "Lire", status: "completed" }], at: 1 },
      {
        id: "4",
        kind: "tool",
        title: "Lire a.ts",
        toolKind: "read",
        status: "completed",
        content: [],
        at: 1,
      },
      makeAgentItem("5", "Fait.", 1),
      { id: "6", kind: "handoff", from: "a", to: "b", at: 1 },
      makeAgentItem("7", "Je reprends.", 1),
      { id: "8", kind: "moved", projectId: "p", name: "Démo", at: 1 },
      { id: "9", kind: "restarted", at: 1 },
      { id: "10", kind: "cancelled", at: 1 },
    ];
    const agents = [
      makeAgent({ id: "a", name: "Agent A", short: "A" }),
      makeAgent({ id: "b", name: "Agent B", short: "B" }),
    ];
    expect(threadMarkdown(thread, items, agents)).toBe(
      "# Corrige l'écran\n\n## Toi\n\nCorrige\n\n**Plan**\n\n- [x] Lire\n\n> ✓ Terminé · Lire a.ts\n\n" +
        "## Agent A\n\nFait.\n\n*Agent A passe le relais à Agent B.*\n\n## Agent B\n\nJe reprends.\n\n" +
        "*Déplacée dans Démo.*\n\n*Session perdue : l'agent repart de l'historique du fil.*\n\n*Tour arrêté.*\n",
    );
    expect(exportFileName("Corrige l'écran « Réglages »")).toBe("corrige-l-ecran-reglages.md");

    const image = { id: "i1", name: "maquette.png", mime: "image/png" as const, size: 12 };
    const imgMd = threadMarkdown(
      { id: "t", title: "Image", agentId: "a" } as Thread,
      [
        { id: "1", kind: "user", text: "Regarde", images: [image], at: 1 },
        { id: "2", kind: "user", text: "", images: [image], at: 2 },
      ],
      [],
    );
    expect(imgMd).toBe(
      "# Image\n\n## Toi\n\nRegarde\n\n*Image jointe : maquette.png*\n\n## Toi\n\n*Image jointe : maquette.png*\n",
    );
  });
});
