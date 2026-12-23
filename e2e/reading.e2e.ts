// Read-only user journeys on reports from a real test server. No audio or external services.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PublishedArtifacts } from "../apps/server/src/published-artifacts.ts";
import { Store } from "../apps/server/src/store.ts";
import { type E2eEnv, startE2e } from "./harness.ts";
import { DESK, IPHONE, byChoice, byBtn, byDlg, byItem, byOpt, withPage, poll } from "./ui.ts";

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
                : `Conclusion ${i} · ${j}.\n\nUn second paragraphe. Balise${i}repere${j}.`;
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
  it("returns to the same visible message position if earlier replies grow while the outline is open", () =>
    withPage(env, { ...DESK, raw: true }, async (page, errors) => {
      let append: (id: string, text: string) => void = () => {
        throw new Error("offline");
      };
      await page.routeWebSocket(/\/ws\b/, (socket) => {
        socket.connectToServer();
        let rev = 6;
        append = (itemId, text) =>
          socket.send(
            JSON.stringify({ type: "append", threadId: "report-1", itemId, text, rev: ++rev }),
          );
      });
      const url = new URL(env.url);
      url.pathname = "/t/report-1";
      await page.goto(url.href);
      const item = page.locator('[data-item="a3"]');
      const menu = byBtn(item, /Sommaire/);
      await menu.focus();
      const position = () =>
        item.evaluate(
          (el) => el.getBoundingClientRect().top - el.closest(".view")!.getBoundingClientRect().top,
        );
      // In its first frame each message stands at an estimated height (`content-visibility`):
      // measured there, the place to come back to was 112 px too low on a slow runner.
      await page.evaluate(async () => {
        await document.fonts.ready;
        for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
      });
      const before = await position();
      await page.keyboard.press("Enter");
      const section = byBtn(item, "3. Résultats (2)");
      await section.waitFor();
      // The late layout is measurable even on hosts that already loaded all fonts.
      const prior = page.locator('[data-item="a1"]');
      const height = await prior.evaluate((el) => el.getBoundingClientRect().height);
      append("a1", "\n\n" + "Mesure en cours. ".repeat(48));
      await poll(() => prior.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(
        height + 60,
      );
      await section.click();
      const target = item.locator(".md h2").nth(1);
      await poll(() => target.evaluate((el) => el === document.activeElement)).toBe(true);
      append("a3", "\n\nFin reçue en direct.");
      await item.getByText("Fin reçue en direct.", { exact: true }).waitFor({ state: "attached" });
      await byBtn(item, "Reprendre ma lecture").click();
      await poll(async () => Math.abs(before - (await position()))).toBeLessThan(3);
      expect(await menu.evaluate((b) => b === document.activeElement)).toBe(true);
      expect(errors).toEqual([]);
    }));
  it("localizes reading controls independently of quotations and the selected region", () =>
    withPage(
      env,
      { ...IPHONE, raw: true, viewport: { width: 320, height: 700 } },
      async (page, errors) => {
        await page.addInitScript(() => {
          localStorage.setItem("moonagentic.language", "en");
          localStorage.setItem("moonagentic.region", "fr-CA");
          Object.defineProperty(window, "speechSynthesis", {
            value: Object.assign(new EventTarget(), {
              getVoices: () =>
                ["fr-FR", "en-CA"].map((lang) => ({
                  name: lang,
                  voiceURI: lang,
                  localService: true,
                  lang,
                })),
            }),
          });
        });
        const url = new URL(env.url);
        url.pathname = "/t/report-2";
        await page.goto(url.href);
        await byBtn(page.locator('[data-item="a3"]'), /Contents · 4 sections/).waitFor();
        await byBtn(page.locator('[data-item="a1"]'), "Reading options").click();
        const modal = byDlg(page, "Read reply", true);
        await byBtn(modal, "Listen", true).waitFor();
        expect(await modal.getByLabel("Voice language", { exact: true }).inputValue()).toBe(
          "en-CA",
        );
        expect(
          await modal.locator("select").nth(2).locator("option").first().innerText(),
        ).toContain("0,75");
        await modal.getByText("Conclusion 2 · 1.", { exact: true }).waitFor();
        await modal.getByText("Add to the project notebook").click();
        await modal.getByLabel(/Bookmark the entire/).uncheck();
        await modal.getByLabel("Exact quote").fill("second paragraphe");
        await byBtn(modal, "Add bookmark").click();
        await modal.getByText(/Bookmark added/).waitFor();
        await modal.getByText("Keep an offline copy").click();
        await byBtn(modal, "Encrypt and save").waitFor();
        await byBtn(modal, "Continue on another device").click();
        await byBtn(page, "Make available for 10 minutes").waitFor();
        expect(errors).toEqual([]);
      },
    ));
  it("adds a private excerpt, checks the source, edits the note, returns to the message and removes only the note", () =>
    withPage(env, { ...DESK, raw: true }, async (page, errors) => {
      const sent: string[] = [];
      let failCheck = false;
      let holdCheck = false;
      let resume: (() => void) | undefined;
      await page.routeWebSocket(/\/ws\b/, (socket) => {
        const server = socket.connectToServer();
        socket.onMessage((data) => {
          sent.push(String(data));
          const msg = JSON.parse(String(data));
          if (holdCheck && msg.type === "item.revisions") {
            holdCheck = false;
            resume = () => server.send(data);
            return;
          }
          if (failCheck && msg.type === "item.revisions") {
            failCheck = false;
            return socket.send(
              JSON.stringify({ type: "error", requestId: msg.requestId, message: "Indisponible" }),
            );
          }
          server.send(data);
        });
      });
      const url = new URL(env.url);
      url.pathname = "/t/report-2";
      await page.goto(url.href);
      await byBtn(page.locator('[data-item="a1"]'), "Options de lecture").click();
      const modal = byDlg(page, "Lecture de la réponse", true);
      await modal.getByText("Ajouter au carnet du projet").click();
      await modal.getByLabel(/Repérer toute/).uncheck();
      await modal.getByLabel("Citation exacte").fill("second paragraphe");
      await modal.getByLabel("Note privée").fill("privée-carnet");
      await byBtn(modal, "Ajouter le repère").click();
      await modal.getByText(/Repère ajouté/).waitFor();
      const open = async () => {
        await page.goto(new URL("/p/reading", env.url).href);
        await byBtn(page, /^Projet Rapports/)
          .first()
          .click();
        await byItem(page, "Carnet du projet").click();
        const book = byDlg(page, "Carnet du projet");
        await book.getByText("Source identique").waitFor();
        return book;
      };
      const book = await open();
      await book.getByText("privée-carnet").waitFor();
      await book.getByText("second paragraphe", { exact: true }).waitFor();
      failCheck = true;
      await byBtn(book, "Actualiser").click();
      await book.getByText(/Vérification indisponible/).waitFor({ timeout: 4000 });
      expect(await book.getByText("Source identique").count()).toBe(0);
      expect(await byBtn(book, "Voir la source").isDisabled()).toBe(true);
      await byBtn(book, "Actualiser").click();
      await book.getByText("Source identique").waitFor();
      expect(await book.getByText(/Vérification indisponible/).count()).toBe(0);
      await byBtn(book, "Modifier").click();
      await book.getByLabel("Modifier la note").fill("privée-carnet 2");
      // During a refresh the old button must not accept pointerdown and
      // become disabled before pointerup. Check the first committed frame.
      const source = byBtn(book, "Voir la source");
      await source.evaluate((button) => {
        const row = button.closest("article")!;
        const observer = new MutationObserver(() => {
          if (!row.querySelector("p")) return;
          observer.disconnect();
          row.dataset.checking = String(button.matches(":disabled"));
        });
        observer.observe(row, { childList: true, subtree: true });
      });
      holdCheck = true;
      await byBtn(book, "Enregistrer").click();
      await book.getByText("privée-carnet 2").waitFor();
      expect(await book.locator("article").getAttribute("data-checking")).toBe("true");
      await poll(() => !!resume).toBe(true);
      expect(await source.isDisabled()).toBe(true);
      resume!();
      await source.click();
      await page.locator('[data-item="a1"].flash').waitFor();
      await open();
      await book.getByText("privée-carnet 2").waitFor();
      await byBtn(book, "Retirer").click();
      await byBtn(book, "Confirmer le retrait").click();
      await book.getByText(/premier repère/).waitFor();
      await page.goto(new URL("/t/report-2", env.url).href);
      await page
        .locator('[data-item="a1"]')
        .getByText(/Balise2repere1/)
        .waitFor();
      expect(sent.some((m) => m.includes("privée-carnet") || m.includes("thread.send"))).toBe(
        false,
      );
      expect(errors).toEqual([]);
    }));
  it("does not apply an old removal confirmation to another tab’s revised note", () =>
    withPage(env, { ...DESK, path: "/p/reading" }, async (page, errors, context) => {
      const key = "moonagentic.note.shared";
      const before = {
        id: "shared",
        projectId: "reading",
        threadId: "report-2",
        itemId: "a1",
        memo: "à retirer",
        quote: "un passage",
        revision: "0".repeat(64),
        whole: false,
        created: 1,
      };
      const next = { ...before, memo: "nouvelle version dans l’autre onglet" };
      await page.evaluate(({ key, before }) => localStorage.setItem(key, JSON.stringify(before)), {
        key,
        before,
      });
      await byBtn(page, /^Projet Rapports/)
        .first()
        .click();
      await byItem(page, "Carnet du projet").click();
      const book = byDlg(page, "Carnet du projet");
      await book.getByText("à retirer").waitFor();
      await byBtn(book, "Retirer").click();
      await byBtn(book, "Confirmer le retrait").waitFor();
      const other = await context.newPage();
      await other.goto(new URL("/p/reading", env.url).href);
      await other.evaluate(({ key, next }) => localStorage.setItem(key, JSON.stringify(next)), {
        key,
        next,
      });
      await book.getByText(next.memo).waitFor();
      // One more press must never delete the unseen revision.
      await book
        .locator("article")
        .getByRole("button", { name: /Retirer|Confirmer le retrait/ })
        .click();
      expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe(JSON.stringify(next));
      await byBtn(book, "Confirmer le retrait").click();
      await book.getByText(/premier repère/).waitFor();
      expect(errors).toEqual([]);
    }));
  it("filters thirty bookmarks in ten threads and compares lookup with Ctrl K", () =>
    withPage(env, { ...IPHONE, path: "/p/reading" }, async (page) => {
      await byBtn(page, /^Projet Rapports/)
        .first()
        .waitFor();
      await page.evaluate(async () => {
        for (let i = 1; i <= 10; i++)
          for (let j = 1; j <= 3; j++) {
            const quote = `Balise${i}repere${j}`;
            const body = `Conclusion ${i} · ${j}.\n\nUn second paragraphe. ${quote}.`;
            const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
            const id = `${i}-${j}`;
            localStorage.setItem(
              "moonagentic.note." + id,
              JSON.stringify({
                id,
                projectId: "reading",
                threadId: `report-${i}`,
                itemId: `a${j}`,
                created: i * 10 + j,
                quote,
                whole: false,
                memo: "Fiche " + id,
                revision: Array.from(new Uint8Array(hash), (b) =>
                  b.toString(16).padStart(2, "0"),
                ).join(""),
              }),
            );
          }
        localStorage.setItem(
          "moonagentic.note.absent",
          JSON.stringify({
            id: "absent",
            projectId: "reading",
            threadId: "report-1",
            itemId: "missing",
            created: 500,
            quote: "absent",
            whole: false,
            memo: "autre",
            revision: "0".repeat(64),
          }),
        );
      });
      await byBtn(page, /^Projet Rapports/)
        .first()
        .click();
      await byItem(page, "Carnet du projet").click();
      const book = byDlg(page, "Carnet du projet");
      await book.getByText("Source indisponible").waitFor();
      await book.getByText("Source modifiée").first().waitFor();
      const data = [2, 4, 6, 8, 10].map((i) => `Balise${i}repere1`);
      const input = book.getByRole("searchbox");
      for (const text of data) {
        const start = Date.now();
        await input.fill(text);
        await poll(() => book.locator("article").count()).toBe(1);
        await book.getByText(text, { exact: true }).waitFor();
        console.info("carnet", text, Date.now() - start);
        await book.getByText("Source identique").waitFor();
      }
      await page.goto(new URL("/t/report-2", env.url).href);
      await page.locator('[data-item="a1"]').waitFor();
      await page.keyboard.press("Control+k");
      const search = page.getByRole("combobox", { name: "Rechercher" });
      await search.waitFor();
      for (const text of data) {
        const start = Date.now();
        await search.fill(text);
        await byOpt(page, new RegExp(text)).first().waitFor();
        console.info("recherche", text, Date.now() - start);
      }
    }));
  it("keeps the paragraph and keyboard control when a voice or its speed changes", () =>
    withPage(env, { ...DESK, raw: true }, async (page, errors) => {
      await page.addInitScript(() => {
        const voices = ["Claire", "Léa"].map((name, i) => ({
          name,
          localService: true,
          voiceURI: "test" + i,
          lang: "fr-FR",
        }));
        const played: { text: string; voice: string; rate: number }[] = [];
        const status = { cancelled: 0 };
        const synth = Object.assign(new EventTarget(), {
          getVoices: () => voices.slice(),
          speak: (s: SpeechSynthesisUtterance) =>
            played.push({ text: s.text, voice: s.voice!.name, rate: s.rate }),
          cancel: () => status.cancelled++,
        });
        Object.assign(window, {
          played,
          statusOfVoice: status,
          dropVoice: () => {
            voices.pop();
            synth.dispatchEvent(new Event("voiceschanged"));
          },
        });
        Object.defineProperty(window, "speechSynthesis", { value: synth });
        Object.defineProperty(window, "SpeechSynthesisUtterance", {
          value: class {
            text: string;
            constructor(text: string) {
              this.text = text;
            }
          },
        });
      });
      const url = new URL(env.url);
      url.pathname = "/t/report-2";
      await page.goto(url.href);
      const played = () => page.evaluate(() => (window as unknown as { played: unknown[] }).played);
      const cancelled = () =>
        page.evaluate(
          () =>
            (window as unknown as { statusOfVoice: { cancelled: number } }).statusOfVoice.cancelled,
        );
      await byBtn(page.locator('[data-item="a1"]'), "Options de lecture").press("Enter");
      const modal = byDlg(page, "Lecture de la réponse", true);
      const control = (name: string) => byBtn(modal, name, true);
      await control("Écouter").press("Enter");
      await control("Pause").waitFor();
      expect(await control("Pause").evaluate((el) => document.activeElement === el)).toBe(true);
      await page.keyboard.press("Space");
      await poll(() => control("Reprendre").evaluate((el) => document.activeElement === el)).toBe(
        true,
      );
      await control("Suivant").press("Enter");
      await modal.getByText(/^Paragraphe 2 sur 2/).waitFor();
      await modal.getByLabel("Vitesse").selectOption("1.5");
      const voice = modal.getByLabel("Voix locale", { exact: true });
      await voice.selectOption({ index: 1 });
      expect(await played()).toEqual([{ text: "Conclusion 2 · 1.", voice: "Claire", rate: 1 }]);
      await modal.getByText(/^Paragraphe 2 sur 2/).waitFor({ timeout: 2000 });
      await control("Reprendre").press("Enter");
      await poll(() => played()).toEqual([
        { text: "Conclusion 2 · 1.", voice: "Claire", rate: 1 },
        { text: "Un second paragraphe. Balise2repere1.", voice: "Léa", rate: 1.5 },
      ]);
      await page.evaluate(() => (window as unknown as { dropVoice: () => void }).dropVoice());
      await poll(() => cancelled()).toBe(2);
      await modal.getByText(/^Paragraphe 2 sur 2/).waitFor({ timeout: 2000 });
      expect(await control("Reprendre").isDisabled()).toBe(true);
      await voice.selectOption("0");
      await control("Reprendre").press("Enter");
      await poll(() => played()).toHaveLength(3);
      expect((await played()).at(-1)).toEqual({
        text: "Un second paragraphe. Balise2repere1.",
        voice: "Claire",
        rate: 1.5,
      });
      await page.keyboard.press("Escape");
      await poll(() => cancelled()).toBe(3);
      expect(errors).toEqual([]);
    }));

  it("finds late local voices even when the browser misses voiceschanged and groups large lists", () =>
    withPage(env, { ...IPHONE, raw: true }, async (page) => {
      await page.addInitScript(() => {
        let checks = 0;
        const seen: string[] = [];
        Object.assign(window, { seen });
        const voices = Array.from({ length: 15000 }, (_, i) => ({
          name: "Essai " + i,
          localService: true,
          lang: i >= 14900 ? "fr-FR" : "test-" + Math.floor(i / 100),
          voiceURI: "local:" + i,
        }));
        Object.defineProperty(window, "speechSynthesis", {
          value: Object.assign(new EventTarget(), {
            getVoices: () => {
              if (++checks <= 2) {
                return [];
              }
              return [{ ...voices[14900], name: "Distant", localService: false }, ...voices];
            },
            speak: (s: SpeechSynthesisUtterance) => seen.push(s.voice!.name),
            cancel: () => {},
          }),
        });
        Object.defineProperty(window, "SpeechSynthesisUtterance", { value: class {} });
      });
      const url = new URL(env.url);
      url.pathname = "/t/report-1";
      await page.goto(url.href);
      await byBtn(page.locator('[data-item="a1"]'), "Options de lecture").click();
      const modal = byDlg(page, "Lecture de la réponse", true);
      const voices = modal.getByLabel("Voix locale", { exact: true });
      await poll(() => voices.locator("option").count(), { timeout: 3000 }).toBe(100);
      expect(await modal.locator("option").count()).toBeLessThan(275);
      expect(await voices.getByText("Distant").count()).toBe(0);
      await byBtn(modal, "Écouter", true).click();
      expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([
        "Essai 14900",
      ]);
      await byBtn(modal, "Arrêter", true).click();
      await modal.getByLabel("Langue de la voix").selectOption("test-4");
      await voices.selectOption({ index: 3 });
      await byBtn(modal, "Écouter", true).click();
      expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([
        "Essai 14900",
        "Essai 403",
      ]);
    }));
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

it("hides notebook content and stops speech in a second window when a real project lock arrives", () =>
  withPage(env, { ...DESK, raw: true }, async (page, _errors, context) => {
    let send: (msg: object) => void = () => {
      throw new Error("offline");
    };
    const replies = new Map<string, string>();
    await page.routeWebSocket(/\/ws\b/, (socket) => {
      const server = socket.connectToServer();
      server.onMessage((data) => {
        const message = JSON.parse(String(data));
        if (message.requestId) replies.set(message.requestId, message.type);
        socket.send(data);
      });
      send = (msg) => server.send(JSON.stringify(msg));
    });
    const call = async (type: string, rest: object = {}) => {
      send({ type, requestId: type, ...rest });
      await poll(() => replies.get(type)).toBe("done");
    };
    const url = new URL(env.url);
    url.pathname = "/p/reading";
    await page.goto(url.href);
    await byBtn(page, /^Projet Rapports/)
      .first()
      .waitFor();
    await page.evaluate(() =>
      localStorage.setItem(
        "moonagentic.note.local",
        JSON.stringify({
          id: "local",
          projectId: "reading",
          threadId: "report-2",
          itemId: "a1",
          memo: "secret du carnet",
          quote: "passage privé",
          revision: "0".repeat(64),
          whole: false,
          created: 1,
        }),
      ),
    );
    await call("lock.setPin", { pin: "561930" });
    try {
      await byBtn(page, /^Projet Rapports/)
        .first()
        .click();
      await byItem(page, "Carnet du projet").click();
      await page.getByText("secret du carnet").waitFor();
      const listening = await context.newPage();
      await listening.addInitScript(() => {
        const calls: string[] = [];
        let end = () => {};
        Object.assign(window, { calls, staleEnd: () => end() });
        Object.defineProperty(window, "speechSynthesis", {
          value: Object.assign(new EventTarget(), {
            getVoices: () => [
              { name: "Test", localService: true, voiceURI: "test", lang: "fr-FR" },
            ],
            speak: (s: { onend: () => void }) => {
              calls.push("speak");
              end = s.onend;
            },
            cancel: () => calls.push("cancel"),
          }),
        });
        Object.defineProperty(window, "SpeechSynthesisUtterance", { value: class {} });
      });
      const calls = () =>
        listening.evaluate(() => (window as unknown as { calls: string[] }).calls);
      await listening.goto(new URL("/t/report-2", env.url).href);
      await byBtn(listening.locator('[data-item="a1"]'), "Options de lecture").click();
      const modal = byDlg(listening, "Lecture de la réponse", true);
      await byBtn(modal, "Écouter", true).click();
      expect(await calls()).toEqual(["speak"]);
      await call("lock.project", { projectId: "reading" });
      await poll(() => calls()).toEqual(["speak", "cancel"]);
      await poll(() => modal.count()).toBe(0);
      await listening.evaluate(() => (window as unknown as { staleEnd: () => void }).staleEnd());
      expect(await calls()).toEqual(["speak", "cancel"]);
      await poll(() => page.getByText(/secret du carnet|passage privé/).count()).toBe(0);
      await page.keyboard.press("Control+k");
      expect(await page.getByText(/secret du carnet|passage privé/).count()).toBe(0);
    } finally {
      await call("lock.reset");
    }
  }));

it("recovers from a full device and applies locale and lock changes in the standalone offline reader", () =>
  withPage(env, { ...IPHONE, path: "/t/report-2" }, async (page, errors, context) => {
    const phrase = "une phrase pour la copie";
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("moonagentic.offline.")) {
          Storage.prototype.setItem = set;
          throw new DOMException("full", "QuotaExceededError");
        }
        set.call(this, key, value);
      };
    });
    await byBtn(page.locator('[data-item="a1"]'), "Options de lecture").click();
    const modal = byDlg(page, "Lecture de la réponse", true);
    await modal.getByText("Garder une copie hors ligne").click();
    const pass = modal.getByLabel("Phrase secrète de la copie");
    await pass.fill(phrase);
    await byBtn(modal, "Chiffrer et conserver").click();
    await modal.getByText(/Copie impossible/).waitFor();
    expect(await pass.inputValue()).toBe("");
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage).some((k) => k.startsWith("moonagentic.offline.")),
      ),
    ).toBe(false);
    await pass.fill(phrase);
    await byBtn(modal, "Chiffrer et conserver").click();
    await modal.getByText(/Copie créée le/).waitFor();

    const reader = await context.newPage();
    await reader.setViewportSize({ width: 320, height: 610 });
    await reader.goto(new URL("/lecture.html", env.url).href);
    await byBtn(reader, "Ouvrir la copie 1").waitFor();
    const regionalDate = await page.evaluate(() => {
      localStorage.setItem("moonagentic.region", "fr-CA");
      localStorage.setItem("moonagentic.language", "en");
      const key = Object.keys(localStorage).find((k) => k.startsWith("moonagentic.offline."))!;
      const { at } = JSON.parse(localStorage.getItem(key)!);
      return new Date(at).toLocaleDateString("fr-CA", {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
    });
    await poll(() => reader.locator("html").getAttribute("lang")).toBe("en");
    expect(await reader.title()).toContain("Offline reader");
    expect(await reader.locator("#list p").innerText()).toContain(regionalDate);
    await reader.getByLabel("Copy passphrase").fill(phrase);
    await byBtn(reader, "Open copy 1").click();
    await reader.getByRole("heading", { name: "Dossier 2" }).waitFor();
    expect(await reader.locator("pre").innerText()).toContain("Conclusion 2 · 1.");
    expect(await reader.locator("#stamp").innerText()).toContain("Expires");
    expect(await reader.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.evaluate(() => localStorage.setItem("moonagentic.appLocked", "1"));
    await reader.getByText(/Unlock MoonAgentic/).waitFor();
    expect(await reader.locator("pre").textContent()).toBe("");
    expect(await reader.getByLabel("Copy passphrase").isDisabled()).toBe(true);
    await page.evaluate(() => localStorage.removeItem("moonagentic.appLocked"));
    await byBtn(reader, "Open copy 1").waitFor();
    await byBtn(reader, "Erase", true).click();
    await reader.getByText(/No valid copies/).waitFor();
    await reader.close();
    expect(errors).toEqual([]);
  }));

