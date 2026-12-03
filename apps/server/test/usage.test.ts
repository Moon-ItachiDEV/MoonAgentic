// Réglages › Utilisation: what each turn used, as its agent counted it, kept and read back by
// day, thread and model; a locked project's turns stay out.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { turnUsage } from "../src/session.ts";
import { Store } from "../src/store.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function store(): Store {
  const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-usage-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const opened = new Store(path.join(dir, "state.sqlite"));
  cleanups.push(() => opened.close());
  return opened;
}

const tokens = { totalTokens: 1200, inputTokens: 1000, outputTokens: 200, cachedReadTokens: 50 };

describe("what one turn used", () => {
  it("takes the agent's tokens, and the cost the turn added to its session", () => {
    expect(turnUsage(tokens, { before: 1.5, after: 1.75, currency: "USD" }, false)).toEqual({
      total: 1200,
      input: 1000,
      output: 200,
      cached: 50,
      cost: { amount: 0.25, currency: "USD" },
    });
  });

  it("counts a new session's first cost whole", () => {
    expect(turnUsage(null, { before: undefined, after: 0.4, currency: "USD" }, true)).toEqual({
      total: 0,
      input: 0,
      output: 0,
      cached: 0,
      cost: { amount: 0.4, currency: "USD" },
    });
  });

  it("leaves out a continued session's first cost, which may hold what it cost before", () => {
    const used = turnUsage(tokens, { before: undefined, after: 9, currency: "USD" }, false);
    expect(used?.total).toBe(1200);
    expect(used?.cost).toBeUndefined();
  });

  it("counts no cost that went down, and nothing for a turn the agent did not count", () => {
    expect(turnUsage(tokens, { before: 2, after: 1, currency: "USD" }, true)?.cost).toBeUndefined();
    expect(turnUsage(undefined, { before: 1, after: 1, currency: "USD" }, true)).toBeUndefined();
    expect(turnUsage(undefined, { before: undefined, after: undefined }, true)).toBeUndefined();
  });

  it("ignores cost delta when the currency switches mid-session", () => {
    const used = turnUsage(
      tokens,
      { before: 1, after: 2, currencyBefore: "USD", currency: "EUR" },
      true,
    );
    expect(used?.total).toBe(1200);
    expect(used?.cost).toBeUndefined();
  });

  it("makes the total at least what was read and written", () => {
    const used = turnUsage(
      { totalTokens: 0, inputTokens: 30, outputTokens: 12 },
      {
        before: undefined,
        after: undefined,
      },
      true,
    );
    expect(used?.total).toBe(42);
  });
});

describe("the turns kept", () => {
  const DAY = 86_400_000;
  // 2 December 2026, 10:00 UTC.
  const at = Date.UTC(2026, 11, 2, 10);
  const day = Math.floor(at / DAY);

  it("adds up the turns of one day, thread and model, costs by currency", () => {
    const s = store();
    const turn = (when: number, model: string, cost?: { amount: number; currency: string }) =>
      s.recordUsage({
        at: when,
        projectId: "p1",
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
    const rows = s.usageRows(at - 3 * DAY, 0);
    expect(rows).toHaveLength(3);
    const opus = rows.find((r) => r.day === day && r.model === "opus");
    expect(opus).toMatchObject({ turns: 3, tokens: 300, input: 240, output: 60, cached: 15 });
    expect(opus?.cost).toEqual({ USD: 0.75, EUR: 1 });
    expect(rows.find((r) => r.model === "fable")?.cost).toBeUndefined();
    expect(rows.find((r) => r.day === day - 1)?.turns).toBe(1);
    expect(s.firstUsageAt()).toBe(at - DAY);
  });

  it("cuts days at the device's midnight, and leaves locked projects and moved threads out", () => {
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
    // 23:30 UTC on 1 December is already 2 December in Paris (UTC+1, tzOffset -60).
    s.recordUsage({
      ...base,
      at: Date.UTC(2026, 11, 1, 23, 30),
      projectId: "open",
      threadId: "t-open",
    });
    // Recorded in open before the thread moved into secret.
    s.recordUsage({
      ...base,
      at: at - 5 * DAY,
      projectId: "open",
      threadId: "moved",
    });
    s.moveThread("moved", "secret");
    // Recorded in secret on the same day after move.
    s.recordUsage({ ...base, at, projectId: "secret", threadId: "moved" });
    const paris = s.usageRows(0, -60 * 60_000, ["secret"]);
    expect(paris.map((r) => [r.projectId, r.threadId, r.day])).toEqual([["open", "t-open", day]]);
    expect(s.firstUsageAt(["secret"])).toBe(Date.UTC(2026, 11, 1, 23, 30));
    expect(s.usageRows(0, 0).find((r) => r.threadId === "t-open")?.day).toBe(day - 1);
  });

  it("keeps same-day turns of a moved thread separated by project when unlocked", () => {
    const s = store();
    const base = {
      threadId: "t1",
      agentId: "a",
      model: "opus",
      total: 50,
      input: 50,
      output: 0,
      cached: 0,
    };
    s.recordUsage({ ...base, at, projectId: "p1" });
    s.recordUsage({ ...base, at: at + 1000, projectId: "p2" });
    const rows = s.usageRows(0, 0);
    expect(rows.map((r) => [r.projectId, r.tokens]).sort()).toEqual([
      ["p1", 50],
      ["p2", 50],
    ]);
  });

  it("buckets historical turns across DST changes when given an IANA time zone", () => {
    const s = store();
    const base = {
      projectId: "p1",
      threadId: "t1",
      agentId: "a",
      total: 10,
      input: 10,
      output: 0,
      cached: 0,
    };
    // Europe/Paris is UTC+2 in summer (22:30 UTC on 15 Oct is 00:30 local on 16 Oct),
    // and UTC+1 in winter (22:30 UTC on 15 Nov is 23:30 local on 15 Nov).
    const summer = Date.UTC(2026, 9, 15, 22, 30);
    const winter = Date.UTC(2026, 10, 15, 22, 30);
    s.recordUsage({ ...base, at: summer });
    s.recordUsage({ ...base, at: winter });
    const rows = s.usageRows(0, -60 * 60_000, [], "Europe/Paris");
    expect(rows.map((r) => r.day)).toEqual([
      Math.floor(Date.UTC(2026, 9, 16) / DAY),
      Math.floor(Date.UTC(2026, 10, 15) / DAY),
    ]);
  });
});
