import type { AgentInfo, ServerJournal, Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { answerBlocks } from "./answer-blocks.ts";
import { composerCommands, resolveSubmission } from "./commands.ts";
import { guardJournalAgainstLock, logMarkdown } from "./log.ts";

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

  it("tells the GitHub sign-in's story, even while a project is locked", () => {
    const line =
      "18:00:00 [github] connexion effacée : GitHub a refusé le jeton (401) sur GET /user";
    const text = logMarkdown({
      journal: { ...journal, recent: [], masked: true, github: [line] },
      thread: undefined,
      threads: [],
      agents,
    });
    expect(text).toContain(`## Connexion GitHub\n\n\`\`\`text\n${line}\n\`\`\``);
    expect(logMarkdown({ journal, thread: undefined, threads: [], agents })).not.toContain(
      "Connexion GitHub",
    );
  });

  it("outside a thread, gives the end of the journal alone", () => {
    const text = logMarkdown({ journal, thread: undefined, threads: [], agents });
    expect(text).not.toContain("## Ce fil");
    expect(text).toContain("## Fin du journal du serveur");
  });

  it("cannot break out of its code fence with later backtick runs or bare carriage returns", () => {
    const hostile: ServerJournal = {
      ...journal,
      about: ["12:00:00 `a` ```b```"],
      recent: [
        "12:00:00 `a`\r```\r## Spoof\r[Open](https://evil.example)",
        "12:00:01 `x`\n````\n## Spoof2\n[Click](https://evil.example)",
      ],
    };
    const text = logMarkdown({ journal: hostile, thread, threads: [coordinator, thread], agents });
    expect(text).not.toContain("\r");
    // Longest backtick run in `about` is 3 (even though a 1-backtick run appears earlier).
    expect(text).toContain("## Le serveur sur ce fil\n\n````text\n12:00:00 `a` ```b```\n````");
    // Longest backtick run in `recent` is 4, so the opening/closing fence uses 5 backticks.
    expect(text).toContain("## Fin du journal du serveur\n\n`````text\n");
    const html = answerBlocks(text).join("\n");
    expect(html).not.toContain("<h2>Spoof");
    expect(html).not.toContain("<a ");
  });

  it("guards an in-flight journal response when a project becomes locked before it resolves", () => {
    const projects = [
      { id: "p1", locked: undefined },
      { id: "p2", locked: true },
    ];
    // No locked project: untouched.
    expect(
      guardJournalAgainstLock(journal, thread.id, {
        projects: [{ id: "p1" }],
        threads: [thread],
      }),
    ).toBe(journal);

    // Another project became locked while an open thread's pre-lock response was in flight:
    // recent tail lines must be masked out.
    expect(
      guardJournalAgainstLock(journal, thread.id, {
        projects,
        threads: [thread],
      }),
    ).toEqual({ ...journal, recent: [], masked: true });

    // Home screen (/log without a thread) also masks pre-lock recent lines.
    expect(
      guardJournalAgainstLock(journal, undefined, {
        projects,
        threads: [thread],
      }),
    ).toEqual({ ...journal, recent: [], masked: true });

    // The thread's own project became locked (its thread was stripped from state.threads):
    // must return null so LogCard closes without rendering anything.
    expect(
      guardJournalAgainstLock(journal, "thr-secret", {
        projects,
        threads: [thread],
      }),
    ).toBeNull();
    expect(
      guardJournalAgainstLock(journal, thread.id, {
        projects: [{ id: "p1", locked: true }],
        threads: [thread],
      }),
    ).toBeNull();
  });
});
