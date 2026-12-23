import { appText } from "../i18n/messages/app.ts";
import { tr } from "../i18n/text.ts";
import { changesText } from "../i18n/messages/changes.ts";
interface Result {
  name: string;
  status: "passed" | "failed" | "skipped";
  file?: string;
  message?: string;
}
export interface Data {
  runs: Result[];
  hits?: number;
}
export interface Report {
  revision: string;
  byFile: Map<string, Map<number, Data>>;
  tests: Result[];
  covered: boolean;
}
function required(ok: unknown): asserts ok {
  if (!ok) throw new Error(changesText("invalid"));
}
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function integer(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}
function path(v: unknown) {
  required(typeof v === "string" && v.length && v.length < 4096);
  const relative = v.replaceAll("\\", "/").replace(/^\.\//, "");
  required(
    !/^(?:\/|[a-z]:)/i.test(relative) &&
      !relative.split("/").some((part) => ["", ".", ".."].includes(part)),
  );
  return relative;
}
/** Parse only local data. No report can choose a command, URL or new filesystem read. */
export function readReport(raw: unknown, revision?: string): Report {
  required(record(raw));
  if (!revision || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(revision) || raw.revision !== revision)
    throw new Error(changesText("mismatch"));
  const byFile = new Map<string, Map<number, Data>>(),
    tests: Result[] = [];
  let total = 0,
    covered = false;
  function at(file: string, line: unknown) {
    required(integer(line) && line > 0 && ++total <= 250000);
    let lines = byFile.get(file);
    if (!lines) {
      lines = new Map();
      byFile.set(file, lines);
    }
    let data = lines.get(line);
    if (!data) {
      data = { runs: [] };
      lines.set(line, data);
    }
    return data;
  }
  function coverage(file: string, line: unknown, hits: unknown) {
    required(integer(hits));
    const data = at(file, line);
    // Several LCOV test records for the same source can all cover this line.
    data.hits = Math.min(Number.MAX_SAFE_INTEGER, (data.hits ?? 0) + hits);
    covered = true;
  }
  if (typeof raw.coverage === "string") {
    let source: string | undefined;
    for (const entry of raw.coverage.split(/\r?\n/)) {
      if (entry.startsWith("SF:")) source = path(entry.slice(3));
      if (entry === "end_of_record") source = undefined;
      if (entry.startsWith("DA:")) {
        const match = /^DA:(\d+),(\d+)(?:,[^,]*)?$/.exec(entry);
        required(source && match);
        coverage(source, Number(match[1]), Number(match[2]));
      }
    }
    required(covered);
  } else if (raw.coverage !== undefined) {
    required(Array.isArray(raw.coverage));
    for (const row of raw.coverage) {
      required(record(row));
      coverage(path(row.file), row.line, row.hits);
    }
  }
  if (raw.tests !== undefined) {
    required(Array.isArray(raw.tests) && raw.tests.length <= 25000);
    for (const t of raw.tests) {
      required(
        record(t) &&
          typeof t.name === "string" &&
          t.name.length &&
          t.name.length <= 1000 &&
          (t.status === "passed" || t.status === "failed" || t.status === "skipped"),
      );
      const result: Result = {
        name: t.name,
        status: t.status,
        file: t.file === undefined ? undefined : path(t.file),
        message: typeof t.message === "string" ? t.message.slice(0, 20000) : undefined,
      };
      tests.push(result);
      if (t.lines !== undefined) {
        const file = path(t.source);
        required(Array.isArray(t.lines));
        for (const n of new Set(t.lines)) at(file, n).runs.push(result);
      }
    }
  }
  required(covered || tests.length);
  return { revision, byFile, tests, covered };
}
export function lineState(data?: Data) {
  if (data?.runs.some((t) => t.status === "failed")) return tr("failure");
  if (data?.hits === 0) return changesText("uncovered");
  if (data?.hits) return changesText("covered");
  return data?.runs.some((t) => t.status === "passed")
    ? changesText("executed")
    : changesText("noProof");
}
export const example = (revision: string) =>
  JSON.stringify(
    {
      revision,
      coverage: [{ file: "src/calcul.ts", line: 4, hits: 0 }],
      tests: [
        {
          name: appText("total"),
          file: "test/calcul.test.ts",
          source: "src/calcul.ts",
          lines: [4],
          status: "failed",
          message: appText("expected3Got2"),
        },
      ],
    },
    null,
    2,
  );
