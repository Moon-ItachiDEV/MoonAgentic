// The inline preview of an HTML artifact, in the built app against a real server. A page the
// agent publishes is code that is not ours, so its card in the thread only holds its place: the
// page is asked for and run once the play button is tapped, never before. This pins that:
//   - nothing of the page is fetched or run before the tap, so a page that loops forever cannot
//     freeze the thread (the composer and the fold stay usable, even in a browser that keeps the
//     frame in the app's own process);
//   - the wheel and the finger over the waiting card scroll the thread, not a page;
//   - the fold is kept on this device, and unfolding goes back to the waiting card;
//   - a running page stops once it is more than a screen away from the thread's visible area;
//   - an address still good is used again: folding, unfolding, a page that stopped or a socket
//     that reconnects do not ask for another one, and a running page keeps what was done in it;
//   - an image's thumbnail starts loading a little before it scrolls into view.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Browser,
  type BrowserContextOptions,
  type CDPSession,
  chromium,
  type Page,
  type WebSocketRoute,
} from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pickAgent } from "./ui.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

let server: ChildProcess;
let browser: Browser;
let url: string;
let dir: string;

const WIDE: BrowserContextOptions = { viewport: { width: 1280, height: 700 } };
const PHONE: BrowserContextOptions = {
  viewport: { width: 390, height: 780 },
  isMobile: true,
  hasTouch: true,
};

// Pages of the thread's folder (outside any project: `$HOME/Projets/Discussions`).
/** Four thousand pixels of content: far more than the preview shows, so it takes the wheel. */
const TALL_PAGE = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Longue</title></head>
<body style="margin:0;height:4000px;background:linear-gradient(#fff,#bcd)"><h1>Longue</h1></body></html>`;
/** A script that never returns: it takes the whole process of a browser that has only one. */
const HEAVY_PAGE = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Lourde</title></head>
<body><h1>Lourde</h1><script>while (true) {}</script></body></html>`;
/** A one-pixel picture. */
const PICTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

beforeAll(async () => {
  if (!existsSync(path.join(root, "apps/web/dist/index.html"))) {
    throw new Error("Lance d'abord « pnpm build » : ce test utilise l'app construite.");
  }
  dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-preview-e2e-"));
  const home = path.join(dir, "home");
  const folder = path.join(home, "Projets", "Discussions");
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "longue.html"), TALL_PAGE);
  writeFileSync(path.join(folder, "lourde.html"), HEAVY_PAGE);
  writeFileSync(path.join(folder, "image.png"), PICTURE);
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

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Closes without waiting for a page that froze; never blocks more than `ms`. */
const closeSoon = (close: () => Promise<unknown>, ms = 10_000) =>
  Promise.race([close().catch(() => undefined), sleep(ms)]);

