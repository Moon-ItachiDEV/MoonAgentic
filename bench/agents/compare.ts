// Local file reader only. No provider, agent process or network.
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { reference } from "../../apps/web/src/agent-bench/corpus.ts";
import { example } from "../../apps/web/src/agent-bench/example.ts";
import {
  InvalidExperiment,
  maxBytes,
  parseFile,
  template,
} from "../../apps/web/src/agent-bench/format.ts";
import { replay } from "../../apps/web/src/agent-bench/replay.ts";

const folder = path.join(
  "bench-results",
  "agents-" + new Date().toISOString().replaceAll(":", "-"),
);
function save(name: string, value: unknown) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(folder, name + ".json"), JSON.stringify(value, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
}
function read(file: string) {
  const meta = statSync(file);
  if (!meta.isFile() || meta.size > maxBytes) throw new InvalidExperiment("size");
  return parseFile(readFileSync(file, "utf8"));
}
async function main() {
  const [action, file, mark, ...rest] = process.argv.slice(2);
  if (action === "--freeze" && file && !mark) {
    const archive = await template(read(file));
    save("traces", archive);
    console.log(`Empreinte du référentiel ${archive.fingerprint}`);
  } else if (!action || (action === "--replay" && file && !rest.length)) {
    const value = action ? read(file!) : await example();
    const run = await replay(value, mark);
    if (!action) {
      save("missions", reference);
      save("traces", await template(reference));
      save("simulation", value);
    }
    save("rapport", run.report);
    save("identites", run.reveal());
    console.log(
      run.report.source === "synthetic"
        ? "Simulation déterministe. Aucun agent évalué."
        : "Relecture d’archives fournies.",
    );
    console.table(
      run.report.results.flatMap((r) =>
        r.byRole.map((s) => ({
          variante: r.slot,
          rôle: s.role,
          essais: s.attempts,
          échecs: s.failed,
          réussites: s.passedByRepeat.join(" / "),
          "durée médiane (ms)": s.durationMs?.median ?? "?",
          "durée MAD (ms)": s.durationMs?.mad ?? "?",
          interventions: s.corrections?.total ?? "?",
          "coûts inconnus": s.missingCosts,
        })),
      ),
    );
  } else throw new Error();
  console.log(`Résultats locaux dans ${folder}`);
}
try {
  await main();
} catch (e) {
  console.error(
    e instanceof InvalidExperiment
      ? `Fichier refusé (${e.problem}).`
      : "Vérifie le fichier et les arguments dans bench/agents/README.md.",
  );
  process.exitCode = 1;
}
