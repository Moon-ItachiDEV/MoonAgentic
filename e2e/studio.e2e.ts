import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, it, expect } from "vitest";
import type { Page } from "playwright";
import { PublishedArtifacts } from "../apps/server/src/published-artifacts.ts";
import { Store } from "../apps/server/src/store.ts";
import { type E2eEnv, startE2e } from "./harness.ts";
import { DESK, IPHONE, byChoice, byBtn, byDlg, withPage, poll, scrollWidth } from "./ui.ts";
let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({
    prefix: "moon-studio-",
    prepare: ({ dir, dataDir }) => {
      const folder = path.join(dir, "book");
      mkdirSync(folder, { recursive: true });
      mkdirSync(dataDir, { recursive: true });
      const store = new Store(path.join(dataDir, "state.sqlite"));
      store.addProject({ id: "gallery", path: folder, name: "Galerie", createdAt: 1 });
      store.addThread({
        id: "source",
        projectId: "gallery",
        title: "Relecture",
        agentId: "demo",
        permissionMode: "supervised",
        status: "idle",
        createdAt: 1,
        updatedAt: 2,
      });
      store.close();
    },
  });
  const published = new PublishedArtifacts(path.join(env.dataDir, "artifacts"));
  for (let i = 1; i <= 10; i++) {
    const source = {
      threadId: "source",
      title: "Maquette " + i,
      name: "prive" + i + ".html",
      kind: "html" as const,
      ext: ".html",
      bytes:
        Buffer.from(`<style>p{position:absolute;margin:0;top:10px;font:18px/1.5 sans-serif}#two{top:12px}</style>
  <p>Choix ${i}</p><p id="two">Libellé</p>
  <div style="opacity:0"><p>Invisible</p></div>
  <div style="position:relative;overflow:hidden;height:1px"><p>Masqué</p></div>
  <script>window.flag="private-mark";</script>`),
    };
    const one = await published.publish(source);
    if (i === 1)
      await published.publish({
        ...source,
        id: one.artifact.id,
        bytes: Buffer.from("<p>Choix un</p><p>Deuxième capture</p>"),
      });
  }
});
afterAll(() => env?.stop());
async function open(page: Page, i = 1, first = false) {
  const name = "Maquette " + i;
  await byBtn(page, new RegExp("^" + name + "(?![0-9])"))
    .first()
    .click();
  const preview = byDlg(page, name);
  if (first) {
    // Wait for the incoming sheet and the current version itself. On a loaded
    // phone the chip can mount before either the iframe or the slide has settled.
    await preview.frameLocator("iframe").getByText("Deuxième capture", { exact: true }).waitFor();
    await preview.evaluate(async (sheet) => {
      await Promise.allSettled(sheet.getAnimations().map((motion) => motion.finished));
    });
    await byBtn(preview, "Version", true).click();
    await page.getByRole("menu", { name: "Version", exact: true }).waitFor();
    await byChoice(page, /^Version 1/).click();
    await preview.frameLocator("iframe").getByText("Libellé").waitFor();
  }
  await byBtn(preview, "Atelier visuel").click();
  const studio = byDlg(page, "Atelier visuel");
  await byBtn(studio, "Figer ce rendu").waitFor();
  return studio;
}
it(
  "keeps a pin attached to version 1, confirms its new location and sends the selected note only",
  () =>
    withPage(env, { ...IPHONE, path: "/artefacts" }, async (page, errors) => {
      page.setDefaultTimeout(20000);
      const desk = await open(page, 1, true);
      await byBtn(desk, "Figer ce rendu").click();
      const overlaps = desk.locator("summary").filter({ hasText: /chevauchement/ });
      await overlaps.waitFor();
      expect(await overlaps.innerText()).toContain("1 chevauchement · débordement horizontal 0 px");
      expect(await desk.getByText(/Invisible|Masqué/).count()).toBe(0);
      await byBtn(desk, /Annoter · 1/).click();
      const original = desk.getByRole("textbox", { name: "Remarque", exact: true });
      expect(await original.inputValue()).toMatch(/Chevauchement/);
      // Deliver the next IndexedDB commit only after the user has started a new note.
      await page.evaluate(() => {
        const proto = IDBTransaction.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, "oncomplete")!;
        Object.defineProperty(proto, "oncomplete", {
          ...desc,
          set(this: IDBTransaction, cb: EventListener) {
            if (this.mode !== "readwrite" || !this.objectStoreNames.contains("boards")) {
              desc.set!.call(this, cb);
              return;
            }
            Object.defineProperty(proto, "oncomplete", desc);
            desc.set!.call(this, (e: Event) => {
              window.addEventListener("release-pin", () => cb.call(this, e), { once: true });
              document.documentElement.dataset.pinSaved = "yes";
            });
          },
        });
      });
      await original.fill("Zone de départ");
      await byBtn(desk, "Épingler sur la cible").click();
      await page.locator("html[data-pin-saved=yes]").waitFor();
      await original.fill("Zone conservée 1");
      await page.evaluate(() => window.dispatchEvent(new Event("release-pin")));
      await desk.getByLabel("Zone de départ", { exact: true }).waitFor();
      expect(await original.inputValue()).toBe("Zone conservée 1");
      for (let n = 1; n < 20; n++) {
        await desk.getByLabel("Haut", { exact: true }).fill(String(20 * n));
        if (n > 1) await original.fill("Zone conservée " + n);
        await byBtn(desk, "Épingler sur la cible").click();
        await desk.getByLabel("Zone conservée " + n, { exact: true }).waitFor();
      }
      await poll(() => desk.getByRole("checkbox").count()).toBe(20);
      expect(await scrollWidth(page)).toBeLessThanOrEqual(IPHONE.viewport.width);
      await page.reload();
      await open(page);
      await byBtn(desk, "Figer ce rendu").click();
      await desk.getByText("0 chevauchements · débordement horizontal 0 px").waitFor();
      await desk
        .getByRole("combobox", { name: "Référence", exact: true })
        .selectOption({ index: 1 });
      await byBtn(desk, /Annoter la différence/).waitFor();
      await desk.getByText("Voir la référence et ses remarques").click();
      const proposals = byBtn(desk, "Proposer cette zone sur la cible");
      expect(await proposals.count()).toBe(20);
      expect(await desk.getByRole("checkbox").count()).toBe(0);
      await proposals.first().click();
      const save = byBtn(desk, "Épingler sur la cible");
      expect(await save.isDisabled()).toBe(true);
      await desk.getByLabel("Je confirme le nouvel emplacement").check();
      await desk.getByLabel("Haut", { exact: true }).fill("45");
      expect(await save.isDisabled()).toBe(true);
      await original.fill("Position contrôlée");
      await desk.getByLabel("Je confirme le nouvel emplacement").check();
      await save.click();
      await desk.getByLabel("Position contrôlée", { exact: true }).waitFor();
      await original.fill("Remarque privée");
      await save.click();
      await desk.getByLabel("Remarque privée", { exact: true }).waitFor();
      await desk.getByLabel("Position contrôlée", { exact: true }).check();
      await byBtn(desk, /Relire les remarques/).click();
      expect(await desk.locator("pre").last().innerText()).not.toContain("privée");
      await byBtn(desk, "Envoyer au fil").click();
      await desk.getByText(/Envoi demandé/).waitFor();
      await page.goto(new URL("/t/source", page.url()).href);
      await page.locator(".uw").filter({ hasText: "Position contrôlée" }).waitFor();
      expect(await page.locator(".uw").first().innerText()).not.toMatch(/privée|Zone de départ/);
      expect(errors).toEqual([]);
    }),
  90000,
);

