// Compare the checked copy with both active panes on disk, including the queued case.
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Item, Thread } from "@moonagentic/protocol";
import { beforeAll, afterAll, expect, it } from "vitest";
import { png } from "./png.ts";
import { recordClip } from "./clip.ts";
import { makeBackup, inspectBackup } from "../apps/web/src/backup/archive.ts";
import { Store } from "../apps/server/src/store.ts";
import { composerOf, startE2e, type E2eEnv } from "./harness.ts";
import { gone, byBtn, byItem, byDlg, byOpt, IPHONE, withPage, poll } from "./ui.ts";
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
      store.addThread({
        id: "submit-check",
        projectId: "p0",
        agentId: "demo",
        permissionMode: "supervised",
        status: "idle",
        updatedAt: 10,
        createdAt: 10,
        title: "Soumission vérifiée",
      });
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

async function prepare(page: import("playwright").Page, name: string) {
  await byBtn(page, "Ajouter", true).click();
  await byItem(page, "Plus", true).click();
  await byBtn(byDlg(page, "Ajouter"), name).click();
  const sheet = byDlg(page, name);
  await sheet.waitFor();
  return sheet;
}
it("turns an earlier message into a versioned form without running variables", () =>
  withPage(env, { ...IPHONE, path: "/t/right0" }, async (page, errors) => {
    const c = composerOf(page);
    await c.fill("Brouillon initial");
    await byBtn(page, "Créer un formulaire").click();
    const editor = byDlg(page, "Formulaires de mission");
    expect(await editor.getByLabel("Consigne").inputValue()).toContain("CODE_CONFIDENTIEL_320");
    await editor.getByLabel("Consigne").fill("Évalue {{cible:branche}} pour {{ticket:entier}}.");
    await editor.getByLabel("Nom de la mission").fill("Évaluer");
    await editor.getByLabel("Livrable attendu").fill("Rapport {{référence}}");
    await byBtn(editor, "Enregistrer la version 1").click();
    await editor.getByLabel(/^cible ·/).fill("feat/demo");
    await editor.getByLabel(/^ticket ·/).fill("bad");
    await editor.getByText("Indique un entier valide.").waitFor();
    const insert = byBtn(editor, "Insérer dans le brouillon");
    expect(await insert.isEnabled()).toBe(false);
    await editor.getByLabel(/^ticket ·/).fill("123");
    await editor.getByLabel(/^référence ·/).fill("/lock");
    const resolved = await editor.locator("pre").innerText();
    await insert.click();
    expect(await c.inputValue()).toBe("Brouillon initial\n\n" + resolved);
    await c.fill("");
    await prepare(page, "Formulaires de mission");
    await editor.getByText(/Définir le modèle/).click();
    await editor.getByLabel("Exclusions").fill("Ne modifie rien.");
    await byBtn(editor, "Enregistrer la version 2").click();
    expect(
      await editor
        .locator("option")
        .filter({ hasText: /Évaluer · v/ })
        .count(),
    ).toBe(2);
    await byBtn(editor, "Annuler").click();
    expect(await c.inputValue()).toBe("");
    expect(data("right0").user).toHaveLength(1);
    expect(errors).toEqual([]);
  }));
