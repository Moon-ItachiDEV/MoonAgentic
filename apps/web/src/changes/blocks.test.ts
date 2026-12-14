import type { ReviewFile } from "@moonagentic/protocol";
import { describe, it, expect } from "vitest";
import { parsePatch } from "../diff.ts";
import { blocks, organize } from "./blocks.ts";
import { lineState, readReport } from "./evidence.ts";
const revision = "c".repeat(40);
const one = (path: string, i: number): ReviewFile => ({
  path,
  status: "modified",
  added: 2,
  removed: 2,
  patch: `@@ -1,2 +1,2 @@ function compute${i}()\n-old\n+new\n same\n@@ -239,2 +239,2 @@ function verify${i}()\n-x\n+y\n end\n`,
});
describe("rapports de relecture", () => {
  it("ties LCOV records to exact files, handles multiple test records, and separates execution, coverage and failure", () => {
    const tests = [
      {
        file: "tests/b.test.ts",
        name: "Calcul",
        source: "src\\a.ts",
        lines: [1],
        status: "passed",
      },
      {
        file: "tests/b.test.ts",
        name: "Valeur",
        source: "src/a.ts",
        lines: [239],
        status: "failed",
        message: "x",
      },
    ];
    const coverage =
      "SF:./src/a.ts\r\nDA:1,0\nDA:239,0\nend_of_record\nSF:src/a.ts\nDA:1,3\nend_of_record";
    const input = { revision, tests, coverage };
    const parsed = readReport(input, revision);
    const data = parsed.byFile.get("src/a.ts")!;
    expect(lineState(data.get(1))).toBe("Couverte");
    expect(data.get(1)?.hits).toEqual(3);
    expect(lineState(data.get(239))).toEqual("Échec");
    expect(
      lineState(readReport({ revision, tests }, revision).byFile.get("src/a.ts")?.get(1)),
    ).toEqual("Test sans couverture");
    expect(
      lineState(readReport({ revision, coverage }, revision).byFile.get("src/a.ts")?.get(239)),
    ).toEqual("Non couverte");
    expect(lineState(parsed.byFile.get("other/a.ts")?.get(1))).toEqual("Sans preuve");
    expect(() => readReport(input, "b".repeat(40))).toThrow(/écarté/);
    expect(() => readReport(input)).toThrow(/écarté/);
    for (const coverage of [
      "DA:1,3",
      "SF:../a.ts\nDA:2,3",
      "SF:src/a.ts\nDA:0,0",
      [{ file: "src/a.ts", line: 3, hits: -1 }],
    ]) {
      expect(() => readReport({ revision, coverage }, revision)).toThrow();
    }
  });
  it("recovers both sides of each hunk across five features and retains manual intent/read state", () => {
    const files = Array.from({ length: 5 }, (_, i) =>
      ["src/model", "lib/model", "tests/model"].map((p, n) =>
        one(p + i + (n === 2 ? ".test" : "") + ".ts", i),
      ),
    ).flat();
    const report = readReport(
      {
        revision,
        tests: Array.from({ length: 5 }, (_, i) => ({
          source: "src/model" + i + ".ts",
          lines: [239],
          name: "valeur",
          file: "tests/model" + i + ".test.ts",
          status: "failed",
        })),
      },
      revision,
    );
    const list = blocks(files, report);
    expect(list).toHaveLength(30);
    const groups = organize(list, new Map(), new Set(), "all");
    expect(groups.size).toEqual(5);
    for (const [name, group] of groups) {
      expect(group.length).toBe(6);
      expect(group[1]?.testPaths).toContain("tests/" + name + ".test.ts");
      expect(group[1]?.tests[0]?.status).toBe("failed");
      for (const b of group) {
        const rows = parsePatch(files.find((f) => f.path === b.path)!.patch);
        expect(rows[b.row]?.text).toBe(b.header);
        for (const changed of [...b.before, ...b.after])
          expect(rows[changed.row]).toEqual(changed.line);
        expect(b.after[0]?.line.new).toBe(b.symbol.startsWith("compute") ? 1 : 239);
      }
    }
    const mark = new Set([list[0]!.id]),
      changes = new Map([[list[1]!.id, "À déplacer"]]);
    expect(organize(list, changes, mark, "left").get("model0")?.length).toBe(4);
    expect(organize(list, changes, mark, "failed").get("À déplacer")?.length).toBe(1);
    expect([...organize(list, changes, mark, "all").values()].flat()).toHaveLength(30);
  });
  it("keeps binary, rename-only and truncated entries in the incomplete list", () => {
    const entries = [
      { ...one("a", 1), patch: "", added: null },
      { ...one("b", 2), patch: "", from: "c" },
      { ...one("d", 3), truncated: true },
    ];
    expect(
      [...organize(blocks(entries), new Map(), new Set(), "gap").values()].flat(),
    ).toHaveLength(4);
  });
});
