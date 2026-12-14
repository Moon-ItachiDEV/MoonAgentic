import type { AgentInfo } from "@moonagentic/protocol";
import { expect, it } from "vitest";
import { compareForRole } from "./model-comparison.ts";
import { routeValue } from "./route-choices.ts";

it("keeps roles distinct even for identical display names and never borrows agent-wide capabilities", () => {
  const listed = (id: string): AgentInfo => ({
    id,
    name: id,
    short: id,
    available: true,
    models: [
      { id: "fast", name: "Fast" },
      { id: "other", name: "Other" },
    ],
    defaultModel: "fast",
    modelsAt: 30,
    settings: [
      { id: "effort", kind: "effort", current: "low", choices: [{ id: "low", name: "Low" }] },
    ],
    modelSettings: { fast: [] },
    modelSettingsAt: { fast: 10 },
  });
  const agents = [listed("a"), listed("b")];
  const a = { agentId: "a" },
    b = { agentId: "b", model: "other" };
  const settings = {
    roles: {
      orchestrateur: { main: a, backup: b },
      builder: { main: b, backup: a },
      reviewer: { main: null, backup: null },
    },
  };
  const one = routeValue("a", "fast"),
    two = routeValue("b", "other"),
    three = routeValue("b", "fast");
  const x = compareForRole(agents, settings, "orchestrateur", { agentId: "b" });
  expect(x.initial).toEqual([one, two, three]);
  expect(x.models.get(one)).toMatchObject({ settings: [], verified: 10 });
  expect(x.models.get(two)?.settings).toBeUndefined();
  expect(x.models.get(two)?.verified).toBeUndefined();
  expect(compareForRole(agents, settings, "builder", b).initial.slice(0, 2)).toEqual([two, one]);
  const unassigned = compareForRole(agents, settings, "reviewer", a);
  expect(unassigned.main).toBeUndefined();
  expect(unassigned.backup).toBeUndefined();
  expect(unassigned.models.size).toBe(4);
  expect(compareForRole([], settings, "builder").initial).toEqual([]);
});