it("checks voice guidance, refusal, file references and a dictated action on a phone", () =>
  withPage(env, { ...IPHONE, raw: true }, async (page, errors) => {
    await page.addInitScript(() => {
      const w = window as unknown as { SpeechRecognition: unknown; phrase: string; heard: number };
      w.phrase = "Compare source app point té esse et svelte kit";
      w.heard = 0;
      w.SpeechRecognition = class {
        onresult?: (event: unknown) => void;
        onend?: () => void;
        start() {
          w.heard++;
          queueMicrotask(() =>
            this.onresult?.({
              resultIndex: 0,
              results: [{ isFinal: true, 0: { transcript: w.phrase } }],
            }),
          );
        }
        stop() {
          this.onend?.();
        }
        abort() {
          this.onend?.();
        }
      };
    });
    const url = new URL(env.url);
    url.pathname = "/t/right0";
    await page.goto(url.href);
    const c = composerOf(page);
    await c.waitFor();
    const lex = await prepare(page, "Lexique du projet");
    await lex
      .getByRole("textbox")
      .fill("source app point té esse = src/app.ts\nsvelte kit = SvelteKit");
    await byBtn(lex, "Enregistrer le lexique").click();
    await byBtn(page, "Dicter", true).click();
    await page.getByText(/ne conserve aucun enregistrement/).waitFor();
    expect(await page.evaluate(() => (window as unknown as { heard: number }).heard)).toBe(0);
    await byBtn(page, "Démarrer la reconnaissance").click();
    await byBtn(page, "Terminer la dictée", true).click();
    const review = byDlg(page, "Relire la dictée");
    await byBtn(review, "Insérer comme référence").click();
    await byBtn(review, "Ignorer ce terme").click();
    await byBtn(review, "Insérer la dictée").click();
    expect(await c.inputValue()).toBe("Compare @src/app.ts et svelte kit");
    await c.fill("");
    await page.evaluate(() => {
      (window as unknown as { phrase: string }).phrase = "/lock";
    });
    await byBtn(page, "Dicter", true).click();
    await byBtn(page, "Terminer la dictée", true).click();
    await review.getByRole("textbox").fill("/lock relire");
    await byBtn(review, "Insérer la dictée").click();
    expect(await c.inputValue()).toBe("Dictée — /lock relire");
    expect(data("right0").user).toHaveLength(1);
    expect(errors).toEqual([]);
  }));

// Opt in for the measured comparison. The clock starts on the open template,
// respectively a clipboard with a template and a focused composer. No typing delays.
if (process.env.MOON_FORM_SWEEP)
  it(
    "measures 50 preparations with the same four substitutions",
    () =>
      withPage(env, { path: "/t/right0" }, async (page, errors) => {
        const c = composerOf(page);
        await c.waitFor();
        await page.evaluate(() => {
          const list = Array.from({ length: 5 }, (_, i) => ({
            id: "m" + i,
            version: 1,
            saved: 1,
            name: "Examen " + i,
            body: "Relis {{branche:branche}} et teste {{ticket:entier}} dans {{fichier:chemin}}.",
            needs: "",
            exclude: "Ne pas publier",
            result: "{{rapport}} sur {{branche:branche}}",
          }));
          localStorage.setItem("moonagentic.preparation.p0.versions", JSON.stringify(list));
        });
        const form: number[] = [],
          paste: number[] = [];
        for (let i = 0; i < 5; i++) {
          const sheet = await prepare(page, "Formulaires de mission");
          await sheet.getByLabel("Modèle et version").selectOption("m" + i + "-1");
          const filled: string[] = [];
          for (let n = 0; n < 10; n++) {
            const values = ["feat/" + i + n, "1" + n, "src/app" + n + ".ts", "Preuve " + i + n];
            const fields = sheet.locator("input[required]");
            const start = performance.now();
            for (const [j, value] of values.entries()) await fields.nth(j).fill(value);
            const text = await sheet.locator("pre").innerText();
            form.push(performance.now() - start);
            expect(text).toContain(`"feat/${i}${n}"`);
            filled.push(text);
          }
          await byBtn(sheet, "Annuler").click();
          for (let n = 0; n < 10; n++) {
            const blueprint = filled[n]!.replace(/"([^"]+)"/g, '"…"');
            const values = [...filled[n]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
            const start = performance.now();
            await c.fill(blueprint);
            for (const value of values) {
              await c.evaluate((el) => {
                const input = el as HTMLTextAreaElement;
                const i = input.value.indexOf("…");
                input.setSelectionRange(i, i + 1);
              });
              await page.keyboard.insertText(value);
            }
            const text = await c.inputValue();
            paste.push(performance.now() - start);
            expect(text).toEqual(filled[n]);
          }
          await c.fill("");
        }
        const median = (runs: number[]) => runs.sort((a, b) => a - b)[Math.floor(runs.length / 2)]!;
        console.info("forms", form.length, median(form), "paste", paste.length, median(paste));
        expect(data("right0").user).toHaveLength(1);
        expect(errors).toEqual([]);
      }),
    120000,
  );