it("reads exactly five protected snapshots in airplane mode, erases expired copies and never queues a send", () =>
  withPage(env, { ...IPHONE, path: "/t/report-1" }, async (page, errors, context) => {
    const secret = "Exemple cinq copies 2026";
    const api: string[] = [];
    const ws: string[] = [];
    const read = () =>
      page.evaluate(() =>
        Object.fromEntries(
          Object.entries(localStorage).filter(([k]) => k.startsWith("moonagentic.offline.")),
        ),
      );
    for (let i = 1; i <= 5; i++) {
      if (i > 1) await page.goto(new URL("/t/report-" + i, env.url).href);
      await byBtn(page.locator('[data-item="a1"]'), "Options de lecture").click();
      const modal = byDlg(page, "Lecture de la réponse", true);
      await modal.getByText("Garder une copie hors ligne").click();
      await modal.getByLabel("Expiration").selectOption("15");
      await modal.getByLabel("Phrase secrète de la copie").fill(secret);
      await byBtn(modal, "Chiffrer et conserver").click();
      await modal.getByText(/Copie créée le/).waitFor();
      await byBtn(modal, "Effacer la copie").waitFor();
    }
    const snapshot = await read();
    expect(Object.keys(snapshot)).toHaveLength(5);
    expect(JSON.stringify(snapshot)).not.toMatch(/Exemple cinq|Balise|Dossier|report-|Conclusion/);
    const files = await page.evaluate(async () =>
      Array.from(
        await (await caches.open("moonagentic-reader-v1")).keys(),
        (r) => new URL(r.url).pathname,
      ).sort(),
    );
    expect(files).toEqual(["/lecture.css", "/lecture.html", "/lecture.js"]);
    const url = new URL("/lecture.html", env.url);
    await context.setOffline(true);
    await page.goto(url.href);
    await page.reload();
    page.on("websocket", (s) => ws.push(s.url()));
    page.on("request", (r) => {
      if (new URL(r.url()).pathname.startsWith("/api/")) api.push(r.url());
    });
    const open = byBtn(page, /Ouvrir la copie/);
    await poll(() => open.count()).toBe(5);
    const unlock = page.getByLabel("Phrase secrète de la copie");
    await unlock.fill("pas la bonne phrase");
    await open.first().click();
    await page.getByText(/Phrase incorrecte/).waitFor();
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) {
      await unlock.fill(secret);
      await open.nth(i).click();
      await page.locator("pre").waitFor();
      seen.push(await page.locator("h2").innerText());
      expect(await page.locator("pre").innerText()).toContain("Balise" + (5 - i) + "repere1");
      await byBtn(page, "Verrouiller la lecture").click();
      expect(await page.locator("pre").textContent()).toBe("");
    }
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5].map((i) => "Dossier " + i));
    await byBtn(page, "Effacer toutes les copies").click();
    await byBtn(page, "Confirmer l’effacement").click();
    await page.reload();
    expect(await read()).toEqual({});
    expect(await open.count()).toBe(0);
    // Reload the sealed fixtures to exercise expiry independently of manual deletion.
    await page.evaluate((rows) => {
      for (const [k, v] of Object.entries(rows)) localStorage.setItem(k, v);
    }, snapshot);
    await page.reload();
    await poll(() => open.count()).toBe(5);
    await unlock.fill(secret);
    await open.first().click();
    await page.locator("pre").waitFor();
    await page.clock.setFixedTime(new Date(Date.now() + 20 * 60000));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.getByText(/Aucune copie valide/).waitFor();
    expect(await read()).toEqual({});
    expect(await page.locator("pre").textContent()).toBe("");
    await context.setOffline(false);
    await page.reload();
    expect(await open.count()).toBe(0);
    expect(api).toEqual([]);
    expect(ws).toEqual([]);
    expect(errors).toEqual([]);
  }));

