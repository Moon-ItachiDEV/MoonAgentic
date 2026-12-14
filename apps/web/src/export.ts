import type { AgentInfo, Bot, Item, Thread } from "@moonagentic/protocol";

type Message = Extract<Item, { kind: "user" }>;

const sources: Record<NonNullable<Message["from"]>, string> = {
  coordinator: "Coordinateur",
  goal: "Objectif (relance automatique)",
  threads: "MoonAgentic (nouvelles des fils)",
  planner: "Planner · tâche planifiée",
  pr: "Pull request · correction automatique",
  remarks: "Pull request · remarques de revue",
  hermes: "Hermes",
  bot: "Message d’un bot",
};

const toolMark = {
  pending: "En attente ·",
  in_progress: "En cours ·",
  completed: "✓ Terminé ·",
  failed: "✗ Échec ·",
} satisfies Record<Extract<Item, { kind: "tool" }>["status"], string>;

/** The thread as a Markdown document: messages, plans and tool steps, in order. */
export function threadMarkdown(
  thread: Thread,
  items: Item[],
  agents: AgentInfo[],
  bots: readonly Pick<Bot, "id" | "name">[] = [],
): string {
  const origin = (item: Message) => {
    if (!item.from) return item.byTeam ? "MoonAgentic · revue" : "Toi";
    if (item.from === "bot" && item.fromBot) {
      const label = bots
        .find((b) => b.id === item.fromBot)
        ?.name.replace(/\s+/g, " ")
        .trim();
      if (label) return `Message du bot ${label}`;
    }
    return sources[item.from];
  };
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id;
  // Who wrote each agent message: the thread's agent, or the one it was handed over from.
  const authors: string[] = [];
  let author = thread.agentId;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item?.kind === "handoff") author = item.from;
    authors[i] = author;
  }
  const lines = [`# ${thread.title}`, ""];
  items.forEach((item, i) => {
    switch (item.kind) {
      case "user":
        lines.push(`## ${origin(item)}`, "");
        if (item.text) lines.push(item.text, "");
        // The export is text alone: an image is named, not carried.
        for (const image of item.images ?? []) {
          lines.push(
            `*${image.mime.startsWith("video/") ? "Vidéo" : "Image"} jointe : ${image.name}*`,
            "",
          );
        }
        return;
      case "agent":
        lines.push(
          `## ${item.authorName ?? name(item.agentId ?? authors[i] ?? thread.agentId)}`,
          "",
          item.text,
          "",
        );
        return;
      case "plan":
        lines.push(
          "**Plan**",
          "",
          ...item.entries.map((e) => `- [${e.status === "completed" ? "x" : " "}] ${e.content}`),
          "",
        );
        return;
      case "tool":
        lines.push(`> ${toolMark[item.status]} ${item.title}`, "");
        return;
      case "handoff":
        lines.push(`*${name(item.from)} passe le relais à ${name(item.to)}.*`, "");
        return;
      case "restarted":
        lines.push("*Session perdue : l'agent repart de l'historique du fil.*", "");
        return;
      case "cancelled":
        lines.push("*Tour arrêté.*", "");
        return;
      case "moved":
        lines.push(`*Déplacée dans ${item.name}.*`, "");
        return;
      case "artifact":
        lines.push(`> Artefact : ${item.title} (v${item.version})`, "");
        return;
      case "opened":
        lines.push(`> Fil ouvert : ${item.title}`, "");
        return;
      case "result":
        lines.push(`> Résultat de « ${item.title} » : ${item.summary}`, "");
        if (item.report) lines.push(item.report, "");
        return;
      case "thought":
      case "permission":
        return;
    }
  });
  // Every block already ends with an empty line. Trimming here would
  // remove significant spaces and line breaks in the last message.
  return lines.join("\n");
}

/** A Windows device name remains reserved before a file extension. */
export function portableName(name: string, suffix: string): string {
  const dot = name.indexOf(".");
  const first = (dot < 0 ? name : name.slice(0, dot)).trimEnd();
  return /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(first)
    ? first + "-" + suffix + (dot < 0 ? "" : name.slice(dot))
    : name;
}

/** A file name made from the thread's title. */
export function exportFileName(title: string): string {
  const slug = title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .toLowerCase();
  return `${portableName(slug || "discussion", "fil")}.md`;
}

/** Hands the browser a Markdown file to save. */
export function downloadMarkdown(fileName: string, markdown: string): void {
  const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