for (let i = 0; i < (process.env.MOON_CHECK_VIDEO ? 10 : 1); i++)
  it(
    `checks video selection, mask and local-only cancellation · ${i}`,
    () =>
      withPage(env, { ...IPHONE, path: "/t/right0" }, async (page, errors) => {
        const dataSent: { type: string; name: string }[] = [];
        const persisted: Promise<{ id: string; name: string }>[] = [];
        page.on("response", (response) => {
          if (
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === "/api/attachments"
          )
            persisted.push(response.json());
        });
        page.on("request", (r) => {
          if (r.method() === "POST" && new URL(r.url()).pathname.startsWith("/api/attachments"))
            dataSent.push({
              type: r.headers()["content-type"]!,
              name: decodeURIComponent(r.headers()["x-file-name"] ?? ""),
            });
        });
        const dir = process.env.MOON_CHECK_VIDEO;
        const buffer = dir ? readFileSync(path.join(dir, `demo${i}.webm`)) : await recordClip(page);
        const choose = async () => {
          const sheet = await prepare(page, "Scénario vidéo");
          await sheet
            .getByLabel("Vidéo locale")
            .setInputFiles({ name: "local.webm", mimeType: "video/webm", buffer });
          await poll(() => byBtn(sheet, "Aller à cet instant").isEnabled()).toBe(true);
          return sheet;
        };
        if (i === 0) {
          const sheet = await choose();
          await byBtn(sheet, "Retenir · Début").click();
          await sheet.getByRole("img").waitFor();
          await byBtn(sheet, "Annuler", true).click();
          expect(dataSent).toHaveLength(0);
          expect(await page.locator("video").count()).toBe(0);
        }
        const sheet = await choose();
        const when = sheet.getByLabel("Instant en secondes");
        const video = sheet.locator("video");
        const duration = Number(await when.getAttribute("max"));
        const event = dir ? Number((0.6 + i * 0.4).toFixed(2)) : duration * 0.4;
        const times = [0, event, dir ? 4.7 : duration * 0.9];
        for (const [j, label] of ["Début", "Geste", "Résultat attendu"].entries()) {
          await sheet.getByLabel(label, { exact: true }).fill("Étape " + (j + 1));
          await when.fill(String(times[j]));
          await byBtn(sheet, "Retenir · " + label).click();
          await sheet.getByRole("img", { name: "Image retenue · " + label }).waitFor();
        }
        await byBtn(sheet, "Revenir à").nth(1).click();
        await poll(() =>
          video.evaluate((v: HTMLVideoElement, t) => Math.abs(v.currentTime - t), event),
        ).toBeLessThan(0.25);
        // A rounded preview could hide private pixels that the PNG still includes.
        const first = sheet.getByRole("img").first();
        expect.soft(await first.evaluate((el) => getComputedStyle(el).borderRadius)).toBe("0px");
        await byBtn(sheet, "Masquer une zone").first().click();
        expect.soft(await byBtn(sheet, "Masquer une zone").first().isDisabled()).toBe(true);
        expect.soft(await byBtn(sheet, "Remplacer · Début").isDisabled()).toBe(true);
        expect
          .soft(
            await sheet.getByLabel("J’ai vérifié les images et les masques appliqués").isDisabled(),
          )
          .toBe(true);
        await byBtn(sheet, "Appliquer le masque").click();
        await byBtn(sheet, "Masquer une zone").nth(1).click();
        expect.soft(await byBtn(sheet, "Annuler le dernier masque").isDisabled()).toBe(true);
        await byBtn(sheet, "Abandonner la zone").click();
        const images = await sheet
          .getByRole("img")
          .evaluateAll((els) => els.map((el) => (el as HTMLImageElement).src.split(",")[1]));
        expect(dataSent).toHaveLength(0);
        const button = byBtn(sheet, "Transférer les images");
        expect(await button.isDisabled()).toBe(true);
        await sheet.getByLabel("J’ai vérifié les images et les masques appliqués").check();
        await button.click();
        await poll(() => page.locator(".att .th:not(.sending)").count()).toBe(3);
        const draft = await composerOf(page).inputValue();
        expect(dataSent).toHaveLength(3);
        for (const [j, b64] of images.entries()) {
          const sent = dataSent.find((r) => r.name.startsWith("etape-" + (j + 1) + "-"));
          expect(sent?.type).toBe("image/png");
          const saved = (await Promise.all(persisted)).find((x) => x.name === sent?.name);
          const bytes = readFileSync(
            path.join(env.dataDir, "attachments", "pending", saved!.id + ".png"),
          );
          expect(bytes.equals(Buffer.from(b64!, "base64"))).toBe(true);
          expect(draft).toContain(sent!.name);
        }
        const pixel = await page.evaluate(async (base64) => {
          const img = new Image();
          img.src = "data:image/png;base64," + base64;
          await img.decode();
          const c = document.createElement("canvas");
          c.width = img.width;
          c.height = img.height;
          const ctx = c.getContext("2d")!;
          ctx.drawImage(img, 0, 0);
          return Array.from(ctx.getImageData(img.width * 0.25, img.height * 0.25, 1, 1).data);
        }, images[0]!);
        expect(pixel).toEqual([16, 18, 22, 255]);
        expect(data("right0").user).toHaveLength(1);
        expect(errors).toEqual([]);
      }),
    50000,
  );

