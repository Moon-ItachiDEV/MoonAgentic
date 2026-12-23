// Only fixed test steps, never user text, paths, message frames or URLs. A page
// opened by withPage is already closed by the time Vitest reports the failure.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "playwright";
import { expect } from "vitest";

type Checkpoint =
  | "page ouverte"
  | `recherche à ${1366 | 390 | 320 | 768} px`
  | "raccourci de recherche envoyé"
  | "recherche ouverte"
  | "plan en cours reçu"
  | "pastille visible"
  | "progression vérifiée"
  | "livraison reprise"
  | "maquette chargée"
  | "panneau stabilisé"
  | "clic effectué"
  | "clic reçu";
const marks = new WeakMap<Page, { at: number; step: Checkpoint }[]>();
export function checkpoint(page: Page, step: Checkpoint) {
  if (!process.env.E2E_FAILURES) return;
  const list = marks.get(page) ?? [];
  list.push({ at: Date.now(), step });
  marks.set(page, list);
}

function revision() {
  const sha = process.env.GITHUB_SHA;
  if (sha && /^[0-9a-f]{40}$/i.test(sha)) return sha;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "local";
  }
}

export function recordFailure(page: Page) {
  const out = process.env.E2E_FAILURES;
  if (!out) return;
  try {
    const browser = page.context().browser();
    const steps = marks.get(page) ?? [];
    const trace = {
      revision: revision(),
      engine: browser?.browserType().name(),
      version: browser?.version(),
      scenario: expect.getState().currentTestName,
      viewport: page.viewportSize(),
      last: steps.at(-1)?.step,
      steps,
    };
    mkdirSync(out, { recursive: true });
    writeFileSync(
      path.join(out, `failure-${Date.now()}-${randomUUID()}.json`),
      JSON.stringify(trace, null, 2),
      { flag: "wx" },
    );
  } catch {
    console.warn("Chronologie du test indisponible.");
  }
}
