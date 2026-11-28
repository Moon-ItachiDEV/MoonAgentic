// The notices of the work MoonAgentic starts by itself: cards of the planner and planned tasks.
import type { PlanTask, Schedule, Thread, Work } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { workNoticesFor } from "@moonagentic/protocol";

const card = (over: Partial<PlanTask> = {}): PlanTask => ({
  id: "c3",
  projectId: "p1",
  number: 3,
  title: "Veille T3 Code",
  status: "todo",
  source: "hermes",
  createdAt: 1,
  updatedAt: 1,
  ...over,
});
const schedule = (over: Partial<Schedule> = {}): Schedule => ({
  id: "s1",
  projectId: "p1",
  title: "Revue du matin",
  text: "Relis les PR",
  agentId: "demo",
  permissionMode: "supervised",
  repeat: "daily",
  at: 1_000,
  nextAt: 1_000,
  enabled: true,
  runs: 0,
  createdAt: 1,
  ...over,
});
const thread = (over: Partial<Thread> = {}): Thread =>
  ({
    id: "t1",
    projectId: "p1",
    title: "Veille T3 Code",
    status: "running",
    ...over,
  }) as Thread;
const work = (over: Partial<Work> = {}): Work => ({
  threads: [],
  plan: [],
  schedules: [],
  ...over,
});

describe("notices of the work started alone", () => {
  it("tells when a card starts after the cards it waited for, not when started by hand", () => {
    const waiting = card({
      after: ["c1", "c2"],
      launch: { agentId: "demo", permissionMode: "full" },
    });
    const started = card({ threadId: "t1", status: "doing" });
    expect(workNoticesFor(work({ plan: [waiting] }), work({ plan: [started] }))).toEqual([
      {
        tag: "plan:c3:start",
        threadId: "t1",
        projectId: "p1",
        title: "Carte lancée",
        body: "#3 · Veille T3 Code",
      },
    ]);
    // « Lancer » pressed by the user: they know.
    expect(workNoticesFor(work({ plan: [card()] }), work({ plan: [started] }))).toEqual([]);
    // A card seen for the first time says nothing.
    expect(workNoticesFor(work(), work({ plan: [started] }))).toEqual([]);
  });

  it("tells once when a card could not start, with the reason, and leads to the planner", () => {
    const failed = card({ after: ["c1"], held: "Pas lancée : Agent introuvable." });
    const notices = workNoticesFor(
      work({ plan: [card({ after: ["c1"] })] }),
      work({ plan: [failed] }),
    );
    expect(notices).toEqual([
      {
        tag: "plan:c3:failed",
        threadId: "",
        path: "/planner",
        projectId: "p1",
        title: "Carte pas lancée",
        body: "#3 · Veille T3 Code : Agent introuvable.",
      },
    ]);
    // The same reason again, or a card that only waits, says nothing.
    expect(
      workNoticesFor(work({ plan: [failed] }), work({ plan: [{ ...failed, updatedAt: 9 }] })),
    ).toEqual([]);
    expect(
      workNoticesFor(
        work({ plan: [card({ after: ["c1"] })] }),
        work({ plan: [card({ after: ["c1"], held: "#1 a échoué : elle attend." })] }),
      ),
    ).toEqual([]);
  });

  it("tells when a planned task starts at its time, not on « Lancer maintenant »", () => {
    const due = schedule();
    const fired = schedule({ runs: 1, lastAt: 1_000, lastThreadId: "t9", nextAt: 87_400_000 });
    expect(workNoticesFor(work({ schedules: [due] }), work({ schedules: [fired] }))).toEqual([
      {
        tag: "schedule:s1:start",
        threadId: "t9",
        projectId: "p1",
        title: "Tâche planifiée lancée",
        body: "Revue du matin",
      },
    ]);
    const byHand = schedule({ runs: 1, lastAt: 500, lastThreadId: "t9", lastBy: "hand" });
    expect(workNoticesFor(work({ schedules: [due] }), work({ schedules: [byHand] }))).toEqual([]);
    // Started by a new release (a run that moves its time later, or not at all) all the same.
    const late = schedule({ runs: 1, lastAt: 1_000, lastThreadId: "t9" });
    expect(workNoticesFor(work({ schedules: [due] }), work({ schedules: [late] }))).toHaveLength(1);
    // A one-time task is spent once it ran.
    const once = schedule({ repeat: "once", at: undefined });
    const ran = { ...once, enabled: false, runs: 1, lastAt: 1_000, lastThreadId: "t9" };
    expect(workNoticesFor(work({ schedules: [once] }), work({ schedules: [ran] }))).toHaveLength(1);
  });

  it("names the card a planned task starts, under the same tag as the card's own start", () => {
    const linked = card({ threadId: "t9", status: "doing" });
    const due = schedule({ repeat: "once", cardId: "c3" });
    const fired = { ...due, enabled: false, runs: 1, lastAt: 1_000, lastThreadId: "t9" };
    expect(
      workNoticesFor(work({ schedules: [due] }), work({ plan: [linked], schedules: [fired] })),
    ).toEqual([
      {
        tag: "plan:c3:start",
        threadId: "t9",
        projectId: "p1",
        title: "Carte lancée",
        body: "#3 · Veille T3 Code",
      },
    ]);
  });

  it("tells when a planned task could not start, once per reason", () => {
    const due = schedule();
    const failed = schedule({ lastAt: 1_000, nextAt: 87_400_000, lastError: "Agent introuvable." });
    expect(workNoticesFor(work({ schedules: [due] }), work({ schedules: [failed] }))).toEqual([
      {
        tag: "schedule:s1:failed",
        threadId: "",
        path: "/planner/planifiees",
        projectId: "p1",
        title: "Tâche planifiée pas lancée",
        body: "Revue du matin : Agent introuvable.",
      },
    ]);
    // The next day, the same reason: already said.
    const again = { ...failed, lastAt: 87_400_000, nextAt: 173_800_000 };
    expect(workNoticesFor(work({ schedules: [failed] }), work({ schedules: [again] }))).toEqual([]);
  });

  it("tells when the thread of a card or a planned task stops on an error, with its first line", () => {
    const linked = card({ threadId: "t1", status: "doing" });
    const error = thread({ status: "error", error: "Quota atteint.\nRéessaie à 14 h." });
    expect(
      workNoticesFor(work({ threads: [thread()] }), work({ threads: [error], plan: [linked] })),
    ).toEqual([
      {
        tag: "t1:failed",
        threadId: "t1",
        projectId: "p1",
        title: "Carte en échec",
        body: "#3 · Veille T3 Code : Quota atteint.",
      },
    ]);
    const ran = schedule({ lastThreadId: "t1" });
    expect(
      workNoticesFor(work({ threads: [thread()] }), work({ threads: [error], schedules: [ran] })),
    ).toMatchObject([
      { title: "Tâche planifiée en échec", body: "Revue du matin : Quota atteint." },
    ]);
    // Still in error: already said. A thread nothing planned: the existing notices are enough.
    expect(
      workNoticesFor(work({ threads: [error] }), work({ threads: [error], plan: [linked] })),
    ).toEqual([]);
    expect(workNoticesFor(work({ threads: [thread()] }), work({ threads: [error] }))).toEqual([]);
  });
});
