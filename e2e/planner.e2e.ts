// The Planner in the built app against a real server: a task is written down, leaves through
// the project's coordinator, which opens its thread, and comes back on its card.
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Locator } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type E2eEnv, initE2eGitRepo, startE2e } from "./harness.ts";
import * as ui from "./ui.ts";

const { addProject, byBtn, byDlg, byItem, byNav, byRadio, DESK, gone, IPHONE, poll, shot } = ui;
const IPAD = { viewport: { width: 1024, height: 768 }, hasTouch: true };
let env: E2eEnv;
let projectUrl = "";

beforeAll(async () => {
  let repo = "";
  env = await startE2e({
    prefix: "moonagentic-planner-e2e-",
    prepare: ({ dir }) => {
      repo = path.join(dir, "atelier");
      mkdirSync(repo, { recursive: true });
      initE2eGitRepo(repo);
    },
  });
  await ui.withPage(env, DESK, async (page) => {
    await addProject(page, repo, false);
    // Its coordinator, on the demo agent: a planned task leaves through it.
    await byBtn(page, /^Modèle du coordinateur : /).click();
    const models = byDlg(page, "Modèle", true);
    const demo = byRadio(models.getByRole("group", { name: "Agent de démo", exact: true })).first();
    // The demo agent is listed once « Tous » is picked; no poll outside a test.
    for (let i = 0; i < 100 && !(await demo.count()); i++) {
      const all = byBtn(models, "Tous", true);
      if (await all.count()) await all.click();
      await page.waitForTimeout(100);
    }
    await demo.click();
    await byBtn(page, "Activer le coordinateur").click();
    await byBtn(page, "Utiliser mes outils").waitFor();
    projectUrl = page.url();
  });
});
afterAll(() => env?.stop());

const note = (scope: Locator | import("playwright").Page) =>
  scope.getByLabel("Ce qu'il faut faire");

