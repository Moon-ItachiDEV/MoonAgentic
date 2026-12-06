import type { AgentInfo } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { makeAgent } from "./test-helpers.ts";
import { keepLines, wheelEntries } from "./wheel.ts";

const agent = (id: string, extra: Partial<AgentInfo> = {}) =>
  makeAgent({ id, name: id, short: id.slice(0, 2), ...extra });
const names = (entries: { name: string }[]) => entries.map((e) => e.name);

describe("wheelEntries and keepLines", () => {
  const claude = agent("claude", {
    models: [
      { id: "opus", name: "Opus" },
      { id: "sonnet", name: "Sonnet" },
    ],
  });
  const codex = agent("codex");
  const cursor = agent("cursor", { available: false });

  it("lists runnable favorites, prepends non-favorite current, respects order, and falls back to default", () => {
    const entries = wheelEntries(
      [claude, codex, cursor],
      { claude: ["sonnet"], codex: ["gpt"], cursor: ["x"] },
      { agent: claude, model: "sonnet" },
    );
    expect(entries.map((e) => [e.agent.id, e.model, e.name])).toEqual([
      ["claude", "sonnet", "Sonnet"],
      ["codex", "gpt", "gpt"],
    ]);
    expect(
      names(wheelEntries([claude], { claude: ["sonnet"] }, { agent: claude, model: "opus" })),
    ).toEqual(["Opus", "Sonnet"]);
    expect(
      wheelEntries([claude], { claude: ["gone"] }, { agent: claude, model: "opus" }).map(
        (e) => e.model,
      ),
    ).toEqual(["opus"]);
    const ordered = wheelEntries(
      [claude, codex],
      { claude: ["opus", "sonnet"], codex: ["gpt"] },
      { agent: claude, model: "opus" },
      [
        { agentId: "codex", model: "gpt" },
        { agentId: "claude", model: "sonnet" },
      ],
    );
    expect(ordered.map((e) => e.model)).toEqual(["gpt", "sonnet", "opus"]);
    expect(wheelEntries([codex], {}, { agent: codex, model: undefined })).toEqual([
      { agent: codex, model: undefined, name: "Modèle par défaut" },
    ]);
  });

  it("keeps non-favorite line on landing and adopts live list when new entries appear", () => {
    const c3 = agent("claude", { models: [...claude.models!, { id: "haiku", name: "Haiku" }] });
    const favs = { claude: ["sonnet", "haiku"] };
    const opened = wheelEntries([c3], favs, { agent: c3, model: "opus" });
    const live = wheelEntries([c3], favs, { agent: c3, model: "sonnet" });
    expect(names(live)).toEqual(["Sonnet", "Haiku"]);
    expect(names(keepLines(opened, live))).toEqual(["Opus", "Sonnet", "Haiku"]);

    const livePlus = wheelEntries(
      [c3],
      { claude: ["opus", "sonnet", "haiku"] },
      { agent: c3, model: "sonnet" },
    );
    expect(names(keepLines(live, livePlus))).toEqual(["Opus", "Sonnet", "Haiku"]);
  });
});
