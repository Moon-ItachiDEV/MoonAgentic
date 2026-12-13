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
  kind: NonNullable<MissionAttempt["events"][number]["kind"]>;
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

/** Only exact keys from the same thread. A contradiction cannot be resolved by date or title. */
function receiptKey(threadId: string, id: string, declared?: string) {
  const prefix = "result:" + threadId + ":";
  const legacy = id.startsWith(prefix) ? id.slice(prefix.length) : undefined;
  return declared && legacy && declared !== legacy ? undefined : (declared ?? legacy);
}

// Read only metadata. In particular no attachments, tool output, prompts or raw provider traces.
export function missionJournal(
  store: Store,
  threadId: string,
  before = Number.MAX_SAFE_INTEGER,
  reportId?: string,
): MissionJournal {
  const t = store.getThread(threadId);
  if (!t) throw new Error("Mission introuvable.");
  const db = store.db;
  const parentId = t.parentId ?? t.openedBy;
  const parent = parentId && store.getThread(parentId);
  const owner = parent && parent.projectId === t.projectId ? parent.id : undefined;
  let focus: string | null = null;
  if (reportId) {
    // A coordinator card can be much older than the most recent page. Bound
    // both ends of that one attempt even when several share the same date.
    const r = owner && !t.parentId ? store.getItem(owner, reportId) : undefined;
    if (!owner || r?.kind !== "result" || r.threadId !== threadId)
      throw new Error("Rapport introuvable.");
    const key = receiptKey(threadId, r.id, r.attemptId);
    if (!key || store.getItem(threadId, key)?.kind !== "user")
      return {
        attempts: [],
        partial: false,
        unlinked: [
          {
            threadId: owner,
            itemId: r.id,
            summary: r.summary.slice(0, 300),
            at: r.at,
            failed: !!r.failed,
          },
        ],
      };
    focus = key;
    const next = db
      .prepare(
        `SELECT min(seq) AS seq FROM items WHERE thread_id=?
      AND seq>(SELECT seq FROM items WHERE thread_id=? AND id=?)
      AND json_valid(data) AND json_extract(data,'$.kind')='user'`,
      )
      .get(threadId, threadId, key) as { seq: number | null };
    before = next.seq ?? Number.MAX_SAFE_INTEGER;
  }
  const rows = db
    .prepare(
      `SELECT i.seq,i.id,json_extract(i.data,'$.at') AS start,
 a.agent,a.model,a.ended,a.state,a.error,a.helper_receipt AS receipt
 FROM items i LEFT JOIN mission_attempts a ON i.thread_id=a.thread_id AND i.id=a.user_id
 WHERE i.thread_id=? AND i.seq<? AND (? IS NULL OR i.id=?) AND json_valid(i.data) AND json_extract(i.data,'$.kind')='user'
 ORDER BY i.seq DESC LIMIT ?`,
    )
    .all(threadId, before, focus, focus, PAGE + 1) as unknown as Start[];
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
  for (const [index, start] of starts.entries()) {
    const isCurrent = before === Number.MAX_SAFE_INTEGER && index === starts.length - 1;
    const state =
      start.state ??
      (isCurrent
        ? t.status === "error"
          ? "failed"
          : t.status === "idle"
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
      attempt.events.push({
        at: e.at,
        itemId: e.id,
        label,
        kind: e.kind,
        detail: e.kind === "handoff" ? e.source + " → " + e.target : (e.title ?? undefined),
      });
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
    const keys = JSON.stringify([...attempts.keys()]);
    const prefix = "result:" + threadId + ":";
    // Put exact matches for this page ahead of unlinked legacy reports.
    const results = db
      .prepare(
        `SELECT id,json_extract(data,'$.at') AS at,json_extract(data,'$.failed') AS failed,substr(json_extract(data,'$.summary'),1,300) AS summary,
   json_extract(data,'$.attemptId') as turn FROM items WHERE thread_id=? AND json_valid(data)
   AND json_extract(data,'$.kind')='result' AND json_extract(data,'$.threadId')=?
   AND (? IS NULL OR id=?)
   ORDER BY (turn IN (SELECT value FROM json_each(?)) OR id IN (SELECT ? || value FROM json_each(?))) DESC, seq DESC LIMIT ?`,
      )
      .all(
        owner,
        t.id,
        reportId ?? null,
        reportId ?? null,
        keys,
        prefix,
        keys,
        REPORTS + 1,
      ) as unknown as Result[];
    partial ||= results.length > REPORTS;
    for (const r of results.slice(0, REPORTS)) {
      const report = {
        threadId: owner,
        itemId: r.id,
        at: r.at,
        failed: !!r.failed,
        summary: r.summary,
      };
      const key = receiptKey(threadId, r.id, r.turn);
      const attempt = key ? attempts.get(key) : undefined;
      if (attempt) {
        attempt.reports.push(report);
        if (attempt.state === "unknown") attempt.state = report.failed ? "failed" : "idle";
      } else if (
        before === Number.MAX_SAFE_INTEGER &&
        (!key || store.getItem(t.id, key)?.kind !== "user")
      )
        unlinked.push(report);
    }
  }
  return { attempts: [...attempts.values()].reverse(), unlinked, partial, before: earlier };
}
