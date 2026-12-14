// A newer version in the built app, against a real server started as the desktop app starts it.
import { type ChildProcess, fork } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Browser, BrowserContext, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composerOf, connectBrowser, E2E_ROOT, freePort } from "./harness.ts";
import * as ui from "./ui.ts";
import { png } from "./png.ts";

const { addProject, byBtn, byDlg, DESK, directThread, gone, IPHONE, pickAgent, poll, say } = ui;
const NOTES = [
  { title: "Fenêtre de mise à jour repensée", number: 197 },
  { title: "Annonce dans la capsule", number: 197 },
  { title: "Une note sans numéro" },
];
const NEWER = { version: "0.1.16", size: 88_080_384, notes: NOTES };

class Shell {
  version = "0.1.15";
  update: Record<string, unknown> = { state: "none" };
  url: Promise<string> = Promise.resolve("");
  installs = 0;
  settings: Record<string, unknown> = {};
  readonly saves: unknown[] = [];
  private child: ChildProcess | undefined;

  constructor(
    private readonly port: number,
    private readonly dataDir: string,
    private readonly home: string,
  ) {}

  start(): Promise<string> {
    const child = fork(
      "apps/server/src/bin.ts",
      ["--demo", "--port", String(this.port), "--data-dir", this.dataDir],
      {
        cwd: E2E_ROOT,
        env: {
          ...process.env,
          HOME: this.home,
          USERPROFILE: this.home,
          MOONAGENTIC_DEMO_STEP_MS: "0",
          MOONAGENTIC_DEMO_IMAGE_MS: "0",
        },
        execArgv: [],
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      },
    );
    this.child = child;
    child.on("message", (message) => {
      const asked = (message as { moon?: unknown } | null)?.moon;
      if (asked === "hello" || asked === "check") this.report();
      if (asked === "settings") this.saves.push(message);
      if (asked === "install") void this.replace().catch(() => undefined);
    });
    this.url = new Promise<string>((resolve, reject) => {
      let out = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        out += chunk.toString();
        const found = /http:\/\/\S+#token=\S+/.exec(out);
        if (found) resolve(found[0]);
      });
      child.stderr?.on("data", (chunk: Buffer) => process.stderr.write(chunk));
      child.once("exit", (code) => reject(new Error(`Le serveur s'est arrêté (code ${code}).`)));
    });
    this.url.catch(() => undefined);
    return this.url;
  }
  say(update: Record<string, unknown>): void {
    this.update = { ...update, checkedAt: Date.now() };
    this.report();
  }
  private report(): void {
    if (!this.child?.connected) return;
    this.child.send({
      moon: "desktop",
      desktop: {
        platform: "win32",
        version: this.version,
        packaged: true,
        ...this.settings,
        update: this.update,
      },
    });
  }
  private async replace(): Promise<void> {
    this.installs++;
    await this.stop();
    this.version = String(this.update.version);
    this.update = { state: "none", checkedAt: Date.now() };
    await this.start();
  }
  async stop(): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    if (child.connected) child.disconnect();
    else child.kill("SIGTERM");
    await exited;
  }
}

let shell: Shell;
let browser: Browser;
let url: string;
let dir: string;
let repo: string;

beforeAll(async () => {
  if (!existsSync(path.join(E2E_ROOT, "apps/web/dist/index.html")))
    throw new Error("Lance d'abord « pnpm build » : ce test utilise l'app construite.");
  dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-update-e2e-"));
  repo = path.join(dir, "atelier");
  const home = path.join(dir, "home");
  for (const d of [repo, home]) mkdirSync(d);
  shell = new Shell(await freePort(), path.join(dir, "data"), home);
  url = await shell.start();
  browser = await connectBrowser();
});
afterAll(async () => {
  await browser?.close();
  await shell?.stop();
  if (dir) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Windows may briefly keep a handle on a temp directory after process shutdown.
    }
  }
});

const capsule = (page: Page) => byBtn(page, /^Mise à jour : /);
const shot = (page: Page, name: string) => ui.shot(page, `app-update-${name}`);
const settled = (page: Page) =>
  page.locator(".sheet.upw").evaluate(async (el) => {
    for (let i = 0; i < 8; i++) {
      const running = el.getAnimations().filter((a) => a.playState === "running");
      if (!running.length) break;
      await Promise.allSettled(running.map((a) => a.finished));
    }
  });

