import type { Artifact, Project, Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { artifactLine, counts, fileName, filtered, workingKey } from "./artifacts.ts";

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
});
