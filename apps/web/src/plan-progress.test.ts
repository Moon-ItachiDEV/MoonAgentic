import { describe, expect, it } from "vitest";
import { duration, planDuration, planProgress } from "./plan-progress.ts";

describe("plan progress and duration", () => {
  it("counts completed steps, detects completion, computes span, and formats French durations", () => {
    const steps = [
      { content: "Lire", status: "completed" as const },
      { content: "Modifier", status: "in_progress" as const },
      { content: "Tester", status: "pending" as const },
    ];
    expect(planProgress(steps)).toEqual({ done: 1, total: 3, over: false });
    expect([planProgress([steps[0]!]).over, planProgress([]).over]).toEqual([true, false]);

    const timed = [
      { content: "A", status: "completed" as const, startedAt: 1000, endedAt: 2300 },
      { content: "B", status: "in_progress" as const, startedAt: 2300 },
    ];
    expect([planDuration(timed), planDuration(timed, 5000)]).toEqual([1300, 4000]);
    expect(planDuration([{ content: "A", status: "pending" }], 5000)).toBeUndefined();

    const vals = [20, 1300, 42_000, 185_000, 3_720_000].map(duration);
    expect(vals).toEqual(["< 0,1 s", "1,3 s", "42 s", "3 min 05 s", "1 h 02 min"]);
  });
});
