import type { PrReview, ReviewPoint, Thread } from "@moonagentic/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import * as R from "./ReviewCard.tsx";

vi.mock("../v2/Masc.tsx", () => ({ Masc: () => null }));

const review = (phase: PrReview["phase"], over: Partial<PrReview> = {}): PrReview => ({
  phase,
  repo: "moon/demo",
  number: 221,
  reviewers: [{ agentId: "codex", status: "waiting" }],
  startedAt: 0,
  ...over,
});
const point = (over: Partial<ReviewPoint> = {}): ReviewPoint => ({
  severity: "major",
  title: "Oubli",
  by: [0],
  notes: [],
  ...over,
});

describe("ReviewCard", () => {
  it("computes reviewerState, planProgress, pointStanding, ago, shownPoints, and renders failed reviewer link", () => {
    const rev = { agentId: "codex", status: "waiting" as const };
    expect(R.reviewerState(rev, undefined, review("preparing"))).toEqual({
      text: "Démarre",
      tone: "work",
    });
    expect(R.reviewerState(rev, undefined, review("failed"))).toEqual({
      text: "Pas lancé",
      tone: "muted",
    });
    expect(R.reviewerState(rev, undefined, review("stopped"))).toEqual({
      text: "Pas lancé",
      tone: "muted",
    });

    const withPlan = (plan?: Thread["plan"]) => ({ plan }) as Thread;
    const entries = [
      { content: "Relire store.ts", status: "completed" as const },
      { content: "Relire export.ts", status: "in_progress" as const },
      { content: "Lancer les tests", status: "pending" as const },
    ];
    expect(R.planProgress(withPlan({ from: "tool", entries }))).toEqual({
      done: 1,
      total: 3,
      now: "Relire export.ts",
    });
    expect(R.planProgress(undefined)).toBeUndefined();
    expect(R.planProgress(withPlan())).toBeUndefined();
    expect(R.planProgress(withPlan({ from: "agent", entries: [] }))).toBeUndefined();

    const votes = [
      { by: 0, verdict: "agree" as const },
      { by: 1, verdict: "disagree" as const },
      { by: 2, verdict: "agree" as const },
    ];
    const standings: [Partial<ReviewPoint>, string | undefined, string][] = [
      [{ by: [0, 2] }, undefined, "Vu par 2"],
      [{ outcome: "disputed", votes }, undefined, "2 pour, 1 contre"],
      [{ outcome: "confirmed", votes: [{ by: 1, verdict: "agree" }] }, undefined, "2 sur 3"],
      [{ outcome: "rejected", ruling: { real: false } }, "Fable 5.2", "Tranché par Fable 5.2"],
      [{ outcome: "withdrawn" }, undefined, "Retiré par son auteur"],
    ];
    for (const [over, judge, exp] of standings)
      expect(R.pointStanding(point(over), 3, judge)).toBe(exp);

    const agos = [1_000, 12_400, 4 * 60_000 + 5_000, 2 * 3_600_000 + 60_000, -50];
    expect(agos.map(R.ago)).toEqual(["à l'instant", "12 s", "4 min", "2 h", "à l'instant"]);

    const pt = (by: number[], outcome?: ReviewPoint["outcome"]) =>
      point({
        severity: "critical",
        title: `Point de ${by.join(",")}`,
        by,
        ...(outcome ? { outcome } : {}),
      });
    const done = review("done", {
      number: 7,
      reviewers: [
        { agentId: "codex", status: "done", findings: [{ severity: "critical", title: "x" }] },
        { agentId: "claude", status: "done", findings: [] },
      ],
      points: [pt([0], "rejected"), pt([1], "confirmed")],
    });
    const r0 = R.shownPoints(done, 0, () => 0);
    expect(r0.listed).toEqual([]);
    expect(r0.gone.map((p) => p.title)).toEqual(["Point de 0"]);
    expect(R.shownPoints(done, 1, () => 0).gone).toEqual([]);
    expect(R.shownPoints(done, null, () => 0).gone).toHaveLength(1);

    const reading: PrReview = {
      ...done,
      phase: "reviewing",
      points: [0, 1, 2, 3, 4].map((i) => ({ ...pt([0]), title: `p${i}` })),
    };
    const came = (p: ReviewPoint) => Number(p.title.slice(1));
    expect(R.shownPoints(reading, null, came).listed.map((p) => p.title)).toEqual([
      "p4",
      "p3",
      "p2",
      "p1",
    ]);
    expect(R.shownPoints(reading, 0, came).listed).toHaveLength(5);

    const html = renderToStaticMarkup(
      createElement(R.ReviewCard, {
        thread: { id: "t0", title: "Revue de la PR #7" } as Thread,
        review: review("done", {
          number: 7,
          reviewers: [{ agentId: "codex", status: "failed", threadId: "t1", error: "boom" }],
          endedAt: 1,
        }),
        threads: [{ id: "t1", title: "Relecteur", status: "idle" } as Thread],
        agents: [],
        onOpenThread: () => {},
      }),
    );
    expect(html).toContain("Relancer");
    expect(html).toContain('aria-label="Ouvrir le fil de');
  });

  it("renders GitHub publication states (publish button, published comment link, and retry on error)", () => {
    const head = "a".repeat(40);
    const renderCard = (over: Partial<PrReview>) =>
      renderToStaticMarkup(
        createElement(R.ReviewCard, {
          thread: { id: "t0", title: "Revue de la PR #7" } as Thread,
          review: review("done", {
            number: 7,
            head,
            reviewers: [{ agentId: "codex", status: "done", findings: [] }],
            endedAt: 1,
            ...over,
          }),
          threads: [],
          agents: [],
          onOpenThread: () => {},
        }),
      );

    // Finished review with repo+head shows manual publish button.
    const ready = renderCard({});
    expect(ready).toContain("Publier sur GitHub");
    expect(ready).not.toContain("Publiée sur GitHub");

    // In-progress review never shows publish button.
    const running = renderCard({ phase: "reviewing" });
    expect(running).not.toContain("Publier sur GitHub");

    // Published review on current head shows link to the GitHub synthesis comment.
    const sent = renderCard({
      published: {
        at: 10,
        commit: head,
        state: "success",
        commentUrl: "https://github.com/moon/demo/pull/7#issuecomment-42",
      },
    });
    expect(sent).toContain("Publiée sur GitHub");
    expect(sent).toContain("https://github.com/moon/demo/pull/7#issuecomment-42");

    // Failed automatic publication surfaces the error and offers retry.
    const failed = renderCard({
      published: {
        at: 10,
        commit: head,
        state: "failure",
        error: "HTTP 403",
      },
    });
    expect(failed).toContain("Publication GitHub : HTTP 403");
    expect(failed).toContain("Réessayer sur GitHub");
  });
});
