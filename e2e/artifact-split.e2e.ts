// A thread's artifact opened beside its conversation, in the built app against a real server:
// on a wide screen (computer, iPad across) it takes the left and the thread stays on the right
// to read and answer; on a phone or a roomy window it is a sheet; in a project's split page it
// goes over the coordinator or over the side panel; the page of every artifact keeps its sheet,
// now three quarters of the screen.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addProject, pickAgent } from "./ui.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

let server: ChildProcess;
let browser: Browser;
let url: string;
let dir: string;
let home: string;
let project: string;

beforeAll(async () => {
  if (!existsSync(path.join(root, "apps/web/dist/index.html"))) {
    throw new Error("Lance d'abord « pnpm build » : ce test utilise l'app construite.");
  }
  dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-artifact-split-e2e-"));
  home = path.join(dir, "home");
  mkdirSync(home);
  project = path.join(dir, "projet");
  mkdirSync(path.join(project, "src"), { recursive: true });
  writeFileSync(path.join(project, "src/app.ts"), "export const answer = 41;\n");
  server = spawn(
    process.execPath,
    ["apps/server/src/bin.ts", "--demo", "--port", "0", "--data-dir", path.join(dir, "data")],
    { cwd: root, env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: "pipe" },
  );
  url = await new Promise<string>((resolve, reject) => {
    let out = "";
    server.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString();
      const found = /http:\/\/\S+#token=\S+/.exec(out);
      if (found) resolve(found[0]);
    });
    server.stderr?.on("data", (chunk: Buffer) => process.stderr.write(chunk));
    server.once("exit", (code) => reject(new Error(`Le serveur s'est arrêté (code ${code}).`)));
  });
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once("exit", resolve));
    server.kill("SIGTERM");
    await exited;
  }
  if (dir) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Windows may briefly keep a handle on a temp directory after process shutdown.
    }
  }
});

const COMPUTER = { width: 1280, height: 820 };
const IPAD = { width: 1180, height: 820 };
const PHONE = { width: 390, height: 844 };
const ROOMY = { width: 700, height: 900 };

const MOCKUP = "Maquette de l'accueil";
const REPORT = "Audit d'architecture";
const PLAN = "Plan du projet";
const COORDINATOR_REPORT = "Rapport du coordinateur";

type Box = { x: number; y: number; width: number; height: number };
const box = async (target: Locator): Promise<Box> => {
  const found = await target.boundingBox();
  if (!found) throw new Error("Introuvable à l'écran.");
  return found;
};
const right = (b: Box) => b.x + b.width;
/** Whether two boxes share some area, give or take a pixel. */
const overlap = (a: Box, b: Box) =>
  a.x < right(b) - 1 && b.x < right(a) - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;

const composer = (page: Page) => page.getByRole("combobox", { name: "Message" }).last();
async function send(page: Page, text: string) {
  const field = composer(page);
  await expect.poll(() => field.isEnabled()).toBe(true);
  await field.fill(text);
  await page.keyboard.press("Enter");
}

/** A new window on the app, its token kept first as on any device already paired. */
async function visit(options: Parameters<Browser["newContext"]>[0], to?: string) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors: Error[] = [];
  page.on("pageerror", (err) => errors.push(err));
  await page.goto(url);
  await composer(page).waitFor();
  if (to) await page.goto(new URL(to, url).href);
  return { context, page, errors };
}

/** The pane of an artifact beside the thread, once it has slid in and the thread made room. */
async function splitBoxes(page: Page, title: string) {
  const region = page.getByRole("region", { name: `Artefact ${title}`, exact: true });
  await region.waitFor();
  const main = page.locator("#main");
  await expect
    .poll(async () => {
      const [side, thread] = await Promise.all([box(region), box(main)]);
      return Math.abs(side.x) <= 1 && Math.abs(thread.x - right(side)) <= 1;
    })
    .toBe(true);
  return { region, side: await box(region), thread: await box(main) };
}

