import { execFileSync } from "node:child_process";
import path from "node:path";
import { writeFileSync } from "node:fs";
import { it, expect } from "vitest";
import {
  reviewRoles,
  reviewDisputed,
  reviewBlocks,
  type PrReview,
  type Thread,
} from "@moonagentic/protocol";
import { readFindings, PrReviews } from "../src/pr-review.ts";
import {
  reviewForDisplay,
  replaySelection,
  withEvidence,
  type ReviewAction,
} from "../src/review-evidence.ts";
import { githubReviewStatus } from "../src/pr-review-github.ts";
import { git, initGitRepo, useCleanup } from "./helpers.ts";
const cleanup = useCleanup();
const head = "a".repeat(40);
const base: PrReview = {
  phase: "done",
  repo: "demo/pr",
  number: 3,
  head,
  startedAt: 1,
  endedAt: 2,
  reviewers: [
    {
      agentId: "one",
      model: "first",
      status: "done",
      revision: head,
      served: { agentId: "two", model: "model-a" },
      findings: [{ severity: "major", title: "A" }],
    },
    { agentId: "three", model: "vendor/model.A", status: "done", revision: head },
  ],
  judge: { agentId: "two", model: "model-a" },
  points: [
    {
      severity: "critical",
      title: "A",
      by: [0],
      notes: [],
      votes: [{ by: 1, verdict: "disagree" }],
      outcome: "disputed",
    },
  ],
};
const keep: ReviewAction = {
  type: "thread.reviewProof",
  threadId: "id",
  head,
  requestId: "req",
  version: 2,
  choice: {
    kind: "record",
    point: 0,
    decision: "keep",
    reason: "Le total est inexact pour la borne haute.",
  },
};
it("identifies reuse even across agents, redacts the early response, and rejects stale evidence and unrelated replays", () => {
  const roles = reviewRoles(base);
  expect(roles[0]?.changed).toBe(true);
  expect(roles[1]?.shared).toEqual(["Relecteur 1", "Arbitre"]);
  expect(
    reviewForDisplay({ prReview: { ...base, phase: "reviewing" } } as Thread).prReview?.reviewers[0]
      ?.findings,
  ).toBeUndefined();
  expect(
    reviewForDisplay({ prReview: { ...base, phase: "reviewing" } } as Thread).prReview?.points,
  ).toEqual([]);
  expect(base.reviewers[0]!.findings).toHaveLength(1);
  const decided = withEvidence(base, keep, 3);
  expect(reviewBlocks(decided, decided.points![0]!)).toBe(true);
  expect(() => withEvidence(decided, keep)).toThrow(/changé/);
  expect(() => withEvidence(base, { ...keep, head: "0".repeat(40) })).toThrow(/changé/);
  const replay = { ...keep, choice: { kind: "replay" as const, points: [0] } };
  const scope = replaySelection(base, replay);
  expect(scope.points).toEqual([{ title: "A" }]);
  expect(readFindings('{"findings":[{"title":"hors sujet","source":2}]}', scope)).toBeUndefined();
  expect(() =>
    replaySelection(
      { ...base, points: [{ severity: "minor", title: "B", by: [0], notes: [] }] },
      replay,
    ),
  ).toThrow();
});
it("does not accept an agent's invented evidence after its checkout moved", () => {
  let review: PrReview = {
    ...base,
    phase: "reviewing",
    points: [],
    reviewers: [{ threadId: "child", agentId: "one", status: "running" }],
  };
  const reviews = new PrReviews({
    thread: (id) =>
      id === "child"
        ? ({ id, parentId: "owner", role: "reviewer", status: "idle" } as Thread)
        : ({ id, prReview: review } as Thread),
    threads: () => [],
    send: () => {},
    cancel: async () => {},
    setReview: (_, r) => {
      review = r;
    },
    createThread: () => "child",
    lastReply: () =>
      '{"findings":[{"severity":"critical","title":"A","evidence":{"decision":"keep"}}]}',
  });
  reviews.turnEnded("child", false, false);
  expect(review.phase).toBe("failed");
  expect(review.points).toHaveLength(0);
  expect(review.reviewers[0]?.error).toMatch(/révision/);
});
it("measures false positives of fixed reviewer reports against executable oracles on 20 local pull refs", () => {
  const repo = cleanup.dir("moon-review-lab-");
  initGitRepo(repo);
  const before = { fp: 0, tp: 0 },
    after = { fp: 0, tp: 0 };
  for (let i = 1; i <= 20; i++) {
    // Real commits and known faults, deterministic stand-in opinions. This measures
    // the evidence gate, not the general precision of a hosted model.
    const faulty = i % 2 === 0;
    writeFileSync(
      path.join(repo, "total.cjs"),
      `const n=${i};console.log(n*(n+${faulty ? "3" : "1"})/2)\n`,
    );
    git(repo, "add", "total.cjs");
    git(repo, "commit", "-qm", "Candidate " + i);
    const sha = git(repo, "rev-parse", "HEAD");
    git(repo, "update-ref", "refs/pull/" + i + "/head", sha);
    expect(git(repo, "rev-parse", "refs/pull/" + i + "/head")).toBe(sha);
    const expected = Array.from({ length: i }, (_, n) => n + 1).reduce((a, b) => a + b, 0);
    const actual = Number(
      execFileSync(process.execPath, ["total.cjs"], { cwd: repo, encoding: "utf8" }),
    );
    expect(actual !== expected).toBe(faulty);
    const review = {
      ...base,
      number: i,
      head: sha,
      reviewers: base.reviewers.map((r) => ({ ...r, revision: sha })),
    };
    const bucket = faulty ? "tp" : "fp";
    if (reviewDisputed(review.points![0]!)) before[bucket]++;
    expect(githubReviewStatus(review).state).toBe("success");
    const resolved = withEvidence(review, {
      ...keep,
      head: sha,
      choice: {
        kind: "record",
        point: 0,
        decision: actual !== expected ? "keep" : "dismiss",
        test: "total.cjs",
        reason: `Somme attendue ${expected}, valeur observée ${actual}.`,
      },
    });
    if (githubReviewStatus(resolved).state === "failure") after[bucket]++;
  }
  expect({ before, after }).toEqual({ before: { fp: 10, tp: 10 }, after: { fp: 0, tp: 10 } });
}, 60000);
