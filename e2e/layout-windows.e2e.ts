// Boot fallback, lazy routes, hidden desktop window pause, moon-mascot pointer tracking,
// windows/menus/pull-to-search (iPad & desktop), and desktop split view against the built app.
import { mkdirSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { devices, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composerOf, type E2eEnv, shots, startE2e, writeFiles } from "./harness.ts";
import * as ui from "./ui.ts";
import { png } from "./png.ts";

const { addProject, byBtn, byDlg, byHeading, byItem, byLink, byRadio, gone, poll, say } = ui;
const mascotSource = fileURLToPath(new URL("../apps/web/src/moon-mascot.ts", import.meta.url));

describe("layout, boot, lazy routes, windows, and hidden window", () => {
  let env: E2eEnv;
  let atelierRepo: string;
  beforeAll(async () => {
    env = await startE2e({
      prefix: "moonagentic-layout-e2e-",
      prepare: ({ dir }) => {
        atelierRepo = path.join(dir, "atelier");
        mkdirSync(atelierRepo, { recursive: true });
      },
    });
  });
  afterAll(() => env?.stop());

  const run = (
    opts: Parameters<E2eEnv["openPage"]>[0],
    fn: (page: Page, errors: Error[]) => Promise<void>,
  ) => ui.withPage(env, opts, fn);

  async function startCoordinator(page: Page) {
    await byBtn(page, /^Modèle du coordinateur : /).click();
    const models = byDlg(page, "Modèle", true);
    const demoModel = byRadio(
      models.getByRole("group", { name: "Agent de démo", exact: true }),
    ).first();
    await poll(async () => {
      if (await demoModel.count()) return true;
      const all = byBtn(models, "Tous", true);
      if (await all.count()) await all.click();
      return false;
    }).toBe(true);
    await demoModel.click();
    await byBtn(page, "Activer le coordinateur").click();
  }

  describe("before the app", () => {
    const withPhone = (fn: (page: Page) => Promise<void>) =>
      run({ ...devices["iPhone 13"], raw: true }, fn);
    const failIndex = (page: Page) =>
      page.route(/\/assets\/index-[^/]+\.js$/, (r) => r.fulfill({ status: 404, body: "" }));
    const waitPairing = (page: Page) =>
      poll(() => page.getByText("Appairer cet appareil").isVisible()).toBe(true);

    it("leaves the page to the app once it loads: a phone never paired sees the pairing", () =>
      withPhone(async (page) => {
        await page.goto(`${env.origin}/`);
        await waitPairing(page);
        expect(await page.locator("#boot").count()).toBe(0);
      }));

    it("fetches the page again once when a file of the app is missing", () =>
      withPhone(async (page) => {
        let missing = 0;
        await page.route(/\/assets\/index-[^/]+\.js$/, (r) =>
          ++missing === 1 ? r.fulfill({ status: 404, body: "" }) : r.continue(),
        );
        await page.goto(`${env.origin}/`);
        await waitPairing(page);
        expect(missing).toBe(2);
      }));

    it("says what failed instead of a white page when the file stays missing", () =>
      withPhone(async (page) => {
        await failIndex(page);
        await page.goto(`${env.origin}/`);
        await poll(() => page.getByText("MoonAgentic ne s'est pas chargé.").isVisible()).toBe(true);
        expect(await page.locator("#boot-why").textContent()).toMatch(
          /^Fichier non chargé : \/assets\/index-.+\.js$/,
        );
        await poll(() => byLink(page, "Recharger").isVisible()).toBe(true);
        const bg = await page.evaluate(
          () => getComputedStyle(document.getElementById("boot")!).backgroundColor,
        );
        expect(bg).not.toBe("rgb(255, 255, 255)");
      }));

    it("says it in English when that is the language of the interface", () =>
      withPhone(async (page) => {
        await page.addInitScript(() => localStorage.setItem("moonagentic.language", "en"));
        await failIndex(page);
        await page.goto(`${env.origin}/`);
        await poll(() => page.getByText("MoonAgentic didn’t load.").isVisible()).toBe(true);
        expect(await page.locator("#boot-why").textContent()).toMatch(
          /^File not loaded: \/assets\/index-.+\.js$/,
        );
        await poll(() => byLink(page, "Reload").isVisible()).toBe(true);
      }));

    it("says it after a while when nothing comes at all", () =>
      withPhone(async (page) => {
        await page.route(/\/assets\/index-[^/]+\.js$/, () => new Promise(() => {}));
        await page.goto(`${env.origin}/`, { waitUntil: "commit" });
        const failed = page.getByText("MoonAgentic ne s'est pas chargé.");
        expect(await failed.isVisible()).toBe(false);
        await poll(() => failed.isVisible(), { timeout: 15_000 }).toBe(true);
      }));

    it("leaves the app alone once shown: a part that fails later does not reload it", () =>
      withPhone(async (page) => {
        let loads = 0;
        page.on("load", () => (loads += 1));
        await page.goto(`${env.origin}/`);
        await waitPairing(page);
        await page.evaluate(() => {
          const script = document.createElement("script");
          script.src = "/assets/gone-0000.js";
          document.head.append(script);
        });
        await page.waitForTimeout(500);
        expect(loads).toBe(1);
        expect(await page.getByText("Appairer cet appareil").isVisible()).toBe(true);
      }));

    it("does not reload for an icon or the manifest that fails", () =>
      withPhone(async (page) => {
        let loads = 0;
        page.on("load", () => (loads += 1));
        await page.route(
          /\/(manifest\.webmanifest|icon\.svg|apple-touch-icon\.png)(\?v=\d+)?$/,
          (r) => r.fulfill({ status: 404, body: "" }),
        );
        await page.goto(`${env.origin}/`);
        await waitPairing(page);
        await page.waitForTimeout(300);
        expect(loads).toBe(1);
      }));

    it("keeps the address on « Recharger », a pairing code included", () =>
      withPhone(async (page) => {
        await failIndex(page);
        await page.goto(`${env.origin}/t/abc#pair=ABCD-EFGH`);
        const reload = byLink(page, "Recharger");
        await poll(() => reload.isVisible()).toBe(true);
        await Promise.all([page.waitForEvent("load"), reload.click()]);
        expect(page.url()).toBe(`${env.origin}/t/abc#pair=ABCD-EFGH`);
      }));

    it("never lets a browser keep the page itself", async () => {
      expect((await fetch(`${env.origin}/`)).headers.get("cache-control")).toBe("no-store");
    });
  });

  describe("lazy-loaded routes", () => {
    const isSettingsChunk = (reqUrl: string) => /\/assets\/Settings-[^/]+\.js(?:$|\?)/.test(reqUrl);

    it("loads Settings only when opened, keeping layout stable during Suspense", () =>
      run({ raw: true }, async (page, errors) => {
        const requested: string[] = [];
        page.on("request", (req) => requested.push(req.url()));
        await page.goto(env.url);
        await byBtn(page, "Réglages").waitFor();
        expect(requested.some(isSettingsChunk)).toBe(false);
        const { promise: settingsSeen, resolve: intercepted } = Promise.withResolvers<void>();
        const { promise: settingsGate, resolve: release } = Promise.withResolvers<void>();
        await page.route(/\/assets\/Settings-[^/]+\.js/, async (route) => {
          intercepted();
          await settingsGate;
          await route.continue();
        });
        await byBtn(page, "Réglages").click();
        await settingsSeen;
        const menu = page.getByRole("complementary", { name: "Menu" });
        const settingsNav = ui.byNav(page, "Réglages");
        await menu.waitFor();
        expect(await settingsNav.count()).toBe(0);
        const fallbackBox = (await menu.boundingBox())!;
        expect(fallbackBox.width).toBeGreaterThan(200);
        release();
        await byHeading(page, "Général").waitFor();
        await byBtn(page, "Fermer les réglages").waitFor();
        const loadedBox = (await settingsNav.boundingBox())!;
        expect(loadedBox.x).toBe(fallbackBox.x);
        expect(loadedBox.width).toBeGreaterThanOrEqual(fallbackBox.width);
        expect(requested.filter(isSettingsChunk)).toHaveLength(1);
        for (const [btn, heading] of [
          [/^Apparence/, "Apparence"],
          [/^Agents/, "Agents"],
          [/^Préférences/, "Préférences"],
          ["Connexions et MCP", "Connexions et MCP"],
        ] as const) {
          await byBtn(settingsNav, btn).click();
          await byHeading(page, heading, true).waitFor();
        }
        await byBtn(page, "Fermer les réglages").click();
        await byBtn(page, "Nouvelle discussion").waitFor();
        expect(errors).toEqual([]);
      }));

    it.each(["home", "thread", "project"])(
      "restores the %s draft and the settings opener on keyboard dismissal",
      (where) =>
        run(ui.DESK, async (page, errors) => {
          if (where === "project") {
            const root = path.join(env.dir, "retour-coordinateur");
            writeFiles(root, { "src/app.ts": "export const test = true;\n" });
            await addProject(page, root, false);
            await startCoordinator(page);
            await ui.ready(page);
          } else if (where === "thread") {
            const root = path.join(env.dir, "retour-reglages");
            writeFiles(root, { "src/app.ts": "export const answer = 41;\n" });
            await addProject(page, root);
            await ui.ready(page);
            await ui.pickAgent(page);
            await say(page, "Bonjour au retour des réglages");
            await page.waitForURL(/\/t\//);
            // Complete this demo turn. A pending decision also appears in
            // other projects' panes, which share the same server in this file.
            await byBtn(page.locator(".dc"), /Refuser/).click();
            await page.getByText("D'accord, je ne touche à rien.").waitFor();
          }
          const field = composerOf(page);
          const draft = "Texte à conserver · " + where;
          const origin = new URL(page.url()).pathname;
          await field.fill(draft);
          // The server does not restore attached media when the field unmounts.
          const editor = page.locator("#bottom .cmp");
          await editor.getByLabel("Choisir des images ou des vidéos").setInputFiles({
            name: "message.png",
            mimeType: "image/png",
            buffer: png(39, 38, [5, 23, 100]),
          });
          const photo = editor.locator(".att .th:not(.sending)");
          await photo.waitFor();
          const trigger = byBtn(
            page.getByRole("complementary", { name: "Menu" }),
            "Réglages",
            true,
          );
          await trigger.press("Enter");
          const nav = ui.byNav(page, "Réglages");
          await byBtn(nav, /^Notifications/).press("Enter");
          await page.waitForURL(/\/reglages\/notifications/);
          await page.keyboard.press("Escape");
          await gone(nav);
          expect(new URL(page.url()).pathname).toBe(origin);
          await poll(() => field.inputValue()).toBe(draft);
          expect(await photo.count()).toBe(1);
          await poll(() => trigger.evaluate((el) => document.activeElement === el)).toBe(true);
          // Forward reaches the settings entry without going through the menu.
          await page.goForward();
          await nav.waitFor();
          await page.goBack();
          await gone(nav);
          expect(new URL(page.url()).pathname).toBe(origin);
          expect(await field.inputValue()).toBe(draft);
          expect(await photo.count()).toBe(1);
          expect(errors).toEqual([]);
        }),
    );

    it("returns to the phone menu button after closing both settings levels", () =>
      run(ui.IPHONE, async (page, errors) => {
        const drawer = byBtn(page, "Menu", true);
        const field = composerOf(page);
        await field.fill("Retour sur écran étroit");
        await drawer.press("Enter");
        const trigger = byBtn(page.getByRole("complementary", { name: "Menu" }), "Réglages", true);
        await trigger.press("Enter");
        const nav = ui.byNav(page, "Réglages");
        const section = byBtn(nav, /^Notifications/);
        await section.press("Enter");
        await page.waitForURL(/\/reglages\/notifications/);
        await page.keyboard.press("Escape");
        await poll(() => section.evaluate((el) => document.activeElement === el)).toBe(true);
        await page.keyboard.press("Escape");
        await gone(nav);
        await poll(() => drawer.evaluate((el) => document.activeElement === el)).toBe(true);
        expect(await field.inputValue()).toBe("Retour sur écran étroit");
        expect(errors).toEqual([]);
      }));

    it("supports direct navigation to /reglages/appearance", () =>
      run({ raw: true }, async (page, errors) => {
        const requested: string[] = [];
        page.on("request", (req) => requested.push(req.url()));
        await page.goto(new URL("/reglages/appearance", env.url).href + new URL(env.url).hash);
        await byHeading(page, "Apparence").waitFor();
        expect(requested.some(isSettingsChunk)).toBe(true);
        expect(errors).toEqual([]);
      }));
  });

  describe("la fenêtre du bureau cachée", () => {
    interface Probe {
      tell(visible: boolean): void;
      draws(): number;
    }
    const probe = (page: Page) => ({
      tell: (v: boolean) =>
        page.evaluate((vis) => (window as unknown as { probe: Probe }).probe.tell(vis), v),
      draws: () => page.evaluate(() => (window as unknown as { probe: Probe }).probe.draws()),
      async drawsDuring(ms: number) {
        const before = await this.draws();
        await page.waitForTimeout(ms);
        return (await this.draws()) - before;
      },
      hiddenClass: () =>
        page.evaluate(() => document.documentElement.classList.contains("page-hidden")),
    });
    const withMascots = (
      hidden: boolean,
      fn: (page: Page, seen: ReturnType<typeof probe>) => Promise<void>,
    ) =>
      run({ raw: true }, async (page) => {
        await page.addInitScript((startHidden: boolean) => {
          const listeners = new Set<(visible: boolean) => void>();
          let last: boolean | undefined = startHidden ? false : undefined;
          let draws = 0;
          const clear = CanvasRenderingContext2D.prototype.clearRect;
          CanvasRenderingContext2D.prototype.clearRect = function (...area) {
            if ((this.canvas.getRootNode() as ShadowRoot).host?.localName === "moon-mascot")
              draws++;
            return clear.apply(this, area);
          };
          Object.assign(window, {
            probe: {
              tell(visible: boolean) {
                last = visible;
                for (const l of listeners) l(visible);
              },
              draws: () => draws,
            },
            moonDesktop: {
              notify() {},
              close() {},
              onOpen() {},
              onVisible(l: (visible: boolean) => void) {
                listeners.add(l);
                if (last !== undefined) l(last);
                return () => void listeners.delete(l);
              },
            },
          });
        }, hidden);
        await page.goto(new URL("/reglages/mascots", env.url).href + new URL(env.url).hash);
        await page.locator("moon-mascot").first().waitFor();
        await fn(page, probe(page));
      });

    it("arrête les lunes et les animations, puis les relance quand elle revient", () =>
      withMascots(false, async (page, seen) => {
        await poll(() => seen.draws()).toBeGreaterThan(5);
        expect(await seen.hiddenClass()).toBe(false);
        await seen.tell(false);
        await poll(() => seen.hiddenClass()).toBe(true);
        await page.waitForTimeout(150);
        expect(await seen.drawsDuring(500)).toBe(0);
        const beforeResume = await seen.draws();
        await seen.tell(true);
        await poll(() => seen.hiddenClass()).toBe(false);
        await poll(async () => (await seen.draws()) - beforeResume).toBeGreaterThan(10);
      }));

    it("le sait aussi quand elle était cachée avant que la page ne le demande", () =>
      withMascots(true, async (page, seen) => {
        await poll(() => seen.hiddenClass()).toBe(true);
        await page.waitForTimeout(200);
        expect(await seen.drawsDuring(500)).toBe(0);
        await seen.tell(true);
        await poll(() => seen.hiddenClass()).toBe(false);
        await poll(() => seen.draws()).toBeGreaterThan(5);
      }));
  });

  describe("la lune qui suit le pointeur", () => {
    const mascotJs = `${stripTypeScriptTypes(readFileSync(mascotSource, "utf8"))}\ndefineMoonMascot();`;
    const lefts = (page: Page) =>
      page.evaluate(() => (window as unknown as { lefts: number[] }).lefts);
    const withMoon = (fn: (page: Page) => Promise<void>) =>
      run({ raw: true, viewport: { width: 900, height: 600 } }, async (page) => {
        await page.setContent(
          `<body style="margin:0"><div id="box" style="width:160px;height:160px"><moon-mascot shape="full" color="ice" expression="idle" style="display:block;width:160px;height:160px"></moon-mascot></div></body>`,
        );
        await page.addScriptTag({ type: "module", content: mascotJs });
        await page.waitForFunction(() => !!customElements.get("moon-mascot"));
        await page.mouse.move(400, 80);
        await page.mouse.move(420, 80);
        await page.waitForTimeout(250);
        await page.evaluate(() => {
          const el = document.querySelector("moon-mascot")!;
          const real = el.getBoundingClientRect.bind(el);
          const seen = window as unknown as { lefts: number[] };
          seen.lefts = [];
          el.getBoundingClientRect = () => {
            const b = real();
            seen.lefts.push(b.left);
            return b;
          };
        });
        await fn(page);
      });

    it("retrouve sa place quand elle bouge sans défilement ni redimensionnement", () =>
      withMoon(async (page) => {
        await page.evaluate(() => (document.getElementById("box")!.style.marginLeft = "600px"));
        await poll(async () => (await lefts(page)).at(-1)).toBe(600);
      }));

    it("ne relit pas sa place à chaque image", () =>
      withMoon(async (page) => {
        await page.waitForTimeout(1_000);
        const count = (await lefts(page)).length;
        expect(count).toBeGreaterThan(0);
        expect(count).toBeLessThanOrEqual(8);
      }));
  });

  describe("fenêtres et menus (iPad, ordinateur)", () => {
    const focused = (page: Page) =>
      page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");

    it("keeps the keyboard in the icon search while the menu shrinks", () =>
      run(undefined, async (page) => {
        await byBtn(page, "Nouveau projet").first().click();
        await byBtn(page, "Icône et couleur").click();
        const search = page.getByLabel("Chercher une icône");
        await search.click();
        await search.pressSequentially("chat", { delay: 60 });
        await page.waitForTimeout(100);
        expect(await focused(page)).toBe("Chercher une icône");
        expect(await search.inputValue()).toBe("chat");
      }));

    it("keeps a name typed first when the folder or the source changes", () =>
      run(undefined, async (page) => {
        await byBtn(page, "Nouveau projet").first().click();
        const name = page.getByLabel("Nom du projet");
        await name.fill("Mon atelier");
        await byBtn(page, "Autre dossier").click();
        expect(await name.inputValue()).toBe("Mon atelier");
        await page.getByLabel("Dossier", { exact: true }).fill(atelierRepo);
        await byRadio(page, "GitHub").click();
        await byRadio(page, "Sur le PC").click();
        expect(await name.inputValue()).toBe("Mon atelier");
      }));

    it("keeps the lock's pad centred in its window", () =>
      run(undefined, async (page) => {
        await addProject(page, atelierRepo, false);
        await byBtn(page, /^Projet /).click();
        await byItem(page, "Verrouiller par code").click();
        const sheet = byDlg(page, "Choisis ton code");
        await sheet.waitFor();
        await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
        const [box, pad, title] = [
          (await sheet.boundingBox())!,
          (await sheet.locator(".kp").boundingBox())!,
          (await sheet.locator("h3").boundingBox())!,
        ];
        const mid = box.x + box.width / 2;
        expect(Math.abs(pad.x + pad.width / 2 - mid)).toBeLessThan(3);
        expect(Math.abs(title.x + title.width / 2 - mid)).toBeLessThan(3);
      }));

    const withReview = (
      fn: (
        page: Page,
        dialog: ReturnType<Page["getByRole"]>,
        pill: ReturnType<Page["getByRole"]>,
        menu: ReturnType<Page["locator"]>,
      ) => Promise<void>,
    ) =>
      run(undefined, async (page) => {
        await addProject(page, atelierRepo);
        await say(page, "/revue 42");
        const dialog = byDlg(page, "Relire une PR");
        await dialog.waitFor();
        await dialog.evaluate(async (el) => {
          for (let i = 0; i < 6; i++) {
            const running = el.getAnimations().filter((a) => a.playState === "running");
            if (!running.length) break;
            await Promise.allSettled(running.map((a) => a.finished));
          }
        });
        await fn(
          page,
          dialog,
          byBtn(dialog, /^Relecteur Anthropic : /),
          page.locator('.ddm[aria-label="Relecteur Anthropic"]'),
        );
      });

    it("closes only the menu on a click on the window's veil", () =>
      withReview(async (page, dialog, pill, menu) => {
        await pill.click();
        await menu.waitFor();
        await poll(() => pill.getAttribute("aria-expanded")).toBe("true");
        const veil = (await page.locator(".sscrim.on").boundingBox())!;
        await page.mouse.click(veil.x + 12, veil.y + 12);
        await menu.waitFor({ state: "detached" });
        await page.waitForTimeout(250);
        expect(await dialog.getAttribute("inert")).toBeNull();
        expect(await pill.isVisible()).toBe(true);
      }));

    it("opens again on the next click after a press let go beside its button", () =>
      withReview(async (page, _dialog, pill, menu) => {
        await pill.click();
        await menu.waitFor();
        await poll(() => pill.getAttribute("aria-expanded")).toBe("true");
        const b = (await pill.boundingBox())!;
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        await page.mouse.down();
        await page.mouse.move(b.x + b.width / 2, b.y - 60);
        await page.mouse.up();
        await menu.waitFor({ state: "detached" });
        await pill.click();
        await menu.waitFor({ timeout: 2000 });
      }));

    it("leaves no « Projet » menu behind once a project is picked from the « + »", () =>
      run(undefined, async (page) => {
        await addProject(page, atelierRepo);
        await composerOf(page).click();
        await byBtn(page, "Ajouter", true).click();
        await byItem(page, /^Projet/).click();
        const where = ui.whereChoices(page);
        await where.waitFor();
        await where
          .getByText(/^Hors projet/)
          .first()
          .click();
        expect(await where.count()).toBe(0);
      }));
  });

  describe("tirer la liste vers le bas (iPad)", () => {
    type TouchKind = "touchStart" | "touchMove" | "touchEnd" | "touchCancel";
    type Send = (t: TouchKind, dy?: number, dx?: number) => Promise<unknown>;
    const withTouch = (
      fn: (page: Page, send: Send, stillClosed: () => Promise<boolean>) => Promise<void>,
    ) =>
      ui.withPage(
        env,
        { viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true },
        async (page, _err, context) => {
          await page.locator(".dtop .srch").waitFor();
          const cdp = await context.newCDPSession(page);
          const at = (await page.locator(".dscroll").boundingBox())!;
          const [x, y] = [at.x + at.width / 2, at.y + 30];
          const send: Send = (type, dy = 0, dx = 0) =>
            cdp.send("Input.dispatchTouchEvent", {
              type,
              touchPoints:
                type === "touchEnd" || type === "touchCancel" ? [] : [{ x: x + dx, y: y + dy }],
            });
          await fn(page, send, async () => {
            await page.waitForTimeout(250);
            return (await page.locator(".dtop .srch").count()) > 0;
          });
        },
      );
    const down = async (send: Send, to: number) => {
      await send("touchStart");
      for (let dy = 20; dy <= to; dy += 20) await send("touchMove", dy);
    };

    it("opens the search when let go far enough", () =>
      withTouch(async (page, send) => {
        await down(send, 200);
        await send("touchEnd");
        await gone(page.locator(".dtop .srch"));
      }));

    it.each<[string, (send: Send) => Promise<void>, boolean]>([
      [
        "pulled back up before letting go",
        async (s) => {
          await down(s, 200);
          for (let dy = 180; dy >= -20; dy -= 20) await s("touchMove", dy);
          await s("touchEnd");
        },
        true,
      ],
      [
        "pulled back above its start in one move",
        async (s) => {
          await down(s, 200);
          await s("touchMove", -10);
          await s("touchEnd");
        },
        false,
      ],
      [
        "the touch is cancelled",
        async (s) => {
          await down(s, 200);
          await s("touchCancel");
        },
        false,
      ],
      [
        "a sideways swipe",
        async (s) => {
          await s("touchStart");
          for (let i = 1; i <= 10; i++) await s("touchMove", i * 16, i * -40);
          await s("touchEnd");
        },
        false,
      ],
    ])("does not open it when %s", (_label, gesture, checkUnarmed) =>
      withTouch(async (page, send, stillClosed) => {
        await gesture(send);
        expect(await stillClosed()).toBe(true);
        if (checkUnarmed) expect(await page.locator(".srch.armed").count()).toBe(0);
      }),
    );
  });

  describe("a project's page split between its coordinator and a thread", () => {
    const TITLE = "Améliorer le design des réglages";
    let seeding: Promise<string> | undefined;
    const seeded = () =>
      (seeding ??= ui.withPage(env, { viewport: { width: 1440, height: 900 } }, async (page) => {
        const project = path.join(env.dir, "split-projet");
        writeFiles(project, { "src/app.ts": "export const answer = 41;\n" });
        await addProject(page, project, false);
        const at = new URL(page.url()).pathname;
        await startCoordinator(page);
        await say(page, "/consignes");
        await page.getByText("Quand tu parles d'un fil").first().waitFor();
        await page.getByText("Autoriser", { exact: true }).first().click();
        await page.getByText("C'est fait, la réponse vaut 42.").waitFor();
        await say(page, `/confie ${TITLE}`);
        await page.getByText("S'il a des questions, il les posera dans le fil.").waitFor();
        return at;
      }));
    const box = async (page: Page, selector: string) => {
      const found = await page.locator(selector).first().boundingBox();
      if (!found) throw new Error(`${selector} n'est pas à l'écran.`);
      return found;
    };

    it.each([
      ["light", 1440, 900],
      ["dark", 1440, 900],
      ["light", 2560, 1388],
    ] as const)(
      "reads as one page (%s, %i px)",
      (scheme, width, height) =>
        run(
          { viewport: { width, height }, colorScheme: scheme, deviceScaleFactor: shots ? 2 : 1 },
          async (page) => {
            await page.locator(".scr").waitFor();
            await page.goto(new URL(await seeded(), env.url).href);
            await page.getByText("S'il a des questions, il les posera dans le fil.").waitFor();
            const link = page.locator(".md a.thlink", { hasText: TITLE }).first();
            await link.click();
            const pane = page.getByRole("complementary", { name: "Fils du projet" });
            await pane.getByText(`Corrige : ${TITLE}`).first().waitFor();
            const allow = byBtn(page, "Autoriser pour ce fil").filter({ visible: true });
            const done = pane.getByText("C'est fait").first();
            for (const end = Date.now() + 20_000; !(await done.isVisible());) {
              if (Date.now() > end) throw new Error("Le fil n'a pas fini en 20 s.");
              if (await allow.count())
                await allow
                  .first()
                  .click({ timeout: 2_000 })
                  .catch(() => {});
              await page.waitForTimeout(80);
            }
            const hide = byBtn(page, "Masquer cet avertissement").filter({ visible: true });
            for (let n = 0; n < 4 && (await hide.count()); n++) await hide.first().click();
            const rpan = page.locator(".rpan");
            await rpan.evaluate((el) =>
              Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
            );
            await page.locator(".main > .view").evaluate((v) => {
              v.scrollTo(0, v.scrollHeight);
              return new Promise<void>((r) =>
                requestAnimationFrame(() => requestAnimationFrame(() => r())),
              );
            });
            await page.mouse.move(700, 450);
            await ui.shot(page, `ecran-partage-${scheme}-${width}`, 600);
            const look = await link.evaluate((a) => {
              const [own, text] = [getComputedStyle(a), getComputedStyle(a.closest("p")!)];
              return {
                color: own.color,
                textColor: text.color,
                background: own.backgroundColor,
                cursor: own.cursor,
              };
            });
            expect.soft(look.color).not.toBe(look.textColor);
            expect.soft(look.background).not.toBe("rgba(0, 0, 0, 0)");
            expect.soft(look.cursor).toBe("pointer");
            const backgrounds = await page.evaluate(() => ({
              left: getComputedStyle(document.querySelector(".main")!).backgroundColor,
              right: getComputedStyle(document.querySelector(".rpan")!).backgroundColor,
            }));
            expect.soft(backgrounds.right).toBe(backgrounds.left);
            const [left, right] = [
              await box(page, ".main > .bottom .cmp"),
              await box(page, ".rpan .pbt .cmp"),
            ];
            expect.soft(Math.abs(left.height - right.height)).toBeLessThanOrEqual(1);
            expect
              .soft(Math.abs(left.y + left.height - (right.y + right.height)))
              .toBeLessThanOrEqual(1);
            const line = (await page.locator(".main > .view .md").last().boundingBox())!;
            const fade = await box(page, ".main > .bfade");
            expect.soft(line.y + line.height).toBeLessThanOrEqual(fade.y + 1);
            const columns = await page.evaluate(() => {
              const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect();
              const inner = (s: string) => {
                const el = document.querySelector(s)!;
                const [r, css] = [el.getBoundingClientRect(), getComputedStyle(el)];
                return {
                  left: r.left + parseFloat(css.paddingLeft),
                  right: r.right - parseFloat(css.paddingRight),
                };
              };
              const [main, panel] = [rect(".main"), rect(".rpan")];
              const sides = (col: { left: number; right: number }, from: number, to: number) => ({
                before: col.left - from,
                after: to - col.right,
                width: col.right - col.left,
              });
              return {
                leftText: sides(inner(".main > .view"), main.left, panel.left),
                leftComposer: sides(rect(".main > .bottom .cmp"), main.left, panel.left),
                rightText: sides(inner(".rpan .pin > .view"), panel.left, panel.right),
                rightComposer: sides(rect(".rpan .pbt .cmp"), panel.left, panel.right),
              };
            });
            for (const [name, side] of Object.entries(columns)) {
              expect.soft(Math.abs(side.before - side.after), name).toBeLessThanOrEqual(2);
              expect.soft(side.width, name).toBeLessThanOrEqual(780);
            }
          },
        ),
      90_000,
    );
  });
});
