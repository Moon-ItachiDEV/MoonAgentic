// What the server reads back from its own settings, checked before it is relied on. The app
// writes none of the shapes refused here: they come from a damaged file or an edit by hand,
// and stopped the start, or every screen that connected, until they were left out.
import {
  type AgentSetting,
  type CoordinatorSettings,
  MAX_MAX_TURNS,
  MAX_PARALLEL,
  type ModelChoice,
  type AgentChoice,
  ROLE_SLOTS,
  ROLES,
  type RoleModels,
} from "@moonagentic/protocol";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isOptionalText = (value: unknown): boolean => value === undefined || isText(value);

export const isModelChoice = (value: unknown): value is ModelChoice =>
  isRecord(value) &&
  isText(value.id) &&
  isText(value.name) &&
  (value.description === undefined || value.description === null || isText(value.description));

export const isAgentSetting = (value: unknown): value is AgentSetting =>
  isRecord(value) &&
  isText(value.id) &&
  (value.kind === "mode" || value.kind === "effort") &&
  isText(value.current) &&
  Array.isArray(value.choices) &&
  value.choices.every(isModelChoice);

const isAgentChoice = (value: unknown): value is AgentChoice =>
  isRecord(value) &&
  isText(value.agentId) &&
  isOptionalText(value.model) &&
  (value.settings === undefined ||
    (isRecord(value.settings) && Object.values(value.settings).every(isText)));

/** The routes kept for one place, without those that do not read as they should. */
const routesOf = (saved: unknown): Record<string, AgentChoice> =>
  isRecord(saved)
    ? Object.fromEntries(
        Object.entries(saved).flatMap(([kind, member]) =>
          isAgentChoice(member) ? [[kind, member] as const] : [],
        ),
      )
    : {};

const isMemberOrNone = (value: unknown): boolean =>
  value === undefined || value === null || isAgentChoice(value);

const isCount = (value: unknown, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;

/** The models set for each role, without a role or slot that does not read as it should. */
const rolesOf = (saved: unknown): Partial<Record<(typeof ROLES)[number], RoleModels>> => {
  if (!isRecord(saved)) return {};
  const roles: Partial<Record<(typeof ROLES)[number], RoleModels>> = {};
  for (const role of ROLES) {
    const own = saved[role];
    if (!isRecord(own)) continue;
    const kept: RoleModels = {};
    for (const slot of ROLE_SLOTS) {
      const value = own[slot];
      if (value === null || isAgentChoice(value)) kept[slot] = value;
    }
    if (Object.keys(kept).length) roles[role] = kept;
  }
  return roles;
};

/** How coordinators route work, without what does not read as it should. */
export function coordinatorSettingsOf(saved: unknown): CoordinatorSettings {
  if (!isRecord(saved)) return { routes: {} };
  const routes = routesOf(saved.routes);
  const projectRoutes = isRecord(saved.projectRoutes)
    ? Object.fromEntries(
        Object.entries(saved.projectRoutes)
          .map(([projectId, own]) => [projectId, routesOf(own)] as const)
          .filter(([, own]) => Object.keys(own).length),
      )
    : {};
  const roles = rolesOf(saved.roles);
  return {
    routes,
    ...(Object.keys(projectRoutes).length ? { projectRoutes } : {}),
    ...(Object.keys(roles).length ? { roles } : {}),
    ...(isAgentChoice(saved.loose) ? { loose: saved.loose } : {}),
    ...(Array.isArray(saved.review) && saved.review.every(isMemberOrNone)
      ? { review: saved.review as (AgentChoice | null)[] }
      : {}),
    ...(saved.reviewJudge === null || isAgentChoice(saved.reviewJudge)
      ? { reviewJudge: saved.reviewJudge }
      : {}),
    ...(isCount(saved.parallel, MAX_PARALLEL) ? { parallel: saved.parallel } : {}),
    ...(isCount(saved.maxTurns, MAX_MAX_TURNS) ? { maxTurns: saved.maxTurns } : {}),
  };
}
