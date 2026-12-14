import type { ReviewFile } from "@moonagentic/protocol";
import { parsePatch, type DiffLine } from "../diff.ts";
import type { Report, Data } from "./evidence.ts";
type Line = Extract<DiffLine, { kind: "add" | "same" | "del" }>;
export interface Row {
  line: Line;
  row: number;
  data?: Data;
}
export interface Block {
  id: string;
  path: string;
  row: number;
  header: string;
  symbol: string;
  group: string;
  before: Row[];
  after: Row[];
  tests: Data["runs"];
  testPaths: string[];
  missed: number;
  failed: boolean;
  partial: boolean;
}
function stem(file: string) {
  const name = file.split("/").at(-1) ?? "";
  return name
    .replace(/\.[^.]+$/, "")
    .replace(/\.(?:test|spec|e2e)$/i, "")
    .replace(/^test_/i, "")
    .replace(/_test$/i, "");
}
const isTest = (path: string) =>
  /(?:^|\/)(?:__tests__|tests?|spec|e2e)\/|(?:^|\/)test_|(?:[._](?:test|spec|e2e))\./i.test(path);
function symbol(text: string) {
  const identifier =
    /\b(?:function|class|interface|enum|type|def|fn|func|struct|const|let|var|trait)\s+([\p{L}$_][\p{L}\d$_]*)/u.exec(
      text,
    )?.[1];
  const test = /\b(?:test|it|describe)\s*\(\s*["']([^"']{1,100})/.exec(text)?.[1];
  return identifier ?? test;
}
/** Keep the exact hunk and diff row around the heuristic grouping. Rename and binary
 * entries are kept even when the diff has no hunk to display. */
export function blocks(files: ReviewFile[], report?: Report) {
  const linked = new Map<string, string[]>(),
    out: Block[] = [];
  for (const file of files)
    if (isTest(file.path)) {
      const key = stem(file.path);
      linked.set(key, [...(linked.get(key) ?? []), file.path]);
    }
  const intentions = new Map<string, string>();
  for (const file of files) {
    const key = stem(file.path),
      lines = parsePatch(file.patch);
    const indices = lines.flatMap((line, i) => (line.kind === "hunk" ? [i] : []));
    if (!indices.length) indices.push(0);
    for (const [k, row] of indices.entries()) {
      const first = lines[row],
        header = first?.kind === "hunk" ? first.text : "";
      const rows: Row[] = [];
      for (let i = row; i < (indices[k + 1] ?? lines.length); i++) {
        const line = lines[i]!;
        if (line.kind !== "add" && line.kind !== "del") continue;
        rows.push({
          line,
          row: i,
          data: line.new ? report?.byFile.get(file.path)?.get(line.new) : undefined,
        });
      }
      const before = rows.filter((r) => r.line.kind === "del"),
        after = rows.filter((r) => r.line.kind === "add");
      const tests = [...new Set(after.flatMap((r) => r.data?.runs ?? []))];
      const name =
        symbol(header) ||
        rows.map((r) => symbol(r.line.text)).find(Boolean) ||
        header.split("@@")[2]?.trim() ||
        key;
      const testPaths = [
        ...new Set([...tests.flatMap((t) => (t.file ? [t.file] : [])), ...(linked.get(key) ?? [])]),
      ].filter((p) => p !== file.path);
      const group = key || file.path;
      for (const test of tests)
        if (test.file && !intentions.has(test.file)) intentions.set(test.file, group);
      out.push({
        id: JSON.stringify([file.path, row]),
        path: file.path,
        row,
        header,
        symbol: name,
        group,
        before,
        after,
        tests,
        testPaths,
        missed: after.filter((r) => !r.data?.hits).length,
        failed: tests.some((t) => t.status === "failed"),
        partial: !!file.truncated || !header,
      });
    }
  }
  for (const block of out)
    if (isTest(block.path)) block.group = intentions.get(block.path) ?? block.group;
  return out;
}
export function organize(
  list: Block[],
  overrides: Map<string, string>,
  read: Set<string>,
  filter: "all" | "left" | "gap" | "failed",
) {
  const groups = new Map<string, Block[]>();
  for (const b of list) {
    if (
      (filter === "left" && read.has(b.id)) ||
      (filter === "gap" && b.after.length && !b.missed && !b.partial) ||
      (filter === "failed" && !b.failed)
    )
      continue;
    const label = overrides.get(b.id)?.trim() || b.group;
    const group = groups.get(label);
    if (group) group.push(b);
    else groups.set(label, [b]);
  }
  return groups;
}
