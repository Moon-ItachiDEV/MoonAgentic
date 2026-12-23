import { describe as suite, it, expect } from "vitest";
import {
  mapScenarios,
  describe,
  assertComparable,
  inspect,
  limits,
  summarize,
  workload,
  type Reference,
  type Sample,
} from "../../../bench/performance/metrics.ts";
import { sample } from "../../../bench/performance/probe.ts";

const reading = {
  input: 5,
  requested: 12,
  sent: 112,
  received: 115,
  dom: 125,
  frame: 160,
  nodes: 786,
  items: 120,
  htmlBytes: 4000,
  tasks: [],
};
const one = sample("search", 2, 550, reading);
const series = (...values: number[]) => mapScenarios(() => values.map((dom) => ({ ...one, dom })));

suite("performance experiments", () => {
  it("attributes only the in-page interval to relay, even when the driver detects it late", () => {
    const send = { input: 1, requested: 3, sent: 123, tasks: [{ start: -5, duration: 50 }] };
    const phone = {
      ...reading,
      input: undefined,
      received: 126,
      dom: 129,
      tasks: [
        { start: -55, duration: 51 },
        { start: 170, duration: 50 },
      ],
    };
    expect(sample("relay", 0, 703, send, phone)).toEqual({
      dom: 128,
      nextFrame: 31,
      driverBefore: 1,
      driverAfter: 574,
      inputToSocket: 2,
      hold: 120,
      roundTrip: 3,
      receiveToDom: 3,
      longCount: 1,
      longMs: 50,
      nodes: 786,
      items: 120,
      htmlBytes: 4000,
    });
    expect(sample("jump", 2, 550, reading)).toEqual(one);
    expect(sample("commands", 2, 550, reading)).not.toHaveProperty("roundTrip");
    expect(() => sample("relay", 0, 9, send, { ...phone, received: 5 })).toThrow(/transport/);
    expect(() => sample("relay", 0, 9, send, { ...phone, dom: undefined })).toThrow(/DOM/);
  });
  it("interpolates p95 and reports dispersion without discarding the tail", () => {
    expect(describe([90, 10, 20, 20, 30])).toEqual({
      n: 5,
      min: 10,
      max: 90,
      p50: 20,
      mad: 10,
      p95: expect.closeTo(78),
    });
    expect(summarize(series(15, 25, 30)).search.hold.p50).toBe(100);
    expect(() => describe([1, NaN])).toThrow();
    const missing = series(1, 2, 3);
    delete (missing.relay[0] as Sample).hold;
    expect(() => summarize(missing)).toThrow();
  });
  it("distinguishes a one-off anomaly from a sustained change using precomputed bounds", () => {
    const normal = series(98, 100, 102);
    const ref = limits([normal, normal, normal], 3);
    const slow = series(128, 130, 132);
    expect(inspect([normal, slow, normal], ref).jump.verdict).toBe("à vérifier");
    expect(inspect([normal, slow, slow], ref).jump.verdict).toBe("répété");
    expect(inspect([series(98, 100, 1000)], ref).jump.verdict).toBe("stable");
    expect(() => limits([normal], 3)).toThrow();
    expect(() => limits([normal, normal, normal], 21)).toThrow();
    expect(() => limits([normal, normal, series(2, 0, 3)], 3)).toThrow();
  });
  it("rejects comparisons with a different browser, host, delay or dataset", () => {
    const profile: Reference = {
      hardware: "A",
      platform: "C",
      browser: "B",
      runtime: "22",
      repetitions: 21,
      workload,
      holdMs: 0,
    };
    expect(() => assertComparable(profile, structuredClone(profile))).not.toThrow();
    for (const k of Object.keys(profile))
      expect(() => assertComparable({ ...profile, [k]: null }, profile)).toThrow(k);
  });
});
