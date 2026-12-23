import type { Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as PT from "./project-threads.ts";
import { makeThread } from "./test-helpers.ts";

const thr = (id: string, patch: Partial<Thread> = {}): Thread =>
  makeThread({ id, projectId: "p", title: id, ...patch });
const pr = (patch: Partial<NonNullable<Thread["pr"]>> = {}): NonNullable<Thread["pr"]> => ({
  url: "https://github.com/moon/demo/pull/7",
  number: 7,
  state: "open",
  checkedHead: "a".repeat(40),
  checks: "passed",
  ...patch,
});

describe("project threads grouping and counts", () => {
  const threads = [
    thr("idle", { updatedAt: 5 }),
    thr("asks", { status: "waiting" }),
    thr("failed", { status: "error", error: "quota atteint" }),
    thr("works", { status: "running", updatedAt: 3 }),
    thr("works-later", { status: "running", updatedAt: 9 }),
    thr("green", { pr: pr() }),
    thr("checking", { pr: pr({ checks: "pending" }) }),
    thr("red", { pr: pr({ checks: "failed" }) }),
    thr("conflict", { pr: pr({ conflicts: true }) }),
    thr("held", { pr: pr({ blocked: true }) }),
    thr("draft", { pr: pr({ state: "draft" }) }),
    thr("done", { archived: true, pr: pr({ state: "merged" }) }),
    thr("review"),
    thr("reviewer", { parentId: "review", role: "reviewer", status: "waiting" }),
    thr("elsewhere", { projectId: "other", status: "waiting" }),
  ];
  const ids = (group: string, list = threads) =>
    PT.groupThreads(list, "p")
      .find((g) => g.group === group)!
      .threads.map((t) => t.id);

  it("groups waiting/running/idle/resolved, hides reviewers behind their review, and handles orphans/cycles", () => {
    const grouped = PT.groupThreads(threads, "p");
    expect(grouped.map((g) => g.group)).toEqual(["waiting", "running", "idle", "resolved"]);
    expect(ids("waiting").sort()).toEqual(["asks", "conflict", "failed", "green", "red", "review"]);
    expect(PT.waitingCount(threads, "p")).toBe(6);
    expect(ids("running")).toEqual(["works-later", "works", "checking"]);
    expect(grouped.flatMap((g) => g.threads.map((t) => t.id))).not.toContain("reviewer");
    expect(
      ids(
        "idle",
        threads.filter((t) => t.id !== "reviewer"),
      ),
    ).toContain("review");
    expect(ids("idle").sort()).toEqual(["draft", "held", "idle"]);
    expect(ids("resolved")).toEqual(["done"]);

    const cyclic = [
      thr("a"),
      thr("orphan", { parentId: "gone" }),
      thr("x", { parentId: "y" }),
      thr("y", { parentId: "x" }),
    ];
    expect(
      PT.groupThreads(cyclic, "p")
        .flatMap((g) => g.threads.map((t) => t.id))
        .sort(),
    ).toEqual(["a", "orphan", "x", "y"]);
    expect([...PT.membersByParent(cyclic).keys()]).toEqual([]);

    const at = (patch: Partial<NonNullable<Thread["pr"]>>) =>
      PT.groupThreads([thr("a", { pr: pr(patch) })], "p").find((g) => g.threads.length)!.group;
    const prGroups: [Partial<NonNullable<Thread["pr"]>>, string][] = [
      [{ checks: "pending" }, "running"],
      [{ state: "draft", checks: "pending" }, "running"],
      [{ checks: "passed" }, "waiting"],
      [{ checks: "failed" }, "waiting"],
      [{ state: "closed", checks: "pending" }, "idle"],
    ];
    for (const [patch, exp] of prGroups) expect(at(patch)).toBe(exp);
    expect(
      PT.groupThreads([thr("a", { status: "running", pr: pr() })], "p")[1]!.threads,
    ).toHaveLength(1);
  });

  it("counts waiting coordinators per project and filters listedThreads without cloning when clean", () => {
    const mixed = [
      thr("asks", { status: "waiting" }),
      thr("coord", { kind: "coordinator", status: "waiting" }),
      thr("other-coord", { kind: "coordinator", status: "waiting", projectId: "q" }),
      thr("quiet-coord", { kind: "coordinator", status: "idle" }),
      thr("archived-coord", { kind: "coordinator", status: "waiting", archived: true }),
      thr("review", { projectId: "q" }),
      thr("reviewer", { projectId: "q", parentId: "review", role: "reviewer", status: "waiting" }),
    ];
    expect([PT.waitingCount(mixed, "p"), PT.waitingCount(mixed, "q")]).toEqual([2, 2]);
    const counts = PT.waitingCountsByProject(mixed);
    expect([counts.get("p"), counts.get("q"), counts.get("missing")]).toEqual([2, 2, undefined]);

    const all = [thr("t1"), thr("coord", { kind: "coordinator" }), thr("nova", { bot: "b-nova" })];
    expect(PT.listedThreads(all).map((t) => t.id)).toEqual(["t1"]);
    const plain = [thr("t1"), thr("t2")];
    expect(PT.listedThreads(plain)).toBe(plain);
  });
});

describe("thread lines and small labels", () => {
  it("formats threadLine, shortAgo, and pinnedFirst", () => {
    const reviewer = thr("Relecteur", { parentId: "a", role: "reviewer", status: "waiting" });
    const exact: [Partial<Thread>, string][] = [
      [{ status: "waiting", summary: "x" }, "Attend ta réponse."],
      [{ status: "error", error: "quota atteint" }, "Erreur : quota atteint"],
      [{ pr: pr() }, "PR #7 prête : il ne manque que ton merge."],
      [{ summary: "J'ai corrigé l'export." }, "J'ai corrigé l'export."],
      [{ pr: pr({ checks: "pending" }), summary: "Poussé." }, "Poussé."],
      [{ pr: pr({ checks: "none" }) }, "PR #7 · Contrôles inconnus"],
      [{}, ""],
      [{ archived: true, pr: pr({ state: "merged" }) }, "PR #7 mergée."],
    ];
    for (const [patch, exp] of exact) expect(PT.threadLine(thr("a", patch))).toBe(exp);
    expect(PT.threadLine(thr("a", { pr: pr({ checks: "failed" }) }))).toContain("échoué");
    expect(PT.threadLine(thr("a", { pr: pr({ conflicts: true }) }))).toContain("conflit");
    expect(PT.threadLine(thr("a"), [reviewer])).toBe("« Relecteur » attend ta réponse.");

    const spans = [30_000, 5 * 60_000, 3 * 3_600_000, 50 * 3_600_000];
    expect(spans.map((d) => PT.shortAgo(0, d))).toEqual(["maintenant", "5 min", "3 h", "2 j"]);
    const items = [{ id: "a" }, { id: "b", pinned: true }, { id: "c" }, { id: "d", pinned: true }];
    expect(PT.pinnedFirst(items).map((p) => p.id)).toEqual(["b", "d", "a", "c"]);
  });
});
