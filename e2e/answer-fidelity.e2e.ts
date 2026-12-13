// Check the actual, cleaned document. Markdown task inputs are removed by the
// sanitizer and a table can lose information inside a perfectly fitting page.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { type E2eEnv, startE2e } from "./harness.ts";
import { IPHONE, withPage } from "./ui.ts";

let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({
    prefix: "moonagentic-answer-fidelity-",
    prepare: ({ dir, dataDir }) => {
      const folder = path.join(dir, "lecture");
      mkdirSync(folder, { recursive: true });
      mkdirSync(dataDir, { recursive: true });
      const db = new Store(path.join(dataDir, "state.sqlite"));
      try {
        db.addProject({ id: "m", name: "Lecture", path: folder, createdAt: 1 });
        db.addThread({
          id: "lecture",
          projectId: "m",
          agentId: "demo",
          permissionMode: "supervised",
          title: "Vérification",
          status: "idle",
          createdAt: 1,
          updatedAt: 2,
        });
        db.putItem("lecture", { id: "q", kind: "user", text: "Fais le point", at: 1 });
        db.putItem("lecture", {
          id: "a",
          kind: "agent",
          at: 2,
          text: [
            "- [x] Compiler\n- [ ] Relire\n- \\[x\\] Exemple",
            "`[Voir](fil:abc-123)` et [vrai fil](fil:abc-123)",
            "| Projet | Délai de réponse médian | Nombre total de requêtes | Durée de traitement au 95ᵉ centile |\n| --- | --- | --- | --- |\n| Atlas | 42 ms | 123456789012345 | 123,4 ms |\n| Actes | 511 ms | 5400 | 55 ms |",
          ].join("\n\n"),
        });
      } finally {
        db.close();
      }
    },
  });
});
afterAll(() => env?.stop());

it.each([320, 390, 600])(
  "keeps checklists, literal code and table cells readable at %i px",
  (width) =>
    withPage(env, { ...IPHONE, raw: true, viewport: { width, height: 844 } }, async (page) => {
      const url = new URL(env.url);
      url.pathname = "/t/lecture";
      await page.goto(url.href);
      const answer = page.locator('[data-item="a"] .md');
      const cells = answer.locator("td[data-num]");
      await cells.first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      expect(await answer.getByRole("img", { name: "Terminée" }).count()).toBe(1);
      expect(await answer.getByRole("img", { name: "À faire" }).count()).toBe(1);
      expect(await answer.locator("li").allTextContents()).toEqual([
        "[x] Compiler",
        "[ ] Relire",
        "[x] Exemple",
      ]);
      expect(await answer.locator("input,button").count()).toBe(0);
      expect(await answer.locator("code").textContent()).toBe("[Voir](fil:abc-123)");
      expect(await answer.locator("a[data-thread]").getAttribute("data-thread")).toBe("abc-123");
      expect(await cells.count()).toBe(6);
      if (width === 390) {
        await page.evaluate(() => {
          localStorage.setItem("moonagentic.language", "en");
          window.dispatchEvent(
            new StorageEvent("storage", { key: "moonagentic.language", newValue: "en" }),
          );
        });
        await answer.getByRole("img", { name: "To do" }).waitFor();
        expect(await answer.getByRole("img", { name: "Done" }).count()).toBe(1);
        expect(await answer.locator("li").last().innerText()).toBe("[x] Exemple");
      }
      expect(
        await cells.evaluateAll((tds) =>
          tds.filter((td) => td.scrollWidth > td.clientWidth + 1).map((td) => td.textContent),
        ),
      ).toEqual([]);
    }),
);
