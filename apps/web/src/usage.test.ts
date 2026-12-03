import type { UsageRow } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import {
  changeText,
  costText,
  daysAsked,
  localDay,
  monthSpan,
  monthUsage,
  slices,
  tokensText,
  topThreads,
} from "./usage.ts";

// 12 December 2026, noon here.
const NOW = new Date(2026, 11, 12, 12).getTime();
const span = monthSpan(NOW);
const row = (day: number, over: Partial<UsageRow> = {}): UsageRow => ({
  day,
  projectId: "p1",
  threadId: "t1",
  agentId: "claude",
  model: "opus",
  turns: 1,
  tokens: 1000,
  input: 800,
  output: 200,
  cached: 0,
  ...over,
});

describe("the month a page shows", () => {
  it("runs from the 1st to the 31st of December, after November", () => {
    expect(span.today - span.start).toBe(11);
    expect(span.end - span.start).toBe(30);
    expect(span.prevEnd - span.prevStart).toBe(29);
    expect(span.today).toBe(localDay(NOW));
    expect(daysAsked(span)).toBe(30 + 12);
  });
});

describe("the month's use", () => {
  const before = new Date(2026, 9, 20, 12).getTime();

  it("adds this month's days, and compares with the same days of the month before", () => {
    const rows = [
      row(span.start, { tokens: 3000, turns: 2 }),
      row(span.today, { tokens: 1000, threadId: "t2" }),
      row(span.prevStart + 3, { tokens: 2000 }),
      // Past the 12th of November: not compared with.
      row(span.prevStart + 20, { tokens: 9000 }),
    ];
    const use = monthUsage(rows, span, before);
    expect(use.tokens).toBe(4000);
    expect(use.turns).toBe(3);
    expect(use.threads).toBe(2);
    expect(use.daily[0]).toBe(3000);
    expect(use.daily).toHaveLength(12);
    expect(use.change).toBe(1);
    // 4 000 in 12 days, 31 days in the month.
    expect(use.forecast).toBe(Math.round((4000 / 12) * 31));
  });

  it("compares with no month that was not counted from its start", () => {
    const counting = new Date(2026, 10, 25, 12).getTime();
    const use = monthUsage([row(span.start), row(span.prevEnd)], span, counting);
    expect(use.change).toBeUndefined();
  });

  it("starts at the day counting began, and forecasts only after three days", () => {
    const counting = new Date(2026, 11, 11, 9).getTime();
    const use = monthUsage([row(span.today)], span, counting);
    expect(use.from).toBe(span.today - 1);
    expect(use.forecast).toBeUndefined();
  });

  it("omits the forecast on the last day of the month", () => {
    const lastDay = new Date(2026, 11, 31, 12).getTime();
    const endSpan = monthSpan(lastDay);
    const use = monthUsage([row(endSpan.start), row(endSpan.today)], endSpan, before);
    expect(use.forecast).toBeUndefined();
  });

  it("keeps to one project or model when asked", () => {
    const rows = [row(span.start), row(span.start, { projectId: "p2", tokens: 5000 })];
    expect(monthUsage(rows, span, before, { by: "projects", key: "p2" }).tokens).toBe(5000);
  });
});

describe("where it went", () => {
  it("groups by project or model, the most first, with shares and changes", () => {
    const rows = [
      row(span.start, { tokens: 3000 }),
      row(span.start, { projectId: "p2", model: "fable", tokens: 1000 }),
      row(span.prevStart, { tokens: 1500 }),
    ];
    const before = new Date(2026, 9, 1).getTime();
    const projects = slices(rows, span, before, "projects");
    expect(projects.map((s) => [s.key, s.tokens, s.share])).toEqual([
      ["p1", 3000, 0.75],
      ["p2", 1000, 0.25],
    ]);
    expect(projects[0]!.change).toBe(1);
    expect(projects[1]!.change).toBeUndefined();
    expect(slices(rows, span, before, "models").map((s) => s.key)).toEqual([
      "claude\u0000opus",
      "claude\u0000fable",
    ]);
  });

  it("lists the threads that used the most, costs added up", () => {
    const rows = [
      row(span.start, { threadId: "a", tokens: 10, cost: { USD: 0.5 } }),
      row(span.today, { threadId: "a", tokens: 10, cost: { USD: 0.25 } }),
      row(span.start, { threadId: "b", tokens: 50 }),
      row(span.prevStart, { threadId: "c", tokens: 999 }),
    ];
    expect(topThreads(rows, span).map((t) => [t.threadId, t.tokens, t.cost])).toEqual([
      ["b", 50, {}],
      ["a", 20, { USD: 0.75 }],
    ]);
    const mixed = [
      row(span.start, { threadId: "m", model: "fable", tokens: 10 }),
      row(span.today, { threadId: "m", model: "opus", tokens: 30 }),
    ];
    expect(topThreads(mixed, span)[0]!.models).toEqual(["claude\u0000opus", "claude\u0000fable"]);
  });
});

describe("how figures read", () => {
  it("writes tokens, costs and changes in French", () => {
    expect(tokensText(950)).toBe("950");
    expect(tokensText(999.6)).toBe("1 k");
    expect(tokensText(8_140)).toBe("8,1 k");
    expect(tokensText(812_400)).toBe("812 k");
    expect(tokensText(999_500)).toBe("1 M");
    expect(tokensText(48_210_000)).toBe("48,2 M");
    expect(tokensText(999_500_000)).toBe("1 Md");
    expect(costText({ USD: 12.4 })).toMatch(/^12,40\s\$$/);
    expect(costText({})).toBeUndefined();
    expect(changeText(0.234)).toBe("↑23 %");
    expect(changeText(-0.07)).toBe("↓7 %");
  });
});
