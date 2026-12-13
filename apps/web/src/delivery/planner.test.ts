import { describe, it, expect } from "vitest";
import {
  readDelivery,
  declaredDependencies,
  type BranchNode,
  type RepairCase,
  type ReleaseSummary,
} from "@moonagentic/protocol/delivery";
import { planMerges, releaseState, assemble } from "./planner.ts";
const a = "a".repeat(40),
  b = "b".repeat(40),
  c = "c".repeat(40),
  repo = "o/r",
  url = "https://github.com/o/r";
const base = { repo, at: 1, number: 8, url, title: "Test", head: b };
const node = (
  number: number,
  depends: number[] = [],
  extra: Partial<BranchNode> = {},
): BranchNode => ({
  ...base,
  number,
  branch: "b" + number,
  base: "main",
  depends,
  files: [],
  omitted: 0,
  fork: false,
  ...extra,
});
const plan = (open: BranchNode[], merged: number[] = [], partial = false) =>
  planMerges({ view: "map", at: 1, repo, open, merged, partial, main: "main" });

describe("ordre des PR", () => {
  it("takes explicit references only", () => {
    expect(
      declaredDependencies(
        "Closes #100\nDépend de #2, #13\nDepends on: #5\n~~~\nDépend de #11\n~~~\n> Depends on #6\nBlocked by #2",
      ),
    ).toEqual([2, 13, 5]);
  });
  it("does not mistake hidden examples or mixed Markdown fences for dependencies", () => {
    expect(
      declaredDependencies(
        [
          "Depends on #1",
          "<!--",
          "Depends on #2",
          "-->",
          "    Depends on #3",
          "\tDépend de #4",
          "````md",
          "```",
          "Depends on #5",
          "````",
          "~~~ts",
          "```",
          "Blocked by #6",
          "~~~",
          "   - Dépend de #7, #8",
          "Depends on #0",
          "Depends on #9#10",
          "Depends on #11 #12",
          "```",
          "Depends on #13",
        ].join("\r\n"),
      ),
    ).toEqual([1, 7, 8, 11, 12]);
  });
  const batches: [BranchNode[], number[], number[], boolean?, boolean?][] = [
    [[node(1, [2]), node(2, [3]), node(3)], [], [3]],
    [[node(4), node(1)], [], [1, 4]],
    [[node(1, [2]), node(2, [1]), node(3)], [], [], true],
    [[node(1, [8]), node(2, [1])], [8], [1]],
    [[node(2, [], { base: "b1" }), node(1)], [], [1]],
    [[node(2, [], { base: "b1" }), node(1, [2])], [], [], true],
    [[node(8, [], { files: ["x"] }), node(6, [], { files: ["x"] })], [], [6, 8]],
    [[node(1, [99]), node(2, [1])], [], []],
    [[node(1, [], { blocked: "checks" }), node(2, [1]), node(3, [4])], [4], [3]],
    [[node(1, [], { fork: true }), node(2, [], { base: "b1" })], [], [1, 2]],
    [[node(1, [1]), node(2)], [], [], true],
    [[node(1)], [], [], false, true],
  ];
  batches.forEach(([open, merged, expected, cycle = false, partial = false], i) =>
    it("lot " + (i + 1), () => {
      const result = plan(open, merged, partial);
      expect(result.next.map((p) => p.number)).toEqual(expected);
      expect(!!result.cycles.length).toBe(cycle);
      if (!result.suspend)
        for (const [n, edges] of result.links)
          for (const edge of edges.filter((e) => !e.merged && !e.unknown)) {
            const order = result.order.map((n) => n.number);
            expect(order.indexOf(edge.number)).toBeLessThan(order.indexOf(n));
          }
      if (i === 6) expect(result.risks.get(8)?.get(6)).toEqual(["x"]);
    }),
  );
});
const job = (sha = b, attempt = 1, conclusion = "SUCCESS") => ({
  __typename: "CheckRun",
  name: "Suite",
  isRequired: false,
  status: "COMPLETED",
  conclusion,
  detailsUrl: url,
  checkSuite: { commit: { oid: sha }, workflowRun: { databaseId: 42, runAttempt: attempt } },
});
const pullRequest = {
  ...base,
  headRefOid: b,
  headRefName: "fix",
  baseRefName: "main",
  state: "MERGED",
  mergedAt: "2026-02-01T10:00:00Z",
  mergeCommit: { oid: c },
};
function checks(nodes: unknown[], head = b, source = head, state?: string) {
  const record = readDelivery(
    {
      repository: {
        nameWithOwner: repo,
        pullRequest: {
          ...pullRequest,
          headRefOid: head,
          baseRef: { branchProtectionRule: { requiredStatusCheckContexts: ["Suite"] } },
          commits: {
            nodes: [
              {
                commit: {
                  oid: source,
                  statusCheckRollup: { state, contexts: { nodes, totalCount: nodes.length } },
                },
              },
            ],
          },
        },
      },
    },
    "checks",
  );
  if (record.view !== "checks") throw Error();
  return record;
}
it("does not reuse passing jobs or a missing control on another head", () => {
  for (const old of [a, b])
    expect(checks([job(old)], c).checks.every((line) => line.status === "unknown")).toBe(true);
  expect(checks([job(c)], c, a).checks[0]?.status).toBe("unknown");
  expect(checks([], c).checks).toEqual([
    { name: "Suite", obligation: "required", status: "unknown" },
  ]);
  const result = checks([job(c, 3, "FAILURE"), job(c, 2), job(a, 4)], c);
  expect(result.checks[0]).toMatchObject({
    head: c,
    status: "failure",
    attempt: 3,
    obligation: "required",
  });
  expect(checks([job(c, 1, "SKIPPED")], c).checks[0]?.status).toBe("skipped");
  expect(checks([{ ...job(), detailsUrl: "javascript:alert(0)" }]).checks[0]?.url).toBeUndefined();
  expect(() => readDelivery({ errors: [{}] }, "checks")).toThrow();
});
it("attributes obligations to the current revision regardless of response order, flags contradictory rollups", () => {
  const past = { ...job(a, 5), name: "Optional", isRequired: true };
  const latest = { ...job(c, 3), name: "Optional", isRequired: false };
  for (const rows of [
    [past, latest],
    [latest, past],
  ]) {
    const doc = checks([job(c), ...rows], c);
    expect(doc.checks.find((l) => l.name === "Optional")).toMatchObject({
      head: c,
      obligation: "optional",
      status: "success",
    });
  }
  expect(checks([job(c)], c, c, "FAILURE").partial).toBe(true);
  expect(checks([job(c)], c, c, "PENDING").partial).toBe(true);
  expect(checks([job(c)], c, c, "SUCCESS").partial).toBe(false);
  expect(checks([job(c), job(c, 1, "FAILURE")], c).partial).toBe(true);
});
function delivery(
  names = ["win.exe", "mac.dmg"],
  jobs = [job(c)],
  commit = c,
  draft = false,
): ReleaseSummary {
  const tag = "v1",
    assets = names.map((name) => ({ name, size: 43, downloadUrl: url }));
  const record = readDelivery(
    {
      data: {
        repository: {
          nameWithOwner: repo,
          pullRequest,
          ref: {
            name: tag,
            target: {
              target: {
                oid: commit,
                statusCheckRollup: { contexts: { nodes: jobs, totalCount: jobs.length } },
              },
            },
          },
          release: {
            tagName: tag,
            url,
            publishedAt: "2026-02-11T00:00:00Z",
            isDraft: draft,
            isPrerelease: false,
            releaseAssets: { totalCount: assets.length, nodes: assets },
          },
        },
      },
    },
    "release",
    1,
    { repo, number: 8, tag },
  );
  if (record.view !== "release") throw Error();
  return record;
}
it("checks shipped assets, tag, publication and retries independently", () => {
  const examples = [
    delivery(),
    delivery(["mac.dmg", "foo.exe.sha256"]),
    delivery(undefined, [job(b)], b),
    delivery(undefined, [job(c, 2), job(c, 1, "FAILURE")]),
    delivery(undefined, [job(c, 2, "FAILURE"), job(c)]),
    delivery(undefined, [], c, true),
    delivery(undefined, [job(c, 1, "SKIPPED")]),
  ];
  expect(examples.map((doc) => !releaseState(doc).gaps.length)).toEqual([
    true,
    false,
    false,
    true,
    false,
    false,
    false,
  ]);
  expect(releaseState(examples[1]!).platforms[0]?.files).toEqual([]);
  const first = delivery();
  expect(releaseState({ ...first, published: first.merged! - 1 }).gaps.length).toBeGreaterThan(0);
  expect(releaseState({ ...first, tag: "" }).gaps.length).toBeGreaterThan(0);
});
it("checks the exact case, revision, date and tag of every proposed test", () => {
  const change = {
    ...base,
    base: a,
    merge: c,
    at: Date.parse(pullRequest.mergedAt),
    changedAt: Date.parse("2026-02-01T09:00:00Z"),
  };
  const proof = {
    repro: "A puis B",
    test: "cas A",
    before: { sha: a, url: url + "/1", when: "2026-02-01T08:00:00Z" },
    after: { sha: b, url: url + "/2", when: "2026-02-01T10:00:00Z" },
  };
  for (let i = 1; i <= 10; i++) {
    const issue: RepairCase = {
      ...base,
      number: i,
      view: "issue",
      body: "",
      partial: false,
      closed: change.at,
      changes: [change],
    };
    expect(assemble(issue, undefined, proof, delivery()).gaps.length).toBeGreaterThanOrEqual(5);
    expect(assemble(issue, change, proof, delivery()).gaps).toEqual([]);
    expect(assemble(issue, change, proof, { ...delivery(), repo: "o/s" }).gaps).toHaveLength(1);
    const unchanged = { ...change, head: a };
    const reused = assemble(
      { ...issue, changes: [unchanged] },
      unchanged,
      { ...proof, after: { ...proof.after, sha: a } },
      delivery(),
    );
    expect(reused.summary).not.toContain("Réussite après correction");
    const wrongOrder = { ...change, at: change.changedAt - 1000 };
    const misplaced = assemble(
      { ...issue, changes: [wrongOrder] },
      wrongOrder,
      { ...proof, after: { ...proof.after, sha: c, when: "2026-02-01T08:59:59Z" } },
      delivery(),
    );
    expect(misplaced.summary).not.toContain("Réussite après correction");
    for (const after of [
      { ...proof.after, sha: a },
      { ...proof.after, when: proof.before.when },
      { ...proof.after, url: proof.before.url },
      { ...proof.after, url: proof.before.url + "#duplicate" },
      { ...proof.after, when: "2999-02-01T10:00:00Z" },
      { ...proof.after, when: "2026-02-31T10:00:00Z" },
    ]) {
      expect(assemble(issue, change, { ...proof, after }, delivery()).gaps[0]).toMatch(
        /Test réussi/,
      );
    }
  }
});
