import { missionsText } from "../i18n/messages/missions.ts";
import type { MissionFiles } from "@moonagentic/protocol";
// Shared changes belong to the folder. They do not prove which agent wrote them.
export function compareFiles({ sides, shared }: MissionFiles) {
  const [a, b] = sides;
  if (!a || !b) throw new Error(missionsText("two"));
  const partial = sides.some((s) => s.unavailable || s.omitted > 0);
  const directory = (p: string) => p.split("/").slice(0, -1).join("/");
  const paths = (side: typeof a) => [...new Set([...side.paths, ...(shared ? [] : side.changes)])];
  const left = paths(a),
    right = new Set(paths(b));
  const dirs = new Set([...right].map(directory));
  const common = left.filter((p) => right.has(p));
  const close = [...new Set(left.map(directory).filter((d) => dirs.has(d)))];
  const caseRisk = left.some((p) =>
    [...right].some((q) => p !== q && p.toLowerCase() === q.toLowerCase()),
  );
  const readOnly = a.readOnly || b.readOnly;
  const reason = readOnly
    ? missionsText("mayWrite")
    : common.length
      ? shared
        ? missionsText("sameFile")
        : missionsText("samePath")
      : caseRisk
        ? missionsText("case")
        : close.length
          ? missionsText("neighbours")
          : !left.length || !right.size
            ? missionsText("incomplete")
            : missionsText("clear");
  return { common, close, partial, caseRisk, reason };
}