it(
  "relays exact message sections in both directions between two authorized screens",
  () =>
    withPage(env, { ...DESK, path: "/t/report-1" }, async (desktop) =>
      withPage(env, { ...IPHONE, path: "/t/report-2" }, async (mobile) => {
        for (let i = 0; i < (process.env.MOON_RELAY_SWEEP ? 20 : 2); i++) {
          const from = i % 2 ? mobile : desktop;
          const to = i % 2 ? desktop : mobile;
          const id = "report-" + (1 + (i % 10));
          await from.goto(new URL("/t/" + id, env.url).href);
          await byBtn(from.locator('[data-item="a3"]'), "Options de lecture").click();
          await byBtn(from, "Relayer la lecture", true).click();
          const panel = byDlg(from, "Relayer la lecture", true);
          await panel.getByLabel("Section").selectOption("2");
          await byBtn(panel, "Rendre disponible 10 minutes").click();
          const notice = panel.getByText(/Repère .* disponible jusqu/);
          await notice.waitFor();
          const code = (await notice.innerText()).split(" ")[1]!;
          await to.goto(new URL("/t/report-" + (1 + ((i + 1) % 10)), env.url).href);
          await to.locator('[data-item="a1"]').waitFor();
          await to.keyboard.press("Control+k");
          await byBtn(to, "Reprendre une lecture").click();
          await byBtn(to, new RegExp("Message · " + code)).click();
          await to.waitForURL(new RegExp("/t/" + id + "$"));
          const heading = to.locator('[data-item="a3"] .md h2').nth(1);
          await poll(() =>
            heading.evaluate(
              (el) =>
                document.activeElement === el &&
                el.getBoundingClientRect().top >= 0 &&
                el.getBoundingClientRect().top < innerHeight,
            ),
          ).toBe(true);
          console.info("relay", i + 1, id);
        }
      }),
    ),
  120000,
);

