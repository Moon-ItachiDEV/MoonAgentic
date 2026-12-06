import type { AgentInfo } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { favoriteSuggestions } from "./favorite-suggestions.ts";

const agent = (id: string, ms: string[] | undefined, extra: Partial<AgentInfo> = {}) => {
  const models = ms?.map((m) => ({ id: m.toLowerCase().replace(/\W+/g, "-"), name: m }));
  return { id, name: id, short: id.slice(0, 2), available: true, models, ...extra } as AgentInfo;
};

describe("favoriteSuggestions", () => {
  it("picks default models in order, skips unavailable/unknown agents, omits favorites", () => {
    const claude = agent("claude", ["Fable 5.2", "Opus 5.5", "Sonnet 5.5", "Haiku 5.5"]);
    const agy = agent("antigravity", ["Orchestrator (Neon)", "Gemini 4 Neon", "Gemini 4 Hydrogen"]);
    const names = favoriteSuggestions([claude, agy], {}).map((s) => [s.model, s.roles[0]]);
    expect(names).toEqual([
      ["orchestrator-neon-", "Coordinateur des projets"],
      ["gemini-4-hydrogen", "Discussions hors projet"],
    ]);

    const unknown = agent("antigravity", undefined);
    const off = agent("antigravity", ["Gemini 4 Hydrogen"], { available: false });
    expect(favoriteSuggestions([off, unknown], {})).toEqual([]);

    const onlyH = agent("antigravity", ["Gemini 4 Hydrogen"]);
    expect(favoriteSuggestions([onlyH], { antigravity: ["gemini-4-hydrogen"] })).toEqual([]);
    const hit = {
      agentId: "antigravity",
      model: "gemini-4-hydrogen",
      roles: ["Discussions hors projet"],
    };
    expect(favoriteSuggestions([onlyH], {})).toEqual([hit]);
  });
});
