import type { AgentInfo } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { parseRouteValue, routeChoices, routeValue } from "./route-choices.ts";
import { makeAgent } from "./test-helpers.ts";

const agent = (id: string, extra?: Partial<AgentInfo>) =>
  makeAgent({ id, name: id, short: id.slice(0, 2), ...extra });
const all = [
  agent("claude", {
    models: [
      { id: "opus", name: "Opus" },
      { id: "sonnet", name: "Sonnet" },
    ],
  }),
  agent("agy", { models: [{ id: "neon", name: "Neon" }] }),
  agent("hermes"),
  agent("cursor", { available: false, models: [{ id: "x", name: "X" }] }),
];
const rc = (
  favs: Record<string, string[]>,
  cur?: { agentId: string; model?: string },
  showAll = false,
) => routeChoices(all, favs, cur, showAll);
const flat = (r: ReturnType<typeof routeChoices>) =>
  r.groups.map((g) => [g.agent.id, g.options.map((o) => o.label)]);

describe("routeChoices and routeValue", () => {
  it("builds favorite/all/unavailable route groups and round-trips routeValue", () => {
    const fav = rc({ claude: ["opus"], agy: ["neon"], cursor: ["x"] });
    expect([fav.favoritesOnly, flat(fav)]).toEqual([
      true,
      [
        ["claude", ["Opus"]],
        ["agy", ["Neon"]],
      ],
    ]);

    const none = rc({});
    expect(none.favoritesOnly).toBe(false);
    expect(flat(none)).toEqual([
      ["claude", ["Modèle par défaut", "Opus", "Sonnet"]],
      ["agy", ["Modèle par défaut", "Neon"]],
      ["hermes", ["Modèle par défaut"]],
    ]);

    const every = rc({ claude: ["opus"] }, undefined, true);
    expect([every.favoritesOnly, every.groups.length]).toEqual([false, 3]);
    expect(rc({ claude: ["gone"] }).favoritesOnly).toBe(false);

    const cur = rc({ claude: ["opus"] }, { agentId: "claude", model: "sonnet" });
    expect(flat(cur)).toEqual([["claude", ["Sonnet", "Opus"]]]);
    const unavail = rc({ claude: ["opus"] }, { agentId: "cursor", model: "x" });
    expect(flat(unavail)[0]).toEqual(["cursor", ["X (indisponible)"]]);
    const gone = rc({}, { agentId: "old" });
    expect(flat(gone)[0]).toEqual(["old", ["Modèle par défaut (indisponible)"]]);

    expect(parseRouteValue(routeValue("claude", "opus"))).toEqual({
      agentId: "claude",
      model: "opus",
    });
    expect(parseRouteValue(routeValue("hermes"))).toEqual({ agentId: "hermes" });
    expect(parseRouteValue("")).toBeUndefined();
  });
});