function unzip(bytes: Buffer) {
  const files = new Map<string, Buffer>();
  let off = 0;
  while (bytes.readUInt32LE(off) === 0x04034b50) {
    const size = bytes.readUInt32LE(off + 18),
      length = bytes.readUInt16LE(off + 26);
    const start = off + 30 + length + bytes.readUInt16LE(off + 28);
    const name = bytes.toString("utf8", off + 30, off + 30 + length);
    files.set(name, bytes.subarray(start, start + size));
    off = start + size;
  }
  return files;
}
it(
  "reopens ten frozen artifacts with verified hashes, without app storage, scripts, private paths or network",
  () =>
    withPage(env, { ...DESK, path: "/artefacts" }, async (page, errors) => {
      const desk = byDlg(page, "Atelier visuel");
      for (let i = 1; i <= 10; i++) {
        await open(page, i);
        await byBtn(desk, "Figer ce rendu").click();
        await desk.getByLabel("Capture cible").waitFor();
        if (i < 10) {
          await byBtn(desk, "Fermer", true).click();
          await byBtn(byDlg(page, "Maquette " + i), "Fermer", true).click();
        }
      }
      await byBtn(desk, "Dossier hors ligne").click();
      const boxes = desk.getByRole("checkbox");
      expect(await boxes.count()).toBe(10);
      for (let i = 0; i < 10; i++) await boxes.nth(i).check();
      await desk
        .getByLabel("Titre public")
        .first()
        .fill("Essai /home/user/private https://example.invalid/logo");
      await desk.getByLabel(/Ajouter une pièce locale/).setInputFiles({
        name: "notes-personnelles.txt",
        mimeType: "text/plain",
        buffer: Buffer.from(
          'Compte rendu public · "/Users/Projet test/Plan interne/Notes confidentielles.txt"',
        ),
      });
      await byBtn(desk, /Retirer la pièce/).waitFor();
      await desk.getByLabel(/Ajouter une pièce locale/).setInputFiles({
        name: "a-retirer.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Marqueur à retirer"),
      });
      await byBtn(desk, /Retirer la pièce 2/).click();
      expect(await byBtn(desk, /Retirer la pièce/).count()).toBe(1);
      await byBtn(desk, "Prévisualiser le dossier").click();
      const preview = desk.frameLocator('iframe[title="Dossier hors ligne"]');
      await preview.getByText("Compte rendu public").waitFor();
      const exact = await desk.locator("iframe").getAttribute("srcdoc");
      const file = page.waitForEvent("download");
      await byBtn(desk, /Télécharger le ZIP/).click();
      const archivePath = path.join(env.dir, "presentation.zip");
      await (await file).saveAs(archivePath);
      const archive = unzip(readFileSync(archivePath));
      expect(archive.size).toBe(13);
      for (const [name, bytes] of archive)
        if (!name.endsWith(".png")) {
          expect(bytes.toString()).not.toMatch(
            /Plan interne|confidentielles|Notes privées|Marqueur à retirer|a-retirer/,
          );
        }
      const html = archive.get("index.html")!.toString();
      expect(html).toBe(exact);
      expect(html).not.toMatch(
        /<script|https?:|private|prive\d|notes-personnelles|\/home\/|file:/i,
      );
      const hashList = JSON.parse(archive.get("empreintes.json")!.toString()) as {
        path: string;
        sha256: string;
      }[];
      expect(hashList).toHaveLength(12);
      for (const line of hashList)
        expect(createHash("sha256").update(archive.get(line.path)!).digest("hex")).toBe(
          line.sha256,
        );
      const clean = await env.browser.newContext({ offline: true });
      try {
        const pathOut = path.join(env.dir, "presentation.html");
        writeFileSync(pathOut, html);
        const reader = await clean.newPage(),
          outgoing: string[] = [];
        reader.on("request", (r) => {
          if (/^https?:/.test(r.url())) outgoing.push(r.url());
        });
        // Open the file itself on both CI platforms, including Windows paths.
        // On managed workstations without file navigation, load its exact contents.
        if (process.env.GITHUB_ACTIONS === "true" || process.env.MOON_TEST_LOCAL_FILE === "1") {
          const local = pathToFileURL(pathOut).href;
          await reader.goto(local);
          expect(reader.url()).toBe(local);
        } else await reader.setContent(readFileSync(pathOut, "utf8"));
        expect(
          await reader
            .locator("img")
            .evaluateAll(
              (els) => els.filter((el) => (el as HTMLImageElement).naturalWidth === 390).length,
            ),
        ).toBe(10);
        expect(await reader.locator("script,iframe,object,form,embed,link").count()).toBe(0);
        expect(outgoing).toEqual([]);
      } finally {
        await clean.close();
      }
      expect(errors).toEqual([]);
    }),
  90000,
);

