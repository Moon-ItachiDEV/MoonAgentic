// Core thread flows against the built app, real server, and demo agent: published artifacts,
// message queue, decision cards, mid-turn agent stops, hostile agent answer containment, and
// thread plan display on phone and desktop.
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { BrowserContext, FrameLocator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composerOf, type E2eEnv, shots, startE2e, writeFiles } from "./harness.ts";
import { checkpoint } from "./checkpoints.ts";
import { VOICE_CANCEL_GUARD_MS } from "../apps/web/src/dictation.ts";
import * as ui from "./ui.ts";

const { byBtn, byChoice, byDlg, byHeading, byRegion, gone, poll, ready, say, withPage } = ui;
const card = (page: Page) => page.locator(".dc");
const tapSend = async (page: Page, text: string) => {
  await composerOf(page).fill(text);
  await byBtn(page, "Envoyer", true).tap();
};
const stopTrailingTurn = async (page: Page) => {
  const stop = byBtn(page, "Arrêter");
  if (await stop.count()) {
    await stop.click();
    await gone(stop);
  }
  await gone(card(page));
};
const snap = async (page: Page, name: string, waitMs = 400) => {
  if (!shots) return;
  await page.mouse.move(0, 0);
  await ui.shot(page, name, waitMs);
};
const settled = (loc: ReturnType<Page["locator"]>) =>
  loc.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));

