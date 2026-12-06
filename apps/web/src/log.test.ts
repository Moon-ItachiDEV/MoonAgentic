import type { ServerJournal } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { answerBlocks } from "./answer-blocks.ts";
import { composerCommands, resolveSubmission } from "./commands.ts";
import { guardJournalAgainstLock, logMarkdown } from "./log.ts";
import { makeAgent, makeThread } from "./test-helpers.ts";

const agents = [
  makeAgent({
    id: "antigravity",
    name: "Antigravity",
    short: "AG",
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
  }),
  makeAgent({ id: "claude", name: "Claude Code", short: "CC", models: [] }),
];

const coordinator = makeThread({
  id: "coo-123456",
  title: "Coordinateur",
  agentId: "claude",
  model: "fable",
  permissionMode: "full",
  kind: "coordinator",
});
const thread = makeThread({
  id: "thr-abcdef",
  title: "Vérification du projet à jour",
  agentId: "antigravity",
  model: "gemini-orch",
  settings: { effort: "high" },
  permissionMode: "edits",
  openedBy: coordinator.id,
});
const journal: ServerJournal = {
  generatedAt: new Date(2026, 10, 28, 19, 42).getTime(),
  version: "0.1.21",
  about: ["19:00:00 [coordinateur] fil thr-abcdef ouvert par le coordinateur coo-123456"],
  recent: ["19:00:00 [coordinateur] fil thr-abcdef ouvert", "19:00:01 ```piège```"],
  masked: false,
  running: "gemini-neon",
};
const md = (over: Partial<Parameters<typeof logMarkdown>[0]> = {}) =>
  logMarkdown({ journal, thread, threads: [], agents, ...over });

describe("/log", () => {
  it("exposes /log as an app command and formats thread, masked, github, and home journals", () => {
    const cmds = composerCommands({ agent: undefined, agentCommands: [], projectCommands: [] });
    expect(cmds.find((c) => c.name === "log")).toMatchObject({ action: "log" });
    expect(resolveSubmission("/log", cmds)).toEqual({ kind: "action", action: "log", rest: "" });

    expect(md({ threads: [coordinator, thread] })).toBe(
      `# Journal MoonAgentic\n\nv0.1.21 · 28/11/2026 19:42\n\n## Ce fil\n\n` +
        `- Titre : Vérification du projet à jour (\`thr-abcdef\`)\n` +
        `- Agent : Antigravity (\`antigravity\`) · Orchestrator (Neon) (\`gemini-orch\`)\n` +
        `- Tourne sur : Gemini 4 Neon (\`gemini-neon\`)\n` +
        `- Effort : UltraMoon (\`high\`)\n` +
        `- Accès : Éditions auto\n` +
        `- Ouvert par le coordinateur \`coo-123456\` : Claude Code (\`claude\`) · \`fable\`\n\n` +
        `## Le serveur sur ce fil\n\n\`\`\`text\n${journal.about[0]}\n\`\`\`\n\n` +
        `## Fin du journal du serveur\n\n\`\`\`\`text\n${journal.recent.join("\n")}\n\`\`\`\`\n`,
    );

    const masked = md({
      journal: { ...journal, about: [], recent: [], masked: true, running: "gemini-orch" },
      thread: { ...thread, openedBy: undefined },
    });
    expect(masked).not.toContain("Tourne sur");
    expect(masked).not.toContain("Ouvert par");
    expect(masked).toContain("## Le serveur sur ce fil\n\nAucune ligne aujourd'hui ni hier.");
    expect(masked).toContain("## Fin du journal du serveur\n\nMasquée : un projet est verrouillé.");

    const ghLine =
      "18:00:00 [github] connexion effacée : GitHub a refusé le jeton (401) sur GET /user";
    const gh = md({
      journal: { ...journal, recent: [], masked: true, github: [ghLine] },
      thread: undefined,
    });
    expect(gh).toContain(`## Connexion GitHub\n\n\`\`\`text\n${ghLine}\n\`\`\``);
    const home = md({ thread: undefined });
    expect(home).not.toContain("Connexion GitHub");
    expect(home).not.toContain("## Ce fil");
    expect(home).toContain("## Fin du journal du serveur");
  });

  it("resists fence breakout and guards in-flight journals when a project becomes locked", () => {
    const hostile: ServerJournal = {
      ...journal,
      about: ["12:00:00 `a` ```b```"],
      recent: [
        "12:00:00 `a`\r```\r## Spoof\r[Open](https://evil.example)",
        "12:00:01 `x`\n````\n## Spoof2\n[Click](https://evil.example)",
      ],
    };
    const text = md({ journal: hostile, threads: [coordinator, thread] });
    expect(text).not.toContain("\r");
    expect(text).toContain("## Le serveur sur ce fil\n\n````text\n12:00:00 `a` ```b```\n````");
    expect(text).toContain("## Fin du journal du serveur\n\n`````text\n");
    const html = answerBlocks(text).join("\n");
    expect(html).not.toContain("<h2>Spoof");
    expect(html).not.toContain("<a ");

    const projects: { id: string; locked?: boolean }[] = [{ id: "p1" }, { id: "p2", locked: true }];
    const masked = { ...journal, recent: [], masked: true };
    const guard = (id: string | undefined, ps = projects) =>
      guardJournalAgainstLock(journal, id, { projects: ps, threads: [thread] });
    expect(guard(thread.id, [{ id: "p1" }])).toBe(journal);
    expect(guard(thread.id)).toEqual(masked);
    expect(guard(undefined)).toEqual(masked);
    expect(guard("thr-secret")).toBeNull();
    expect(guard(thread.id, [{ id: "p1", locked: true }])).toBeNull();
  });
});
