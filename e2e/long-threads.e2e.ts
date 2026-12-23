// Long threads in the built app, against a real server: what is heavy comes when asked for.
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { composerOf, type E2eEnv, startE2e, writeFiles } from "./harness.ts";
import * as ui from "./ui.ts";

const { addProject, byBtn, byOpt, DESK, IPHONE, pickAgent, poll, ready, say, setAccess, withPage } =
  ui;
let env: E2eEnv;
let project: string;
const TURNS = 300;

function seedLongThread(dir: string, dataDir: string): void {
  const folder = path.join(dir, "long");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const store = new Store(path.join(dataDir, "state.sqlite"));
  store.addProject({ id: "long", name: "Archives", path: folder, createdAt: 1 });
  const base = {
    projectId: "long",
    agentId: "demo",
    status: "idle" as const,
    permissionMode: "full" as const,
  };
  store.addThread({
    id: "archive-fil",
    title: "Grande archive",
    createdAt: 3,
    updatedAt: 3,
    ...base,
  });
  copyFileSync(path.resolve("apps/desktop/assets/tray.png"), path.join(folder, "sample.png"));
  store.transaction(() => {
    for (let n = 1; n <= 3000; n++) {
      store.putItem("archive-fil", {
        id: `h${n}`,
        kind: "user",
        text:
          n === 1500
            ? "Opaline étincelante"
            : n === 700
              ? "Aigue-marine illustrée"
              : `Archive ${n}`,
        at: n * 2,
      });
      store.putItem("archive-fil", {
        id: `b${n}`,
        kind: "agent",
        text: `Réponse ${n}` + (n === 700 ? "\n\n![Aperçu de test](sample.png)" : ""),
        at: n * 2 + 1,
      });
    }
  });
  store.addThread({ id: "long-fil", title: "Long fil", createdAt: 1, updatedAt: 1, ...base });
  store.db.exec("BEGIN");
  for (let n = 1; n <= TURNS; n++) {
    const about = n === 7 ? " : où est la licorne ?" : " ?";
    store.putItem("long-fil", { id: `q${n}`, kind: "user", text: `Question ${n}${about}`, at: n });
    store.putItem("long-fil", {
      id: `a${n}`,
      kind: "agent",
      text: `Réponse ${n}.\n\nElle tient en deux paragraphes, pour prendre un peu de place.`,
      at: n,
    });
  }
  store.db.exec("COMMIT");
  store.addThread({ id: "gros-fil", title: "Gros rapport", createdAt: 2, updatedAt: 2, ...base });
  store.putItem("gros-fil", { id: "q", kind: "user", text: "Fais le rapport complet", at: 1 });
  const parts = Array.from(
    { length: 3_000 },
    (_, n) => `Paragraphe ${n + 1} du rapport, avec \`fichier${n}.ts\` et **un point** à voir.`,
  );
  store.putItem("gros-fil", {
    id: "a",
    kind: "agent",
    text: [...parts, "Fin du rapport : tout est vert."].join("\n\n"),
    at: 2,
  });
  store.close();
}

beforeAll(async () => {
  env = await startE2e({
    prefix: "moonagentic-longs-e2e-",
    prepare: ({ dir, dataDir }) => {
      project = path.join(dir, "projet");
      writeFiles(project, { "README.md": "# Démo\n" });
      seedLongThread(dir, dataDir);
    },
  });
});
afterAll(() => env?.stop());

const question = (page: Page, n: number) => page.getByText(`Question ${n} ?`, { exact: true });
const messages = (page: Page) => () => page.locator(".feed > .item").count();
/**
 * After a jump, the messages around are first laid out at an estimated height
 * (`content-visibility`), then drawn over several frames: waits until nothing moves any more.
 */
const settled = (item: Locator) =>
  item.evaluate(async (el) => {
    const view = el.closest("#view")!;
    await document.fonts.ready;
    let was = "";
    for (let still = 0; still < 5;) {
      await new Promise(requestAnimationFrame);
      const now = `${view.scrollTop} ${el.getBoundingClientRect().top}`;
      still = now === was ? still + 1 : 0;
      was = now;
    }
  });
