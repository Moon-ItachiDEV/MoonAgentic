// What becomes of a thread's plan mode when MoonAgentic hands it to another agent. Kept apart
// from the hub to be tested.
import { type AgentSetting, inPlanMode, planModes } from "@moonagentic/protocol";

/**
 * - `none`: the thread is not in plan mode; the new agent starts on its own settings.
 * - `carry`: the thread is in plan mode and the new agent has one: it starts in it.
 * - `lost`: the thread is in plan mode and the new agent offers none.
 * - `unknown`: the thread is in plan mode and the new agent's settings are not known yet.
 */
export type PlanCarry =
  | { kind: "none" }
  | { kind: "carry"; settings: Record<string, string> }
  | { kind: "lost" }
  | { kind: "unknown" };

/**
 * The settings a thread takes to another agent: only its plan mode, set on the new agent's own
 * mode setting. `to` is undefined when nothing is known of the new agent's settings yet.
 */
export function planCarry(
  from: AgentSetting[],
  values: Record<string, string> | undefined,
  to: AgentSetting[] | undefined,
  // An unconfirmed handoff stays constrained even if the agent has stopped advertising a mode.
  pendingPlan = false,
): PlanCarry {
  if (!pendingPlan && !inPlanMode(from, values)) return { kind: "none" };
  if (to === undefined) return { kind: "unknown" };
  const modes = planModes(to);
  if (!modes) return { kind: "lost" };
  return { kind: "carry", settings: { [modes.setting.id]: modes.plan } };
}

/** Why a thread in plan mode does not go to an agent that has none. */
export function planLostError(agentName: string, unknown = false): Error {
  return new Error(
    unknown
      ? `Ce fil est en mode plan, et MoonAgentic n'a pas pu savoir si « ${agentName} » en a un : il reste sur son agent, en mode plan.`
      : `Ce fil est en mode plan, et « ${agentName} » n'en a pas : il reste sur son agent, en mode plan.`,
  );
}
