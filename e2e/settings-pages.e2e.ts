// Consolidated settings E2E checks against real `--demo` servers and the shared Chromium server:
// Modèles (favoris), Hermes · Discord, Utilisation, Stockage, Activité, /log, Mémoire, and MCP.
import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { composerOf, type E2eEnv, shots, startE2e, writeFiles } from "./harness.ts";
import * as ui from "./ui.ts";

const { byBtn, byChoice, byDlg, byItem, byNav, byRadio, byRegion, bySwitch, gone, poll } = ui;
const { DESK, IPHONE, PHONE, ready, say, scrollWidth, shot, withPage } = ui;
const WIDE = { viewport: { width: 1440, height: 900 } };

const today = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
};
const withoutHermes = () => {
  const names = ["hermes", "hermes.exe", "hermes.cmd", "hermes.bat"];
  return (process.env.PATH ?? "")
    .split(path.delimiter)
    .filter((d) => !names.some((n) => existsSync(path.join(d, n))))
    .join(path.delimiter);
};

describe("Réglages · Modèles, Hermes, Utilisation et Stockage", () => {
  let env: E2eEnv;
  let output = "";
  beforeAll(async () => {
    env = await startE2e({
      prefix: "moonagentic-settings-e2e-",
      prepare: ({ dir, home }) => {
        mkdirSync(path.join(dir, "Atelier"));
        mkdirSync(path.join(dir, "projet"));
        return { HERMES_HOME: home, PATH: withoutHermes() };
      },
    });
    const collect = (chunk: Buffer) => void (output += chunk.toString());
    env.server.stdout?.on("data", collect);
    env.server.stderr?.on("data", collect);
  });
  afterAll(() => env?.stop());
  it(
    "previews text, contrast, density and motion on one card, applies and restores at 320px",
    () =>
      withPage(
        env,
        { path: "/reglages/appearance", viewport: { width: 320, height: 692 } },
        async (page, errors) => {
          const choice = page.getByLabel("Taille du texte", { exact: true });
          const font = () => page.evaluate(() => getComputedStyle(document.body).fontSize);
          const preview = page.getByRole("group", { name: "Aperçu de l’affichage" });
          const size = () => preview.evaluate((el) => getComputedStyle(el).fontSize);
          await choice.waitFor();
          expect(await font()).toBe("16px");
          expect(await size()).toBe("15px");
          await choice.selectOption("150");
          await page.getByLabel("Contraste renforcé").check();
          await page.getByLabel("Espacement", { exact: true }).selectOption("roomy");
          await page.getByLabel("Réduire les animations").check();
          await poll(size).toBe("22.5px");
          expect(await font()).toBe("16px");
          expect(await page.locator("#main").evaluate((el) => el.inert)).toBe(true);
          await byBtn(page, "Appliquer l’affichage").click();
          await poll(font).toBe("24px");
          const opts = () =>
            page.evaluate(() => {
              const { reading, contrast, density, motion } = document.documentElement.dataset;
              return [reading, contrast, density, motion];
            });
          expect(await opts()).toEqual(["150", "high", "roomy", "reduce"]);
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
          await byBtn(page, "Rétablir l’affichage précédent").click();
          await poll(font).toBe("16px");
          expect(await opts()).toEqual(["100", "auto", "normal", "system"]);
          await choice.selectOption("125");
          await byBtn(page, "Appliquer l’affichage").click();
          await page.reload();
          await poll(font).toBe("20px");
          await byBtn(page, "Valeurs par défaut").click();
          await byBtn(page, "Annuler l’aperçu").click();
          await poll(size).toBe("18.75px");
          expect(errors).toEqual([]);
        },
      ),
    30000,
  );

  it("picks favorites from Réglages › Modèles and orders the wheel across windows", () =>
    withPage(env, { path: "/reglages/models", ...DESK }, (one, errors) =>
      withPage(
        env,
        { path: "/reglages/models", viewport: { width: 390, height: 800 } },
        async (two, e2) => {
          await byBtn(one, "Ajouter un favori").waitFor();
          expect(await one.locator(".fv").count()).toBe(0);
          await shot(one, "favoris-1-vide");
          await byBtn(one, "Ajouter un favori").click();
          const sheet = byDlg(one, "Ajouter un favori");
          for (const name of [/^Agent de démo/, /^Second agent de démo/])
            await byBtn(
              sheet.locator(".gl2").filter({ hasText: name }),
              "Lire ses modèles",
            ).click();
          const add = (name: string) => byBtn(sheet, `Ajouter ${name} aux favoris`);
          await poll(() => add("Démo précis").count(), { timeout: 60_000 }).toBe(2);
          await add("Démo précis").first().click();
          await poll(() => add("Démo rapide").count(), { timeout: 30_000 }).toBe(2);
          await add("Démo rapide").first().click();
          await poll(() => add("Démo rapide").count(), { timeout: 30_000 }).toBe(1);
          await add("Démo rapide").first().click();
          await poll(() => sheet.locator(".fvr").allTextContents(), {
            timeout: 30_000,
          }).toHaveLength(3);
          const search = ui.bySearch(sheet, "Rechercher un modèle");
          await search.fill("zzz");
          await sheet.getByText("Aucun modèle", { exact: true }).waitFor();
          await search.fill("");
          await byBtn(sheet, "Fermer", true).click();
          const order = (p: Page) =>
            p
              .locator(".fv .grip")
              .evaluateAll((g) => g.map((x) => x.getAttribute("data-key") ?? ""));
          await poll(() => order(one), { timeout: 30_000 }).toHaveLength(3);
          const starred = await order(one);
          await shot(one, "favoris-2-liste");
          const grips = byBtn(one, /^Déplacer /);
          await grips.nth(2).focus();
          await one.keyboard.press("ArrowUp");
          await one.keyboard.press("ArrowUp");
          const moved = [starred[2], starred[0], starred[1]];
          await poll(() => order(one), { timeout: 30_000 }).toEqual(moved);
          await poll(() => order(two), { timeout: 30_000 }).toEqual(moved);
          const [handle, next] = [
            await grips.nth(0).boundingBox(),
            await one.locator(".fv").nth(1).boundingBox(),
          ];
          if (!handle || !next) throw new Error("Lignes introuvables.");
          await one.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
          await one.mouse.down();
          await one.mouse.move(handle.x + handle.width / 2, next.y + next.height - 4, { steps: 8 });
          await one.mouse.up();
          await poll(() => order(two), { timeout: 30_000 }).toEqual([
            starred[0],
            starred[2],
            starred[1],
          ]);
          await shot(two, "favoris-3-mobile");
          await byBtn(one, "Modifier", true).click();
          await byBtn(one, /^Retirer .* des favoris$/)
            .first()
            .click();
          await poll(() => order(two), { timeout: 30_000 }).toHaveLength(2);
          expect([...errors, ...e2]).toEqual([]);
        },
      ),
    ));

  it("loads Réglages › Hermes · Discord directly and validates Discord webhook URLs", () =>
    withPage(env, { path: "/reglages/hermes" }, async (page, errors) => {
      const connect = byBtn(page, "Connecter", true);
      await connect.waitFor({ timeout: 15_000 });
      expect(await page.getByText("Connexion coupée").count()).toBe(0);
      await connect.click();
      await byBtn(page, "Copier le réglage pour config.yaml", true).waitFor();
      const field = page.getByLabel("Adresse du webhook Discord");
      await field.fill("https://exemple.fr/pas-discord");
      await byBtn(page, "Enregistrer le webhook", true).click();
      await page.getByText("Ce n'est pas l'adresse d'un webhook Discord").waitFor();
      expect(await field.inputValue()).toBe("https://exemple.fr/pas-discord");
      await field.fill("https://discord.com/api/webhooks/123456/abc-DEF_9");
      await byBtn(page, "Enregistrer le webhook", true).click();
      await byBtn(page, "Envoyer un message de test", true).waitFor();
      await byBtn(page, "Retirer le webhook", true).click();
      await field.waitFor();
      expect(await field.inputValue()).toBe("");
      expect(errors).toEqual([]);
    }));

  it("shows Réglages › Utilisation tokens for the month, by project and by model", () =>
    withPage(env, { viewport: { width: 1280, height: 900 } }, async (page, errors) => {
      await ui.addProject(page, path.join(env.dir, "Atelier"));
      await ui.pickAgent(page);
      for (let turn = 0; turn < 2; turn++) {
        await say(page, "Je n'ai pas trouvé ton bloc de constats");
        const count = () => page.locator(".md").filter({ hasText: '"findings"' }).count();
        await poll(count, { timeout: 30_000 }).toBe(turn + 1);
        if (turn === 0) await page.waitForURL(/\/t\//);
      }
      await gone(byBtn(page, "Arrêter"), 15_000);
      await page.goto(new URL("/reglages/subscriptions", env.url).href);
      const hero = byRegion(page, /^Tokens en /);
      await poll(() => hero.locator(".usg-big b").textContent()).toBe("48 k");
      await poll(() => hero.locator(".usg-stats").textContent()).toContain("Tours2");
      const where = byRegion(page, "Où c'est parti");
      const project = byBtn(where, /Atelier/);
      await poll(() => project.textContent()).toContain("100 %");
      expect(await hero.locator(".usg-mxk").allTextContents()).toEqual(["Démo précis100 %"]);
      await byRadio(where, "Modèles").click();
      await poll(() => where.locator(".usg-row").count()).toBe(1);
      expect(await where.locator(".usg-row").textContent()).toMatch(
        /Démo précis.*Agent de démo · 2 tours.*48 k.*100 %/,
      );
      await byRadio(where, "Projets").click();
      const most = byRegion(page, "Ce qui a le plus consommé");
      const topThread = () => most.locator(".usg-th").first().textContent();
      await poll(topThread).toContain("2 tours · Atelier · Démo précis");
      if (shots) {
        const reloadShot = async (theme: string, width: number, height: number, name?: string) => {
          await page.evaluate((t) => localStorage.setItem("moonagentic.theme", t), theme);
          await page.setViewportSize({ width, height });
          await page.reload();
          await hero.locator(".usg-stats").waitFor();
          if (name) await shot(page, name, 400);
        };
        await page.setViewportSize({ width: 1280, height: 1500 });
        await shot(page, "utilisation-clair", 400);
        await reloadShot("dark", 1280, 1500, "utilisation-sombre");
        await reloadShot("light", 390, 1700, "utilisation-telephone");
        await reloadShot("light", 1280, 900);
      }
      await project.click();
      await most.locator(".usg-bars").waitFor();
      expect(await most.locator(".usg-sr").allTextContents()).toEqual(["Démo précis48 k100 %"]);
      expect(await most.locator(".usg-spl").textContent()).toBe("Modèles utilisés");
      if (shots) await most.screenshot({ path: path.join(shots, "utilisation-projet.png") });
      expect(await most.locator("h2").textContent()).toBe("Atelier");
      await byBtn(page, "Tout voir").click();
      await poll(() => most.locator("h2").textContent()).toBe("Ce qui a le plus consommé");
      await hero.locator(".usg-mxk").click();
      await poll(() => most.locator("h2").textContent()).toBe("Démo précis");
      expect(await most.locator(".usg-sr").allTextContents()).toEqual(["Atelier48 k100 %"]);
      await byBtn(page, "Tout voir").click();
      await most.locator("a.usg-th").first().click();
      await page.waitForURL(/\/t\//);
      expect(errors).toEqual([]);
    }));

  it("warns on every page when another program holds state.sqlite and clears once released", () =>
    withPage(env, { viewport: { width: 1280, height: 800 } }, async (page) => {
      await byBtn(page, "Nouveau projet").first().waitFor();
      const pill = page.locator(".offp.unsaved");
      expect(await pill.count()).toBe(0);
      const other = new DatabaseSync(path.join(env.dataDir, "state.sqlite"));
      other.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE");
      try {
        await page.evaluate(
          async ({ token, projectPath }) => {
            const { ticket } = (await (
              await fetch("/api/ws-ticket", {
                method: "POST",
                headers: { authorization: `Bearer ${token}` },
              })
            ).json()) as { ticket: string };
            const socket = new WebSocket(`ws://${location.host}/ws?ticket=${ticket}`);
            await new Promise((opened) => socket.addEventListener("open", opened, { once: true }));
            socket.send(
              JSON.stringify({
                type: "project.create",
                requestId: "e2e",
                name: "Projet",
                path: projectPath,
              }),
            );
          },
          { token: env.token, projectPath: path.join(env.dir, "projet") },
        );
        await pill.waitFor({ timeout: 15_000 });
        expect(await pill.textContent()).toBe(
          "Base verrouillée par un autre programme : plus rien n'est enregistré",
        );
        await withPage(env, { viewport: IPHONE.viewport }, async (late) => {
          await late.locator(".offp.unsaved").waitFor({ timeout: 15_000 });
        });
      } finally {
        other.exec("ROLLBACK");
        other.close();
      }
      await pill.waitFor({ state: "detached", timeout: 15_000 });
      expect(env.server.exitCode).toBeNull();
      expect(output).not.toMatch(/Erreur imprévue|redémarre/);
    }));
});

describe("Réglages › Activité et /log", () => {
  let env: E2eEnv;
  beforeAll(async () => {
    env = await startE2e({ prefix: "moonagentic-actlog-e2e-" });
  });
  afterAll(() => env?.stop());

  async function openDemoThread(page: Page, folderName: string) {
    const project = path.join(env.dir, folderName);
    writeFiles(project, { "README.md": "# Démo\n" });
    await ui.addProject(page, project);
    await ready(page);
    await ui.pickAgent(page);
    await ui.setAccess(page, /Accès complet/);
    await say(page, "Bonjour");
    await page.waitForURL(/\/t\//);
    return composerOf(page);
  }

  it("lists what happened today in Réglages › Activité, filters it, and shows details on desktop and phone", () =>
    withPage(env, undefined, async (page) => {
      await openDemoThread(page, "atelier");
      await page
        .getByText(/Réponse de démo|Bonjour/)
        .first()
        .waitFor();
      await page.goto(new URL("/reglages/activity", env.url).href);
      const todayRegion = byRegion(page, "Aujourd'hui");
      await todayRegion.getByText(/^Tour terminé – /).waitFor({ timeout: 20_000 });
      await todayRegion.getByText(/^Fil ouvert – /).waitFor();
      await ui.byTab(page, /^Seul/).click();
      await gone(todayRegion.getByText(/^Fil ouvert – /));
      await todayRegion.getByText(/^Tour terminé – /).waitFor();
      await ui.byTab(page, /^Tous/).click();
      await todayRegion.getByText(/^Fil ouvert – /).click();
      const detail = page.locator(".actdet");
      await detail.getByText("Par toi").waitFor();
      await detail.getByText("Agent de démo").first().waitFor();
      if (shots) {
        await shot(page, "activite-bureau", 600);
        await page.emulateMedia({ colorScheme: "dark" });
        await shot(page, "activite-bureau-sombre", 400);
        await page.emulateMedia({ colorScheme: "light" });
      }
      const search = page.getByLabel("Rechercher dans l'activité");
      await search.fill("zzz introuvable");
      await page.getByText("Rien ne correspond.").waitFor();
      await search.fill("");
      await page.setViewportSize(IPHONE.viewport);
      await todayRegion.getByText(/^Fil ouvert – /).waitFor();
      expect(await scrollWidth(page)).toBeLessThanOrEqual(390);
      await shot(page, "activite-telephone", 600);
      await todayRegion.getByText(/^Tour terminé – /).click();
      const pushed = page.locator(".actpage.in");
      await pushed.getByText("Durée").waitFor();
      expect(await page.locator(".sheet.on").count()).toBe(0);
      await shot(page, "activite-telephone-detail", 800);
      await byBtn(pushed, "Retour : Activité").click();
      await gone(page.locator(".actpage"));
      await todayRegion.getByText(/^Tour terminé – /).waitFor();
    }));

  it("shows /log in the chat, redacts secrets, copies it whole, and fits a phone", () =>
    withPage(env, undefined, async (page, _err, context) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: env.origin });
      const composer = await openDemoThread(page, "journal");
      const threadId = decodeURIComponent(new URL(page.url()).pathname.split("/").pop()!);
      mkdirSync(path.join(env.dataDir, "logs"), { recursive: true });
      appendFileSync(
        path.join(env.dataDir, "logs", `moonagentic-${today()}.log`),
        `12:00:00 [coordinateur] fil ${threadId} ouvert par le coordinateur coo-123456 · agent demo (demandé)\n` +
          `12:00:01 GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n`,
      );
      await composer.fill("/lo");
      await ui
        .byOpt(page, /^\/log/)
        .first()
        .click();
      const card = byRegion(page, "Journal");
      await ui.byHeading(card, "Journal MoonAgentic").waitFor();
      expect(await composer.inputValue()).toBe("");
      await ui.byHeading(card, "Ce fil", true).waitFor();
      await card.getByText("ouvert par le coordinateur coo-123456").first().waitFor();
      const shown = (await card.textContent()) ?? "";
      expect(shown).toContain("Agent de démo");
      expect(shown).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
      await shot(page, "log", 1500);
      await byBtn(card, "Copier").click();
      await byBtn(card, "Copié").waitFor();
      const copied = (await page.evaluate(() => navigator.clipboard.readText())).replace(
        /\r\n/g,
        "\n",
      );
      expect(copied.startsWith("# Journal MoonAgentic\n")).toBe(true);
      expect(copied).toContain(`(\`${threadId}\`)`);
      expect(copied).toContain("## Le serveur sur ce fil\n\n```text\n12:00:00 [coordinateur] fil");
      expect(copied).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
      await byBtn(card, "Fermer le journal").click();
      await gone(card);
      await page.setViewportSize(IPHONE.viewport);
      await say(page, "/log");
      await card.getByText("ouvert par le coordinateur coo-123456").first().waitFor();
      const box = await card.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
      expect(await scrollWidth(page)).toBeLessThanOrEqual(390);
      await shot(page, "log-mobile", 1500);
    }));
});

