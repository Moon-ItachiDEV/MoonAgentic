import { orderProjects, type Project } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { startProject, tabProjects } from "./project-pick.ts";

const project = (id: string, more: Partial<Project> = {}): Project =>
  ({ id, name: id, path: `/p/${id}`, createdAt: 1, ...more }) as Project;

describe("archived projects", () => {
  it("leave the phone's « Projets » tab", () => {
    const projects = [project("a"), project("b", { archived: true }), project("Discussions")];
    expect(tabProjects(projects).map((p) => p.id)).toEqual(["a"]);
  });

  it("are not where a new conversation starts, even when last picked", () => {
    const projects = [project("a", { archived: true }), project("b"), project("Discussions")];
    expect(startProject({ projects, looseHome: false, pickedProjectId: "a" })?.id).toBe("b");
    // The open thread's own project stays its own.
    expect(
      startProject({ projects, looseHome: false, threadProjectId: "a", pickedProjectId: "b" })?.id,
    ).toBe("a");
    expect(startProject({ projects, looseHome: true, pickedProjectId: "b" })?.id).toBe(
      "Discussions",
    );
  });

  it("follows manual project order while falling back to pinned-first when unset", () => {
    const projects = [
      project("a"),
      project("b", { pinned: true }),
      project("c"),
      project("d", { pinned: true }),
      project("e", { archived: true }),
      project("Discussions"),
    ];
    // Unset order keeps pinned projects first.
    expect(orderProjects(projects).map((p) => p.id)).toEqual([
      "b",
      "d",
      "a",
      "c",
      "e",
      "Discussions",
    ]);
    // Manual order overrides pinned, ignores unknown/duplicate IDs, and appends unlisted ones (pinned first).
    expect(orderProjects(projects, ["ghost", "c", "a", "c"]).map((p) => p.id)).toEqual([
      "c",
      "a",
      "b",
      "d",
      "e",
      "Discussions",
    ]);
    expect(tabProjects(projects, ["c", "b", "a"]).map((p) => p.id)).toEqual(["c", "b", "a", "d"]);
    expect(startProject({ projects, projectOrder: ["c", "a"], looseHome: false })?.id).toBe("c");
  });

  it("returns undefined when every project is locked or archived and Discussions does not exist yet (#388)", () => {
    expect(
      startProject({ projects: [project("a", { locked: true })], looseHome: false }),
    ).toBeUndefined();
    expect(
      startProject({ projects: [project("a", { archived: true })], looseHome: false }),
    ).toBeUndefined();
    expect(
      startProject({
        projects: [project("a", { locked: true }), project("Discussions")],
        looseHome: false,
      })?.id,
    ).toBe("Discussions");
  });
});
