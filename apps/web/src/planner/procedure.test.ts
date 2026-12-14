import { it, expect } from "vitest";
import { template, delivery, bindPlan } from "./procedure.ts";
it("serializes only public action numbers, gates and internal dependencies", () => {
  const stage = {
    ...delivery[0],
    projectId: "src",
    agentId: "source",
    permission: "full",
    secret: "key",
    threadId: "private",
    path: "/private",
    text: "from source",
  };
  expect(template([stage])).toEqual([delivery[0]]);
  expect(template([{ ...stage, after: "id" }])).toBeUndefined();
  expect(template([{ ...stage, action: "action" }])).toBeUndefined();
  for (const id of ["one", "two", "three"]) {
    const steps = bindPlan(delivery, id, { 1: id }, "tests");
    expect(steps[1]!.agentId).toBe(id);
    expect(steps[3]!.text).toContain(id);
    expect(template(steps)).toBeUndefined();
  }
});
