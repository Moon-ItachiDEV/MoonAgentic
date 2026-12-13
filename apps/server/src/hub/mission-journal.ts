import type {
  AttemptState,
  MissionAttempt,
  MissionJournal,
  AttemptReport,
} from "@moonagentic/protocol";
import type { Store } from "../store.ts";

const PAGE = 40;
const EVENTS = 600;
const REPORTS = 240;
interface Start {
  seq: number;
  id: string;
  start: number;
  agent: string | null;
  model: string | null;
  ended: number | null;
  state: AttemptState | null;
  error: string | null;
  receipt: string | null;
}
interface Event {
  seq: number;
  id: string;
  at: number;
  kind: string;
  author?: string;
  model?: string;
  source?: string;
  target?: string;
  title?: string;
}
interface Result {
  id: string;
  at: number;
  summary: string;
  failed: number;
  turn?: string;
}

// Read only metadata. In particular no attachments, tool output, prompts or raw provider traces.
export function missionJournal(
  store: Store,
  threadId: string,
  before = Number.MAX_SAFE_INTEGER,
): MissionJournal {
  const t = store.getThread(threadId);
  if (!t) throw new Error("Mission introuvable.");
  const db = store.db;
  const rows = db
    .prepare(
      `SELECT i.seq,i.id,json_extract(i.data,'$.at') AS start,
 a.agent,a.model,a.ended,a.state,a.error,a.helper_receipt AS receipt
 FROM items i LEFT JOIN mission_attempts a ON i.thread_id=a.thread_id AND i.id=a.user_id
 WHERE i.thread_id=? AND i.seq<? AND json_valid(i.data) AND json_extract(i.data,'$.kind')='user'
 ORDER BY i.seq DESC LIMIT ?`,
    )
    .all(threadId, before, PAGE + 1) as unknown as Start[];
  const earlier = rows.length > PAGE ? rows[PAGE - 1]!.seq : undefined;
  const starts = rows.slice(0, PAGE).reverse();
  const events = db
    .prepare(
      `SELECT seq,id,json_extract(data,'$.at') AS at,json_extract(data,'$.kind') AS kind,
 json_extract(data,'$.authorName') AS author,json_extract(data,'$.model') AS model,
 json_extract(data,'$.from') AS source,json_extract(data,'$.to') AS target,substr(json_extract(data,'$.title'),1,120) AS title
 FROM items WHERE thread_id=? AND seq>=? AND seq<? AND json_valid(data) AND json_extract(data,'$.kind') IN
 ('agent','permission','handoff','cancelled','restarted','artifact') ORDER BY seq LIMIT ?`,
    )
    .all(threadId, starts[0]?.seq ?? 0, before, EVENTS + 1) as unknown as Event[];
  let partial = events.length > EVENTS;
  const attempts = new Map<string, MissionAttempt>();
  const unlinked: AttemptReport[] = [];
  let cursor = 0;
  const parentId = t.parentId ?? t.openedBy;
  const parent = parentId && store.getThread(parentId);
  const owner = parent && parent.projectId === t.projectId ? parent.id : undefined;
  for (const [index, start] of starts.entries()) {
    const isCurrent = before === Number.MAX_SAFE_INTEGER && index === starts.length - 1;
    const state =
      start.state ??
      (isCurrent
        ? t.status === "error"
          ? "failed"
          : t.status === "idle" && start.agent
            ? "unknown"
            : t.status
        : "unknown");
    const attempt: MissionAttempt = {
      id: start.id,
      start: start.start,
      end: start.ended ?? undefined,
      state,
      agent: start.agent ?? undefined,
      model: start.model ?? undefined,
      error: start.error ?? (isCurrent && state === "failed" ? t.error?.slice(0, 400) : undefined),
      events: [],
      reports: [],
    };
    const end = starts[index + 1]?.seq ?? before;
    while (cursor < Math.min(EVENTS, events.length) && events[cursor]!.seq < end) {
      const e = events[cursor++]!;
      if (e.kind === "agent") {
        attempt.agent ??= e.author ?? undefined;
        attempt.model ??= e.model ?? undefined;
      }
      if (e.kind === "cancelled" && !start.ended) attempt.state = "cancelled";
      const label =
        e.kind === "permission"
          ? "Autorisation · " + e.title
          : e.kind === "handoff"
            ? "Passation · " + e.source + " → " + e.target
            : e.kind === "restarted"
              ? "Session redémarrée"
              : e.kind === "cancelled"
                ? "Interruption"
                : e.kind === "artifact"
                  ? "Livrable · " + e.title
                  : "Réponse";
      attempt.events.push({ at: e.at, itemId: e.id, label });
    }
    if (owner && start.receipt) {
      const report = store.getItem(owner, start.receipt);
      if (report?.kind === "user" && report.from === "threads")
        attempt.reports.push({
          threadId: owner,
          itemId: report.id,
          at: report.at,
          summary: "Retour de l’agent d’appoint",
          failed: attempt.state === "failed",
        });
    }
    attempts.set(start.id, attempt);
  }
  if (owner && !t.parentId) {
    const results = db
      .prepare(
        `SELECT id,json_extract(data,'$.at') AS at,json_extract(data,'$.failed') AS failed,substr(json_extract(data,'$.summary'),1,300) AS summary,
   json_extract(data,'$.attemptId') as turn FROM items WHERE thread_id=? AND json_valid(data)
   AND json_extract(data,'$.kind')='result' AND json_extract(data,'$.threadId')=? ORDER BY seq DESC LIMIT ?`,
      )
      .all(owner, t.id, REPORTS + 1) as unknown as Result[];
    partial ||= results.length > REPORTS;
    const prefix = "result:" + threadId + ":";
    for (const r of results.slice(0, REPORTS)) {
      const report = {
        threadId: owner,
        itemId: r.id,
        at: r.at,
        failed: !!r.failed,
        summary: r.summary,
      };
      // Exact same-thread key only, never attach on the basis of title, date or position.
      const legacy = r.id.startsWith(prefix) ? r.id.slice(prefix.length) : undefined;
      const key = r.turn && legacy && r.turn !== legacy ? undefined : (r.turn ?? legacy);
      const attempt = key ? attempts.get(key) : undefined;
      if (attempt) {
        attempt.reports.push(report);
        if (attempt.state === "unknown") attempt.state = report.failed ? "failed" : "idle";
      } else if (!key || store.getItem(t.id, key)?.kind !== "user") unlinked.push(report);
    }
  }
  return { attempts: [...attempts.values()].reverse(), unlinked, partial, before: earlier };
}
