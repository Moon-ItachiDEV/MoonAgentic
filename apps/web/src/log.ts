// What « /log » shows in the chat: the conversation's own facts and what the server wrote
// about it, as a Markdown text that reads as it is and pastes as it is to an agent.
import type { AgentInfo, ServerJournal, Thread } from "@moonagentic/protocol";
import { effortOf } from "./effort.ts";
import { modelNameOf } from "./model-label.ts";

const ACCESS: Record<Thread["permissionMode"], string> = {
  supervised: "Demande d'abord",
  edits: "Éditions auto",
  full: "Accès complet",
};

const pad = (n: number) => String(n).padStart(2, "0");
const stamp = (at: number) => {
  const d = new Date(at);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** A fence no line of the journal closes. */
const block = (lines: string[]) => {
  const longest = Math.max(2, ...lines.map((l) => /`+/.exec(l)?.[0].length ?? 0));
  const fence = "`".repeat(longest + 1);
  return [`${fence}text`, ...lines, fence];
};

/** « Name (`id`) », or the id alone when it is all there is. */
const named = (name: string | undefined, id: string) =>
  name && name !== id ? `${name} (\`${id}\`)` : `\`${id}\``;

function agentLine(t: Thread, agents: AgentInfo[]) {
  const agent = agents.find((a) => a.id === t.agentId);
  const model = t.model && named(modelNameOf(agent?.models, t.model), t.model);
  return `${named(agent?.name, t.agentId)}${model ? ` · ${model}` : ""}`;
}

export function logMarkdown(options: {
  journal: ServerJournal;
  thread: Thread | undefined;
  threads: Thread[];
  agents: AgentInfo[];
}): string {
  const { journal, thread: t, threads, agents } = options;
  const lines = [
    "# Journal MoonAgentic",
    "",
    [journal.version && `v${journal.version}`, stamp(journal.generatedAt)]
      .filter(Boolean)
      .join(" · "),
    "",
  ];
  if (t) {
    const agent = agents.find((a) => a.id === t.agentId);
    const effort = effortOf(agent, t.model, t.settings);
    const by = t.openedBy ? threads.find((x) => x.id === t.openedBy) : undefined;
    const lead = t.parentId ? threads.find((x) => x.id === t.parentId) : undefined;
    lines.push(
      t.kind === "coordinator" ? "## Coordinateur" : "## Ce fil",
      "",
      `- Titre : ${t.title} (\`${t.id}\`)`,
      `- Agent : ${agentLine(t, agents)}`,
    );
    if (journal.running && journal.running !== t.model) {
      lines.push(
        `- Tourne sur : ${named(modelNameOf(agent?.models, journal.running), journal.running)}`,
      );
    }
    if (effort?.name) lines.push(`- Effort : ${effort.name} (\`${effort.value}\`)`);
    lines.push(`- Accès : ${ACCESS[t.permissionMode]}`);
    if (t.openedBy) {
      lines.push(
        by
          ? `- Ouvert par le coordinateur \`${by.id}\` : ${agentLine(by, agents)}`
          : `- Ouvert par le coordinateur \`${t.openedBy}\``,
      );
    }
    if (lead) lines.push(`- Chef d'équipe \`${lead.id}\` : ${agentLine(lead, agents)}`);
    if (t.role) lines.push(`- Rôle : ${t.role}`);
    if (t.error) lines.push(`- Dernière erreur : ${t.error.split("\n")[0]}`);
    lines.push("", "## Le serveur sur ce fil", "");
    if (journal.about.length) lines.push(...block(journal.about));
    else lines.push("Aucune ligne aujourd'hui ni hier.");
    lines.push("");
  }
  lines.push("## Fin du journal du serveur", "");
  if (journal.masked) lines.push("Masquée : un projet est verrouillé.");
  else if (journal.recent.length) lines.push(...block(journal.recent));
  else lines.push("Rien aujourd'hui.");
  return `${lines.join("\n")}\n`;
}
