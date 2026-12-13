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
