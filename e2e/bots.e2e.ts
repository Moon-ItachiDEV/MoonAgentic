// The bots' pages in the built app, on a computer and on a phone, with a stand-in for Hermes
// Agent: its profiles are folders, its cron jobs a file, and its `acp` is the demo agent.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { E2E_ROOT, type E2eEnv, startE2e } from "./harness.ts";
import { standIn } from "./stand-in.ts";
import * as ui from "./ui.ts";

const { byAlert, byBtn, byDlg, byItem, byMenu, byNav, byOpt, DESK, gone, IPHONE, poll } = ui;

let env: E2eEnv;
let hermesHome: string;
const routeUrl = (routePath: string) => new URL(routePath, env.url).href + new URL(env.url).hash;
const withoutHermes = () => {
  const names = ["hermes", "hermes.exe", "hermes.cmd", "hermes.bat"];
  return (process.env.PATH ?? "")
    .split(path.delimiter)
    .filter((f) => !names.some((n) => existsSync(path.join(f, n))))
    .join(path.delimiter);
};

const fakeHermes = (home: string, demo: string) => `
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
const home = ${JSON.stringify(home)};
let args = process.argv.slice(2), profile = "default";
if (args[0] === "-p") { profile = args[1]; args = args.slice(2); }
const dir = (p) => (p === "default" ? home : path.join(home, "profiles", p));
const jobsFile = path.join(dir(profile), "cron", "jobs.json");
const jobs = () => (existsSync(jobsFile) ? JSON.parse(readFileSync(jobsFile, "utf8")).jobs : []);
const keep = (list) => { mkdirSync(path.dirname(jobsFile), { recursive: true }); writeFileSync(jobsFile, JSON.stringify({ jobs: list })); };
const said = (text, code = 0) => { process.stdout.write(text); process.exitCode = code; };
const [a, b, c] = args;
if (a === "acp") spawn(process.execPath, [${JSON.stringify(demo)}], { stdio: "inherit" }).on("exit", (code) => process.exit(code ?? 0));
else if (a === "config" && b === "path") said(path.join(dir(profile), "config.yaml") + "\\n");
else if (a === "config" && b === "set") said("✓ Set\\n");
else if (a === "config" && b === "get") said(JSON.stringify({ default: "rapide", provider: "demo" }));
else if (a === "profile" && b === "show") existsSync(dir(c)) ? said("Profile: " + c + "\\n") : said("", 1);
else if (a === "profile" && b === "create") { mkdirSync(dir(c), { recursive: true }); said("✓ Created profile " + c + "\\n"); }
else if (a === "profile" && b === "delete") { rmSync(dir(c), { recursive: true, force: true }); said(""); }
else if (a === "cron" && b === "create") {
  const id = "job" + (jobs().length + 1), name = args[args.indexOf("--name") + 1];
  keep([...jobs(), { id, name, prompt: args[3], schedule: { kind: "cron", expr: c }, schedule_display: c, enabled: true }]);
  said("Created job: " + id + "\\n");
} else if (a === "cron" && (b === "pause" || b === "resume")) { keep(jobs().map((j) => (j.id === args.at(-1) ? { ...j, enabled: b === "resume" } : j))); said(""); }
else if (a === "cron" && b === "remove") { keep(jobs().filter((j) => j.id !== c)); said(""); }
else if (a === "cron" && b === "run") said("");
else { process.stderr.write("Commande inconnue de la doublure : " + args.join(" ") + "\\n"); process.exitCode = 1; }
`;

beforeAll(async () => {
  env = await startE2e({
    prefix: "moonagentic-bots-e2e-",
    prepare: ({ dir }) => {
      hermesHome = path.join(dir, "hermes");
      mkdirSync(hermesHome, { recursive: true });
      const bin = path.join(dir, "bin");
      standIn(
        bin,
        "hermes",
        fakeHermes(hermesHome, path.join(E2E_ROOT, "apps/server/src/demo-agent.ts")),
      );
      return { HERMES_HOME: hermesHome, PATH: [bin, withoutHermes()].join(path.delimiter) };
    },
  });
});
afterAll(() => env?.stop());

