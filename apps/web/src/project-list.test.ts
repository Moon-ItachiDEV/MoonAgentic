import type { Project } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { projectIndex, projectList } from "./project-list.ts";
import { makeProject, makeThread } from "./test-helpers.ts";

const project = (id: string, patch?: Partial<Project>) =>
  makeProject({ id, name: id, path: `/p/${id}`, ...patch });
const thread = (projectId: string, updatedAt: number) =>
  makeThread({ id: `${projectId}-${updatedAt}`, projectId, updatedAt });
const names = (list: Project[]) => list.map((p) => p.name);

describe("the « Projets » page", () => {
  const projects = [
    project("Bravo", { createdAt: 30 }),
    project("alpha", { createdAt: 10, pinned: true }),
    project("Charlie", { createdAt: 20 }),
    project("Delta", { createdAt: 40, archived: true }),
    project("Discussions", { path: "/home/Discussions" }),
  ];
  const threads = [thread("Charlie", 500), thread("Bravo", 100), thread("alpha", 50)];
  const run = (sort: "activity" | "created" | "name", q = "", ps = projects) => {
    const { pinned, others } = projectList(ps, projectIndex(ps, threads).activity, sort, q);
    return { pinned: names(pinned), others: names(others) };
  };

  it("dates projects by latest thread or creation, orders/sorts, and filters by query", () => {
    const { activity } = projectIndex(projects, threads);
    expect([activity.get("Charlie"), activity.get("Delta")]).toEqual([500, 40]);
    expect(run("activity")).toEqual({ pinned: ["alpha"], others: ["Charlie", "Bravo", "Delta"] });
    expect(run("created").others).toEqual(["Bravo", "Charlie", "Delta"]);
    expect(run("name", "", [...projects, project("aaron")]).others).toEqual([
      "aaron",
      "Bravo",
      "Charlie",
      "Delta",
    ]);
    expect(run("activity", "chr")).toEqual({ pinned: [], others: ["Charlie"] });
  });

  it("counts a review only once, including waiting reviewers and ignoring archived threads", () => {
    const { activity, waiting } = projectIndex(projects, [
      makeThread({ id: "review", projectId: "Bravo" }),
      ...["a", "b"].map((id) =>
        makeThread({ id, projectId: "Bravo", parentId: "review", status: "waiting" }),
      ),
      makeThread({
        id: "old",
        projectId: "Bravo",
        archived: true,
        status: "waiting",
        updatedAt: 900,
      }),
      makeThread({ id: "coord", projectId: "alpha", kind: "coordinator", status: "waiting" }),
      makeThread({ id: "missing", projectId: "elsewhere", updatedAt: 1000 }),
    ]);
    expect(activity.get("Bravo")).toBe(900);
    expect(activity.get("Charlie")).toBe(20);
    expect(activity.has("elsewhere")).toBe(false);
    expect([...waiting]).toEqual([
      ["Bravo", 1],
      ["alpha", 1],
    ]);
  });
});

it("matches a complete recount and order for all 384 combinations of filters, pins and statuses", () => {
  for (let n = 1; n <= 32; n++) {
    const projects = Array.from({ length: n }, (_, i) =>
      project("p" + i, {
        name: "Atelier " + i,
        archived: i % 13 === 12,
        pinned: i % 9 === 1,
        locked: i % 19 === 18,
        createdAt: i + 1,
      }),
    );
    const threads = Array.from({ length: n * 5 }, (_, i) =>
      makeThread({
        id: "s" + i,
        projectId: "p" + ((i + 3) % n),
        archived: i % 7 === 6,
        updatedAt: i + 9,
        status: (["waiting", "error", "idle", "running"] as const)[i % 4]!,
      }),
    );
    const { activity, waiting } = projectIndex(projects, threads);
    const section = (p: Project) => (p.archived ? 2 : p.pinned ? 0 : 1);
    const at = (p: Project) =>
      Math.max(p.createdAt, ...threads.filter((t) => t.projectId === p.id).map((t) => t.updatedAt));
    for (const order of ["name", "created", "activity"] as const) {
      for (const query of ["", "At", "at5", "Inconnu"]) {
        const expected = projects
          .filter((p) =>
            query === "Inconnu" ? false : query === "at5" ? p.name.includes("5") : true,
          )
          .sort(
            (a, b) =>
              section(a) - section(b) ||
              (order === "name"
                ? a.name.localeCompare(b.name, "fr", { sensitivity: "base" })
                : order === "created"
                  ? b.createdAt - a.createdAt
                  : at(b) - at(a)),
          );
        const { pinned, others } = projectList(projects, activity, order, query);
        const shown = [...pinned, ...others];
        expect(shown.map((p) => [p.id, activity.get(p.id), waiting.get(p.id) ?? 0])).toEqual(
          expected.map((p) => [
            p.id,
            at(p),
            threads.filter(
              (t) =>
                t.projectId === p.id &&
                !t.archived &&
                (t.status === "waiting" || t.status === "error"),
            ).length,
          ]),
        );
        expect(pinned).toEqual(expected.filter((p) => p.pinned && !p.archived));
      }
    }
  }
});

it("refreshes the one waiting conversation when moved, resolved and reopened", () => {
  const projects = [project("p0", { createdAt: 1 }), project("p1", { createdAt: 2 })];
  const conversation = makeThread({ projectId: "p0", updatedAt: 10, status: "waiting" });
  for (const [id, archived, n0, n1] of [
    ["p0", false, 1, 0],
    ["p1", false, 0, 1],
    ["p1", true, 0, 0],
    ["p1", false, 0, 1],
  ] as const) {
    const { activity, waiting } = projectIndex(projects, [
      { ...conversation, projectId: id, archived },
    ]);
    expect([waiting.get("p0") ?? 0, waiting.get("p1") ?? 0]).toEqual([n0, n1]);
    expect(projectList(projects, activity, "activity", "").others[0]?.id).toBe(id);
  }
});

it("indexes each project reference once per index and never again while filtering 150 cards", () => {
  let reads = 0;
  const projects = Array.from({ length: 150 }, (_, i) => project("p" + i, { createdAt: 1 }));
  const threads = Array.from({ length: 6000 }, (_, i) => ({
    ...makeThread({ id: "t" + i, updatedAt: i + 2, status: "waiting" }),
    get projectId() {
      reads++;
      return "p" + (i % 150);
    },
  }));
  const { activity, waiting } = projectIndex(projects, threads);
  const indexed = reads;
  for (const q of ["4", "", "not found", ""]) {
    const { others } = projectList(projects, activity, "activity", q);
    for (const p of others) expect(waiting.get(p.id)).toBe(40);
  }
  expect(reads).toBe(indexed);
  expect(indexed).toBeLessThanOrEqual(2 * threads.length);
});
