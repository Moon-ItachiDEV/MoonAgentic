// First end-to-end check: the built app, the real server, the demo agent, a real browser.
import { existsSync } from "node:fs";
import path from "node:path";
import type { ServerMessage } from "@moonagentic/protocol";
import type { Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composerOf, type E2eEnv, initE2eGitRepo, startE2e, writeFiles } from "./harness.ts";
import { standIn } from "./stand-in.ts";
import * as ui from "./ui.ts";

const { byBtn, byDlg, byItem, byChoice, byRadio, byMenu, byRegion, gone, poll, say, shot } = ui;
const { DESK, PHONE, addProject, directThread, pickAgent, ready, scrollWidth, setAccess } = ui;
const WIDE = { viewport: { width: 1440, height: 900 } };

let env: E2eEnv;
let project: string;
/** A git repository, for a project's page and its coordinator. */
let repo: string;

beforeAll(async () => {
  env = await startE2e({
    prefix: "moonagentic-e2e-",
    prepare: ({ dir, home }) => {
      project = path.join(dir, "projet");
      writeFiles(project, {
        "src/app.ts": "export const answer = 41;\n",
        "README.md": "# Démo\n",
        ".claude/skills/revue/SKILL.md":
          "---\nname: revue\ndescription: Relit le code\n---\nRelis.\n",
        ".claude/skills/audit-ui/SKILL.md":
          "---\nname: audit-ui\ndescription: Audite l'interface\n---\nAudite.\n",
        ".claude/skills/contexte/SKILL.md":
          "---\nname: contexte\ndescription: Fond\nuser-invocable: false\n---\nFond.\n",
        ".moonagentic/commands/deploy.md":
          "---\ndescription: Déploie la branche\n---\nDéploie $ARGUMENTS.\n",
      });
      repo = path.join(dir, "depot");
      initE2eGitRepo(repo, {
        "src/app.ts": "export const answer = 41;\n",
        "README.md": "# Dépôt\n",
      });
      const skills = [
        "traduction",
        "maquette",
        "schema-bdd",
        "migration",
        "journal-de-bord",
        "notes-de-version",
      ];
      const longDesc =
        "Traduit les textes de l'interface dans chaque langue prise en charge, en gardant le ton et la longueur de chaque phrase";
      writeFiles(
        home,
        Object.fromEntries(
          skills.map((name, i) => [
            `.claude/skills/${name}/SKILL.md`,
            `---\nname: ${name}\ndescription: ${i === 0 ? longDesc : "Aide"}\n---\nFais-le.\n`,
          ]),
        ),
      );
      const bin = path.join(dir, "bin");
      standIn(
        bin,
        "gh",
        [
          "const what = process.argv[3] ?? '';",
          "if (what === 'user') console.log('moon');",
          `else if (what.startsWith('user/repos')) { console.log('{"f":"moon/app","p":false,"d":"Une appli","t":null}'); console.log('{"f":"moon/site","p":true,"d":null,"t":null}'); }`,
          "else process.exit(1);\n",
        ].join("\n"),
      );
      return { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` };
    },
  });
});
afterAll(() => env?.stop());

const run = (opts: Parameters<E2eEnv["openPage"]>[0], fn: (page: Page) => Promise<void>) =>
  ui.withPage(env, opts, fn);
/** The model pill of the composer, which names who answers. It shows with the composer open. */
const pill = (page: Page) => byBtn(page, /^Agent : /);
/** The sidebar, and its pages. */
const menu = (page: Page) => page.getByRole("complementary", { name: "Menu" });
const options = (page: Page) => page.locator("#composer-suggest [role=option]");
const supervised = (page: Page) => setAccess(page, /Demande d'abord/);
const fitsPhone = async (page: Page) => expect(await scrollWidth(page)).toBeLessThanOrEqual(390);
const inside = async (loc: Locator, w = 390, h = 780) => {
  const b = await loc.boundingBox();
  return !!b && b.x >= 0 && b.y >= 0 && b.x + b.width <= w && b.y + b.height <= h;
};
const openAction = async (page: Page, item: string) => {
  await byBtn(page, "Actions du fil").click();
  await byItem(page, item).click();
};
const openSearch = async (page: Page, query: string) => {
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Rechercher" }).fill(query);
};
const escGone = async (page: Page, m: Locator) => {
  await page.keyboard.press("Escape");
  await gone(m);
};
const ctxPick = async (target: Locator, m: Locator, item: string) => {
  await target.click({ button: "right" });
  await byItem(m, item).click();
};
async function startOffProject(page: Page, prompt: string) {
  await byBtn(menu(page), "Nouvelle discussion").click();
  await ready(page);
  await composerOf(page).click();
  await byBtn(page, "Ajouter", true).click();
  await byItem(page, /^Projet/).click();
  const where = ui.whereChoices(page);
  await where
    .getByText(/^Hors projet/)
    .first()
    .click();
  await where.waitFor({ state: "hidden" });
  await pickAgent(page);
  await supervised(page);
  await say(page, prompt);
  await page.waitForURL(/\/t\//);
}
async function pickRadioFromDialog(dialog: Locator, target: Locator) {
  await poll(async () => {
    if (await target.count()) return true;
    const all = byBtn(dialog, "Tous", true);
    if (await all.count()) await all.click();
    return false;
  }).toBe(true);
  await target.click();
}

describe("composer", () => {
  it("offers commands, files and skills, sends them, pins the thread and finds it again", () =>
    run(DESK, async (page) => {
      const c = composerOf(page);
      const firstOpt = options(page).first();
      await addProject(page, project);
      await ready(page);
      await pickAgent(page);
      await c.click();
      await poll(() => pill(page).getAttribute("aria-label")).toContain("Agent de démo");
      // `/` lists the project's commands.
      await c.fill("/dep");
      await poll(() => firstOpt.textContent()).toContain("/deploy");
      await shot(page, "c1-commandes");
      await c.press("Escape");
      expect(await options(page).count()).toBe(0);
      await c.fill("");
      await c.fill("/dep");
      await firstOpt.waitFor();
      await c.press("Enter");
      expect(await c.inputValue()).toBe("/deploy ");
      // `/` opens commands mid-message too.
      await c.fill("");
      await c.pressSequentially("donne ton avis sur le projet /");
      await poll(() => options(page).count()).toBeGreaterThan(1);
      await c.pressSequentially("dep");
      await poll(() => firstOpt.textContent()).toContain("/deploy");
      await shot(page, "c7-commande-milieu");
      await c.press("Enter");
      expect(await c.inputValue()).toBe("donne ton avis sur le projet /deploy ");
      // `@` searches files, `$` skills, and `/` offers invocable skills too.
      await c.fill("Lis @app");
      await poll(() => firstOpt.textContent()).toContain("app.ts");
      await shot(page, "c2-fichiers");
      await c.press("Enter");
      await c.pressSequentially("avec $rev");
      await poll(() => firstOpt.textContent()).toContain("revue");
      await shot(page, "c3-skills");
      await c.press("Tab");
      const typed = await c.inputValue();
      expect(typed).toBe("Lis @src/app.ts avec $revue ");
      await c.fill("/audit");
      await poll(() => firstOpt.textContent()).toContain("/audit-ui");
      expect(await firstOpt.textContent()).toContain("Skill");
      await shot(page, "c8-skill-dans-slash");
      await c.press("Enter");
      expect(await c.inputValue()).toBe("$audit-ui ");
      await c.fill("/contex");
      expect(await options(page).count()).toBe(0);
      await c.fill("$contex");
      await page.getByText("Aucun skill ne correspond.").waitFor();
      await c.fill(typed);
      await setAccess(page, /Accès complet/);
      await c.press("Enter");
      await page.getByText("C'est fait, la réponse vaut 42.").waitFor();
      // On the computer the agent's plan is its card under the conversation, not where given.
      const plan = page.locator(".view .plcard");
      await poll(() => plan.locator(".plm.d").count()).toBe(2);
      expect(await page.locator(".view .plan.ap").count()).toBe(0);
      const attached = page.getByText("Pièces jointes : app.ts (texte), SKILL.md (texte).");
      expect(await attached.count()).toBe(0);
      const back = await ui.openTurnDetail(page);
      await attached.waitFor();
      await page.locator(".det .fold").last().click();
      await back();
      // Agent's own commands join `/`; Ctrl+K pins and finds the thread.
      await c.fill("/");
      await poll(async () => (await options(page).allTextContents()).join(" | ")).toContain(
        "/explique",
      );
      await shot(page, "c4-commandes-agent");
      await openSearch(page, "Épingler cette");
      await ui.byOpt(page, /Épingler cette discussion/).click();
      await menu(page).getByText("Épinglés").waitFor();
      await page.goto(env.url.replace(/\?.*$/, ""));
      await menu(page).getByText("Épinglés").waitFor();
      await openSearch(page, "Pièces jointes");
      const hit = ui.byOpt(page, /Pièces jointes/);
      await hit.waitFor();
      await shot(page, "c5-recherche");
      await page.keyboard.press("ArrowDown");
      await hit.click();
      await poll(() => page.url()).toMatch(/\/t\//);
    }));

  it("shows each agent's state, adds an agent, and answers a request in its thread", () =>
    run(DESK, async (page) => {
      await byBtn(menu(page), "Réglages").click();
      await byBtn(ui.byNav(page, "Réglages"), /^Agents/).click();
      const agents = byRegion(page, "Agents");
      const demoRow = byBtn(agents, /^Agent de démo/);
      await demoRow.click();
      const demo = byDlg(page, "Agent de démo", true);
      await byBtn(demo, "Vérifier").click();
      await demo.getByText("Prêt", { exact: true }).waitFor();
      await demo.getByText("moonagentic-demo 0.1.0").waitFor();
      await byBtn(demo, "Fermer", true).click();
      await demoRow.getByText("Prêt").waitFor();
      await byBtn(agents, "Ajouter un agent").click();
      const adding = byDlg(page, "Ajouter un agent");
      await adding.getByLabel("Nom").fill("Mon agent");
      await adding.getByLabel("Commande qui le lance en mode ACP").fill("pas-une-commande-e2e acp");
      await byBtn(adding, "Ajouter", true).click();
      const mineRow = byBtn(agents, /^Mon agent/);
      await mineRow.click();
      const mine = byDlg(page, "Mon agent");
      await mine
        .getByText("Commande introuvable sur cette machine : pas-une-commande-e2e")
        .waitFor();
      await shot(page, "c7-connexions");
      await byBtn(mine, "Retirer cet agent").click();
      await byBtn(ui.byAlert(page), "Retirer", true).click();
      await gone(mineRow);
      await byBtn(page, "Fermer les réglages").click();
      await pickAgent(page);
      await supervised(page);
      await say(page, "Corrige la réponse");
      const line = byBtn(menu(page), /^Corrige la réponse/).first();
      await line.getByRole("img", { name: "Attend ta réponse" }).waitFor({ timeout: 30_000 });
      await line.click();
      const decision = page.locator(".dc");
      await decision.getByText("Modifier src/app.ts").waitFor();
      await shot(page, "c8-demande-dans-le-fil");
      await byBtn(decision, "Autoriser cette fois").click();
      await page.getByText("C'est fait, la réponse vaut 42.").last().waitFor();
      expect(await line.getByRole("img", { name: "Attend ta réponse" }).count()).toBe(0);
    }));

  it("fits a phone screen, suggestions included", () =>
    run(PHONE, async (page) => {
      await composerOf(page).fill("/");
      await options(page).first().waitFor();
      const box = await page.locator("#composer-suggest").boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
      await fitsPhone(page);
      await shot(page, "c6-mobile");
    }));

  it("scrolls the command list up and down only, on a phone", () =>
    run(PHONE, async (page) => {
      await composerOf(page).fill("/");
      await options(page).first().waitFor();
      const list = page.locator("#composer-suggest .sgl");
      expect(
        await list.evaluate((el) => {
          const style = getComputedStyle(el);
          const rows = [...el.querySelectorAll<HTMLElement>("[role=option]")];
          const edge = el.getBoundingClientRect().right;
          return {
            scrolls: el.scrollHeight > el.clientHeight,
            wider: el.scrollWidth - el.clientWidth,
            outside: rows.filter((r) => r.getBoundingClientRect().right > edge + 0.5).length,
            sideways: style.overflowX,
            chains: style.overscrollBehaviorY,
            touch: style.touchAction,
          };
        }),
      ).toEqual({
        scrolls: true,
        wider: 0,
        outside: 0,
        sideways: "hidden",
        chains: "contain",
        touch: "pan-y",
      });
      await list.evaluate((el) => el.scrollBy({ left: 200 }));
      expect(await list.evaluate((el) => el.scrollLeft)).toBe(0);
      await shot(page, "c8-mobile-liste");
    }));

  it("fits the models heading and three multiline installation hints across five phone settings and two fonts", () =>
    run(
      { ...PHONE, raw: true, viewport: { width: 320, height: 692 }, reducedMotion: "reduce" },
      async (page) => {
        // Keep the original three adjacent hints, even on developer machines with CLIs installed.
        const instructions = new Map([
          [
            "antigravity",
            "Installe Antigravity CLI (commande agy), puis lance « agy » une fois pour te connecter.",
          ],
          ["cursor", "Installe Cursor CLI (commande agent), puis lance « agent login » une fois."],
          [
            "hermes",
            "Installe Hermes Agent avec son extension ACP, puis lance « hermes model » une fois.",
          ],
        ]);
        await page.routeWebSocket(/\/ws\b/, (socket) => {
          const server = socket.connectToServer();
          server.onMessage((data) => {
            const msg: ServerMessage = JSON.parse(String(data));
            const list =
              msg.type === "snapshot"
                ? msg.snapshot.agents
                : msg.type === "agents"
                  ? msg.agents
                  : undefined;
            if (!list) return socket.send(data);
            for (const agent of list) {
              const hint = instructions.get(agent.id);
              if (hint) {
                agent.available = false;
                agent.hint ??= hint;
              }
            }
            socket.send(JSON.stringify(msg));
          });
        });
        await page.goto(env.url);
        await ready(page);
        await composerOf(page).click();
        await pill(page).click();
        await byBtn(byDlg(page, "Modèle", true), "Plus", true).click();
        const all = byDlg(page, "Tous les modèles");
        await all.waitFor();
        await page.evaluate(() => document.fonts.ready);
        const measure = () =>
          all.evaluate((sheet) => {
            const text = (el: Element) => {
              const range = document.createRange();
              range.selectNodeContents(el);
              return range.getBoundingClientRect();
            };
            const heading = text(sheet.querySelector(".shd h3")!);
            const left = sheet.querySelector(".shd .x")!.getBoundingClientRect();
            const right = sheet.querySelector(".shd .hmore")!.getBoundingClientRect();
            const hints = [...sheet.querySelectorAll(".gl2 .ppill")];
            const bounds = hints.map(text);
            return {
              heading: heading.width > 0 && heading.left > left.right && heading.right < right.left,
              instructions: hints.filter((hint) =>
                /^Installe (Antigravity|Cursor|Hermes) /.test(hint.textContent ?? ""),
              ).length,
              mono: hints.every((hint) => getComputedStyle(hint).fontFamily === "monospace"),
              contained: hints.every((hint, i) => {
                const t = bounds[i],
                  b = hint.getBoundingClientRect();
                return (
                  t.width > 0 &&
                  t.top >= b.top - 1 &&
                  t.bottom <= b.bottom + 1 &&
                  t.left >= b.left - 1 &&
                  t.right <= b.right + 1
                );
              }),
              overlaps: bounds.filter((b, i) =>
                bounds
                  .slice(0, i)
                  .some(
                    (a) =>
                      Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
                      Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top),
                  ),
              ).length,
              overflow: document.documentElement.scrollWidth - innerWidth,
            };
          });
        const expected = {
          heading: true,
          instructions: 3,
          mono: false,
          contained: true,
          overlaps: 0,
          overflow: 0,
        };
        const themes = new Map<string, string>();
        for (const [width, height, colorScheme] of [
          [320, 692, "light"],
          [360, 740, "dark"],
          [390, 844, "light"],
          [390, 844, "dark"],
          [430, 932, "light"],
        ] as const) {
          await page.setViewportSize({ width, height });
          await page.emulateMedia({ colorScheme });
          await poll(measure, `${width} ${colorScheme}`).toEqual(expected);
          themes.set(
            colorScheme,
            await page.evaluate(() =>
              getComputedStyle(document.documentElement).getPropertyValue("--bg"),
            ),
          );
          const font = await page.addStyleTag({
            content: ".sheet.mpk .gl2 .ppill{font-family:monospace!important}",
          });
          await poll(measure, `${width} ${colorScheme} monospace`).toEqual({
            ...expected,
            mono: true,
          });
          await font.evaluate((el) => el.remove());
        }
        expect(themes.get("light")).not.toBe(themes.get("dark"));
      },
    ));

  it("opens the model sheet inside a phone screen, with or without favorites", () =>
    run(PHONE, async (page) => {
      const [wheel, all] = [byDlg(page, "Modèle", true), byDlg(page, "Tous les modèles")];
      const openSheet = async () => {
        await composerOf(page).click();
        await pill(page).click();
        await poll(() => inside(wheel)).toBe(true);
        await page.waitForTimeout(600);
        expect(await inside(wheel)).toBe(true);
      };
      await openSheet();
      await shot(page, "c10-modele-mobile");
      await byBtn(wheel, "Plus", true).click();
      await poll(() => inside(all)).toBe(true);
      await byChoice(all, /^Agent de démo/).click();
      const star = all
        .getByRole("menuitemcheckbox", { name: /^Favori · /, checked: false })
        .first();
      await star.waitFor({ timeout: 30_000 });
      await star.click();
      await all
        .getByRole("menuitemcheckbox", { name: /^Favori · /, checked: true })
        .first()
        .waitFor();
      await byBtn(all, "Favoris", true).click();
      await wheel.getByRole("listbox", { name: "Modèles favoris" }).waitFor();
      await poll(() => inside(wheel)).toBe(true);
      await byBtn(wheel, "Fermer", true).click();
      await gone(byDlg(page));
      await openSheet();
      await shot(page, "c11-modele-mobile-favori");
      await byBtn(wheel, "Plus", true).click();
      await all
        .getByRole("menuitemcheckbox", { name: /^Favori · /, checked: true })
        .first()
        .click();
      await gone(all.getByRole("menuitemcheckbox", { name: /^Favori · /, checked: true }));
    }));

  it("opens the model menu above its button on a computer, a list to click", () =>
    run(WIDE, async (page) => {
      const c = composerOf(page);
      const [modelMenu, all] = [byDlg(page, "Modèle", true), byDlg(page, "Tous les modèles")];
      const list = modelMenu.getByRole("listbox", { name: "Modèles favoris" });
      await c.click();
      await pill(page).click();
      await list.waitFor();
      await page.waitForTimeout(500);
      const [box, chip] = [await modelMenu.boundingBox(), await pill(page).boundingBox()];
      expect(box && chip).toBeTruthy();
      expect(box!.y + box!.height).toBeLessThanOrEqual(chip!.y);
      expect(Math.abs(box!.x + box!.width - (chip!.x + chip!.width))).toBeLessThan(80);
      expect(box!.width).toBeLessThanOrEqual(400);
      expect(await page.locator(".sscrim.on").count()).toBe(0);
      await shot(page, "c12-modele-bureau");
      await byBtn(modelMenu, "Tous les modèles", true).click();
      await ui.showAgents(all);
      await byChoice(all, /^Agent de démo/).click();
      const search = ui.bySearch(all, "Rechercher un modèle");
      await search.fill("précis");
      const precise = byChoice(all, /^Démo précis/).first();
      await precise.waitFor({ timeout: 30_000 });
      expect(await byChoice(all, /^Démo rapide/).count()).toBe(0);
      const star = all.getByRole("menuitemcheckbox", { name: /^Favori · Démo précis/ }).first();
      await precise.focus();
      expect(await precise.locator("button").count()).toBe(0);
      await page.keyboard.press("ArrowRight");
      await poll(() => star.evaluate((el) => document.activeElement === el)).toBe(true);
      await page.keyboard.press("Space");
      await poll(() => star.getAttribute("aria-checked")).toBe("true");
      await page.keyboard.press("ArrowLeft");
      await poll(() => precise.evaluate((el) => document.activeElement === el)).toBe(true);
      await shot(page, "c13-tous-bureau");
      await byBtn(all, "Favoris", true).click();
      const optPrecis = ui.byOpt(list, /^Démo précis/).first();
      await optPrecis.click();
      await modelMenu.waitFor({ state: "hidden" });
      await c.click();
      await poll(() => pill(page).getAttribute("aria-label")).toContain("Démo précis");
      await pill(page).click();
      await byBtn(modelMenu, "Tous les modèles", true).click();
      await search.fill("rapide");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await all.waitFor({ state: "hidden" });
      await c.click();
      await poll(() => pill(page).getAttribute("aria-label")).toContain("Démo rapide");
      // Effort slider captures keys without changing the selected model.
      await pill(page).click();
      await byBtn(modelMenu, /^Effort : /).click();
      const slider = modelMenu.getByRole("slider", { name: /^Effort de / });
      await poll(() => slider.evaluate((el) => el === document.activeElement)).toBe(true);
      for (const k of ["ArrowDown", "Enter", "Escape"]) await page.keyboard.press(k);
      await modelMenu.waitFor({ state: "hidden" });
      await c.click();
      await poll(() => pill(page).getAttribute("aria-label")).toContain("Démo rapide");
      // Escape and outside click both close the menu.
      for (const close of [() => page.keyboard.press("Escape"), () => page.mouse.click(700, 120)]) {
        await pill(page).click();
        await list.waitFor();
        await close();
        await modelMenu.waitFor({ state: "hidden" });
        await c.click();
      }
      // Restore favorites for later tests.
      await pill(page).click();
      await byBtn(modelMenu, "Tous les modèles", true).click();
      await all
        .getByRole("menuitemcheckbox", { name: /^Favori · /, checked: true })
        .first()
        .click();
      await gone(all.getByRole("menuitemcheckbox", { name: /^Favori · /, checked: true }));
    }));

  it("puts the agent in plan mode from the model menu, without a « /plan »", () =>
    run(WIDE, async (page) => {
      await pickAgent(page);
      const pickMode = async (name: string) => {
        await composerOf(page).click();
        await pill(page).click();
        await ui.allModelsButton(page).click();
        const all = byDlg(page, "Tous les modèles");
        await byBtn(all, /^Mode/).click();
        await byRadio(all.getByRole("radiogroup", { name: "Mode" }), name).click();
        await page.keyboard.press("Escape");
        await all.waitFor({ state: "hidden" });
        await composerOf(page).click();
      };
      await pickMode("Plan");
      await poll(() => pill(page).textContent()).toContain("Plan");
      await pickMode("Agent");
      await poll(() => pill(page).textContent()).not.toContain("Plan");
    }));

  it("lists the user's GitHub repositories to clone, and explains a profile address", () =>
    run(undefined, async (page) => {
      await byBtn(page, "Nouveau projet").first().click();
      const sheet = byDlg(page, "Nouveau projet");
      await byRadio(sheet, "GitHub").click();
      const list = sheet.getByRole("group", { name: "Tes dépôts GitHub" });
      await poll(() => byBtn(list).count()).toBe(2);
      const repoField = sheet.getByRole("textbox", { name: "Dépôt" });
      await repoField.fill("https://github.com/moon");
      await poll(() => byBtn(list).count()).toBe(2);
      expect(await ui.cloneButton(sheet).isDisabled()).toBe(true);
      await repoField.fill("https://github.com/personne");
      await list.getByText("Aucun dépôt de @personne").waitFor();
      await repoField.fill("");
      await byBtn(list, /^site/).click();
      const folder = sheet.getByRole("textbox", { name: "Nom du dossier" });
      expect(await folder.getAttribute("placeholder")).toBe("site");
      await byBtn(sheet, /^Emplacement/).click();
      await poll(() => sheet.getByLabel("Cloner dans").inputValue()).not.toBe("");
      await poll(() => ui.cloneButton(sheet).isDisabled()).toBe(false);
    }));

  it("lists them too when the window is opened before the app is connected", () =>
    run({ raw: true }, async (page) => {
      const { promise: gate, resolve: release } = Promise.withResolvers<void>();
      await page.route("**/api/ws-ticket", async (route) => {
        await gate;
        await route.continue();
      });
      await page.goto(env.url);
      await byBtn(page, "Nouveau projet").first().click();
      const sheet = byDlg(page, "Nouveau projet");
      await byRadio(sheet, "GitHub").click();
      release();
      const list = sheet.getByRole("group", { name: "Tes dépôts GitHub" });
      await poll(() => byBtn(list).count(), { timeout: 15_000 }).toBe(2);
      expect(await sheet.getByText("Pas de connexion").count()).toBe(0);
      await byBtn(list, /^site/).click();
      await byBtn(sheet, /^Emplacement/).click();
      await poll(() => sheet.getByLabel("Cloner dans").inputValue()).not.toBe("");
      expect(await sheet.getByLabel("Cloner dans").inputValue()).not.toContain("~/Projets");
    }));

  it("archives a thread, brings it back, deletes it, then removes the project", () =>
    run(DESK, async (page) => {
      const side = menu(page);
      const line = byBtn(side, /^Corrige la réponse/).first();
      await line.click();
      const threadMenu = byMenu(page, "Actions du fil");
      const resolvedNote = page.getByText("Ce fil est résolu");
      const rowMenu = byMenu(page, /^Actions de Corrige la réponse/);
      await page.setViewportSize(PHONE.viewport);
      await byBtn(page, "Actions du fil").click();
      await byItem(threadMenu, "Marquer résolu").waitFor();
      expect(await inside(threadMenu)).toBe(true);
      await escGone(page, threadMenu);
      await page.setViewportSize(DESK.viewport);
      await page.locator(".scr.xl").waitFor();
      await openAction(page, "Marquer résolu");
      await resolvedNote.waitFor();
      await byBtn(side, "Résolus (1)").click();
      await shot(page, "c9-archive");
      await byBtn(page, "Rouvrir", true).click();
      await gone(resolvedNote);
      await line.click({ button: "right" });
      await byItem(rowMenu, /pingler$/).waitFor();
      await shot(page, "c9b-menu-ligne", 300);
      await escGone(page, rowMenu);
      // One context menu at a time.
      const other = byBtn(side, /^Lis @src/).first();
      await line.click({ button: "right" });
      await rowMenu.waitFor();
      await other.click({ button: "right" });
      await byMenu(page, /^Actions de Lis/).waitFor();
      await poll(() => byMenu(page).count()).toBe(1);
      await escGone(page, byMenu(page));
      await ctxPick(line, rowMenu, "Marquer résolu");
      await resolvedNote.waitFor();
      await ctxPick(line, rowMenu, "Rouvrir");
      await gone(resolvedNote);
      // Long press on a phone opens the same menu without navigating.
      await page.setViewportSize(PHONE.viewport);
      await byBtn(page, "Retour", true).click();
      await byBtn(page, "Menu", true).click();
      let at = (await line.boundingBox())!;
      await poll(async () => {
        const before = at;
        at = (await line.boundingBox())!;
        return at.x >= 0 && at.x === before.x;
      }).toBe(true);
      const finger = {
        pointerType: "touch",
        bubbles: true,
        clientX: at.x + 40,
        clientY: at.y + at.height / 2,
      };
      const here = page.url();
      await gone(rowMenu);
      await line.dispatchEvent("pointerdown", finger);
      await rowMenu.waitFor();
      await line.dispatchEvent("pointerup", finger);
      await line.dispatchEvent("click");
      expect(page.url()).toBe(here);
      await poll(() => inside(rowMenu)).toBe(true);
      await shot(page, "c9c-menu-ligne-mobile", 400);
      await escGone(page, rowMenu);
      await page.setViewportSize(DESK.viewport);
      await ctxPick(line, rowMenu, "Supprimer…");
      await byBtn(ui.byAlert(page, "Supprimer cette discussion ?"), "Supprimer").click();
      await gone(byBtn(side, /^Corrige la réponse/));
      await byBtn(side, /^projet/).click();
      await byBtn(page, "Projet projet").click();
      await byItem(page, "Retirer de MoonAgentic").click();
      await byBtn(ui.byAlert(page, "Retirer ce projet ?"), "Retirer").click();
      await gone(byBtn(side, /^projet/));
      await byBtn(side, "Nouveau projet").waitFor();
      await page.waitForURL((u) => u.pathname === "/");
      expect(existsSync(path.join(project, "src/app.ts"))).toBe(true);
    }));

  it("shows a project's conversations grouped by state, on a page of its own", () =>
    run(DESK, async (page) => {
      await addProject(page, repo, false);
      const side = menu(page);
      const inSidebar = byBtn(side, /^depot/);
      await inSidebar.click();
      await page.getByText("Coordinateur du projet").waitFor();
      expect(new URL(page.url()).pathname).toMatch(/^\/p\//);
      const beside = page.getByRole("complementary", { name: "Fils du projet" });
      await beside.waitFor();
      expect(await byBtn(page, "Nouveau fil").count()).toBe(0);
      await directThread(page);
      await pickAgent(page);
      await supervised(page);
      await say(page, "Dis bonjour");
      await page.waitForURL(/\/t\//);
      await inSidebar.click();
      await page.waitForURL(/\/p\//);
      await directThread(page);
      await say(page, "Dis au revoir");
      await inSidebar.click();
      await byBtn(beside, /Dis au revoir/).waitFor();
      await page.waitForTimeout(300);
      expect(new URL(page.url()).pathname).toMatch(/^\/p\//);
      await page.getByRole("tablist", { name: "Vue d'ensemble" }).waitFor();
      const rows = (group: string) => page.locator(`.trow[data-group="${group}"]`);
      const row = rows("waiting").filter({ hasText: "Dis bonjour" });
      await row.waitFor();
      expect(await row.locator(".s").textContent()).toBe("Attend ta réponse.");
      await page.getByText(/^T'attend · \d+$/).waitFor();
      expect(await page.locator(".trow", { hasText: "Dis bonjour" }).count()).toBe(1);
      await shot(page, "p1-page-projet", 300);
      await inSidebar.locator(".cnt").waitFor();
      await byBtn(beside, /Dis bonjour/).click();
      const decision = page.locator(".dc");
      const yes = byBtn(decision, "Autoriser cette fois");
      await yes.click();
      await decision.filter({ hasText: "Dis au revoir" }).waitFor();
      await yes.click();
      await gone(decision);
      await byBtn(page, "Fils de discussion", true).click();
      await byBtn(ui.byNav(page, "Pages"), "Pull requests").click();
      await inSidebar.click();
      await page.getByRole("tablist", { name: "Vue d'ensemble" }).waitFor();
      const idle = rows("idle").filter({ hasText: "Dis bonjour" });
      await idle.waitFor();
      await poll(() => idle.locator(".s").textContent()).toContain("C'est fait");
      const rowMenu = byMenu(page, "Actions de Dis bonjour");
      await ctxPick(idle, rowMenu, "Marquer résolu");
      await byBtn(page, /^Résolus · \d+/).click();
      const resolved = rows("resolved").filter({ hasText: "Dis bonjour" });
      await resolved.waitFor();
      await shot(page, "p2-resolu");
      await ctxPick(resolved, rowMenu, "Rouvrir");
      await idle.waitFor();
      const settings = byDlg(page, "Paramètres du projet");
      const rename = async (name: string) => {
        await byBtn(page, "Paramètres du projet").click();
        await settings.getByLabel("Nom du projet").fill(name);
        await settings.getByLabel("Nom du projet").press("Enter");
        await byBtn(side, new RegExp(`^${name}( |$)`)).waitFor();
        await byBtn(settings, "Fermer", true).click();
      };
      await rename("depot bis");
      await shot(page, "p3-projet-renomme", 300);
      await rename("depot");
      const projectMenu = byBtn(page, "Projet depot");
      await projectMenu.click();
      await byItem(page, "Épingler").click();
      await page.reload();
      await projectMenu.click();
      await byItem(page, "Désépingler").waitFor();
      await page.keyboard.press("Escape");
      // Coordinator opens a thread on a branch of its own.
      await byBtn(page, /^Modèle du coordinateur : /).click();
      const models = byDlg(page, "Modèle", true);
      const demoGroup = (d: Locator) =>
        d.getByRole("group", { name: "Agent de démo", exact: true });
      await pickRadioFromDialog(models, byRadio(demoGroup(models)).first());
      await byBtn(page, "Activer le coordinateur").click();
      await byBtn(page, "Utiliser mes outils").waitFor();
      await byBtn(beside, /Dis bonjour/).waitFor();
      await ui.byTab(page, "Contexte").click();
      await byBtn(page, /^Coordinateur/)
        .getByText(/démo/i)
        .waitFor();
      await page.getByText("Accès des fils").waitFor();
      await page.getByText("Fils en même temps").waitFor();
      await shot(page, "p13-contexte", 300);
      await ui.byTab(page, "Fils").click();
      await say(page, "/ouvre Export Safari");
      const card = byBtn(page, "Ouvrir le fil Export Safari");
      await card.waitFor();
      expect(await byBtn(page, "Utiliser mes outils").count()).toBe(0);
      expect(await page.locator(".pstarts").count()).toBe(0);
      await page.getByText("J'ai ouvert le fil « Export Safari ».").waitFor();
      await byBtn(beside, /Export Safari/).waitFor();
      await poll(() => card.locator(".st").textContent()).toBe("Attend ta réponse.");
      const ask = page
        .getByRole("list", { name: "Autorisations demandées par les fils du projet" })
        .getByRole("listitem")
        .filter({ hasText: "Export Safari" });
      await ask.waitFor();
      expect(await byBtn(ask).count()).toBeGreaterThan(1);
      expect(await byBtn(side, /Coordinateur/).count()).toBe(0);
      expect(await byBtn(beside, /Coordinateur/).count()).toBe(0);
      await shot(page, "p5-coordinateur", 300);
      await card.click();
      await beside.getByText("Corrige : Export Safari").first().waitFor();
      await byBtn(page, "Ouvrir le fil en pleine page").click();
      await page.waitForURL(/\/t\//);
      await page.getByText("Corrige : Export Safari").first().waitFor();
      await page.setViewportSize(PHONE.viewport);
      await page.getByText("Corrige : Export Safari").first().waitFor();
      await fitsPhone(page);
      await shot(page, "p11-fil-mobile", 300);
      await page.setViewportSize(DESK.viewport);
      await byBtn(page, "Retour", true).click();
      await page.waitForURL(/\/p\//);
      await card.waitFor();
      expect(await page.locator(".rsl").count()).toBe(0);
      await composerOf(page).click();
      await byBtn(ask, "Autoriser cette fois").click();
      const result = page.locator(".rsl");
      await result.waitFor();
      await page.getByRole("separator").filter({ hasText: "Nouveau" }).waitFor();
      expect(await result.locator("p").textContent()).toContain("C'est fait");
      await poll(() => card.locator(".st").textContent()).toBe("Inactif");
      await shot(page, "p12-resultat", 300);
      await page.setViewportSize(PHONE.viewport);
      await card.waitFor();
      await composerOf(page).waitFor();
      await fitsPhone(page);
      await byBtn(page, "Vue d'ensemble").click();
      await page.locator(".trow", { hasText: "Export Safari" }).waitFor();
      await fitsPhone(page);
      await shot(page, "p6-mobile-fils", 400);
      await byBtn(page, "Retour", true).click();
      await card.waitFor();
      await openSearch(page, "Export");
      const search = byDlg(page, "Recherche");
      await search.getByText("Export Safari").first().waitFor();
      expect(await search.getByText(/^Coordinateur · /).count()).toBe(0);
      await page.keyboard.press("Escape");
      await shot(page, "p4-mobile", 400);
      // Preferences: each role gets a model and a backup; old /reglages/models redirects there.
      await page.setViewportSize(DESK.viewport);
      await page.goto(new URL("/reglages/models", env.url).href);
      await ui.byHeading(page, "Préférences", true).waitFor();
      const builder = byBtn(page, /^Modèle · Builder : /);
      await builder.click();
      const picker = byDlg(page, "Builder", true);
      await pickRadioFromDialog(picker, byRadio(demoGroup(picker), /^Démo précis/));
      await page.reload();
      await poll(() => builder.getAttribute("aria-label")).toMatch(
        /^Modèle · Builder : Démo précis/,
      );
      const ops = byBtn(page, /^Secours · Tests et ops : /);
      expect(await ops.getAttribute("aria-label")).toBe("Secours · Tests et ops : Aucun");
      await shot(page, "p8-reglages-modeles");
    }));

  it("keeps the composer's menus above it, sets effort per model, and names agents without logos", () =>
    run(DESK, async (page) => {
      const c = composerOf(page);
      await byBtn(menu(page), "Nouvelle discussion").click();
      await ready(page);
      const onTop = (name: string, role: "menu" | "dialog") =>
        page.getByRole(role, { name, exact: true }).evaluate((el) => {
          const t = el.querySelector("button");
          if (!t) return false;
          const b = t.getBoundingClientRect();
          const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
          return !!top && el.contains(top);
        });
      await c.click();
      await byBtn(page, "Ajouter", true).click();
      const add = byMenu(page, "Ajouter");
      await add.waitFor();
      await poll(() => onTop("Ajouter", "menu")).toBe(true);
      await shot(page, "c21-menu-ajouter");
      await byItem(add, /^Projet/).click();
      const where = ui.whereChoices(page);
      await where
        .getByText(/^Hors projet/)
        .first()
        .waitFor();
      await where.getByText("depot", { exact: true }).click();
      await where.waitFor({ state: "hidden" });
      await c.click();
      await byBtn(page, "Ajouter", true).click();
      await byItem(add, "Projet depot").waitFor();
      await byItem(add, "Plus").click();
      const more = byDlg(page, "Ajouter", true);
      const branch = more.getByRole("radiogroup", { name: "Branche" });
      await byRadio(branch, "Sur une branche à part").waitFor();
      await poll(() => onTop("Ajouter", "dialog")).toBe(true);
      const local = byRadio(branch, "Dans ton dossier");
      await local.click();
      await poll(() => local.getAttribute("aria-checked")).toBe("true");
      await byRadio(branch, "Sur une branche à part").click();
      await page.keyboard.press("Escape");
      await more.waitFor({ state: "hidden" });
      await c.click();
      await pill(page).click();
      const sheet = byDlg(page, "Modèle", true);
      await ui.allModelsButton(sheet).click();
      const all = byDlg(page, "Tous les modèles");
      await ui.showAgents(all);
      for (const name of [
        "Claude Code",
        "Codex",
        "Antigravity",
        "Cursor",
        "Hermes",
        "Agent de démo",
      ])
        await byChoice(all, new RegExp(`^${name}`)).waitFor();
      expect(await all.locator("img, svg image").count()).toBe(0);
      await shot(page, "c22-agents-sans-logo");
      const stops = async (model: string) => {
        await ui.showAgents(all);
        await byChoice(all, /^Agent de démo/).click();
        await byChoice(all, new RegExp(`^${model}`))
          .first()
          .click();
        await all.waitFor({ state: "hidden" });
        await c.click();
        await poll(() => pill(page).getAttribute("aria-label")).toContain(model);
        await pill(page).click();
        await byBtn(sheet, /^Effort : /).click();
        const slider = sheet.getByRole("slider", { name: `Effort de ${model}` });
        const max = await slider.getAttribute("aria-valuemax");
        await slider.focus();
        await page.keyboard.press("End");
        await poll(() => slider.getAttribute("aria-valuetext")).toBe("UltraMoon");
        return max;
      };
      expect(await stops("Démo rapide")).toBe("2");
      await shot(page, "c22b-effort");
      await ui.allModelsButton(sheet).click();
      expect(await stops("Démo précis")).toBe("3");
    }));

  it("lists the conversations started outside a project under « Récents », not as a project", () =>
    run(DESK, async (page) => {
      const side = menu(page);
      await startOffProject(page, "Une question hors projet");
      const line = byBtn(side, /^Une question hors projet/);
      await line.first().waitFor();
      expect(await byBtn(side, /^Discussions/).count()).toBe(0);
      const rows = await side.locator(".dsec, .rc").allTextContents();
      const recent = rows.findIndex((r) => r.trim() === "Récents");
      expect(recent).toBeGreaterThan(-1);
      expect(recent).toBeLessThan(rows.findIndex((r) => r.includes("Une question hors projet")));
      await shot(page, "c23-discussions-recents");
      expect(await byBtn(page, /^Modifications/).count()).toBe(0);
      await byBtn(page, "Actions du fil").click();
      await byItem(page, "Renommer").hover();
      await shot(page, "c23b-menu-hors-projet");
      await byItem(page, "Renommer").click();
      const name = page.getByRole("textbox", { name: "Nom de la discussion" });
      await poll(() => name.evaluate((e) => e === document.activeElement)).toBe(true);
      const selected = await name.evaluate(
        (e: HTMLInputElement) => e.selectionEnd! - e.selectionStart!,
      );
      expect(selected).toBe("Une question hors projet".length);
      await page.keyboard.type("Sans suite");
      await name.press("Escape");
      await page.locator(".phb .pht", { hasText: "Une question hors projet" }).waitFor();
      await openAction(page, "Renommer");
      await name.fill("Nouveautés IA");
      const ok = byBtn(page, "Valider le nom");
      await ok.waitFor();
      // Neon's review of PR #176: pressed on an iPad, ✓ kept its ink, not the grey of a press.
      const ink = await ok.evaluate((e) => getComputedStyle(e).backgroundColor);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("DOM.enable");
      await cdp.send("CSS.enable");
      const { root: doc } = await cdp.send("DOM.getDocument");
      const { nodeId } = await cdp.send("DOM.querySelector", {
        nodeId: doc.nodeId,
        selector: ".gb.tok",
      });
      const dev = await page.evaluate(() => document.documentElement.dataset.dev);
      await page.evaluate(() => (document.documentElement.dataset.dev = "touch"));
      await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["active"] });
      await page.waitForTimeout(400);
      expect(await ok.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe(ink);
      await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
      await page.evaluate(
        (d) =>
          d
            ? (document.documentElement.dataset.dev = d)
            : delete document.documentElement.dataset.dev,
        dev,
      );
      await cdp.detach();
      await shot(page, "c23c-renommer", 400);
      await ok.click();
      await page.getByRole("status").getByText("Discussion renommée").waitFor();
      const renamed = byBtn(side, /^Nouveautés IA/);
      await renamed.first().waitFor();
      await page.locator(".phb .pht", { hasText: "Nouveautés IA" }).waitFor();
      await page.setViewportSize(PHONE.viewport);
      await openAction(page, "Renommer");
      await shot(page, "c23d-menu-telephone");
      await byBtn(page, "Valider le nom").waitFor();
      await shot(page, "c23e-renommer-telephone", 400);
      await name.press("Escape");
      await page.locator(".ttl b", { hasText: "Nouveautés IA" }).waitFor();
      await page.setViewportSize(DESK.viewport);
      await ui.stopTurn(page);
      await openAction(page, "Marquer résolu");
      await page.getByText("Ce fil est résolu").waitFor();
      await gone(renamed);
      await byBtn(side, /^Résolus \(\d+\)$/).click();
      await renamed.first().waitFor();
    }));

  it("moves a conversation started outside a project into a project", () =>
    run(DESK, async (page) => {
      const side = menu(page);
      const dest = path.join(env.dir, "destination");
      initE2eGitRepo(dest, { "README.md": "# Destination\n" });
      await addProject(page, dest, false);
      await startOffProject(page, "Une question à déplacer");
      await ui.stopTurn(page);
      await openAction(page, "Déplacer vers un projet");
      const projects = byMenu(page, "Déplacer vers un projet");
      await byItem(projects, "destination").waitFor();
      await shot(page, "c24-deplacer", 400);
      await byItem(projects, "destination").click();
      await poll(async () => {
        await byBtn(page, "Actions du fil").click();
        await byItem(page, "Renommer").waitFor();
        const offered = await byItem(page, "Déplacer vers un projet").count();
        await page.keyboard.press("Escape");
        await byMenu(page, "Actions du fil").waitFor({ state: "hidden" });
        return offered;
      }).toBe(0);
      await byBtn(side, /^destination/).click();
      await page.getByText("Une question à déplacer").first().waitFor();
      await page.goBack();
      await page.locator(".mvd", { hasText: "Déplacée dans destination" }).waitFor();
      await say(page, "Et dans le projet ?");
      await page.locator(".u", { hasText: "Et dans le projet ?" }).waitFor();
      await ui.stopTurn(page);
      const first = page.locator(".uw", { hasText: "Une question à déplacer" });
      await first.hover();
      await byBtn(first, "Revenir ici").click();
      const back = page.getByRole("group", { name: "Revenir à ce message" });
      await back
        .getByText("Fichiers du projet remis comme au déplacement, suite du fil effacée")
        .waitFor();
      await shot(page, "c24b-revenir-avant-deplacement", 300);
      await byBtn(back, "Revenir ici").click();
      await poll(() => composerOf(page).inputValue()).toBe("Une question à déplacer");
      await gone(page.locator(".u", { hasText: "Et dans le projet ?" }));
      await page.locator(".mvd", { hasText: "Déplacée dans destination" }).waitFor();
      await composerOf(page).press("Enter");
      await page.locator(".u", { hasText: "Une question à déplacer" }).waitFor();
      await ui.stopTurn(page);
      expect(await byBtn(side, /^Une question à déplacer/).count()).toBe(0);
      await byBtn(side, /^destination/).click();
      await page.waitForURL(/\/p\//);
      await page
        .locator(".trow", { hasText: "Une question à déplacer" })
        .click({ button: "right" });
      await byItem(page, "Renommer").click();
      const name = page.getByRole("textbox", { name: "Nom du fil" });
      await name.fill("Question du projet");
      await shot(page, "c25-renommer-fil");
      await name.press("Tab");
      await page.locator(".phb .pht", { hasText: "Question du projet" }).waitFor();
      await byBtn(side, /^destination/).click();
      await page.locator(".trow", { hasText: "Question du projet" }).waitFor();
    }));

  it("shows a single dictation stop button while recording on desktop and phone", async () => {
    const installSpeech = (page: Page) =>
      page.addInitScript(() => {
        class FakeRecognition {
          lang = "";
          continuous = false;
          interimResults = false;
          onresult: ((event: unknown) => void) | null = null;
          onerror: ((event: unknown) => void) | null = null;
          onend: (() => void) | null = null;
          start() {
            queueMicrotask(() => {
              this.onresult?.({
                resultIndex: 0,
                results: [{ isFinal: true, 0: { transcript: "Bonjour le compositeur" } }],
              });
            });
          }
          stop() {
            this.onend?.();
          }
          abort() {
            this.onend?.();
          }
        }
        (window as unknown as { SpeechRecognition: typeof FakeRecognition }).SpeechRecognition =
          FakeRecognition;
      });

    const checkDictation = async (page: Page, mobile: boolean) => {
      await installSpeech(page);
      await page.goto(env.url);
      await ready(page);
      await page.locator("h1", { hasText: "Chargement…" }).waitFor({ state: "detached" });
      if (!mobile && (await byBtn(page, "Dicter", true).count()) === 0) {
        await addProject(page, repo);
      }
      // Folded state: a single dictation trigger button is exposed.
      await poll(() => byBtn(page, "Dicter", true).count()).toBe(1);
      await byBtn(page, "Dicter", true).click();
      await byBtn(page, "Démarrer la reconnaissance").click();

      await page.locator(".cmp.voice.open").waitFor();
      await poll(() => page.locator(".cmp .vxp").textContent()).toContain("Bonjour le compositeur");

      // Only one stop button in the accessibility tree and in the DOM, strictly inside `.bar`.
      expect(await byBtn(page, "Terminer la dictée", true).count()).toBe(1);
      expect(await page.locator(".cmp .line .cb").count()).toBe(0);
      const stops = await page.locator(".cmp .cb.stop.vox").evaluateAll((els) =>
        els.map((el) => {
          const box = el.getBoundingClientRect();
          return {
            inLine: !!el.closest(".line"),
            inBar: !!el.closest(".bar"),
            display: getComputedStyle(el).display,
            visible: box.width > 0 && box.height > 0,
          };
        }),
      );
      expect(stops).toEqual([{ inLine: false, inBar: true, display: "flex", visible: true }]);
      if (mobile) await fitsPhone(page);

      // Stopping commits the dictated words, focuses the composer, and removes the stop button.
      await byBtn(page, "Terminer la dictée", true).click();
      await poll(() => composerOf(page).inputValue()).toBe("Bonjour le compositeur");
      await poll(() => composerOf(page).evaluate((el) => document.activeElement === el)).toBe(true);
      expect(await byBtn(page, "Terminer la dictée", true).count()).toBe(0);
      expect(await page.locator(".cmp .cb.stop.vox").count()).toBe(0);

      // Starting dictation from an already-open composer also keeps a single stop button.
      await composerOf(page).fill("");
      await poll(() => byBtn(page, "Dicter", true).count()).toBe(1);
      await byBtn(page, "Dicter", true).click();
      await page.locator(".cmp.voice.open").waitFor();
      expect(await byBtn(page, "Terminer la dictée", true).count()).toBe(1);
      expect(await page.locator(".cmp .line .cb").count()).toBe(0);
      await byBtn(page, "Terminer la dictée", true).click();
      await poll(() => byBtn(page, "Terminer la dictée", true).count()).toBe(0);
    };

    await run({ ...DESK, raw: true }, (page) => checkDictation(page, false));
    await run({ ...PHONE, raw: true }, (page) => checkDictation(page, true));
  });
});