for (let i = 0; i < (process.env.MOON_CHECK_FILES ? 10 : 1); i++)
  it(
    `resumes an opted-in file after three mobile interruptions without silent uploads · ${i}`,
    () =>
      withPage(env, { ...IPHONE, path: "/t/right0" }, async (page, errors, context) => {
        const c = composerOf(page);
        await c.fill("Brouillon interrompu " + i);
        const buffer = png(480 + i, 480, "noise");
        const file = { name: "piece" + i + ".png", mimeType: "image/png", buffer };
        const requests: number[] = [],
          accepted: number[] = [];
        let image = "";
        await page.route("**/api/attachments/resume", async (r) => {
          if (r.request().method() !== "POST") return r.continue();
          const offset = Number(r.request().headers()["x-upload-offset"]);
          requests.push(offset);
          if (requests.length > 1) {
            const res = await r.fetch();
            if (res.ok()) {
              accepted.push(offset);
              const info = await res.json();
              if (info.image) image = info.image.id;
            } else return r.fulfill({ response: res });
          }
          await r.abort("internetdisconnected");
        });
        const title = "File de pièces jointes";
        const open = () => prepare(page, title);
        const sheet = await open();
        const picker = sheet.getByLabel("Ajouter à la file locale");
        await picker.setInputFiles(file);
        const later = byBtn(sheet, "Transférer ou reprendre");
        await later.waitFor();
        expect(await sheet.getByText(/Stockage local · \d+ Kio/).count()).toBe(1);
        await picker.setInputFiles(file);
        await sheet.getByText(/Doublon détecté/).waitFor();
        expect(await later.count()).toBe(1);
        for (let n = 1; n <= 3; n++) {
          await later.click();
          await poll(() => requests.length).toBe(n);
          await sheet.getByText(/Connexion interrompue/).waitFor();
          await context.setOffline(true);
          await context.setOffline(false);
          if (n === 2) {
            await page.reload();
            await c.waitFor();
            await open();
          }
          await poll(() => later.isEnabled()).toBe(true);
          expect(requests).toHaveLength(n);
          expect(data("right0").user).toHaveLength(1);
        }
        expect(accepted).toEqual([0, 524288]);
        expect(requests).toEqual([0, 0, 524288]);
        await later.click();
        await sheet.getByText(/Jointe au brouillon\. Tu peux/).waitFor();
        expect(requests).toHaveLength(3);
        const bytes = readFileSync(
          path.join(env.dataDir, "attachments", "pending", image + ".png"),
        );
        expect(buffer.equals(bytes)).toBe(true);
        await byBtn(sheet, "Revenir au brouillon").click();
        expect(await c.inputValue()).toBe("Brouillon interrompu " + i);
        await byBtn(page, "Envoyer", true).click();
        const preview = byDlg(page, "Vérifier l’envoi");
        await preview.waitFor();
        expect(await byBtn(preview, "Envoyer cette copie").isDisabled()).toBe(true);
        expect(data("right0").user).toHaveLength(1);
        await byBtn(preview, "Annuler", true).click();
        await byBtn(page, "Retirer " + file.name, true).click();
        await open();
        await sheet.getByText(/Stockage local · 0 o/).waitFor();
        if (i === 0) {
          await picker.setInputFiles(file);
          await later.waitFor();
          await byBtn(sheet, "Revenir au brouillon").click();
          await page.evaluate(
            () =>
              new Promise<void>((ok, fail) => {
                const db = indexedDB.open("moonagentic.local-media");
                db.onsuccess = () => {
                  const tx = db.result.transaction("pending", "readwrite");
                  const storage = tx.objectStore("pending");
                  const rows = storage.getAll();
                  rows.onsuccess = () => {
                    for (const r of rows.result) storage.put({ ...r, expires: Date.now() - 1 });
                  };
                  tx.oncomplete = () => {
                    db.result.close();
                    ok();
                  };
                  tx.onabort = () => fail(tx.error);
                };
              }),
          );
          await open();
          await sheet.getByText("Pièce expirée").waitFor();
          expect(await later.count()).toBe(0);
          expect(requests).toHaveLength(3);
        }
        expect(errors).toEqual([]);
      }),
    50000,
  );

