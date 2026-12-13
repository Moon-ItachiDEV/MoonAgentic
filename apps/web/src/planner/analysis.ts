import { tr } from "../i18n/text.ts";
import { plannerChain, plannerActive, type PlannerTask, type Thread } from "@moonagentic/protocol";

export function localValue(at: number) {
  const d = new Date(at);
  return new Date(at - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

/** Date.parse silently advances through nonexistent wall times at a daylight saving transition. */
export function missingLocalTime(input: string) {
  const at = Date.parse(input);
  return input !== "" && (!Number.isFinite(at) || localValue(at) !== input);
}

export function dependencies(tasks: readonly PlannerTask[], id: string, after?: string) {
  const map = new Map(tasks.map((t) => [t.id, t]));
  const chain = plannerChain(map, id, after);
  const children = new Map<string, PlannerTask[]>();
  for (const t of tasks)
    if (t.after && t.id !== id) {
      const list = children.get(t.after) ?? [];
      list.push(t);
      children.set(t.after, list);
    }
  const downstream: PlannerTask[] = [];
  const queue = [id],
    visited = new Set(queue);
  for (const parent of queue)
    for (const child of children.get(parent) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      queue.push(child.id);
      downstream.push(child);
    }
  const blocking = chain.parents
    .toReversed()
    .find((t) => t.state !== "done" && !(t.state === "wait" && t.ask === "merge"));
  return { ...chain, downstream, blocking };
}

export interface Slot {
  id: string;
  project: string;
  agent: string;
  at: number;
  min: number;
  max: number;
  blocked?: string;
  /** A worker already running alongside a coordinator does not own its project’s dispatch slot. */
  worker?: string;
  other?: "working" | "queued";
}

/**
 * Each project's queue joins the host pool when its coordinator is free.
 * Reserving a host slot at submission time would block other projects while a
 * request is still behind a busy coordinator. Waiting for permission or quota
 * can delay that coordinator indefinitely but does not occupy a host slot.
 */
function projectWaits(order: Slot[], capacity: number, duration: "min" | "max") {
  const lanes = Array<number>(Math.max(1, capacity)).fill(0);
  const groups = new Map<string, number[]>();
  for (const [index, slot] of order.entries()) {
    const key = slot.worker ? "worker:" + slot.worker : "coordinator:" + slot.project;
    let group = groups.get(key);
    if (!group) groups.set(key, (group = []));
    group.push(index);
  }
  type Start = { ready: number; index: number; group: number[] };
  const ready: Start[] = [];
  // Keep only the head of each project, in reverse order for pop().
  const enqueue = (group: number[], start: number) => {
    const index = group.pop();
    if (index === undefined) return;
    const at = Math.max(start, order[index]!.at);
    let lo = 0,
      hi = ready.length;
    while (lo < hi) {
      const mid = (hi + lo) >>> 1;
      const other = ready[mid]!;
      if (other.ready > at || (other.ready === at && other.index > index)) lo = mid + 1;
      else hi = mid;
    }
    ready.splice(lo, 0, { ready: at, index, group });
  };
  for (const group of groups.values()) enqueue(group.reverse(), 0);
  const starts: { wait: number; local: boolean }[] = [];
  while (ready.length) {
    const { index, ready: available, group } = ready.pop()!;
    const slot = order[index]!;
    const lane = lanes.reduce((a, at, i) => (at < lanes[a]! ? i : a), 0);
    const start = slot.blocked ? available : Math.max(available, lanes[lane]!);
    starts[index] = { wait: start - slot.at, local: available > slot.at };
    // A reply is not a timed event. Until the user acts, successors do not
    // enter the host line, even in the short-duration scenario.
    if (slot.blocked) enqueue(group, Infinity);
    else {
      const finish = start + slot[duration];
      if (Number.isFinite(finish)) lanes[lane] = finish;
      enqueue(group, finish);
    }
  }
  return starts;
}
export function simulateSlots(slots: readonly Slot[], capacity: number) {
  const order = slots.toSorted((a, b) => a.at - b.at);
  const short = projectWaits(order, capacity, "min");
  const long = projectWaits(order, capacity, "max");
  return order.map((slot, i) => {
    const a = short[i]!,
      b = long[i]!;
    const early = Math.min(a.wait, b.wait),
      late = Math.max(a.wait, b.wait);
    const reason =
      slot.blocked ??
      (!Number.isFinite(late)
        ? tr("plannerPrevious")
        : early > 0
          ? a.local && b.local
            ? tr("plannerCoordinatorBusy")
            : tr("plannerSlotsBusy")
          : undefined);
    return { ...slot, early, late, reason };
  });
}
export function projectLoad(
  tasks: readonly PlannerTask[],
  threads: readonly Thread[],
  capacity: number,
  now: number,
  move?: { id: string; at: number },
) {
  const slots: Slot[] = [];
  const history = new Map<string, { min: number; max: number }>();
  const current = new Set<string>();
  for (const task of tasks) {
    if (
      task.startedAt !== undefined &&
      task.endedAt !== undefined &&
      task.endedAt > task.startedAt
    ) {
      const old = history.get(task.projectId);
      const n = task.endedAt - task.startedAt;
      history.set(task.projectId, {
        min: Math.min(old?.min ?? n, n),
        max: Math.max(old?.max ?? n, n),
      });
    }
    if (plannerActive(task)) {
      const active = task.threadId ?? (task.itemId ? task.coordinatorId : undefined);
      if (active) current.add(active);
    }
  }
  const fallback = { min: 60_000, max: 15 * 60_000 };
  const coordinators = new Map<string, string>();
  const quota = new Set<string>();
  for (const t of threads) {
    if (t.archived || t.suspension) continue;
    if (t.kind === "coordinator") coordinators.set(t.projectId, t.agentId);
    if (t.quota?.state === "wait") quota.add(t.agentId);
    if (
      current.has(t.id) ||
      (t.status !== "running" && !t.inLine && !(t.status === "waiting" && t.kind === "coordinator"))
    )
      continue;
    slots.push({
      id: "thread:" + t.id,
      other: t.inLine ? "queued" : "working",
      agent: t.agentId,
      project: t.projectId,
      at: now,
      worker: t.kind === "coordinator" ? undefined : t.id,
      ...(history.get(t.projectId) ?? fallback),
      ...(t.status === "waiting" ? { blocked: tr("plannerHuman") } : {}),
    });
  }
  for (const task of tasks) {
    const active = plannerActive(task);
    if (!active && (task.state !== "next" || task.at === undefined)) continue;
    const agent = task.agentId ?? coordinators.get(task.projectId) ?? tr("coordinator");
    const times = active
      ? [now]
      : task.id === move?.id
        ? [move.at]
        : (task.calendar?.times ?? [task.at!]);
    for (const at of times) {
      slots.push({
        id: task.id,
        project: task.projectId,
        agent,
        at: Math.max(now, at),
        worker: active ? task.threadId : undefined,
        ...(history.get(task.projectId) ?? fallback),
        ...(task.ask
          ? { blocked: tr("plannerHuman") }
          : quota.has(agent)
            ? { blocked: tr("plannerQuota") }
            : {}),
      });
    }
  }
  return simulateSlots(slots, capacity);
}
