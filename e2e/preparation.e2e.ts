// Compare the checked copy with both active panes on disk, including the queued case.
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Item, Thread } from "@moonagentic/protocol";
import { beforeAll, afterAll, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { composerOf, startE2e, type E2eEnv } from "./harness.ts";
import { byBtn, byItem, byDlg, byOpt, IPHONE, withPage, poll } from "./ui.ts";
let env: E2eEnv;
let db: DatabaseSync;
const count = process.env.MOON_CHECK_SEND_SWEEP ? 6 : 1;
beforeAll(async () => {
  env = await startE2e({
    prefix: "moon-check-send-",
    prepare: ({ dir, dataDir }) => {
      mkdirSync(dataDir, { recursive: true });
      const store = new Store(path.join(dataDir, "state.sqlite"));
      for (let i = 0; i <= count; i++) {
        const folder = path.join(dir, "project" + i);
        mkdirSync(path.join(folder, "src"), { recursive: true });
        writeFileSync(path.join(folder, "src", "app.ts"), "const a=1;");
        const projectId = "p" + i;
        store.addProject({ id: projectId, name: "Lune " + i, path: folder, createdAt: 100 });
        for (const [prefix, title, agentId] of [
          ["left", "Coordination", "demo"],
          ["right", "Dossier B", "demo-2"],
        ] as const) {
          store.addThread({
            id: prefix + i,
            projectId,
            agentId,
            permissionMode: "supervised",
            status: "idle",
            updatedAt: 1001,
            createdAt: 100,
            title,
            ...(prefix === "left" ? { kind: "coordinator" as const } : {}),
          });
        }
      }
      store.putItem("right0", {
        kind: "user",
        text: "Détails CODE_CONFIDENTIEL_320",
        id: "u1",
        at: 10,
      });
      store.close();
    },
  });
  db = new DatabaseSync(path.join(env.dataDir, "state.sqlite"), { readOnly: true });
});
afterAll(async () => {
  db?.close();
  await env?.stop();
});
function data(id: string) {
  const row = db.prepare("select agent_id,status,extra from threads where id=?").get(id)!;
  const items = db
    .prepare("select data from items where thread_id=? order by seq")
    .all(id)
    .map((v) => JSON.parse(String(v.data)) as Item);
  return {
    agent: row.agent_id,
    status: row.status,
    user: items.filter((i) => i.kind === "user"),
    queue: (JSON.parse(String(row.extra ?? "{}")) as Thread).queue ?? [],
  };
}
for (let i = 1; i <= count; i++)
  it(
    `checks both panes, two agents, media, exclusions and queues · ${i}`,
    () =>
      withPage(
        env,
        { viewport: { width: 1680, height: 960 }, path: "/p/p" + i },
        async (page, errors) => {
          await page.locator("#rpan .trow", { hasText: "Dossier B" }).first().click();
          const panes = [
            { name: "left", agent: "demo", field: composerOf(page) },
            {
              name: "right",
              agent: "demo-2",
              field: page.getByRole("combobox", { name: "Orienter ce fil", exact: true }),
            },
          ];
          if (i % 2 !== 0) panes.reverse();
          for (const { field, name } of panes) {
            await field.fill(
              `${name} @src/app.ts et @absent.ts · CODE_CONFIDENTIEL_32${i} https://github.com/owner/test/pull/${i}#note`,
            );
            const form = field.locator("xpath=ancestor::div[@id='cmp']");
            const encoded = await page.evaluate((name) => {
              const c = document.createElement("canvas");
              c.width = 90;
              c.height = 64;
              c.getContext("2d")!.fillText(name, 1, 18);
              return c.toDataURL();
            }, name);
            await form.getByLabel("Choisir des images ou des vidéos").setInputFiles(
              Array.from({ length: 2 }, () => ({
                name: name + ".png",
                mimeType: "image/png",
                buffer: Buffer.from(encoded.split(",")[1]!, "base64"),
              })),
            );
            await poll(() => form.locator(".att .th:not(.sending)").count()).toBe(2);
          }
          for (const queued of [false, true])
            for (const { field, name, agent } of panes) {
              const id = name + i;
              const form = field.locator("xpath=ancestor::div[@id='cmp']");
              if (queued)
                await field.fill(`File ${id} https://github.com/owner/test/pull/${i}#queue`);
              await byBtn(form, "Ajouter", true).click();
              await byItem(page, "Vérifier l’envoi").click();
              const sheet = byDlg(page, "Vérifier l’envoi");
              await sheet.getByText("Fil " + id, { exact: false }).waitFor();
              const copy = sheet.getByLabel("Copie finale");
              const approval = sheet.getByLabel("J’ai vérifié la destination et le contenu");
              const confirm = byBtn(sheet, queued ? "Mettre en file" : "Envoyer cette copie");
              expect(await confirm.isDisabled()).toBe(true);
              if (!queued) {
                await sheet.getByText(/doublon possible/).waitFor();
                await byBtn(sheet, "Retirer du brouillon").last().click();
                await byBtn(sheet, "Vérifier les mentions").click();
                await sheet.getByText(/src\/app.ts · texte ou lien/).waitFor();
                await sheet.getByText(/absent.ts · omise/).waitFor();
                await approval.check();
                await byBtn(sheet, /Tout masquer/).click();
                expect(await approval.isChecked()).toBe(false);
                expect(await copy.inputValue()).toContain("[masqué]");
                expect(await field.inputValue()).toContain("CODE_CONFIDENTIEL");
                await byBtn(sheet, "Annuler la modification").click();
                expect(await copy.inputValue()).toContain("CODE_CONFIDENTIEL");
                await byBtn(sheet, /Tout masquer/).click();
              }
              const expected = await copy.inputValue();
              expect(expected).toContain(queued ? "#queue" : "#note");
              await approval.check();
              await confirm.click();
              if (queued) await poll(() => data(id).queue.map((m) => m.text)).toEqual([expected]);
              else {
                await poll(() => data(id).user.map((m) => m.text)).toEqual([expected]);
                expect(data(id).user[0]!.images?.map((img) => img.name)).toEqual([name + ".png"]);
                await poll(() => data(id).status, { timeout: 20000 }).toBe("waiting");
              }
              expect(data(id).agent).toBe(agent);
            }
          expect(errors).toEqual([]);
        },
      ),
    60000,
  );
it("masks Markdown on a phone without changing the source", () =>
  withPage(env, { ...IPHONE, path: "/t/right0" }, async (page) => {
    await page.locator(`[data-item="u1"]`).waitFor();
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox", { name: "Rechercher" }).fill("Exporter cette");
    await byOpt(page, /Exporter cette discussion/).click();
    await byBtn(page, /Tout masquer/).click();
    const download = page.waitForEvent("download");
    await page.getByLabel("J’ai vérifié la destination et le contenu").check();
    await byBtn(page, "Télécharger le Markdown").click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("discussion.md");
    const downloaded = path.join(env.dir, "masque.md");
    await file.saveAs(downloaded);
    expect(readFileSync(downloaded, "utf8")).not.toContain("CODE_CONFIDENTIEL_320");
    expect(data("right0").user[0]!.text).toContain("CODE_CONFIDENTIEL_320");
  }));
