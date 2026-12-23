// A quota that runs out, in the built app against a real server: the project's « Modèle de
// secours » takes over at once and says so above the composer; « Attendre » puts the thread
// back on its own model, to start again by itself once the quota is reset.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type E2eEnv, shots, startE2e, writeFiles } from "./harness.ts";
import * as ui from "./ui.ts";

const { byBtn, byDlg, bySwitch, gone, poll, say, shot } = ui;
let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({
    prefix: "moonagentic-quota-e2e-",
    prepare: ({ dir }) => ({ MOONAGENTIC_DEMO_QUOTA_FILE: path.join(dir, "spent.txt") }),
  });
});
afterAll(() => env?.stop());

describe("a quota that runs out", () => {
  it("goes on with the fallback model, and « Attendre » waits for the reset instead", () =>
    ui.withPage(env, undefined, async (page, errors) => {
      const project = path.join(env.dir, "secours");
      writeFiles(project, { "README.md": "# Démo\n" });
      writeFileSync(path.join(env.dir, "spent.txt"), "precis\n");
      await ui.addProject(page, project, false);
      await byBtn(page, "Paramètres du projet").click();
      const dialog = byDlg(page, "Paramètres du projet");
      const resume = bySwitch(dialog, "Reprendre les fils quand les quotas sont remis à zéro");
      await resume.click();
      await poll(() => resume.getAttribute("aria-checked")).toBe("true");
      await byBtn(dialog, /^Modèle de secours/).click();
      // Its page takes the place of « Général » in the window.
      await bySwitch(dialog, "Passer au secours").click();
      // Its models are read on asking, as no thread used it yet.
      const read = byBtn(dialog.locator(".gl2", { hasText: /^Agent de démo/ }), "Lire ses modèles");
      if (await read.isVisible()) await read.click();
      const fast = byBtn(dialog, "Démo rapide").first();
      await fast.click();
      await poll(() => fast.getAttribute("aria-pressed")).toBe("true");
      const refresh = byBtn(dialog.locator(".gl2", { hasText: /^Agent de démo/ }), "Actualiser");
      await refresh.click();
      await refresh.waitFor();
      await poll(() => fast.getAttribute("aria-pressed")).toBe("true");
      await byBtn(dialog, "Simuler une limite").click();
      const forecast = byDlg(page, "Simuler une limite");
      await poll(() => forecast.locator("section").count()).toBe(6);
      await forecast.getByLabel("Supposer tous les quotas inconnus").check();
      await forecast.getByText(/^Simulation du/).waitFor();
      await byBtn(forecast, "Fermer la simulation").click();
      await poll(() => fast.getAttribute("aria-pressed")).toBe("true");
      await shot(page, "secours-reglage");
      await byBtn(dialog, "Général", true).first().click();
      await byBtn(dialog, /^Modèle de secours.*Démo rapide/).waitFor();
      if (shots) {
        await byBtn(dialog, /^Modèle de secours/).scrollIntoViewIfNeeded();
        await shot(page, "secours-projet");
      }
      await page.keyboard.press("Escape");
      await ui.directThread(page);
      await ui.ready(page);
      await ui.pickAgent(page);
      await ui.setAccess(page, /Accès complet/);
      await say(page, "Corrige le test");
      const bar = page.locator(".fbc");
      await bar.getByText("Démo rapide prend le relais").waitFor({ timeout: 30_000 });
      await bar.getByText(/Quota Démo précis fini · retour (demain )?à \d\d:\d\d/).waitFor();
      await page
        .getByText("Tu as été interrompu : reprends là où tu t'es arrêté.", { exact: true })
        .waitFor();
      await page.getByText("C'est fait, la réponse vaut 42.").waitFor({ timeout: 20_000 });
      await shot(page, "secours-fil");
      await byBtn(bar, "Attendre").click();
      await bar.getByText(/^Reprend (demain )?à \d\d:\d\d/).waitFor({ timeout: 20_000 });
      await bar.getByText("Quota Démo précis fini").waitFor();
      await shot(page, "secours-attente");
      await byBtn(bar, "Annuler").click();
      await gone(bar);
      expect(errors).toEqual([]);
    }));
});
