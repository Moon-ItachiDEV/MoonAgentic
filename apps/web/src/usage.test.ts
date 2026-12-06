import type { UsageRow } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as U from "./usage.ts";

const NOW = new Date(2026, 11, 12, 12).getTime();
const span = U.monthSpan(NOW);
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

describe("usage calculations and formatting", () => {
  it("computes monthSpan, monthUsage, slices, topThreads, and French formatters", () => {
    const before = new Date(2026, 9, 20, 12).getTime();
    expect([span.today - span.start, span.end - span.start, span.prevEnd - span.prevStart]).toEqual(
      [11, 30, 29],
    );
    expect([span.today, U.daysAsked(span)]).toEqual([U.localDay(NOW), 42]);
    const use = U.monthUsage(
      [
        row(span.start, { tokens: 3000, turns: 2 }),
        row(span.today, { tokens: 1000, threadId: "t2" }),
        row(span.prevStart + 3, { tokens: 2000 }),
        row(span.prevStart + 20, { tokens: 9000 }),
      ],
      span,
      before,
    );
    expect(use).toMatchObject({
      tokens: 4000,
      turns: 3,
      threads: 2,
      change: 1,
      forecast: Math.round((4000 / 12) * 31),
    });
    expect([use.daily[0], use.daily.length]).toEqual([3000, 12]);
    const recent = U.monthUsage([row(span.today)], span, new Date(2026, 11, 11, 9).getTime());
    const endSpan = U.monthSpan(new Date(2026, 11, 31, 12).getTime());
    const partial = U.monthUsage(
      [row(span.start), row(span.prevEnd)],
      span,
      new Date(2026, 10, 25, 12).getTime(),
    );
    expect([partial.change, recent.from, recent.forecast]).toEqual([
      undefined,
      span.today - 1,
      undefined,
    ]);
    expect(
      U.monthUsage([row(endSpan.start), row(endSpan.today)], endSpan, before).forecast,
    ).toBeUndefined();
    const pair = [row(span.start), row(span.start, { projectId: "p2", tokens: 5000 })];
    expect(U.monthUsage(pair, span, before, { by: "projects", key: "p2" }).tokens).toBe(5000);

    const sRows = [
      row(span.start, { tokens: 3000 }),
      row(span.start, { projectId: "p2", model: "fable", tokens: 1000 }),
      row(span.prevStart, { tokens: 1500 }),
    ];
    const startAt = new Date(2026, 9, 1).getTime();
    const pSlices = U.slices(sRows, span, startAt, "projects").map((s) => [
      s.key,
      s.tokens,
      s.share,
      s.change,
    ]);
    expect(pSlices).toEqual([
      ["p1", 3000, 0.75, 1],
      ["p2", 1000, 0.25, undefined],
    ]);
    expect(U.slices(sRows, span, startAt, "models").map((s) => s.key)).toEqual([
      "claude\u0000opus",
      "claude\u0000fable",
    ]);

    const tRows = [
      row(span.start, { threadId: "a", tokens: 10, cost: { USD: 0.5 } }),
      row(span.today, { threadId: "a", tokens: 10, cost: { USD: 0.25 } }),
      row(span.start, { threadId: "b", tokens: 50 }),
      row(span.prevStart, { threadId: "c", tokens: 999 }),
    ];
    expect(U.topThreads(tRows, span).map((t) => [t.threadId, t.tokens, t.cost])).toEqual([
      ["b", 50, {}],
      ["a", 20, { USD: 0.75 }],
    ]);
    const mixed = [
      row(span.start, { threadId: "m", model: "fable", tokens: 10 }),
      row(span.today, { threadId: "m", model: "opus", tokens: 30 }),
    ];
    expect(U.topThreads(mixed, span)[0]!.models).toEqual(["claude\u0000opus", "claude\u0000fable"]);

    const nums = [950, 999.6, 8_140, 812_400, 999_500, 48_210_000, 999_500_000];
    expect(nums.map(U.tokensText)).toEqual([
      "950",
      "1 k",
      "8,1 k",
      "812 k",
      "1 M",
      "48,2 M",
      "1 Md",
    ]);
    expect(U.costText({ USD: 12.4 })).toMatch(/^12,40\s\$$/);
    expect([U.costText({}), U.changeText(0.234), U.changeText(-0.07)]).toEqual([
      undefined,
      "↑23 %",
      "↓7 %",
    ]);
  });
});
