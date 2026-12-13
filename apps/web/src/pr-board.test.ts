import type { PullRequestInfo, Thread, ThreadPullRequest } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { canMerge, fixCiRequest, prBoard, prKind, prSteps } from "./pr-board.ts";
import { makeThread } from "./test-helpers.ts";

const pr = (number: number, patch: Partial<ThreadPullRequest> = {}): ThreadPullRequest => ({
  url: `https://github.com/o/r/pull/${number}`,
  number,
  state: "open",
  checkedHead: "a".repeat(40),
  checks: "passed",
  ...patch,
});
const thr = (id: string, p?: ThreadPullRequest, patch: Partial<Thread> = {}): Thread =>
  makeThread({
    id,
    projectId: "p",
    title: id,
    createdAt: 0,
    updatedAt: 0,
    ...(p ? { pr: p } : {}),
    ...patch,
  });
const info = (patch: Partial<PullRequestInfo> = {}): PullRequestInfo => ({
  repo: "o/r",
  number: 9,
  url: "https://github.com/o/r/pull/9",
  title: "Une PR",
  state: "open",
  head: "b".repeat(40),
  base: "main",
  conflicts: false,
  blocked: false,
  checks: [],
  ...patch,
});

describe("PR board helpers", () => {
  it("keeps untested, skipped and legacy checks out of the green count, with a manual path", () => {
    const legacy = pr(2);
    delete legacy.checkedHead;
    const board = prBoard([thr("no-ci", pr(1, { checks: "none" })), thr("old", legacy)]);
    expect(board.green).toBe(0);
    for (const row of board.rows) {
      expect(row).toMatchObject({ kind: "unknown", note: "Contrôles inconnus", tone: "warn" });
      expect(row.order).toBeUndefined();
    }
    for (const checks of [[], [{ name: "Docs", state: "skipped" as const }]]) {
      const current = info({ checks });
      expect(prSteps(current).map((x) => x.label)).toContain("Contrôles inconnus");
      expect(canMerge(current)).toBe(true);
    }
  });

  it("handles prKind, prBoard ordering/dedup/archive, prSteps, canMerge, and fixCiRequest", () => {
    const kinds: [Partial<ThreadPullRequest>, string][] = [
      [{ checks: "failed", conflicts: true }, "failed"],
      [{ conflicts: true }, "conflict"],
      [{ checks: "pending" }, "pending"],
      [{ state: "draft", checks: "failed" }, "draft"],
      [{ checks: "none" }, "unknown"],
    ];
    for (const [p, exp] of kinds) expect(prKind(pr(1, p))).toBe(exp);
    const ws = { path: "/w", branch: "b", baseBranch: "develop" } as Thread["workspace"];
    const board = prBoard([
      thr("r2", pr(14)),
      thr("ci", pr(9, { checks: "failed" })),
      thr("r1", pr(12)),
      thr("cf", pr(7, { conflicts: true }), { workspace: ws }),
      thr("none"),
    ]);
    expect(board.rows.map((r) => `${r.thread.id}:${r.order ?? ""}`)).toEqual([
      "ci:",
      "cf:",
      "r1:1",
      "r2:2",
    ]);
    expect([board.rows[1]!.note, board.rows[2]!.note]).toEqual([
      "Conflits avec develop",
      "Contrôles réussis · dépendances à vérifier",
    ]);
    expect([board.red, board.green]).toEqual([2, 2]);
    const unarch = prBoard([
      thr("gone", pr(3, { checks: "failed" }), { archived: true }),
      thr("r", pr(4)),
    ]);
    expect([unarch.rows.map((r) => r.thread.id), unarch.red, unarch.green]).toEqual([["r"], 0, 1]);
    const now = new Date(2026, 10, 23, 15).getTime();
    const dedup = prBoard(
      [
        thr("first", pr(5)),
        thr("second", pr(5)),
        thr("old", pr(3, { state: "merged" }), { updatedAt: now - 2 * 86_400_000 }),
        thr("new", pr(4, { state: "merged" }), { updatedAt: now - 1000 }),
      ],
      now,
    );
    expect([dedup.rows.length, dedup.merged.map((t) => t.id)]).toEqual([1, ["new"]]);
    const checks = [
      { name: "lint", state: "passed" as const },
      { name: "tests", state: "failed" as const, url: "https://github.com/o/r/runs/1" },
      { name: "docs", state: "skipped" as const },
    ];
    const steps = prSteps(info({ checks }));
    expect(steps.map((s) => `${s.label}:${s.state}`)).toEqual([
      "lint:done",
      "tests:failed",
      "Pas de conflit avec main:done",
      "Fusion dans main:yours",
    ]);
    expect(steps[1]!.tag?.text).toBe("Échec");
    const mergedStep = prSteps(info({ state: "merged" })).at(-1);
    expect(mergedStep).toMatchObject({ label: "Fusionnée dans main", state: "done" });
    const merges: [Partial<PullRequestInfo>, boolean][] = [
      [{ checks: [{ name: "ci", state: "passed" }] }, true],
      [{ checks: [{ name: "ci", state: "pending" }] }, false],
      [{ conflicts: true }, false],
      [{ conflicts: null }, false],
      [{ state: "draft" }, false],
    ];
    for (const [p, exp] of merges) expect(canMerge(info(p))).toBe(exp);
    const fix = fixCiRequest(info({ checks: [{ name: "tests", state: "failed" }] }));
    expect(fix).toContain("#9 est rouge : tests.");
  });
});
