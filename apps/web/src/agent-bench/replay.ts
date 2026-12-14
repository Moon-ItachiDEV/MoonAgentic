import type { Role } from "@moonagentic/protocol";
import type { Mission } from "./corpus.ts";
import { InvalidExperiment, readArchive, type Attempt, type Archive } from "./format.ts";

const equal = (a: string, b: string) => a.trim().normalize("NFC") === b.trim().normalize("NFC");
// The grader receives only the frozen tests, outcome and submitted values.
// Names, prices, timing and corrections never reach this function.
export function grade(checks: Mission["tests"], outcome: Attempt["outcome"], answers: string[]) {
  const tests = checks.map(
    (check, index) => outcome === "answered" && equal(answers[index] ?? "", check.expected),
  );
  const result = outcome !== "answered" ? outcome : tests.every(Boolean) ? "passed" : "incorrect";
  return { tests, result } as const;
}

export type Row = Omit<Attempt, "answers" | "outcome" | "digest"> &
  ReturnType<typeof grade> & { role: Role };
function quantile(values: number[], p: number) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (sorted.length - 1) * p,
    from = Math.floor(at);
  return sorted[from]! + (sorted[Math.ceil(at)]! - sorted[from]!) * (at - from);
}
export function distribution(inputs: (number | null)[]) {
  const values = inputs.filter((n) => n !== null);
  if (!values.length) return null;
  const median = quantile(values, 0.5);
  return {
    known: values.length,
    total: values.reduce((a, b) => a + b, 0),
    median,
    mad: quantile(
      values.map((v) => Math.abs(v - median)),
      0.5,
    ),
    p95: quantile(values, 0.95),
    min: Math.min(...values),
    max: Math.max(...values),
  };
}
export function summary(rows: Row[]) {
  const failures = { missing: 0, declined: 0, error: 0, timeout: 0, incorrect: 0 };
  const byRepeat = new Map<number, number>();
  const costs = new Map<string, number[]>();
  let succeeded = 0,
    passedTests = 0,
    tests = 0,
    autonomous = 0,
    knownPrice = 0;
  for (const row of rows) {
    const success = row.result === "passed";
    if (success) {
      succeeded++;
      if (row.corrections === 0) autonomous++;
    } else failures[row.result]++;
    tests += row.tests.length;
    passedTests += row.tests.filter(Boolean).length;
    byRepeat.set(row.repeat, (byRepeat.get(row.repeat) ?? 0) + Number(success));
    if (row.expense) {
      knownPrice++;
      const { currency, micros } = row.expense;
      const values = costs.get(currency) ?? [];
      values.push(micros);
      costs.set(currency, values);
    }
  }
  const passedByRepeat = [...byRepeat].sort(([a], [b]) => a - b).map(([, passed]) => passed);
  return {
    attempts: rows.length,
    missions: new Set(rows.map((r) => r.mission)).size,
    passedTests,
    tests,
    succeeded,
    failed: rows.length - succeeded,
    failures,
    autonomous,
    passedByRepeat,
    repeatDispersion: distribution(passedByRepeat),
    corrections: distribution(rows.map((r) => r.corrections)),
    durationMs: distribution(rows.map((r) => r.durationMs)),
    tokens: distribution(rows.map((r) => r.tokens)),
    missingCosts: rows.length - knownPrice,
    costs: [...costs].map(([currency, values]) => ({ currency, micros: distribution(values)! })),
  };
}

function blind(size: number) {
  const order = Array.from({ length: size }, (_, i) => i);
  for (let i = size - 1; i > 0; i--) {
    const count = i + 1;
    let byte: number;
    do {
      byte = crypto.getRandomValues(new Uint8Array(1))[0]!;
    } while (byte >= 256 - (256 % count));
    const j = byte % count;
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

// Each slot is generated afresh. Results and identity keys can be kept
// separately, and the blind export contains no user-supplied free text.
export async function replay(value: unknown, expectedFingerprint?: string) {
  const { corpus, variants, source, fingerprint } = await readArchive(value, expectedFingerprint);
  const slots = blind(variants.length).map((i) => variants[i]!);
  const roles = [...new Set(corpus.missions.map((m) => m.role))];
  const results = slots.map(({ samples }, index) => {
    const slot = String.fromCharCode(65 + index);
    const rows = samples.map((sample): Row => {
      const { mission, repeat, outcome, answers, corrections, durationMs, tokens, expense } =
        sample;
      const task = corpus.missions[mission - 1]!;
      const graded = grade(task.tests, outcome, answers);
      return {
        role: task.role,
        mission,
        repeat,
        ...graded,
        corrections,
        durationMs,
        tokens,
        expense,
      };
    });
    return {
      slot,
      rows,
      overall: summary(rows),
      byRole: roles.map((role) => ({ role, ...summary(rows.filter((r) => r.role === role)) })),
    };
  });
  const report = {
    version: 1,
    source,
    fingerprint,
    repetitions: corpus.repetitions,
    missions: corpus.missions.length,
    results,
  };
  return {
    corpus,
    report,
    roles,
    reveal: () => slots.map(({ name }, i) => ({ slot: results[i]!.slot, name })),
    review: (slot: string, mission: number, repeat: number) => {
      const variant = slots[results.findIndex((v) => v.slot === slot)];
      return variant?.samples
        .find((s) => s.mission === mission && s.repeat === repeat)
        ?.answers.slice();
    },
  };
}
export type Replay = Awaited<ReturnType<typeof replay>>;
export type Summary = ReturnType<typeof summary>;

export function parseBudget(input: string) {
  const match = /^(\d{1,7})(?:[,.](\d{1,6}))?$/.exec(input.trim());
  return match ? Number(match[1]) * 1e6 + Number((match[2] ?? "").padEnd(6, "0")) : 0;
}

// The optional preparation exports only input and questions. It cannot
// contact a provider. The operator must enforce the budget at the provider.
export async function trialPlan(
  input: Archive,
  budget: { micros: number; currency: string; agreed: boolean },
) {
  const { corpus, fingerprint, variants } = await readArchive(input);
  if (
    budget.agreed !== true ||
    !Number.isSafeInteger(budget.micros) ||
    budget.micros <= 0 ||
    budget.micros > 1e12 ||
    !/^[A-Z]{3}$/.test(budget.currency)
  )
    throw new InvalidExperiment("budget");
  const calls = variants.length * corpus.missions.length * corpus.repetitions;
  const perCall = Math.floor(budget.micros / calls);
  if (perCall < 1) throw new InvalidExperiment("budget");
  return {
    version: 1,
    fingerprint,
    variants: variants.length,
    repetitions: corpus.repetitions,
    calls,
    budget: { micros: budget.micros, currency: budget.currency, perCallMicros: perCall },
    missions: corpus.missions.map(({ role, title, initial, tests }, i) => ({
      mission: i + 1,
      role,
      title,
      initial,
      questions: tests.map((t) => t.question),
    })),
  };
}