it(
  "records 5 anonymous ballots on 4 variants with 3 criteria and restores decisions after reload",
  () =>
    withPage(env, { ...DESK, path: "/artefacts" }, async (page, errors) => {
      const desk = byDlg(page, "Atelier visuel");
      for (let i = 1; i <= 4; i++) {
        await open(page, i);
        await byBtn(desk, "Figer ce rendu").click();
        await desk.getByLabel("Capture cible").waitFor();
        if (i < 4) {
          await byBtn(desk, "Fermer", true).click();
          await byBtn(byDlg(page, "Maquette " + i), "Fermer", true).click();
        }
      }
      await byBtn(desk, "Avis à l’aveugle").click();
      const boxes = desk.getByRole("checkbox");
      for (let i = 0; i < 4; i++) await boxes.nth(i).check();
      await desk
        .getByLabel(/Tâches et critères/)
        .fill("Lire le titre\nTrouver le bouton\nConfirmer");
      await byBtn(desk, "Fixer les critères").click();
      for (let i = 1; i <= 5; i++) {
        await byBtn(desk, "Commencer un avis").click();
        const poll = byDlg(page, "Comparaison à l’aveugle");
        await poll.getByLabel("Pseudonyme").fill("Évaluateur " + i);
        expect(await poll.innerText()).not.toMatch(/Maquette|Auteur|prive|Version|Relecture/);
        expect(await byBtn(poll, /Variante /).count()).toBe(4);
        for (const name of ["Variante B", "Variante C", "Variante D"])
          await byBtn(poll, name).click();
        for (let k = 0; k < 4; k++)
          await poll
            .getByRole("combobox")
            .nth(k)
            .selectOption(i === 5 && k === 1 ? "skip" : String(((i + k) % 4) + 1));
        await byBtn(poll, "Enregistrer mon avis").click();
        await byBtn(desk, "Révéler la synthèse · " + i + " avis").waitFor();
      }
      await byBtn(desk, /Révéler la synthèse/).click();
      await desk.getByText("Abstentions · 1", { exact: true }).waitFor();
      await desk.getByRole("combobox", { name: "Version retenue" }).selectOption({ index: 2 });
      await desk.getByLabel("Note de décision").fill("Conserver le panneau lisible");
      await byBtn(desk, "Enregistrer la décision et terminer").click();
      // The textarea itself can match the note before IndexedDB has committed.
      const saved = desk.locator("p").filter({ hasText: "Conserver le panneau lisible" });
      await saved.waitFor();
      await page.reload();
      await open(page);
      await byBtn(desk, "Avis à l’aveugle").click();
      await byBtn(desk, /Révéler la synthèse · 5/).click();
      await saved.waitFor();
      await desk.getByText("Abstentions · 1", { exact: true }).waitFor();
      expect(await desk.locator("summary").filter({ hasText: "Évaluateur" }).count()).toBe(5);
      expect(errors).toEqual([]);
    }),
  90000,
);
