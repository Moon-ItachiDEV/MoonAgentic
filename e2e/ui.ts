// Steps every browser check starts with, written once: they follow the app's screens.
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { BrowserContext, FrameLocator, Locator, Page } from "playwright";
import { checkpoint, recordFailure } from "./checkpoints.ts";
import { expect } from "vitest";
import { composerOf, type E2eEnv, shots } from "./harness.ts";

/**
 * « Nouveau projet » on a folder of this machine, then the composer of a new thread in that
 * project. The project's own page talks to its coordinator, not to an agent.
 */
export async function addProject(page: Page, folder: string, thread = true) {
  await page.getByRole("button", { name: "Nouveau projet" }).first().click();
  await page.getByRole("button", { name: "Autre dossier" }).click();
  await page.getByLabel("Dossier", { exact: true }).fill(folder);
  // The window opens before the page has heard from its server, and what is asked then does
  // not leave (« Pas de connexion… »). The home says « Chargement… » until it has.
  await page.locator("h1", { hasText: "Chargement…" }).waitFor({ state: "detached" });
  await createButton(page).click();
  await page.waitForURL(/\/p\//);
  if (thread) await directThread(page);
}

/**
 * The home composer, in the project last opened: a conversation straight with an agent. A
 * project's page has no « Nouveau fil », its threads are opened by its coordinator.
 */
export async function directThread(page: Page) {
  await page.goto(new URL("/", page.url()).href);
  const composer = composerOf(page);
  await composer.waitFor();
  // Back on the server after the reload. The field can be written in before, but until the
  // projects are known a command such as « /revue » says to pick one first: the « + » is the
  // first thing to wait for, given only once the composer knows where it writes.
  await expect
    .poll(() => page.getByRole("button", { name: "Ajouter", exact: true }).first().isEnabled())
    .toBe(true);
}

/**
 * From the model's menu to every model: « Plus » in the phone's sheet, « Tous les modèles » in
 * the menu above the composer on wider screens.
 */
export const allModelsButton = (scope: Page | Locator) =>
  scope.getByRole("button", { name: /^(Plus|Tous les modèles)$/ });

/** In the menu above the composer, the agents are folded under one row: it is opened. */
export async function showAgents(all: Locator) {
  const fold = all.getByRole("button", {
    name: /^(Agent|Passer à un autre agent)\b/,
    expanded: false,
  });
  if (await fold.count()) await fold.click();
}

/** The composer's model menu, opened on every agent, set on the one named. */
export async function pickAgent(page: Page, name: RegExp = /^Agent de démo/) {
  await composerOf(page).click();
  await page.getByRole("button", { name: /^Agent : / }).click();
  await allModelsButton(page).click();
  await showAgents(page.getByRole("dialog", { name: "Tous les modèles" }));
  await page.getByRole("menuitemradio", { name }).click();
  await page.keyboard.press("Escape");
}

/** « Demande d'abord » or « Accès complet » for the next thread, from the composer's « + ». */
export async function setAccess(page: Page, name: RegExp) {
  await composerOf(page).click();
  await page.getByRole("button", { name: "Ajouter", exact: true }).click();
  await page.getByRole("menuitem", { name: "Plus" }).click();
  await page.getByRole("radio", { name }).click();
  await page.keyboard.press("Escape");
}

/** « Créer » in the phone's sheet, « Créer le projet » in the window of an iPad or a computer. */
export const createButton = (scope: Page | Locator) =>
  scope.getByRole("button", { name: /^Créer( le projet)?$/ });

/** « Cloner », or « Cloner le projet » in the window of an iPad or a computer. */
export const cloneButton = (scope: Page | Locator) =>
  scope.getByRole("button", { name: /^Cloner( le projet)?$/ });

/**
 * Where a new conversation is held: a sheet on a phone, a menu beside the « + » menu on an iPad
 * or a computer. Its lines are found by their text.
 */
export const whereChoices = (page: Page) => page.locator('[aria-label="Où travailler"]');

/** Opens Réglages › Notifications, where this device's notifications are turned on. */
export async function openNotificationSettings(page: Page) {
  await page.getByRole("button", { name: "Réglages" }).first().click();
  await byBtn(byNav(page, "Réglages"), /^Notifications/).click();
}

export type Scope = Page | Locator | FrameLocator;
const by =
  (r: Parameters<Page["getByRole"]>[0]) =>
  (s: Scope, name?: string | RegExp, exact = false) =>
    s.getByRole(r, name === undefined ? undefined : { name, exact });
export const [byBtn, byDlg, byAlert] = [by("button"), by("dialog"), by("alertdialog")];
export const [byItem, byChoice, byRadio] = [by("menuitem"), by("menuitemradio"), by("radio")];
export const [byRegion, bySwitch, byMenu] = [by("region"), by("switch"), by("menu")];
export const [byTab, byOpt, bySearch] = [by("tab"), by("option"), by("searchbox")];
export const [byHeading, byLink, byNav] = [by("heading"), by("link"), by("navigation")];

export const DESK = { viewport: { width: 1280, height: 820 } };
export const PHONE = { viewport: { width: 390, height: 780 }, hasTouch: true };
export const IPHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
export const scrollWidth = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth);
export const poll = expect.poll;
export const gone = (l: Locator, timeout?: number) =>
  poll(() => l.count(), timeout ? { timeout } : undefined).toBe(0);
