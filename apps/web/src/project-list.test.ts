import type { Project, Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { lastActivity, projectList } from "./project-list.ts";

const project = (id: string, patch: Partial<Project> = {}): Project => ({
  id,
  name: id,
  path: `/p/${id}`,
  createdAt: 1,
  ...patch,
});
const thread = (projectId: string, updatedAt: number): Thread => ({
  id: `${projectId}-${updatedAt}`,
  projectId,
  title: "t",
  agentId: "demo",
  status: "idle",
  permissionMode: "supervised",
  createdAt: 1,
  updatedAt,
});

describe("the « Projets » page", () => {
  const projects = [
    project("Bravo", { createdAt: 30 }),
    project("alpha", { createdAt: 10, pinned: true }),
    project("Charlie", { createdAt: 20 }),
    project("Delta", { createdAt: 40, archived: true }),
    project("Discussions", { path: "/home/Discussions" }),
  ];
  const threads = [thread("Charlie", 500), thread("Bravo", 100), thread("alpha", 50)];
  const names = (list: Project[]) => list.map((p) => p.name);

  it("dates a project by its latest thread, else by its creation", () => {
    expect(lastActivity(projects[2]!, threads)).toBe(500);
    expect(lastActivity(projects[3]!, threads)).toBe(40);
  });

  it("puts the pinned ones first, the archived ones last, never « Discussions »", () => {
    const { pinned, others } = projectList(projects, threads, "activity", "");
    expect(names(pinned)).toEqual(["alpha"]);
    expect(names(others)).toEqual(["Charlie", "Bravo", "Delta"]);
  });

  it("sorts by creation, or from A to Z whatever the case", () => {
    expect(names(projectList(projects, threads, "created", "").others)).toEqual([
      "Bravo",
      "Charlie",
      "Delta",
    ]);
    expect(names(projectList([...projects, project("aaron")], threads, "name", "").others)).toEqual(
      ["aaron", "Bravo", "Charlie", "Delta"],
    );
  });

  it("keeps the ones whose name matches what is searched", () => {
    const { pinned, others } = projectList(projects, threads, "activity", "chr");
    expect(names(pinned)).toEqual([]);
    expect(names(others)).toEqual(["Charlie"]);
  });
});