describe("Réglages · Mémoire et serveurs MCP par projet", () => {
  let env: E2eEnv;
  let claudeNotes: string;
  beforeAll(async () => {
    env = await startE2e({
      prefix: "moonagentic-memmcp-e2e-",
      prepare: ({ dir, home, dataDir }) => {
        const [alpha, beta] = [path.join(dir, "Alpha"), path.join(dir, "Beta")];
        mkdirSync(alpha);
        mkdirSync(beta);
        mkdirSync(dataDir, { recursive: true });
        const store = new Store(path.join(dataDir, "state.sqlite"));
        store.addProject({ id: "alpha", name: "Alpha", path: alpha, createdAt: 0 });
        store.addProject({ id: "beta", name: "Beta", path: beta, createdAt: 1 });
        store.setProjectMemory(
          "alpha",
          "- Lancer pnpm test avant chaque PR\n- Jamais de force-push",
        );
        store.close();
        claudeNotes = path.join(
          home,
          ".claude",
          "projects",
          alpha.replace(/[^a-zA-Z0-9]/g, "-"),
          "memory",
        );
        writeFiles(claudeNotes, {
          "tests.md":
            "---\nname: tests\ndescription: Relancer seulement les tests rouges\ntype: feedback\n---\n\nLes runners Windows sont lents.\n",
          "MEMORY.md": "- [Tests](tests.md)\n",
        });
        return { CLAUDE_CONFIG_DIR: "", HERMES_HOME: path.join(home, ".hermes") };
      },
    });
  });
  afterAll(() => env?.stop());

  async function openMemory(page: Page) {
    await page.goto(env.url);
    await page.locator("#scr").waitFor();
    await page.goto(new URL("/reglages/memory", env.url).toString());
    const region = byRegion(page, "Mémoire");
    await byBtn(region, "Retenir").waitFor();
    return region;
  }

  it("lists memory notes by group, opens one beside the list, remembers, moves and forgets", () =>
    withPage(env, { ...WIDE, raw: true }, async (page) => {
      const region = await openMemory(page);
      const alpha = byRegion(region, "Alpha");
      await poll(() => alpha.locator(".memr .memt").allTextContents()).toEqual([
        "Lancer pnpm test avant chaque PR",
        "Jamais de force-push",
        "Relancer seulement les tests rouges",
      ]);
      await poll(() => alpha.locator(".memr .mems").allTextContents()).toEqual([
        "",
        "",
        "tests.md",
      ]);
      const card = region.locator(".memside");
      await poll(() => card.locator(".memct").textContent()).toBe(
        "Lancer pnpm test avant chaque PR",
      );
      await byBtn(alpha, "Relancer seulement les tests rouges").click();
      await poll(() => card.locator(".memq2 blockquote").textContent()).toBe(
        "Les runners Windows sont lents.",
      );
      await shot(page, "memoire-1-note-claude", 600);
      await byBtn(region, "Retenir").click();
      const pop = byDlg(page, "Retenir");
      await pop.getByRole("textbox", { name: "La note" }).fill("Répondre en français");
      await shot(page, "memoire-2-retenir", 600);
      await byBtn(pop, "Retenir").click();
      await gone(pop);
      const you = byRegion(region, "À propos de toi");
      await byBtn(you, "Répondre en français").click();
      await poll(() => card.locator(".memmeta").textContent()).toContain("Par toi");
      await byBtn(card, "Partout").click();
      await byChoice(page, "Beta").click();
      await byBtn(byRegion(region, "Beta"), "Répondre en français").waitFor();
      await gone(you);
      await byBtn(alpha, "Relancer seulement les tests rouges").click();
      await byBtn(card, "Oublier").click();
      await card.locator(".memyes").click();
      const alphaNotes = () => alpha.locator(".memr .memt").allTextContents();
      await poll(alphaNotes).not.toContain("Relancer seulement les tests rouges");
      expect(readdirSync(claudeNotes)).toEqual(["MEMORY.md"]);
      await ui.bySearch(region, "Chercher dans la mémoire").fill("force");
      await poll(() => region.locator(".memr .memt").allTextContents()).toEqual([
        "Jamais de force-push",
      ]);
      await shot(page, "memoire-3-recherche", 600);
    }));

  it("opens a memory note and Retenir on a page of its own on a phone", () =>
    withPage(env, { ...IPHONE, raw: true }, async (page) => {
      const region = await openMemory(page);
      const settledFull = async (dlg: Locator) => {
        await poll(() => dlg.evaluate((el) => getComputedStyle(el).transform)).toBe("none");
        expect(await dlg.evaluate((el) => el.getBoundingClientRect().width)).toBe(390);
      };
      expect(await region.locator(".memside").count()).toBe(0);
      await byBtn(region, "Jamais de force-push").click();
      const note = byDlg(page, "Note de la mémoire");
      await poll(() => note.locator(".memct").textContent()).toBe("Jamais de force-push");
      await settledFull(note);
      await shot(page, "memoire-4-telephone", 600);
      await byBtn(note, "Retour à la mémoire").click();
      await gone(note);
      await byBtn(region, "Jamais de force-push").waitFor();
      await byBtn(region, "Jamais de force-push").click();
      await poll(() => note.count()).toBe(1);
      await page.keyboard.press("Escape");
      await gone(note);
      expect(new URL(page.url()).pathname).toBe("/reglages/memory");
      await byBtn(region, "Retenir").click();
      const remember = byDlg(page, "Retenir");
      await settledFull(remember);
      await remember.getByRole("textbox", { name: "La note" }).waitFor();
      await shot(page, "memoire-6-retenir-telephone", 600);
      await byBtn(remember, "Annuler").click();
      await gone(remember);
    }));

  it("lights up today's memory notes on opening and brings in live notes from another screen", () =>
    withPage(env, { ...WIDE, raw: true }, async (page) => {
      const region = await openMemory(page);
      const todayBtn = byBtn(region, "Répondre en français");
      await poll(() => todayBtn.getAttribute("class")).toContain("today");
      expect(await region.locator(".mem").getAttribute("class")).toContain("memanim");
      const dotLabel = await todayBtn.locator(".memdot").getAttribute("aria-label");
      expect(dotLabel).toMatch(/^Ajoutée à (\d\d:\d\d|l'instant)$/);
      expect(await byBtn(region, "Jamais de force-push").locator(".memdot").count()).toBe(0);
      await todayBtn.click();
      await gone(todayBtn.locator(".memdot"));
      await page.reload();
      await byBtn(region, "Jamais de force-push").waitFor();
      expect(await todayBtn.locator(".memdot").count()).toBe(0);
      await withPage(env, { ...WIDE, raw: true }, async (other) => {
        const there = await openMemory(other);
        await byBtn(there, "Retenir").click();
        const pop = byDlg(other, "Retenir");
        await pop.getByRole("textbox", { name: "La note" }).fill("Tutoyer dans les réponses");
        await byBtn(pop, "Retenir").click();
        const born = byBtn(region, "Tutoyer dans les réponses");
        await poll(() => born.getAttribute("class")).toContain("memborn");
        expect(await born.locator(".memdot").getAttribute("aria-label")).toBe(
          "Ajoutée à l'instant",
        );
        await poll(() => region.locator(".memn").getAttribute("class")).toContain("memup");
        await shot(page, "memoire-5-en-direct", 600);
        await poll(() => born.getAttribute("class"), { timeout: 5000 }).not.toContain("memborn");
      });
    }));

  async function askMcp(page: Page, project: string, text: string) {
    await byBtn(
      page.getByRole("complementary", { name: "Menu" }),
      new RegExp(`^${project}`),
    ).click();
    await page.waitForURL(/\/p\//);
    await ui.directThread(page);
    await ready(page);
    await ui.pickAgent(page);
    await composerOf(page).click();
    await byBtn(page, "Ajouter", true).click();
    const servers = (await byItem(page, /^Serveurs MCP/).textContent()) ?? "";
    await page.keyboard.press("Escape");
    await say(page, text);
    const answer = page.getByText(`Tu m'as demandé : « ${text} »`);
    await answer.waitFor();
    await page.getByText("Modifier src/app.ts").first().waitFor();
    // A tool follows the last fragment. Compare the rendered message with
    // the committed demo reply before testing both inclusion and exclusion:
    // a prefix alone would incorrectly pass the exclusion assertion.
    const id = await page
      .locator(".feed [data-item]")
      .filter({ has: answer })
      .getAttribute("data-item");
    expect(id).toBeTruthy();
    const db = new DatabaseSync(path.join(env.dataDir, "state.sqlite"), { readOnly: true });
    try {
      // Another thread may already be asking to modify the same file.
      // Only a subsequent item in this reply's own thread seals the text.
      const reply = db.prepare(`SELECT json_extract(a.data, '$.text') AS text
        FROM items a WHERE a.id = ? AND json_extract(a.data, '$.kind')='agent'
        AND EXISTS (SELECT 1 FROM items b WHERE b.thread_id=a.thread_id AND b.seq>a.seq
          AND json_extract(b.data, '$.kind') IN ('tool','permission'))`);
      await poll(() => reply.get(id!)?.text).toBeTruthy();
      const full = String(reply.get(id!)!.text).trim();
      expect(full).toContain(`Tu m'as demandé : « ${text} »`);
      await poll(async () => (await answer.textContent())?.trim()).toBe(full);
      return { servers, answer: full };
    } finally {
      db.close();
    }
  }
  const openServers = async (page: Page) => {
    await byBtn(page, "Réglages").click();
    await byBtn(byNav(page, "Réglages"), "Connexions et MCP").click();
    return byRegion(page, "Connexions et MCP");
  };
  const closeSettings = (page: Page) => byBtn(page, "Fermer les réglages").click();

  it("scopes an MCP server to picked projects and updates across reloads", () =>
    withPage(env, undefined, async (page) => {
      let list = await openServers(page);
      await byBtn(list, "Ajouter un serveur").click();
      const add = byDlg(page, "Ajouter un serveur");
      await add.getByLabel("Nom").fill("fichiers");
      await add.getByLabel("Commande", { exact: true }).fill("npx -y serveur-fichiers");
      await byBtn(add, "Projets : Tous les projets").click();
      await byBtn(add, "Alpha", true).click();
      await byBtn(add, "Projets : Alpha").waitFor();
      await shot(page, "s1-ajout");
      await byBtn(add, "Ajouter", true).click();
      const row = byBtn(list, /^fichiers/);
      await row.waitFor();
      expect(await row.locator("small").textContent()).toBe("Alpha");
      await closeSettings(page);
      const inAlpha = await askMcp(page, "Alpha", "Un");
      expect(inAlpha.servers).toBe("Serveurs MCP1");
      expect(inAlpha.answer).toContain("Serveurs MCP reçus : fichiers.");
      const inBeta = await askMcp(page, "Beta", "Deux");
      expect(inBeta.servers).toBe("Serveurs MCP");
      expect(inBeta.answer).not.toContain("Serveurs MCP reçus");
      list = await openServers(page);
      await row.click();
      const sheet = byDlg(page, "fichiers");
      await byBtn(sheet, "Projets : Alpha").click();
      const pressed = (name: string) => byBtn(sheet, name, true).getAttribute("aria-pressed");
      expect(await pressed("Alpha")).toBe("true");
      expect(await pressed("Beta")).toBe("false");
      await shot(page, "s1-pour-qui");
      await byBtn(sheet, "Tous les projets", true).click();
      await bySwitch(sheet, /relecteurs et l'arbitre d'une revue/).click();
      const sub = () => row.locator("small").textContent();
      const matrix = byDlg(page, "Matrice des accès MCP");
      await byBtn(sheet, "Prévisualiser la portée").click();
      await matrix.getByText(/accès ajoutés/).waitFor();
      await matrix.getByText(/Connexion actuelle inconnue/).waitFor();
      expect(await sub()).toBe("Alpha");
      await byBtn(matrix, "Appliquer cette portée").click();
      await gone(matrix);
      await poll(sub).toBe("Tous les projets · relecteurs compris");
      // Undo and redo via the very same preview. Neither proposal may widen
      // the actual scope until it has been confirmed.
      for (const [before, after] of [
        ["Tous les projets · relecteurs compris", "Alpha"],
        ["Alpha", "Tous les projets · relecteurs compris"],
      ] as const) {
        await byBtn(sheet, "Préparer le retour").click();
        await byBtn(matrix, "Appliquer cette portée").waitFor();
        expect(await sub()).toBe(before);
        await byBtn(matrix, "Appliquer cette portée").click();
        await gone(matrix);
        await poll(sub).toBe(after);
      }
      await byBtn(sheet, "Fermer", true).click();
      await closeSettings(page);
      const again = await askMcp(page, "Beta", "Trois");
      expect(again.servers).toBe("Serveurs MCP1");
      expect(again.answer).toContain("Serveurs MCP reçus : fichiers.");
      await page.reload();
      list = await openServers(page);
      await poll(sub).toBe("Tous les projets · relecteurs compris");
    }));

  it("lists an MCP server's tools and restricts it to picked agents", () => {
    const script = path.join(env.dir, "outils.cjs");
    writeFileSync(
      script,
      `require("node:fs").writeFileSync(__filename+".seen","probe");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line); if (m.id === undefined) return;
  const result = m.method === "initialize"
    ? { protocolVersion: "2025-06-18", capabilities: {} }
    : { tools: [{ name: "browser_click", description: "Clique",inputSchema:{properties:{target:{default:"VALEUR-PRIVEE"}}} }, { name: "browser_type" }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
});`,
    );
    return withPage(env, { raw: true }, async (page) => {
      // Inspect replies too: hiding a value in JSX would still send it to the phone.
      const metadata: string[] = [];
      page.on("websocket", (ws) =>
        ws.on("framereceived", ({ payload }) => {
          const msg = JSON.parse(String(payload));
          if (msg.type === "mcpServers" || msg.type === "mcpTools") metadata.push(String(payload));
          if (msg.type === "snapshot") metadata.push(JSON.stringify(msg.snapshot.mcpServers));
        }),
      );
      await page.goto(env.url);
      const list = await openServers(page);
      await byBtn(list, "Ajouter un serveur").click();
      const add = byDlg(page, "Ajouter un serveur");
      await add.getByLabel("Nom").fill("navigateur");
      await add.getByLabel("Commande", { exact: true }).fill(`node ${script}`);
      await byBtn(add, "Ajouter", true).click();
      const row = byBtn(list, /^navigateur/);
      await row.click();
      const sheet = byDlg(page, "navigateur");
      await byBtn(sheet, "Consulter la matrice").click();
      const matrix = byDlg(page, "Matrice des accès MCP");
      await matrix.getByText(/Outils inconnus/).waitFor();
      await byBtn(matrix, "Retour", true).click();
      await gone(matrix);
      await byBtn(sheet, /^Outils/).click();
      expect(existsSync(script + ".seen")).toBe(false);
      await byBtn(sheet, "Vérifier maintenant").click();
      const tools = sheet.getByLabel("Outils de navigateur");
      await tools.getByText("browser_click").waitFor({ timeout: 30_000 });
      await tools.getByText("browser_type").waitFor();
      await byBtn(sheet, /^Outils\s*2/).waitFor();
      const demo = bySwitch(sheet, "Donner à Agent de démo");
      expect(await demo.getAttribute("aria-checked")).toBe("true");
      await demo.click();
      await poll(() => demo.getAttribute("aria-checked")).toBe("false");
      await shot(page, "s3-outils-agents");
      await byBtn(sheet, "Prévisualiser la portée").click();
      await matrix.getByText(/champs annoncés · target/).waitFor();
      expect(await matrix.innerText()).not.toContain("VALEUR-PRIVEE");
      expect(await matrix.innerText()).not.toContain(script);
      expect(metadata.join(" ")).toContain("browser_click");
      expect(metadata.join(" ")).toContain("navigateur");
      expect(metadata.join(" ")).not.toContain("outils.cjs");
      expect(metadata.join(" ")).not.toContain("VALEUR-PRIVEE");
      expect(existsSync(script + ".seen")).toBe(true);
      await byBtn(matrix, "Appliquer cette portée").click();
      await gone(matrix);
      await byBtn(sheet, "Préparer le retour").click();
      await matrix.getByText(/accès ajoutés/).waitFor();
      await byBtn(matrix, "Retour", true).click();
      await gone(matrix);
      await byBtn(sheet, "Annuler les modifications").click();
      await poll(() => row.locator("small").textContent()).not.toBe("Tous les projets");
      await byBtn(sheet, "Fermer", true).click();
      await closeSettings(page);
      expect((await askMcp(page, "Alpha", "Quatre")).answer).not.toContain("navigateur");
    });
  });

  it("fits the MCP project chooser on a phone", () =>
    withPage(env, PHONE, async (page) => {
      await byBtn(page, "Ajouter", true).click();
      await byItem(page, /^Serveurs MCP/).click();
      await byBtn(page, /^fichiers/).click();
      const sheet = byDlg(page, "fichiers");
      await byBtn(sheet, /^Projets : /).click();
      await byBtn(sheet, "Beta", true).click();
      await byBtn(sheet, "Projets : Beta", true).waitFor();
      await shot(page, "s1-telephone");
      expect(await scrollWidth(page)).toBeLessThanOrEqual(390);
      const box = (await sheet.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }));
});