it("transfers exactly revision one of a published artifact when revision two exists", async () => {
  const published = new PublishedArtifacts(path.join(env.dataDir, "artifacts"));
  const source = {
    threadId: "report-6",
    title: "Atlas urbain",
    name: "atlas.html",
    kind: "html" as const,
    ext: ".html",
    bytes: Buffer.from("<p>Première carte</p>"),
  };
  const v1 = await published.publish(source);
  await published.publish({
    ...source,
    id: v1.artifact.id,
    bytes: Buffer.from("<p>Deuxième carte</p>"),
  });
  await withPage(env, { ...DESK, path: "/artefacts" }, async (page) => {
    await byBtn(page, /^Atlas urbain/)
      .first()
      .click();
    const panel = byDlg(page, "Atlas urbain");
    await byBtn(panel, "Version").click();
    await byChoice(page, /^Version 1/).click();
    await panel.frameLocator("iframe").getByText("Première carte").waitFor();
    await byBtn(panel, "Relayer la lecture").click();
    await byBtn(page, "Rendre disponible 10 minutes").click();
    await page.getByText(/Repère .* disponible jusqu/).waitFor();
    await withPage(env, { ...IPHONE, path: "/t/report-3" }, async (phone) => {
      await phone.locator('[data-item="a1"]').waitFor();
      await phone.keyboard.press("Control+k");
      await byBtn(phone, "Reprendre une lecture").click();
      await byBtn(phone, /Artefact · /)
        .first()
        .click();
      await byDlg(phone, "Atlas urbain")
        .frameLocator("iframe")
        .getByText("Première carte")
        .waitFor();
    });
  });
});

