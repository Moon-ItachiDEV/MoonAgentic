import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { type E2eEnv, startE2e } from "./harness.ts";
import { DESK, IPHONE, byBtn, byDlg, poll, withPage } from "./ui.ts";

let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({
    prefix: "moon-model-comparison-",
    prepare: ({ dataDir }) => {
      mkdirSync(dataDir, { recursive: true });
      const store = new Store(path.join(dataDir, "state.sqlite"));
      try {
        const effort = {
          id: "effort",
          kind: "effort" as const,
          current: "max",
          choices: [{ id: "max", name: "Maximum" }],
        };
        store.setAgentModels("demo", {
          current: "first",
          models: [
            { id: "first", name: "Atlas" },
            { id: "second", name: "Luna" },
            { id: "third", name: "Zephyr" },
          ],
          settings: [effort],
          modelSettings: { first: [effort], second: [] },
          updatedAt: Date.now(),
          modelSettingsAt: { first: Date.UTC(2024, 5, 12, 12), second: Date.UTC(2025, 5, 12, 12) },
        });
        const set = (model: string) => ({ agentId: "demo", model });
        // The runner may discover a new system agent while the picker is
        // open. Start with an explicit chat selection and an actual favorite.
        store.setSetting("favorites", { demo: ["second"] });
        store.setSetting("coordinator", {
          loose: set("first"),
          routes: {},
          roles: {
            orchestrateur: { main: set("first"), backup: set("second") },
            builder: { main: set("second"), backup: set("third") },
            reviewer: { main: set("third"), backup: set("first") },
          },
        });
      } finally {
        store.close();
      }
    },
  });
});
afterAll(() => env?.stop());

it.each([DESK, { ...IPHONE, viewport: { width: 320, height: 692 } }])(
  "compares three roles on a $viewport.width px screen without changing any selection",
  (size) =>
    withPage(env, { ...size, raw: true, reducedMotion: "reduce" }, async (page, errors) => {
      const writes: string[] = [];
      page.on("websocket", (ws) =>
        ws.on("framesent", ({ payload }) => {
          const { type } = JSON.parse(String(payload));
          if (/^(coordinator|favorites|agent\.discover|thread\.|project\.create)/.test(type))
            writes.push(type);
        }),
      );
      const url = new URL(env.url);
      url.pathname = "/reglages/preferences";
      await page.goto(url.href);
      const trigger = byBtn(page, "Comparer les modèles", true);
      await trigger.press("Enter");
      const modal = byDlg(page, "Comparer les modèles", true);
      const role = modal.getByLabel("Rôle à comparer");
      const first = modal.getByRole("region", { name: "Modèle 1", exact: true });
      const candidate = modal.getByRole("combobox", { name: "Modèle 1", exact: true });
      for (const [key, name, effort, at] of [
        ["orchestrateur", "Atlas", "Maximum", "2024"],
        ["builder", "Luna", "Non proposé", "2025"],
        ["reviewer", "Zephyr", "Inconnu", "Date inconnue"],
      ] as const) {
        await role.selectOption(key);
        await first.getByRole("heading", { name, exact: true }).waitFor();
        expect(await first.locator("dd").nth(1).innerText()).toBe(effort);
        expect(await first.locator("dd").nth(2).innerText()).toContain(at);
        expect(await first.getByText(/Principal du rôle/).count()).toBe(1);
        expect(await modal.locator("section").count()).toBe(3);
        expect(
          await modal.locator(".comparison").evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1);
      }
      await candidate.selectOption({ label: "Agent de démo · Atlas" });
      await first.getByRole("heading", { name: "Atlas" }).waitFor();
      expect(new Set(await modal.locator("section h3").allTextContents()).size).toBe(3);
      await page.keyboard.press("Escape");
      await poll(() => trigger.evaluate((el) => document.activeElement === el)).toBe(true);
      await trigger.click();
      await first.getByRole("heading", { name: "Atlas" }).waitFor();
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
    }),
);

it.each([DESK, { ...IPHONE, viewport: { width: 320, height: 692 } }])(
  "returns to the same picker and favorite state at $viewport.width px",
  (size) =>
    withPage(env, { ...size, raw: true, reducedMotion: "reduce" }, async (page, errors) => {
      const writes: string[] = [];
      page.on("websocket", (socket) =>
        socket.on("framesent", ({ payload }) => {
          const { type } = JSON.parse(String(payload));
          if (/^(coordinator\.|favorites\.|thread\.|defaults\.)/.test(type)) writes.push(type);
        }),
      );
      await page.goto(env.url);
      const pill = byBtn(page, /^Agent : /);
      await page.getByRole("combobox", { name: /^Message/ }).click();
      await pill.click();
      await byBtn(page, /^(Plus|Tous les modèles)$/)
        .last()
        .click();
      const all = byDlg(page, "Tous les modèles", true);
      const button = byBtn(all, "Comparer les modèles", true);
      // On phones both models and installed agents are radio items. The
      // latter include live quota labels, which are not selection state.
      const options = all.getByRole("menu", { name: "Agent de démo", exact: true });
      const selection = async () => ({
        models: await options.getByRole("menuitemradio", { checked: true }).allTextContents(),
        favorites: await all
          .getByRole("menuitemcheckbox", { checked: true })
          .evaluateAll((nodes) => nodes.map((el) => el.getAttribute("aria-label"))),
      });
      const expected = { models: ["Atlas"], favorites: ["Favori · Luna"] };
      await button.waitFor();
      await poll(selection).toEqual(expected);
      await button.press("Enter");
      const modal = byDlg(page, "Comparer les modèles", true);
      await modal.getByLabel("Rôle à comparer").selectOption("reviewer");
      await modal.getByRole("heading", { name: "Zephyr", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await poll(() => button.evaluate((t) => t === document.activeElement)).toBe(true);
      expect(await selection()).toEqual(expected);
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
    }),
);
