import { greenToMerge } from "@moonagentic/protocol";
import { viewUpdates } from "./frame.ts";
import type { State } from "./state.ts";

export type DecisionState = Pick<State, "threads" | "projects" | "requests" | "questions" | "bots">;
type Kind = "waiting" | "request" | "question" | "failed" | "pr";
interface Decision {
  key: string;
  kind: Kind;
  threadId: string;
  itemId?: string;
  at: number;
  stamp: number;
  subjectHash?: number;
  optionsHash?: number;
  titleHash?: number;
}
type Change =
  | "decisionNew"
  | "decisionBack"
  | "decisionUpdate"
  | "decisionRenamed"
  | "decisionPrompt"
  | "decisionChoices"
  | "decisionError"
  | "decisionPrChange"
  | "decisionPastError"
  | "decisionClosed";
export interface DecisionRow extends Decision {
  active: boolean;
  unread: number;
  changes: Change[];
}
const hash = (text: string) => {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h;
};
export function visibleDecisions(state: DecisionState, muted: (id: string) => boolean) {
  const allowedProjects = new Set(
    state.projects.filter((p) => !p.locked && !p.archived).map((p) => p.id),
  );
  const bots = new Set(state.bots.filter((bot) => bot.notify).map((bot) => bot.id));
  const waiting = new Map<string, Decision[]>();
  for (const [kind, items] of [
    ["request", state.requests],
    ["question", state.questions],
  ] as const)
    for (const item of items) {
      const list = waiting.get(item.threadId) ?? [];
      // Timestamps and wire property order are not decision changes.
      const subjectHash = hash(
        "title" in item ? item.title : JSON.stringify(item.questions.map((q) => q.question)),
      );
      const optionsHash = hash(
        JSON.stringify(
          "options" in item
            ? item.options.map((o) => [o.optionId, o.kind, o.name, o.scope])
            : item.questions.map((q) => [q.options, !!q.multi, q.descriptions, q.previews]),
        ),
      );
      list.push({
        threadId: item.threadId,
        itemId: item.itemId,
        kind,
        at: item.at,
        key: JSON.stringify([item.threadId, item.itemId]),
        subjectHash,
        optionsHash,
        stamp: hash(JSON.stringify([kind, subjectHash, optionsHash])),
      });
      waiting.set(item.threadId, list);
    }
  const visible = new Set<string>();
  const active = new Map<string, Decision>();
  const mute = new Map<string, boolean>();
  const allow = (id: string) => {
    if (!mute.has(id)) mute.set(id, muted(id));
    return !mute.get(id);
  };
  for (const t of state.threads) {
    if (
      t.archived ||
      !allowedProjects.has(t.projectId) ||
      (t.bot ? !bots.has(t.bot) : !allow(t.projectId))
    )
      continue;
    visible.add(t.id);
    const basic = (kind: Kind, changes: string) => {
      const key = JSON.stringify([t.id, kind, kind === "pr" ? t.pr?.number : null]);
      active.set(key, {
        key,
        kind,
        threadId: t.id,
        at: t.updatedAt,
        titleHash: hash(t.title),
        stamp: hash(t.title + " " + changes),
      });
    };
    const rows = waiting.get(t.id);
    if (t.status === "waiting") {
      if (rows?.length)
        for (const row of rows) {
          const existing = active.get(row.key);
          if (!existing || row.at >= existing.at)
            active.set(row.key, {
              ...row,
              titleHash: hash(t.title),
              stamp: hash(t.title + " " + row.stamp),
            });
        }
      else basic("waiting", "");
    }
    if (t.status === "error") basic("failed", t.error ?? "");
    if (greenToMerge(t.pr)) basic("pr", JSON.stringify(t.pr));
  }
  return { visible, active };
}

/** This session only. No prompts, error content, raw choices or titles in history.
 * A snapshot is authoritative even when a queued notification arrives late. */
