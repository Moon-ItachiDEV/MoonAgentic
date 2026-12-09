import type { Item, PlanEntry, Thread } from "@moonagentic/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { foldedIntoPlan, PlanCard, turnPlans } from "./ThreadPlan.tsx";

const entries: PlanEntry[] = [
  { content: "Lire le code concerné", status: "completed" },
  { content: "Modifier la valeur", status: "in_progress" },
  { content: "Lancer les tests", status: "pending" },
];
const thread = (status: Thread["status"]) => ({ title: "Corrige answer", status }) as Thread;

describe("the plan's card under the conversation", () => {
  it("finds each turn's last plan, and leaves out only the turns that have one", () => {
    const items: Item[] = [
      { id: "u1", kind: "user", text: "Lis", at: 1 },
      { id: "p1", kind: "plan", entries: entries.slice(0, 1), at: 2 },
      { id: "p1b", kind: "plan", entries, at: 3 },
      { id: "u2", kind: "user", text: "Merci", at: 4 },
      { id: "a2", kind: "agent", text: "De rien", at: 5 },
      { id: "u3", kind: "user", text: "Corrige", at: 6 },
      { id: "p3", kind: "plan", entries, at: 7 },
    ];
    const { starts, plans } = turnPlans(items);
    expect(starts).toEqual([0, 0, 0, 3, 3, 5, 5]);
    expect([...plans.keys()]).toEqual([0, 5]);
    expect(plans.get(0)?.id).toBe("p1b");
    const cards = new Set(plans.keys());
    expect(foldedIntoPlan(0, cards, false)).toBe(true);
    expect(foldedIntoPlan(3, cards, false)).toBe(false);
    expect(foldedIntoPlan(5, cards, true)).toBe(false);
    expect(foldedIntoPlan(-1, new Set([-1]), false)).toBe(false);
  });

  it("gives a turn with the agent's plan and the tool's the card its thread's plan names", () => {
    const items: Item[] = [
      { id: "u1", kind: "user", text: "Lis", at: 1 },
      { id: "plan:tool:t1", kind: "plan", entries, at: 2, from: "tool" },
      { id: "plan:t1", kind: "plan", entries: entries.slice(0, 1), at: 3 },
    ];
    expect(turnPlans(items).plans.get(0)?.id).toBe("plan:tool:t1");
    expect(turnPlans(items, "plan:t1").plans.get(0)?.id).toBe("plan:t1");
    expect(turnPlans(items, "plan:tool:t1").plans.get(0)?.id).toBe("plan:tool:t1");
  });

  it("names the model a step was handed to, and turns while that helper works", () => {
    const handed: PlanEntry[] = [
      { content: "Ouvrir la PR", status: "completed" },
      { content: "Écrire les tests", status: "in_progress", by: "Sonnet 5.5" },
    ];
    const html = renderToStaticMarkup(
      createElement(PlanCard, {
        thread: { ...thread("idle"), helper: "h1" } as Thread,
        entries: handed,
      }),
    );
    expect(html).toContain('Écrire les tests<span class="plby">Sonnet 5.5</span>');
    expect(html).toContain("plspin");
    expect(html.match(/plby/g)).toHaveLength(1);
  });

  it("draws every step, the one at work with what the agent does while it works", () => {
    const live = renderToStaticMarkup(
      createElement(PlanCard, { thread: thread("running"), entries, doing: "Modifie app.ts…" }),
    );
    expect(live).toContain('aria-label="Plan de Corrige answer"');
    for (const e of entries) expect(live).toContain(e.content);
    expect(live).toMatch(/<li class="d"[^>]*>.*Lire le code concerné/);
    expect(live).toMatch(/<li class="c"[^>]*aria-current="step"/);
    expect(live).toContain("plspin");
    expect(live).toContain('<small class="pldo shimmer">Modifie app.ts…</small>');

    // Idle: the step stays marked, nothing turns and no action is told.
    const idle = renderToStaticMarkup(
      createElement(PlanCard, { thread: thread("idle"), entries, doing: "Modifie app.ts…" }),
    );
    expect(idle).not.toContain("plspin");
    expect(idle).not.toContain("pldo");
    expect(idle).toContain('class="plm h"');
  });
});