const openLong = async (page: Page) => {
  await page.goto(env.url);
  await page.getByText("Long fil").first().click();
  await question(page, TURNS).waitFor();
};

describe("longs fils", () => {
  it("shows host access comparisons without changing the thread", () =>
    withPage(env, { ...DESK, path: "/t/archive-fil" }, async (page) => {
      await page.locator('[data-item="h3000"]').waitFor();
      await composerOf(page).click();
      await byBtn(page, /^Accès complet/)
        .first()
        .click();
      const menu = page.getByRole("dialog", { name: "Ajouter" });
      await menu.getByText("Comparer les accès avant de choisir").click();
      await menu.getByText("Consulter le journal Git").waitFor();
      await menu.getByText("Incertain", { exact: false }).first().waitFor();
      expect(
        await menu.getByRole("radio", { name: /Accès complet/ }).getAttribute("aria-checked"),
      ).toBe("true");
    }));
  it("attaches the reviewed access revision to the profile change on a narrow phone", () =>
    withPage(
      env,
      { ...IPHONE, raw: true, viewport: { width: 320, height: 640 } },
      async (page, errors) => {
        await page.addInitScript(() => {
          localStorage.setItem("moonagentic.language", "en");
          localStorage.setItem("moonagentic.pseudo", "1");
        });
        const changes: unknown[] = [];
        let revision: string | undefined;
        await page.routeWebSocket(/\/ws\b/, (socket) => {
          const host = socket.connectToServer();
          host.onMessage((bytes) => {
            const m = JSON.parse(String(bytes));
            if (m.type === "accessComparison") revision = m.revision;
            socket.send(bytes);
          });
          socket.onMessage((bytes) => {
            const m = JSON.parse(String(bytes));
            if (m.type === "thread.setPermissionMode") changes.push(m);
            else host.send(bytes);
          });
        });
        const url = new URL(env.url);
        url.pathname = "/t/archive-fil";
        await page.goto(url.href);
        await page.locator('[data-item="h3000"]').waitFor();
        await composerOf(page).tap();
        await byBtn(page, /^Full access/)
          .first()
          .tap();
        const menu = page.getByRole("dialog", { name: /^Add/ });
        await menu.getByText(/Compare access before choosing/).tap();
        await menu.getByText(/View Git history/).waitFor();
        await menu
          .getByText(/Uncertain/)
          .first()
          .waitFor();
        await menu.getByLabel(/Profile to compare/).selectOption("edits");
        expect(
          await menu.locator(".access-preview").evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThan(2);
        expect(changes).toEqual([]);
        expect(revision).toMatch(/^[a-f0-9]{64}$/);
        await byBtn(menu, /Apply Auto edits/).tap();
        await poll(() => changes).toEqual([
          {
            type: "thread.setPermissionMode",
            threadId: "archive-fil",
            permissionMode: "edits",
            revision,
          },
        ]);
        expect(errors).toEqual([]);
      },
    ));

  it("reduces the same media journey while a live permission stays actionable", async () => {
    const runs: { save: boolean; bytes: number; media: number; delay: number }[] = [];
    for (const save of [false, true]) {
      await withPage(env, { ...IPHONE, raw: true }, async (page) => {
        await page.addInitScript(
          (flag) => localStorage.setItem("moonagentic.media", JSON.stringify({ save: flag })),
          save,
        );
        let emit: (message: object) => void = () => {
          throw new Error("Missing test transport");
        };
        let searches = 0;
        let bytes = 0,
          media = 0;
        await page.routeWebSocket(/\/ws\b/, (socket) => {
          const server = socket.connectToServer();
          server.onMessage((data) => {
            const msg = JSON.parse(String(data));
            if (msg.type === "searched" && ++searches === 1) {
              // Reproduce a still-cold search index even on the fastest hosts.
              socket.send(JSON.stringify({ ...msg, hits: [], indexing: true }));
              return;
            }
            if (msg.type === "page" || msg.type === "fileLink") bytes += Buffer.byteLength(data);
            socket.send(data);
          });
          emit = (msg) => socket.send(JSON.stringify(msg));
        });
        page.on("response", (response) => {
          if (new URL(response.url()).pathname.startsWith("/api/artifacts/"))
            media += Number(response.headers()["content-length"] ?? 0);
        });
        const url = new URL(env.url);
        url.pathname = "/t/archive-fil";
        await page.goto(url.href);
        await page.locator('[data-item="h3000"]').waitFor();
        await page.keyboard.press("Control+k");
        await page.getByRole("combobox", { name: "Rechercher" }).fill("Aigue-marine");
        await byOpt(page, /Aigue-marine/).click();
        expect(searches).toBeGreaterThan(1);
        const hit = page.locator('[data-item="h700"]');
        const loading = byBtn(page, /Charger Aperçu de test/);
        const decoded = () =>
          page
            .locator(".md img[data-local]")
            .evaluateAll((images) =>
              images.some((img) => (img as HTMLImageElement).naturalWidth > 0),
            );
        if (save) await loading.waitFor();
        else await poll(decoded).toBe(true);
        expect(await messages(page)()).toBe(save ? 156 : 240);
        // Measured before that, on a slow runner, the place read was off by 139 px.
        await settled(hit);
        const from = await hit.evaluate((el) => el.getBoundingClientRect().top);
        // Followed at each frame, from before the message comes until it is drawn.
        const furthest = hit.evaluate(async (el, start) => {
          let most = 0;
          for (let after = 0; after < 5;) {
            await new Promise(requestAnimationFrame);
            most = Math.max(most, Math.abs(el.getBoundingClientRect().top - start));
            if (document.querySelector('[data-item="live-extra"]')) after++;
          }
          return most;
        }, from);
        emit({
          type: "item",
          threadId: "archive-fil",
          item: { id: "live-extra", kind: "agent", text: "Tout juste arrivé", at: 8000 },
          seq: 6001,
          rev: 6001,
        });
        const [moved] = await Promise.all([
          furthest,
          page.getByText("Tout juste arrivé", { exact: true }).waitFor({ state: "attached" }),
        ]);
        expect(moved).toBeLessThan(3);
        await page.evaluate(() => {
          performance.mark("asked");
          const observer = new MutationObserver(() => {
            if (!document.querySelector(".dc h3")) return;
            observer.disconnect();
            requestAnimationFrame(() => performance.mark("presented"));
          });
          observer.observe(document.body, { childList: true, subtree: true });
        });
        emit({
          type: "requests",
          requests: [
            {
              threadId: "archive-fil",
              itemId: "validate-media",
              at: 99000,
              title: "Vérifier la photo",
              options: [
                { optionId: "yes", name: "Autoriser", kind: "allow_once" },
                { optionId: "no", name: "Refuser", kind: "reject_once" },
              ],
            },
          ],
        });
        await page.locator(".dc h3", { hasText: "Vérifier la photo" }).waitFor();
        await page.waitForFunction(() => performance.getEntriesByName("presented").length > 0);
        const delay = await page.evaluate(() =>
          Math.round(performance.measure("permission", "asked", "presented").duration),
        );
        runs.push({ save, bytes, media, delay });
        await byBtn(page, /Portée des choix/).click();
        const scope = page.getByRole("dialog", { name: "Portée des choix" });
        await scope.waitFor();
        emit({ type: "requests", requests: [] });
        await scope.waitFor({ state: "detached" });
        await page.locator(".dc").waitFor({ state: "detached" });
        if (save) {
          expect(media).toBe(0);
          await loading.click();
          await poll(decoded).toBe(true);
        }
      });
    }
    console.info("media-results", JSON.stringify(runs));
    expect(runs[1]!.bytes).toBeLessThan(runs[0]!.bytes * 0.6);
  });
  it("jumps to a detached range of 120, expands both gaps and returns to the live tail", () =>
    withPage(env, { ...DESK, path: "/t/archive-fil" }, async (page) => {
      await page.locator('[data-item="h3000"]').waitFor();
      await page.keyboard.press("Control+k");
      await page.getByRole("combobox", { name: "Rechercher" }).fill("Opaline");
      await byOpt(page, /Opaline/).click();
      const hit = page.locator('[data-item="h1500"]');
      await poll(() => hit.evaluate((el) => el.classList.contains("flash"))).toBe(true);
      await poll(messages(page)).toBe(240);
      const position = () => hit.evaluate((el) => el.getBoundingClientRect().top);
      const start = await position();
      expect(start).toBeGreaterThan(0);
      expect(start).toBeLessThan(820);
      await byBtn(page, /Lire la suite/).dispatchEvent("click");
      await poll(messages(page)).toBe(360);
      await byBtn(page, /Lire plus haut/).dispatchEvent("click");
      await poll(messages(page)).toBe(480);
      expect(Math.abs((await position()) - start)).toBeLessThan(3);
      await byBtn(page, "Derniers messages").click();
      await poll(messages(page)).toBe(120);
      await poll(() =>
        page.locator(".view").evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
      ).toBeLessThan(5);
    }));
  it("leaves a tool's large result on the server until its line is opened", () =>
    withPage(env, { ...DESK, raw: true }, async (page) => {
      // What the server sends for the thread's timeline, as the page receives it.
      const frames: string[] = [];
      page.on("websocket", (s) => s.on("framereceived", (f) => frames.push(String(f.payload))));
      // The first time a whole result is asked for, the answer is a failure.
      let refusals = 1;
      await page.routeWebSocket(/\/ws\b/, (socket) => {
        const server = socket.connectToServer();
        socket.onMessage((data) => {
          const message = JSON.parse(String(data)) as { type: string; requestId?: string };
          if (message.type !== "item.get" || refusals-- <= 0) return server.send(data);
          socket.send(
            JSON.stringify({
              type: "error",
              requestId: message.requestId,
              message: "Connexion perdue.",
            }),
          );
        });
      });
      await page.goto(env.url);
      await addProject(page, project);
      await ready(page);
      // The demo agent, not a real one that may be installed on this machine.
      await pickAgent(page);
      await setAccess(page, /Accès complet/);
      await say(page, "Lis le gros fichier");
      await page.getByText("C'est fait, la réponse vaut 42.").waitFor();
      // The file's 1,200 lines never came with the timeline.
      expect(frames.some((f) => f.includes("ligne600"))).toBe(false);
      await page.reload();
      await page.getByText("C'est fait, la réponse vaut 42.").waitFor();
      const back = await ui.openTurnDetail(page);
      const read = page.locator(".tl", { hasText: "Lire src/app.ts" });
      await byBtn(read, /Lire src\/app\.ts/).click();
      // A result that could not be fetched says so, and can be asked for again.
      await read.getByRole("alert").getByText("Connexion perdue.").waitFor();
      expect(frames.some((f) => f.includes("ligne600"))).toBe(false);
      await byBtn(read, "Réessayer").click();
      // Opened, the line fetches its result and draws its first lines only.
      await read.getByText("export const ligne1 = 1;").waitFor();
      expect(await read.getByRole("alert").count()).toBe(0);
      expect(frames.some((f) => f.includes("ligne600"))).toBe(true);
      expect(await read.getByText("export const ligne400 = 400;").count()).toBe(1);
      expect(await read.getByText("export const ligne401 = 401;").count()).toBe(0);
      await byBtn(read, "Afficher tout (800 lignes de plus)").click();
      await read.getByText("export const ligne1200 = 1200;").waitFor();
      // A small result came with its line: nothing to wait for.
      const edit = page.locator(".tl", { hasText: "Modifier src/app.ts" });
      await byBtn(edit, /Modifier src\/app\.ts/).click();
      await edit.getByText("+ export const answer = 42;").waitFor();
      await back();
    }));

  it("opens a long thread by its end, fetches what is before a page at a time, and keeps it all when the connection comes back", () =>
    withPage(env, { ...DESK, raw: true }, async (page) => {
      const received: string[] = [];
      const sent: { type: string; since?: object; reach?: string }[] = [];
      const sockets: { close: () => Promise<void> }[] = [];
      await page.routeWebSocket(/\/ws\b/, (socket) => {
        const server = socket.connectToServer();
        sockets.push(socket);
        socket.onMessage((data) => {
          sent.push(JSON.parse(String(data)) as (typeof sent)[number]);
          server.send(data);
        });
        server.onMessage((data) => {
          received.push(String(data));
          socket.send(data);
        });
      });
      const got = (type: string) => received.filter((f) => f.includes(`"type":"${type}"`));
      const view = page.locator(".view");
      const top = (n: number) => question(page, n).evaluate((el) => el.getBoundingClientRect().top);
      const count = messages(page);
      // The last 60 turns came, 120 messages of 600, and the page is at its end.
      await openLong(page);
      // Drawn from its end, the rest above a moment after.
      await poll(count).toBe(120);
      expect(got("items")).toHaveLength(1);
      expect(got("items")[0]).toContain("Question 241 ?");
      expect(got("items")[0]).not.toContain("Question 240 ?");
      expect(
        await view.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
      ).toBeLessThanOrEqual(4);
      expect(got("page")).toHaveLength(0);
      // Going up to the first message shown fetches the page before it, and that message
      // stays where it was on screen.
      await view.evaluate((el) => el.scrollTo(0, 0));
      const before = await top(241);
      await question(page, 181).waitFor({ state: "attached" });
      expect(await count()).toBe(240);
      expect(Math.abs((await top(241)) - before)).toBeLessThanOrEqual(2);
      expect(got("page")).toHaveLength(1);
      // The button asks for the next one. Pressed without being scrolled to: brought into sight,
      // it would fetch a page by itself first, and the press, once the button is enabled again,
      // a second one (seen on Windows, which is slower to press).
      await byBtn(page, "Afficher les messages précédents").dispatchEvent("click");
      await question(page, 121).waitFor({ state: "attached" });
      await poll(count).toBe(360);
      expect(got("page")).toHaveLength(2);
      // A message found by the search, from before what is here, is fetched with all that
      // follows it, and shown.
      await page.keyboard.press("Control+k");
      await page.getByRole("combobox", { name: "Rechercher" }).fill("licorne");
      await byOpt(page, /licorne/).click();
      const found = page.locator('[data-item="q7"]');
      await found.waitFor();
      await poll(() => found.evaluate((el) => el.classList.contains("flash"))).toBe(true);
      expect(sent.filter((m) => m.type === "thread.page").map((m) => m.reach)).toContain("q7");
      // It is near the start: the little that is before it comes too, and it stays in sight.
      await poll(count).toBe(600);
      expect(await byBtn(page, /messages précédents/).count()).toBe(0);
      const y = await found.evaluate((el) => el.getBoundingClientRect().top);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(820);
      // The connection drops and comes back: the thread is asked for from where the screen
      // is, nothing is sent again, and the reader is still on the message found.
      // Wait for content-visibility layout & scroll anchoring above q7 to settle first.
      const at = await view.evaluate(
        (el) =>
          new Promise<number>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(el.scrollTop))),
          ),
      );
      await sockets[0]!.close();
      await poll(() => sockets.length, { timeout: 15_000 }).toBe(2);
      await poll(() => got("changes").length, { timeout: 15_000 }).toBe(1);
      expect(sent.findLast((m) => m.type === "thread.open")?.since).toMatchObject({ first: 1 });
      expect(got("changes")[0]).toContain('"items":[]');
      expect(got("items")).toHaveLength(1);
      expect(await count()).toBe(600);
      expect(await view.evaluate((el) => el.scrollTop)).toBe(at);
      // What is written next comes at the end, as before.
      await say(page, "Et maintenant ?");
      await page.getByText("C'est fait, la réponse vaut 42.").waitFor();
      expect(got("items")).toHaveLength(1);
    }));

  // Audit of 2026-11-25, N16: the whole thread in one answer held the server for 0.7 s.
  it("exports a long thread whole, asking for it by pages the screen does not show", () =>
    withPage(env, { ...DESK, raw: true }, async (page) => {
      const sent: { type: string; apart?: boolean; size?: number }[] = [];
      let firstHeld: string | undefined;
      await page.routeWebSocket(/\/ws\b/, (socket) => {
        const server = socket.connectToServer();
        socket.onMessage((data) => {
          sent.push(JSON.parse(String(data)) as (typeof sent)[number]);
          server.send(data);
        });
        server.onMessage((data) => {
          const msg = JSON.parse(String(data)) as {
            type?: string;
            threadId?: string;
            items?: { id: string }[];
          };
          if (msg.type === "items" && msg.threadId === "long-fil" && msg.items?.[0]) {
            firstHeld = msg.items[0].id;
          }
          socket.send(data);
        });
      });
      await openLong(page);
      const count = messages(page);
      // Drawn from its end: all held messages have come once the first held one is in the DOM.
      await poll(() => firstHeld).toBeTruthy();
      await page.locator(`[data-item="${firstHeld}"]`).waitFor({ state: "attached" });
      const shown = await count();
      await poll(() => composerOf(page).isEnabled()).toBe(true);
      const download = page.waitForEvent("download");
      await page.keyboard.press("Control+k");
      await page.getByRole("combobox", { name: "Rechercher" }).fill("Exporter cette");
      await byOpt(page, /Exporter cette discussion/).click();
      await page.getByLabel("J’ai vérifié la destination et le contenu").check();
      await page.getByRole("button", { name: "Télécharger le Markdown" }).click();
      const file = path.join(env.dir, "export.md");
      await (await download).saveAs(file);
      const markdown = readFileSync(file, "utf8");
      for (const n of [1, 7, 240, 241, TURNS]) expect(markdown).toContain(`Question ${n}`);
      expect(markdown.match(/Réponse \d+\./g)?.length).toBeGreaterThanOrEqual(TURNS);
      const pages = sent.filter((m) => m.type === "thread.page");
      expect(pages.length).toBeGreaterThan(0);
      expect(pages.every((m) => m.apart === true && m.size === 1000)).toBe(true);
      expect(sent.some((m) => m.type === "thread.read")).toBe(false);
      expect(await count()).toBe(shown);
    }));

  it("draws the start of a very long answer, the rest when asked, and leaves what is far out of sight unpainted (audit N35)", () =>
    withPage(env, IPHONE, async (page) => {
      await page.goto(new URL("/t/gros-fil", env.url).href);
      const answer = page.locator('.feed [data-item="a"]');
      await answer.getByText("Paragraphe 1 du rapport", { exact: false }).first().waitFor();
      const more = byBtn(answer, "Afficher la suite");
      await more.waitFor();
      expect(await answer.getByText("Fin du rapport").count()).toBe(0);
      expect(await answer.evaluate((el) => el.querySelectorAll("*").length)).toBeLessThan(2_000);
      expect(await answer.evaluate((el) => getComputedStyle(el).contentVisibility)).toBe("auto");
      await more.tap();
      await answer.getByText("Fin du rapport : tout est vert.").waitFor();
      expect(await more.count()).toBe(0);
    }));

  it("draws what it holds before asking the server for more, and keeps what it drew in place", () =>
    withPage(env, { ...DESK, raw: true }, async (page) => {
      await page.addInitScript(() => {
        const held: (() => void)[] = [];
        const w = window as unknown as Record<string, unknown>;
        w.requestIdleCallback = (callback: () => void) => held.push(callback);
        w.cancelIdleCallback = () => undefined;
        w.drawMore = () => held.splice(0).forEach((callback) => callback());
      });
      const sent: string[] = [];
      page.on("websocket", (s) => s.on("framesent", (f) => sent.push(String(f.payload))));
      await openLong(page);
      const view = page.locator(".view");
      const count = messages(page);
      const pages = () => sent.filter((f) => f.includes('"thread.page"')).length;
      const drawn = await count();
      expect(drawn).toBeLessThanOrEqual(24);
      await view.evaluate((el) => el.scrollTo(0, 0));
      await page.waitForTimeout(250);
      expect(pages()).toBe(0);
      expect(await count()).toBe(drawn);
      await byBtn(page, "Afficher les messages précédents").click();
      await poll(count).toBeGreaterThan(100);
      expect(pages()).toBe(0);
      await view.evaluate((el) => el.scrollTo(0, 0));
      await poll(pages).toBe(1);
    }));
});