export function reconcile(
  previous: DecisionRow[],
  snapshot: ReturnType<typeof visibleDecisions>,
  now = Date.now(),
) {
  const { active, visible } = snapshot;
  const prior = new Map(previous.map((row) => [row.key, row]));
  const specific = new Set<string>();
  const next: DecisionRow[] = [];
  for (const current of active.values()) {
    if (current.itemId) specific.add(current.threadId);
    const old = prior.get(current.key);
    if (old?.active && old.stamp === current.stamp) {
      next.push(old);
      continue;
    }
    const change: Change = !old
      ? "decisionNew"
      : !old.active
        ? "decisionBack"
        : old.optionsHash !== current.optionsHash
          ? "decisionChoices"
          : old.subjectHash !== current.subjectHash
            ? "decisionPrompt"
            : old.titleHash !== current.titleHash
              ? "decisionRenamed"
              : current.kind === "failed"
                ? "decisionError"
                : current.kind === "pr"
                  ? "decisionPrChange"
                  : "decisionUpdate";
    next.push({
      ...current,
      active: true,
      at: old ? now : current.at || now,
      unread: (old?.unread ?? 0) + 1,
      changes: [...(old?.changes ?? []).slice(-3), change],
    });
  }
  const history: DecisionRow[] = [];
  for (const old of previous) {
    if (
      !visible.has(old.threadId) ||
      active.has(old.key) ||
      (old.kind === "waiting" && specific.has(old.threadId))
    )
      continue;
    if (!old.active) {
      history.push(old);
      continue;
    }
    history.push({
      ...old,
      at: now,
      active: false,
      unread: old.unread + 1,
      changes: [
        ...old.changes.slice(-3),
        old.kind === "failed" ? "decisionPastError" : "decisionClosed",
      ],
    });
  }
  return [...next, ...history.sort((a, b) => b.at - a.at).slice(0, 200)].sort(
    (a, b) =>
      Number(b.active) - Number(a.active) ||
      Number(b.kind === "failed") - Number(a.kind === "failed") ||
      b.at - a.at,
  );
}

export function createInbox() {
  let rows: DecisionRow[] = [];
  let previous: DecisionState | undefined;
  let detailed = new Set<string>();
  const listeners = new Set<() => void>();
  const render = viewUpdates(() => {
    for (const listener of listeners) listener();
  });
  const publish = (next: DecisionRow[], burst = false) => {
    if (next.length === rows.length && next.every((v, i) => rows[i] === v)) return;
    rows = next;
    if (listeners.size) render(burst ? "burst" : "now");
  };
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => rows,
    clear: () => {
      previous = undefined;
      detailed.clear();
      publish([]);
    },
    update(state: DecisionState, muted: (p: string) => boolean, force = false) {
      if (
        !force &&
        previous &&
        previous.threads === state.threads &&
        previous.projects === state.projects &&
        previous.bots === state.bots &&
        previous.requests === state.requests &&
        previous.questions === state.questions
      )
        return;
      previous = state;
      const snapshot = visibleDecisions(state, muted);
      const waiting = new Set<string>();
      // The detail and thread status travel separately. A gap after the item
      // disappears is not a second decision while the same wait is ending.
      for (const row of snapshot.active.values()) {
        if (row.itemId) {
          waiting.add(row.threadId);
          continue;
        }
        if (row.kind === "waiting" && detailed.has(row.threadId)) {
          waiting.add(row.threadId);
          snapshot.active.delete(row.key);
        }
      }
      detailed = waiting;
      publish(reconcile(rows, snapshot), !force);
    },
    read(key?: string) {
      publish(
        rows.map((r) =>
          (!key || r.key === key) && r.unread ? { ...r, unread: 0, changes: [] } : r,
        ),
      );
    },
    forgetRead() {
      publish(rows.filter((r) => r.active || r.unread));
    },
  };
}
export const inbox = createInbox();
