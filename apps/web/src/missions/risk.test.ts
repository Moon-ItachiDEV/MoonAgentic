import { it, expect } from "vitest";
import { compareFiles } from "./risk.ts";
const a = {
  id: "a",
  paths: ["src/x.ts"],
  readOnly: false,
  note: "",
  changes: ["shared.ts"],
  unavailable: false,
  expected: "0",
  omitted: 0,
};
it("separates shared writes, neighboring paths, read-only plans and isolated branches without attributing another person's work", () => {
  const check = (patch: Partial<typeof a>, shared = true) =>
    compareFiles({ at: 1, shared, sides: [a, { ...a, id: "b", ...patch }] });
  expect(check({}).reason).toContain("dossier partagé");
  expect(check({ paths: ["src/y.ts"] }).reason).toContain("voisins");
  expect(check({ paths: ["src/y.ts"] }).common).toEqual([]);
  expect(check({ readOnly: true }).reason).toContain("Lecture seule");
  expect(check({}, false).reason).toContain("fusion");
  expect(check({ omitted: 7 }).partial).toBe(true);
  expect(check({ unavailable: true }).partial).toBe(true);
  expect(check({ paths: ["SRC/X.ts"] }).caseRisk).toBe(true);
  for (const path of ["./src/x.ts", "src\\x.ts", "  ./src/x.ts  "])
    expect(check({ paths: [path] }).common).toEqual(["src/x.ts"]);
  for (const path of [
    "./",
    "//server/file",
    "C:\\src",
    "src/../file",
    "src//x.ts",
    "a".repeat(401),
  ])
    expect(check({ paths: [path] }).invalid).toBe(true);
  expect(check({ paths: Array(81).fill("a") }).invalid).toBe(true);
  expect(check({ paths: ["other/root"], omitted: 1 }).reason).toContain("pas pu être comparés");
  expect(check({ paths: ["other/root"] }).reason).toContain("Aucun chemin commun");
});
