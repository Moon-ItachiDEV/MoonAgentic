import type { AgentInfo, ServerJournal, Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { composerCommands, resolveSubmission } from "./commands.ts";
import { logMarkdown } from "./log.ts";

const agents: AgentInfo[] = [
  {
    id: "antigravity",
    name: "Antigravity",
    short: "AG",
    available: true,
    models: [
      { id: "gemini-orch", name: "Orchestrator (Neon)" },
      { id: "gemini-neon", name: "Gemini 4 Neon" },
    ],
    settings: [
      {
        id: "effort",
        kind: "effort",
        current: "medium",
        choices: [
          { id: "low", name: "Bas" },
          { id: "medium", name: "Moyen" },
          { id: "high", name: "Élevé" },
        ],
      },
    ],
  },
  { id: "claude", name: "Claude Code", short: "CC", available: true, models: [] },
];

const base = { status: "idle", createdAt: 1, updatedAt: 1, projectId: "p1" } as const;
const coordinator: Thread = {
  ...base,
  id: "coo-123456",
  title: "Coordinateur",
  agentId: "claude",
  model: "fable",
  permissionMode: "full",
  kind: "coordinator",
};
const thread: Thread = {
  ...base,
  id: "thr-abcdef",
  title: "Vérification du projet à jour",
  agentId: "antigravity",
  model: "gemini-orch",
  settings: { effort: "high" },
  permissionMode: "edits",
  openedBy: coordinator.id,
};
const journal: ServerJournal = {
  generatedAt: new Date(2026, 10, 28, 19, 42).getTime(),
  version: "0.1.21",
  about: ["19:00:00 [coordinateur] fil thr-abcdef ouvert par le coordinateur coo-123456"],
  recent: ["19:00:00 [coordinateur] fil thr-abcdef ouvert", "19:00:01 ```piège```"],
  masked: false,
  running: "gemini-neon",
};

describe("/log", () => {
  it("is one of MoonAgentic's commands, in a thread and outside one", () => {
    for (const inThread of [true, false]) {
      const commands = composerCommands({
        agent: undefined,
        agentCommands: [],
        projectCommands: [],
        inThread,
      });
      expect(commands.find((c) => c.name === "log")).toMatchObject({ action: "log" });
      expect(resolveSubmission("/log", commands)).toEqual({
        kind: "action",
        action: "log",
        rest: "",
      });
    }
  });

  it("reads as a page: the thread's agent, model, what it runs on, who opened it, the journal", () => {
    const text = logMarkdown({ journal, thread, threads: [coordinator, thread], agents });
    expect(text).toBe(
      [
        "# Journal MoonAgentic",
        "",
        "v0.1.21 · 28/11/2026 19:42",
        "",
        "## Ce fil",
        "",
        "- Titre : Vérification du projet à jour (`thr-abcdef`)",
        "- Agent : Antigravity (`antigravity`) · Orchestrator (Neon) (`gemini-orch`)",
        "- Tourne sur : Gemini 4 Neon (`gemini-neon`)",
        "- Effort : UltraMoon (`high`)",
        "- Accès : Éditions auto",
        "- Ouvert par le coordinateur `coo-123456` : Claude Code (`claude`) · `fable`",
        "",
        "## Le serveur sur ce fil",
        "",
        "```text",
        "19:00:00 [coordinateur] fil thr-abcdef ouvert par le coordinateur coo-123456",
        "```",
        "",
        "## Fin du journal du serveur",
        "",
        // A line that holds a fence does not close the block.
        "````text",
        "19:00:00 [coordinateur] fil thr-abcdef ouvert",
        "19:00:01 ```piège```",
        "````",
        "",
      ].join("\n"),
    );
  });

  it("says so when the server wrote nothing, or keeps the journal back while a project is locked", () => {
    const text = logMarkdown({
      journal: { ...journal, about: [], recent: [], masked: true, running: "gemini-orch" },
      thread: { ...thread, openedBy: undefined },
      threads: [],
      agents,
    });
    expect(text).not.toContain("Tourne sur");
    expect(text).not.toContain("Ouvert par");
    expect(text).toContain("## Le serveur sur ce fil\n\nAucune ligne aujourd'hui ni hier.");
    expect(text).toContain("## Fin du journal du serveur\n\nMasquée : un projet est verrouillé.");
  });

  it("outside a thread, gives the end of the journal alone", () => {
    const text = logMarkdown({ journal, thread: undefined, threads: [], agents });
    expect(text).not.toContain("## Ce fil");
    expect(text).toContain("## Fin du journal du serveur");
  });
});
