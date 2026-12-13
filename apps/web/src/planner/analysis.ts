import { plannerChain, plannerActive, type PlannerTask, type Thread } from "@moonagentic/protocol";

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
}

/** Lower and upper projections under the same arrival order. Within a project
 * each dispatch uses its coordinator. New dispatches also share the host pool. */
export function simulateSlots(slots: readonly Slot[], capacity: number) {
  const pool = Array.from({ length: Math.max(1, capacity) }, () => [0, 0]);
  const byProject = new Map<string, number[]>();
  const reservations = new Map<number, number>();
  const pairs = new Map<string, number>();
  return slots
    .toSorted((a, b) => a.at - b.at)
    .map((slot) => {
      const count = reservations.get(slot.at) ?? 0;
      const pair = JSON.stringify([slot.project, slot.at]);
      const clash = pairs.get(pair) ?? 0;
      reservations.set(slot.at, count + 1);
      pairs.set(pair, clash + 1);
      const local = byProject.get(slot.project) ?? [0, 0];
      const waits = [slot.min, slot.max].map((duration, i) => {
        if (!Number.isFinite(local[i]!)) return Infinity;
        const lane = pool.reduce((a, b) => (a[i]! <= b[i]! ? a : b));
        const start = Math.max(slot.at, local[i]!, lane[i]!);
        // Do not turn a pending human decision or a quota into a timed job.
        // Its pessimistic bound is unbounded, including for blocked successors.
        lane[i] = local[i] = slot.blocked ? (i ? Infinity : start) : start + duration;
        return start - slot.at;
      });
      byProject.set(slot.project, local);
      return {
        ...slot,
        reason:
          slot.blocked ??
          (local[1] === Infinity
            ? "Un départ précédent reste à confirmer"
            : clash
              ? "Coordinateur déjà sollicité"
              : count >= pool.length || waits[0]! > 0
                ? "Capacité de l’hôte dépassée"
                : undefined),
        early: waits[0]!,
        late: Math.max(waits[0]!, waits[1]!),
      };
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
  const history = new Map<string, number[]>();
  for (const t of tasks)
    if (t.startedAt && t.endedAt && t.endedAt > t.startedAt) {
      const durations = history.get(t.projectId) ?? [];
      durations.push(t.endedAt - t.startedAt);
      history.set(t.projectId, durations);
    }
  for (const task of tasks) {
    const active = plannerActive(task);
    if (!active && (task.state !== "next" || task.at === undefined)) continue;
    const agent =
      task.agentId ??
      threads.find((t) => t.projectId === task.projectId && t.kind === "coordinator")?.agentId ??
      "Coordinateur";
    const old = history.get(task.projectId);
    const quota = threads.find((t) => t.agentId === agent && t.quota?.state === "wait");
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
        min: old?.length ? Math.min(...old) : 60_000,
        max: old?.length ? Math.max(...old) : 15 * 60_000,
        ...(task.ask
          ? { blocked: "Réponse humaine attendue" }
          : quota
            ? { blocked: "Quota en attente sur un fil de cet agent" }
            : {}),
      });
    }
  }
  return simulateSlots(slots, capacity);
}