/** Whether the screen's root carries a flag (`pm`, `sh`: a menu or a window open). */
const flagged = (page: Page, flag: string) =>
  page.locator("#scr").evaluate((el, name) => el.classList.contains(name), flag);
/** Whether the screen's root says an artifact is open beside or over the thread. */
const paned = (page: Page) =>
  page
    .locator("#scr")
    .evaluate((el) => el.classList.contains("artsp") || el.classList.contains("artov"));

/** The card of a thread that opens an artifact (the first of that name). */
const card = (page: Page, title: string) =>
  page.getByRole("button", { name: `Ouvrir l'artefact ${title}` }).first();

/** Whether the pane is open (not sliding away): a closed one is inert and clear. */
const isOpen = (region: Locator) => region.evaluate((el) => el.classList.contains("on"));

/** The pane's header: its title and small buttons, in a row above the page, within the pane. */
async function expectHeader(region: Locator, title: string) {
  await region.getByRole("heading", { name: title, level: 2 }).waitFor();
  const side = await box(region);
  const stage = await box(region.locator("iframe"));
  const controls = [
    region.getByRole("button", { name: "Recharger l'aperçu" }),
    region.getByRole("link", { name: "Ouvrir dans un nouvel onglet" }),
    region.getByRole("button", { name: "Fermer l'artefact" }),
    region.getByRole("button", { name: "Artefact précédent" }),
    region.getByRole("button", { name: "Artefact suivant" }),
    region.getByRole("button", { name: "Version" }),
  ];
  for (const control of controls) {
    const found = await box(control);
    expect(found.y).toBeGreaterThanOrEqual(side.y - 1);
    expect(found.y + found.height).toBeLessThanOrEqual(stage.y + 1);
    expect(found.x).toBeGreaterThanOrEqual(side.x - 1);
    expect(right(found)).toBeLessThanOrEqual(right(side) + 1);
  }
}

/** The agent has finished its turn: nothing to stop any more. */
const turnEnded = (page: Page) =>
  expect.poll(() => page.getByRole("button", { name: "Arrêter" }).count()).toBe(0);

/**
 * From a computer, once: a thread outside any project with three cards: a page, a report
 * file, then a second version of the page.
 */
let seeding: Promise<string> | undefined;
const seeded = () => (seeding ??= seed());
async function seed() {
  const page = await browser.newPage({ viewport: COMPUTER });
  await page.goto(url);
  await composer(page).waitFor();
  await pickAgent(page);
  await send(page, `/publie ${MOCKUP}`);
  await page.getByRole("button", { name: `Ouvrir l'artefact ${MOCKUP}` }).waitFor();
  // The id, once the agent has said it whole.
  let id: string | undefined;
  await expect
    .poll(async () => {
      const said = await page
        .locator(".md")
        .filter({ hasText: "artifact_id" })
        .last()
        .textContent();
      return (id = /"artifact_id": "([\w-]+)"/.exec(said ?? "")?.[1]);
    })
    .toBeTruthy();
  await turnEnded(page);
  const folder = path.join(home, "Projets", "Discussions");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    path.join(folder, "rapport.html"),
    `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Rapport</title></head><body><h1>${REPORT}</h1></body></html>`,
  );
  await send(page, `/publie ${REPORT} = rapport.html`);
  await page.getByRole("button", { name: `Ouvrir l'artefact ${REPORT}` }).waitFor();
  await turnEnded(page);
  await send(page, `/publie ${MOCKUP} # ${id}`);
  await page.getByText("Page HTML · version 2").waitFor();
  const thread = new URL(page.url()).pathname;
  await page.close();
  return thread;
}

