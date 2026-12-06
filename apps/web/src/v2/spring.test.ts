import { afterEach, describe, expect, it, vi } from "vitest";
import * as S from "./spring.ts";

const SMOOTH: S.Spring = { duration: 0.42, bounce: 0 };
const BOUNCY: S.Spring = { duration: 0.5, bounce: 0.2 };

afterEach(() => vi.unstubAllGlobals());

describe("spring physics and tracks", () => {
  it("evaluates initial state, settling, overshoot/no-overshoot, velocity derivative, and early progress", () => {
    for (const sp of [SMOOTH, BOUNCY]) {
      expect(S.springAt(sp, 120, -300, 0)).toEqual([120, -300]);
      const [left, speed] = S.springAt(sp, 400, 0, S.settleTime(sp));
      expect(Math.abs(left)).toBeLessThan(0.05);
      expect(Math.abs(speed)).toBeLessThan(1);
      for (const t of [0.01, 0.08, 0.2, 0.45]) {
        const h = 1e-5;
        const slope =
          (S.springAt(sp, 200, 150, t + h)[0] - S.springAt(sp, 200, 150, t - h)[0]) / (2 * h);
        expect(S.springAt(sp, 200, 150, t)[1]).toBeCloseTo(slope, 2);
      }
    }
    for (let t = 0; t <= 1.2; t += 0.004)
      expect(S.springAt(SMOOTH, 1, 0, t)[0]).toBeGreaterThanOrEqual(0);
    let lowest = 0;
    for (let t = 0; t <= 1.5; t += 0.002) lowest = Math.min(lowest, S.springAt(BOUNCY, 1, 0, t)[0]);
    expect(lowest).toBeLessThan(-0.005);
    expect(lowest).toBeGreaterThan(-0.05);
    expect(S.springAt(SMOOTH, 1, 0, 0.2)[0]).toBeLessThan(0.25);
    expect(S.springAt(SMOOTH, 1, 0, 0.42)[0]).toBeLessThan(0.02);
  });

  it("handles send, retargeting with preserved velocity, deferred starts, settle, frames, and later", () => {
    const t1 = S.send(S.still(0), 1, SMOOTH, 10);
    expect(t1.at(10)).toEqual([0, 0]);
    expect(t1.at(10 + S.settleTime(SMOOTH))[0]).toBeCloseTo(1, 3);
    expect(t1.end).toBeCloseTo(10 + S.settleTime(SMOOTH));

    const up = S.send(S.still(0), 1, SMOOTH, 0);
    const [pos, vel] = up.at(0.09);
    expect(vel).toBeGreaterThan(1);
    const back = S.send(up, 0, SMOOTH, 0.09);
    expect(back.at(0.09)[0]).toBeCloseTo(pos, 10);
    expect(back.at(0.09)[1]).toBeCloseTo(vel, 10);
    expect(back.at(0.1)[0]).toBeGreaterThan(pos);
    expect(back.at(0.09 + S.settleTime(SMOOTH))[0]).toBeCloseTo(0, 3);

    const ret = S.send(up, 0, BOUNCY, 0.3);
    expect(ret.at(0.1)).toEqual(up.at(0.1));
    expect(ret.at(0.3)[0]).toBeCloseTo(up.at(0.3)[0], 10);
    expect(ret.at(0.3 + S.settleTime(BOUNCY))[0]).toBeCloseTo(0, 3);

    const settled = S.settle(260, -900, SMOOTH, 5);
    expect(settled.at(5)).toEqual([260, -900]);
    expect(Math.abs(settled.at(5 + S.settleTime(SMOOTH))[0])).toBeLessThan(0.05);

    const { times, duration } = S.frames(2, 3);
    expect([duration, times.length, times[0], S.frames(2, 1).duration]).toEqual([1, 91, 2, 0.05]);
    expect(times[1]! - times[0]!).toBeCloseTo(1 / 90);
    expect(S.send(S.still(0), 1, SMOOTH, 2).at(times.at(-1)!)).toEqual([1, 0]);

    const t3 = S.send(S.still(0), 1, SMOOTH, 3);
    const late = S.later(t3, 0.25);
    expect(late.at(3.5)).toEqual(t3.at(3.25));
    expect(late.at(3.25)).toEqual([0, 0]);
    expect(late.end).toBe(t3.end + 0.25);
    expect(S.later(t3, 0)).toBe(t3);
  });
});

describe("clock and seenAt", () => {
  const playing = (...startTimes: (number | null)[]) =>
    startTimes.map((startTime) => ({ startTime }) as Animation);

  it("reads document.timeline or falls back to performance.now", () => {
    vi.stubGlobal("document", { timeline: { currentTime: 2500 } });
    expect(S.clock()).toBe(2.5);
    for (const doc of [undefined, {}, { timeline: { currentTime: null } }]) {
      vi.stubGlobal("document", doc);
      const before = performance.now() / 1000;
      const now = S.clock();
      expect(now).toBeGreaterThanOrEqual(before);
      expect(now).toBeLessThanOrEqual(performance.now() / 1000);
    }
  });

  it("accounts for animation start latency when computing seenAt and turning back smoothly", () => {
    expect(S.seenAt(12, 3, [])).toBe(12);
    expect(S.seenAt(10.2, 10, playing(10_050))).toBeCloseTo(10.15, 10);
    expect(S.seenAt(10.2, 10, playing(null, null))).toBe(10);
    expect(S.seenAt(10.02, 10, playing(10_050))).toBe(10);
    expect(S.seenAt(10.2, 10, playing(null, 10_050))).toBeCloseTo(10.15, 10);

    const since = 10;
    const up = S.send(S.still(0), 1, SMOOTH, since);
    const shown = (t: number) => up.at(since + t - 10.05);
    const now = 10.15;
    const back = S.send(S.later(up, now - S.seenAt(now, since, playing(10_050))), 0, SMOOTH, now);
    expect(back.at(now)[0]).toBeCloseTo(shown(now)[0], 10);
    expect(back.at(now)[1]).toBeCloseTo(shown(now)[1], 10);
    expect(up.at(now)[0]).toBeGreaterThan(shown(now)[0] + 0.2);
    expect(back.at(now + S.settleTime(SMOOTH))[0]).toBeCloseTo(0, 3);
  });
});
