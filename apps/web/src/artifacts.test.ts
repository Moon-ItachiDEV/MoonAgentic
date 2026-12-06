import type { Artifact, Project, Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import {
  artifactLine,
  byProject,
  counts,
  deleteItems,
  deleteQuestion,
  fileName,
  filtered,
  pickedLabel,
  workingKey,
} from "./artifacts.ts";

const a0 = {
  threadId: "t1",
  threadTitle: "Refaire l'accueil",
  projectId: "p1",
  size: 2048,
  mtime: 0,
};
const art = (over: Partial<Artifact> = {}): Artifact => ({
  ...a0,
  path: "maquettes/accueil.html",
  kind: "html",
  ...over,
});

describe("artifacts", () => {
  it("extracts names, filters/counts by kind, formats summary lines, and tracks workingKey", () => {
    expect(fileName("maquettes/accueil.html")).toBe("accueil.html");
    expect(fileName("logo.png")).toBe("logo.png");
    const list = [
      art(),
      art({ path: "a.png", kind: "image" }),
      art({ path: "b.svg", kind: "image" }),
    ];
    expect(counts(list)).toEqual({ all: 3, html: 1, image: 2, pdf: 0 });
    expect(filtered(list, "image").map((a) => a.path)).toEqual(["a.png", "b.svg"]);
    expect(filtered(list, "all")).toBe(list);

    const projects = [{ id: "p1", name: "site" } as Project];
    const l1 = artifactLine(art(), projects, 10 * 60_000);
    expect(l1).toBe("Refaire l'accueil · site · il y a 10 min · 2 Ko");
    // A project gone since: left out.
    const l2 = artifactLine(art({ size: 15 }), [], 0);
    expect(l2).toBe("Refaire l'accueil · à l'instant · 15 o");

    const t = (id: string, status: Thread["status"]) => ({ id, status }) as Thread;
    const before = workingKey([t("b", "running"), t("a", "idle")]);
    expect(workingKey([t("a", "idle"), t("b", "running")])).toBe(before);
    expect(workingKey([t("a", "running"), t("b", "running")])).not.toBe(before);
    expect(workingKey([t("a", "idle"), t("b", "idle")])).toBe("");
  });

  it("asks the server to delete published ones by id and branch files by path, and says which only leave the list", () => {
    const pub = art({ id: "a1", title: "Relecture PR 283", path: "relecture.html" });
    const file = art({ path: "docs/maquette.html" });
    expect(deleteItems([pub, file])).toEqual([
      { threadId: "t1", path: "relecture.html", artifactId: "a1" },
      { threadId: "t1", path: "docs/maquette.html" },
    ]);
    expect(deleteQuestion([pub])).toEqual({
      title: "Supprimer cet artefact ?",
      text: "Relecture PR 283",
    });
    expect(deleteQuestion([file]).text).toBe(
      "« maquette.html » quitte la liste. Le fichier reste dans la branche de son fil.",
    );
    expect(deleteQuestion([pub, pub])).toEqual({ title: "Supprimer 2 artefacts ?", text: "" });
    expect(deleteQuestion([pub, file]).text).toMatch(/^Un fichier de branche/);
    expect(deleteQuestion([file, file, pub]).text).toMatch(/^2 fichiers de branche/);
    expect([0, 1, 4].map(pickedLabel)).toEqual(["Sélectionner", "1 sélectionné", "4 sélectionnés"]);
  });

  it("ranges the general page by project, the one with the newest artifact first", () => {
    const projects = [
      { id: "p1", name: "site" } as Project,
      { id: "p2", name: "MoonAgentic" } as Project,
    ];
    const list = [
      art({ path: "a.html", mtime: 5 }),
      art({ path: "b.html", projectId: "p2", mtime: 9 }),
      art({ path: "c.html", projectId: "gone", mtime: 1 }),
      art({ path: "d.html", projectId: "p2", mtime: 3 }),
    ];
    expect(byProject(list, projects).map((s) => [s.name, s.artifacts.map((a) => a.path)])).toEqual([
      ["MoonAgentic", ["b.html", "d.html"]],
      ["site", ["a.html"]],
      ["Projet retiré", ["c.html"]],
    ]);
  });
});
