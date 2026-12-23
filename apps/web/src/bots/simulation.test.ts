import { it, expect, vi } from "vitest";
import { localDay, simulateWeek, type ScenarioJob } from "./simulation.ts";
const jobs = Array.from({ length: 12 }, (_, i): ScenarioJob => ({
  key: "j" + i,
  name: "Horloge " + i,
  owner: i % 2 ? "lune" : "soleil",
  active: i !== 2,
  schedule: "0 " + (i < 3 ? 7 : i + 6) + " * * *",
  next: i === 11 ? undefined : new Date(2026, 0, 2, 7).getTime(),
  recipient: "Profil de test",
  output: i < 2 ? "Rapport" : String(i),
  follow: i === 0 ? "j1" : i === 1 ? "j0" : undefined,
}));
it("summarizes twelve routines and every simulated hop of the loop, without a remote call", () => {
  const before = JSON.stringify(jobs);
  const request = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  try {
    const result = simulateWeek(jobs, "2026-01-02", ["absent"]);
    expect(request).not.toHaveBeenCalled();
    expect(JSON.stringify(jobs)).toBe(before);
    expect(result.rows).toHaveLength((11 + 2) * 7);
    expect(result.rows.filter((x) => x.duplicate)).toHaveLength(28);
    expect(result.rows.filter((x) => x.job === "soleil · Horloge 2")).toHaveLength(0);
    for (const day of result.days)
      expect(result.rows.filter((r) => localDay(new Date(r.at)) === day)).toHaveLength(13);
    expect(result.warnings.filter((w) => w.includes("Boucle arrêtée"))).toHaveLength(2);
    expect(result.warnings.join(" ")).toMatch(/absent.*Profil absent/);
    expect(result.warnings.join(" ")).toMatch(/Horloge 11.*non confirmée/);
  } finally {
    request.mockRestore();
  }
});
it("handles an interval, weekdays and a test signal, but never invents an unknown cron occurrence", () => {
  const first = { ...jobs[0]!, follow: undefined, schedule: "*/30 9-10 * * 1-5" };
  const result = simulateWeek([first], "2026-01-02", [], { key: "j0", time: "16:30" });
  expect(result.rows).toHaveLength(21);
  expect(result.rows.filter((r) => r.from)).toHaveLength(1);
  expect(
    simulateWeek([{ ...first, schedule: "every 120m", next: undefined }], "2026-01-02").rows,
  ).toHaveLength(84);
  expect(
    simulateWeek([{ ...first, schedule: "*/0 * * * *", next: undefined }], "2026-01-02").rows,
  ).toEqual([]);
  expect(simulateWeek([{ ...first, schedule: "0 7 * * 7" }], "2026-01-02").rows).toHaveLength(1);
  expect(() => simulateWeek(jobs, "2026-02-31")).toThrow();
});
it("bounds long chains and dense inputs, and reports blocked links", () => {
  const linked = jobs.map((j, i) => ({ ...j, active: true, follow: "j" + (i + 1) }));
  const week = simulateWeek(linked, "2026-02-01");
  expect(week.warnings.some((w) => w.includes("6 étapes"))).toBe(true);
  expect(week.warnings.some((w) => w.includes("destinataire absente"))).toBe(true);
  expect(
    simulateWeek(
      linked.map((j) => ({ ...j, schedule: "* * * * *" })),
      "2026-02-01",
    ),
  ).toMatchObject({ truncated: true });
  expect(
    simulateWeek([{ ...jobs[0]!, follow: "j2" }, jobs[2]!], "2026-02-01").warnings.some((w) =>
      w.includes("pause"),
    ),
  ).toBe(true);
});

it("rejects normalized calendar dates and does not invent an occurrence for invalid hours", () => {
  const base = { ...jobs[0]!, next: undefined, follow: undefined };
  for (const schedule of ["2026-02-31T07:00:00Z", "2026-02-29 12:00", "2026-03-01T24:00"]) {
    const trial = simulateWeek([{ ...base, schedule }], "2026-02-28");
    expect(trial.rows).toHaveLength(0);
    expect(trial.warnings.length).toBeGreaterThan(0);
  }
  expect(
    simulateWeek([{ ...base, schedule: "2026-03-03T02:05:06.789+01:00" }], "2026-02-28").rows[0]
      ?.at,
  ).toBe(Date.parse("2026-03-03T01:05:06.789Z"));
});

it("supports cron macros and three-letter month/weekday names", () => {
  const base = { ...jobs[0]!, next: undefined, follow: undefined };
  expect(simulateWeek([{ ...base, schedule: "@daily" }], "2026-01-02").rows).toHaveLength(7);
  expect(simulateWeek([{ ...base, schedule: "@weekly" }], "2026-01-02").rows).toHaveLength(1);
  expect(simulateWeek([{ ...base, schedule: "@monthly" }], "2026-01-29").rows).toHaveLength(1);
  expect(
    simulateWeek([{ ...base, schedule: "0 9 * Jan MON-FRI" }], "2026-01-02").rows,
  ).toHaveLength(5);
});
