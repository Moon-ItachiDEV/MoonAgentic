import {
  ROUTE_KINDS,
  type RouteKind,
  type AgentChoice,
  type AgentInfo,
  type ProjectSetup,
  type CoordinatorSettings,
} from "./index.ts";

/** Only known, machine-independent sentences may cross the project boundary.
 * Never serialize free-form AGENTS.md content, a skill body or a command. */
export const CONVENTIONS = {
  fr: "Répondre en français.",
  en: "Répondre en anglais.",
  concise: "Privilégier des réponses concises.",
  rationale: "Expliquer les choix techniques.",
  tests: "Ajouter un test de régression pour chaque correction.",
  review: "Relire les changements avant de conclure.",
  types: "Garder le typage strict.",
  access: "Vérifier l’accessibilité au clavier.",
  mobile: "Vérifier la mise en page sur mobile.",
  docs: "Documenter les changements d’interface publique.",
  small: "Préférer des changements ciblés.",
  local: "Utiliser des données fictives pour les essais.",
} as const;
export type Convention = keyof typeof CONVENTIONS;
export const PROFILE_AGENTS = [
  "claude",
  "codex",
  "antigravity",
  "cursor",
  "hermes",
  "demo",
  "demo-2",
];
export type ProfileRoute = { role: RouteKind; agentId: string | null; model?: string | null };
export interface ProjectProfile {
  version: 1;
  roles: ProfileRoute[];
  skills: string[];
  commands: string[];
  conventions: Convention[];
}
export type Routes = CoordinatorSettings["routes"];
const record = (o: unknown): o is Record<string, unknown> =>
  !!o && typeof o === "object" && !Array.isArray(o);
const only = (o: Record<string, unknown>, keys: string[]) =>
  Object.keys(o).every((k) => keys.includes(k));
export const publicName = (s: unknown): s is string =>
  typeof s === "string" &&
  /^[a-zA-Z0-9][\w.-]{0,62}$/.test(s) &&
  !/(?:secret|token|key|password|passphrase|bearer|auth|private|credential|gh[pousr]_|github_pat_|sk-|akia|[a-z0-9]{24})/i.test(
    s,
  );
const portableModel = (s: unknown): s is string =>
  publicName(s) &&
  /^(?:claude|sonnet|haiku|opus|gemini|gpt|openai|o[1-9]|codex|grok|cursor|auto|qwen|mistral|deepseek|llama|demo|moon)(?:[._-]|$)/i.test(
    s,
  );
const valid = (s: unknown): s is string[] =>
  Array.isArray(s) && s.length <= 100 && s.every(publicName) && new Set(s).size === s.length;
export function parseProfile(raw: string): ProjectProfile {
  const invalid = new Error(
    "Profil non reconnu. Utilise un profil MoonAgentic v1 contenant uniquement des rôles, conventions et références publiques.",
  );
  if (raw.length > 32000) throw invalid;
  let x: unknown;
  try {
    x = JSON.parse(raw);
  } catch {
    throw invalid;
  }
  if (
    !record(x) ||
    !only(x, ["version", "roles", "skills", "commands", "conventions"]) ||
    x.version !== 1 ||
    !Array.isArray(x.roles) ||
    x.roles.length > ROUTE_KINDS.length ||
    !valid(x.skills) ||
    !valid(x.commands) ||
    !valid(x.conventions) ||
    !x.conventions.every((k) => Object.hasOwn(CONVENTIONS, k)) ||
    (x.conventions.includes("fr") && x.conventions.includes("en"))
  )
    throw invalid;
  const roles: ProfileRoute[] = [];
  for (const role of x.roles) {
    if (
      !record(role) ||
      !only(role, ["role", "agentId", "model"]) ||
      !ROUTE_KINDS.some((k) => k === role.role) ||
      roles.some((r) => r.role === role.role) ||
      !(
        role.agentId === null ||
        (typeof role.agentId === "string" && PROFILE_AGENTS.includes(role.agentId))
      ) ||
      !(role.model === null || role.model === undefined || portableModel(role.model))
    )
      throw invalid;
    roles.push({
      role: role.role as RouteKind,
      agentId: role.agentId,
      ...(role.model !== undefined ? { model: role.model } : {}),
    });
  }
  return {
    version: 1,
    roles,
    skills: x.skills,
    commands: x.commands,
    conventions: x.conventions as Convention[],
  };
}
/**
 * A conservative shared view of AGENTS.md. Keep original line numbers for a
 * confirmed edit. A quoted example or a comment is never itself a directive.
 */
