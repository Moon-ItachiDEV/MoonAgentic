import { describe, expect, it } from "vitest";
import { answerSpeaker, speakerName } from "./speaker.ts";

const agy = {
  id: "antigravity",
  name: "Antigravity",
  models: [
    { id: "gemini-3-pro", name: "Gemini 3 Pro" },
    { id: "claude-opus", name: "Claude Opus 5.5" },
  ],
  defaultModel: "gemini-3-pro",
};

describe("speakerName", () => {
  it("uses the recorded answer model, keeping old answers without a model unattributed", () => {
    expect(answerSpeaker(agy, "claude-opus")).toBe("Claude Opus 5.5");
    expect(answerSpeaker(agy, "gemini-3-pro")).toBe("Gemini 3 Pro");
    expect(answerSpeaker(agy)).toBe("Antigravity");
  });
  it("picks model label, default model, id fallback, handoff/missing agent, and skips generic default labels", () => {
    const claude = {
      id: "claude",
      name: "Claude Code",
      models: [{ id: "opus", name: "Opus 5.5" }],
    };
    const codex = { id: "codex", name: "Codex", models: [{ id: "gpt-5", name: "GPT-5" }] };
    const withDesc = {
      id: "claude",
      name: "Claude Code",
      models: [
        {
          id: "default",
          name: "Default (recommended)",
          description: "Opus 4.6 · Most capable for complex work",
        },
      ],
      defaultModel: "default",
    };
    const plain = {
      id: "claude",
      name: "Claude Code",
      models: [{ id: "default", name: "Default (recommended)" }],
      defaultModel: "default",
    };
    const cases: [Parameters<typeof speakerName>[0], Parameters<typeof speakerName>[1], string][] =
      [
        [agy, { agentId: "antigravity", model: "claude-opus" }, "Claude Opus 5.5"],
        [agy, { agentId: "antigravity" }, "Gemini 3 Pro"],
        [agy, { agentId: "antigravity", model: "gemini-4-neon" }, "gemini-4-neon"],
        [claude, { agentId: "claude", model: "opus" }, "Opus 5.5"],
        [codex, { agentId: "codex", model: "gpt-5" }, "GPT-5"],
        [{ id: "hermes", name: "Hermes" }, { agentId: "hermes" }, "Hermes"],
        [agy, { agentId: "claude", model: "opus" }, "Antigravity"],
        [undefined, { agentId: "x" }, "Agent retiré"],
        [withDesc, { agentId: "claude" }, "Opus 4.6"],
        [plain, { agentId: "claude" }, "Claude Code"],
      ];
    for (const [agent, thread, exp] of cases) expect(speakerName(agent, thread)).toBe(exp);
  });
});
