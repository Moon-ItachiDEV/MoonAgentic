import { profilesText } from "../i18n/messages/profiles.ts";
import type { MemoryOverview, ProjectSetup } from "@moonagentic/protocol";
import { instructionLines } from "@moonagentic/protocol/project-profile";
import { entrySource, writtenAt } from "../memory-view.ts";

export interface Rule {
  id: string;
  title: string;
  scope: string;
  at?: number;
  text: string;
  quote?: string;
  canForget?: boolean;
  line?: number;
}
export function localRules(project: string, setup: ProjectSetup, memory: MemoryOverview) {
  const rules: Rule[] = [];
  for (const group of memory.groups)
    for (const e of group.entries) {
      if (e.scope !== "global" && e.scope !== project) continue;
      rules.push({
        id: e.id,
        title: [
          entrySource(e) || profilesText("moonagenticMemory"),
          e.learned?.threadTitle ?? e.learned?.agent,
        ]
          .filter(Boolean)
          .join(" · "),
        scope: e.scopeLabel,
        text: e.text,
        at: writtenAt(e),
        quote: e.learned?.words?.text,
        canForget: e.source === "moon" && e.forget,
      });
    }
  for (const { raw, line, text } of instructionLines(setup.rules.text).lines) {
    rules.push({
      id: "file-" + line,
      title: profilesText("agentsMdLine") + (line + 1),
      scope: profilesText("sharedRepository"),
      at: setup.rulesUpdatedAt,
      line,
      text,
      quote: raw,
    });
  }
  return rules;
}
function claim(text: string) {
  const clause = text
    .slice(0, 1000)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[.!?;]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  const subject = clause.match(
    /^(.{1,100}?)\s*(?:\b(?:exige|impose|requiert|doit etre|requires?|must be)\b|:|=)\s*(.+)$/,
  );
  if (subject) {
    const value = subject[2]!
      .replace(/^(?:(?:la|le|du|un|une|les|au|la sortie|the|format|sortie|output) )+/, "")
      .replace(/ (?:uniquement|seulement|only)$/, "")
      .trim();
    if (value) return { key: "sujet " + subject[1]!.trim(), value };
  }
  const reply = clause.match(
    /^(?:repondre|reponds|repond|reponses?|ecrire|answer|reply) (?:toujours )?(?:en|in|au format) (?:format )?(\w+)$/,
  );
  if (reply) return { key: profilesText("languageAnswerFormat"), value: reply[1] };
  const verb = clause.match(
    /^(?:(?:ne |n’|n')?(pas |jamais |toujours |never |always |do not ))?((?:utilise[r]?|lancer|executer|activer|use|run|enable|disable|desactiver) .+)$/,
  );
  if (verb) {
    const value =
      /^(?:pas|jamais|never|do not)/.test(verb[1] ?? "") !==
      /^(?:disable|desactiver)/.test(verb[2]!)
        ? "non"
        : "oui";
    return {
      key: verb[2]!
        .replace(/^disable /, "enable ")
        .replace(/^desactiver /, "activer ")
        .replace(/^utiliser /, "utilise "),
      value,
    };
  }
  return undefined;
}
export function potentialConflicts(rules: Rule[]) {
  const groups = new Map<string, Map<string, Rule[]>>();
  const pairs: { a: Rule; b: Rule; key: string; reason: string }[] = [];
  for (const rule of rules) {
    const c = claim(rule.text);
    if (!c?.value) continue;
    const group = groups.get(c.key) ?? new Map<string, Rule[]>();
    groups.set(c.key, group);
    for (const [prev, others] of group) {
      if (prev === c.value) continue;
      for (const other of others) {
        if (pairs.length >= 200) return { pairs, truncated: true };
        pairs.push({
          a: other,
          b: rule,
          key: JSON.stringify([other.id, other.text, rule.id, rule.text]),
          reason: c.key + " · " + prev + " / " + c.value,
        });
      }
    }
    const peers = group.get(c.value) ?? [];
    peers.push(rule);
    group.set(c.value, peers);
  }
  return { pairs, truncated: false };
}
export function withoutRule(before: string, rule: Rule) {
  const lines = before.split("\n");
  if (rule.line === undefined || lines[rule.line]?.replace(/\r$/, "") !== rule.quote)
    throw new Error(profilesText("lineHasChangedReloadRules"));
  // Removing the final unterminated line also removes its separator, including
  // the carriage return in CRLF files. Leave every other separator untouched.
  if (rule.line === lines.length - 1 && rule.line > 0)
    lines[rule.line - 1] = lines[rule.line - 1]!.replace(/\r$/, "");
  lines.splice(rule.line, 1);
  return lines.join("\n");
}
/** The common prefix/suffix collapse without requiring a quadratic edit matrix. */
export function difference(before: string, after: string) {
  const a = before.split("\n"),
    b = after.split("\n");
  let start = 0,
    end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  return [
    profilesText("line") + (start + 1),
    ...a.slice(start, a.length - end).map((s) => "− " + s),
    ...b.slice(start, b.length - end).map((s) => "+ " + s),
  ].join("\n");
}