it("binds a recovered attachment once on approval and removes its local copy", () =>
  withPage(env, { ...IPHONE, path: "/t/submit-check" }, async (page, errors) => {
    const c = composerOf(page);
    await c.fill("Examine cette pièce");
    const open = () => prepare(page, "File de pièces jointes");
    const sheet = await open();
    await sheet.getByLabel("Ajouter à la file locale").setInputFiles({
      name: "lecture.png",
      mimeType: "image/png",
      buffer: png(45, 34, [6, 8, 7]),
    });
    await byBtn(sheet, "Transférer ou reprendre").click();
    await sheet.getByText(/Jointe au brouillon\. Tu peux/).waitFor();
    await byBtn(sheet, "Revenir au brouillon").click();
    await byBtn(page, "Envoyer", true).click();
    const check = byDlg(page, "Vérifier l’envoi");
    expect(data("submit-check").user).toHaveLength(0);
    await check.getByLabel("J’ai vérifié la destination et le contenu").check();
    await byBtn(check, "Envoyer cette copie").click();
    await poll(() => data("submit-check").user[0]?.images?.map((img) => img.name)).toEqual([
      "lecture.png",
    ]);
    await poll(() => c.inputValue()).toBe("");
    // The text clears before the attachment preview disappears. Wait for the
    // folded composer, so the click cannot target the outgoing expanded bar.
    await gone(check);
    await page.locator('.cmp:not(.open):not([data-morph]) .line [data-a="pmenu"]').waitFor();
    expect(await byBtn(page, "Ajouter", true).count()).toBe(1);
    await open();
    await sheet.getByText(/Stockage local · 0 o/).waitFor();
    expect(await byBtn(sheet, "Transférer ou reprendre").count()).toBe(0);
    expect(data("submit-check").user).toHaveLength(1);
    expect(errors).toEqual([]);
  }));

