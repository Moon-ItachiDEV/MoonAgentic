export const scenarios = ["commands", "search", "jump", "relay", "projects"] as const;
export type Scenario = (typeof scenarios)[number];
export const remote: readonly Scenario[] = ["search", "jump", "relay"];
export const workload = {
  version: 1,
  projects: 240,
  exchanges: 3000,
  desktop: { width: 1366, height: 900 },
  mobile: { width: 390, height: 844 },
  warmups: 1,
} as const;

export interface Sample {
  // All times in milliseconds. Origin is the input event in the sending page.
  dom: number;
  nextFrame: number;
  driverBefore: number;
  driverAfter: number;
  inputToSocket?: number;
  hold?: number;
  roundTrip?: number;
  receiveToDom?: number;
  longCount: number;
  longMs: number;
  nodes: number;
  items: number;
  htmlBytes: number;
}
export type Series = Record<Scenario, Sample[]>;
export function mapScenarios<T>(fn: (key: Scenario) => T): Record<Scenario, T> {
  return Object.fromEntries(scenarios.map((key) => [key, fn(key)])) as Record<Scenario, T>;
}
export function percentile(values: number[], fraction: number) {
  if (
    !values.length ||
    values.some((x) => !Number.isFinite(x)) ||
    !(fraction >= 0 && fraction <= 1)
  )
    throw new Error("Échantillon incomplet");
  const sorted = values.toSorted((a, b) => a - b);
  const index = (values.length - 1) * fraction,
    from = Math.floor(index);
  return sorted[from]! + (sorted[Math.ceil(index)]! - sorted[from]!) * (index - from);
}
const median = (values: number[]) => percentile(values, 0.5);
export function describe(values: number[]) {
  const p50 = median(values);
  return {
    n: values.length,
    p50,
    p95: percentile(values, 0.95),
    mad: median(values.map((v) => Math.abs(v - p50))),
    min: Math.min(...values),
    max: Math.max(...values),
  };
}
export function summarize(series: Series) {
  return mapScenarios((key) => {
    const samples = series[key];
    const times = remote.includes(key)
      ? (["inputToSocket", "hold", "roundTrip", "receiveToDom"] as const)
      : [];
    const fields = [
      "dom",
      "nextFrame",
      "driverBefore",
      "driverAfter",
      "longCount",
      "longMs",
      "nodes",
      "items",
      "htmlBytes",
      ...times,
    ] as const;
    return Object.fromEntries(
      fields.map((field) => [field, describe(samples.map((s) => s[field]!))]),
    ) as Record<keyof Sample, ReturnType<typeof describe>>;
  });
}

export interface Reference {
  hardware: string;
  platform: string;
  browser: string;
  runtime: string;
  workload: typeof workload;
  repetitions: number;
  holdMs: number;
}

export function assertComparable(reference: Reference, current: Reference) {
  for (const key of Object.keys(current) as (keyof Reference)[]) {
    if (JSON.stringify(reference[key]) !== JSON.stringify(current[key]))
      throw new Error(`Comparaison impossible, conditions différentes (${key})`);
  }
}

// Set the limit before the controls. MAD across series captures run-to-run
// variation. The absolute floor limits spurious signals on sub-frame tasks.
export function limits(reference: Series[], repetitions: number) {
  if (reference.length < 3) throw new Error("Trois séries de référence nécessaires");
  return mapScenarios((key) => {
    const centers = reference.map((series) => {
      if (series[key]?.length !== repetitions) throw new Error("Nombre de répétitions différent");
      const ms = series[key].map((r) => r.dom);
      if (ms.some((x) => x <= 0)) throw new Error("Durée non valide");
      return median(ms);
    });
    const { p50, mad } = describe(centers);
    return { p50, mad, limit: p50 + Math.max(10, 0.18 * p50, 4.45 * mad) };
  });
}
export function inspect(series: Series[], bounds: ReturnType<typeof limits>) {
  return mapScenarios((key) => {
    const p50 = series.map((s) => median(s[key].map((v) => v.dom)));
    const flagged = p50.filter((t) => t > bounds[key].limit).length;
    return {
      p50,
      flagged,
      verdict:
        flagged === 0
          ? "stable"
          : flagged >= 2 && flagged > series.length / 2
            ? "répété"
            : "à vérifier",
    };
  });
}
