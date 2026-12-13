import { reference } from "./corpus.ts";
import { template, type Attempt } from "./format.ts";

// Deterministic fixtures for testing the reader, never provider measurements.
const missed = [
  [2, 6, 9, 14, 18, 24, 28, 34, 41],
  [1, 3, 7, 10, 12, 16, 19, 21, 25, 29, 30, 32, 33, 38, 44],
];
export async function example() {
  const archive = await template(reference);
  archive.source = "synthetic";
  archive.variants.forEach((v, which) => {
    v.name = which === 0 ? "Simulation Ambre" : "Simulation Indigo";
    v.samples.forEach((s, i) => {
      const task = reference.missions[s.mission - 1]!;
      const fault = missed[which]!.indexOf(i);
      const issue: Attempt["outcome"] =
        (["timeout", "declined", "error", "missing"] as const)[fault] ?? "answered";
      const answers = issue === "answered" ? task.tests.map((t) => t.expected) : [];
      if (fault >= 0 && answers.length) answers[(i + which) % answers.length] = "?";
      s.outcome = issue;
      s.answers = answers;
      s.corrections = issue !== "answered" ? null : (i + 2 * which) % 5 === 0 ? 1 : 0;
      s.durationMs =
        issue === "missing"
          ? null
          : issue === "timeout"
            ? 60000
            : 2000 + ((i * 179 + which * 23) % 3150);
      s.tokens = 900 + (i % 7) * 24;
      s.expense = i % 3 === 0 ? null : { currency: "USD", micros: 30000 };
    });
  });
  return archive;
}
