import type { Thread } from "@moonagentic/protocol";
import { expect, it } from "vitest";
import { Store } from "../src/store.ts";
import { budgetAlerts, missionBudget } from "../src/hub/mission-budget.ts";

const t: Thread = {
  id: "parent",
  title: "A",
  projectId: "p",
  agentId: "demo",
  permissionMode: "full",
  createdAt: 1,
  updatedAt: 2,
  status: "idle",
};
function fixture() {
  const s = new Store(":memory:");
  s.addProject({ id: "p", path: "p", createdAt: 1, name: "P" });
  s.addProject({ id: "q", path: "q", createdAt: 1, name: "Q" });
  for (const row of [
    t,
    { ...t, id: "child", openedBy: t.id },
    { ...t, id: "helper", parentId: "child", role: "helper" as const, archived: true },
    { ...t, id: "another" },
    { ...t, id: "private", projectId: "q" },
  ])
    s.addThread(row);
  const used = (
    threadId: string,
    total: number,
    amount?: number,
    currency = "USD",
    at = 1,
    model = "A",
  ) =>
    s.recordUsage({
      threadId,
      total,
      input: total,
      output: 0,
      cached: 0,
      at,
      projectId: threadId === "private" ? "q" : "p",
      model,
      agentId: "agent",
      cost: amount === undefined ? undefined : { currency, amount },
    });
  return { s, used };
}
it.each(Array.from({ length: 20 }, (_, i) => i + 1))(
  "counts each metered turn once across nested and repeated scopes %i",
  (k) => {
    const { s, used } = fixture();
    try {
      used("parent", 10 * k, 3 * k);
      used("parent", 10 * k, 3 * k); // distinct row, identical time and amount
      used("child", 1, 2, "EUR");
      used("child", 4 * k, undefined, "USD", 5, "B");
      used("helper", 6, 4, "EUR");
      used("another", 1000, 60);
      used("private", 1000, 100);
      const rule = {
        include: ["child", "parent", "child", ...(k % 2 ? ["helper"] : [])],
        exclude: k % 3 ? [] : ["child"],
        descendants: true,
        limit: 8 * k,
        unit: "USD",
      };
      const current = missionBudget(s, "parent", { expected: "empty", rule });
      expect(current).toMatchObject({
        records: k % 3 ? 5 : 3,
        last: k % 3 ? 5 : 1,
        unpriced: k % 3 ? 1 : 0,
        tokens: k % 3 ? 24 * k + 7 : 20 * k + 6,
        costs: [
          { currency: "EUR", amount: k % 3 ? 6 : 4 },
          { currency: "USD", amount: 6 * k },
        ],
        crossed: [],
      });
      expect(current.ids).toEqual(k % 3 ? ["child", "helper", "parent"] : ["helper", "parent"]);
      expect(() =>
        missionBudget(s, "parent", {
          expected: current.revision,
          rule: { ...rule, include: ["private"] },
        }),
      ).toThrow("périmètre");
      expect(missionBudget(s, "parent").revision).toBe(current.revision);
    } finally {
      s.close();
    }
  },
);
it("alerts once for each threshold, including late data and a new limit, with no change to the work", () => {
  const { s, used } = fixture();
  try {
    const read = () => missionBudget(s, t.id);
    const apply = (limit: number) =>
      missionBudget(s, t.id, {
        expected: read().revision,
        rule: { descendants: true, include: [], exclude: [], limit, unit: "tokens" },
      });
    expect(apply(100).last).toBeUndefined();
    used(t.id, 75, undefined, "USD", 100);
    expect(read().costs).toEqual([]);
    expect(budgetAlerts(s, t)).toEqual([]);
    used("child", 5, 0, "EUR", 20);
    expect(budgetAlerts(s, s.getThread("child")!)[0]?.levels).toEqual([80]);
    expect(read().last).toBe(100);
    expect(budgetAlerts(s, t)).toEqual([]);
    used(t.id, 20);
    expect(budgetAlerts(s, t)[0]?.levels).toEqual([100]);
    expect(apply(200).crossed).toEqual([]);
    used("helper", 100);
    expect(budgetAlerts(s, s.getThread("helper")!)[0]?.levels).toEqual([80, 100]);
    expect(budgetAlerts(s, t)).toEqual([]);
    expect(s.getThread(t.id)?.status).toBe("idle");
    expect(s.listItems(t.id)).toHaveLength(0);
  } finally {
    s.close();
  }
});