const shown = (page: Page) => page.locator(".bzpg:not(.gh):not(.under)");
const withBotPage = (
  opts: (typeof DESK | typeof IPHONE) & { timezoneId?: string },
  fn: (page: Page) => Promise<void>,
) =>
  ui.withPage(env, opts, async (page, errors) => {
    await page.locator("h1", { hasText: "Chargement…" }).waitFor({ state: "detached" });
    await fn(page);
    expect(errors).toEqual([]);
  });
async function createBot(page: Page, name: string) {
  await byBtn(page, "Nouveau bot").click();
  const sheet = byDlg(page, "Créer un nouveau bot");
  await sheet.getByLabel("Nom du bot").fill(name);
  await byBtn(sheet, "Créer", true).click();
  await page.waitForURL(/\/b\/[^/]+$/);
  await shown(page).locator(".bzwho", { hasText: name }).waitFor();
}
const botAction = (page: Page, bot: string, item: string) =>
  byMenu(page, `Actions de ${bot}`).getByText(item).click();
const rightAction = async (target: Locator, page: Page, bot: string, item: string) => {
  await target.click({ button: "right" });
  await botAction(page, bot, item);
};

describe("Bots", () => {
  it("preserves an unsent bot draft across settings and pauses the conversation", () =>
    withBotPage(DESK, async (page) => {
      const events: string[] = [];
      page.on("websocket", (socket) =>
        socket.on("framesent", ({ payload }) => {
          const { type } = JSON.parse(String(payload));
          if (type === "thread.open" || type === "thread.leave") events.push(type);
        }),
      );
      await page.goto(routeUrl("/bots"));
      const view = shown(page);
      await view.locator(".bzpin", { hasText: "Hermes" }).click();
      const field = view.getByRole("textbox", { name: "Message" });
      await field.fill("Une note avant de changer de langue");
      await poll(() => events.at(-1)).toBe("thread.open");
      const trigger = byBtn(page.getByRole("complementary", { name: "Menu" }), "Réglages", true);
      await trigger.press("Enter");
      const nav = byNav(page, "Réglages");
      await nav.waitFor();
      await poll(() => events.at(-1)).toBe("thread.leave");
      await page.keyboard.press("Escape");
      await gone(nav);
      await poll(() => events.at(-1)).toBe("thread.open");
      expect(await field.inputValue()).toBe("Une note avant de changer de langue");
      await poll(() => trigger.evaluate((el) => document.activeElement === el)).toBe(true);
    }));

  it("makes a bot, talks with it, hides it, opens its pages and deletes it", () =>
    withBotPage({ ...DESK, timezoneId: "Europe/Paris" }, async (page) => {
      const view = shown(page);
      const entry = page.locator(".drawer .ni", { hasText: "Bots" });
      await entry.click();
      await page.waitForURL(/\/bots$/);
      await view.locator(".bzpin", { hasText: "Hermes" }).waitFor();
      const eggPin = view.locator(".bzpin", { hasText: "Dr EggBot" });
      await eggPin.waitFor();
      expect(await eggPin.locator('.bl[data-sh="goutte"]').count()).toBe(1);
      await poll(() =>
        existsSync(
          path.join(hermesHome, "profiles", "dr-eggbot", "skills", "design-moon-bot", "SKILL.md"),
        ),
      ).toBe(true);
      await poll(() =>
        existsSync(path.join(hermesHome, "profiles", "dr-eggbot", "cron", "jobs.json")),
      ).toBe(true);
      expect(await entry.locator(".cnt").count()).toBe(0);
      await createBot(page, "Nova");
      await page.getByText("Nova est créé").waitFor();
      expect(await entry.locator(".cnt").count()).toBe(0);
      await view.locator(".bzsetup").waitFor({ state: "detached" });
      expect(existsSync(path.join(hermesHome, "profiles", "nova"))).toBe(true);
      const field = view.getByRole("textbox", { name: "Message" });
      await field.fill("Bonjour Nova");
      await field.press("Enter");
      await view.locator(".bzm", { hasText: "Tu m'as demandé" }).waitFor();
      const card = view.locator(".bzdock .dc");
      await card.waitFor();
      await byBtn(card, "Refuser").click();
      await view.getByText("D'accord, je ne touche à rien.").waitFor();
      await view.getByText("Refusé : Modifier src/app.ts").waitFor();
      await card.waitFor({ state: "detached" });
      await byBtn(view, "Retour").click();
      await page.waitForURL(/\/bots$/);
      const row = view.locator(".bzrow", { hasText: "Nova" });
      await row.getByText("D'accord, je ne touche à rien.").waitFor();
      expect(await entry.locator(".cnt").count()).toBe(0);
      await rightAction(row, page, "Nova", "Marquer comme non lu");
      await row.locator(".bzdot").waitFor();
      await poll(() => entry.locator(".cnt.w").textContent()).toBe("1");
      expect(await entry.locator(".cnt.w").getAttribute("aria-label")).toBe("1 message non lu");
      await rightAction(row, page, "Nova", "Masquer");
      await row.waitFor({ state: "detached" });
      await gone(entry.locator(".cnt"));
      await byBtn(view, /Discussions masquées/).click();
      await page.waitForURL(/\/bots\/masquees$/);
      await view.locator(".bzhb", { hasText: "Nova" }).locator(".bzdot").waitFor();
      await byBtn(view, "Ne plus masquer").click();
      await page.waitForURL(/\/bots$/);
      await row.waitFor();
      await poll(() => entry.locator(".cnt.w").textContent()).toBe("1");
      const hermesPin = view.locator(".bzpin", { hasText: "Hermes" });
      await rightAction(hermesPin, page, "Hermes", "Marquer comme non lu");
      await hermesPin.locator(".bzdot").waitFor();
      await poll(() => entry.locator(".cnt.w").textContent()).toBe("2");
      expect(await entry.locator(".cnt.w").getAttribute("aria-label")).toBe("2 messages non lus");
      await rightAction(hermesPin, page, "Hermes", "Marquer comme lu");
      await hermesPin.locator(".bzdot").waitFor({ state: "detached" });
      await poll(() => entry.locator(".cnt.w").textContent()).toBe("1");
      const cron = path.join(hermesHome, "profiles", "nova", "cron");
      mkdirSync(cron, { recursive: true });
      const job = {
        id: "job1",
        name: "Veille du matin",
        prompt: "Résume les nouvelles du jour.",
        schedule: { kind: "cron", expr: "30 2 * * *" },
        schedule_display: "30 2 * * *",
        enabled: false,
      };
      writeFileSync(path.join(cron, "jobs.json"), JSON.stringify({ jobs: [job] }));
      await row.click();
      await gone(entry.locator(".cnt"));
      await byBtn(view, "Actions").click();
      await botAction(page, "Nova", "Voir le profil");
      await page.waitForURL(/\/profil$/);
      await byBtn(view, /Routines/).click();
      await page.waitForURL(/\/routines$/);
      const toggler = view.getByRole("switch", { name: "Veille du matin" });
      const jobsFile = path.join(cron, "jobs.json");
      const current = () => JSON.parse(readFileSync(jobsFile, "utf8")).jobs[0].enabled;
      await toggler.click();
      const lab = byDlg(page, "Simulation des routines");
      const simulate = byBtn(lab, "Simuler sans envoi");
      const activate = byBtn(lab, "Activer dans Hermes");
      expect(await activate.count()).toBe(0);
      const startDay = lab.getByLabel("Premier jour", { exact: true });
      await startDay.fill("2026-03-29");
      await simulate.click();
      await lab.getByText("6 étapes fictives sur sept jours").waitFor();
      const seed = lab.getByLabel("Événement fictif du premier jour");
      await seed.selectOption({ index: 1 });
      await lab.getByLabel("Heure de l’événement").fill("02:30");
      await simulate.click();
      expect(await lab.getByRole("alert").allTextContents()).toEqual([
        expect.stringContaining("n’existe pas"),
      ]);
      expect(await activate.count()).toBe(0);
      await seed.selectOption({ index: 0 });
      await startDay.fill("2026-10-25");
      await simulate.click();
      await lab.getByText("8 étapes fictives sur sept jours").waitFor();
      const times = await lab.locator("section small").allTextContents();
      expect(times[0]).toContain("02:30");
      expect(times[1]).toContain("02:30");
      expect(times[0]).not.toBe(times[1]);
      await startDay.fill("2026-12-01");
      await simulate.click();
      await lab.getByText("7 étapes fictives sur sept jours").waitFor();
      expect(current()).toBe(false);
      expect(await activate.isDisabled()).toBe(true);
      await lab.getByLabel("Déclencher ensuite").selectOption({ index: 1 });
      expect(await activate.count()).toBe(0);
      await simulate.click();
      await lab.getByText(/Boucle arrêtée/).waitFor();
      await lab.getByLabel(/J’ai vérifié cet essai/).check();
      expect(current()).toBe(false);
      await activate.click();
      await poll(current).toBe(true);
      await gone(lab);
      await view.getByText("Veille du matin").click();
      await page.waitForURL(/\/routines\/job1$/);
      await view.getByText("Résume les nouvelles du jour.").waitFor();
      await byBtn(view, "Lancer maintenant").click();
      await page.getByText("« Veille du matin » se lance").waitFor();
      await page.goBack();
      await page.waitForURL(/\/routines$/);
      await byBtn(view, "Retour").click();
      await page.waitForURL(/\/profil$/);
      await byBtn(view, "Actions").click();
      await botAction(page, "Nova", "Supprimer");
      await byBtn(byAlert(page, "Supprimer Nova ?"), "Supprimer", true).click();
      await page.waitForURL(/\/bots$/);
      await page.getByText("Nova supprimé").waitFor();
      await row.waitFor({ state: "detached" });
      await poll(() => existsSync(path.join(hermesHome, "profiles", "nova"))).toBe(false);
    }));

  it("keeps what is written while a bot waits for an answer, finds its words, and takes a page as a scan", () =>
    withBotPage(DESK, async (page) => {
      const view = shown(page);
      await page.goto(routeUrl("/bots"));
      await createBot(page, "Lumen");
      await view.locator(".bzsetup").waitFor({ state: "detached" });
      const field = view.getByRole("textbox", { name: "Message" });
      await field.fill("Range mes notes");
      await field.press("Enter");
      const card = view.locator(".bzdock .dc");
      await card.waitFor();
      await field.fill("Et préviens-moi ensuite");
      await field.press("Enter");
      await view.locator(".bzm.mine.q", { hasText: "Et préviens-moi ensuite" }).waitFor();
      expect(await field.inputValue()).toBe("");
      await byBtn(view, "Arrêter").waitFor();
      await byBtn(card, "Autoriser cette fois").click();
      await view.getByText("C'est fait, la réponse vaut 42.").waitFor();
      await view.locator(".bzm:not(.mine)", { hasText: "Et préviens-moi ensuite" }).waitFor();
      await byBtn(card, "Refuser").click();
      await view.getByText("D'accord, je ne touche à rien.").waitFor();
      await card.waitFor({ state: "detached" });
      await byBtn(view, "Actions").click();
      await botAction(page, "Lumen", "Rechercher dans la conversation");
      const find = ui.bySearch(view, "Rechercher dans la conversation");
      await find.fill("vaut 42");
      const hits = view.locator(".bzhits");
      await byOpt(hits).first().waitFor();
      // Enter while typing a new query must never select the previous answer.
      await find.fill("Range mes notes");
      await find.press("Enter");
      expect(await view.locator(".bzm.hit", { hasText: "la réponse vaut 42" }).count()).toBe(0);
      // The protocol counts code points, even when an emoji takes two UTF-16 units.
      await find.fill(" " + "a".repeat(200) + " ");
      await hits.getByText("Rien dans cette conversation.").waitFor();
      await find.fill("🌙".repeat(101));
      await hits.getByText("Rien dans cette conversation.").waitFor();
      await find.fill("🌙".repeat(200) + "a");
      await view
        .getByRole("status")
        .filter({ hasText: /200 caractères/ })
        .waitFor();
      expect(await view.getByRole("listbox").count()).toBe(0);
      expect(await view.locator(".bzfind small").count()).toBe(0);
      await find.fill("42");
      await hits.waitFor({ state: "detached" });
      await find.fill("vaut 42");
      await byOpt(hits).first().click();
      await view.locator(".bzm.hit", { hasText: "la réponse vaut 42" }).waitFor();
      await byBtn(view, "Fermer la recherche").click();
      await byBtn(view, "Ajouter").click();
      const addLabels = (await page.locator(".bzadd .bzmi").allInnerTexts()).map((t) => t.trim());
      expect(addLabels).toEqual([
        "Photo ou vidéo",
        "Prendre une photo",
        "Scanner",
        "Choisir un fichier",
        "Lexique du bot",
      ]);
      await poll(
        async () => {
          const [menu, box] = [
            (await page.locator(".bzadd").boundingBox())!,
            (await view.locator(".bzcmp").boundingBox())!,
          ];
          return (
            Math.abs(menu.x - box.x) <= 1 &&
            Math.abs(menu.y + menu.height - box.y - box.height) <= 1
          );
        },
        { timeout: 5000 },
      ).toBe(true);
      const photo = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = [480, 360];
        const g = canvas.getContext("2d")!;
        g.fillStyle = "#3a2a1e";
        g.fillRect(0, 0, 480, 360);
        const light = g.createLinearGradient(60, 0, 420, 0);
        light.addColorStop(0, "#f0ebe0");
        light.addColorStop(1, "#8a8781");
        g.fillStyle = light;
        g.fillRect(60, 30, 360, 300);
        g.fillStyle = "#2e2e2e";
        for (let y = 60; y < 300; y += 18) g.fillRect(84, y, 312, 3);
        return canvas.toDataURL("image/png").split(",")[1]!;
      });
      const chooser = page.waitForEvent("filechooser");
      await page.locator(".bzadd .bzmi", { hasText: "Scanner" }).click();
      const file = {
        name: "IMG_0042.png",
        mimeType: "image/png",
        buffer: Buffer.from(photo, "base64"),
      };
      await (await chooser).setFiles(file);
      const scan = view.locator(".bzatt span", {
        hasText: /Scan \d{4}-\d{2}-\d{2} \d{2}h\d{2}\.jpg/,
      });
      await scan.waitFor();
      await view.locator(".bzatt span.busy").waitFor({ state: "detached" });
      const seen = await scan.locator("img").evaluate(async (img: HTMLImageElement) => {
        await img.decode();
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = [img.naturalWidth, img.naturalHeight];
        const g = canvas.getContext("2d")!;
        g.drawImage(img, 0, 0);
        const luma = (x: number, y: number) => {
          const [r, green, b] = g.getImageData(x, y, 1, 1).data;
          return (r! * 77 + green! * 150 + b! * 29) >> 8;
        };
        return {
          size: [canvas.width, canvas.height],
          lit: luma(70, 45),
          shadowed: luma(410, 45),
          writing: luma(240, 61),
          table: luma(20, 20),
        };
      });
      expect(seen.size).toEqual([480, 360]);
      expect(seen.lit).toBeGreaterThanOrEqual(236);
      expect(seen.shadowed).toBeGreaterThanOrEqual(232);
      expect(seen.writing).toBeLessThan(110);
      expect(seen.table).toBeLessThan(60);
    }));

  it("keeps all five add actions reachable when the keyboard reduces the available height", () =>
    withBotPage(IPHONE, async (page) => {
      const view = shown(page);
      await page.goto(routeUrl("/bots"));
      await createBot(page, "Lexique compact");
      await view.locator(".bzsetup").waitFor({ state: "detached" });
      await byBtn(view, "Ajouter", true).tap();
      const menu = view.locator(".bzadd");
      await menu.waitFor();
      await page.setViewportSize({ width: 320, height: 225 });
      await poll(
        async () => {
          const box = await menu.boundingBox();
          return (
            !!box &&
            box.y >= 0 &&
            box.x >= 0 &&
            box.x + box.width <= 320 &&
            box.y + box.height <= 225
          );
        },
        { timeout: 3000 },
      ).toBe(true);
      for (const label of ["Photo ou vidéo", "Lexique du bot", "Photo ou vidéo"]) {
        const choice = byBtn(menu, label, true);
        await choice.scrollIntoViewIfNeeded();
        await choice.tap({ trial: true, timeout: 3000 });
      }
      await byBtn(menu, "Lexique du bot").tap();
      await page.setViewportSize({ width: 320, height: 640 });
      await byDlg(page, "Lexique du bot").waitFor();
    }));

  for (const leave of [false, true])
    it(
      leave
        ? "cancels the bot microphone before navigating to the profile"
        : "never submits a dictated bot command before the editable review",
      () =>
        withBotPage(IPHONE, async (page) => {
          const sent: string[] = [];
          page.on("websocket", (socket) =>
            socket.on("framesent", ({ payload }) => {
              const type = (JSON.parse(String(payload)) as { type: string }).type;
              if (type === "thread.send" || type === "thread.queue") sent.push(type);
            }),
          );
          await page.addInitScript(() => {
            const w = window as unknown as {
              SpeechRecognition: unknown;
              ended: () => void;
              cancelled: boolean;
            };
            w.cancelled = false;
            w.SpeechRecognition = class {
              onresult?: (event: unknown) => void;
              onend?: () => void;
              start() {
                w.ended = () => this.onend?.();
                queueMicrotask(() =>
                  this.onresult?.({
                    resultIndex: 0,
                    results: [{ isFinal: true, 0: { transcript: "/lock dictée" } }],
                  }),
                );
              }
              stop() {
                this.onend?.();
              }
              abort() {
                w.cancelled = true;
                this.onend?.();
              }
            };
          });
          const view = shown(page);
          await page.goto(routeUrl("/bots"));
          await createBot(page, leave ? "Micro mobile" : "Micro relecture");
          await view.locator(".bzsetup").waitFor({ state: "detached" });
          await byBtn(view, /^Parler/).click();
          const guide = byDlg(page, "Avant de dicter");
          await guide.getByText(/ne conserve aucun enregistrement/).waitFor();
          expect(await page.evaluate(() => "ended" in window)).toBe(false);
          await byBtn(guide, "Démarrer la reconnaissance").click();
          await view.locator(".bzrec", { hasText: "/lock dictée" }).waitFor();
          if (leave) {
            await view.locator(".bzwho").click();
            await page.waitForURL(/\/profil$/);
          }
          const cancelled = await page.evaluate(() => {
            const w = window as unknown as { ended: () => void; cancelled: boolean };
            w.ended();
            return w.cancelled;
          });
          if (leave) expect(cancelled).toBe(true);
          else {
            const review = byDlg(page, "Relire la dictée");
            await poll(async () => sent.length > 0 || (await review.isVisible())).toBe(true);
            expect(sent).toEqual([]);
            await review.getByRole("textbox").fill("/lock relire");
            await byBtn(review, "Insérer la dictée").click();
            expect(await view.getByRole("textbox", { name: "Message" }).inputValue()).toBe(
              "Dictée — /lock relire",
            );
            await byBtn(view, "Ajouter", true).click();
            await byBtn(view, "Lexique du bot").click();
            const dict = byDlg(page, "Lexique du bot");
            await dict.getByRole("textbox").fill("dictée = src/app.ts");
            await byBtn(dict, "Enregistrer le lexique").click();
            await byBtn(view, "Dicter", true).click();
            await byBtn(view, "Arrêter la dictée").click();
            await byBtn(review, "Remplacer", true).click();
            expect(await review.getByRole("textbox").inputValue()).toBe("/lock src/app.ts");
            await byBtn(review, "Annuler").click();
            expect(await view.getByRole("textbox", { name: "Message" }).inputValue()).toBe(
              "Dictée — /lock relire",
            );
          }
          expect(sent).toEqual([]);
        }),
    );

  it("on a phone, goes back by a swipe from the edge, and opens a bot's menu by a long press", () =>
    withBotPage(IPHONE, async (page) => {
      const view = shown(page);
      await page.goto(routeUrl("/bots"));
      const hermes = view.locator(".bzpin", { hasText: "Hermes" });
      await hermes.waitFor();
      const box = (await hermes.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      const menu = byMenu(page, "Actions de Hermes");
      await menu.waitFor();
      await page.mouse.up();
      expect(page.url()).toMatch(/\/bots$/);
      expect(await menu.getByText("Renommer").count()).toBe(0);
      expect(await menu.getByText("Masquer").count()).toBe(0);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      await hermes.click();
      await page.waitForURL(/\/b\/hermes$/);
      await view.locator(".bzwho", { hasText: "Hermes" }).waitFor();
      await page.locator(".bzpg.gh").waitFor({ state: "detached" });
      const chat = view.locator(".bzscroll.chat");
      await view.getByRole("textbox", { name: "Message" }).waitFor();
      expect(await chat.locator(".bzm").count()).toBe(0);
      expect(await chat.locator(".bl").count()).toBe(0);
      await page.mouse.move(6, 420);
      await page.mouse.down();
      for (let x = 20; x <= 300; x += 20) await page.mouse.move(x, 422);
      await page.mouse.up();
      await page.waitForURL(/\/bots$/);
      await hermes.waitFor();
    }));

  it("on a phone, the « Bots » tab lists the bots above it and opens one, or all of them", () =>
    withBotPage(IPHONE, async (page) => {
      const view = shown(page);
      await page.goto(routeUrl("/"));
      const tabs = byNav(page, "Sections");
      const tabNames = await byBtn(tabs).allInnerTexts();
      expect(tabNames).toEqual(["Nouveau", "Projets", "Bots", "Planner"]);
      await byBtn(tabs, "Bots").tap();
      const list = byMenu(page, "Bots");
      await byItem(list, /^Hermes/).tap();
      await page.waitForURL(/\/b\/hermes$/);
      await view.locator(".bzwho", { hasText: "Hermes" }).waitFor();
      await page.goto(routeUrl("/"));
      await byBtn(tabs, "Projets").tap();
      await byMenu(page, "Projets").waitFor();
      await byBtn(tabs, "Bots").tap();
      await byItem(list, "Tous les bots").tap();
      await page.waitForURL(/\/bots$/);
      await view.locator(".bzpin", { hasText: "Hermes" }).waitFor();
    }));

  it("on a phone, keeps « Tous les bots » working even when the bots list chunk cannot be fetched", () =>
    withBotPage(IPHONE, async (page) => {
      await page.route(/\/assets\/BotsTabList-[^/]+\.js/, (r) =>
        r.fulfill({ status: 404, headers: { "cache-control": "no-store" }, body: "" }),
      );
      await page.goto(routeUrl("/"));
      await byBtn(byNav(page, "Sections"), "Bots").tap();
      await byItem(byMenu(page, "Bots"), "Tous les bots").tap();
      await page.waitForURL(/\/bots$/);
      await shown(page).locator(".bzpin", { hasText: "Hermes" }).waitFor();
    }));
});
