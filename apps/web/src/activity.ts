import { appText } from "./i18n/messages/app.ts";
import type { Item } from "@moonagentic/protocol";
import type { GlyphKind } from "./glyphs.ts";
import { refName } from "./local-files.ts";
import { cutAt } from "./text-cut.ts";

/** What a thread shows: some items as they are, the rest folded into a detail. */
export type FeedBlock =
  | { kind: "item"; index: number; clamp?: true }
  | { kind: "detail"; key: string; indices: number[] };

/**
 * Antigravity's own switches in and out of its plan mode: they change nothing the user
 * reads, so they are not shown at all.
 */
const PLAN_MODE = /^(?:run\s+)?(?:enter|exit)_plan_mode$/i;
/**
 * The plan a thread's agent keeps with MoonAgentic's `update_plan`, as Claude Code
 * (`mcp__moonagentic__update_plan`) or Antigravity (`Run mcp_moonagentic_update_plan`) name
 * it: its pill at the top of the thread shows it, not a line per call.
 */
const PLAN_TOOL = /^(?:run\s+)?mcp_{1,2}moonagentic_{1,2}update_plan\b/i;

/** A command that runs tests: `pnpm test`, `vitest`, `pytest`, `jest`, `cargo test`… */
export const TEST_CMD = /\b(?:test\w*|vitest|pytest|jest|rspec|mocha|playwright)\b/i;

/**
 * A tool that makes an image: Antigravity's `generate_image`, Codex's image generation, or
 * the same said in words (« Générer une image »).
 */
