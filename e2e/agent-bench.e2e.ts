import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Page, Locator } from "playwright";
import { startE2e, type E2eEnv } from "./harness.ts";
import { byBtn, byDlg, withPage } from "./ui.ts";

let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({ prefix: "moon-agent-bench-" });
});
afterAll(() => env?.stop());
const bench = async (page: Page) => {
  await byBtn(page, /Comparer les agents/).click();
  const pane = byDlg(page, "Comparer les agents");
  await pane.getByText("Empreinte SHA-256", { exact: false }).first().waitFor();
  return pane;
};
async function download(page: Page, pane: Locator, label: string) {
  const event = page.waitForEvent("download");
  await byBtn(pane, label, true).click();
  const download = await event;
  const file = path.join(env.dir, download.suggestedFilename());
  await download.saveAs(file);
  return JSON.parse(readFileSync(file, "utf8"));
}
const file = (value: unknown) => ({
  name: "local.json",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(value)),
});
it("grades all 90 attempts offline on a 320px phone and keeps identities out of the report", () =>
  withPage(
    env,
    {
      path: "/reglages/agents",
      viewport: { width: 320, height: 780 },
      isMobile: true,
      hasTouch: true,
    },
    async (page, errors, context) => {
      const panel = await bench(page);
      const outbound: string[] = [];
      page.on("request", (r) => {
        if (/^https?:/.test(r.url()) && ["POST", "PUT"].includes(r.method()))
          outbound.push(r.method());
      });
      await context.setOffline(true);
      await byBtn(panel, "Essayer avec 15 missions").click();
      await panel.getByText(/Simulation avec erreurs/).waitFor();
      expect(await panel.locator(".bench-score").count()).toBe(2);
      expect(await panel.innerText()).not.toMatch(/Ambre|Indigo|USD/);
      for (const role of [
        "orchestrateur",
        "builder",
        "reviewer",
        "recherche",
        "tests",
        "redaction",
      ]) {
        await panel.getByLabel("Rôle évalué").selectOption(role);
        expect(await panel.locator("details").count()).toBe(6);
        expect(
          await panel.locator(".bench-view").evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1);
      }
      const vote = panel.getByLabel(/Avis à l’aveugle/);
      await vote.selectOption("A");
      const redacted = await download(page, panel, "Rapport sans noms ni réponses");
      expect(JSON.stringify(redacted)).not.toMatch(
        /Ambre|Indigo|expected|answers|initial|questions/,
      );
      expect(redacted.votes.redaction).toBe("A");
      expect(redacted.results.map((r: { rows: unknown[] }) => r.rows.length)).toEqual([45, 45]);
      await byBtn(panel, "Révéler les variantes").click();
      await panel.getByText(/Simulation Indigo/).waitFor();
      expect(await vote.isDisabled()).toBe(true);
      expect(await panel.innerText()).toContain("USD");
      await panel.locator("summary").first().click();
      await panel
        .getByText(/Attendu ·/)
        .first()
        .waitFor();
      expect(
        await panel.locator(".bench-view").evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      expect(outbound).toEqual([]);
      expect(errors).toEqual([]);
    },
  ));

it("freezes custom tasks, resets consent on budget change and refuses altered archives", () =>
  withPage(env, { path: "/reglages/agents" }, async (page, errors) => {
    const panel = await bench(page);
    const corpus = await download(page, panel, "Télécharger les missions");
    corpus.missions = corpus.missions.slice(0, 1);
    corpus.missions[0].title = "Essai local";
    corpus.missions[0].initial = "Texte privé sans données réelles";
    await panel
      .locator('input[type=file][aria-label="Charger mes missions"]')
      .setInputFiles(file(corpus));
    await panel.getByText(/Missions · 1 — Répétitions par variante · 3/).waitFor();
    expect(await panel.getByLabel(/Exiger ce référentiel/).isChecked()).toBe(true);
    const archive = await download(page, panel, "Télécharger la grille vierge");
    expect(archive.variants[0].samples).toHaveLength(3);
    await panel.getByText("Préparer un essai externe").click();
    const consent = panel.getByRole("checkbox", { name: /Je valide ce budget/ });
    const bundle = byBtn(panel, "Télécharger le dossier d’essai");
    expect(await bundle.isDisabled()).toBe(true);
    await panel.getByLabel("Budget total maximal").fill("0,12");
    await consent.check();
    await panel.getByLabel("Devise").selectOption("USD");
    expect(await consent.isChecked()).toBe(false);
    expect(await bundle.isDisabled()).toBe(true);
    await consent.check();
    const plan = await download(page, panel, "Télécharger le dossier d’essai");
    expect(plan).toMatchObject({
      calls: 6,
      budget: { micros: 120000, perCallMicros: 20000, currency: "USD" },
    });
    expect(JSON.stringify(plan)).not.toMatch(/expected|answers/);
    const upload = panel.locator('input[type=file][aria-label="Ouvrir des traces locales"]');
    const altered = structuredClone(archive);
    altered.corpus.missions[0].tests[0].expected = "altéré";
    await upload.setInputFiles(file(altered));
    await panel.getByText(/Comparaison refusée/).waitFor();
    await upload.setInputFiles(file(archive));
    await panel.getByText(/Archives fournies/).waitFor();
    expect(await panel.getByText(/Résultat absent · 3/).count()).toBe(2);
    expect(
      JSON.stringify(await download(page, panel, "Rapport sans noms ni réponses")),
    ).not.toContain("Texte privé");
    expect(errors).toEqual([]);
  }));
