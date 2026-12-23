import { tr } from "./i18n/text.ts";
import type { AgentInfo, Thread } from "@moonagentic/protocol";
import { modelLabel } from "./model-label.ts";

/**
 * The name shown above an agent's answer and on its working line: the model that answers
 * (« Gemini 3 Pro »), not the program that runs it (« Antigravity »). The agent's icon
 * stays beside it. Only a live working line can fall back to the current default.
 */
export function speakerName(
  agent: Pick<AgentInfo, "id" | "name" | "models" | "defaultModel"> | undefined,
  thread: Pick<Thread, "agentId" | "model">,
): string {
  return answerSpeaker(
    agent,
    agent?.id === thread.agentId ? (thread.model ?? agent.defaultModel) : undefined,
  );
}

/** Historical answers use only their own model. Old items show the agent alone. */
export function answerSpeaker(agent: Parameters<typeof speakerName>[0], model?: string): string {
  if (!agent) return tr("agentRemoved");
  if (!model) return agent.name;
  const choice = agent.models?.find((m) => m.id === model);
  if (!choice) return model;
  const label = modelLabel(choice);
  return label === tr("byDefault") ? agent.name : label.replace(tr("defaultModelName", ""), "");
}
