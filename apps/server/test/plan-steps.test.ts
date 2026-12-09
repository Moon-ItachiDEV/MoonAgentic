import { describe, expect, it } from "vitest";
import { mergePlan, noteTool, toolLabel } from "../src/plan-steps.ts";

type Status = "pending" | "in_progress" | "completed";
const s = (content: string, status: Status, extra = {}) => ({ content, status, ...extra });

describe("plan steps", () => {
  it("keeps the model a step was handed to when the agent sends its plan again", () => {
    const before = [{ ...s("Écrire les tests", "in_progress"), by: "Sonnet 5.5" }];
    const next = mergePlan(
      before,
      [s("Écrire les tests", "completed"), s("Résumer", "pending")],
      9,
    );
    expect(next[0]).toMatchObject({ status: "completed", by: "Sonnet 5.5" });
    expect(next[1]!.by).toBeUndefined();
    // Only on the same words: a place says nothing sure, another step never wears its name.
    for (const moved of [
      [s("Résumer tout", "pending"), s("Tests unitaires", "in_progress")],
      [s("Résumer tout", "completed"), s("Tests unitaires", "pending")],
      [s("Résumer tout", "in_progress"), s("Tests unitaires", "pending")],
    ])
      expect(mergePlan([...before, s("Résumer", "pending")], moved, 9).map((e) => e.by)).toEqual([
        undefined,
        undefined,
      ]);
  });

  it("dates each step on start/finish, skips unseen steps, and preserves past across reorder/insert/reword", () => {
    const one = mergePlan(undefined, [s("Lire", "in_progress"), s("Modifier", "pending")], 100);
    expect(one[0]).toMatchObject({ startedAt: 100 });
    expect(one[1]?.startedAt).toBeUndefined();
    const two = mergePlan(one, [s("Lire", "completed"), s("Modifier", "in_progress")], 250);
    expect(two[0]).toMatchObject({ startedAt: 100, endedAt: 250 });
    expect(two[1]).toMatchObject({ startedAt: 250 });

    const unseen = mergePlan(undefined, [s("Lire", "completed")], 100);
    expect([unseen[0]?.startedAt, unseen[0]?.endedAt]).toEqual([undefined, undefined]);

    const reordered = mergePlan(
      [s("A", "in_progress", { startedAt: 1, tools: ["app.ts"] }), s("B", "pending")],
      [s("B", "pending"), s("A", "in_progress")],
      5,
    );
    expect(reordered[1]).toMatchObject({ content: "A", startedAt: 1, tools: ["app.ts"] });

    // The new step has no past: it does not take the one of the step it pushed down.
    const inserted = mergePlan(
      [
        s("A", "completed", { startedAt: 1, endedAt: 4, tools: ["a.ts"] }),
        s("B", "in_progress", { startedAt: 4, tools: ["b.ts"] }),
      ],
      [s("X", "pending"), s("A", "completed"), s("B", "in_progress")],
      9,
    );
    expect(inserted[0]).toEqual(s("X", "pending"));
    expect(inserted[1]).toMatchObject({ content: "A", startedAt: 1, endedAt: 4, tools: ["a.ts"] });
    expect(inserted[2]).toMatchObject({ content: "B", startedAt: 4, tools: ["b.ts"] });

    const reworded = mergePlan(
      [s("Lire", "in_progress", { startedAt: 2, tools: ["app.ts"] }), s("Modifier", "pending")],
      [s("Lire le code", "completed"), s("Modifier", "in_progress")],
      7,
    );
    expect(reworded[0]).toMatchObject({ startedAt: 2, endedAt: 7, tools: ["app.ts"] });
    expect(reworded[1]).toEqual(s("Modifier", "in_progress", { startedAt: 7 }));
  });

  it("notes up to three distinct tools on the active step and shortens long commands", () => {
    let plan = mergePlan(undefined, [s("Lire", "in_progress")], 1);
    plan = noteTool(plan, "Read /repo/src/app.ts") ?? plan;
    expect(noteTool(plan, "Lire src/app.ts")).toBeUndefined();
    plan = noteTool(plan, "`pnpm test`") ?? plan;
    plan = noteTool(plan, "Grep answer") ?? plan;
    expect(noteTool(plan, "Write notes.md")).toBeUndefined();
    expect(plan[0]?.tools).toEqual(["app.ts", "pnpm test", "Grep answer"]);
    expect(noteTool([s("x", "pending")], "Read a.ts")).toBeUndefined();
    expect(toolLabel("`pnpm --filter @moonagentic/web run build:all --verbose`")).toHaveLength(28);
  });
});
