// Read-only user journeys on reports from a real test server. No audio or external services.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { type E2eEnv, startE2e } from "./harness.ts";
import { DESK, IPHONE, byBtn, byDlg, withPage, poll } from "./ui.ts";

let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({
    prefix: "moon-reader-",
    prepare: ({ dir, dataDir }) => {
      const folder = path.join(dir, "rapports");
      mkdirSync(folder, { recursive: true });
      mkdirSync(dataDir, { recursive: true });
      const store = new Store(path.join(dataDir, "state.sqlite"));
      store.addProject({ id: "reading", name: "Rapports", path: folder, createdAt: 1 });
      store.transaction(() => {
        for (let i = 1; i <= 10; i++) {
          const id = `report-${i}`;
          store.addThread({
            id,
            projectId: "reading",
            title: `Dossier ${i}`,
            agentId: "demo",
            permissionMode: "supervised",
            status: "idle",
            createdAt: i,
            updatedAt: i,
          });
          for (let j = 1; j <= 3; j++) {
            store.putItem(id, {
              id: `u${j}`,
              kind: "user",
              text: `Analyse ${i} · ${j}`,
              at: j * 2,
            });
            const text =
              j === 3
                ? `# Essai ${i}\n\n~~~md\n## Faux titre\n~~~\n\n${"Un paragraphe de contrôle. ".repeat(800)}\n\n## Résultats\n\nPremière partie.\n\n## Résultats\n\nSection répétée.\n\n## Limites\n\n${"Observations. ".repeat(160)}`
                : `Conclusion ${i} · ${j}.\n\nUn second paragraphe.`;
            store.putItem(id, { id: `a${j}`, kind: "agent", text, at: j * 2 + 1 });
          }
        }
      });
      store.close();
    },
  });
});
afterAll(() => env?.stop());
describe("reading a report", () => {
  for (const number of Array.from(
    { length: process.env.MOON_REPORT_SWEEP ? 10 : 1 },
    (_, i) => i + 1,
  ))
    for (const touch of [false, true]) {
      it(`report ${number} focuses duplicate headings after the initial cutoff using ${touch ? "touch" : "the keyboard"}`, () =>
        withPage(env, { ...(touch ? IPHONE : DESK), path: `/t/report-${number}` }, async (page) => {
          const report = page.locator('[data-item="a3"]');
          const pick = async (name: string | RegExp) => {
            const trigger = byBtn(report, name);
            if (touch) await trigger.tap();
            else {
              await trigger.focus();
              await page.keyboard.press("Enter");
            }
          };
          await byBtn(report, "Afficher la suite").waitFor();
          expect(
            await page
              .locator('[data-item="a1"]')
              .getByText(/Sommaire/)
              .count(),
          ).toBe(0);
          expect(await report.locator("h2").count()).toBe(0);
          for (const [index, name] of [
            "2. Résultats",
            "3. Résultats (2)",
            "4. Limites",
          ].entries()) {
            await pick(/Sommaire · 4 sections/);
            const view = page.locator(".view").first();
            const before = await view.evaluate((el) => el.scrollTop);
            const start = Date.now();
            await pick(new RegExp("^" + name.replace("(", "\\(").replace(")", "\\)") + "$"));
            const target = report.locator(".md h2").nth(index);
            await poll(() =>
              target.evaluate((el) => {
                const pos = el.getBoundingClientRect();
                return el === document.activeElement && pos.top > 0 && pos.top < innerHeight;
              }),
            ).toBe(true);
            console.info("heading", touch ? "mobile" : "keyboard", index, Date.now() - start);
            await pick("Reprendre ma lecture");
            await byBtn(report, /Sommaire/).waitFor();
            await poll(async () =>
              Math.abs(before - (await view.evaluate((el) => el.scrollTop))),
            ).toBeLessThan(3);
          }
        }));
    }
  for (const local of [false, true])
    it(`requires a verified local voice (available=${local}) and stops on lock`, () =>
      withPage(env, { ...IPHONE, raw: true }, async (page) => {
        await page.addInitScript((flag) => {
          const counts = { started: 0, cancelled: 0 };
          Object.assign(window, { counts });
          Object.defineProperty(window, "speechSynthesis", {
            value: Object.assign(new EventTarget(), {
              getVoices: () => [
                { name: "Test", localService: flag, voiceURI: "test", lang: "fr-FR" },
              ],
              speak: () => counts.started++,
              cancel: () => counts.cancelled++,
            }),
          });
          Object.defineProperty(window, "SpeechSynthesisUtterance", { value: class {} });
        }, local);
        const url = new URL(env.url);
        url.pathname = "/t/report-1";
        await page.goto(url.href);
        const counts = () =>
          page.evaluate(
            () => (window as unknown as { counts: { started: number; cancelled: number } }).counts,
          );
        await byBtn(page.locator('[data-item="a1"]'), "Options de lecture").click();
        const modal = byDlg(page, "Lecture de la réponse", true);
        await modal.waitFor();
        expect((await counts()).started).toBe(0);
        if (!local) {
          await modal.getByText(/Aucune voix locale/).waitFor();
          expect(await byBtn(modal, "Écouter", true).count()).toBe(0);
          return;
        }
        await byBtn(modal, "Écouter", true).click();
        await byBtn(modal, "Pause", true).click();
        await byBtn(modal, "Suivant").click();
        await byBtn(modal, "Reprendre", true).click();
        expect((await counts()).started).toBe(2);
        await page.evaluate(() =>
          window.dispatchEvent(
            new StorageEvent("storage", { key: "moonagentic.appLocked", newValue: "1" }),
          ),
        );
        await poll(async () => (await counts()).cancelled).toBe(2);
      }));
});