async function withDesk(
  fn: (page: Page, errors: Error[]) => Promise<void>,
  beforeGoto?: (page: Page) => Promise<unknown>,
) {
  const page = await browser.newPage(DESK);
  const errors: Error[] = [];
  page.on("pageerror", (err) => errors.push(err));
  try {
    if (beforeGoto) await beforeGoto(page);
    await page.goto(url);
    await fn(page, errors);
  } finally {
    await page.close();
  }
}

describe("a newer version of MoonAgentic", () => {
  it("reports an unsaved desktop change and keeps it visible until the host confirms the retry", () =>
    withDesk(async (page, errors) => {
      try {
        shell.settings = { preventSleep: false, temporarySettings: true };
        shell.say(shell.update);
        await page.setViewportSize({ width: 320, height: 780 });
        await page.goto(new URL("/reglages/general", url).href);
        const retry = byBtn(page, "Réessayer d’enregistrer", true);
        await retry.waitFor({ timeout: 6500 });
        const warning = page
          .getByRole("alert")
          .filter({ hasText: "Les changements ne dureront que cette session." });
        await warning.waitFor({ timeout: 5000 });
        expect(await page.locator(".it").filter({ has: warning }).textContent()).toContain(
          "Réglages temporaires",
        );
        expect(
          await retry.evaluate(
            (button) =>
              button.scrollWidth <= button.clientWidth + 1 &&
              button.getBoundingClientRect().right <= innerWidth + 1,
          ),
        ).toBe(true);
        expect(await ui.scrollWidth(page)).toBeLessThanOrEqual(320);
        await retry.scrollIntoViewIfNeeded();
        expect(
          await retry.evaluate(
            (button) =>
              button.getBoundingClientRect().top >=
              button.previousElementSibling!.getBoundingClientRect().bottom - 1,
          ),
        ).toBe(true);
        await ui.shot(page, "save-warning", 230);
        await retry.click();
        await poll(() => shell.saves.at(-1)).toEqual({ moon: "settings", retrySave: true });
        // Another device can change the setting after this one requested a retry.
        shell.settings = { preventSleep: true, temporarySettings: true };
        shell.say(shell.update);
        const toggle = ui.bySwitch(page, "Empêcher la veille", true);
        await poll(() => toggle.getAttribute("aria-checked")).toBe("true");
        expect(await warning.isVisible()).toBe(true);
        shell.settings = { preventSleep: true };
        shell.say(shell.update);
        await gone(retry);
        await gone(warning);
        expect(await toggle.getAttribute("aria-checked")).toBe("true");
        expect(errors).toEqual([]);
      } finally {
        shell.settings = {};
        shell.say(shell.update);
      }
    }));
  it("is announced by the capsule on the home page and on a project's page, once per device", () =>
    withDesk(async (page, errors) => {
      await composerOf(page).waitFor();
      expect(await capsule(page).count()).toBe(0);
      shell.say({ ...NEWER, state: "downloading", progress: 0.42 });
      await capsule(page).waitFor();
      expect(await capsule(page).getAttribute("aria-label")).toBe(
        "Mise à jour : Téléchargement, 42 %",
      );
      expect(await page.locator(".gcap.upc.ann").count()).toBe(0);
      shell.say({ ...NEWER, state: "ready" });
      await page.locator(".gcap.upc.ann").waitFor();
      expect(await capsule(page).getAttribute("aria-label")).toBe(
        "Mise à jour : Version 0.1.16, Prête",
      );
      await poll(() => capsule(page).locator(".ul").isVisible()).toBe(true);
      await shot(page, "accueil-annonce");
      await gone(page.locator(".gcap.upc.ann, .gcap.upc.fold"));
      await addProject(page, repo, false);
      await capsule(page).waitFor();
      await page.waitForTimeout(1800);
      expect(await page.locator(".gcap.upc.ann").count()).toBe(0);
      const projectUrl = page.url();
      const phone = await browser.newPage({ viewport: IPHONE.viewport });
      try {
        phone.on("pageerror", (err) => errors.push(err));
        await phone.goto(url);
        await composerOf(phone).waitFor();
        await phone.evaluate(() => localStorage.removeItem("moonagentic.update.announced"));
        await phone.goto(projectUrl);
        await phone.locator(".tru .gcap.upc.solo.ann").waitFor();
        await poll(() => capsule(phone).locator(".ul").isVisible()).toBe(true);
        await shot(phone, "projet-annonce");
        const box = await phone.locator(".gcap.upc.ann").boundingBox();
        expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
        await gone(phone.locator(".gcap.upc.ann, .gcap.upc.fold"));
        expect(errors).toEqual([]);
      } finally {
        await phone.close();
      }
    }));

  it("opens its card from the capsule, installs, and says what came once the app is back", () =>
    withDesk(async (page, errors) => {
      await capsule(page).click();
      const card = byDlg(page, "Mise à jour 0.1.16");
      await card.waitFor();
      await card.getByText("Fenêtre de mise à jour repensée").waitFor();
      await card.getByText("#197").first().waitFor();
      await card.getByText("actuelle 0.1.15").waitFor();
      await card.getByText("Avant le redémarrage").waitFor();
      await card.getByText(/Brouillons enregistrés ici/).waitFor();
      await card.getByText("Choisir un créneau").click();
      const scheduled = card.getByLabel("Début du créneau");
      const time = new Date(Date.now() + 3600_000);
      const local = new Date(time.getTime() - time.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
      await scheduled.fill(local);
      await byBtn(card, /Installer à cette heure/).click();
      await card.getByText(/Créneau local/).waitFor();
      expect(shell.installs).toBe(0);
      await byBtn(card, "Annuler", true).click();
      await card.getByText(/Demande annulée/).waitFor();
      await shot(page, "carte-prete");
      await byBtn(card, "Plus tard").click();
      await poll(() => card.isVisible()).toBe(false);
      expect(shell.installs).toBe(0);
      await capsule(page).click();
      await byBtn(card, "Installer", true).click();
      const steps = byDlg(page, "Installation de MoonAgentic 0.1.16");
      await steps.waitFor();
      await steps.getByText("Redémarrage et reconnexion").waitFor();
      expect(await byBtn(steps, "Fermer").count()).toBe(0);
      await poll(() => shell.installs).toBe(1);
      const done = byDlg(page, "MoonAgentic 0.1.16 installée");
      await done.waitFor({ timeout: 30_000 });
      await done.getByText("Mise à jour installée").waitFor();
      await done.getByText(/Version 0.1.16 confirmée après 0.1.15/).waitFor();
      await done.getByText("était 0.1.15").waitFor();
      await done.getByText("Une note sans numéro").waitFor();
      await shot(page, "installee");
      await byBtn(done, "Continuer").click();
      await poll(() => done.isVisible()).toBe(false);
      expect(await capsule(page).count()).toBe(0);
      await page.reload();
      await composerOf(page).waitFor();
      await page.waitForTimeout(500);
      expect(await page.getByText("Mise à jour installée").count()).toBe(0);
      expect(errors).toEqual([]);
    }));
});

describe("the update's capsule and card, once reviewed", () => {
  const LATER = { ...NEWER, version: "0.1.17" };
  const ANNOUNCED = "moonagentic.update.announced";
  const told = (page: Page, version = LATER.version) =>
    page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), [ANNOUNCED, version]);

  async function pullDown(context: BrowserContext, page: Page, handle: Locator, linger = false) {
    const cdp = await context.newCDPSession(page);
    // CDP dispatches at screen coordinates, with no actionability check. Take
    // them *after* the session opens, once the handle can actually be hit.
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await handle.tap({ trial: true });
    const at = (await handle.boundingBox())!;
    const finger = (type: "touchStart" | "touchMove" | "touchEnd", dy = 0) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints:
          type === "touchEnd" ? [] : [{ x: at.x + at.width / 2, y: at.y + at.height / 2 + dy }],
      });
    await finger("touchStart");
    for (let dy = 20; dy <= 220; dy += 20) await finger("touchMove", dy);
    if (linger) {
      await page.waitForTimeout(150);
      await finger("touchMove", 220);
      await page.waitForTimeout(50);
      await finger("touchMove", 220);
    }
    await finger("touchEnd");
  }

  async function withPhoneCard(
    opts: { reducedMotion?: "reduce" },
    fn: (context: BrowserContext, page: Page, card: Locator) => Promise<void>,
  ) {
    shell.say({ ...LATER, state: "ready" });
    const context = await browser.newContext({ ...IPHONE, ...opts });
    try {
      const page = await context.newPage();
      await told(page);
      await page.goto(url);
      await capsule(page).tap();
      const card = byDlg(page, "Mise à jour 0.1.17");
      await page.locator(".sheet.upw.on").waitFor();
      await fn(context, page, card);
    } finally {
      await context.close();
    }
  }

  it("does not draw the capsule again for each word an agent writes", () => {
    shell.say({ ...LATER, state: "ready" });
    return withDesk(
      async (page) => {
        await directThread(page);
        await pickAgent(page);
        await say(page, "/flux");
        await page.waitForURL(/\/t\//);
        await capsule(page).waitFor();
        const reads = () =>
          page.evaluate(() => (window as unknown as { counted: { reads: number } }).counted.reads);
        const before = await reads();
        await poll(() => page.locator(".md h2").count(), { timeout: 30_000 }).toBe(12);
        await gone(page.locator(".working"), 30_000);
        expect((await reads()) - before).toBeLessThanOrEqual(2);
      },
      async (page) => {
        await told(page);
        await page.addInitScript((key) => {
          const counted = { reads: 0 };
          (window as unknown as { counted: typeof counted }).counted = counted;
          const read = Storage.prototype.getItem;
          Storage.prototype.getItem = function (name: string) {
            if (name === key) counted.reads += 1;
            return read.call(this, name);
          };
        }, ANNOUNCED);
      },
    );
  });

  it("announces as soon as the small moon has risen, not half a second after", () =>
    withDesk(
      async (page) => {
        await page.locator(".gcap.upc.ann").waitFor();
        const readSeen = () =>
          page.evaluate(
            () =>
              (window as unknown as { seen: { shown: number; risen: number; announced: number } })
                .seen,
          );
        await poll(async () => (await readSeen()).announced).toBeGreaterThan(0);
        const seen = await readSeen();
        expect(seen.risen - seen.shown).toBeGreaterThan(1200);
        expect(seen.announced - seen.risen).toBeLessThan(450);
      },
      (page) =>
        page.addInitScript(() => {
          const seen = { shown: 0, risen: 0, announced: 0 };
          (window as unknown as { seen: typeof seen }).seen = seen;
          new MutationObserver(() => {
            const now = performance.now();
            const button = document.querySelector(".useg");
            if (button && !seen.shown) seen.shown = now;
            if (seen.shown && !seen.risen && button && !button.classList.contains("rise"))
              seen.risen = now;
            if (!seen.announced && document.querySelector(".gcap.upc.ann")) seen.announced = now;
          }).observe(document, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ["class"],
          });
        }),
    ));

  it("opens in the middle from the settings, and from the capsule when pressed there", () =>
    withDesk(
      async (page) => {
        await capsule(page).click();
        const card = byDlg(page, "Mise à jour 0.1.17");
        await card.waitFor();
        expect(await card.getAttribute("data-from")).toBe("cap");
        await byBtn(card, "Fermer").click();
        await gone(card);
        await byBtn(page, "Réglages").click();
        await page.locator(".sver .upbg").click();
        await card.waitFor();
        expect(await card.getAttribute("data-from")).toBeNull();
      },
      (page) => told(page),
    ));

  it("leaves no height written on the card when it is closed while it changes height", () =>
    withDesk(
      async (page) => {
        shell.say({
          ...LATER,
          state: "ready",
          notes: [...NOTES, ...Array.from({ length: 6 }, (_, i) => ({ title: `Note ${i + 4}` }))],
        });
        await capsule(page).click();
        const card = byDlg(page, "Mise à jour 0.1.17");
        await byBtn(card, /de plus/).waitFor();
        await settled(page);
        await byBtn(card, /de plus/).click();
        await page.waitForTimeout(80);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(120);
        const heightOf = () =>
          page.evaluate(
            () => document.querySelector<HTMLElement>(".sheet.upw")?.style.height ?? "absent",
          );
        const during = await heightOf();
        await capsule(page).click();
        await poll(heightOf).toBe("");
        expect(during !== "").toBe(true);
      },
      (page) => told(page),
    ));

  it("withdraws an interruption confirmation when the set of active jobs changes", async () => {
    shell.say({ ...LATER, state: "ready" });
    let job: (id: string, status: "idle" | "running") => void = () => {
      throw new Error("offline");
    };
    const installs: string[] = [];
    await withDesk(
      async (page, errors) => {
        await capsule(page).click();
        const card = byDlg(page, "Mise à jour 0.1.17");
        job("work-1", "running");
        const now = byBtn(card, "Maintenant", true);
        const approve = byBtn(card, "Confirmer l’arrêt", true);
        await now.click();
        await approve.waitFor();
        job("work-2", "running");
        await card.getByText(/Travaux actifs · 2/).waitFor();
        await now.waitFor({ timeout: 3000 });
        await now.click();
        await approve.waitFor();
        job("work-1", "idle");
        job("work-3", "running");
        await now.waitFor({ timeout: 3000 });
        expect(installs).toEqual([]);
        await now.click();
        await approve.click();
        await poll(() => installs).toEqual(["0.1.17"]);
        expect(errors).toEqual([]);
      },
      async (page) => {
        await told(page);
        await page.routeWebSocket(/\/ws\b/, (socket) => {
          const host = socket.connectToServer();
          job = (id, status) =>
            socket.send(
              JSON.stringify({
                type: "thread",
                thread: {
                  id,
                  projectId: "active",
                  agentId: "demo",
                  title: "Test",
                  permissionMode: "supervised",
                  status,
                  createdAt: 100,
                  updatedAt: 101,
                },
              }),
            );
          socket.onMessage((data) => {
            const m = JSON.parse(String(data));
            if (m.type === "app.install") installs.push(m.version);
            else host.send(data);
          });
        });
      },
    );
  });

  it("warns before restarting with an unsent first message and stops warning when it is cleared", () => {
    shell.say({ ...LATER, state: "ready" });
    return withDesk(
      async (page, errors) => {
        const field = composerOf(page);
        const text = "texte privé hors fil · ne pas envoyer";
        await field.fill(text);
        await capsule(page).click();
        const card = byDlg(page, "Mise à jour 0.1.17");
        const warning = card
          .getByRole("alert")
          .filter({ hasText: "Brouillons avec du contenu non enregistré sur cet écran · 1" });
        await card.getByText("Avant le redémarrage").waitFor();
        await poll(() => warning.count(), { timeout: 3000 }).toBe(1);
        expect(await card.innerText()).not.toContain(text);
        expect(
          await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
        ).not.toContain(text);
        await byBtn(card, "Plus tard").click();
        await gone(card);
        expect(await field.inputValue()).toBe(text);
        await field.fill("");
        await capsule(page).click();
        await card.getByText("Avant le redémarrage").waitFor();
        expect(await warning.count()).toBe(0);
        await byBtn(card, "Plus tard").click();
        await gone(card);
        await page.getByLabel("Choisir des images ou des vidéos").setInputFiles({
          name: "personnel.png",
          mimeType: "image/png",
          buffer: png(45, 34, [6, 8, 7]),
        });
        await page.locator(".cmp .att").waitFor();
        await capsule(page).click();
        await warning.waitFor({ timeout: 4000 });
        expect(await card.innerText()).not.toContain("personnel.png");
        expect(errors).toEqual([]);
      },
      (page) => told(page),
    );
  });

  it("refreshes the pre-install inventory when drafts change in another tab without displaying their content", () =>
    withPhoneCard({ reducedMotion: "reduce" }, async (context, page, card) => {
      const other = await context.newPage();
      await other.goto(url);
      await composerOf(other).waitFor();
      await page.bringToFront();
      const tally = (n: number) => card.getByText("Brouillons enregistrés ici · " + n);
      await tally(0).waitFor();
      await settled(page);
      await other.evaluate(() =>
        localStorage.setItem(
          "moonagentic.drafts",
          JSON.stringify({
            one: { text: "perso-non-transmis", at: Date.now() },
            two: { text: "confidentiel", at: Date.now() },
          }),
        ),
      );
      await tally(2).waitFor({ timeout: 3000 });
      expect(await card.innerText()).not.toMatch(/perso-non-transmis|confidentiel/);
      await other.evaluate(() => localStorage.removeItem("moonagentic.drafts"));
      await tally(0).waitFor({ timeout: 3000 });
    }));

  it("reopens at once after a brisk pull-down on a phone with reduced motion", () =>
    withPhoneCard({ reducedMotion: "reduce" }, async (context, page, card) => {
      const grabY = async () => (await card.locator(".grab").boundingBox())?.y ?? 999;
      await poll(grabY).toBeLessThan(700);
      await pullDown(context, page, card.locator(".grab"));
      await gone(card);
      await capsule(page).tap();
      await card.waitFor({ timeout: 5_000 });
    }));

  it("is pulled down by its handle on a phone, and has no handle while it installs", () =>
    withPhoneCard({}, async (context, page, card) => {
      await settled(page);
      const handle = card.locator(".grab");
      expect(await handle.isVisible()).toBe(true);
      await pullDown(context, page, handle, true);
      await gone(card);
      await capsule(page).tap();
      await byBtn(card, "Installer", true).tap();
      const steps = byDlg(page, "Installation de MoonAgentic 0.1.17");
      await steps.waitFor();
      expect(await steps.locator(".grab").count()).toBe(0);
      const reconnecting = page.locator(".offp:not(.unsaved)");
      await reconnecting.waitFor({ state: "attached" });
      expect(await reconnecting.isVisible()).toBe(false);
      await byDlg(page, "MoonAgentic 0.1.17 installée").waitFor({ timeout: 30_000 });
    }));
});
