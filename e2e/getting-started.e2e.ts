import { afterAll, beforeAll, expect, it } from "vitest";
import type { Page } from "playwright";
import { join } from "node:path";
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { startE2e, type E2eEnv } from "./harness.ts";
import { withPage, byBtn, byDlg, addProject, DESK, IPHONE } from "./ui.ts";
let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({ prefix: "moon-welcome-" });
});
afterAll(() => env?.stop());

/** Opens the first steps from Réglages › Général, where they stay once there is a project. */
async function fromSettings(page: Page) {
  await page.goto(new URL("/reglages/general", env.url).href);
  await page
    .locator(".it.ro", { hasText: /Premiers pas|First steps/ })
    .getByRole("button", { name: /^(Ouvrir|Open)/ })
    .click();
}

it("lets ten fresh visitors finish a simulated mission, retry the refusal and erase every local choice without a transmission", async () => {
  const real = join(env.dir, "untouched");
  mkdirSync(real);
  writeFileSync(join(real, "reponse.ts"), "private 41");
  for (let i = 0; i < 10; i++) {
    const opts =
      i % 2
        ? DESK
        : { ...IPHONE, viewport: { width: i === 0 ? 320 : 390, height: i === 0 ? 640 : 844 } };
    await withPage(env, opts, async (page, errors) => {
      const messages: string[] = [];
      page.on("websocket", (w) => w.on("framesent", (e) => messages.push(String(e.payload))));
      await page.reload();
      await page.locator("#scr[data-connected=yes]").waitFor();
      await byBtn(page, /Premiers pas/).click();
      const dialog = byDlg(page, "Premiers pas");
      const text = "SECRET_test(" + i + "). Corrige la réponse pour obtenir 42";
      await dialog.getByLabel("Consigne d’essai").fill(text);
      await byBtn(dialog, "Envoyer à l’agent simulé").click();
      await byBtn(dialog, "Comprendre la demande").click();
      await dialog.getByText(/Une publication rend/).waitFor();
      await byBtn(dialog, "Refuser la publication").click();
      await byBtn(dialog, "41", true).click();
      await dialog.getByText(/ligne retirée/).waitFor();
      await byBtn(dialog, "42", true).click();
      await dialog.getByText("Trois missions terminées").waitFor();
      expect(await dialog.getByText(/reponse = 42/).count()).toBe(1);
      await byBtn(dialog, /Rejouer · Refuser/).click();
      await byBtn(dialog, "Refuser la publication").click();
      await byBtn(dialog, "Effacer le projet d’essai").click();
      await dialog.getByText("Projet de démonstration effacé").waitFor();
      await byBtn(dialog, "Recréer le projet").click();
      expect(await dialog.getByLabel("Consigne d’essai").inputValue()).toBe("");
      expect(
        await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
      ).not.toContain("SECRET_test");
      expect(messages.join(" ")).not.toMatch(
        /SECRET_test|thread\.create|permission\.respond|agent\.discover|first\.check|project\.create|thread\.send/,
      );
      expect(
        await dialog.locator(".detail-page").evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThan(2);
      expect(errors).toEqual([]);
    });
  }
  expect(readdirSync(real)).toEqual(["reponse.ts"]);
  expect(readFileSync(join(real, "reponse.ts"), "utf8")).toEqual("private 41");
}, 120000);

it(
  "runs each requested check in isolation, refuses a session until confirmed and prepares a redacted report",
  () =>
    withPage(env, DESK, async (page, errors) => {
      const actions: string[] = [];
      page.on("websocket", (w) =>
        w.on("framesent", (e) => {
          const m = JSON.parse(String(e.payload));
          if (m.type === "first.check") actions.push(m.step);
        }),
      );
      const project = join(env.dir, "prive-interne");
      mkdirSync(project);
      await byBtn(page, /Premiers pas/).waitFor();
      await addProject(page, project);
      // With a project, the home is the user's own again: the first steps stay in the settings.
      await page.goto(new URL("/", env.url).href);
      await page.locator("#scr[data-connected=yes]").waitFor();
      await page.locator(".greet h1").waitFor();
      expect(await byBtn(page, /Premiers pas/).count()).toBe(0);
      await fromSettings(page);
      const desk = byDlg(page, "Premiers pas");
      await byBtn(desk, "Vérifier la configuration").click();
      await desk.getByLabel("Agent à vérifier").selectOption("demo");
      for (const step of ["Dossier du projet", "Droits du projet", "Agent disponible"]) {
        const area = desk.getByRole("region", { name: step, exact: true });
        await byBtn(area, /^Vérifier/).click();
        await area.getByText("Vérifié", { exact: true }).waitFor();
      }
      await byBtn(desk, /Vérifier · Session/).click();
      await byBtn(desk, "Annuler", true).click();
      expect(actions).toEqual(["folder", "access", "agent"]);
      await byBtn(desk, /Vérifier · Session/).click();
      await byBtn(desk, "Lancer le test de session").click();
      await desk
        .getByRole("region", { name: "Session de l’agent" })
        .getByText("Vérifié", { exact: true })
        .waitFor();
      await byBtn(desk, "Revérifier · Dossier du projet").click();
      await expect.poll(() => actions).toEqual(["folder", "access", "agent", "session", "folder"]);
      const report = await desk.locator("pre:visible").innerText();
      expect(report).not.toMatch(/prive-interne|demo|https?|token|home|\\\\/i);
      expect(report.match(/Vérifié/g)).toHaveLength(4);
      expect(errors).toEqual([]);
    }),
  60000,
);

it("keeps the in-memory exercise and its diagnostics readable when the language changes on a 320px screen", () =>
  withPage(
    env,
    { ...IPHONE, viewport: { width: 320, height: 640 } },
    async (page, errors, context) => {
      await page.evaluate(() => {
        localStorage.setItem("moonagentic.language", "en");
        localStorage.setItem("moonagentic.pseudo", "1");
      });
      await fromSettings(page);
      const desk = byDlg(page, /First steps/);
      const fits = async () =>
        expect(
          await desk.locator(".detail-page").evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThan(2);
      const original = "Corrige le mot Énergie · " + "x".repeat(155);
      await desk.getByLabel(/Practice instruction/).fill(original);
      await byBtn(desk, /Send to the simulated/).tap();
      await byBtn(desk, /Explain the request/).tap();
      await desk.getByText(/Publishing makes files/).waitFor();
      await fits();
      await byBtn(desk, /Check setup/).tap();
      const report = desk.locator("pre:visible");
      await report.filter({ hasText: /startup diagnostics/ }).waitFor();
      expect(await report.innerText()).not.toContain(original);
      await fits();
      await byBtn(desk, /Try the demo mission/).tap();
      const other = await context.newPage();
      await other.goto(page.url());
      await other.evaluate(() => localStorage.setItem("moonagentic.language", "fr"));
      const fr = byDlg(page, /Premiers pas/);
      await fr.getByText(/Une publication rend/).waitFor();
      expect(await fr.innerText()).toContain(original);
      await byBtn(fr, /Refuser la publication/).tap();
      await fr.getByText(/reponse = 42/).waitFor();
      await byBtn(fr, "42", true).tap();
      await fr.getByText(/Trois missions terminées/).waitFor();
      expect(errors).toEqual([]);
    },
  ));
