// Which maker's model a thread runs: a finding is checked by a model of another family, so the
// same blind spots do not confirm themselves.

/**
 * The family of a model, from its id or name, else from the agent that runs it. A model of
 * no known family is only its own family: compared as agent and model together.
 */
export function modelFamily(agentId: string, model: string | undefined, name?: string): string {
  const text = `${model ?? ""} ${name ?? ""}`.toLowerCase();
  if (/gemini|gemma|\b(?:neon|argon|hydrogen|carbon)\b/.test(text)) return "google";
  if (/claude|opus|sonnet|haiku|fable/.test(text)) return "anthropic";
  if (/gpt|codex|\b(?:astra|sol)\b|(?:^|[^a-z0-9])o[1-9](?:$|[^a-z0-9])/.test(text))
    return "openai";
  if (/grok/.test(text)) return "xai";
  // Mistral AI names its models by more words than its own.
  if (/mistral|mixtral|codestral|devstral|magistral|pixtral|ministral|voxtral/.test(text))
    return "mistral";
  if (/deepseek/.test(text)) return "deepseek";
  // Alibaba's Qwen team: its reasoning (QwQ) and vision (QVQ) models too.
  if (/qwen|qwq|qvq/.test(text)) return "qwen";
  if (/kimi|moonshot/.test(text)) return "moonshot";
  if (/\bglm|zhipu/.test(text)) return "zhipu";
  if (/minimax/.test(text)) return "minimax";
  if (/llama/.test(text)) return "meta";
  const agent = agentId.toLowerCase();
  // Single-vendor agents belong to their maker even on a literal "default" choice or new codename.
  if (agent.includes("claude")) return "anthropic";
  if (agent.includes("codex")) return "openai";
  if (agent.includes("gemini")) return "google";
  return `${agent}:${(model ?? "").toLowerCase()}`;
}
