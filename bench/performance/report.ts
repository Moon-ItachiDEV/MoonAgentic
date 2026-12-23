import type { Run } from "./run.bench.ts";
import { scenarios, limits, remote, inspect, type Sample } from "./metrics.ts";

const fmt = (n: number) => n.toFixed(1).replace(".", ",");
const names = {
  commands: "Suggestion",
  search: "Recherche",
  jump: "Extrait",
  relay: "Téléphone",
  projects: "Filtre",
};
const fields: Record<keyof Sample, string> = {
  dom: "Action → document",
  inputToSocket: "Action → demande",
  hold: "Attente injectée observée",
  roundTrip: "Transport et traitement serveur",
  receiveToDom: "Réception → document",
  nextFrame: "Document → deuxième image demandée",
  driverBefore: "Automate avant l’action",
  driverAfter: "Automate après le document",
  longCount: "Tâches longues (nombre)",
  longMs: "Tâches longues (durée)",
  nodes: "Éléments",
  items: "Messages montés",
  htmlBytes: "Document HTML (octets)",
};
export function report(run: Run) {
  const { environment: e, trials, calibration, comparison } = run;
  const baseline = trials.filter((t) => t.group === "reference").map((t) => t.series);
  const lines = [
    "# Parcours MoonAgentic",
    "",
    run.started,
    "",
    `Version ${run.build.revision ?? "hors dépôt"} · Web ${run.build.webHash}`,
    "",
    `${e.platform} · ${e.hardware} · ${e.browser} · Node ${e.runtime}`,
    "",
    `Corpus v${e.workload.version}, ${e.workload.exchanges} échanges, ${e.workload.projects} projets. ${e.repetitions} mesures par série après chauffe. Attente réseau simulée de ${e.holdMs} ms avant émission sur les trois parcours distants.`,
    "",
    "Toutes les durées sont en ms. La cible principale est la médiane de l’action à la mutation du document. La seconde image est une approximation. Un écart isolé demande une nouvelle mesure.",
    "",
  ];
  if (comparison) {
    lines.push(
      `## Évolution depuis ${comparison.build.revision ?? comparison.build.webHash}`,
      "",
      "| Parcours | Médiane initiale | Seuil | Médianes actuelles | Signal |",
      "|---|---:|---:|---|---|",
    );
    for (const key of scenarios) {
      const b = comparison.bounds[key],
        o = comparison.observed[key];
      lines.push(
        `| ${names[key]} | ${fmt(b.p50)} | ${fmt(b.limit)} | ${o.p50.map(fmt).join(" · ")} | ${o.verdict} |`,
      );
    }
    lines.push("");
  }
  if (baseline.length >= 3) {
    const bounds = limits(baseline, e.repetitions);
    lines.push(
      "## Seuils et témoins",
      "",
      "| Parcours | Médiane initiale | Écart absolu médian | Seuil | Témoins au-dessus | Injections détectées |",
      "|---|---:|---:|---:|---:|---:|",
    );
    const controls = trials.filter((t) => t.group === "control");
    for (const key of scenarios) {
      const b = bounds[key];
      const flagged = inspect(
        controls.map((t) => t.series),
        bounds,
      )[key].flagged;
      const positive =
        calibration && remote.includes(key) ? calibration.slowdown[key].flagged + "/3" : "—";
      lines.push(
        `| ${names[key]} | ${fmt(b.p50)} | ${fmt(b.mad)} | ${fmt(b.limit)} | ${controls.length ? flagged + "/" + controls.length : "—"} | ${positive} |`,
      );
    }
    if (calibration)
      lines.push(
        "",
        `${calibration.falseSignals} série(s) témoin signalée(s) sur ${calibration.controls}. Cibles de calibration ${calibration.detected && calibration.falseSignals <= 1 ? "atteintes" : "à revoir"}.`,
      );
  }
  trials.forEach(({ summary, group, moreMs }, i) => {
    lines.push(
      "",
      `## Série ${i + 1} · ${{ reference: "référence", control: "témoin", slow: "injection de 30 %" }[group]}`,
    );
    for (const key of scenarios) {
      lines.push(
        "",
        `### ${names[key]}${moreMs[key] ? " · +" + fmt(moreMs[key]!) + " ms" : ""}`,
        "",
        "| Mesure | Médiane | P95 | Écart absolu médian | Min | Max |",
        "|---|---:|---:|---:|---:|---:|",
      );
      for (const [field, d] of Object.entries(summary[key])) {
        lines.push(
          `| ${fields[field as keyof Sample]} | ${[d.p50, d.p95, d.mad, d.min, d.max].map(fmt).join(" | ")} |`,
        );
      }
    }
  });
  return lines.join("\n") + "\n";
}
