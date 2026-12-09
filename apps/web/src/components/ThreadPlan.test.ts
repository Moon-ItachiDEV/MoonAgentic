import type { PlanEntry, Thread } from "@moonagentic/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { foldedIntoPlan, PlanCard } from "./ThreadPlan.tsx";

const entries: PlanEntry[] = [
  { content: "Lire le code concerné", status: "completed" },
  { content: "Modifier la valeur", status: "in_progress" },
  { content: "Lancer les tests", status: "pending" },
];
const thread = (status: Thread["status"]) => ({ title: "Corrige answer", status }) as Thread;

describe("the plan's card under the conversation", () => {
  it("leaves out only the last turn's work, unless a search opened it", () => {
    // Items 0 and 4 are the user's messages: 1-3 belong to the first turn, 5-6 to the last.
    expect(foldedIntoPlan([1, 2, 3], 4, true, false)).toBe(false);
    expect(foldedIntoPlan([5, 6], 4, true, false)).toBe(true);
    expect(foldedIntoPlan([5, 6], 4, true, true)).toBe(false);
    expect(foldedIntoPlan([5, 6], 4, false, false)).toBe(false);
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
