import type { Bot, BotRoutine, PlannerTask, Thread } from "@moonagentic/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../i18n/locale.ts";
import {
  categoryOf,
  type Draft,
  dayItems,
  draftAt,
  draftDay,
  draftSays,
  foundDay,
  found,
  matches,
  needsHim,
  plannerItems,
  stacks,
  summary,
  tabItems,
  taskItems,
  todayOrder,
  weekOf,
  weekStart,
} from "./model.ts";

afterEach(() => setLocale({ language: "fr", region: "fr-FR" }));

// Sunday 6 December 2026, 21:24, by the clock of the machine that runs the test.
const at = (day: number, h: number, m = 0) => new Date(2026, 11, 6 + day, h, m).getTime();
const now = at(0, 21, 24);
const task = (id: string, more: Partial<PlannerTask>): PlannerTask => ({
  id,
  text: `Tâche ${id}`,
  projectId: "p1",
  state: "next",
  access: "full",
  createdAt: at(-1, 9),
  ...more,
});
const thread = (id: string, more: Partial<Thread> = {}): Thread =>
  ({
    id,
    projectId: "p1",
    title: id,
    agentId: "demo",
    status: "idle",
    permissionMode: "full",
    createdAt: at(0, 20),
    updatedAt: at(0, 20, 12),
    ...more,
  }) as Thread;
const of = (tasks: PlannerTask[], threads: Thread[] = []) => taskItems(tasks, threads, now);

describe("what the Planner shows", () => {
  it("places each task on its day and hour, a task without a date on none", () => {
    const items = of([
      task("a", { at: at(0, 22) }),
      task("b", { at: at(1, 10) }),
      task("c", { state: "todo", priority: "high" }),
      task("d", { state: "next", after: "a" }),
    ]);
    expect(items.map((x) => [x.key, x.day, x.time ?? null, x.st])).toEqual([
      ["a", 0, "22:00", "next"],
      ["b", 1, "10:00", "next"],
      ["c", null, null, "todo"],
      ["d", 0, null, "next"],
    ]);
    expect(items[3]).toMatchObject({ waitsAfter: true, afterTitle: "Tâche a" });
    expect(dayItems(items, 0).map((x) => x.key)).toEqual(["a", "d"]);
  });

  it("says where a task that left is: sent, with the coordinator, at work, waiting", () => {
    const items = of(
      [
        task("s", { state: "sending", at: at(0, 21), startedAt: at(0, 21) }),
        task("c", { state: "coordinator", at: at(0, 21), startedAt: at(0, 21) }),
        task("w", { state: "work", at: at(0, 20), startedAt: at(0, 20, 30), threadId: "t1" }),
        task("m", {
          state: "wait",
          ask: "merge",
          at: at(0, 14),
          startedAt: at(0, 14),
          threadId: "t2",
        }),
        task("g", {
          state: "done",
          merged: true,
          at: at(0, 9),
          startedAt: at(0, 9),
          threadId: "t3",
        }),
      ],
      [
        thread("t1", { status: "running" }),
        thread("t2", {
          pr: {
            url: "u",
            number: 144,
            state: "open",
            checks: "passed",
            checkedHead: "a".repeat(40),
          },
        }),
        thread("t3", { pr: { url: "u", number: 140, state: "merged", checks: "passed" } }),
      ],
    );
    expect(items.map((x) => [x.key, x.st, x.phase ?? null])).toEqual([
      ["s", "work", "send"],
      ["c", "work", "coordinator"],
      ["w", "work", null],
      ["m", "wait", null],
      ["g", "merged", null],
    ]);
    // Left half an hour after its hour: said on its card. A manual run is never late.
    expect(items[2]?.late).toBe("20:30");
    expect(items[3]?.pr).toEqual({ number: 144, checks: "ok", head: "a".repeat(40) });
    expect(items[4]?.pr).toEqual({ number: 140, checks: "merged" });
    expect(summary(items)).toEqual(["3 au travail", "1 t'attend"]);
    expect(needsHim(items)).toBe(true);
  });

  it("shows a repeated task on each day it comes back", () => {
    const items = of([task("r", { at: at(1, 7), repeat: "weekdays" })]);
    // Monday 7 to Friday 11, not the week-end, then Monday 14 again.
    expect(items.filter((x) => (x.day ?? 0) <= 8).map((x) => x.day)).toEqual([1, 2, 3, 4, 5, 8]);
    expect(items[1]).toMatchObject({ later: true, key: "r@2", time: "07:00" });
    // One line for the whole series in a search.
    expect(found(items).map((x) => x.key)).toEqual(["r"]);
  });

  it("shows the bots' routines: what ran, what failed, what comes next", () => {
    const bot = { id: "pixel", name: "Pixel", color: "rose", shape: "star" } as unknown as Bot;
    const routine: BotRoutine = {
      id: "r1",
      name: "Rangement",
      schedule: "0 22 * * *",
      when: "Tous les jours à 22:00",
      instruction: "Range",
      active: true,
      next: at(0, 22),
      runs: [
        { at: at(-1, 22), summary: "14 captures rangées" },
        { at: at(-2, 22), summary: "Le mini-PC dormait", failed: true },
      ],
    };
    const items = plannerItems({
      tasks: [],
      threads: [],
      bots: [bot, { ...bot, id: "cache", hidden: true }],
      routines: { pixel: [routine], cache: [routine] },
      now,
    });
    expect(items.map((x) => [x.day, x.time, x.st, x.result ?? x.why ?? null])).toEqual([
      [-1, "22:00", "done", "14 captures rangées"],
      [-2, "22:00", "fail", "Le mini-PC dormait"],
      [0, "22:00", "next", null],
    ]);
    expect(items.every((x) => x.botId === "pixel" && categoryOf(x) === "routine")).toBe(true);
    expect(matches(items[0]!, { query: "", kind: "task" }, "Pixel")).toBe(false);
    expect(matches(items[0]!, { query: "pix", kind: "routine" }, "Pixel")).toBe(true);
  });

  it("orders today by what asks for him, piles a project's tasks, and fills the phone's tab", () => {
    const items = of([
      task("done", { state: "done", at: at(0, 9), startedAt: at(0, 9), endedAt: at(0, 9, 4) }),
      task("next", { at: at(0, 22) }),
      task("fail", { state: "fail", at: at(0, 12), startedAt: at(0, 12), why: "test a échoué" }),
      task("wait", { state: "wait", ask: "permission", at: at(0, 17), startedAt: at(0, 17) }),
      task("other", { at: at(0, 23), projectId: "p2" }),
      task("paused", { state: "paused", at: at(0, 23, 30) }),
    ]);
    const today = dayItems(items, 0).sort(todayOrder);
    expect(today.map((x) => x.key)).toEqual(["wait", "fail", "next", "other", "paused", "done"]);
    expect(stacks(today).map((g) => [g.key, g.items.length])).toEqual([
      ["p:p1", 5],
      ["p:p2", 1],
    ]);
    expect(tabItems(items).map((x) => x.key)).toEqual(["wait", "fail", "next", "other"]);
  });

  it("reads the kind of work in the task's words", () => {
    const kind = (title: string) => categoryOf({ title });
    expect([
      kind("Lance les tests"),
      kind("Relis les PR ouvertes"),
      kind("Vérifie les quotas"),
      kind("Sauvegarde la config"),
      kind("Refais l'écran d'accueil"),
      kind("Ouvre la PR de version"),
      kind("Écris à Paul"),
    ]).toEqual(["tests", "revue", "perf", "serveur", "design", "revue", "autre"]);
  });

  it("counts weeks from Monday", () => {
    // Sunday 6: its week started on Monday 30 November.
    expect([weekStart(now), weekStart(now, 1), weekOf(0, now), weekOf(1, now)]).toEqual([
      -6, 1, 0, 1,
    ]);
  });
});