describe("Planner", () => {
  it.each([DESK, { viewport: { width: 320, height: 692 }, hasTouch: true, isMobile: true }])(
    "selects one day by keyboard and keeps it visible at $viewport.width px",
    (size) =>
      ui.withPage(env, { ...size, path: "/planner/agenda" }, async (page, errors) => {
        const week = page.getByRole("radiogroup", { name: "Jour" });
        const days = week.getByRole("radio");
        await poll(() => days.count()).toBe(7);
        const selected = week.getByRole("radio", { checked: true });
        await week.evaluate((group) => {
          group.addEventListener("focusin", (event) => {
            if ((event.target as Element).matches(':focus-visible:not([aria-checked="true"])'))
              group.dataset.earlyFocus = "1";
          });
        });
        await selected.focus();
        for (const [key, index] of [
          ["Home", 0],
          ["ArrowLeft", 6],
          ["ArrowRight", 0],
          ["ArrowDown", 1],
          ["ArrowUp", 0],
          ["End", 6],
        ] as const) {
          await page.keyboard.press(key);
          await poll(() =>
            days.evaluateAll((elements, i) => {
              const el = elements[i]!;
              const { left, right } = el.getBoundingClientRect();
              return (
                el === document.activeElement &&
                left >= 0 &&
                right <= innerWidth &&
                el.getAttribute("aria-checked") === "true" &&
                el.tabIndex === 0 &&
                elements.filter((x) => x.getAttribute("aria-checked") === "true").length === 1 &&
                elements.filter((x) => x.tabIndex === 0).length === 1
              );
            }, index),
          ).toBe(true);
        }
        // Pick a weekday other than today and keep it through a return to this week.
        const index = (await days.nth(3).getAttribute("aria-current")) ? 4 : 3;
        await days.nth(index).click();
        await poll(() => days.nth(index).getAttribute("aria-checked")).toBe("true");
        const original = await selected.getAttribute("aria-label");
        const trigger = page.locator(".pnmb");
        const focused = (target: Locator) =>
          poll(() => target.evaluate((t) => t === document.activeElement)).toBe(true);
        for (const dir of ["suivante", "précédente"] as const) {
          await trigger.focus();
          await page.keyboard.press("Enter");
          await focused(byItem(page, "Semaine précédente"));
          await page.keyboard.press(dir === "suivante" ? "End" : "Home");
          await focused(byItem(page, `Semaine ${dir}`));
          await page.keyboard.press("Enter");
          await focused(days.nth(index));
          expect(await days.nth(index).getAttribute("aria-checked")).toBe("true");
          const day = await selected.getAttribute("aria-label");
          expect(day).toMatch(/\d{4}/);
          expect(day === original).toBe(dir === "précédente");
        }
        await trigger.focus();
        await page.keyboard.press("Enter");
        await page.keyboard.press("ArrowDown");
        await focused(byItem(page, "Aujourd'hui"));
        await page.keyboard.press("Escape");
        await focused(trigger);
        expect(await week.getAttribute("data-early-focus")).toBeNull();
        expect(errors).toEqual([]);
      }),
  );

  it("keeps a task without a date, then sends it to the coordinator, which opens its thread", () =>
    ui.withPage(env, { ...DESK, path: "/planner" }, async (page, errors) => {
      // The menu names the page; the page itself never writes its own name.
      await byNav(page, "Pages").getByRole("button", { name: "Planner" }).waitFor();
      expect(await page.locator("#main").getByText("Planner", { exact: true }).count()).toBe(0);

      await byBtn(page, "Planifier une tâche").click();
      const sheet = byDlg(page, "Nouvelle tâche", true);
      // Nothing to plan yet: the button waits for words.
      expect(await byBtn(sheet, "Planifier", true).getAttribute("aria-disabled")).toBe("true");
      await note(sheet).fill("/ouvre Ranger les branches");
      await byBtn(sheet, /^Jour/).click();
      await byItem(page, "Sans date").click();
      await sheet.getByRole("radio", { name: "Haute" }).click();
      await shot(page, "bureau-sans-date", 400);
      await byBtn(sheet, "Ajouter", true).click();
      await gone(sheet);

      // « À faire »: no hour, a priority badge.
      const todo = page.locator(".pnrow", { hasText: "Ranger les branches" });
      await todo.getByText("Haute").waitFor();
      await shot(page, "bureau-a-faire", 600);

      // Its menu holds what can be done now, and nothing else.
      await byBtn(todo, "Actions").click();
      const menu = page.getByRole("menu", { name: "/ouvre Ranger les branches" });
      expect(await menu.getByRole("menuitem").allInnerTexts()).toEqual([
        "Horaires et dépendances",
        "Lancer maintenant",
        "Choisir une date",
        "Priorité haute",
        "Priorité moyenne",
        "Priorité basse",
        "Supprimer",
      ]);
      await shot(page, "bureau-menu", 300);
      await byItem(menu, "Lancer maintenant").click();

      // It leaves through the coordinator, which opens its thread; the card follows it.
      const card = page.locator(".pnc", { hasText: "Ranger les branches" });
      await card.waitFor();
      await poll(() => card.getAttribute("class"), { timeout: 20_000 }).toContain("st-done");
      await shot(page, "bureau-terminee", 600);
      await card.click();
      await page.waitForURL(/\/t\/|\/f\//);
      await page.getByText("Ranger les branches").first().waitFor();
      expect(errors.map(String)).toEqual([]);

      // In the coordinator's conversation the message is signed by the Planner.
      await page.goto(projectUrl);
      await page.getByText("Planner · tâche planifiée").waitFor();
      await shot(page, "bureau-coordinateur", 300);
    }));

  it(
    "compares load without writing, rejecting a superseded move on the second screen",
    () =>
      ui.withPage(env, { ...DESK, path: "/planner" }, async (page) => {
        const other = await page.context().newPage();
        try {
          await other.setViewportSize({ width: 320, height: 680 });
          await other.goto(page.url());
          const first = "Simulation de la charge";
          const second = "Autre départ";
          for (const [p, text] of [
            [page, first],
            [other, second],
          ] as const) {
            await byBtn(p, "Planifier une tâche").click();
            const sheet = byDlg(p, "Nouvelle tâche", true);
            await note(sheet).fill(text);
            await byBtn(sheet, /^Jour/).click();
            await byItem(p, "Demain").click();
            await byBtn(sheet, "Planifier", true).click();
            await gone(sheet);
            await p.locator(".pnc", { hasText: text }).first().waitFor();
          }
          const inspect = async (p: typeof page) => {
            await byBtn(p.locator(".pnc", { hasText: first }).first(), "Actions").click();
            await byItem(p, "Horaires et dépendances").click();
            const dlg = byDlg(p, "Horaires et dépendances", true);
            await dlg.getByText("Comparer la charge", { exact: true }).waitFor();
            const date = dlg.getByLabel("Autre horaire sur cet appareil");
            const submit = byBtn(dlg, "Confirmer le déplacement");
            return { dlg, date, submit };
          };
          const a = await inspect(page);
          const b = await inspect(other);
          const actual = await a.date.inputValue();
          const day = actual.slice(0, 11);
          await a.date.fill(day + "11:17");
          await b.date.fill(day + "11:19");
          for (const { dlg, submit } of [a, b]) {
            await dlg.getByText(/Horaire proposé/).waitFor();
            expect(await dlg.getByText(/Horaire actuel/).count()).toBe(1);
            expect(await submit.isEnabled()).toBe(true);
          }
          expect(await other.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
          await a.submit.click();
          await gone(a.dlg);
          await b.dlg.getByText(/La tâche a changé sur un autre appareil/).waitFor();
          expect(await b.submit.isDisabled()).toBe(true);
          await byBtn(b.dlg, "Fermer", true).click();
          await gone(b.dlg);
          const reopened = await inspect(other);
          expect(await reopened.date.inputValue()).toBe(day + "11:17");
          await byBtn(reopened.dlg, "Fermer", true).click();
          for (const title of [first, second]) {
            const task = page.locator(".pnc", { hasText: title }).first();
            await byBtn(task, "Actions").click();
            await byItem(page, "Supprimer").click();
            await gone(task);
          }
        } finally {
          await other.close();
        }
      }),
    60_000,
  );

  it("plans a task at its hour, pauses it, takes it up again and deletes it", () =>
    ui.withPage(env, { ...IPAD, path: "/planner" }, async (page, errors) => {
      await byBtn(page, "Planifier une tâche").click();
      const sheet = byDlg(page, "Nouvelle tâche", true);
      await note(sheet).fill("Lance les tests et corrige ce qui échoue");
      await byBtn(sheet, /^Heure/).click();
      await sheet.getByRole("listbox", { name: "Heure" }).waitFor();
      // A click on a notch turns the wheel to it, and the row says the hour.
      await sheet
        .getByRole("listbox", { name: "Heure" })
        .getByRole("option", { name: "07" })
        .click();
      await sheet
        .getByRole("listbox", { name: "Minutes" })
        .getByRole("option", { name: "30" })
        .click();
      await byBtn(sheet, /^Heure\s*07:30/).waitFor();
      await shot(page, "ipad-planifier", 500);
      // A small window: it never takes the whole height.
      const box = await sheet.boundingBox();
      expect(box && box.height < 560).toBe(true);
      await byBtn(sheet, /^Répéter/).click();
      await byItem(page, "Tous les jours").click();
      await byBtn(sheet, "Planifier", true).click();
      await gone(sheet);

      const card = page.locator(".pnc", { hasText: "Lance les tests" }).first();
      await card.getByText("Chaque jour").waitFor();
      await card.getByText("07:30").waitFor();
      await shot(page, "ipad-agenda", 700);
      await byBtn(card, "Actions").click();
      const menu = page.getByRole("menu", { name: "Lance les tests et corrige ce qui échoue" });
      expect(await menu.getByRole("menuitem").allInnerTexts()).toEqual([
        "Horaires et dépendances",
        "Lancer maintenant",
        "Mettre en pause",
        "Supprimer la série",
      ]);
      await byItem(menu, "Horaires et dépendances").click();
      const plan = page.getByRole("dialog", { name: "Horaires et dépendances" });
      await plan.getByText(/Calendrier de l’hôte/).waitFor();
      expect(await plan.getByText(/ici.*sur l’hôte/).count()).toBe(5);
      await byBtn(plan, "Liste", true).click();
      await plan.getByText("Aucune tâche bloquante").waitFor();
      await byBtn(plan, "Fermer", true).click();
      await gone(plan);
      await byBtn(card, "Actions").click();
      await byItem(menu, "Mettre en pause").click();
      await card.getByText("En pause").waitFor();
      await byBtn(card, "Reprendre", true).click();
      await card.getByText("Chaque jour").waitFor();
      await byBtn(card, "Actions").click();
      await byItem(page, "Supprimer la série").click();
      await gone(page.locator(".pnc", { hasText: "Lance les tests" }));
      expect(errors.map(String)).toEqual([]);
    }));

  it("has its tab in the phone's bottom bar, where the artifacts were", () =>
    ui.withPage(env, IPHONE, async (page, errors) => {
      const tabs = byNav(page, "Sections");
      expect(await tabs.getByRole("button").allInnerTexts()).toEqual([
        "Nouveau",
        "Projets",
        "Bots",
        "Planner",
      ]);
      await tabs.getByRole("button", { name: "Planner" }).click();
      await shot(page, "telephone-onglet", 400);
      await byItem(page, "Tout le Planner").click();
      await page.waitForURL(/\/planner$/);
      await shot(page, "telephone-apercu", 900);

      // « Nouvelle tâche » is a page pushed from the right: its action sits at the top.
      await byBtn(page, "Planifier une tâche").click();
      const sheet = byDlg(page, "Nouvelle tâche", true);
      await byBtn(sheet, "Planifier", true).waitFor();
      await shot(page, "telephone-nouvelle-tache", 900);
      await ui
        .poll(async () => {
          const box = await sheet.boundingBox();
          return !!box && Math.abs(box.x) < 1;
        })
        .toBe(true);
      const fits = await sheet.evaluate((el) => {
        const title = el.querySelector(".pntt")?.getBoundingClientRect();
        const action = el.querySelector(".pnok")?.getBoundingClientRect();
        return !!title && !!action && title.right <= action.left;
      });
      expect(fits).toBe(true);
      expect(await ui.scrollWidth(page)).toBeLessThanOrEqual(390);
      await byBtn(sheet, "Retour").click();
      await gone(sheet);

      // The day's card leads to the agenda, and « back » to the home page.
      await page.locator(".pnhero").click();
      await page.waitForURL(/\/planner\/agenda$/);
      await page.locator("#top").getByText("Agenda", { exact: true }).waitFor();
      await shot(page, "telephone-agenda", 700);
      await byBtn(page, "Retour").click();
      await page.waitForURL(/\/planner$/);
      expect(errors.map(String)).toEqual([]);
    }));

  it("previews a seven-stage procedure before one confirmed request and never saves bindings", () =>
    ui.withPage(env, { ...IPHONE, path: "/planner", raw: true }, async (page, errors) => {
      const sent: string[] = [],
        received: string[] = [];
      page.on("websocket", (s) => {
        s.on("framesent", (f) => sent.push(String(f.payload)));
        s.on("framereceived", (f) => received.push(String(f.payload)));
      });
      const dest = new URL(env.url);
      dest.pathname = "/planner";
      await page.goto(dest.href);
      await byBtn(page, "Procédures", true).click();
      const form = byDlg(page, "Procédures", true);
      await form.getByLabel("Projet destinataire").selectOption({ index: 1 });
      await form.getByLabel("Objectif commun").fill("Livraison privée Z-987");
      await byBtn(form, "Enregistrer le modèle 1", true).click();
      await form.getByText("Modèle 1 enregistré sur cet appareil.").waitFor();
      const local = await page.evaluate(() =>
        localStorage.getItem("moonagentic.planner.procedures"),
      );
      expect(local).toBeTruthy();
      expect(local).not.toContain("Z-987");
      await byBtn(form, "Prévisualiser la procédure").click();
      const preview = byDlg(page, "Aperçu de la procédure", true);
      await poll(() => preview.getByText(/Pause manuelle/).count()).toBe(2);
      expect(sent.some((x) => x.includes("planner.procedure"))).toBe(false);
      await byBtn(preview, "Créer les 7 tâches").click();
      await gone(preview);
      await poll(() => received.some((x) => x.includes("Z-987"))).toBe(true);
      expect(sent.filter((x) => x.includes("planner.procedure"))).toHaveLength(1);
      expect(errors.map(String)).toEqual([]);
    }));
});
