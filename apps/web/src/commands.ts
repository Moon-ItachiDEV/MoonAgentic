import { tr } from "./i18n/text.ts";
// The `/` commands the composer offers, and the `@` / `$` / `/` word being typed.
// Pure functions, so the priority rule between same-named commands is easy to test.
import type { AgentCommand, AgentInfo, ProjectCommand, Skill } from "@moonagentic/protocol";

/** Things MoonAgentic does itself rather than send to the agent. */
export type AppAction = "review" | "lock" | "log";

/**
 * Where a command comes from, in priority order when two share a name: MoonAgentic's own
 * actions, then the project's commands, then the agent's, then the skills (called as `$name`).
 */
export type CommandSource = "app" | "project" | "agent" | "skill";

const PRIORITY: CommandSource[] = ["app", "project", "agent", "skill"];

export interface ComposerCommand {
  name: string;
  description: string;
  source: CommandSource;
  /** Who offers it, shown beside it: MoonAgentic, the project, or the agent's name. */
  by: string;
  /** What to type after it. */
  hint?: string;
  /** The message a project command stands for. */
  template?: string;
  action?: AppAction;
  /** The skill it calls: picked or sent, it is written `$name`. */
  skill?: string;
  /** Who else offers a command of that name, which this one takes the place of. */
  hides?: string[];
}

/** The skills the user may call: not those only the agent calls (`user-invocable: false`). */
export const userSkills = <T extends Pick<Skill, "userInvocable">>(skills: T[]): T[] =>
  skills.filter((s) => s.userInvocable !== false);

/** Every command on offer, one per name, the winner of each name keeping who it hides. */
export function composerCommands(options: {
  agent: AgentInfo | undefined;
  /** The thread's own list, which beats the agent's last known one. */
  agentCommands: AgentCommand[] | undefined;
  projectCommands: ProjectCommand[];
  /** The skills of the folder, offered as `/name` too. */
  skills?: Skill[];
}): ComposerCommand[] {
  const { agent } = options;
  const app: ComposerCommand[] = [];
  const add = (name: string, description: string, action: AppAction) =>
    app.push({ name, description, source: "app", by: "MoonAgentic", action });
  app.push({
    name: "revue",
    description: tr("reviewCommand"),
    source: "app",
    by: "MoonAgentic",
    action: "review",
    hint: tr("prNumber"),
  });
  add("lock", tr("lockCommand"), "lock");
  add("log", tr("logCommand"), "log");

  const all: ComposerCommand[] = [
    ...app,
    ...options.projectCommands.map((c): ComposerCommand => ({
      name: c.name,
      description: c.description,
      source: "project",
      by: tr("project"),
      template: c.template,
      ...(c.template.includes("$ARGUMENTS") ? { hint: "arguments" } : {}),
    })),
    ...(options.agentCommands ?? agent?.commands ?? []).map((c): ComposerCommand => ({
      name: c.name,
      description: c.description,
      source: "agent",
      by: agent?.name ?? tr("agent"),
      ...(c.hint ? { hint: c.hint } : {}),
    })),
    ...userSkills(options.skills ?? []).map((s): ComposerCommand => ({
      name: s.name,
      description: s.description,
      source: "skill",
      by: s.plugin ? tr("skillTitle", s.plugin) : tr("skill"),
      skill: s.name,
    })),
  ];
  const byName = new Map<string, ComposerCommand>();
  for (const command of all.sort(
    (a, b) => PRIORITY.indexOf(a.source) - PRIORITY.indexOf(b.source),
  )) {
    const key = command.name.toLowerCase();
    const winner = byName.get(key);
    if (!winner) byName.set(key, command);
    // An agent that lists a skill as its own command (Claude Code does) runs it itself: the
    // same skill, nothing taken the place of.
    else if (winner.source === "agent" && command.source === "skill") continue;
    else if (!winner.hides?.includes(command.by)) {
      byName.set(key, { ...winner, hides: [...(winner.hides ?? []), command.by] });
    }
  }
  return [...byName.values()];
}

/** The commands whose name starts with what was typed, then those containing it. */
export function matchCommands(commands: ComposerCommand[], typed: string): ComposerCommand[] {
  const q = typed.toLowerCase();
  const starts = commands.filter((c) => c.name.toLowerCase().startsWith(q));
  const contains = q
    ? commands.filter((c) => !starts.includes(c) && c.name.toLowerCase().includes(q))
    : [];
  return [...starts, ...contains];
}

/** The message a command and what follows it stand for. */
export function fillTemplate(template: string, args: string): string {
  if (template.includes("$ARGUMENTS")) return template.replaceAll("$ARGUMENTS", () => args).trim();
  return args ? `${template}\n\n${args}` : template;
}

export type Submission =
  { kind: "action"; action: AppAction; rest: string } | { kind: "send"; text: string };

/** What sending this text does: run one of MoonAgentic's actions, or send a message. */
export function resolveSubmission(text: string, commands: ComposerCommand[]): Submission {
  const match = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  const command =
    match?.[1] && commands.find((c) => c.name.toLowerCase() === match[1]!.toLowerCase());
  if (!command) return { kind: "send", text };
  const args = (match[2] ?? "").trim();
  if (command.action) return { kind: "action", action: command.action, rest: args };
  if (command.skill)
    return { kind: "send", text: args ? `$${command.skill} ${args}` : `$${command.skill}` };
  if (command.template) return { kind: "send", text: fillTemplate(command.template, args) };
  return { kind: "send", text };
}

