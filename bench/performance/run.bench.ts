import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "vitest";
import { repeat } from "./scenarios.ts";
import {
  assertComparable,
  inspect,
  limits,
  mapScenarios,
  remote,
  scenarios,
  summarize,
  workload,
  type Reference,
  type Sample,
  type Series,
} from "./metrics.ts";
import { report } from "./report.ts";

function int(name: string, initial: number, min: number, max: number) {
  const value = Number(process.env[name] ?? initial);
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(`${name} doit être entre ${min} et ${max}`);
  return value;
}
function hardware(browser: string, holdMs: number, repetitions: number): Reference {
  return {
    hardware: `${os.cpus()[0]?.model}, ${os.availableParallelism()} CPU, ${Math.round(os.totalmem() / 2 ** 30)} Gio`,
    platform: [os.platform(), os.release(), os.arch()].join(" "),
    browser: "Chromium " + browser,
    runtime: process.version,
    workload,
    holdMs,
    repetitions,
  };
}
function build() {
  const root = "apps/web/dist";
  const hash = createHash("sha256");
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" }).sort()) {
    if (/\.(?:html|css|js)$/.test(file))
      hash.update(file).update(readFileSync(path.join(root, file)));
  }
  let revision: string | null = null;
  try {
    revision = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }))
      revision += " (modifié)";
  } catch {
    /* A source archive has no .git directory. */
  }
  return { revision, webHash: hash.digest("hex") };
}
type Trial = {
  group: "reference" | "slow" | "control";
  series: Series;
  moreMs: Record<string, number>;
  summary: ReturnType<typeof summarize>;
};
export interface Run {
  started: string;
  build: ReturnType<typeof build>;
  environment: Reference;
  trials: Trial[];
  comparison?: {
    build: Run["build"];
    bounds: ReturnType<typeof limits>;
    observed: ReturnType<typeof inspect>;
  };
  calibration?: {
    slowdown: ReturnType<typeof inspect>;
    falseSignals: number;
    controls: number;
    detected: boolean;
  };
}

it("mesure les parcours dans deux navigateurs avec l’agent de démonstration", async () => {
  const verify = int("MOON_BENCH_CHECK", 0, 0, 1) === 1;
  const repetitions = int("MOON_BENCH_N", 21, 3, 51);
  const holdMs = int("MOON_BENCH_HOLD", verify ? 120 : 0, 0, 1500);
  const compare = process.env.MOON_BENCH_BASE;
  const base: Run | undefined = compare ? JSON.parse(readFileSync(compare, "utf8")) : undefined;
  const started = new Date().toISOString();
  const folder = path.join("bench-results", started.replaceAll(":", "-"));
  const version = build();
  const trials: Trial[] = [];
  let run: Run | undefined;
  const references = (data: Trial[]) =>
    data.filter((s) => s.group === "reference").map((s) => s.series);
  function save() {
    if (!run) throw new Error("Mesures absentes");
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "series.json"), JSON.stringify(run, null, 2));
    writeFileSync(path.join(folder, "synthese.md"), report(run));
  }
  async function collect(group: Trial["group"], moreMs = mapScenarios(() => 0)) {
    const series = mapScenarios(() => [] as Sample[]);
    const delays = mapScenarios((key) => (remote.includes(key) ? holdMs + moreMs[key] : 0));
    for (let i = -workload.warmups; i < repetitions; i++) {
      const { browser, measurements } = await repeat(delays);
      const environment = hardware(browser, holdMs, repetitions);
      if (!run) run = { started, build: version, trials, environment };
      assertComparable(run.environment, environment);
      if (base) assertComparable(base.environment, environment);
      if (i >= 0) for (const key of scenarios) series[key].push(measurements[key]);
    }
    trials.push({ group, series, moreMs, summary: summarize(series) });
    save();
  }
  for (let i = 0; i < 3; i++) await collect("reference");
  if (!run) throw new Error("Conditions de mesure absentes");
  if (base) {
    const bounds = limits(references(base.trials), repetitions);
    run.comparison = { build: base.build, bounds, observed: inspect(references(trials), bounds) };
    save();
  }
  if (verify) {
    const bounds = limits(references(trials), repetitions);
    const more = mapScenarios((key) => (remote.includes(key) ? bounds[key].p50 * 0.3 : 0));
    // Controls surround the three injected series. Their results never tune the threshold.
    for (let i = 1; i <= 20; i++) {
      await collect("control");
      if ([3, 10, 17].includes(i)) await collect("slow", more);
    }
    const slowdown = inspect(
      trials.filter((t) => t.group === "slow").map((t) => t.series),
      bounds,
    );
    const controls = trials.filter((t) => t.group === "control");
    const falseSignals = controls.filter((t) => {
      const outcomes = inspect([t.series], bounds);
      return scenarios.some((key) => outcomes[key].flagged > 0);
    }).length;
    run.calibration = {
      slowdown,
      falseSignals,
      controls: controls.length,
      detected: remote.every((key) => slowdown[key].flagged === 3),
    };
    save();
  }
  process.stdout.write(`Rapport local dans ${folder}\n`);
});
