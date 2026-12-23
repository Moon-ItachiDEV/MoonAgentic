import {
  missionScope,
  type MissionBudget,
  type MissionBudgetRule,
  type Thread,
  type ServerMessage,
} from "@moonagentic/protocol";
import type { Store } from "../store.ts";
import { section } from "./mission-notes.ts";

type Envelope = { rule?: MissionBudgetRule; sent: number[]; projectId?: string };
type Change = { rule: MissionBudgetRule | null; expected: string };
interface Usage {
  currency: string | null;
  amount: number | null;
  records: number;
  last: number;
  tokens: number;
}

// Aggregate each recorded turn once, even when the scope includes a model change,
// a helper and its parent. Do not deduplicate actual turns with identical prices.
function totals(store: Store, projectId: string, ids: string[], rule?: MissionBudgetRule) {
  const rows = store.db
    .prepare(
      `SELECT CASE WHEN cost IS NOT NULL AND length(currency)=3 THEN upper(currency) END AS unit,
   sum(cost) AS amount, count(*) AS records, max(at) AS last,total(tokens) AS tokens FROM turn_usage
   WHERE project_id=? AND thread_id IN (SELECT value FROM json_each(?))
   GROUP BY unit ORDER BY unit`,
    )
    .all(projectId, JSON.stringify(ids)) as unknown as (Usage & { unit: string | null })[];
  const costs: MissionBudget["costs"] = [];
  let tokens = 0,
    records = 0,
    unpriced = 0,
    last: number | undefined;
  for (const r of rows) {
    records += r.records;
    tokens += r.tokens;
    last = Math.max(last ?? 0, r.last);
    if (!r.unit || r.amount === null || !Number.isFinite(r.amount)) unpriced += r.records;
    else costs.push({ currency: r.unit, amount: r.amount, records: r.records });
  }
  const amount =
    rule?.unit === "tokens" ? tokens : costs.find((c) => c.currency === rule?.unit)?.amount;
  const crossed =
    rule && amount !== undefined
      ? [80, 100].filter((n) => amount * 100 >= rule.limit * n * (1 - 8 * Number.EPSILON))
      : [];
  return { ids, tokens, records, last, unpriced, costs, crossed, at: Date.now() };
}
const blank = () => ({ include: [], exclude: [], descendants: true });
function current(store: Store, id: string) {
  return section<Envelope>(store, id, "budget", { sent: [] });
}

export function missionBudget(store: Store, threadId: string, change?: Change): MissionBudget {
  const projectId = store.projectOfThread(threadId);
  if (!projectId) throw new Error("Mission introuvable.");
  const threads = store.listThreads().filter((t) => t.projectId === projectId);
  const available = new Set(threads.map((t) => t.id));
  const saved = current(store, threadId);
  const offered = change
    ? change.rule
    : saved.value.projectId === projectId
      ? saved.value.rule
      : undefined;
  if (
    change &&
    offered &&
    [...offered.include, ...offered.exclude].some((id) => !available.has(id))
  )
    throw new Error("Vérifie le périmètre de la mission.");
  const rule = offered
    ? {
        ...offered,
        include: [...new Set(offered.include)].filter((id) => available.has(id) && id !== threadId),
        exclude: [...new Set(offered.exclude)].filter((id) => available.has(id) && id !== threadId),
      }
    : undefined;
  const ids = missionScope(threads, threadId, rule ?? blank());
  const result = totals(store, projectId, ids, rule);
  // An edited limit is a fresh baseline. The UI shows any already crossed levels.
  const revision = change
    ? saved.save({ projectId, rule, sent: result.crossed }, change.expected)
    : saved.revision;
  return { revision, rule, ...result };
}

export function budgetAlerts(store: Store, turn: Thread) {
  const out: Extract<ServerMessage, { type: "missionThreshold" }>[] = [];
  const candidates = store.db
    .prepare(
      `SELECT s.thread_id AS id FROM mission_notes s JOIN threads t ON t.id=s.thread_id
  WHERE s.section='budget' AND t.project_id=? AND json_valid(s.data) AND json_type(s.data,'$.value.rule')='object'`,
    )
    .all(turn.projectId) as { id: string }[];
  if (!candidates.length) return out;
  const threads = store.listThreads().filter((t) => t.projectId === turn.projectId);
  for (const { id } of candidates) {
    const saved = current(store, id);
    const { rule, sent, projectId } = saved.value;
    if (!rule || projectId !== turn.projectId || sent.includes(100)) continue;
    const ids = missionScope(threads, id, rule);
    if (!ids.includes(turn.id)) continue;
    const { crossed } = totals(store, projectId, ids, rule);
    const levels = crossed.filter((n) => !sent.includes(n));
    if (levels.length) {
      saved.save({ projectId, rule, sent: [...sent, ...levels] }, saved.revision);
      out.push({ type: "missionThreshold", threadId: id, unit: rule.unit, levels });
    }
  }
  return out;
}