/** From a computer, once: a project with a thread that published a page; its page's address. */
let seedingProject: Promise<string> | undefined;
const seededProject = () => (seedingProject ??= seedProject());
async function seedProject() {
  const page = await browser.newPage({ viewport: COMPUTER });
  await page.goto(url);
  await addProject(page, project, true);
  await pickAgent(page);
  await send(page, `/publie ${PLAN}`);
  await page.getByRole("button", { name: `Ouvrir l'artefact ${PLAN}` }).waitFor();
  await page.waitForURL((u) => u.pathname.startsWith("/t/"));
  await page.getByRole("button", { name: "projet", exact: true }).first().click();
  await page.waitForURL(/\/p\//);
  const projectPage = new URL(page.url()).pathname;
  await page.close();
  return projectPage;
}

describe("an artifact beside its thread, on a wide screen", () => {
  it("opens on the left of a computer, the thread on its right to answer", async () => {
    const { context, page, errors } = await visit({ viewport: COMPUTER }, await seeded());
    await card(page, MOCKUP).click();
    const { region, side, thread } = await splitBoxes(page, MOCKUP);
    expect(await region.evaluate((el) => el.tagName)).toBe("ASIDE");
    // Large, the whole height; the thread keeps a column to read.
    expect(side.width).toBeGreaterThan(COMPUTER.width * 0.5);
    expect(side.height).toBeGreaterThanOrEqual(COMPUTER.height - 2);
    expect(thread.width).toBeGreaterThanOrEqual(380);
    // Nothing of the thread lies under the pane, nor goes past the screen.
    for (const part of [await box(page.locator("#view")), await box(composer(page))]) {
      expect(overlap(part, side)).toBe(false);
      expect(part.x).toBeGreaterThanOrEqual(right(side) - 1);
      expect(right(part)).toBeLessThanOrEqual(COMPUTER.width + 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    // The page fills the pane under its header, its script runs in a sandbox of its own.
    const stage = await box(region.locator("iframe"));
    expect(stage.width).toBeGreaterThanOrEqual(side.width - 2);
    expect(stage.y).toBeGreaterThan(side.y);
    expect(stage.y + stage.height).toBeGreaterThanOrEqual(side.y + side.height - 2);
    await expectHeader(region, MOCKUP);
    const frame = region.frameLocator("iframe");
    await frame.getByRole("button", { name: "Toucher" }).click();
    await frame.getByRole("button", { name: "Touché" }).waitFor();
    const shown = (await (await region.locator("iframe").elementHandle())!.contentFrame())!;
    expect(await shown.evaluate(() => window.origin)).toBe("null");

    // The thread answers with the page open: keys typed in its composer reach it, a message is
    // sent and answered.
    await composer(page).click();
    await page.keyboard.type("Bonjour");
    expect(await composer(page).inputValue()).toBe("Bonjour");
    await composer(page).fill("/consignes");
    await page.keyboard.press("Enter");
    await page.locator("#view").getByText("Aucune consigne.").first().waitFor();
    expect(await composer(page).inputValue()).toBe("");
    // The pane stayed open, and its page was not loaded again by what the thread did.
    expect(await isOpen(region)).toBe(true);
    await frame.getByRole("button", { name: "Touché" }).waitFor();
    expect(errors).toEqual([]);
    await context.close();
  }, 60_000);

  it("opens on the left of an iPad across, touched", async () => {
    const { context, page } = await visit({ viewport: IPAD, hasTouch: true }, await seeded());
    await page.getByRole("button", { name: `Agrandir ${REPORT}` }).tap();
    const { region, side, thread } = await splitBoxes(page, REPORT);
    expect(side.width).toBeGreaterThan(IPAD.width * 0.5);
    expect(thread.width).toBeGreaterThanOrEqual(380);
    expect(overlap(await box(composer(page)), side)).toBe(false);
    await region.frameLocator("iframe").getByRole("heading", { name: REPORT }).waitFor();
    // The report has one version only: no menu for them.
    expect(await region.getByRole("button", { name: "Version" }).count()).toBe(0);
    // Answered by touch while the page stays there.
    await composer(page).tap();
    await composer(page).fill("/consignes");
    await page.getByRole("button", { name: "Envoyer", exact: true }).last().tap();
    await page.locator("#view").getByText("Aucune consigne.").first().waitFor();
    expect(await isOpen(region)).toBe(true);
    // Closed by its button, the thread has its width back.
    await region.getByRole("button", { name: "Fermer l'artefact" }).tap();
    await region.waitFor({ state: "detached" });
    const drawer = await box(page.locator("#drawer"));
    await expect
      .poll(async () => (await box(page.locator("#main"))).x)
      .toBeCloseTo(right(drawer), 0);
    await context.close();
  }, 60_000);

  it("goes from one artifact to the next, and from version to version", async () => {
    const { context, page, errors } = await visit({ viewport: COMPUTER }, await seeded());
    await card(page, MOCKUP).click();
    const first = (await splitBoxes(page, MOCKUP)).region;
    const next = first.getByRole("button", { name: "Artefact suivant" });
    const previous = first.getByRole("button", { name: "Artefact précédent" });
    await first.getByText("1 sur 3").waitFor();
    expect(await previous.isDisabled()).toBe(true);
    expect(await next.isEnabled()).toBe(true);
    // The version it was opened from, the others a menu away.
    const chip = first.getByRole("button", { name: "Version" });
    expect(await chip.textContent()).toContain("v1");
    await first.frameLocator("iframe").getByText("Première version").waitFor();
    await chip.click();
    const versions = page.getByRole("menu", { name: "Version" });
    await versions.getByRole("menuitemradio", { name: /^Version 1/ }).waitFor();
    await versions.getByRole("menuitemradio", { name: /^Version 2 · actuelle/ }).click();
    await first.frameLocator("iframe").getByText("Version suivante").waitFor();
    expect(await chip.textContent()).toContain("v2");

    // Next: the report, which has one version only.
    await next.click();
    const second = page.getByRole("region", { name: `Artefact ${REPORT}`, exact: true });
    await second.waitFor();
    await second.getByText("2 sur 3").waitFor();
    await second.frameLocator("iframe").getByRole("heading", { name: REPORT }).waitFor();
    expect(await second.getByRole("button", { name: "Version" }).count()).toBe(0);
    expect(await second.getByRole("button", { name: "Artefact précédent" }).isEnabled()).toBe(true);
    // Next again: the second card of the page, at its own version.
    await second.getByRole("button", { name: "Artefact suivant" }).click();
    const third = page.getByRole("region", { name: `Artefact ${MOCKUP}`, exact: true });
    await third.getByText("3 sur 3").waitFor();
    await third.frameLocator("iframe").getByText("Version suivante").waitFor();
    expect(await third.getByRole("button", { name: "Artefact suivant" }).isDisabled()).toBe(true);
    // One pane at a time, in the same place.
    expect(await page.locator(".artsplit").count()).toBe(1);
    const place = await splitBoxes(page, MOCKUP);
    expect(place.side.x).toBeLessThanOrEqual(1);
    await third.getByRole("button", { name: "Artefact précédent" }).click();
    await page.getByRole("region", { name: `Artefact ${REPORT}`, exact: true }).waitFor();

    // Another card of the thread shows its artifact in the same place, without closing it.
    await card(page, MOCKUP).click();
    const again = page.getByRole("region", { name: `Artefact ${MOCKUP}`, exact: true });
    await again.getByText("1 sur 3").waitFor();
    expect(await page.locator(".artsplit").count()).toBe(1);
    expect(errors).toEqual([]);
    await context.close();
  }, 60_000);

  it("reloads the page and opens it in a new tab", async () => {
    const { context, page } = await visit({ viewport: COMPUTER }, await seeded());
    await card(page, MOCKUP).click();
    const { region } = await splitBoxes(page, MOCKUP);
    const frame = region.frameLocator("iframe");
    await frame.getByRole("button", { name: "Toucher" }).click();
    await frame.getByRole("button", { name: "Touché" }).waitFor();
    // Loaded anew: the page starts again.
    await region.getByRole("button", { name: "Recharger l'aperçu" }).click();
    await frame.getByRole("button", { name: "Toucher" }).waitFor();
    // A link to the page alone, in a tab of its own, with no hold on this one.
    const link = region.getByRole("link", { name: "Ouvrir dans un nouvel onglet" });
    expect(await link.getAttribute("href")).toMatch(/^\/api\/artifacts\/[\w-]+\//);
    expect(await link.getAttribute("target")).toBe("_blank");
    expect(await link.getAttribute("rel")).toContain("noopener");
    const opened = context.waitForEvent("page");
    await link.click();
    const tab = await opened;
    await tab.getByRole("heading", { name: MOCKUP }).waitFor();
    await tab.close();
    await context.close();
  }, 60_000);

  it("closes with its button and with Escape, a window or a menu on top leaving first", async () => {
    const { context, page } = await visit({ viewport: COMPUTER }, await seeded());
    const open = card(page, MOCKUP);
    await open.click();
    const { region } = await splitBoxes(page, MOCKUP);
    // A menu opened over it takes the first Escape.
    await region.getByRole("button", { name: "Version" }).click();
    const versions = page.getByRole("menu", { name: "Version" });
    await versions.waitFor();
    await page.keyboard.press("Escape");
    await versions.waitFor({ state: "detached" });
    expect(await isOpen(region)).toBe(true);
    // So does the composer's « + » menu.
    await page.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect.poll(() => flagged(page, "pm")).toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(() => flagged(page, "pm")).toBe(false);
    expect(await isOpen(region)).toBe(true);
    // So does a window of the thread's.
    await page.getByRole("button", { name: "Paramètres de la discussion" }).click();
    await expect.poll(() => flagged(page, "sh")).toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(() => flagged(page, "sh")).toBe(false);
    expect(await isOpen(region)).toBe(true);
    // Then Escape closes it, and the thread takes the width back.
    await page.keyboard.press("Escape");
    await region.waitFor({ state: "detached" });
    const drawer = await box(page.locator("#drawer"));
    await expect
      .poll(async () => (await box(page.locator("#main"))).x)
      .toBeCloseTo(right(drawer), 0);
    expect(await paned(page)).toBe(false);

    // Opened again, the button closes it.
    await open.click();
    const reopened = (await splitBoxes(page, MOCKUP)).region;
    await reopened.getByRole("button", { name: "Fermer l'artefact" }).click();
    await reopened.waitFor({ state: "detached" });
    await expect
      .poll(async () => (await box(page.locator("#main"))).x)
      .toBeCloseTo(right(drawer), 0);
    await context.close();
  }, 60_000);

  it("turns into a sheet when the iPad turns upright, and back across", async () => {
    const { context, page } = await visit({ viewport: IPAD, hasTouch: true }, await seeded());
    await card(page, MOCKUP).tap();
    const { region } = await splitBoxes(page, MOCKUP);
    await region.frameLocator("iframe").getByRole("heading", { name: MOCKUP }).waitFor();
    // Upright, the screen is no longer wide: the same artifact in a sheet, no pane left.
    await page.setViewportSize({ width: IPAD.height, height: IPAD.width });
    const sheet = page.getByRole("dialog", { name: MOCKUP, exact: true });
    await sheet.waitFor();
    await expect.poll(() => sheet.evaluate((el) => el.classList.contains("on"))).toBe(true);
    await sheet.frameLocator("iframe").getByRole("heading", { name: MOCKUP }).waitFor();
    expect(await page.locator(".artsplit").count()).toBe(0);
    expect(await paned(page)).toBe(false);
    // Across again: the pane, the thread on its right, and no sheet over it.
    await page.setViewportSize(IPAD);
    const back = await splitBoxes(page, MOCKUP);
    expect(overlap(await box(composer(page)), back.side)).toBe(false);
    await expect
      .poll(() => page.getByRole("dialog", { name: MOCKUP, exact: true }).count())
      .toBe(0);
    await context.close();
  }, 60_000);

  it("leaves nothing behind when the thread is left with the pane open", async () => {
    const { context, page } = await visit({ viewport: COMPUTER }, await seeded());
    await card(page, MOCKUP).click();
    await splitBoxes(page, MOCKUP);
    await page.goBack();
    await page.waitForURL((u) => u.pathname === "/");
    await expect.poll(() => page.locator(".artsplit").count()).toBe(0);
    expect(await paned(page)).toBe(false);
    const drawer = await box(page.locator("#drawer"));
    await expect
      .poll(async () => (await box(page.locator("#main"))).x)
      .toBeCloseTo(right(drawer), 0);
    // Back on the thread, it is as it was left: no pane, nothing moved aside.
    await page.goForward();
    await card(page, MOCKUP).waitFor();
    expect(await page.locator(".artsplit").count()).toBe(0);
    await expect
      .poll(async () => (await box(page.locator("#main"))).x)
      .toBeCloseTo(right(drawer), 0);
    await context.close();
  }, 60_000);

  // The pane hears Escape last: a menu over it (here the model's) closes first.
  it("lets Escape close the model's menu before the pane", async () => {
    const { context, page } = await visit({ viewport: COMPUTER }, await seeded());
    await card(page, MOCKUP).click();
    const { region } = await splitBoxes(page, MOCKUP);
    await composer(page).click();
    await page.getByRole("button", { name: /^Agent : / }).click();
    const menu = page.locator(".mpop");
    await menu.waitFor();
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached", timeout: 3000 });
    expect(await isOpen(region)).toBe(true);
    await context.close();
  }, 30_000);
});

/** The sheet of a phone or of a roomy window: no pane beside the thread, small buttons on top. */
async function expectSheet(page: Page, title: string) {
  const sheet = page.getByRole("dialog", { name: title, exact: true });
  await sheet.waitFor();
  // Slid up, in its place.
  await expect.poll(() => sheet.evaluate((el) => el.classList.contains("on"))).toBe(true);
  const viewport = page.viewportSize()!;
  await expect
    .poll(async () => {
      const found = await box(sheet);
      return found.y + found.height <= viewport.height + 1 && found.y >= 0;
    })
    .toBe(true);
  expect(await page.locator(".artsplit").count()).toBe(0);
  expect(await page.getByRole("region", { name: `Artefact ${title}`, exact: true }).count()).toBe(
    0,
  );
  expect(await paned(page)).toBe(false);
  await sheet.frameLocator("iframe").getByRole("heading", { name: title }).waitFor();
  const stage = await box(sheet.locator("iframe"));
  // Every button and link of the sheet is in its top rows: none under the page.
  const controls = sheet.locator("button, a");
  for (let n = 0; n < (await controls.count()); n++) {
    const control = await box(controls.nth(n));
    expect(control.y + control.height).toBeLessThanOrEqual(stage.y + 1);
  }
  // Small buttons on one row, the page taking most of the sheet.
  const reload = await box(sheet.getByRole("button", { name: "Recharger l'aperçu" }));
  const tab = await box(sheet.getByRole("link", { name: "Ouvrir dans un nouvel onglet" }));
  for (const small of [reload, tab]) {
    expect(small.width).toBeLessThanOrEqual(48);
    expect(small.height).toBeLessThanOrEqual(48);
  }
  expect(Math.abs(reload.y - tab.y)).toBeLessThanOrEqual(4);
  expect(stage.height).toBeGreaterThan((await box(sheet)).height * 0.6);
  // The thread is already open: no way to open it again from here.
  expect(await sheet.getByRole("button", { name: "Ouvrir le fil" }).count()).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  return sheet;
}

describe("an artifact in a sheet", () => {
  it("opens as a sheet on a phone, with small buttons in its header row", async () => {
    const { context, page } = await visit(
      { viewport: PHONE, isMobile: true, hasTouch: true },
      await seeded(),
    );
    await card(page, MOCKUP).tap();
    const sheet = await expectSheet(page, MOCKUP);
    // The versions are in the same row.
    await sheet.getByRole("button", { name: "Version" }).waitFor();
    await sheet.getByRole("button", { name: "Fermer", exact: true }).tap();
    await sheet.waitFor({ state: "detached" });
    // The expand button of an HTML card opens a sheet as well.
    await page.getByRole("button", { name: `Agrandir ${REPORT}` }).tap();
    await expectSheet(page, REPORT);
    await context.close();
  }, 60_000);

  it("opens as a sheet in a roomy window too", async () => {
    const { context, page } = await visit({ viewport: ROOMY }, await seeded());
    await card(page, MOCKUP).click();
    const sheet = await expectSheet(page, MOCKUP);
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    await context.close();
  }, 60_000);

  it("keeps the sheet of the page of every artifact on a wide screen", async () => {
    const { context, page } = await visit({ viewport: COMPUTER }, await seeded());
    const pages = page.getByRole("navigation", { name: "Pages" });
    await pages.getByRole("button", { name: "Artefacts", exact: true }).click();
    const list = page.getByRole("region", { name: "Artefacts" });
    await list.getByRole("button", { name: new RegExp(`^${REPORT}`) }).click();
    const sheet = page.getByRole("dialog", { name: REPORT, exact: true });
    await sheet.waitFor();
    await expect.poll(() => sheet.evaluate((el) => el.classList.contains("on"))).toBe(true);
    await sheet.frameLocator("iframe").getByRole("heading", { name: REPORT }).waitFor();
    // A window over the list, not a pane beside a thread; its small buttons are in its top row.
    expect(await page.locator(".artsplit").count()).toBe(0);
    const stage = await box(sheet.locator("iframe"));
    const toThread = await box(sheet.getByRole("button", { name: "Ouvrir le fil" }));
    expect(toThread.y + toThread.height).toBeLessThanOrEqual(stage.y + 1);
    const found = await box(sheet);
    expect(found.x).toBeGreaterThanOrEqual(0);
    expect(right(found)).toBeLessThanOrEqual(COMPUTER.width);
    // Escape closes it, as it does a sheet.
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    await context.close();
  }, 60_000);

  // Above the window sizes of « fenetres.css » and « wide.css », loaded after « real.css ».
  it("makes that sheet three quarters of a wide screen", async () => {
    const wide = { width: 1600, height: 900 };
    const { context, page } = await visit({ viewport: wide }, await seeded());
    const pages = page.getByRole("navigation", { name: "Pages" });
    await pages.getByRole("button", { name: "Artefacts", exact: true }).click();
    const list = page.getByRole("region", { name: "Artefacts" });
    await list.getByRole("button", { name: new RegExp(`^${REPORT}`) }).click();
    const sheet = page.getByRole("dialog", { name: REPORT, exact: true });
    await sheet.waitFor();
    await expect.poll(() => sheet.evaluate((el) => el.classList.contains("on"))).toBe(true);
    // Wider than the old 960 px, about 75 %, and still within the screen.
    await expect.poll(async () => (await box(sheet)).width, { timeout: 3000 }).toBeGreaterThan(960);
    const found = await box(sheet);
    expect(found.width / wide.width).toBeGreaterThanOrEqual(0.72);
    expect(found.width / wide.width).toBeLessThanOrEqual(0.77);
    expect(found.x).toBeGreaterThanOrEqual(0);
    expect(right(found)).toBeLessThanOrEqual(wide.width);
    await context.close();
  }, 30_000);
});

describe("an artifact in a project's split page", () => {
  it("opens a thread of the side panel's artifact over the coordinator", async () => {
    const { context, page, errors } = await visit({ viewport: COMPUTER }, await seededProject());
    const panel = page.locator("#rpan");
    await panel.getByText(`/publie ${PLAN}`).first().click();
    const inPanel = panel.getByRole("combobox");
    await inPanel.waitFor();
    await panel.getByRole("button", { name: `Agrandir ${PLAN}` }).click();
    const region = page.getByRole("region", { name: `Artefact ${PLAN}`, exact: true });
    await region.waitFor();
    // On the left, up to the panel, which keeps its place on the right.
    await expect.poll(async () => right(await box(region)) <= (await box(panel)).x + 1).toBe(true);
    const side = await box(region);
    const shelf = await box(panel);
    expect(side.x).toBeLessThanOrEqual(1);
    expect(side.width).toBeGreaterThan(COMPUTER.width * 0.4);
    expect(shelf.width).toBeGreaterThanOrEqual(380);
    expect(right(shelf)).toBeLessThanOrEqual(COMPUTER.width + 1);
    expect(overlap(side, shelf)).toBe(false);
    await region.frameLocator("iframe").getByRole("heading", { name: PLAN }).waitFor();
    // The panel's thread is still there and still answers.
    for (const part of [await box(panel.locator("#view")), await box(inPanel)]) {
      expect(overlap(part, side)).toBe(false);
    }
    await inPanel.fill("/consignes");
    await page.keyboard.press("Enter");
    await panel.locator("#view").getByText("Aucune consigne.").first().waitFor();
    expect(await isOpen(region)).toBe(true);
    // Closed, the coordinator under it is within reach again.
    await region.getByRole("button", { name: "Fermer l'artefact" }).click();
    await region.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Activer le coordinateur" }).click({ trial: true });
    expect(errors).toEqual([]);
    await context.close();
  }, 60_000);

  it("opens the coordinator's artifact over the side panel", async () => {
    const { context, page, errors } = await visit({ viewport: COMPUTER }, await seededProject());
    const activate = page.getByRole("button", { name: "Activer le coordinateur" });
    await activate.or(composer(page)).first().waitFor();
    if (await activate.isVisible()) await activate.click();
    await send(page, `/publie ${COORDINATOR_REPORT}`);
    const open = page.getByRole("button", { name: `Agrandir ${COORDINATOR_REPORT}` }).first();
    await open.waitFor({ timeout: 30_000 });
    await open.click();
    const region = page.getByRole("region", {
      name: `Artefact ${COORDINATOR_REPORT}`,
      exact: true,
    });
    await region.waitFor();
    const panel = page.locator("#rpan");
    // The pane takes the place of the side panel, which it covers; the coordinator stays left.
    await expect
      .poll(async () => {
        const [side, shelf] = await Promise.all([box(region), box(panel)]);
        return Math.abs(side.x - shelf.x) <= 14 && Math.abs(right(side) - right(shelf)) <= 14;
      })
      .toBe(true);
    const side = await box(region);
    const coordinator = await box(composer(page));
    expect(overlap(coordinator, side)).toBe(false);
    expect(right(coordinator)).toBeLessThanOrEqual(side.x + 1);
    expect(side.width).toBeGreaterThanOrEqual(380);
    expect(await flagged(page, "artov")).toBe(true);
    await region
      .frameLocator("iframe")
      .getByRole("heading", { name: COORDINATOR_REPORT })
      .waitFor();
    // The coordinator's card is still in view, and it still answers.
    await card(page, COORDINATOR_REPORT).waitFor();
    await composer(page).fill("Merci, je regarde");
    await page.keyboard.press("Enter");
    await page.getByText("Merci, je regarde").first().waitFor();
    expect(await isOpen(region)).toBe(true);
    // Escape closes it, the side panel is back in view.
    await page.keyboard.press("Escape");
    await region.waitFor({ state: "detached" });
    expect(await flagged(page, "artov")).toBe(false);
    expect(errors).toEqual([]);
    await context.close();
  }, 60_000);
});
