// The roles a model plays in MoonAgentic, each with its model and a backup taken when the
// first one's quota runs out or its subscription ended. The user sets them in Réglages ›
// Préférences; until then each role starts on the models the 2026-12-02 ranking picked
// (Arena and Artificial Analysis): Fable then Opus to coordinate, Opus then Fable to build,
// Neon then Astra to review and search, Hydrogen for tests and ops, Carbon to write.
import { isOrchestratorModel } from "./orchestrator.ts";
import type { AgentChoice, AgentInfo, CoordinatorSettings, WorkKind } from "./index.ts";

export const ROLES = [
  "orchestrateur",
  "builder",
  "reviewer",
  "recherche",
  "tests",
  "redaction",
] as const;
export type Role = (typeof ROLES)[number];

/** Its first model, then the one that takes over when that one cannot run. */
export const ROLE_SLOTS = ["main", "backup"] as const;
export type RoleSlot = (typeof ROLE_SLOTS)[number];

/**
 * What the user set for a role. A slot left out follows the default; `null` is « Aucun »,
 * chosen on purpose.
 */
export type RoleModels = Partial<Record<RoleSlot, AgentChoice | null>>;

/** The role that does each kind of work a coordinator opens a thread for. */
export const ROLE_OF_KIND: Readonly<Record<WorkKind, Role>> = {
  question: "recherche",
  bug: "builder",
  fonctionnalite: "builder",
  relecture: "reviewer",
  tests: "tests",
  redaction: "redaction",
};

/** A model to look for: by its id or name, first in the agent that usually offers it. */
interface Wanted {
  agentId: string;
  test: RegExp;
}

const FABLE: Wanted[] = [{ agentId: "claude", test: /fable/i }];
const OPUS: Wanted[] = [
  { agentId: "claude", test: /opus[\s-]*5[.-]5/i },
  { agentId: "claude", test: /opus/i },
];
const NEON: Wanted[] = [{ agentId: "antigravity", test: /\bneon\b/i }];
const ASTRA: Wanted[] = [{ agentId: "codex", test: /\bastra\b/i }];
const HYDROGEN: Wanted[] = [{ agentId: "antigravity", test: /\bhydrog[eè]ne?\b/i }];
const CARBON: Wanted[] = [{ agentId: "antigravity", test: /\bcarbone?\b/i }];

/** The models each role starts on, until the user picks others. */
export const ROLE_DEFAULTS: Readonly<Record<Role, Record<RoleSlot, Wanted[]>>> = {
  orchestrateur: { main: FABLE, backup: OPUS },
  builder: { main: OPUS, backup: FABLE },
  reviewer: { main: NEON, backup: ASTRA },
  recherche: { main: NEON, backup: ASTRA },
  tests: { main: HYDROGEN, backup: [] },
  redaction: { main: CARBON, backup: [] },
};

/**
 * The first model that answers what is wanted, among the agents that can run now: in the
 * agent that usually offers it, else in any other. Never an orchestrator model (« Orchestrator
 * (Neon) » is not Neon). Nothing while the agents have not given their models yet.
 */
export function findWanted(
  agents: readonly AgentInfo[],
  wanted: Wanted[],
): AgentChoice | undefined {
  const ready = agents.filter((a) => a.available && !a.modelsError && a.models?.length);
  for (const want of wanted) {
    const ordered = [
      ...ready.filter((a) => a.id === want.agentId),
      ...ready.filter((a) => a.id !== want.agentId),
    ];
    for (const agent of ordered) {
      const model = agent.models!.find(
        (m) => !isOrchestratorModel(m) && (want.test.test(m.id) || want.test.test(m.name)),
      );
      if (model) return { agentId: agent.id, model: model.id };
    }
  }
  return undefined;
}

/** What a role's models are read from: the roles, and the routes per kind set before them. */
export type RoleSettings = Partial<Pick<CoordinatorSettings, "roles" | "routes">>;

/** A role's slot as it stands: what the user set, else its default, and which of the two. */
export interface RolePick {
  choice: AgentChoice | undefined;
  /** True when it is the default, the user having set nothing for this slot. */
  byDefault: boolean;
}

export function rolePick(
  settings: RoleSettings,
  role: Role,
  slot: RoleSlot,
  agents: readonly AgentInfo[],
): RolePick {
  const set = settings.roles?.[role]?.[slot];
  if (set !== undefined) return { choice: set ?? undefined, byDefault: false };
  // Set before the roles, per kind of work: kept as the role's first model until changed.
  if (slot === "main") {
    const kinds = (Object.keys(ROLE_OF_KIND) as WorkKind[]).filter((k) => ROLE_OF_KIND[k] === role);
    const routed = kinds.map((k) => settings.routes?.[k]).find(Boolean);
    if (routed) return { choice: routed, byDefault: false };
  }
  return { choice: findWanted(agents, ROLE_DEFAULTS[role][slot]), byDefault: true };
}

const same = (a: AgentChoice | undefined, b: { agentId: string; model?: string }) =>
  !!a && a.agentId === b.agentId && (a.model ?? "") === (b.model ?? "");

/**
 * The role a thread works in: the coordinator's own is the orchestrator's; a thread opened for
 * a kind of work, that kind's role; any other, the role whose first model it runs, if any.
 */
export function roleOfThread(
  settings: RoleSettings,
  thread: { kind?: string; work?: WorkKind; agentId: string; model?: string },
  agents: readonly AgentInfo[],
): Role | undefined {
  if (thread.kind === "coordinator") return "orchestrateur";
  if (thread.work) return ROLE_OF_KIND[thread.work];
  return ROLES.find((role) => same(rolePick(settings, role, "main", agents).choice, thread));
}

/**
 * The backup of the role a thread works in, when it is not the model the thread already runs.
 */
export function roleBackup(
  settings: RoleSettings,
  thread: { kind?: string; work?: WorkKind; agentId: string; model?: string },
  agents: readonly AgentInfo[],
): AgentChoice | undefined {
  const role = roleOfThread(settings, thread, agents);
  if (!role) return undefined;
  const backup = rolePick(settings, role, "backup", agents).choice;
  return backup && !same(backup, thread) ? backup : undefined;
}
