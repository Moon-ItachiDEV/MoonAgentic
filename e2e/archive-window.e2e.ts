import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { type E2eEnv, startE2e } from "./harness.ts";
import { byBtn, byOpt, DESK, PHONE, poll, withPage } from "./ui.ts";
let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({
    prefix: "moonagentic-search-window-",
    prepare: ({ dir, dataDir }) => {
      const folder = path.join(dir, "archives");
      mkdirSync(folder, { recursive: true });
      mkdirSync(dataDir, { recursive: true });
      const store = new Store(path.join(dataDir, "state.sqlite"));
      store.addProject({ id: "archive", name: "Bilan", path: folder, createdAt: 1 });
      store.addThread({
        id: "answers",
        projectId: "archive",
        agentId: "demo",
        permissionMode: "full",
        title: "Archives",
        createdAt: 1,
        updatedAt: 2,
        status: "idle",
      });
      store.transaction(() => {
        for (let i = 1; i <= 1800; i++) {
          store.putItem("answers", {
            id: "q" + i,
            kind: "user",
            text:
              "Question " +
              i +
              " " +
              (i === 7 ? "vulpin" : i === 540 ? "bleuet" : i === 300 ? "anémone" : ""),
            at: 2 * i,
          });
          store.putItem("answers", {
            id: "a" + i,
            kind: "agent",
            text: "La réponse numéro " + i,
            at: 2 * i + 1,
          });
        }
      });
      store.close();
    },
  });
});
afterAll(() => env?.stop());
describe("search excerpts", () => {
  for (const [name, screen] of [
    ["desktop", DESK],
    ["phone", PHONE],
  ] as const) {
    it(`keeps both ends and progressively uncovers the interval on ${name}`, () =>
      withPage(env, { ...screen, path: "/t/answers" }, async (page, errors) => {
        const row = (i: number) => page.locator(`[data-item="q${i}"]`);
        const count = () => page.locator(".feed > .item").count();
        await row(1800).waitFor();
        const jump = async (word: string, n: number) => {
          await page.keyboard.press("Control+k");
          await page.getByRole("combobox", { name: "Rechercher" }).fill(word);
          await byOpt(page, new RegExp(word)).first().click();
          await row(n).waitFor();
          await poll(() =>
            row(n).evaluate((el) => {
              const r = el.getBoundingClientRect();
              return r.top > 0 && r.bottom <= innerHeight;
            }),
          ).toBe(true);
          await row(1800).waitFor({ state: "attached" });
          expect(await count()).toBeLessThan(260);
        };
        await jump("vulpin", 7);
        const gap = byBtn(page, /Lire la suite ·/);
        await gap.waitFor();
        await gap.click();
        await row(60).waitFor({ state: "attached" });
        await jump("bleuet", 540);
        await byBtn(page, /Lire plus haut ·/).click();
        await row(480).waitFor({ state: "attached" });
        await jump("anémone", 300);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        expect(errors).toEqual([]);
      }));
  }
});
