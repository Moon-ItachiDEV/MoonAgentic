import {
  rolePick,
  type AgentChoice,
  type AgentInfo,
  type Role,
  type RoleSettings,
} from "@moonagentic/protocol";
import { routeValue } from "./route-choices.ts";

export function compareForRole(
  agents: AgentInfo[],
  settings: RoleSettings,
  role: Role,
  current?: AgentChoice,
) {
  const models = agents.flatMap((agent) =>
    (agent.models ?? []).map((model) => ({
      agent,
      model,
      id: routeValue(agent.id, model.id),
      settings:
        agent.modelSettings && Object.hasOwn(agent.modelSettings, model.id)
          ? agent.modelSettings[model.id]
          : undefined,
      verified:
        agent.modelSettingsAt && Object.hasOwn(agent.modelSettingsAt, model.id)
          ? agent.modelSettingsAt[model.id]
          : undefined,
    })),
  );
  const resolve = (choice?: AgentChoice) => {
    if (!choice) return;
    const id = choice.model || agents.find((a) => a.id === choice.agentId)?.defaultModel;
    return id ? routeValue(choice.agentId, id) : undefined;
  };
  const main = resolve(rolePick(settings, role, "main", agents).choice);
  const backup = resolve(rolePick(settings, role, "backup", agents).choice);
  const unique = new Map(models.map((m) => [m.id, m]));
  const order = [
    main,
    backup,
    resolve(current),
    ...models.filter((m) => m.agent.available).map((m) => m.id),
    ...unique.keys(),
  ];
  const initial = [...new Set(order.filter((id): id is string => !!id && unique.has(id)))].slice(
    0,
    3,
  );
  return { models: unique, main, backup, initial };
}
