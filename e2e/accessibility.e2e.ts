// Check the production CSS. The 320 CSS px viewport is also the available width
// of a 640-pixel window at 200% page zoom. Tests never change the user's browser.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { startE2e, type E2eEnv } from "./harness.ts";
import { byBtn, byDlg, withPage, poll } from "./ui.ts";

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
it(
  "keeps titles, action labels, executable examples and user text legible in fourteen narrow views",
  () =>
    withPage(env, small, async (page, errors) => {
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
            ".ttl b,.pnhero.h1 .pnh1b b,.pfsel .pfv,.empty.cst .tx,.updb.qw .tx,.bngo,h1.lt,.gl2 .ppill,.sheet .shd h3",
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
        await check(route);
      }
      expect(await page.locator('[data-item="original"]').textContent()).toContain(
        "Build Beta_42 · Réglages",
      );
      expect(await page.locator('[data-item="report"] code').textContent()).toBe("pnpm build");
      await page.keyboard.press("Control+k");
      const query = page.getByRole("combobox", { name: "Rechercher" });
      await query.waitFor();
      await check("search");
      await query.press("Escape");
      await page.getByRole("combobox", { name: "Message" }).click();
      await byBtn(page, /^Agent : /).click();
      await byBtn(page, /^(Plus|Tous les modèles)$/)
        .last()
        .click();
      const more = byDlg(page, "Tous les modèles");
      await more.waitFor();
      await poll(() => more.locator(".gl2 .ppill").count()).toBeGreaterThan(0);
      await check("models");
      expect(errors).toEqual([]);
    }),
  60000,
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
