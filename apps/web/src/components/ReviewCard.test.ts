import type { PrReview, ReviewPoint, Thread } from "@moonagentic/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ago,
  planProgress,
  pointStanding,
  ReviewCard,
  reviewerState,
  shownPoints,
} from "./ReviewCard.tsx";

// The mascots read the user's settings from a store the server render has no snapshot of.
vi.mock("../v2/Masc.tsx", () => ({ Masc: () => null }));

const review = (phase: PrReview["phase"]): PrReview => ({
  phase,
  repo: "moon/demo",
  number: 221,
  reviewers: [{ agentId: "codex", status: "waiting" }],
  startedAt: 0,
});

describe("a reviewer of a review", () => {
  it("starts while the review is being prepared", () => {
    expect(
      reviewerState({ agentId: "codex", status: "waiting" }, undefined, review("preparing")),
    ).toEqual({ text: "Démarre", tone: "work" });
  });

  it("was never started when the review failed before it", () => {
    for (const phase of ["failed", "stopped"] as const) {
      expect(
        reviewerState({ agentId: "codex", status: "waiting" }, undefined, review(phase)),
      ).toEqual({ text: "Pas lancé", tone: "muted" });
    }
  });
});

describe("a reviewer's progress", () => {
  const thread = (plan?: Thread["plan"]) => ({ plan }) as Thread;

  it("is its plan's steps done, and the step under way", () => {
    expect(
      planProgress(
        thread({
          from: "tool",
          entries: [
            { content: "Relire store.ts", status: "completed" },
            { content: "Relire export.ts", status: "in_progress" },
            { content: "Lancer les tests", status: "pending" },
          ],
        }),
      ),
    ).toEqual({ done: 1, total: 3, now: "Relire export.ts" });
  });

  it("is unknown without a plan: nothing is made up", () => {
    expect(planProgress(undefined)).toBeUndefined();
    expect(planProgress(thread())).toBeUndefined();
    expect(planProgress(thread({ from: "agent", entries: [] }))).toBeUndefined();
  });
});

describe("a point's standing", () => {
  const point = (more: Partial<ReviewPoint>): ReviewPoint => ({
    severity: "major",
    title: "Oubli",
    by: [0],
    notes: [],
    ...more,
  });

  it("counts who found it before the confrontation", () => {
    expect(pointStanding(point({ by: [0, 2] }), 3)).toBe("Vu par 2");
  });

  it("counts for and against, the finders' own votes aside", () => {
    expect(
      pointStanding(
        point({
          outcome: "disputed",
          votes: [
            { by: 0, verdict: "agree" },
            { by: 1, verdict: "disagree" },
            { by: 2, verdict: "agree" },
          ],
        }),
        3,
      ),
    ).toBe("2 pour, 1 contre");
    expect(
      pointStanding(point({ outcome: "confirmed", votes: [{ by: 1, verdict: "agree" }] }), 3),
    ).toBe("2 sur 3");
  });

  it("names the judge's model on a ruled point, and says when it was taken back", () => {
    expect(
      pointStanding(point({ outcome: "rejected", ruling: { real: false } }), 3, "Fable 5.2"),
    ).toBe("Tranché par Fable 5.2");
    expect(pointStanding(point({ outcome: "withdrawn" }), 3)).toBe("Retiré par son auteur");
  });
});

describe("the age of a point", () => {
  it("reads in seconds, then minutes", () => {
    expect(ago(1_000)).toBe("à l'instant");
    expect(ago(12_400)).toBe("12 s");
    expect(ago(4 * 60_000 + 5_000)).toBe("4 min");
    // A supervised review can wait for hours on the user.
    expect(ago(2 * 3_600_000 + 60_000)).toBe("2 h");
    expect(ago(-50)).toBe("à l'instant");
  });
});

describe("the points listed for one reviewer", () => {
  const point = (by: number[], outcome?: ReviewPoint["outcome"]): ReviewPoint => ({
    severity: "critical",
    title: `Point de ${by.join(",")}`,
    by,
    notes: [],
    ...(outcome ? { outcome } : {}),
  });
  const done: PrReview = {
    phase: "done",
    repo: "moon/demo",
    number: 7,
    reviewers: [
      { agentId: "codex", status: "done", findings: [{ severity: "critical", title: "x" }] },
      { agentId: "claude", status: "done", findings: [] },
    ],
    points: [point([0], "rejected"), point([1], "confirmed")],
    startedAt: 0,
  };

  it("keeps the ones taken back at the verdict, so a finding counted on its line is found", () => {
    // Neon's review of #294: its line says 1 critical, its list said « Rien relevé ».
    const { listed, gone } = shownPoints(done, 0, () => 0);
    expect(listed).toEqual([]);
    expect(gone.map((p) => p.title)).toEqual(["Point de 0"]);
    expect(shownPoints(done, 1, () => 0).gone).toEqual([]);
    expect(shownPoints(done, null, () => 0).gone).toHaveLength(1);
  });

  it("are the latest four while reading, all of a picked reviewer's", () => {
    const reading: PrReview = {
      ...done,
      phase: "reviewing",
      points: [0, 1, 2, 3, 4].map((i) => ({ ...point([0]), title: `p${i}` })),
    };
    const came = (p: ReviewPoint) => Number(p.title.slice(1));
    expect(shownPoints(reading, null, came).listed.map((p) => p.title)).toEqual([
      "p4",
      "p3",
      "p2",
      "p1",
    ]);
    expect(shownPoints(reading, 0, came).listed).toHaveLength(5);
  });
});

describe("a reviewer that failed", () => {
  it("keeps the way to its thread beside « Relancer »", () => {
    // Neon's review of #294: once its line filtered the points, its thread was out of reach.
    const html = renderToStaticMarkup(
      createElement(ReviewCard, {
        thread: { id: "t0", title: "Revue de la PR #7" } as Thread,
        review: {
          phase: "done",
          repo: "moon/demo",
          number: 7,
          reviewers: [{ agentId: "codex", status: "failed", threadId: "t1", error: "boom" }],
          startedAt: 0,
          endedAt: 1,
        },
        threads: [{ id: "t1", title: "Relecteur", status: "idle" } as Thread],
        agents: [],
        onOpenThread: () => {},
      }),
    );
    expect(html).toContain("Relancer");
    expect(html).toContain('aria-label="Ouvrir le fil de');
  });
});
