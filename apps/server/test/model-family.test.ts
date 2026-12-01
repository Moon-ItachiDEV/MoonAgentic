import { describe, expect, it } from "vitest";
import { modelFamily } from "../src/model-family.ts";

describe("a model's family", () => {
  it("is its maker's, from its id or its name", () => {
    expect(modelFamily("antigravity", "gemini-4-neon")).toBe("google");
    expect(modelFamily("antigravity", "x1", "Gemini 4 Neon")).toBe("google");
    expect(modelFamily("claude", "claude-opus-5-5")).toBe("anthropic");
    expect(modelFamily("antigravity", "sonnet-5-5")).toBe("anthropic");
    expect(modelFamily("claude", "fable")).toBe("anthropic");
    expect(modelFamily("codex", "gpt-6-codex")).toBe("openai");
    expect(modelFamily("codex", "astra", "Astra")).toBe("openai");
    expect(modelFamily("codex", "sol", "Sol")).toBe("openai");
    expect(modelFamily("codex", "o3_mini")).toBe("openai");
    expect(modelFamily("antigravity", "argon", "Argon")).toBe("google");
    expect(modelFamily("antigravity", "hydrogen", "Hydrogen")).toBe("google");
    expect(modelFamily("antigravity", "carbon", "Carbon")).toBe("google");
  });

  it("puts two models of one maker in one family, whatever agent runs them", () => {
    const one = (a: [string, string], b: [string, string]) =>
      expect(modelFamily(...a), `${a.join("/")} ~ ${b.join("/")}`).toBe(modelFamily(...b));
    // Mistral AI's own ids.
    for (const id of ["magistral-medium-latest", "pixtral-large-latest", "ministral-8b-latest"])
      one(["hermes", "mistral-large-latest"], ["hermes", id]);
    one(["hermes", "mistral-large-latest"], ["cursor", "open-mixtral-8x22b"]);
    // Alibaba's Qwen team.
    one(["hermes", "qwen3-max"], ["hermes", "qwq-32b"]);
    // Makers of their own: a dated id is its model's, and two agents run one maker.
    one(["hermes", "kimi-k2"], ["hermes", "kimi-k2-0905"]);
    one(["cursor", "kimi-k2"], ["hermes", "kimi-k2"]);
    one(["hermes", "glm-4.6"], ["opencode", "glm-4.5-air"]);
    one(["hermes", "llama-3.3-70b"], ["cursor", "meta-llama/llama-4-maverick"]);
    expect(modelFamily("hermes", "kimi-k2")).not.toBe(modelFamily("hermes", "qwen3-max"));
  });

  it("is the agent's maker when it names no model or uses a literal default", () => {
    expect(modelFamily("claude", undefined)).toBe("anthropic");
    expect(modelFamily("claude", "default", "Default (recommended)")).toBe("anthropic");
    expect(modelFamily("codex", "")).toBe("openai");
    expect(modelFamily("codex", "default", "Default")).toBe("openai");
    expect(modelFamily("gemini", undefined)).toBe("google");
  });

  it("is only its own for a model of no known maker", () => {
    expect(modelFamily("demo", "rapide")).toBe(modelFamily("demo", "rapide"));
    expect(modelFamily("demo", "rapide")).not.toBe(modelFamily("demo-2", "rapide"));
    expect(modelFamily("demo", "rapide")).not.toBe(modelFamily("demo", "precis"));
  });
});
