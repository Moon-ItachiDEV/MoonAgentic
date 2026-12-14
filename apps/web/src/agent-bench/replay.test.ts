import { it, expect } from "vitest";
import { reference } from "./corpus.ts";
import { example } from "./example.ts";
import { freeze, readArchive, template, parseFile, InvalidExperiment, maxBytes } from "./format.ts";
import { grade, distribution, parseBudget, replay, trialPlan } from "./replay.ts";

const hash = "abbba865a5128af83cbcf0212e0dea317b04d5b5b02d7b497ff60f1a6ba16090";

it("pins the 15 tasks and reports every attempt under its own role, including failures", async () => {
  const exampleData = await example();
  const run = await replay(exampleData, hash);
  const { report, roles } = run;
  expect(roles).toHaveLength(6);
  expect(report.missions).toBe(15);
  expect(report.repetitions).toBe(3);
  expect(report.results.flatMap((r) => r.rows)).toHaveLength(90);
  expect(JSON.stringify(report)).not.toMatch(
    /Simulation|Ambre|Indigo|question|answers|initial|title/,
  );
  const names = run.reveal();
  for (const { slot, byRole, overall } of report.results) {
    const first = names.find((n) => n.slot === slot)?.name === "Simulation Ambre";
    expect(overall).toMatchObject({
      attempts: 45,
      tests: 135,
      missions: 15,
      failed: first ? 9 : 15,
      passedTests: first ? 118 : 112,
      failures: { timeout: 1, declined: 1, error: 1, missing: 1, incorrect: first ? 5 : 11 },
      missingCosts: 15,
      costs: [{ currency: "USD", micros: { known: 30, total: 900000 } }],
      corrections: { known: 41, total: first ? 9 : 8 },
      tokens: { known: 45, total: 43596 },
    });
    expect(byRole).toHaveLength(6);
    expect(byRole.reduce((n, r) => n + r.failed, 0)).toEqual(overall.failed);
    for (const s of byRole) {
      expect(s.passedByRepeat).toHaveLength(3);
      expect(s.passedByRepeat.reduce((n, x) => n + x, 0)).toBe(s.succeeded);
      expect(s.missions * 3).toBe(s.attempts);
      expect(s.attempts).toBe(s.failed + s.succeeded);
    }
  }
});
it("does not award points for the name, price, ordering or human interventions", async () => {
  const archive = await example();
  const totals = async () => {
    const run = await replay(archive);
    return run.report.results.map((v) => v.overall.failed).sort((a, b) => a - b);
  };
  const before = await totals();
  archive.variants.reverse();
  archive.variants.forEach((v, i) => {
    v.name = "Renamed " + i;
    for (const sample of v.samples.reverse()) {
      sample.expense = i === 0 ? { currency: "CAD", micros: 0 } : null;
      sample.corrections = i * 200;
    }
  });
  expect(await totals()).toEqual(before);
  const firstTask = reference.missions.at(-1)!;
  const values = firstTask.tests.map((t) => " " + t.expected.normalize("NFD") + " ");
  expect(grade(firstTask.tests, "answered", values).result).toBe("passed");
  expect(grade(firstTask.tests, "declined", values).result).toBe("declined");
});
it("rejects altered setup, acceptance tests, references, duplicate runs and missing coordinates", async () => {
  const clean = await example();
  for (const mutate of [
    (x: typeof clean) => {
      x.corpus.missions[0]!.initial += " changed";
    },
    (x: typeof clean) => {
      x.corpus.missions[0]!.tests[0]!.expected += "X";
    },
    (x: typeof clean) => {
      x.variants[1]!.samples[0]!.digest = "a".repeat(64);
    },
    (x: typeof clean) => {
      x.variants[1]!.samples[1]!.repeat = 1;
    },
    (x: typeof clean) => {
      x.variants[1]!.samples.pop();
    },
    (x: typeof clean) => {
      x.variants[1]!.samples[0]!.repeat = 4;
    },
    (x: typeof clean) => {
      x.variants[1]!.name = x.variants[0]!.name.toUpperCase();
    },
    (x: typeof clean) => {
      x.variants[0]!.samples[0]!.answers.pop();
    },
    (x: typeof clean) => {
      x.variants[0]!.samples[0]!.durationMs = -1;
    },
    (x: typeof clean) => {
      x.variants[0]!.samples[0]!.expense = { currency: "EUR", micros: 0.25 };
    },
    (x: typeof clean) => {
      Object.assign(x.corpus.missions[0]!, { command: "should never be accepted" });
    },
  ]) {
    const input = structuredClone(clean);
    mutate(input);
    await expect(readArchive(input)).rejects.toBeInstanceOf(InvalidExperiment);
  }
  await expect(replay(clean, "wrong")).rejects.toMatchObject({ problem: "revision" });
  expect(() => parseFile("x".repeat(maxBytes + 1))).toThrow();
  expect(() => parseFile("[}")).toThrow();
  expect((await freeze(JSON.parse(JSON.stringify(reference)))).fingerprint).toBe(hash);
});
it("does not combine currencies, mask missing outcomes, or convert unknown values into zero", async () => {
  const blank = await template({ ...reference, missions: reference.missions.slice(0, 1) });
  for (const variant of blank.variants) {
    variant.samples[0]!.expense = { micros: 0, currency: "EUR" };
    variant.samples[1]!.expense = { micros: 100, currency: "USD" };
  }
  const run = await replay(blank);
  for (const { overall: r } of run.report.results) {
    expect(r.missingCosts).toBe(1);
    expect(r.costs.map((c) => [c.currency, c.micros.total])).toEqual([
      ["EUR", 0],
      ["USD", 100],
    ]);
    expect(r.corrections).toBeNull();
    expect(r.durationMs).toBeNull();
    expect(r.failed).toBe(3);
    expect(r.failures.missing).toBe(3);
  }
  expect(distribution([1, 0, 2, 100, null, 5])).toMatchObject({
    median: 2,
    mad: 2,
    p95: expect.closeTo(81),
    known: 5,
    total: 108,
  });
});
it("requires a fresh affirmative budget before preparing inputs with no answer key", async () => {
  const input = await template(reference);
  const budget = { micros: parseBudget("1,234"), currency: "EUR", agreed: true };
  expect(budget.micros).toBe(1234000);
  expect(parseBudget("1.234567")).toBe(1234567);
  for (const s of ["", "NaN", "-1", "1e5", "0.0000001", "2.1.1", "1 000"])
    expect(parseBudget(s)).toBe(0);
  for (const limits of [
    { agreed: false },
    { micros: 0 },
    { micros: 89 },
    { micros: 1e13 },
    { currency: "euros" },
  ]) {
    await expect(trialPlan(input, { ...budget, ...limits })).rejects.toMatchObject({
      problem: "budget",
    });
  }
  const plan = await trialPlan(input, budget);
  expect(plan.calls).toBe(90);
  expect(plan.calls * plan.budget.perCallMicros).toBeLessThanOrEqual(budget.micros);
  expect(plan.fingerprint).toBe(hash);
  expect(JSON.stringify(plan)).not.toMatch(/"expected"|"answers"|"name"/);
});
