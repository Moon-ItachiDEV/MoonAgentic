import { describe, expect, it } from "vitest";
import { changesUnder, fileLines, fileSize, fileTree, filterFiles } from "./file-tree.ts";

describe("file tree and file helpers", () => {
  it("sorts folders before files, filters by path/name, counts changes, splits lines, formats size", () => {
    const tree = fileTree(["src/b.ts", "README.md", "src/a/z.ts", "src/A.ts", ".env", "docs/x.md"]);
    expect(tree.dirs.map((d) => d.path)).toEqual(["docs", "src"]);
    expect(tree.files).toEqual([".env", "README.md"]);
    const src = tree.dirs[1]!;
    expect([src.dirs.map((d) => d.path), src.files]).toEqual([["src/a"], ["src/A.ts", "src/b.ts"]]);
    expect(src.dirs[0]!.files).toEqual(["src/a/z.ts"]);

    const paths = ["src/app/button.ts", "app.ts", "docs/apply.md", "lib/x.ts"];
    expect(filterFiles(paths, "APP")).toEqual(["app.ts", "docs/apply.md", "src/app/button.ts"]);
    expect([filterFiles(paths, "  "), filterFiles(paths, "s", 2).length]).toEqual([[], 2]);

    const changed = ["src/a.ts", "src/app/b.ts", "srcx/c.ts", "d.ts"];
    expect([changesUnder("src", changed), changesUnder("", changed)]).toEqual([2, 4]);

    expect(fileLines("a\r\nb\n")).toEqual(["a", "b"]);
    const text = "a\n\n\n";
    // The same text read twice gives the same lines: nothing is taken from a kept list.
    expect(fileLines(text)).toEqual(["a", "", ""]);
    expect(fileLines(text)).toEqual(["a", "", ""]);
    expect([fileLines(""), fileLines("sans fin")]).toEqual([[], ["sans fin"]]);
    expect([7, 1023, 600 * 1024].map(fileSize)).toEqual(["7 o", "1023 o", "600 Ko"]);
  });
});
