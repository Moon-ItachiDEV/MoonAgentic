import { createHash } from "node:crypto";
import {
  recipientRevision,
  type ActivityRow,
  type ClientMessage,
  type Thread,
  type PlannerTask,
} from "@moonagentic/protocol";

export type Control = Extract<ClientMessage, { type: "project.controlActivity" }>;
interface Runtime {
  turn?: string;
  active: boolean;
  pending: boolean;
  helper?: string;
  busy: boolean;
}
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
export function activityRows(
  threads: Thread[],
  plans: PlannerTask[],
  runtime: (id: string) => Runtime,
): ActivityRow[] {
  const rows: ActivityRow[] = [];
  for (const t of threads) {
    const { turn, active, pending, helper, busy } = runtime(t.id);
    const live = active || !!helper || t.status === "running" || t.status === "waiting";
    const held = t.suspension;
    if (t.archived && !held) continue;
    if (!live && !held && !t.queue?.length && !t.held && t.quota?.state !== "wait") continue;
    const helperOf = t.role === "helper" && t.parentId;
    const state: ActivityRow["state"] = held
      ? held.state === "requested" && pending
        ? "requested"
        : live || held.state !== "confirmed"
          ? "unknown"
          : "confirmed"
      : t.status === "waiting"
        ? "waiting"
        : t.held || t.inLine || !live
          ? "queued"
          : "active";
    const action: ActivityRow["action"] =
      busy || helperOf || t.archived || state === "requested"
        ? undefined
        : state === "confirmed"
          ? "resume"
          : "stop";
    const hint: ActivityRow["hint"] = helperOf
      ? "helperOnly"
      : busy
        ? "operation"
        : t.archived
          ? "archivedMission"
          : helper
            ? "alsoHelper"
            : t.held
              ? "briefWaiting"
              : t.queue?.length
                ? "queuedMessages"
                : t.quota?.state === "wait"
                  ? "resumeQuota"
                  : t.inLine
                    ? "hostSlot"
                    : "requestContinuation";
    rows.push({
      id: "t:" + t.id,
      threadId: t.id,
      revision: digest([
        t.id,
        recipientRevision(t),
        t.updatedAt,
        t.held,
        t.archived,
        turn,
        helper,
        held,
        t.quota,
        busy,
      ]),
      category: helperOf ? "helper" : "thread",
      name: t.title,
      state,
      action,
      hint,
      waiting: t.queue?.length,
      at: held?.at,
    });
  }
  for (const p of plans) {
    if (["todo", "fail", "miss", "done"].includes(p.state)) continue;
    const paused = p.state === "paused",
      waiting = p.state === "next";
    rows.push({
      id: "p:" + p.id,
      revision: digest(p),
      name: p.text.slice(0, 100),
      category: "plan",
      state: paused ? "confirmed" : waiting ? "queued" : "unknown",
      action: paused ? "resume" : waiting ? "stop" : undefined,
      hint: waiting || paused ? "planNext" : "planRunning",
      threadId: p.threadId,
    });
  }
  return rows;
}

export function selectActivity(rows: ActivityRow[], action: NonNullable<Control["action"]>) {
  const selected = new Set<string>();
  return action.rows.map(({ id, revision }) => {
    const live = rows.find((r) => r.id === id);
    if (
      !action.confirm ||
      !live ||
      live.revision !== revision ||
      selected.has(id) ||
      live.action !== action.mode
    )
      throw new Error("La sélection ou l’activité a changé. Vérifie les travaux à nouveau.");
    selected.add(id);
    return live;
  });
}
