import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type E2eEnv, startE2e, composerOf } from "./harness.ts";
import {
  addProject,
  byBtn,
  byChoice,
  byRegion,
  DESK,
  PHONE,
  pickAgent,
  setAccess,
  withPage,
} from "./ui.ts";

let env: E2eEnv;
let url: string;
beforeAll(async () => {
  let dir = "";
  env = await startE2e({
    prefix: "moonagentic-focus-",
    prepare: ({ dir: home }) => {
      dir = path.join(home, "Atelier");
      mkdirSync(dir, { recursive: true });
    },
  });
  await withPage(env, DESK, async (page) => {
    await addProject(page, dir, false);
    await page.goto(new URL("/", page.url()).href);
    await byBtn(page, "Ajouter", true).first().waitFor();
    await pickAgent(page);
    await setAccess(page, /^Demande d'abord/);
    await composerOf(page).fill("Corrige la réponse");
    await composerOf(page).press("Enter");
    await page.waitForURL(/\/t\//);
    await byBtn(page, "Autoriser cette fois").waitFor();
    url = page.url();
  });
});
afterAll(() => env?.stop());

describe("project filters", () => {
  for (const [label, screen] of [
    ["desktop", DESK],
    ["phone", PHONE],
  ] as const) {
    it(`opens a waiting thread without answering on ${label}`, () =>
      withPage(env, { ...screen, path: "/projets" }, async (page) => {
        const list = byRegion(page, "Projets");
        await byBtn(list, /Atelier/).waitFor();
        const sort = byBtn(list, "Trier", true);
        await sort.click();
        await byChoice(page, "Réponses attendues").click();
        const row = byBtn(list, /Atelier.*Réponse attendue/);
        await row.waitFor();
        const input = list.getByLabel("Chercher un projet");
        await input.fill("zzz");
        await list.getByText("Aucun fil pour cette recherche").waitFor();
        await input.fill("ate");
        await row.click();
        await page.waitForURL((u) => u.pathname === new URL(url).pathname);
        await byBtn(page, "Autoriser cette fois").waitFor();
        await page.goBack();
        await row.waitFor();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await byBtn(list, "Effacer le filtre").click();
        await byBtn(list, /Atelier/).waitFor();
        expect(await list.getByRole("region", { name: "Fils filtrés" }).count()).toBe(0);
      }));
  }
});