const IMAGE_TOOL =
  /\b(?:generate|create|draw|edit|make)[\s_-]?(?:an?\s+)?image|\bimage[\s_-]?gen|\bimagegen\b|\bg[ée]n[ée]r\w*\s+(?:une\s+|l['’]\s*|d['’]une\s+)?image|\bcr[ée]\w*\s+(?:une\s+|l['’]\s*)?image/i;

export const isImageGeneration = (item: Item | undefined) =>
  item?.kind === "tool" && IMAGE_TOOL.test(`${item.title} ${item.toolKind}`);

/** The image tool of a stretch still at work, if one is: its image is not there yet. */
export function imageInProgress(
  items: Item[],
  indices: number[],
): Extract<Item, { kind: "tool" }> | undefined {
  for (let k = indices.length - 1; k >= 0; k--) {
    const item = items[indices[k]!];
    if (item?.kind !== "tool" || !isImageGeneration(item)) continue;
    return item.status === "pending" || item.status === "in_progress" ? item : undefined;
  }
  return undefined;
}

/**
 * The images the tools of a stretch made that no answer of its turn names: shown in the
 * thread where their sketch was, since the agent's answer does not show them (Codex only
 * writes « Voici l'image »).
 */
export function unshownImages(items: Item[], indices: number[]): string[] {
  const made = indices.flatMap((i) => {
    const item = items[i];
    return item?.kind === "tool" && item.status === "completed" ? (item.images ?? []) : [];
  });
  if (!made.length) return [];
  let said = "";
  for (
    let i = indices[0]!;
    i < items.length && (i === indices[0] || items[i]?.kind !== "user");
    i++
  ) {
    const item = items[i]!;
    if (item.kind === "agent") said += `${item.text}\n`;
  }
  // Told by its name, as a path or as an address, with its spaces and accents encoded or not.
  const named = (ref: string) => {
    const name = refName(ref);
    return said.includes(name) || said.includes(encodeURI(name));
  };
  return [...new Set(made)].filter((ref) => !/[<>\n]/.test(ref) && !named(ref));
}

/** What shows them: each image as an answer would have written it. */
export const imagesMarkdown = (refs: string[]) =>
  refs.map((ref) => `![${refName(ref).replace(/[[\]\\]/g, "")}](<${ref}>)`).join("\n\n");

/** A tool that changes nothing the timeline reads: a plan mode switch, the plan kept atop. */
export const shownElsewhere = (item: Item | undefined) =>
  item?.kind === "tool" && (PLAN_MODE.test(item.title.trim()) || PLAN_TOOL.test(item.title.trim()));

/**
 * What a thread shows: the user's messages, each turn's last answer and what waits on the
 * user stay in sight. The rest of a turn, its thoughts, its tools, what the agent said on
 * the way and the permissions already answered, folds into one line per stretch, which
 * reads as the agent's live activity while it works.
 */
export function activityFeed(items: Item[]): FeedBlock[] {
  const blocks: FeedBlock[] = [];
  let start = 0;
  while (start < items.length) {
    let end = start + 1;
    while (end < items.length && items[end]?.kind !== "user") end++;
    const turn = Array.from({ length: end - start }, (_, i) => start + i);
    const lastAgent = turn.findLast((i) => items[i]?.kind === "agent");
    for (const i of turn) {
      const item = items[i]!;
      if (shownElsewhere(item)) continue;
      const fold =
        item.kind === "thought" ||
        (item.kind === "tool" && !item.questions) ||
        (item.kind === "permission" && item.outcome !== null) ||
        (item.kind === "agent" && i !== lastAgent);
      const before = blocks.at(-1);
      if (!fold) blocks.push({ kind: "item", index: i });
      else if (before?.kind === "detail") before.indices.push(i);
      else blocks.push({ kind: "detail", key: item.id, indices: [i] });
    }
    start = end;
  }
  return blocks;
}

/**
 * A search the agent runs on the web, not in the code: agents give it the `search` kind
 * too, so only its title tells (`search_web`, `google_search`, `WebSearch`, « Recherche web »).
 * A word in a search of the code (`grep google src/`, `apps/web/src`) is not the web.
 */
const WEB_SEARCH =
  /\b(?:web|google)[\s_-]?search|\bsearch(?:ing)?[\s_:-]+(?:(?:the|on)[\s_]+)?(?:web|google|internet)\b|\brecherch\w*[\s_:-]+(?:sur[\s_]+(?:le[\s_]+)?)?(?:web|google|internet)\b|^\W*https?:\/\//i;

/** The last name of a file in a tool's title, such as `session.ts` in a full path. */
function fileIn(title: string): string | undefined {
  const names = title.match(/[^\s/\\"'`]+\.[A-Za-z0-9]{1,8}(?=$|[\s"'`:,)])/g);
  return names?.at(-1);
}

const clip = (text: string, max = 60) =>
  text.length > max ? `${text.slice(0, cutAt(text, max - 1)).trimEnd()}…` : text;

/** What the agent is doing, in a few words, from the item it is at. */
export function activityLabel(item: Item | undefined): string {
  if (!item) return appText("working");
  switch (item.kind) {
    case "thought":
      return appText("thinking");
    case "agent":
      return appText("writing");
    case "permission":
      return clip(item.title);
    case "tool": {
      if (isImageGeneration(item)) return appText("creatingImage");
      const file = fileIn(item.title);
      switch (item.toolKind) {
        case "read":
          return file ? appText("reading", file) : appText("readingFiles");
        case "edit":
          return file ? appText("editing", file) : appText("editingFiles");
        case "delete":
          return file ? appText("deleting", file) : appText("deletingFiles");
        case "move":
          return file ? appText("moving", file) : appText("movingFiles");
        case "search":
          return WEB_SEARCH.test(item.title) ? appText("searchingWeb") : appText("searchingCode");
        case "execute":
          return TEST_CMD.test(item.title) ? appText("runningTests") : appText("runningCommand");
        case "fetch":
          return appText("browsingWeb");
        case "think":
          return appText("thinking");
        default:
          return clip(item.title);
      }
    }
    default:
      return appText("working");
  }
}

/** The picture of what the agent is doing, from the same item as its label. */
export function activityGlyph(item: Item | undefined): GlyphKind {
  if (!item || item.kind === "user") return "demarre";
  switch (item.kind) {
    case "thought":
      return "pense";
    case "agent":
      return "ecrit";
    case "permission":
      return item.outcome === null ? "attend" : "travaille";
    case "tool":
      if (item.questions) return "attend";
      switch (item.toolKind) {
        case "read":
          return "lit";
        case "edit":
        case "delete":
        case "move":
          return "modifie";
        case "search":
          return WEB_SEARCH.test(item.title) ? "web" : "cherche";
        case "execute":
          return TEST_CMD.test(item.title) ? "tests" : "commande";
        case "fetch":
          return "web";
        case "think":
          return "pense";
        default:
          return "travaille";
      }
    default:
      return "travaille";
  }
}

/** The steps a folded stretch holds, and how many of them failed. */
export function activitySteps(items: Item[], indices: number[]) {
  const tools = indices.map((i) => items[i]).filter((i) => i?.kind === "tool");
  return {
    steps: tools.length,
    failed: tools.filter((t) => t?.kind === "tool" && t.status === "failed").length,
  };
}
