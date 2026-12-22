// Check the production CSS. The 320 CSS px viewport is also the available width
// of a 640-pixel window at 200% page zoom. Tests never change the user's browser.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { startE2e, type E2eEnv } from "./harness.ts";
import { IPHONE, byBtn, byDlg, bySearch, withPage, poll } from "./ui.ts";

let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({
    prefix: "moon-reading-contrast-",
    prepare: ({ dir, dataDir }) => {
      mkdirSync(dataDir, { recursive: true });
      const store = new Store(path.join(dataDir, "state.sqlite"));
      const folder = path.join(dir, "Atelier");
      mkdirSync(folder);
      store.addProject({ id: "atelier", name: "Atelier", path: folder, createdAt: 100 });
      store.addThread({
        id: "fil",
        title: "Observatoire fil",
        projectId: "atelier",
        agentId: "demo",
        permissionMode: "supervised",
        status: "idle",
        createdAt: 100,
        updatedAt: 100,
      });
      store.putItem("fil", {
        kind: "user",
        id: "original",
        text: "Build Beta_42 · Réglages",
        at: 100,
      });
      store.putItem("fil", {
        kind: "agent",
        id: "report",
        text: "Texte reçu. `pnpm build`",
        at: 102,
      });
      store.close();
    },
  });
});
afterAll(() => env?.stop());
const pages = [
  ["/", ".practice-start"],
  ["/projets", ".pjnew"],
  ["/p/atelier", ".empty.cst button.newth"],
  ["/planner", ".pnhero.h1"],
  ["/planner/agenda", ".pnmb"],
  ["/bots", ".bzhello"],
  ["/artefacts", ".mtop .ttl"],
  ["/pull-requests", ".ovtabs"],
  ["/reglages/memory", "#ssub .lt"],
  ["/reglages/preferences", "#ssub .pfsel"],
  ["/reglages/notifications", "#ssub .tog"],
  ["/t/fil", '[data-item="report"] code'],
] as const;
const small = {
  viewport: { width: 320, height: 692 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
  reducedMotion: "reduce" as const,
};
const headlines: Record<string, string> = {
  "/": "First steps",
  "/projets": "New project",
  "/p/atelier": "Enable coordinator",
  "/planner": "Calendar",
  "/planner/agenda": "Nothing scheduled",
  "/bots": "Hermes settings",
  "/artefacts": "No artifacts",
  "/pull-requests": "Dependencies and releases",
  "/reglages/memory": "Remember",
  "/reglages/preferences": "Models by role",
  "/reglages/notifications": "Quiet hours",
  "/t/fil": "Create a form",
};
it.each([
  { lang: "fr", expand: false },
  { lang: "en", expand: false },
  { lang: "en", expand: true },
])(
  "keeps titles, action labels, executable examples and user text legible in fourteen narrow views ($lang, extended labels $expand)",
  ({ lang, expand }) =>
    withPage(env, small, async (page, errors) => {
      const en = lang === "en";
      await page.evaluate(
        ({ lang, expand }) => {
          localStorage.setItem("moonagentic.language", lang);
          localStorage.setItem("moonagentic.region", lang === "fr" ? "fr-FR" : "en-US");
          localStorage.setItem("moonagentic.pseudo", expand ? "1" : "");
        },
        { lang, expand },
      );
      await page.evaluate(() =>
        localStorage.setItem(
          "moonagentic.reading",
          JSON.stringify({ scale: 150, contrast: true, density: "roomy", motion: "reduce" }),
        ),
      );
      const check = async (panel: string) => {
        await page.evaluate(() => document.fonts.ready);
        const issues = await page.evaluate(() => {
          const root = document.documentElement;
          const missing: string[] = [];
          if (root.scrollWidth > innerWidth + 1) missing.push("document overflow");
          if (getComputedStyle(document.body).fontSize !== "24px") missing.push("text scale");
          const scope =
            document.querySelector(".sheet.mpk.on") ??
            document.querySelector(".scr.open #drawer") ??
            document;
          for (const node of scope.querySelectorAll<HTMLElement>(
            ".ttl b,.pjnew,.memtabs button,.uact,.pnhero.h1 .pnh1b b,.pfsel .pfv,.empty.cst .tx,.updb.qw .tx,.bngo,h1.lt,.gl2 .ppill,.sheet .shd h3",
          )) {
            if (node.closest("[inert]") || !node.getClientRects().length) continue;
            const style = getComputedStyle(node);
            if (
              node.clientWidth === 0 ||
              node.scrollWidth > node.clientWidth + 2 ||
              node.scrollHeight > node.clientHeight + 3 ||
              style.color === style.backgroundColor
            )
              missing.push(node.outerHTML.slice(0, 95));
          }
          return missing;
        });
        expect(issues, panel).toEqual([]);
      };
      for (const [route, marker] of pages) {
        await page.goto(new URL(route, env.url).href);
        await page.locator(marker).first().waitFor();
        await page.locator("[data-connected=yes]").waitFor();
        expect(await page.locator("html").getAttribute("lang")).toBe(lang);
        if (en) await page.getByText(headlines[route]!).first().waitFor();
        if (route === "/projets") {
          const projectSearch = page.getByRole("searchbox", {
            name: en ? /^Find a project/ : /^Chercher un projet/,
          });
          await projectSearch.click();
          expect(await projectSearch.evaluate((input) => input === document.activeElement)).toBe(
            true,
          );
          const b = byBtn(page.locator(".pjv"), en ? /^New project/ : /^Nouveau projet/);
          await b.click({ trial: true });
        }
        await check(route);
      }
      expect(await page.locator('[data-item="original"]').textContent()).toContain(
        "Build Beta_42 · Réglages",
      );
      expect(await page.locator('[data-item="report"] code').textContent()).toBe("pnpm build");
      await page.keyboard.press("Control+k");
      const query = page.getByRole("combobox", { name: en ? /^Search/ : /^Rechercher/ });
      await query.waitFor();
      await check("search");
      await query.press("Escape");
      await page.getByRole("combobox", { name: /^Message/ }).click();
      await byBtn(page, en ? /^Agent · / : /^Agent : /).click();
      await byBtn(page, en ? /^(More|All models)( |$)/ : /^(Plus|Tous les modèles)$/)
        .last()
        .click();
      const more = byDlg(page, en ? /^All models/ : "Tous les modèles");
      await more.waitFor();
      await poll(() => more.locator(".gl2 .ppill").count()).toBeGreaterThan(0);
      await more
        .getByRole("menuitemradio", { name: /^Démo précis/ })
        .first()
        .waitFor();
      await check("models");
      expect(errors).toEqual([]);
    }),
  60000,
);

it("leaves a tapped search field its own look, and rings what the keyboard reaches", () =>
  withPage(env, { ...IPHONE, path: "/projets" }, async (page) => {
    const ring = () =>
      page.evaluate(() => {
        const style = getComputedStyle(document.activeElement!);
        return style.outlineStyle === "none" ? "none" : style.outlineWidth;
      });
    for (const [route, name] of [
      ["/projets", ".pjs input"],
      ["/planner", ".pnsf input"],
      ["/reglages/memory", ".memq input"],
    ] as const) {
      await page.goto(new URL(route, env.url).href);
      const field = page.locator(name).first();
      await field.tap();
      expect(await field.evaluate((input) => input === document.activeElement), route).toBe(true);
      expect(await ring(), route).toBe("none");
    }
    await page.goto(new URL("/projets", env.url).href);
    await bySearch(page, /^Chercher un projet/).tap();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("BUTTON");
    expect(await ring()).toBe("2px");
    // Reinforced contrast was asked for: there the field is ringed as well.
    await page.evaluate(() =>
      localStorage.setItem("moonagentic.reading", JSON.stringify({ scale: 100, contrast: true })),
    );
    await page.reload();
    await bySearch(page, /^Chercher un projet/).tap();
    expect(await ring()).toBe("3px");
  }));

it.each([360, 390])("keeps search, sort and creation on one line on a phone (%i px)", (width) =>
  withPage(env, { ...IPHONE, viewport: { width, height: 812 }, path: "/projets" }, async (page) => {
    const bar = page.locator(".pjbar");
    await byBtn(bar, /^Nouveau projet/).waitFor();
    await page.evaluate(() => document.fonts.ready);
    const middles = await bar.evaluate((row) =>
      [...row.children].map((child) => {
        const box = child.getBoundingClientRect();
        return Math.round(box.top + box.height / 2);
      }),
    );
    expect(new Set(middles).size, String(middles)).toBe(1);
  }),
);

it.each([360, 390])("keeps a role's model and its backup on one line on a phone (%i px)", (width) =>
  withPage(
    env,
    { ...IPHONE, viewport: { width, height: 812 }, path: "/reglages/preferences" },
    async (page) => {
      const role = page.locator(".pfr.wrap .pfc").first();
      await role.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const pickers = await role.locator(".pfsel").evaluateAll((all) =>
        all.map((picker) => {
          const box = picker.getBoundingClientRect();
          const name = picker.querySelector(".pfv")!;
          return { top: box.top, bottom: box.bottom, cut: name.scrollWidth > name.clientWidth + 1 };
        }),
      );
      expect(pickers).toHaveLength(2);
      expect(pickers[1]).toEqual(pickers[0]);
      expect(pickers[0]!.cut).toBe(false);
    },
  ),
);

import { assignments, missions } from "./keyboard-missions.ts";
it(
  "completes ten missions using only keyboard input, including nested dialogs and return focus",
  () =>
    withPage(
      env,
      { viewport: { width: 1200, height: 840 }, reducedMotion: "reduce" },
      async (page, errors) => {
        await page.evaluate(
          (map) => localStorage.setItem("moonagentic.shortcuts", JSON.stringify(map)),
          assignments,
        );
        await page.reload();
        page.setDefaultTimeout(7500);
        const done = await missions(page, (name) => console.log("keyboard", name));
        expect(done).toHaveLength(10);
        expect(errors).toEqual([]);
      },
    ),
  60000,
);

it(
  "reports a duplicate binding and preserves the previous map until a valid local save",
  () =>
    withPage(
      env,
      { path: "/reglages/appearance", viewport: { width: 1024, height: 740 } },
      async (page, errors) => {
        const search = page.getByLabel("Rechercher dans les discussions", { exact: true });
        const projects = page.getByLabel("Ouvrir les projets", { exact: true });
        const save = byBtn(page, "Enregistrer les raccourcis", true);
        await search.selectOption("Alt+Shift+K");
        await projects.selectOption("Alt+Shift+K");
        await page.getByRole("alert").filter({ hasText: "Raccourci en conflit" }).waitFor();
        expect(await save.isDisabled()).toBe(true);
        expect(await page.evaluate(() => localStorage.getItem("moonagentic.shortcuts"))).toBeNull();
        await projects.selectOption("Alt+Shift+P");
        await save.click();
        await page.getByText("Raccourcis enregistrés sur cet appareil.").waitFor();
        await page.reload();
        await poll(() => projects.inputValue()).toBe("Alt+Shift+P");
        await page.keyboard.press("Escape");
        await page.waitForURL(/\/$/);
        await page.keyboard.press("Control+k");
        expect(await page.locator(".dsearch").count()).toBe(0);
        await page.keyboard.press("Alt+Shift+K");
        await page.locator(".dsearch input").waitFor();
        await page.keyboard.press("Escape");
        await page.keyboard.press("Alt+Shift+P");
        await page.waitForURL(/\/projets$/);
        expect(errors).toEqual([]);
      },
    ),
  30000,
);

it(
  "switches language in place, chooses the region independently and keeps both across loads",
  () =>
    withPage(
      env,
      { path: "/reglages/appearance", viewport: { width: 1050, height: 810 } },
      async (page, errors) => {
        const originalUrl = page.url();
        await page.getByLabel("Langue de l’interface", { exact: true }).selectOption("en");
        await byBtn(page, "Appliquer la langue et la région").click();
        await page.getByRole("heading", { name: "Language and region" }).waitFor();
        expect(page.url()).toBe(originalUrl);
        expect(await page.getByLabel("Regional formats", { exact: true }).inputValue()).toBe(
          "fr-FR",
        );
        await page
          .getByText(/14 févr\. 2026.*17:30.*12.345,67/)
          .first()
          .waitFor();
        await page.getByLabel("Regional formats", { exact: true }).selectOption("en-US");
        await byBtn(page, "Apply language and region").click();
        await page
          .getByText(/Feb 14, 2026.*5:30.*PM.*12,345\.67/)
          .first()
          .waitFor();
        await page.reload();
        await page.getByText("Glossary", { exact: true }).click();
        await page.getByText("Thread", { exact: true }).waitFor();
        await page.getByText("Role", { exact: true }).waitFor();
        await page.getByText("Quota", { exact: true }).waitFor();
        const search = page.getByRole("searchbox", { name: "Search settings" });
        await search.fill("keyboard");
        await search.press("Enter");
        expect(page.url()).toBe(originalUrl);
        await page.getByLabel("Interface language", { exact: true }).selectOption("fr");
        await byBtn(page, "Apply language and region").click();
        await page.getByRole("heading", { name: "Langue et région" }).waitFor();
        expect(await page.getByLabel("Formats régionaux", { exact: true }).inputValue()).toBe(
          "en-US",
        );
        expect(errors).toEqual([]);
      },
    ),
  60000,
);
