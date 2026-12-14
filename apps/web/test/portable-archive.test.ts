import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractFixture } from "./native-export.ts";
import { expect, it } from "vitest";
import { exportArchive, exportPaths } from "../src/data-export.ts";
import { makeThread, makeProject } from "../src/test-helpers.ts";
import { readZip, decode } from "../src/backup/zip.ts";
import { projectNames, titleCases, reservedDevice } from "./portable-projects.ts";

function bundle(names: string[]) {
  const projects = names.map((name, i) => makeProject({ id: "p" + i, name }));
  const threads = projects.map((p) =>
    makeThread({ id: "t" + p.id, projectId: p.id, title: "Dossier" }),
  );
  for (const [i, title] of titleCases.entries())
    threads.push(makeThread({ id: "x" + i, projectId: "p0", title }));
  return { threads, projects };
}
const key = (file: string) => file.normalize("NFD").toUpperCase().normalize("NFD");
it("keeps all entries distinct when Unicode names are normalized or folded", () => {
  const { threads, projects } = bundle(projectNames);
  const paths = [...exportPaths(threads, projects).values()];
  expect(paths.length).toBe(threads.length);
  expect(paths.map(key).filter((k, i, all) => all.indexOf(k) !== i)).toEqual([]);
});
it("avoids device names even with extensions, and keeps COM11", () => {
  const { threads, projects } = bundle(projectNames);
  const paths = [...exportPaths(threads, projects).values()];
  expect(paths.flatMap((p) => p.split("/")).filter((p) => reservedDevice.test(p))).toEqual([]);
  expect(paths.some((p) => p.endsWith("/com11.md"))).toBe(true);
  expect(paths).toContain("COM11/dossier.md");
});
it("uses the same UTF-8 bytes for the manifest and ZIP entries, including interrupted input", async () => {
  const names = [
    ...projectNames,
    "a".repeat(59) + "\ud83c",
    "broken\udc02",
    "broken�",
    "co\u202epie",
    "co\u0000pie",
  ];
  const { threads, projects } = bundle(names);
  const bytes = await exportArchive({
    threads,
    projects,
    agents: [],
    page: async (id) => ({
      first: 1,
      earlier: 0,
      items: [{ id: "i", kind: "agent", text: "Contenu " + id, at: 1 }],
    }),
  });
  const files = await readZip(new Uint8Array(bytes));
  const entries = JSON.parse(decode(files.get("fils.json")!)) as { id: string; file: string }[];
  expect(entries).toHaveLength(threads.length);
  for (const { file, id } of entries) {
    expect(files.has(file), id).toBe(true);
    expect(decode(files.get(file)!)).toMatch("Contenu " + id + "\n");
  }
});

it("allocates already suffixed titles without stealing or skipping reserved names", () => {
  const threads = ["NUL", "NUL-fil-2", "NUL-fil", "NUL", "NUL-fil-2"].map((title, i) =>
    makeThread({ id: "t" + i, title, projectId: "p" }),
  );
  expect([...exportPaths(threads, [makeProject({ id: "p", name: "Bilan" })]).values()]).toEqual([
    "Bilan/nul-fil.md",
    "Bilan/nul-fil-2.md",
    "Bilan/nul-fil-3.md",
    "Bilan/nul-fil-4.md",
    "Bilan/nul-fil-2-2.md",
  ]);
});
it.runIf(process.platform === "darwin")(
  "extracts to a Mac volume and resolves both Unicode forms of every name",
  async () => {
    const { threads, projects } = bundle(projectNames);
    const data = await exportArchive({
      threads,
      projects,
      agents: [],
      page: async (id) => ({
        first: 1,
        earlier: 0,
        items: [{ id: "i", kind: "agent", text: "Contenu " + id, at: 1 }],
      }),
    });
    const files = await readZip(new Uint8Array(data));
    const dir = mkdtempSync(path.join(os.tmpdir(), "moon-zip-"));
    try {
      const zip = path.join(dir, "example.zip");
      writeFileSync(zip, data);
      extractFixture(zip, files);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30_000,
);