export const ready = (p: Page) => poll(() => composerOf(p).isEnabled()).toBe(true);
export async function say(page: Page, text: string) {
  const c = composerOf(page);
  await ready(page);
  await c.fill(text);
  await c.press("Enter");
}
export async function shot(page: Page, name: string, waitMs = 0, fullPage = false) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  if (waitMs) await page.waitForTimeout(waitMs);
  await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage });
}
/**
 * Opens what the agent did in its last turn. On the computer a thread that keeps a plan shows
 * only the plan's card for that turn: the line is opened on a phone's width, where it stays.
 * Gives back what puts the page back to its size.
 */
export async function openTurnDetail(page: Page) {
  // The turn is over: its line is folded, and it is the last one.
  await gone(byBtn(page, "Arrêter", true));
  const size = page.viewportSize();
  if (size && size.width >= 600) await page.setViewportSize(PHONE.viewport);
  // Its line is drawn, after the last message sent, and folded: not an earlier turn's.
  const ready = () =>
    page.evaluate(() => {
      const sent = [...document.querySelectorAll(".view .uw")].at(-1);
      const line = [...document.querySelectorAll(".view .det")].at(-1);
      if (!sent || !line?.querySelector("button.fold")) return false;
      return !!(sent.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
  await poll(ready, { timeout: 20_000 }).toBe(true);
  await page.locator(".view .det").last().locator("button.fold").click();
  return async () => {
    if (size) await page.setViewportSize(size);
  };
}
export async function stopTurn(page: Page) {
  const stop = byBtn(page, "Arrêter", true);
  await stop.click();
  await gone(stop);
}
/** On CI, what the page said when a check failed: it is closed before Vitest reports it. */
async function sayWhatItShows(page: Page) {
  if (!process.env.E2E_FAILURES) return;
  const text = await page
    .evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[role="dialog"]'), document.body]
        .map((el) => el.innerText.replace(/\n{2,}/g, "\n").slice(0, 1200))
        .join("\n──\n"),
    )
    .catch(() => "(page illisible)");
  console.error(`── ${new URL(page.url()).pathname}\n${text}`);
}
export async function withPage<T>(
  env: E2eEnv,
  opts: Parameters<E2eEnv["openPage"]>[0],
  fn: (page: Page, errors: Error[], context: BrowserContext) => Promise<T>,
): Promise<T> {
  const { context, page } = await env.openPage(opts);
  const errors: Error[] = [];
  page.on("pageerror", (err) => errors.push(err));
  try {
    checkpoint(page, "page ouverte");
    return await fn(page, errors, context);
  } catch (error) {
    recordFailure(page);
    await sayWhatItShows(page);
    throw error;
  } finally {
    await context.close();
  }
}
