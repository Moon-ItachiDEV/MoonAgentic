import type { Project } from "@moonagentic/protocol";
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
});