/** The `/`, `@` or `$` word the caret is in, with where it starts and ends. */
export interface Trigger {
  kind: "/" | "@" | "$";
  query: string;
  start: number;
  end: number;
}

const punctuation = /[.,;:!?)\]'"»…。，！？；：、]/u;
function withoutPunctuation(word: string) {
  let end = word.length;
  while (end && punctuation.test(word[end - 1]!)) end--;
  return word.slice(0, end);
}

export interface TypedMention {
  source: string;
  start: number;
  end: number;
}

/** A freshly typed @ or $ can touch the following word. Remember the edge
 * while the user types the query. A caret moved into an existing mention
 * must still complete the entire old word. */
export function typedMention(
  previous: string,
  text: string,
  caret: number,
  last?: TypedMention,
): TypedMention | undefined {
  if (!text[caret] || /\s/.test(text[caret])) return;
  const word = triggerAt(text, caret);
  if (!word || word.kind === "/") return;
  const oldEnd = previous.length - (text.length - caret);
  if (
    oldEnd < word.start ||
    previous.slice(oldEnd) !== text.slice(caret) ||
    previous.slice(0, word.start) !== text.slice(0, word.start)
  )
    return;
  const fresh = oldEnd === word.start || previous[word.start] !== word.kind;
  const continuing = last?.source === previous && last.start === word.start && last.end === oldEnd;
  if (fresh || continuing) return { source: text, start: word.start, end: caret };
}

export function triggerAt(text: string, caret: number, typed?: TypedMention): Trigger | null {
  const before = text.slice(0, caret);
  // Match the same Unicode whitespace as the word's right edge and messageTokens.
  let start = before.length;
  while (start && !/\s/.test(before[start - 1]!)) start--;
  const word = before.slice(start);
  const kind = word[0];
  if (kind !== "/" && kind !== "@" && kind !== "$") return null;
  // Any word can start with `/`, `@` or `$`; a path like /usr/bin is not a command.
  const query = word.slice(1);
  if (kind === "/" && query.includes("/")) return null;
  const after = /^\S*/.exec(text.slice(caret))?.[0] ?? "";
  const end =
    typed?.source === text && typed.start === start && typed.end >= caret
      ? typed.end
      : caret + withoutPunctuation(after).length;
  return { kind, query, start, end };
}

/** Keep a separator exactly as written, including a tab, line break or
 * non-breaking space. At a sentence boundary leave punctuation attached. */
export function mentionSeparator(rest: string): string {
  let end = 0;
  while (end < rest.length && punctuation.test(rest[end]!)) end++;
  if (end < rest.length && /\s/.test(rest[end]!)) return rest.slice(0, end + 1);
  // A dot can also start a path. CJK sentences need no intervening space.
  if (end < rest.length && !/^[。，！？；：、]/u.test(rest)) return "";
  return rest.slice(0, end);
}

/** Complete the trigger, adding a space only when a separator is missing. */
export function replaceTrigger(
  text: string,
  trigger: Trigger,
  value: string,
): { text: string; caret: number } {
  const rest = text.slice(trigger.end);
  const separator = mentionSeparator(rest);
  const left = text.slice(0, trigger.start) + value;
  return {
    text: left + (separator ? "" : " ") + rest,
    caret: left.length + (separator.length || 1),
  };
}

/** The text without the trigger's word, and where the caret goes. */
export function removeTrigger(text: string, trigger: Trigger): { text: string; caret: number } {
  const before = text.slice(0, trigger.start);
  let after = text.slice(trigger.end);
  // One space goes with the word, so no double space is left behind.
  if (!before || /\s$/.test(before)) after = after.replace(/^ /, "");
  return { text: before + after, caret: before.length };
}

/** Whether the trigger's word is the message's first word. */
export const atMessageStart = (text: string, trigger: Trigger): boolean =>
  !text.slice(0, trigger.start).trim();

/** How a file is written after `@`: between quotes when its path holds a space. */
export const mention = (file: string): string =>
  /\s/.test(file) && !file.includes('"') ? `@"${file}"` : `@${file}`;

/** Splits a message into plain text and the `@file` and `$skill` words it holds. */
export function messageTokens(text: string): { text: string; kind?: "file" | "skill" }[] {
  const parts: { text: string; kind?: "file" | "skill" }[] = [];
  const pattern = /(?<=^|[\s(])([@$])("[^"\n]+"|[^\s@$]+)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index;
    if (match[1] === "$" && !/^[A-Za-z]/.test(match[2] ?? "")) continue;
    // A sentence may end right after the word, unless it is between quotes.
    const quoted = match[2]?.startsWith('"');
    const word = quoted ? match[0] : withoutPunctuation(match[0]);
    if (word.length < 2) continue;
    if (at > last) parts.push({ text: text.slice(last, at) });
    parts.push({ text: word, kind: match[1] === "@" ? "file" : "skill" });
    last = at + word.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}
