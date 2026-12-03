import {
  type AgentInfo,
  type Favorites,
  ROLE_DEFAULTS,
  rolePick,
  type RoleSettings,
} from "@moonagentic/protocol";
import { firstPick, type ModelPick } from "./model-pick.ts";

/**
 * The first model of an agent that can run now whose id or name passes the test. Models are
 * only known once their agent has given its list: before that, nothing is found.
 */
export function findModel(
  agents: AgentInfo[],
  test: (text: string) => boolean,
): ModelPick | undefined {
  for (const agent of agents) {
    if (!agent.available || agent.modelsError) continue;
    const model = agent.models?.find((m) => test(m.id) || test(m.name));
    if (model) return { agentId: agent.id, model: model.id };
  }
  return undefined;
}

/** Antigravity's « Orchestrator (Neon) », by its id or its name. */
export const isNeonOrchestrator = (text: string) => /orchestrat/i.test(text) && /neon/i.test(text);

/**
 * Who coordinates a new project by itself: the orchestrator's model of Réglages › Préférences
 * (Fable 5.2 by default), else Antigravity's « Orchestrator (Neon) ». Undefined while an agent
 * that may offer the role's default has not said its models yet, so the coordinator does not
 * start on another one meanwhile; undefined too when none is at hand.
 */
export function autoCoordinator(
  agents: AgentInfo[],
  settings: RoleSettings,
  /** False once waited long enough for those models: Neon's orchestrator or the user then. */
  patient = true,
): { pick?: ModelPick; waiting: boolean } {
  // « Choisir à chaque projet »: none starts by itself.
  if (settings.roles?.orchestrateur?.main === null) return { waiting: false };
  const role = rolePick(settings, "orchestrateur", "main", agents);
  if (role.choice && agents.some((a) => a.id === role.choice!.agentId && a.available)) {
    return { pick: role.choice, waiting: false };
  }
  const hinted = new Set(ROLE_DEFAULTS.orchestrateur.main.map((w) => w.agentId));
  const unknown = agents.some(
    (a) => hinted.has(a.id) && a.available && !a.models && !a.modelsError,
  );
  if (patient && role.byDefault && unknown) return { waiting: true };
  // If the user explicitly picked an unavailable agent, let them pick another instead of
  // silently starting Neon's orchestrator behind their back.
  if (!role.byDefault) return { waiting: false };
  const neon = findModel(agents, isNeonOrchestrator);
  return neon ? { pick: neon, waiting: false } : { waiting: false };
}

/**
 * A project's coordinator by default, when the user picks it: the orchestrator's model, else
 * Antigravity's « Orchestrator (Neon) », else the first favorite, as before.
 */
export const coordinatorDefault = (
  agents: AgentInfo[],
  favorites: Favorites,
  settings: RoleSettings = {},
): ModelPick | undefined => autoCoordinator(agents, settings).pick ?? firstPick(agents, favorites);

/**
 * A conversation started outside any project is mostly a question or a web search: Gemini 4
 * Hydrogen by default, which searches with Google and costs little. Undefined when no agent
 * offers it: the composer then keeps the model last picked.
 */
export const looseDefault = (agents: AgentInfo[]): ModelPick | undefined =>
  findModel(agents, (t) => /hydrogen/i.test(t));

/**
 * True for the built-in « Discussions » folder that holds conversations outside any project:
 * named so, in a folder named so (as the server makes it), so a project of the user's that is
 * only called « Discussions » stays a project.
 */
export const isDiscussionsProject = (
  project: { name: string; path?: string } | undefined,
): boolean =>
  project?.name === "Discussions" &&
  (project.path === undefined ||
    project.path.split(/[\\/]/).filter(Boolean).pop() === "Discussions");

/**
 * True when the home composer is writing outside a code project (explicit « Nouvelle discussion »,
 * no project yet, or inside « Discussions ») and should start on Hydrogen by default.
 */
export const isLooseHome = (options: {
  routeName: string;
  loose: boolean;
  project: { name: string } | undefined;
}): boolean =>
  options.routeName === "home" &&
  (options.loose || !options.project || isDiscussionsProject(options.project));
