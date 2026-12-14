// Compare the bytes the user downloads with a fresh extraction by a native
// ZIP reader. In particular, ZIP readers on Windows can treat a device name
// with an extension as a device, and a DOS archive as code page 437.
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { decode, readZip } from "../apps/web/src/backup/zip.ts";
import { projectNames, titleCases, reservedDevice } from "../apps/web/test/portable-projects.ts";
import { extractFixture } from "../apps/web/test/native-export.ts";
import { type E2eEnv, startE2e } from "./harness.ts";
import { byBtn, byOpt, ready, withPage } from "./ui.ts";
let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({
    prefix: "moon-zip-",
    prepare: ({ dir, dataDir }) => {
      mkdirSync(dataDir, { recursive: true });
      const db = new Store(path.join(dataDir, "state.sqlite"));
      try {
        function thread(id: string, title: string, projectId: string) {
          db.addThread({
            id,
            title,
            projectId,
            agentId: "demo",
            permissionMode: "supervised",
            status: "idle",
            createdAt: 1,
            updatedAt: 2,
          });
          db.putItem(id, { id: "q-" + id, kind: "user", text: "Vérifie le résultat", at: 1 });
          db.putItem(id, { id: "a-" + id, kind: "agent", text: "Contenu " + id, at: 2 });
        }
        for (const [i, name] of projectNames.entries()) {
          const id = "p" + i;
          const folder = path.join(dir, id);
          mkdirSync(folder);
          db.addProject({ id, path: folder, name, createdAt: 1 });
          thread("t" + i, "Dossier", id);
        }
        for (const [i, title] of titleCases.entries()) thread("x" + i, title, "p0");
      } finally {
        db.close();
      }
    },
  });
});
afterAll(() => env?.stop());

it(
  "downloads a ZIP and extracts each manifest entry through the host's ZIP shell",
  () =>
    withPage(env, { path: "/reglages/privacy" }, async (page, errors) => {
      const start = byBtn(page, "Exporter", true);
      await start.click();
      await page.getByLabel("J’ai vérifié la destination et le contenu").check();
      const done = page.waitForEvent("download");
      await byBtn(page, "Télécharger le ZIP", true).click();
      const file = await done;
      const target = path.join(env.dir, "download.zip");
      await file.saveAs(target);
      const files = await readZip(new Uint8Array(readFileSync(target)));
      const index = JSON.parse(decode(files.get("fils.json")!)) as { id: string; file: string }[];
      const n = projectNames.length + titleCases.length;
      expect(index).toHaveLength(n);
      expect(files.size).toBe(n + 1);
      expect(new Set(index.map((row) => row.id)).size).toBe(n);
      for (const { file, id } of index) {
        for (const part of file.split("/")) expect(part).not.toMatch(reservedDevice);
        expect(files.has(file), id).toBe(true);
        expect(decode(files.get(file)!)).toContain("Contenu " + id + "\n");
      }
      extractFixture(target, files);
      expect(errors).toEqual([]);
    }),
  90_000,
);

it(
  "uses ordinary filenames for direct downloads including Windows device names",
  () =>
    withPage(env, { raw: true }, async (page, errors) => {
      const url = new URL(env.url);
      for (const [i, title] of titleCases.entries()) {
        url.pathname = "/t/x" + i;
        await page.goto(url.href);
        await page.locator(`[data-item="a-x${i}"]`).waitFor();
        await ready(page);
        await page.keyboard.press("Control+k");
        await page.getByRole("combobox", { name: "Rechercher" }).fill("Exporter cette");
        await byOpt(page, /Exporter cette discussion/).click();
        await page.getByLabel("J’ai vérifié la destination et le contenu").check();
        const done = page.waitForEvent("download");
        await byBtn(page, "Télécharger le Markdown", true).click();
        const file = await done;
        const name = file.suggestedFilename();
        expect(name, title).not.toMatch(reservedDevice);
        expect(name).toMatch(/^[a-z0-9-]+\.md$/);
        if (title === "COM11") expect(name).toBe("com11.md");
        const target = path.join(env.dir, "chosen" + i, name);
        await file.saveAs(target);
        const text = readFileSync(target, "utf8");
        expect(text).toContain("# " + title + "\n");
        expect(text).toContain("Contenu x" + i + "\n");
      }
      expect(errors).toEqual([]);
    }),
  120_000,
);