it(
  "restores three 100-thread editions in separate encrypted profiles and leaves the server untouched",
  () =>
    withPage(env, { path: "/reglages/privacy" }, async (page, errors) => {
      const open = () => byBtn(page, "Sauvegardes", true).click();
      const modal = byDlg(page, "Sauvegardes");
      const button = (name: string) => byBtn(modal, name, true);
      const before = data("right0");
      await open();
      await modal.getByLabel("Contenu de la sauvegarde").selectOption("3");
      await button("Préparer la sauvegarde").click();
      const review = byDlg(page, "Relire la sauvegarde");
      await review.getByRole("checkbox").check();
      const done = page.waitForEvent("download");
      await byBtn(review, "Créer le ZIP vérifiable").click();
      const file = path.join(env.dir, "preview.zip");
      await (await done).saveAs(file);
      const raw = readFileSync(file);
      expect(raw.toString("utf8")).not.toContain("CODE_CONFIDENTIEL_320");
      const extracted = await inspectBackup(new Uint8Array(raw));
      expect(extracted.version).toBe(3);
      expect(extracted.copies.some((c) => c.text.includes("Détails [masqué]"))).toBe(true);
      const synthetic = Array.from({ length: 100 }, (_, i) => ({
        text: `Lecture de test ${i} <b>copie</b>`,
        group: 1 + (i % 3),
      }));
      const phrase = "Lecture du test, phrase distincte.";
      for (const version of [1, 2, 3] as const) {
        const { bytes, digest } = await makeBackup(synthetic, version, "dark");
        await modal.getByLabel("ZIP à vérifier").setInputFiles({
          name: "lecture.zip",
          mimeType: "application/zip",
          buffer: Buffer.from(bytes),
        });
        await modal.getByLabel(/Empreinte SHA-256 de référence/).fill(digest);
        await button("Vérifier et ouvrir en lecture seule").click();
        await modal.getByLabel("Discussion sauvegardée").selectOption("99");
        await modal.getByText("Lecture de test 99 <b>copie</b>", { exact: true }).waitFor();
        if (version > 1) await modal.getByLabel("Référence sur ce poste").selectOption("p0");
        if (version === 3) await modal.getByLabel("Appliquer le thème sombre").check();
        expect(await button("Importer dans un profil vierge").count()).toBe(0);
        await button("Simuler l’import").click();
        await modal.getByLabel(/Phrase de lecture/).fill(phrase);
        if (version === 1) {
          // Hold the real derivation until the cancel event. There must be no partial IDB entry.
          await page.evaluate(() => {
            const subtle = crypto.subtle;
            const derive = subtle.deriveKey.bind(subtle);
            subtle.deriveKey = async (...args) => {
              subtle.deriveKey = derive;
              await new Promise<void>((resolve) => {
                window.addEventListener("continue-derivation", () => resolve(), { once: true });
              });
              return derive(...args);
            };
          });
          await button("Importer dans un profil vierge").click();
          await modal.getByText("Chiffrement du profil…").waitFor();
          await button("Annuler l’opération").click();
          await page.evaluate(() => window.dispatchEvent(new Event("continue-derivation")));
          await modal.getByText(/Opération annulée/).waitFor();
          // A late storage failure after add succeeds must roll back both the data and the index.
          await page.evaluate(() => {
            const add = IDBObjectStore.prototype.add;
            IDBObjectStore.prototype.add = function (value, key) {
              const req = add.call(this, value, key);
              if (this.name === "profiles") {
                IDBObjectStore.prototype.add = add;
                req.addEventListener("success", () => this.transaction.abort(), { once: true });
              }
              return req;
            };
          });
          await button("Importer dans un profil vierge").click();
          await modal.getByText(/Import annulé ou stockage plein/).waitFor();
          expect(data("right0")).toEqual(before);
        }
        await button("Importer dans un profil vierge").click();
        await modal.getByText(/Copie importée/).waitFor();
        await modal.getByLabel("Discussion sauvegardée").selectOption("99");
        await modal.getByText("Lecture de test 99 <b>copie</b>", { exact: true }).waitFor();
        if (version > 1) await modal.getByText("Groupe 1 · Lune 0", { exact: true }).waitFor();
        await button("Fermer le profil").click();
        await poll(() => modal.getByLabel("Profil chiffré").locator("option").count()).toBe(
          version,
        );
      }
      await page.reload();
      await open();
      await poll(() => modal.getByLabel("Profil chiffré").locator("option").count()).toBe(3);
      await modal.getByLabel("Phrase de lecture", { exact: true }).fill(phrase);
      await button("Lire le profil").click();
      await modal.getByText("Lecture de test 0 <b>copie</b>", { exact: true }).waitFor();
      await button("Fermer le profil").click();
      await button("Supprimer le profil").click();
      await button("Confirmer la suppression locale").click();
      await poll(() => modal.getByLabel("Profil chiffré").locator("option").count()).toBe(2);
      expect(data("right0")).toEqual(before);
      expect(errors).toEqual([]);
    }),
  60000,
);
