import type { PlannerTask, ServerMessage, Thread } from "@moonagentic/protocol";

export type TrayData = {
  moon: "activity";
  pending: number;
  working: number;
  active: boolean;
  decision?: string;
  work?: string;
  next?: number;
};

type Row = Pick<Thread, "id" | "status" | "projectId" | "archived" | "updatedAt">;
/** Keep only the live subset. No timer, polling, renderer or extra query per
 * streamed token. Group related broadcasts of one transition in a microtask. */
export class DesktopActivity {
  private live = new Map<string, Row>();
  private next?: number;
  private queued = false;
  private closed = false;
  private last = "";
  private locked: (p: string) => boolean;
  private send: (data: TrayData) => void;
  private pending: () => { threadId: string; itemId: string; at: number }[];
  constructor(
    locked: (p: string) => boolean,
    pending: () => { threadId: string; itemId: string; at: number }[],
    send: (data: TrayData) => void,
  ) {
    this.locked = locked;
    this.send = send;
    this.pending = pending;
  }
  private put(t: Row) {
    if (t.archived || (t.status !== "waiting" && t.status !== "running"))
      return this.live.delete(t.id);
    const known = this.live.get(t.id);
    if (known && known.status === t.status && known.projectId === t.projectId) return false;
    this.live.set(t.id, {
      id: t.id,
      status: t.status,
      projectId: t.projectId,
      updatedAt: t.updatedAt,
    });
    return true;
  }
  private plan(tasks: PlannerTask[]) {
    this.next = undefined;
    for (const t of tasks)
      if (
        t.at &&
        t.state === "next" &&
        !this.locked(t.projectId) &&
        (!this.next || t.at < this.next)
      )
        this.next = t.at;
  }
  reset(threads: Row[], tasks: PlannerTask[]) {
    this.live.clear();
    for (const thread of threads) this.put(thread);
    this.plan(tasks);
    this.changed();
  }
  update(m: ServerMessage) {
    switch (m.type) {
      case "thread":
        if (!this.put(m.thread)) return;
        break;
      case "threadRemoved":
        if (!this.live.delete(m.threadId)) return;
        break;
      case "projectRemoved":
        for (const [id, t] of this.live) if (t.projectId === m.projectId) this.live.delete(id);
        break;
      case "planner":
        this.plan(m.tasks);
        break;
      case "requests":
      case "questions":
        break;
      default:
        return;
    }
    this.changed();
  }
  private changed() {
    if (this.queued || this.closed) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (this.closed) return;
      const data = this.snapshot();
      const key = JSON.stringify(data);
      if (key === this.last) return;
      this.last = key;
      this.send(data);
    });
  }
  snapshot(): TrayData {
    const open = new Set<string>();
    let working = 0,
      active = false,
      work: string | undefined;
    const waiting: Row[] = [];
    for (const t of this.live.values()) {
      if (t.status === "running") active = true;
      if (this.locked(t.projectId)) continue;
      if (t.status === "running") {
        work ??= t.id;
        working++;
      } else waiting.push(t);
    }
    const seen = new Set<string>();
    const detailed = new Set<string>();
    let decision: string | undefined;
    for (const entry of this.pending().sort((a, b) => a.at - b.at)) {
      const t = this.live.get(entry.threadId);
      if (!t || t.status !== "waiting" || this.locked(t.projectId)) continue;
      const id = JSON.stringify([entry.threadId, entry.itemId]);
      if (seen.has(id)) continue;
      seen.add(id);
      detailed.add(t.id);
      open.add(id);
      decision ??= t.id;
    }
    for (const t of waiting.sort((a, b) => a.updatedAt - b.updatedAt)) {
      if (detailed.has(t.id)) continue;
      open.add(JSON.stringify([t.id]));
      decision ??= t.id;
    }
    return {
      moon: "activity",
      working,
      active,
      pending: open.size,
      ...(decision ? { decision } : {}),
      ...(work ? { work } : {}),
      ...(this.next ? { next: this.next } : {}),
    };
  }
  close() {
    this.closed = true;
    this.live.clear();
  }
}
