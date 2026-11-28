// Which maker's model a thread runs: a finding is checked by a model of another family, so the
// same blind spots do not confirm themselves.

/**
 * The family of a model, from its id or name, else from the agent that runs it. A model of
 * no known family is only its own family: compared as agent and model together.
 */
export function modelFamily(agentId: string, model: string | undefined, name?: string): string {
  const text = `${model ?? ""} ${name ?? ""}`.toLowerCase();
  if (/gemini|gemma|neon/.test(text)) return "google";
  if (/claude|opus|sonnet|haiku|fable/.test(text)) return "anthropic";
  if (/gpt|codex|\bo[1-9]\b/.test(text)) return "openai";
  if (/grok/.test(text)) return "xai";
  if (/mistral|codestral|devstral/.test(text)) return "mistral";
  if (/deepseek/.test(text)) return "deepseek";
  if (/qwen/.test(text)) return "qwen";
  const agent = agentId.toLowerCase();
  if (!model?.trim()) {
    if (agent.includes("claude")) return "anthropic";
    if (agent.includes("codex")) return "openai";
  }
  return `${agent}:${(model ?? "").toLowerCase()}`;
}