export function instructionLines(text: string) {
  const lines: { line: number; raw: string; text: string }[] = [];
  let fence = "",
    comment = false;
  for (const [line, raw] of text.split(/\r?\n/).entries()) {
    const s = raw.trim();
    const indented = /^(?: {4}| {0,3}\t)/.test(raw);
    if (fence) {
      if (!indented && s.startsWith(fence) && /^(?:`+|~+)$/.test(s)) fence = "";
      continue;
    }
    if (!comment) {
      if (!s || indented || s.startsWith(">")) continue;
      const marker = /^(`{3,}|~{3,})/.exec(s);
      if (marker) {
        fence = marker[0];
        continue;
      }
    }
    if (comment || s.includes("<!--")) {
      // Don't offer to remove a whole line containing mixed prose and comments.
      let from = 0;
      while (from < s.length) {
        if (!comment) {
          const open = s.indexOf("<!--", from);
          if (open < 0) break;
          from = open + 4;
          comment = true;
        }
        const close = s.indexOf("-->", from);
        if (close < 0) break;
        comment = false;
        from = close + 3;
      }
      continue;
    }
    if (/^(?:#|@|\||---$)/.test(s)) continue;
    const value = s.replace(/^[-*+] +/, "");
    if (value.startsWith(">")) continue;
    lines.push({ line, raw, text: value });
  }
  return { lines, canAppend: !fence && !comment };
}

function conventionsIn(instructions: ReturnType<typeof instructionLines>) {
  const lines = new Set(instructions.lines.map((l) => l.text));
  return (Object.keys(CONVENTIONS) as Convention[]).filter((key) => lines.has(CONVENTIONS[key]));
}
export function knownConventions(text: string) {
  return conventionsIn(instructionLines(text));
}
export function portableProfile(own: Routes, setup: ProjectSetup): ProjectProfile {
  const roles = ROUTE_KINDS.flatMap((role): ProfileRoute[] => {
    const route = own[role];
    if (!route) return [];
    const agentId = PROFILE_AGENTS.includes(route.agentId) ? route.agentId : null;
    return [
      {
        role,
        agentId,
        ...(route.model
          ? { model: agentId && portableModel(route.model) ? route.model : null }
          : {}),
      },
    ];
  });
  const names = (entries: { name: string }[]) =>
    [...new Set(entries.map((s) => s.name).filter(publicName))].slice(0, 100);
  return {
    version: 1,
    roles,
    commands: names(setup.commands),
    skills: names(setup.skills),
    conventions: knownConventions(setup.rules.text),
  };
}
export type Substitutions = Partial<
  Record<RouteKind, Pick<AgentChoice, "agentId" | "model"> | null>
>;
export const routeLabel = (route: AgentChoice | undefined) =>
  route ? [route.agentId, route.model].filter(Boolean).join(" · ") : "Réglage hérité";
export function available(
  agentId: string | null,
  model: string | null | undefined,
  agents: AgentInfo[],
) {
  const agent = agents.find((a) => a.id === agentId && a.available);
  return !!agent && model !== null && (!model || !!agent.models?.some((m) => m.id === model));
}
export interface ProfileChanges {
  added: string[];
  routes: { role: RouteKind; before: string; after: string; resetsOptions: boolean }[];
  skipped: string[];
}
export function planProfile(
  profile: ProjectProfile,
  choices: Substitutions,
  own: Routes,
  rules: ProjectSetup["rules"],
  agents: AgentInfo[],
) {
  const routes = { ...own };
  const changes: ProfileChanges = { added: [], routes: [], skipped: [] };
  for (const target of profile.roles) {
    const { role } = target;
    const route = Object.hasOwn(choices, role) ? choices[role] : target;
    if (route === null) {
      changes.skipped.push(role + " · valeur locale conservée");
      continue;
    }
    if (!route?.agentId || !available(route.agentId, route.model, agents)) {
      changes.skipped.push(role + " · agent ou modèle à renseigner ici");
      continue;
    }
    const old = own[role];
    if (old?.agentId === route.agentId && old.model === (route.model ?? undefined)) continue;
    const next = { agentId: route.agentId, ...(route.model ? { model: route.model } : {}) };
    changes.routes.push({
      role,
      before: routeLabel(old),
      after: routeLabel(next),
      resetsOptions: !!old?.settings && Object.keys(old.settings).length > 0,
    });
    routes[role] = next;
  }
  const instructions = instructionLines(rules.text);
  const current = conventionsIn(instructions);
  for (const key of profile.conventions) {
    if (current.includes(key)) continue;
    if (
      rules.tooBig ||
      !instructions.canAppend ||
      (key === "fr" && current.includes("en")) ||
      (key === "en" && current.includes("fr"))
    ) {
      changes.skipped.push(CONVENTIONS[key] + " · vérifier AGENTS.md manuellement");
      continue;
    }
    changes.added.push(CONVENTIONS[key]);
  }
  const eol = rules.text.includes("\r\n") ? "\r\n" : "\n";
  const suffix = changes.added.length
    ? (rules.text && !rules.text.endsWith("\n") ? eol : "") +
      changes.added.map((text) => "- " + text + eol).join("")
    : "";
  return { routes, changes, text: rules.text + suffix };
}