afterAll(async () => {
  await closeSoon(() => browser?.close());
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

// --- The app, and what it asks the server for -------------------------------------------------

/** An open page of the app, with what it asked the server about artifacts. */
interface App {
  page: Page;
  /** The ticket in the address of each page of an artifact asked for, in order. */
  documents: string[];
  /** Each picture of an artifact asked for. */
  pictures: string[];
  /** How many addresses it asked for (`artifacts.open`), over every connection. */
  asked: () => number;
  /** How many connections the app has made. */
  connections: () => number;
  /** Cuts the app's socket on both sides, as a phone does coming back from the background. */
  drop: () => void;
}

/** A page of the app, paired with the server first, as any device already in use is. */
async function openApp(options: BrowserContextOptions = WIDE, to?: string): Promise<App> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const documents: string[] = [];
  const pictures: string[] = [];
  const sent: string[] = [];
  const wires: { page: WebSocketRoute; server: WebSocketRoute }[] = [];
  let connections = 0;
  page.on("request", (req) => {
    const { pathname } = new URL(req.url());
    if (!pathname.startsWith("/api/artifacts/")) return;
    const ticket = pathname.split("/")[3] ?? "";
    if (req.resourceType() === "document") documents.push(ticket);
    if (req.resourceType() === "image") pictures.push(ticket);
  });
  await page.routeWebSocket(/\/ws\?/, (ws) => {
    const upstream = ws.connectToServer();
    ws.onMessage((message) => {
      try {
        sent.push(String((JSON.parse(String(message)) as { type?: unknown }).type));
      } catch {
        // not JSON: not noted
      }
      upstream.send(message);
    });
    upstream.onMessage((message) => ws.send(message));
    wires.push({ page: ws, server: upstream });
    connections += 1;
  });
  await page.goto(url);
  await page.getByRole("combobox", { name: "Message" }).waitFor();
  if (to) {
    // `commit`: a page that loops must not hold the navigation, nor what this test measures.
    await page.goto(new URL(to, url).href, { waitUntil: "commit" });
  }
  return {
    page,
    documents,
    pictures,
    asked: () => sent.filter((type) => type === "artifacts.open").length,
    connections: () => connections,
    drop: () => {
      for (const wire of wires.splice(0)) {
        void wire.server.close();
        void wire.page.close({ code: 1001 });
      }
    },
  };
}

async function send(page: Page, text: string) {
  const composer = page.getByRole("combobox", { name: "Message" });
  await expect.poll(() => composer.isEnabled()).toBe(true);
  await composer.fill(text);
  await page.keyboard.press("Enter");
}

/** The agent has said its last word. */
const rested = (page: Page) =>
  expect.poll(() => page.locator(".working").count(), { timeout: 30_000 }).toBe(0);

/** The path of the thread a page is in. */
const threadOf = (page: Page) => new URL(page.url()).pathname;

// What a card of an artifact is made of.
const open = (page: Page, title: string) =>
  page.getByRole("button", { name: `Ouvrir l'artefact ${title}`, exact: true });
const play = (page: Page, title: string) =>
  page.getByRole("button", { name: `Lancer l'aperçu de ${title}`, exact: true });
const fold = (page: Page, title: string) =>
  page.getByRole("button", { name: `Réduire l'aperçu de ${title}`, exact: true });
const unfold = (page: Page, title: string) =>
  page.getByRole("button", { name: `Afficher l'aperçu de ${title}`, exact: true });
const frameEl = (page: Page, title: string) => page.locator(`iframe[title="Aperçu de ${title}"]`);
const frameOf = (page: Page, title: string) =>
  page.frameLocator(`iframe[title="Aperçu de ${title}"]`);

/** The agent publishes a page, from the thread's folder when a file is named; its card is there. */
async function publish(page: Page, title: string, file?: string) {
  await send(page, file ? `/publie ${title} = ${file}` : `/publie ${title}`);
  await open(page, title).waitFor();
  await rested(page);
}

/** A long answer: three titles, a list, a table and code each. */
async function flux(page: Page) {
  const before = await page.locator(".md h2").count();
  await send(page, "/flux 3");
  await expect.poll(() => page.locator(".md h2").count(), { timeout: 30_000 }).toBe(before + 3);
  await rested(page);
}

/** The play button tapped: the page is asked for, and its script runs. */
async function tap(page: Page, title: string) {
  await play(page, title).click();
  await frameOf(page, title).getByRole("heading", { name: title }).waitFor();
}

// --- The thread's scroller ----------------------------------------------------------------------

const VIEW = ".view";

const viewTop = (page: Page) =>
  page.evaluate((sel) => document.querySelector<HTMLElement>(sel)!.scrollTop, VIEW);

const setViewTop = (page: Page, top: number) =>
  page.evaluate(
    ([sel, y]) => {
      const view = document.querySelector<HTMLElement>(sel as string)!;
      view.style.scrollBehavior = "auto";
      view.scrollTop = y as number;
    },
    [VIEW, top] as const,
  );

/** The thread scrolled so that `target`'s middle is the middle of what is visible. */
async function centre(page: Page, target: ReturnType<Page["locator"]>) {
  const view = (await page.locator(VIEW).boundingBox())!;
  const box = (await target.boundingBox())!;
  await setViewTop(
    page,
    (await viewTop(page)) + box.y + box.height / 2 - (view.y + view.height / 2),
  );
  await page.waitForTimeout(100);
  const now = (await target.boundingBox())!;
  return { x: now.x + now.width / 2, y: now.y + now.height / 2 };
}

/** Waits until the thread has stopped moving: a wheel or a swipe ends with some inertia. */
async function stilled(page: Page) {
  let last = -1;
  for (let still = 0; still < 6;) {
    await page.waitForTimeout(50);
    const now = await viewTop(page);
    still = now === last ? still + 1 : 0;
    last = now;
  }
  return last;
}

/** The thread scrolled so that `target` ends `distance` px above its visible area. */
async function placeAbove(page: Page, target: ReturnType<Page["locator"]>, distance: number) {
  const view = (await page.locator(VIEW).boundingBox())!;
  const box = (await target.boundingBox())!;
  await setViewTop(page, (await viewTop(page)) + box.y + box.height - (view.y - distance));
  await page.waitForTimeout(100);
}

/** Five notches of a mouse wheel on one spot: how far the thread went. */
async function wheel(page: Page, at: { x: number; y: number }) {
  await page.mouse.move(at.x, at.y);
  const before = await viewTop(page);
  for (let n = 0; n < 5; n++) {
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(40);
  }
  return (await stilled(page)) - before;
}

/**
 * A swipe of a finger upward, as touch events of the browser's own input pipeline: the same
 * hit-testing and scrolling as on a phone. How far the thread went.
 */
async function swipe(page: Page, cdp: CDPSession, at: { x: number; y: number }, distance: number) {
  const before = await viewTop(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", dy = 0) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x: at.x, y: at.y - dy }],
    });
  await touch("touchStart");
  for (let n = 1; n <= 15; n++) {
    await touch("touchMove", (distance * n) / 15);
    await page.waitForTimeout(16);
  }
  // The finger rests before it lifts: nothing carries the thread further.
  await page.waitForTimeout(150);
  await touch("touchEnd");
  return (await stilled(page)) - before;
}