describe("a new task's draft", () => {
  const draft = (more: Partial<Draft>): Draft => ({
    text: "x",
    day: 0,
    undated: false,
    hour: "22:00",
    priority: "medium",
    projectId: "p1",
    access: "full",
    ...more,
  });

  it("slides an hour already past to tomorrow", () => {
    expect(draftDay(draft({ hour: "22:00" }), now)).toBe(0);
    expect(draftDay(draft({ hour: "09:00" }), now)).toBe(1);
    expect(draftAt(draft({ hour: "09:00" }), now)).toBe(at(1, 9));
    expect(draftAt(draft({ day: 3, hour: "14:30" }), now)).toBe(at(3, 14, 30));
  });

  it("names the day of a found task in the language of the interface", () => {
    const days = () => [null, -1, 0, 1, 5].map((day) => foundDay(day, now));
    expect(days()).toEqual(["à faire", "hier", "", "demain", "ven. 11"]);
    setLocale({ language: "en", region: "en-US" });
    expect(days()).toEqual(["to do", "yesterday", "", "tomorrow", "Fri 11"]);
  });

  it("says when it leaves, in his words", () => {
    expect(draftSays(draft({}), now)).toBe("ce soir à 22:00");
    expect(draftSays(draft({ hour: "09:00" }), now)).toBe("demain matin à 09:00");
    expect(draftSays(draft({ day: 3, hour: "14:00" }), now)).toBe("mercredi 9 à 14:00");
    expect(draftSays(draft({ repeat: "daily" }), now)).toBe("tous les jours à 22:00");
    expect(draftSays(draft({ repeat: "weekly", hour: "09:00" }), now)).toBe("chaque lundi à 09:00");
    expect(draftSays(draft({ after: "a" }), now, "Lire les quotas")).toBe(
      "juste après « Lire les quotas »",
    );
  });
});