it("restores a saved search after reloading and imports only sharable criteria into a second device", () =>
  withPage(env, { ...DESK, path: "/t/report-1" }, async (page) => {
    const open = async (p: typeof page) => {
      await p.locator('[data-item="a1"]').waitFor();
      await p.keyboard.press("Control+k");
      await byBtn(p, "Vues filtrées").click();
      return byDlg(p, "Vues de recherche");
    };
    const views = await open(page);
    await views.getByRole("combobox", { name: "Agent" }).selectOption("demo");
    await views.getByRole("combobox", { name: "État" }).selectOption("idle");
    await views.getByLabel("Mots du titre · privés").fill("Dossier 9");
    await views.getByLabel("Nom local de la vue").fill("Confidentiel");
    await byBtn(views, "Enregistrer", true).click();
    await page.reload();
    await open(page);
    await views.getByLabel("Vue enregistrée").selectOption({ label: "Confidentiel" });
    await views.getByText("1 discussion", { exact: true }).waitFor();
    await views.getByText("Partager ou importer une définition").click();
    await byBtn(views, "Créer le code").click();
    await views.getByText(/Définition prête/).waitFor();
    const code = await views.getByLabel("Code de la vue").inputValue();
    expect(code).not.toMatch(/Dossier|Confidentiel|demo|report/);
    await withPage(env, { ...IPHONE, path: "/t/report-2" }, async (phone) => {
      const other = await open(phone);
      await other.getByText("Partager ou importer une définition").click();
      await other.getByLabel("Code de la vue").fill(code);
      await byBtn(other, "Importer le code").click();
      await other.getByText(/Critères importés/).waitFor();
      await other.getByText("10 discussions", { exact: true }).waitFor();
      expect(await other.getByLabel("Mots du titre · privés").inputValue()).toBe("");
    });
    await byBtn(views, /Dossier 9 ·/).click();
    await page.waitForURL(/\/t\/report-9$/);
  }));