/** A paragraph of an answer, in the middle of the visible area. */
async function textSpot(page: Page) {
  const paragraph = page.locator(".md p").nth(1);
  await paragraph.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.waitForTimeout(100);
  const box = (await paragraph.boundingBox())!;
  return { x: box.x + Math.min(box.width / 2, 60), y: box.y + box.height / 2 };
}

/**
 * A thread long enough to scroll, with a page of 4,000 px in the middle of it: answers above
 * and below. Built once, for the tests that scroll over it.
 */
let tallThread: Promise<string> | undefined;
const TALL = "Maquette longue";
function tall(): Promise<string> {
  tallThread ??= (async () => {
    const { page } = await openApp();
    try {
      await pickAgent(page);
      await flux(page);
      await publish(page, TALL, "longue.html");
      await flux(page);
      return threadOf(page);
    } finally {
      await page.context().close();
    }
  })();
  return tallThread;
}

// --- The tests ----------------------------------------------------------------------------------

describe("the inline preview of an HTML artifact", () => {
  it("asks for nothing and runs nothing of the page before the play button is tapped", async () => {
    const TITLE = "Maquette A";
    const author = await openApp();
    await pickAgent(author.page);
    await publish(author.page, TITLE);
    const thread = threadOf(author.page);
    await author.page.context().close();

    // Opened on another device: its card holds the place of the page.
    const app = await openApp(WIDE, thread);
    const { page } = app;
    await open(page, TITLE).waitFor();
    await play(page, TITLE).waitFor({ timeout: 15_000 });
    // Measuring that something did not happen: a page that was going to load would have been
    // asked for within this time.
    await sleep(800);
    expect(await frameEl(page, TITLE).count()).toBe(0);
    expect(page.frames().filter((f) => f.url().includes("/api/artifacts/"))).toEqual([]);
    expect(app.documents).toEqual([]);
    expect(app.asked()).toBe(0);

    // Tapped, it is asked for once and its script runs, in the sandbox of the sheet.
    await tap(page, TITLE);
    await frameOf(page, TITLE).locator("#lance").waitFor();
    await frameOf(page, TITLE).getByRole("button", { name: "Toucher" }).click();
    await frameOf(page, TITLE).getByRole("button", { name: "Touché" }).waitFor();
    expect(app.documents).toHaveLength(1);
    expect(app.asked()).toBe(1);
    const shown = (await (await frameEl(page, TITLE).elementHandle())!.contentFrame())!;
    expect(await shown.evaluate(() => window.origin)).toBe("null");
    await page.context().close();
  }, 60_000);

  it("leaves the thread usable while a page that never returns waits for its tap", async () => {
    const TITLE = "Page lourde";
    const author = await openApp();
    // The page is not meant to run where it is published: the author's page never loads it.
    await author.page.route("**/api/artifacts/**", (route) => route.abort());
    await pickAgent(author.page);
    await publish(author.page, TITLE, "lourde.html");
    const thread = threadOf(author.page);
    await author.page.context().close();

    // `chromium.launch()` keeps a frame in the process of the app, as Safari does on an iPhone:
    // a script that loops would freeze the composer and every button, this one included.
    const app = await openApp(WIDE, thread);
    const { page } = app;
    try {
      await play(page, TITLE).waitFor({ timeout: 15_000 });
      // Measuring that nothing ran: a frame that loaded would hold the app within this time.
      await sleep(1000);
      const answered = await Promise.race([
        page.evaluate(() => true),
        sleep(3000).then(() => false),
      ]);
      expect(answered, "the app answers while the page waits").toBe(true);
      expect(app.documents).toEqual([]);

      // The person can still write, and fold the card.
      const composer = page.getByRole("combobox", { name: "Message" });
      await composer.fill("Une question", { timeout: 5000 });
      expect(await composer.inputValue()).toBe("Une question");
      await fold(page, TITLE).click({ timeout: 5000 });
      await unfold(page, TITLE).waitFor({ timeout: 5000 });
      expect(await play(page, TITLE).count()).toBe(0);
      await unfold(page, TITLE).click({ timeout: 5000 });
      await play(page, TITLE).waitFor({ timeout: 5000 });
      expect(app.documents).toEqual([]);
    } finally {
      await closeSoon(() => page.context().close());
    }
  }, 60_000);

  it("scrolls the thread when the wheel turns over a card waiting for its tap", async () => {
    const thread = await tall();
    const app = await openApp(WIDE, thread);
    const { page } = app;
    await open(page, TALL).waitFor({ timeout: 15_000 });
    await play(page, TALL).waitFor();
    // The same five notches on an answer and on the card.
    const onText = await wheel(page, await textSpot(page));
    const onCard = await wheel(page, await centre(page, play(page, TALL)));
    expect(onText, "five notches over an answer").toBeGreaterThanOrEqual(300);
    expect(
      onCard,
      `five notches over the card moved the thread by ${onCard} px, against ${onText} px over an answer`,
    ).toBeGreaterThanOrEqual(onText * 0.8);
    expect(app.documents).toEqual([]);
    await page.context().close();
  }, 60_000);

  it("scrolls the thread when a finger swipes over a card waiting for its tap", async () => {
    const thread = await tall();
    const app = await openApp(PHONE, thread);
    const { page } = app;
    const cdp = await page.context().newCDPSession(page);
    await open(page, TALL).waitFor({ timeout: 15_000 });
    await play(page, TALL).waitFor();
    const onText = await swipe(page, cdp, await textSpot(page), 300);
    const onCard = await swipe(page, cdp, await centre(page, play(page, TALL)), 300);
    expect(onText, "a swipe over an answer").toBeGreaterThan(150);
    expect(
      onCard,
      `a swipe over the card moved the thread by ${onCard} px, against ${onText} px over an answer`,
    ).toBeGreaterThanOrEqual(onText * 0.8);
    expect(app.documents).toEqual([]);
    await page.context().close();
  }, 60_000);

  it("keeps a card folded on this device, and unfolding brings back the waiting card", async () => {
    const [A, B] = ["Maquette B1", "Maquette B2"];
    const app = await openApp();
    const { page } = app;
    await pickAgent(page);
    await publish(page, A);
    await publish(page, B);
    const thread = threadOf(page);

    await fold(page, A).click();
    await unfold(page, A).waitFor();
    expect(await play(page, A).count()).toBe(0);
    // Reloaded, it is still folded; the other card is not.
    await page.reload();
    await open(page, B).waitFor({ timeout: 15_000 });
    await unfold(page, A).waitFor();
    expect(await play(page, A).count()).toBe(0);
    await play(page, B).waitFor();
    expect(await fold(page, A).count()).toBe(0);

    // Kept on this device alone: another one finds it as the agent left it.
    const other = await openApp(WIDE, thread);
    await play(other.page, A).waitFor({ timeout: 15_000 });
    await other.page.context().close();

    // Unfolded, it is the card waiting for its tap, nothing asked for; and kept so.
    await unfold(page, A).click();
    await play(page, A).waitFor();
    expect(await frameEl(page, A).count()).toBe(0);
    expect(app.documents).toEqual([]);
    await page.reload();
    await play(page, A).waitFor({ timeout: 15_000 });
    await play(page, B).waitFor();
    expect(await unfold(page, A).count()).toBe(0);
    expect(await frameEl(page, A).count()).toBe(0);
    await page.context().close();
  }, 60_000);

  it("stops a running page once it is more than a screen away from the visible thread", async () => {
    const TITLE = "Maquette C";
    const app = await openApp();
    const { page } = app;
    await pickAgent(page);
    await publish(page, TITLE);
    await flux(page);
    await flux(page);
    const box = page.locator(".artbox").filter({ has: open(page, TITLE) });
    await centre(page, box);
    await tap(page, TITLE);
    const viewHeight = (await page.locator(VIEW).boundingBox())!.height;

    // Half a screen away, it runs on.
    await placeAbove(page, box, viewHeight / 2);
    // Measuring that something did not happen: the stop would be seen within this time.
    await sleep(400);
    expect(await frameEl(page, TITLE).count()).toBe(1);
    // A screen and a half away, it stops and goes back to the card waiting for its tap.
    await placeAbove(page, box, viewHeight * 1.5);
    await expect.poll(() => frameEl(page, TITLE).count()).toBe(0);
    await play(page, TITLE).waitFor();
    // Back in sight it does not start by itself.
    await centre(page, box);
    await sleep(400);
    expect(await frameEl(page, TITLE).count()).toBe(0);
    // And it can be run again, from the address it had.
    const ticket = app.documents[0];
    await tap(page, TITLE);
    expect(app.asked(), "addresses asked for").toBe(1);
    expect(app.documents).toEqual([ticket, ticket]);
    await page.context().close();
  }, 60_000);

  it("keeps a running page, and what was done in it, through a reconnection of the socket", async () => {
    const TITLE = "Maquette D";
    const app = await openApp();
    const { page } = app;
    await pickAgent(page);
    await publish(page, TITLE);
    await tap(page, TITLE);
    await frameOf(page, TITLE).getByRole("button", { name: "Toucher" }).click();
    await frameOf(page, TITLE).getByRole("button", { name: "Touché" }).waitFor();
    const [asked, connections] = [app.asked(), app.connections()];

    app.drop();
    await expect.poll(() => app.connections()).toBe(connections + 1);
    // « Reconnexion » shows from the loss of the socket until the new one is open.
    await page.getByRole("status").filter({ hasText: "Reconnexion" }).waitFor({ state: "hidden" });
    // Back, it hears the server again.
    await send(page, "/consignes");
    await page.getByText("Aucune consigne.").waitFor({ timeout: 15_000 });
    expect(app.asked(), "addresses asked for since the reconnection").toBe(asked);
    expect(app.documents, "pages loaded").toHaveLength(1);
    expect(await frameOf(page, TITLE).getByRole("button", { name: "Touché" }).count()).toBe(1);
    await page.context().close();
  }, 60_000);

  it("shows a page again from the address it had when the card is folded and unfolded", async () => {
    const TITLE = "Maquette E";
    const app = await openApp();
    const { page } = app;
    await pickAgent(page);
    await publish(page, TITLE);
    await tap(page, TITLE);
    const ticket = app.documents[0];

    await fold(page, TITLE).click();
    await frameEl(page, TITLE).waitFor({ state: "detached" });
    await unfold(page, TITLE).click();
    await tap(page, TITLE);
    expect(app.asked(), "addresses asked for").toBe(1);
    expect(app.documents, "tickets of the pages loaded").toEqual([ticket, ticket]);
    await page.context().close();
  }, 60_000);

  it("keeps an address for some minutes, not for ever", async () => {
    const TITLE = "Maquette F";
    const app = await openApp();
    const { page } = app;
    // The device's clock, which the app reads for the time of an address, can be put ahead.
    await page.addInitScript(() => {
      const now = Date.now.bind(Date);
      Object.assign(window, { skew: 0 });
      Date.now = () => now() + (window as unknown as { skew: number }).skew;
    });
    await page.reload();
    await page.getByRole("combobox", { name: "Message" }).waitFor();
    await pickAgent(page);
    await publish(page, TITLE);
    const later = (minutes: number) =>
      page.evaluate((ms) => Object.assign(window, { skew: ms }), minutes * 60_000);
    const again = async () => {
      await fold(page, TITLE).click();
      await frameEl(page, TITLE).waitFor({ state: "detached" });
      await unfold(page, TITLE).click();
      await tap(page, TITLE);
    };
    await tap(page, TITLE);
    const first = app.documents[0];

    // Four minutes later it is still good: the same address, nothing asked for.
    await later(4);
    await again();
    expect(app.asked(), "addresses asked for after 4 minutes").toBe(1);
    expect(app.documents.at(-1)).toBe(first);
    // Eleven minutes later it is past its time: another one is asked for, and is the one shown.
    await later(11);
    await again();
    expect(app.asked(), "addresses asked for after 11 minutes").toBe(2);
    expect(await frameEl(page, TITLE).getAttribute("src")).not.toContain(first);
    await page.context().close();
  }, 60_000);

  it("starts loading an image's thumbnail a little before it scrolls into view", async () => {
    const TITLE = "Image de la lune";
    const author = await openApp();
    await pickAgent(author.page);
    await publish(author.page, TITLE, "image.png");
    await flux(author.page);
    await flux(author.page);
    const thread = threadOf(author.page);
    await author.page.context().close();

    const app = await openApp(WIDE, thread);
    const { page } = app;
    const thumb = open(page, TITLE).locator(".thumb");
    await thumb.waitFor({ timeout: 15_000 });
    await expect.poll(() => viewTop(page)).toBeGreaterThan(0);
    const above = async () => {
      const view = (await page.locator(VIEW).boundingBox())!;
      const box = (await thumb.boundingBox())!;
      return Math.round(view.y - (box.y + box.height));
    };
    // The opened thread shows its end: the picture is far above, and not asked for.
    expect(await above()).toBeGreaterThan(600);
    expect(app.pictures).toEqual([]);

    // 300 px above the visible area: past the margin, nothing yet.
    await placeAbove(page, thumb, 300);
    expect(Math.abs((await above()) - 300)).toBeLessThanOrEqual(2);
    // Measuring that something did not happen: the picture would be asked for within this time.
    await sleep(500);
    expect(app.pictures).toEqual([]);
    // 100 px above, still out of sight: it is on its way.
    await placeAbove(page, thumb, 100);
    expect(Math.abs((await above()) - 100)).toBeLessThanOrEqual(2);
    await expect.poll(() => app.pictures.length).toBeGreaterThan(0);
    await page.context().close();
  }, 60_000);
});
