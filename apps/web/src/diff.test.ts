import { describe, expect, it } from "vitest";
import * as D from "./diff.ts";

const com = (
  id: string,
  path: string,
  line: number,
  removed: boolean,
  code: string,
  text: string,
): D.LineComment => ({
  id,
  path,
  line,
  removed,
  code,
  text,
});

describe("diff parsing, remarks, and anchoring", () => {
  it("parses hunks, formats review messages, anchors comments, and removes dropped files", () => {
    const patch =
      "@@ -10,3 +10,4 @@ function f() {\n a\n-b\n+c\n+d\n e\n\\ No newline at end of file\n";
    expect(D.parsePatch(patch)).toEqual([
      { kind: "hunk", text: "@@ -10,3 +10,4 @@ function f() {" },
      { kind: "same", text: "a", old: 10, new: 10 },
      { kind: "del", text: "b", old: 11 },
      { kind: "add", text: "c", new: 11 },
      { kind: "add", text: "d", new: 12 },
      { kind: "same", text: "e", old: 12, new: 13 },
      { kind: "note", text: "No newline at end of file" },
    ]);
    expect(D.parsePatch("@@ -0,0 +1 @@\n+x")).toEqual([
      { kind: "hunk", text: "@@ -0,0 +1 @@" },
      { kind: "add", text: "x", new: 1 },
    ]);
    expect(
      D.reviewMessage([
        com("1", "a.ts", 3, false, "  let x = 1", "Utilise const"),
        com("2", "b.ts", 9, true, "", "Garde ce test\nil sert"),
      ]),
    ).toBe(
      "Relecture de tes modifications. Corrige ces points :\n\n" +
        "- a.ts, ligne 3 :\n  `let x = 1`\n  Utilise const\n" +
        "- b.ts, ligne 9 (supprimée) :\n  Garde ce test\n  il sert",
    );

    const before = "@@ -1,3 +1,3 @@\n a\n-b\n+c\n d\n";
    const after = "@@ -1,3 +1,5 @@\n+x\n+y\n a\n-b\n+c\n d\n";
    const onC = com("c", "f.ts", 2, false, "c", "Renomme");
    const onB = com("b", "f.ts", 2, true, "b", "Garde");

    expect(D.findRow(D.parsePatch(before), onC)).toBe(3);
    expect(D.findRow(D.parsePatch(after), onC)).toBe(5);
    expect(D.findRow(D.parsePatch(after), onB)).toBe(4);
    expect(
      D.findRow(D.parsePatch("@@ -1,1 +1,3 @@\n+c\n+c\n a\n"), {
        line: 9,
        removed: false,
        code: "c",
      }),
    ).toBe(-1);

    const placed = D.placeComments([{ path: "f.ts", patch: after }], [onC, onB]);
    expect([placed.rows.get("f.ts")?.get(5)?.id, placed.rows.get("f.ts")?.get(4)?.id]).toEqual([
      "c",
      "b",
    ]);
    expect(placed.all.map((c) => `${c.id}:${c.line}:${c.lost}`)).toEqual([
      "c:4:false",
      "b:2:false",
    ]);

    const lost = D.placeComments(
      [{ path: "f.ts", patch: "@@ -1,3 +1,3 @@\n a\n-b\n+z\n d\n" }],
      [onC, { ...onB, path: "g.ts" }],
    );
    expect(lost.all.map((c) => c.lost)).toEqual([true, true]);
    expect(lost.rows.get("f.ts")).toBeUndefined();
    expect(D.placeComments(undefined, [onC]).all).toEqual([onC]);
    expect(D.reviewMessage([lost.all[0]!])).toContain("f.ts, ligne 2, qui a changé depuis :");

    const all = ["a.ts", "b.ts", "old.ts", "a.tsx"].map((path, i) => ({ id: String(i + 1), path }));
    expect(D.withoutFile(all, { path: "a.ts" }).map((x) => x.id)).toEqual(["2", "3", "4"]);
    expect(D.withoutFile(all, { path: "new.ts", from: "old.ts" }).map((x) => x.id)).toEqual([
      "1",
      "2",
      "4",
    ]);
  });
});