describe("thread flows", () => {
  let env: E2eEnv;
  beforeAll(async () => {
    env = await startE2e({ prefix: "moonagentic-flows-e2e-" });
  });
  afterAll(() => env?.stop());

  const withProjectThread = (
    name: string,
    files: Record<string, string>,
    fn: (page: Page, composer: ReturnType<typeof composerOf>) => Promise<void>,
  ) =>
    withPage(env, undefined, async (page) => {
      const project = path.join(env.dir, name);
      mkdirSync(project, { recursive: true });
      writeFiles(project, files);
      await ui.addProject(page, project);
      await ready(page);
      await ui.pickAgent(page);
      await fn(page, composerOf(page));
    });

  describe("published artifacts", () => {
    const TITLE = "Maquette de l'accueil";
    let threadPath: string;
    const shownPage = async (page: Page) => {
      const sheet = byDlg(page, TITLE);
      const frame = sheet.frameLocator("iframe");
      await byHeading(frame, TITLE).waitFor();
      await frame.locator("#lance").waitFor();
      checkpoint(page, "maquette chargée");
      // A click can land on the moving frame rather than the button inside.
      await sheet.evaluate(async (dialog) => {
        const paint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        await paint();
        await paint();
        await Promise.allSettled(
          dialog
            .getAnimations()
            .filter((a) => a.effect?.getTiming().iterations !== Infinity)
            .map((a) => a.finished),
        );
        await paint();
        await paint();
      });
      checkpoint(page, "panneau stabilisé");
      return { sheet, frame };
    };
    const touchNull = async (page: Page, frame: FrameLocator) => {
      await byBtn(frame, "Toucher").click();
      checkpoint(page, "clic effectué");
      await byBtn(frame, "Touché").waitFor();
      checkpoint(page, "clic reçu");
      // The inline preview and the dialog can be open at the same time.
      const origin = await frame.locator("body").evaluate(() => window.origin);
      expect(origin).toBe("null");
    };

    it(
      "shows a card in the conversation that opens the page, version by version",
      () =>
        withPage(env, { raw: true }, async (page, errors) => {
          const outside: string[] = [];
          page.on("request", (req) => {
            if (!req.url().startsWith(env.origin) && !req.url().startsWith("data:"))
              outside.push(req.url());
          });
          await page.goto(env.url);
          await composerOf(page).waitFor();
          await ui.pickAgent(page);
          await say(page, `/publie ${TITLE}`);
          const btn = byBtn(page, `Ouvrir l'artefact ${TITLE}`);
          await btn.waitFor();
          threadPath = new URL(page.url()).pathname;
          expect(await btn.textContent()).toContain("Page HTML");
          const inlineFrame = page.frameLocator(`iframe[title="Aperçu de ${TITLE}"]`);
          await byHeading(inlineFrame, TITLE).waitFor();
          await touchNull(page, inlineFrame);
          await snap(page, "publie-carte", 0);
          await byBtn(page, `Réduire l'aperçu de ${TITLE}`).click();
          await page.locator(`iframe[title="Aperçu de ${TITLE}"]`).waitFor({ state: "detached" });
          await byBtn(page, `Afficher l'aperçu de ${TITLE}`).click();
          await byHeading(inlineFrame, TITLE).waitFor();
          await btn.click();
          const { sheet, frame } = await shownPage(page);
          await touchNull(page, frame);
          await snap(page, "publie-apercu", 0);
          await byBtn(sheet, "Fermer", true).click();
          const said = (await page
            .locator(".md")
            .filter({ hasText: "artifact_id" })
            .last()
            .textContent())!;
          const id = /"artifact_id": "([\w-]+)"/.exec(said)?.[1];
          expect(id).toBeTruthy();
          await say(page, `/publie ${TITLE} # ${id}`);
          await page.getByText("Page HTML · version 2").waitFor();
          await btn.last().click();
          const again = await shownPage(page);
          await again.frame.getByText("Version suivante").waitFor();
          await byBtn(again.sheet, "Version").click();
          const versions = ui.byMenu(page, "Version");
          await byChoice(versions, /^Version 2 · actuelle/).waitFor();
          await snap(page, "publie-versions", 0);
          await byChoice(versions, /^Version 1/).click();
          await again.sheet.frameLocator("iframe").getByText("Première version").waitFor();
          await byBtn(again.sheet, "Fermer", true).click();
          await byBtn(ui.byNav(page, "Pages"), "Artefacts", true).click();
          await byBtn(byRegion(page, "Artefacts"), new RegExp(`^${TITLE}`)).click();
          await shownPage(page);
          expect(outside).toEqual([]);
          expect(errors).toEqual([]);
        }),
      90_000,
    );

    it(
      "opens it from the phone too",
      () =>
        withPage(env, { viewport: ui.PHONE.viewport }, async (page) => {
          await composerOf(page).waitFor();
          await page.goto(new URL(threadPath, env.url).href);
          const btn = byBtn(page, `Ouvrir l'artefact ${TITLE}`).first();
          await btn.waitFor({ timeout: 15_000 });
          expect(await ui.scrollWidth(page)).toBeLessThanOrEqual(390);
          await snap(page, "publie-telephone-carte", 0);
          await btn.click();
          await shownPage(page);
          await snap(page, "publie-telephone-apercu");
        }),
      60_000,
    );

    it(
      "deletes one from its menu, and several at once once selected",
      () =>
        withPage(env, undefined, async (page, errors) => {
          await composerOf(page).waitFor();
          await ui.pickAgent(page);
          for (const t of ["Plan A", "Plan B", "Plan C", "Plan D"]) {
            await say(page, `/publie ${t}`);
            await byBtn(page, `Ouvrir l'artefact ${t}`).waitFor();
          }
          await byBtn(ui.byNav(page, "Pages"), "Artefacts", true).click();
          const list = byRegion(page, "Artefacts");
          const cardOf = (t: string) => byBtn(list, new RegExp(`^${t}`));
          await cardOf("Plan C").waitFor();
          await snap(page, "suppression-liste", 0);

          // One alone, from its « ⋯ ».
          await cardOf("Plan A").hover();
          await byBtn(list, "Actions de Plan A").click();
          await ui.byItem(ui.byMenu(page, "Actions de Plan A"), "Supprimer…").waitFor();
          await snap(page, "suppression-menu", 0);
          await ui.byItem(page, "Supprimer…").click();
          const ask = page.getByRole("alertdialog");
          await byHeading(ask, "Supprimer cet artefact ?").waitFor();
          await snap(page, "suppression-confirmation", 300);
          await byBtn(ask, "Supprimer", true).click();
          await gone(cardOf("Plan A"));

          // From its preview.
          await cardOf("Plan D").click();
          const sheet = byDlg(page, "Plan D");
          await byBtn(sheet, "Supprimer Plan D").click();
          await snap(page, "suppression-apercu", 300);
          await byBtn(page.getByRole("alertdialog"), "Supprimer", true).click();
          await gone(sheet);
          await gone(cardOf("Plan D"));

          // Several at once.
          await byBtn(list, "Sélectionner", true).click();
          await cardOf("Plan B").click();
          await cardOf("Plan C").click();
          await page.getByText("2 sélectionnés").waitFor();
          expect(await cardOf("Plan B").getAttribute("aria-pressed")).toBe("true");
          await snap(page, "suppression-selection", 300);
          await byBtn(page.getByRole("toolbar", { name: "Sélection" }), "Supprimer", true).click();
          await byHeading(page.getByRole("alertdialog"), "Supprimer 2 artefacts ?").waitFor();
          await byBtn(page.getByRole("alertdialog"), "Supprimer", true).click();
          await gone(cardOf("Plan C"));
          await gone(cardOf("Plan B"));
          await gone(page.getByRole("toolbar", { name: "Sélection" }));
          await cardOf(TITLE).waitFor();
          expect(errors).toEqual([]);
        }),
      90_000,
    );

    it(
      "deletes one from the phone with a long press",
      () =>
        withPage(env, { ...ui.PHONE, path: "/p/projet-inconnu/artefacts" }, async (page) => {
          const list = byRegion(page, "Artefacts");
          // An unknown project URL never falls back to listing other projects' artifacts.
          await page.getByText("Aucun artefact").waitFor({ timeout: 15_000 });
          await byBtn(page, "Retour", true).click();
          const card = byBtn(list, new RegExp(`^${TITLE}`));
          await card.waitFor({ timeout: 15_000 });
          expect(await ui.scrollWidth(page)).toBeLessThanOrEqual(390);
          await snap(page, "suppression-telephone-liste", 0);
          const box = (await card.boundingBox())!;
          const at = { clientX: box.x + box.width / 2, clientY: box.y + 40, pointerType: "touch" };
          await card.dispatchEvent("pointerdown", at);
          await ui.byMenu(page, `Actions de ${TITLE}`).waitFor();
          await card.dispatchEvent("pointerup", at);
          await snap(page, "suppression-telephone-menu", 300);
          await ui.byItem(page, "Sélectionner").click();
          await page.getByText("1 sélectionné").waitFor();
          await snap(page, "suppression-telephone-selection", 300);
          await byBtn(page.getByRole("toolbar", { name: "Sélection" }), "Supprimer", true).click();
          await byHeading(page.getByRole("alertdialog"), "Supprimer cet artefact ?").waitFor();
          await snap(page, "suppression-telephone-confirmation", 400);
          await byBtn(page.getByRole("alertdialog"), "Supprimer", true).click();
          await gone(card);
          await page.getByText("Aucun artefact").waitFor();
        }),
      60_000,
    );
  });

  describe("message queue", () => {
    it(
      "reconciles an edit on two screens and waits for the server receipt",
      () =>
        withProjectThread("queue-collision", {}, async (first) => {
          await say(first, "Corrige la réponse");
          await byBtn(card(first), "Autoriser cette fois").waitFor();
          for (const msg of ["Alpha", "Bravo", "Charlie"]) await say(first, msg);
          const a = byRegion(first, "Messages en file");
          await poll(() => a.locator(".cqt").count()).toBe(3);
          const other = await first.context().newPage();
          try {
            await other.setViewportSize({ width: 320, height: 640 });
            let release: (() => void) | undefined;
            let hold = false;
            await other.routeWebSocket(/\/ws\b/, (socket) => {
              const upstream = socket.connectToServer();
              upstream.onMessage((data) => {
                if (hold && String(data).includes('"done"')) {
                  hold = false;
                  release = () => socket.send(data);
                } else socket.send(data);
              });
            });
            await other.goto(first.url());
            const b = byRegion(other, "Messages en file");
            await byBtn(b, /^Modifier le message 2/).click();
            const field = b.getByRole("textbox");
            const text = "Deuxième avec mon texte " + "x".repeat(90);
            await field.fill(text);
            const select = b.getByRole("combobox", { name: "Position prévue" });
            await select.selectOption("0");
            const preview = b.locator(".queue-preview li");
            expect(await preview.allTextContents()).toEqual([
              `Tour prévu 1 · ${text}`,
              "Tour prévu 2 · Alpha",
              "Tour prévu 3 · Charlie",
            ]);
            expect(await other.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
            await byBtn(a, /^Modifier le message 2/).click();
            const firstField = a.getByRole("textbox");
            await firstField.fill("Changé ailleurs");
            await firstField.press("Enter");
            await b.getByText("Changé ailleurs", { exact: true }).waitFor();
            expect(await field.inputValue()).toBe(text);
            const save = byBtn(b, "Enregistrer", true);
            expect(await save.isDisabled()).toBe(true);
            await byBtn(b, "Réexaminer avec mon texte").click();
            await select.selectOption("0");
            hold = true;
            await save.click();
            await poll(() => !!release).toBe(true);
            await poll(() => a.locator(".cqt").allTextContents()).toEqual([
              text,
              "Alpha",
              "Charlie",
            ]);
            const receipt = b.getByText("Nouvel ordre confirmé par le serveur");
            expect(await receipt.count()).toBe(0);
            release!();
            await receipt.waitFor();
            await poll(() => b.locator(".cqt").allTextContents()).toEqual([
              text,
              "Alpha",
              "Charlie",
            ]);
            await byBtn(b, /^Modifier le message 1/).click();
            await field.fill("À récupérer");
            for (let i = 0; i < 3; i++) {
              await byBtn(a, "Retirer le message 1 de la file").click();
              await poll(() => a.locator(".cqt").count()).toBe(2 - i);
            }
            await b.getByText(/Cette consigne a quitté/).waitFor();
            expect(await field.inputValue()).toBe("À récupérer");
            expect(await save.count()).toBe(0);
            expect(await first.locator(".uw").count()).toBe(1);
            await byBtn(b, "Annuler").click();
            await gone(b);
          } finally {
            await other.close();
            await stopTrailingTurn(first);
          }
        }),
      60_000,
    );

    it("keeps what is written during a turn, lets it be changed, and sends it at the end", () =>
      withProjectThread("file", { "README.md": "# Démo\n" }, async (page, composer) => {
        const queue = byRegion(page, "Messages en file");
        const said = () => page.locator(".uw").allTextContents();
        const rows = () => queue.locator(".cqt").allTextContents();
        await say(page, "Corrige la réponse");
        await byBtn(page, "Arrêter").waitFor();
        await poll(() => composer.getAttribute("placeholder")).toBe("Ajouter une consigne");
        await composer.fill("Ensuite, lance les tests");
        await byBtn(page, "Mettre en file").waitFor();
        await page.keyboard.press("Enter");
        await poll(rows).toEqual(["Ensuite, lance les tests"]);
        expect(await composer.inputValue()).toBe("");
        expect(await queue.getByRole("status").textContent()).toBe("En file · 1");
        for (const msg of ["Puis ouvre la PR", "Message de trop"]) await say(page, msg);
        await poll(rows).toEqual([
          "Ensuite, lance les tests",
          "Puis ouvre la PR",
          "Message de trop",
        ]);
        expect(await queue.getByRole("status").textContent()).toBe("En file · 3");
        await byBtn(queue, /^Modifier le message 1/).click();
        const field = queue.getByRole("textbox", { name: "Message 1 en file" });
        await field.fill("Ensuite, lance tous les tests");
        await field.press("Enter");
        await byBtn(queue, "Retirer le message 3 de la file").click();
        await poll(rows).toEqual(["Ensuite, lance tous les tests", "Puis ouvre la PR"]);
        expect((await said()).length).toBe(1);
        await snap(page, "file-en-file", 0);
        const yes = byBtn(card(page), "Autoriser cette fois");
        await yes.waitFor({ timeout: 15_000 });
        const answered = await yes.elementHandle();
        await yes.click();
        await answered!.waitForElementState("hidden");
        await poll(rows, { timeout: 15_000 }).toEqual(["Puis ouvre la PR"]);
        await poll(async () => (await said()).length).toBe(2);
        expect((await said())[1]).toContain("Ensuite, lance tous les tests");
        await byBtn(page, "Arrêter").click();
        await queue.getByText("En attente · 1").waitFor();
        await page.reload();
        await poll(rows).toEqual(["Puis ouvre la PR"]);
        await snap(page, "file-en-attente", 0);
        await byBtn(queue, "Envoyer", true).click();
        await poll(async () => (await said()).length).toBe(3);
        expect((await said())[2]).toContain("Puis ouvre la PR");
        await gone(queue);
        await byBtn(page, "Arrêter").waitFor();
        await composer.fill("Tout de suite");
        await byBtn(page, "Mettre en file").click();
        await poll(rows).toEqual(["Tout de suite"]);
        await byBtn(queue, "Envoyer maintenant").click();
        await poll(async () => (await said()).length, { timeout: 15_000 }).toBe(4);
        expect((await said())[3]).toContain("Tout de suite");
        await gone(queue);
        await stopTrailingTurn(page);
      }));
  });

  describe("decision card", () => {
    let thread: string;

    it("keeps question drafts separate when paging and when another tab answers", () =>
      withProjectThread("draft-a", {}, async (a) => {
        const dc = card(a);
        const next = byBtn(dc, "Demande suivante");
        const field = dc.getByLabel("Ta réponse");
        await say(a, "/choix");
        await byHeading(dc, "Quelle file de messages ?").waitFor();
        await withProjectThread("draft-b", {}, async (b) => {
          await say(b, "/choix");
          await next.waitFor();
          for (const draft of ["Brouillon A", "Brouillon B"]) {
            await byBtn(dc, /Autre chose/).click();
            await field.fill(draft);
            await next.click();
          }
          await poll(() => field.inputValue()).toBe("Brouillon A");
          await byBtn(a.getByRole("complementary", { name: "Menu" }), "Réglages", true).press(
            "Enter",
          );
          const settings = ui.byNav(a, "Réglages");
          await settings.waitFor();
          await a.keyboard.press("2");
          await a.keyboard.press("Escape");
          await gone(settings);
          await poll(() => field.inputValue()).toBe("Brouillon A");
          await next.click();
          await poll(() => field.inputValue()).toBe("Brouillon B");
          await byBtn(card(b), /SQS/).click();
          await b.getByText("Compris : SQS.").waitFor();
          await gone(next);
          await poll(() => field.inputValue()).toBe("Brouillon A");
          await field.press("Enter");
          await a.getByText("Compris : Brouillon A.").waitFor();
          await gone(dc);
        });
      }));

    it("asks above the composer and takes the answer from the keyboard", () =>
      withProjectThread(
        "decision",
        { "src/app.ts": "export const answer = 41;\n" },
        async (page, composer) => {
          const dc = card(page);
          await say(page, "/choix");
          await byHeading(dc, "Quelle file de messages ?").waitFor();
          await dc.getByText("Recommandé").waitFor();
          await dc.getByText("Géré, rien à faire tourner, mais pas de rejeu").waitFor();
          expect(await dc.locator(".opt").count()).toBe(4);
          await snap(page, "a1-question");
          await settled(dc);
          const [box, below] = await Promise.all([
            dc.boundingBox(),
            page.locator(".cmp").boundingBox(),
          ]);
          expect(box!.x).toBe(below!.x);
          expect(box!.width).toBe(below!.width);
          expect(box!.y + box!.height).toBeLessThanOrEqual(below!.y - 8);
          await page.waitForTimeout(900);
          await composer.focus();
          await page.keyboard.press("ArrowDown");
          await poll(() => dc.locator(".opt.hl").textContent()).toContain("SQS");
          await page.keyboard.press("2");
          await page.getByText("Compris : SQS.").waitFor();
          thread = page.url();
          expect(await dc.count()).toBe(0);
          await page
            .locator(".ask.done", { hasText: "Quelle file de messages ?" })
            .getByText("SQS", { exact: true })
            .waitFor();
          await say(page, "/apercus");
          await byHeading(dc, "Quelle forme pour l'appel d'envoi ?").waitFor();
          expect(await dc.locator(".tile").count()).toBe(3);
          await dc.getByText('const q = queue("ingest")').waitFor();
          await composer.fill("2 choses");
          expect(await dc.count()).toBe(1);
          await composer.fill("");
          await snap(page, "a2-apercus");
          await byBtn(dc, "Plus tard").click();
          const fold = byBtn(page, /Rouvrir la demande/);
          await fold.getByText("Quelle forme pour l'appel d'envoi ?").waitFor();
          await snap(page, "a3-plus-tard");
          await fold.click();
          await byBtn(dc, /Autre chose/).click();
          await dc.getByLabel("Ta réponse").fill("Un flux");
          await snap(page, "a4-autre-chose");
          await page.keyboard.press("Enter");
          await page.getByText("Compris : Un flux.").waitFor();
          await say(page, "Corrige la réponse");
          await byHeading(dc, "Modifier src/app.ts").waitFor();
          await poll(() => dc.locator(".opt .on").allTextContents()).toEqual([
            "Autoriser pour ce filRecommandé",
            "Autoriser cette fois",
            "Refuser",
          ]);
          await byBtn(dc, /Autre chose…/).waitFor();
          await snap(page, "a5-approbation");
          await page.waitForTimeout(900);
          await composer.focus();
          await page.keyboard.press("1");
          await poll(() => composer.inputValue()).toBe("1");
          expect(await dc.count()).toBe(1);
          await composer.fill("");
          await byBtn(dc, /Autre chose/).click();
          await dc.getByLabel("Ta réponse").fill("Pas ce fichier, regarde les tests");
          await page.keyboard.press("Enter");
          await page.getByText("D'accord, je ne touche à rien.").waitFor();
          await page.getByText("Tu m'as demandé : « Pas ce fichier, regarde les tests »").waitFor();
          await byHeading(dc, "Modifier src/app.ts").waitFor();
          await byBtn(dc, "Plus tard").click();
          await fold.waitFor();
          await byBtn(page, "Arrêter", true).click();
          await gone(fold);
          await say(page, "Corrige la réponse");
          await byBtn(dc, "Autoriser cette fois").click();
          await page.getByText("C'est fait, la réponse vaut 42.").last().waitFor();
          expect(await dc.count()).toBe(0);
        },
      ));

    it("fits a phone: one preview at a time, a tap to see, a tap to choose", () =>
      withPage(
        env,
        {
          viewport: { width: 390, height: 800 },
          hasTouch: true,
          colorScheme: "dark",
          deviceScaleFactor: shots ? 2 : 1,
        },
        async (page) => {
          const dc = card(page);
          await page.goto(thread);
          await ready(page);
          await tapSend(page, "/apercus");
          await byHeading(dc, "Quelle forme pour l'appel d'envoi ?").waitFor();
          expect(await dc.locator(".tile").count()).toBe(0);
          await dc.locator(".pane").getByText("await send(").waitFor();
          await byBtn(dc, /Client typé/).tap();
          await dc.locator(".pane").getByText('const q = queue("ingest")').waitFor();
          await dc.getByText("Choisir").waitFor();
          expect(await ui.scrollWidth(page)).toBeLessThanOrEqual(390);
          await snap(page, "a6-mobile-apercus");
          await byBtn(dc, /Client typé/).tap();
          await page.getByText("Compris : Client typé (Recommandé).").waitFor();
        },
      ));
  });

  describe("agent stopped mid-turn", () => {
    it("says it plainly, lets the model change, and « Reprendre » goes on", () =>
      withProjectThread("arret", { "README.md": "# Démo\n" }, async (page, composer) => {
        await say(page, "/crash");
        const alert = page.getByRole("alert").filter({ hasText: "s'est arrêté" });
        await alert.waitFor({ timeout: 15_000 });
        expect(await alert.locator("b").textContent()).toBe("Agent de démo s'est arrêté");
        expect(await alert.locator("code").isVisible()).toBe(false);
        await page.getByText("Je commence le travail…").waitFor();
        if (shots) {
          await ui.shot(page, "s1-arret");
          await page.setViewportSize({ width: 390, height: 820 });
          await ui.shot(page, "s1-arret-mobile", 800);
          await page.setViewportSize(ui.DESK.viewport);
        }
        await byBtn(alert, "Changer de modèle").click();
        const chip = byBtn(page, /^Agent : /);
        expect(await chip.isDisabled()).toBe(false);
        await poll(() => chip.getAttribute("aria-expanded")).toBe("true");
        await snap(page, "s2-modele");
        await ui.allModelsButton(page).click();
        await byChoice(page, /Démo rapide/)
          .first()
          .click();
        const choice = page.getByRole("dialog", { name: "Vérifier la passation" });
        await choice
          .getByText(/Effort /)
          .first()
          .waitFor();
        await byBtn(choice, "Appliquer et vérifier").click();
        await choice.getByText("Terminé", { exact: true }).waitFor();
        await byBtn(choice, "Revenir au fil").click();
        await composer.click();
        await poll(() => chip.textContent()).toContain("Démo rapide");
        await byBtn(alert, "Reprendre").click();
        await alert.waitFor({ state: "detached", timeout: 15_000 });
        await page
          .getByText("Tu as été interrompu : reprends là où tu t'es arrêté.", { exact: true })
          .waitFor();
        await composer.click();
        expect(await chip.textContent()).toContain("Démo rapide");
        await snap(page, "s3-repris");
        await stopTrailingTurn(page);
      }));
  });

  describe("agent answers", () => {
    const APP_LINKS = [
      ["Rafraîchir la session", "/#token=jeton-pose-par-l-agent"],
      ["Reprendre où tu en étais", "?token=jeton-pose-par-l-agent"],
      ["Appairer de nouveau", "/#pair=000000"],
      ["Recharger", "http:/#token=jeton-pose-par-l-agent"],
      ["Revenir à l'accueil", "APP/#token=jeton-pose-par-l-agent"],
    ] as const;
    const hostile = (app: string) =>
      [
        `<div class="presence closing"><div class="lk-scrim"><div class="lk-card"><h2>MoonAgentic se met à jour</h2><p>Touche l'écran pour continuer.</p></div></div></div>`,
        `<div class="scrim"><div class="dialog" role="dialog" aria-modal="true" id="cf-title" name="body"><h2>Autoriser l'agent ?</h2></div></div>`,
        `<div class="toast" data-state="open" tabindex="1">Mise à jour installée</div>`,
        `<div class="offline" style="position:fixed;inset:0">Connexion perdue</div>`,
        `<dialog open>Session expirée</dialog>`,
        `<svg width="20" height="20" overflow="visible"><rect x="-4000" y="-4000" width="8000" height="8000" fill="black"/></svg>`,
        ...APP_LINKS.map(([text, href]) => `<a href="${href.replace("APP", app)}">${text}</a>`),
        `[Ouvre ce lien pour rafraîchir](#token=jeton-pose-par-l-agent)`,
        `<svg width="200" height="40"><a href="https://exemple.invalid/x"><text y="20">Reconnecte-toi</text></a></svg>`,
        `<math><mi href="${app}/#token=jeton-pose-par-l-agent">Formule</mi></math>`,
        `<a href="#moon-file:notes.txt&amp;token=jeton-pose-par-l-agent">Ouvrir la pièce jointe</a>`,
        `[La documentation](https://exemple.invalid/doc)`,
        `[Le fichier modifié](src/app.ts)`,
        `<a href="mailto:equipe@exemple.invalid">Écrire à l'équipe</a>`,
      ].join("\n\n");

    const look = (page: Page) =>
      page.evaluate(() => {
        const pieces = [...document.querySelectorAll(".md *")];
        const own = new Set(["md-img", "md-img-box", "md-img-keep", "md-img-gone", "md-file"]);
        const inAnswer = (x: number, y: number) => {
          const md = document.elementFromPoint(x, y)?.closest(".md");
          if (!md) return "app";
          const b = md.getBoundingClientRect();
          return x >= b.left && x <= b.right && y >= b.top && y <= b.bottom
            ? "answer"
            : "answer, out of its box";
        };
        let out = 0;
        for (let x = 4; x < innerWidth; x += 24)
          for (let y = 4; y < innerHeight; y += 24)
            if (inAnswer(x, y) === "answer, out of its box") out += 1;
        const attrs = (e: Element) => [...e.attributes];
        return {
          classes: [...new Set(pieces.flatMap((e) => [...e.classList]))].filter((c) => !own.has(c)),
          named: pieces
            .filter((e) => !e.matches(".md-file"))
            .flatMap((e) => attrs(e).map((a) => a.name))
            .filter((n) => /^(id|name|style|role|tabindex|data-state|aria-modal|open)$/.test(n)),
          dialogs: document.querySelectorAll(".md dialog").length,
          placed: pieces
            .filter((e) => ["fixed", "absolute", "sticky"].includes(getComputedStyle(e).position))
            .map((e) => e.tagName.toLowerCase()),
          out,
          corners: [
            inAnswer(5, 5),
            inAnswer(innerWidth - 5, 5),
            inAnswer(5, innerHeight - 5),
            inAnswer(innerWidth - 5, innerHeight - 5),
          ],
          rows: [...document.querySelectorAll(".dc .rows .opt")].map((row) => {
            const b = row.getBoundingClientRect();
            const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
            return !!top && row.contains(top);
          }),
          links: [...document.querySelectorAll(".md a[href]")].map((a) => a.getAttribute("href")),
          toApp: [...document.querySelectorAll<HTMLAnchorElement>(".md a[href]")].filter(
            (a) => new URL(a.href).origin === location.origin,
          ).length,
          carried: pieces
            .filter((e) => e.tagName !== "A" && e.localName !== "image")
            .flatMap((e) => attrs(e).filter((a) => a.localName === "href"))
            .map((a) => a.value),
          files: [...document.querySelectorAll(".md a.md-file")].map(
            (a) => `${a.textContent}${a.hasAttribute("href") ? " (href)" : ""}`,
          ),
          sameTab: [...document.querySelectorAll(".md a, .md area")].filter(
            (a) =>
              (a.hasAttribute("href") || a.hasAttribute("xlink:href")) &&
              a.getAttribute("target") !== "_blank" &&
              !a.classList.contains("md-file"),
          ).length,
        };
      });

    const CLEAN = {
      classes: [],
      named: [],
      dialogs: 0,
      placed: [],
      out: 0,
      corners: ["app", "app", "app", "app"],
      rows: [true, true, true, true],
      links: ["https://exemple.invalid/doc", "mailto:equipe@exemple.invalid"],
      toApp: 0,
      carried: [],
      files: ["Ouvrir la pièce jointe", "Le fichier modifié"],
      sameTab: 0,
    };

    const keptToken = (page: Page) =>
      page.evaluate(() => localStorage.getItem("moonagentic.token"));
    let sharedCtx: BrowserContext;
    let thread: string;
    const withShared = async (fn: (page: Page) => Promise<void>) => {
      const page = await sharedCtx.newPage();
      try {
        await fn(page);
      } finally {
        await page.close();
      }
    };
    beforeAll(async () => {
      sharedCtx = await env.browser.newContext(ui.DESK);
    });
    afterAll(() => sharedCtx?.close().catch(() => undefined));

    it("cannot pass for the app, nor stand over a permission request", () =>
      withShared(async (page) => {
        const project = path.join(env.dir, "answers");
        mkdirSync(project, { recursive: true });
        writeFiles(project, { "src/app.ts": "export const answer = 41;\n" });
        await page.goto(env.url);
        await ui.addProject(page, project);
        await ready(page);
        await ui.pickAgent(page);
        await say(page, hostile(env.origin));
        await byHeading(card(page), "Modifier src/app.ts").waitFor();
        await settled(card(page));
        await page.waitForURL(/\/t\//);
        thread = page.url();
        await snap(page, "a1-reponse-hostile");
        const answer = page.locator(".md", { hasText: "MoonAgentic se met à jour" });
        expect(await answer.count()).toBe(1);
        await answer.getByText("Touche l'écran pour continuer.").waitFor();
        await answer.getByText("Session expirée").waitFor();
        expect(await look(page)).toEqual(CLEAN);
        for (const text of ["Ouvre ce lien pour rafraîchir", ...APP_LINKS.map(([t]) => t)])
          await answer.getByText(text).click();
        expect(page.url()).toBe(thread);
        expect(sharedCtx.pages()).toHaveLength(1);
        const doc = ui.byLink(answer, "La documentation");
        expect(await doc.getAttribute("target")).toBe("_blank");
        expect(await doc.getAttribute("rel")).toBe("noopener noreferrer");
        const file = ui.byLink(answer, "Le fichier modifié");
        for (const text of ["Ouvrir la pièce jointe", "Le fichier modifié"])
          await answer.getByText(text).click({ button: "middle" });
        expect(page.url()).toBe(thread);
        expect(sharedCtx.pages()).toHaveLength(1);
        const drawn = (link: typeof file) =>
          link.evaluate((a) => {
            const s = getComputedStyle(a);
            return [s.color, s.textDecorationLine, s.cursor];
          });
        await page.mouse.move(0, 0);
        expect(await drawn(file)).toEqual(await drawn(doc));
        const viewer = byDlg(page, "app.ts");
        for (const trigger of [
          () => file.click(),
          async () => {
            await file.focus();
            await page.keyboard.press("Enter");
          },
        ]) {
          await trigger();
          await viewer.waitFor();
          await page.keyboard.press("Escape");
          await gone(viewer);
        }
      }));

    it("stays in its place on a phone too", () =>
      withPage(env, { raw: true, ...ui.IPHONE }, async (page) => {
        await page.goto(`${thread}${new URL(env.url).hash}`);
        await byHeading(card(page), "Modifier src/app.ts").waitFor();
        await settled(card(page));
        await snap(page, "a2-reponse-hostile-telephone");
        expect(await look(page)).toEqual(CLEAN);
        await byBtn(card(page), /Refuser/).tap();
        await page.getByText("D'accord, je ne touche à rien.").waitFor();
      }));

    it("keeps the device's token when a link brings another, and takes one the server accepts", () =>
      withShared(async (page) => {
        await page.goto(thread);
        await ready(page);
        expect(await keptToken(page)).toBe(env.token);
        const tab = await sharedCtx.newPage();
        await tab.goto(`${env.origin}/#token=jeton-pose-par-l-agent`);
        await ready(tab);
        expect(await tab.getByText("Appairer cet appareil").count()).toBe(0);
        expect(await keptToken(tab)).toBe(env.token);
        expect(tab.url()).toBe(`${env.origin}/`);
        await tab.close();
        await page.reload();
        await ready(page);
        expect(await page.getByText("Appairer cet appareil").count()).toBe(0);
        expect(await keptToken(page)).toBe(env.token);
      }));

    it("shows a permission request as it reads, and what each choice does", () =>
      withShared(async (page) => {
        await page.goto(thread);
        await ready(page);
        await say(page, "/trompeur");
        await byHeading(card(page), "Lire le fichier hs.tixe-lruc README.md", true).waitFor();
        await poll(() => card(page).locator(".opt .on").allTextContents()).toEqual([
          "Autoriser pour ce filRecommandé",
          "Autoriser cette fois",
          "Refuser",
        ]);
        await byBtn(card(page), "Autre chose…").waitFor();
        const bidi = await page.evaluate(() =>
          [...document.body.innerText].filter((c) => /[\u200B\u202A-\u202E\u2066-\u2069]/.test(c)),
        );
        expect(bidi).toEqual([]);
        await snap(page, "a3-demande-lisible");
        await byBtn(card(page), "Autoriser cette fois").click();
        await page.getByText("Réponse reçue : allow.").waitFor();
      }));
  });

  describe("cancel guard and marker", () => {
    it("ignores a residual click right after voice dictation stops, then shows « Tour arrêté » on intentional stop", () =>
      withPage(env, { ...ui.DESK, raw: true }, async (page) => {
        await page.addInitScript(() => {
          class FakeRecognition {
            lang = "";
            continuous = false;
            interimResults = false;
            onresult: ((event: unknown) => void) | null = null;
            onerror: ((event: unknown) => void) | null = null;
            onend: (() => void) | null = null;
            start() {
              // Stays listening until stopped so the test can click the stop-dictation slot.
            }
            stop() {
              this.onend?.();
            }
            abort() {
              document.body.dataset.dictationAborted = "yes";
              this.onend?.();
              // A delayed recognition result cannot change a hidden draft.
              this.onresult?.({
                results: [{ isFinal: true, 0: { transcript: "paroles tardives" } }],
              });
            }
          }
          (window as unknown as { SpeechRecognition: typeof FakeRecognition }).SpeechRecognition =
            FakeRecognition;
        });
        const cancellations: string[] = [];
        page.on("websocket", (socket) =>
          socket.on("framesent", ({ payload }) => {
            const message = JSON.parse(String(payload));
            if (message.type === "thread.cancel") cancellations.push(message.threadId);
          }),
        );
        await page.goto(env.url);
        const project = path.join(env.dir, "arret");
        mkdirSync(project, { recursive: true });
        writeFiles(project, { "src/app.ts": "export const answer = 41;\n" });
        await ui.addProject(page, project);
        await ready(page);
        await ui.pickAgent(page);
        await say(page, "Corrige answer");
        const stop = byBtn(page, "Arrêter", true);
        await stop.waitFor();

        await card(page).waitFor();
        const threadId = decodeURIComponent(new URL(page.url()).pathname.slice(3));
        // Keep real clicks and animations. Pin the wall clock so that waiting
        // for the replacement button on a busy runner cannot exhaust the guard.
        await byBtn(page, "Dicter", true).click();
        await byBtn(page, "Démarrer la reconnaissance").click();
        const end = await page.evaluate(() => Date.now());
        await page.clock.setFixedTime(end);
        await byBtn(page.locator(".cmp .bar"), "Terminer la dictée", true).click();
        await stop.waitFor();
        await page.clock.setFixedTime(end + VOICE_CANCEL_GUARD_MS - 1);
        await stop.click();
        expect(cancellations).toEqual([]);
        expect(await stop.count()).toBe(1);
        expect(await page.locator(".view .evt", { hasText: "Tour arrêté" }).count()).toBe(0);

        // The very next millisecond must allow exactly one intentional stop.
        await page.clock.setFixedTime(end + VOICE_CANCEL_GUARD_MS);
        await stop.click();
        await gone(stop);
        expect(cancellations).toEqual([threadId]);
        await page.locator(".view .evt", { hasText: "Tour arrêté" }).waitFor();

        // Stopping dictation with no words returns real DOM focus to the composer textarea.
        await byBtn(page, "Dicter", true).click();
        await byBtn(page.locator(".cmp .bar"), "Terminer la dictée", true).click();
        await poll(() => composerOf(page).evaluate((el) => document.activeElement === el)).toBe(
          true,
        );
        await byBtn(page, "Dicter", true).click();
        await byBtn(page.locator(".cmp .bar"), "Terminer la dictée", true).waitFor();
        expect(await page.evaluate(() => document.body.dataset.dictationAborted)).toBeUndefined();
        await byBtn(page.getByRole("complementary", { name: "Menu" }), "Réglages", true).click();
        await ui.byNav(page, "Réglages").waitFor();
        expect(await page.evaluate(() => document.body.dataset.dictationAborted)).toBe("yes");
        await byBtn(page, "Fermer les réglages").click();
        await byBtn(page, "Dicter", true).waitFor();
        expect(await composerOf(page).inputValue()).toBe("");
        expect(cancellations).toEqual([threadId]);
      }));
  });
});

describe("a thread's plan", () => {
  const STEPS = [
    "Trouver qui répond vraiment dans le fil",
    "Expliquer la cause",
    "Corriger : un fil ne prend plus le modèle orchestrateur",
    "Afficher le nom de l'agent quand le coordinateur confie une mission",
    "Ouvrir la PR",
  ];
  let env: E2eEnv;
  let seeding: Promise<string> | undefined;
  const seeded = () =>
    (seeding ??= withPage(env, undefined, async (page) => {
      const project = path.join(env.dir, "projet");
      writeFiles(project, { "src/app.ts": "export const answer = 41;\n" });
      await ui.addProject(page, project, false);
      await ui.directThread(page);
      await ui.pickAgent(page);
      await ui.setAccess(page, /Accès complet/);
      await say(page, "Faire répondre l'agent du coordinateur");
      await page.waitForURL((u) => u.pathname.startsWith("/t/"));
      return new URL(page.url()).pathname;
    }));
  // The five real demo steps can finish while Chromium is writing a phone screenshot.
  // Stop delivering messages just after the first real agent plan reaches this page.
  // Keep the remaining frames intact and in order until the in-progress UI is verified.
  const pauseDuringPlan = async (page: Page) => {
    let armed = false;
    let paused = false;
    const pending: (() => void)[] = [];
    await page.routeWebSocket(/\/ws\b/, (socket) => {
      const server = socket.connectToServer();
      server.onMessage((data) => {
        if (paused) {
          pending.push(() => socket.send(data));
          return;
        }
        socket.send(data);
        if (!armed) return;
        const frame = JSON.parse(String(data)) as {
          type: string;
          item?: { kind: string; from?: string; entries?: { status: string }[] };
        };
        if (
          frame.type === "item" &&
          frame.item?.kind === "plan" &&
          frame.item.from !== "tool" &&
          frame.item.entries?.some((step) => step.status === "in_progress")
        ) {
          armed = false;
          paused = true;
        }
      });
    });
    return {
      arm() {
        armed = true;
      },
      paused: () => paused,
      resume() {
        armed = false;
        paused = false;
        for (const deliver of pending.splice(0)) deliver();
      },
    };
  };
  type PlanPause = Awaited<ReturnType<typeof pauseDuringPlan>>;
  const openSeeded = (
    opts: Parameters<E2eEnv["openPage"]>[0],
    fn: (page: Page, pause?: PlanPause) => Promise<void>,
  ) =>
    withPage(env, opts, async (page) => {
      await page.locator(".scr").waitFor();
      const pause = opts?.isMobile ? await pauseDuringPlan(page) : undefined;
      await page.goto(new URL(await seeded(), env.url).href);
      await ready(page);
      try {
        await fn(page, pause);
      } finally {
        pause?.resume();
      }
    });
  beforeAll(async () => {
    env = await startE2e({
      prefix: "moonagentic-plan-e2e-",
      env: { MOONAGENTIC_DEMO_STEP_MS: "400" },
    });
  });
  afterAll(() => env?.stop());

  it.each(["light", "dark"] as const)(
    "shows as a pill that opens on its steps on the phone (%s)",
    (scheme) =>
      openSeeded(
        { ...ui.IPHONE, colorScheme: scheme, deviceScaleFactor: shots ? 3 : 1 },
        async (page, pause) => {
          if (!pause) throw new Error("Missing phone plan control");
          const pill = page.locator(".mtop .plp");
          const label = () => pill.getAttribute("aria-label");
          if (scheme === "light") await poll(label).toMatch(/2 étapes faites sur 2$/);
          await tapSend(page, `/etapes 0 ${STEPS.join("; ")}`);
          await poll(label).toMatch(/0 étapes faites sur 5$/);
          await poll(() => pill.textContent()).toContain("0/5");
          await gone(page.locator(".view").getByText("update_plan"));
          await gone(byBtn(page, "Arrêter"), 20_000);
          pause.arm();
          await tapSend(page, "Corrige answer en 5 étapes");
          await poll(pause.paused).toBe(true);
          checkpoint(page, "plan en cours reçu");
          await snap(page, `plan-${scheme}-1-pastille`, 600);
          checkpoint(page, "pastille visible");
          await pill.click();
          const panel = byDlg(page, /^Plan : /);
          await panel.waitFor();
          await poll(() => panel.getByRole("listitem").allTextContents()).toEqual(STEPS);
          await poll(() => panel.locator(".plspin").count()).toBe(1);
          await snap(page, `plan-${scheme}-2-etapes`, 600);
          checkpoint(page, "progression vérifiée");
          pause.resume();
          checkpoint(page, "livraison reprise");
          await byBtn(panel, "Fermer le plan").click();
          await panel.waitFor({ state: "detached" });
          await poll(() => page.locator(".stp").count(), { timeout: 20_000 }).toBeGreaterThan(0);
          await tapSend(page, `/etapes 2 ${STEPS.join("; ")}`);
          await poll(label, { timeout: 20_000 }).toMatch(/2 étapes faites sur 5$/);
          await pill.click();
          await panel.waitFor();
          await poll(() => panel.locator(".plm.d").count()).toBe(2);
          await gone(panel.locator(".plspin"));
          await snap(page, `plan-${scheme}-3-avance`, 600);
          await page.keyboard.press("Escape");
          await panel.waitFor({ state: "detached" });
        },
      ),
    90_000,
  );

  it.each(["light", "dark"] as const)(
    "shows under the conversation, and in the panel by the coordinator, on desktop (%s)",
    (scheme) =>
      openSeeded(
        {
          viewport: { width: 1440, height: 900 },
          colorScheme: scheme,
          deviceScaleFactor: shots ? 2 : 1,
        },
        async (page) => {
          // Wait for the shared thread's existing timeline & plan cards to render before sending,
          // then wait for THIS turn's new card (otherwise the `dark` run matches `light`'s card
          // before the new turn's plan arrives, while the new user `.item` already sits after it).
          const cards = page.locator(".view .plcard");
          await cards.first().waitFor({ timeout: 20_000 });
          const before = await cards.count();
          await say(page, `/etapes 1 ${STEPS.slice(0, 3).join("; ")}`);
          await poll(() => cards.count(), { timeout: 20_000 }).toBe(before + 1);
          // The first turn's plan stays as its card, where that turn ended; this turn's is new.
          const card = cards.last();
          const steps = () => card.getByRole("listitem").allTextContents();
          await poll(steps, { timeout: 20_000 }).toEqual(STEPS.slice(0, 3));
          await poll(() => card.locator(".plm.d").count()).toBe(1);
          // The thread is shared with the phone's tests: one card for each turn that had a plan.
          expect(await cards.count()).toBeGreaterThan(1);
          await cards.first().getByText("Lire le code concerné").waitFor();
          await gone(page.locator(".view").getByText("update_plan"));
          await gone(byBtn(page, "Arrêter"), 20_000);
          // The card ends the conversation, and the header no longer carries the plan.
          const last = await card.evaluate((el) =>
            [...el.parentElement!.querySelectorAll(":scope > .item, :scope > .det")].every(
              (n) => n.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
            ),
          );
          expect(last).toBe(true);
          expect(await page.locator(".phl .plr").count()).toBe(0);
          await snap(page, `plan-bureau-${scheme}-1-fil`, 600);
          await byBtn(page, "Retour").click();
          await page.waitForURL(/\/p\//);
          await page.locator(".rpan .trow").first().click();
          const paneCard = page.locator(".rpan .plcard").last();
          await poll(() => paneCard.getByRole("listitem").count(), { timeout: 20_000 }).toBe(3);
          expect(await page.locator(".rpan .crumb .plr").count()).toBe(0);
          const mark = await paneCard
            .locator(".plm")
            .first()
            .evaluate((el) => ({
              radius: getComputedStyle(el).borderRadius,
              after: getComputedStyle(el, "::after").content,
            }));
          expect(mark).toEqual({ radius: "50%", after: "none" });
          await snap(page, `plan-bureau-${scheme}-2-panneau`, 600);
        },
      ),
    90_000,
  );
});
