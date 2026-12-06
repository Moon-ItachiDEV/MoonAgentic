// Réglages › Utilisation: what each turn used, as its agent counted it, kept and read back by
// day, thread and model; a locked project's turns stay out.
import { describe, expect, it } from "vitest";
import { turnUsage } from "../src/session.ts";
import { Store } from "../src/store.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const store = () => {
  const opened = new Store(":memory:");
  cleanup.add(() => opened.close());
  return opened;
};

const tokens = { totalTokens: 1200, inputTokens: 1000, outputTokens: 200, cachedReadTokens: 50 };

describe("what one turn used", () => {
  it.each([
    [
      "takes tokens and cost delta for a turn",
      tokens,
      { before: 1.5, after: 1.75, currency: "USD" },
      false,
      {
        total: 1200,
        input: 1000,
        output: 200,
        cached: 50,
        cost: { amount: 0.25, currency: "USD" },
      },
    ],
    [
      "counts a new session's first cost whole",
      null,
      { before: undefined, after: 0.4, currency: "USD" },
      true,
      { total: 0, input: 0, output: 0, cached: 0, cost: { amount: 0.4, currency: "USD" } },
    ],
    [
      "leaves out a continued session's first cost",
      tokens,
      { before: undefined, after: 9, currency: "USD" },
      false,
      { total: 1200, input: 1000, output: 200, cached: 50 },
    ],
    [
      "ignores decreasing cost delta",
      tokens,
      { before: 2, after: 1, currency: "USD" },
      true,
      { total: 1200, input: 1000, output: 200, cached: 50 },
    ],
    [
      "ignores cost delta when currency switches mid-session",
      tokens,
      { before: 1, after: 2, currencyBefore: "USD", currency: "EUR" },
      true,
      { total: 1200, input: 1000, output: 200, cached: 50 },
    ],
    [
      "floors total to input + output",
      { totalTokens: 0, inputTokens: 30, outputTokens: 12 },
      { before: undefined, after: undefined },
      true,
      { total: 42, input: 30, output: 12, cached: 0 },
    ],
    [
      "returns undefined when nothing was counted (same cost)",
      undefined,
      { before: 1, after: 1, currency: "USD" },
      true,
      undefined,
    ],
    [
      "returns undefined when nothing was counted (no cost)",
      undefined,
      { before: undefined, after: undefined },
      true,
      undefined,
    ],
  ])("%s", (_label, tok, cost, fresh, expected) => {
    expect(turnUsage(tok, cost, fresh)).toEqual(expected);
  });
});

describe("the turns kept", () => {
  const DAY = 86_400_000;
  const at = Date.UTC(2026, 11, 2, 10);
  const day = Math.floor(at / DAY);

  it("aggregates turns by day, thread, project, and model with multi-currency costs", () => {
    const s = store();
    const turn = (
      when: number,
      model: string,
      cost?: { amount: number; currency: string },
      projectId = "p1",
    ) =>
      s.recordUsage({
        at: when,
        projectId,
        threadId: "t1",
        agentId: "claude",
        model,
        total: 100,
        input: 80,
        output: 20,
        cached: 5,
        cost,
      });
    turn(at, "opus", { amount: 0.5, currency: "USD" });
    turn(at + 60_000, "opus", { amount: 0.25, currency: "USD" });
    turn(at + 120_000, "opus", { amount: 1, currency: "EUR" });
    turn(at + 180_000, "fable");
    turn(at - DAY, "opus");
    turn(at + 240_000, "opus", undefined, "p2");

    const rows = s.usageRows(at - 3 * DAY, 0);
    expect(rows).toHaveLength(4);
    const opus = rows.find((r) => r.day === day && r.model === "opus" && r.projectId === "p1");
    expect(opus).toMatchObject({ turns: 3, tokens: 300, input: 240, output: 60, cached: 15 });
    expect(opus?.cost).toEqual({ USD: 0.75, EUR: 1 });
    expect(rows.find((r) => r.projectId === "p2")?.tokens).toBe(100);
    expect(rows.find((r) => r.model === "fable")?.cost).toBeUndefined();
    expect(rows.find((r) => r.day === day - 1)?.turns).toBe(1);
    expect(s.firstUsageAt()).toBe(at - DAY);
  });

  it("cuts days at local midnight/DST and hides locked projects including moved threads", () => {
    const s = store();
    s.addProject({ id: "open", name: "Open", path: "/tmp/open", createdAt: 1 });
    s.addProject({ id: "secret", name: "Secret", path: "/tmp/secret", createdAt: 1 });
    s.addThread({
      id: "moved",
      projectId: "open",
      title: "Moved",
      agentId: "a",
      status: "idle",
      permissionMode: "supervised",
      createdAt: 1,
      updatedAt: 1,
    });
    const base = { agentId: "a", total: 10, input: 10, output: 0, cached: 0 };
    s.recordUsage({
      ...base,
      at: Date.UTC(2026, 11, 1, 23, 30),
      projectId: "open",
      threadId: "t-open",
    });
    s.recordUsage({ ...base, at: at - 5 * DAY, projectId: "open", threadId: "moved" });
    s.moveThread("moved", "secret");
    s.recordUsage({ ...base, at, projectId: "secret", threadId: "moved" });

    const paris = s.usageRows(0, -60 * 60_000, ["secret"]);
    expect(paris.map((r) => [r.projectId, r.threadId, r.day])).toEqual([["open", "t-open", day]]);
    expect(s.firstUsageAt(["secret"])).toBe(Date.UTC(2026, 11, 1, 23, 30));
    expect(s.usageRows(0, 0).find((r) => r.threadId === "t-open")?.day).toBe(day - 1);

    // DST transition with IANA time zone (Europe/Paris: UTC+2 summer, UTC+1 winter).
    const dst = store();
    const dstBase = { projectId: "p1", threadId: "t1", ...base };
    dst.recordUsage({ ...dstBase, at: Date.UTC(2026, 9, 15, 22, 30) });
    dst.recordUsage({ ...dstBase, at: Date.UTC(2026, 10, 15, 22, 30) });
    expect(dst.usageRows(0, -60 * 60_000, [], "Europe/Paris").map((r) => r.day)).toEqual([
      Math.floor(Date.UTC(2026, 9, 16) / DAY),
      Math.floor(Date.UTC(2026, 10, 15) / DAY),
    ]);
  });
});
