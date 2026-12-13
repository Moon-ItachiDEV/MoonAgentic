import { describe, expect, it } from "vitest";
import {
  type PlannerTask,
  type Thread,
  dependencyProblem,
  nextRepeat,
  plannerCalendar,
} from "@moonagentic/protocol";
import { dependencies, simulateSlots, projectLoad } from "./analysis.ts";
import { plannerItems, clock, dayOf, SPAN_DAYS } from "./model.ts";

const base: PlannerTask = {
  id: "base",
  text: "Tâche",
  createdAt: 0,
  projectId: "projet",
  access: "ask",
  state: "next",
};

describe("planner previews", () => {
  it("finds distant prerequisites and cycles throughout 20 graphs", () => {
    for (const n of [
      2, 3, 4, 5, 8, 10, 12, 16, 20, 30, 40, 50, 51, 60, 75, 90, 100, 150, 175, 200,
    ]) {
      const tasks = Array.from({ length: n }, (_, i): PlannerTask => ({
        ...base,
        id: String(i),
        ...(i ? { after: String(i - 1) } : { state: "wait", ask: "permission" }),
      }));
      const byId = new Map(tasks.map((t) => [t.id, t]));
      const last = String(n - 1);
      const preview = dependencies(tasks, last, tasks[n - 1]!.after);
      expect(preview.blocking?.id).toBe("0");
      expect(dependencies(tasks, "0").downstream.length).toBe(n - 1);
      expect(dependencyProblem(byId, "0", last)).toMatch(/attendre/);
      expect(dependencies(tasks, "0", last).cycle).toBe(true);
      expect(dependencyProblem(byId, last, "0")).toBeUndefined();
    }
  });
  it("matches the host calendar on all 36 local days in 135 time zone and DST scenarios", () => {
    const before = process.env.TZ;
    try {
      for (const [host, phone] of [
        ["Europe/Paris", "Europe/Paris"],
        ["Europe/Paris", "America/New_York"],
        ["Europe/Paris", "Asia/Tokyo"],
        ["UTC", "Asia/Kathmandu"],
        ["America/Los_Angeles", "Asia/Tokyo"],
      ] as const)
        for (const day of ["2027-03-08", "2027-06-07", "2027-10-25"])
          for (const hour of ["09:00", "18:00", "02:30"])
            for (const repeat of ["daily", "weekly", "weekdays"] as const) {
              process.env.TZ = host;
              const at = +new Date(day + "T" + hour + ":00");
              const now = at - 1000;
              const tasks = plannerCalendar([{ ...base, repeat, at }], now);
              expect(tasks[0]!.calendar!.times.length).toBeGreaterThanOrEqual(5);
              const expected = [at];
              for (let i = 0; i < 40; i++) {
                const last = expected.at(-1)!;
                expected.push(nextRepeat(last, repeat, last));
              }
              process.env.TZ = phone;
              const items = plannerItems({ tasks, now, threads: [], bots: [], routines: {} });
              expect(items.map((i) => [i.day, i.time])).toEqual(
                expected
                  .map((value) => [dayOf(value, now), clock(value)] as const)
                  .filter(([offset]) => offset >= 0 && offset <= SPAN_DAYS),
              );
              expect(items.some((i) => i.estimated)).toBe(false);
            }
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
  it("does not give a deadline to a queued task behind a human decision", () => {
    const base = { agent: "A", project: "P", at: 0, min: 1, max: 4 };
    const rows = simulateSlots(
      [
        { ...base, id: "review", blocked: "approval" },
        { ...base, id: "dependent", at: 1 },
        { ...base, id: "free", project: "Q", at: 2 },
      ],
      2,
    );
    expect(rows[1]!.late).toBe(Infinity);
    expect(rows[2]!.late).toBe(0);
  });
  it("uses free host slots while one coordinator has a backlog", () => {
    const slot = { agent: "A", project: "P", at: 0, min: 5, max: 10 };
    const input = [
      { ...slot, id: "first" },
      { ...slot, id: "second" },
      { ...slot, id: "ready", project: "Q" },
      { ...slot, id: "another", project: "R", at: 1 },
    ];
    const rows = simulateSlots(input, 2);
    expect(rows.map((r) => [r.early, r.late])).toEqual([
      [0, 0],
      [5, 10],
      [0, 0],
      [4, 9],
    ]);
    expect(rows[1]!.reason).toMatch(/Coordinateur/);
    expect(rows[2]!.reason).toBeUndefined();
    expect(rows[3]!.reason).toMatch(/hôte/);
    const blocked = simulateSlots([{ ...input[0]!, blocked: "review" }, ...input.slice(1)], 1);
    expect(blocked[1]!.late).toBe(Infinity);
    expect(blocked[2]!.late).toBe(0);
    expect(blocked[3]!.late).toBe(9);
  });

  it("accounts for background work only once, comparing two schedules without writes", () => {
    const t: Thread = {
      id: "worker",
      agentId: "demo",
      projectId: "unrelated",
      status: "running",
      permissionMode: "full",
      title: "Autre",
      createdAt: 1,
      updatedAt: 2,
    };
    const plan = [{ ...base, at: 1 }];
    const snapshot = structuredClone(plan);
    const row = (changes: Partial<Thread>) =>
      projectLoad(plan, [{ ...t, ...changes }], 1, 0).find((s) => s.id === "base")!;
    expect(row({})).toMatchObject({ early: 59999, late: 899999 });
    expect(row({ archived: true })).toMatchObject({ late: 0 });
    expect(row({ status: "waiting" })).toMatchObject({ late: 0 });
    const proposed = projectLoad(plan, [t], 1, 0, { id: "base", at: 1_000_000 });
    expect(proposed.find((s) => s.id === "base")!.late).toBe(0);
    const current: PlannerTask = {
      ...base,
      id: "active",
      state: "work",
      threadId: t.id,
      startedAt: 0,
    };
    expect(projectLoad([current, ...plan], [t], 1, 0)).toHaveLength(2);
    expect(plan).toEqual(snapshot);
  });

  it("matches an independent tick-by-tick queue across 30 histories with shared capacity", () => {
    for (let history = 1; history <= 30; history++) {
      const capacity = 1 + (history % 4);
      const input = Array.from({ length: 25 }, (_, i) => {
        const duration = ((history * 7 + i * 19) % 9) + 1;
        return {
          id: "t" + i,
          project: "p" + ((i * i + history * i) % 7),
          agent: "agent" + (i % 3),
          at: Math.floor(i / 4) * 3,
          min: duration,
          max: duration,
        };
      });
      const expected: number[] = [];
      const active: { project: string; until: number }[] = [];
      const pending: { i: number; ready: number }[] = [];
      for (let tick = 0; tick <= 250; tick++) {
        for (let j = active.length - 1; j >= 0; j--)
          if (active[j]!.until <= tick) active.splice(j, 1);
        for (const [i, slot] of input.entries()) {
          if (
            slot.at > tick ||
            expected[i] !== undefined ||
            active.some((a) => a.project === slot.project) ||
            pending.some((p) => input[p.i]!.project === slot.project)
          )
            continue;
          pending.push({ i, ready: tick });
        }
        while (pending.length && active.length < capacity) {
          const { i } = pending.shift()!;
          const slot = input[i]!;
          active.push({ project: slot.project, until: tick + slot.min });
          expected[i] = tick - slot.at;
        }
      }
      const result = simulateSlots(input, capacity);
      expect(result.map((r) => r.early)).toEqual(expected);
      expect(result.map((r) => r.late)).toEqual(expected);
      expect(result.map((r) => !!r.reason)).toEqual(expected.map((wait) => wait > 0));
    }
  });

  it("agrees with a single FIFO server under 30 loads without moving real work", () => {
    for (let n = 1; n <= 30; n++) {
      const input = Array.from({ length: 15 }, (_, i) => ({
        id: String(i),
        agent: "demo",
        project: "p",
        at: Math.floor(i / 3) * n,
        min: 3 + (n % 5),
        max: 3 + (n % 5),
      }));
      const copy = structuredClone(input);
      let until = 0;
      for (const [i, s] of simulateSlots(input, 1).entries()) {
        const start = Math.max(s.at, until);
        until = start + s.min;
        expect(s.early).toBe(start - s.at);
        expect(s.late).toBe(s.early);
        if (i % 3) expect(s.reason).toBeTruthy();
      }
      expect(input).toEqual(copy);
    }
  });
});
