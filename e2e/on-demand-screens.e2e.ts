// The screens one tap away from the page: « Nouveau projet », « Modifications », « Projets »,
// « Pull requests », « /log ». Once the page is drawn they open without asking the server for a
// file: a screen fetched at the tap answers a third of a second late (React holds back what a
// `Suspense` reveals), a blank body under its title for the two lists. The two heaviest are
// out of the first load all the same, fetched right after it; the three small ones are in it.
//
// And a file that could not be fetched once is asked for again at the next opening, where
// `React.lazy` kept the failure until the whole page was reloaded.
import { execFileSync } from "node:child_process";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, type Page, chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addProject, pickAgent, setAccess } from "./ui.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

let server: ChildProcess;
let browser: Browser;
let url: string;
let dir: string;
let repo: string;

beforeAll(async () => {
  if (!existsSync(path.join(root, "apps/web/dist/index.html"))) {
    throw new Error("Lance d'abord « pnpm build » : ce test utilise l'app construite.");
  }
  dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-on-demand-"));
  repo = path.join(dir, "demo");
  const home = path.join(dir, "home");
  for (const d of [repo, home]) mkdirSync(d);
  writeFileSync(path.join(repo, "notes.md"), "# Notes\n\nPremière ligne.\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "e2e@example.com");
  git("config", "user.name", "E2E");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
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

/**
 * One thread with a workspace, made once (the first test that needs it): the tests below open
 * its review in fresh pages. Made inside a test, as `expect.poll` of the shared steps needs.
 */
let thread: Promise<string> | undefined;
function threadWithWorkspace(): Promise<string> {
  thread ??= (async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    await page.goto(url);
    await addProject(page, repo);
    const composer = page.getByRole("combobox", { name: "Message" });
    await expect.poll(() => composer.isEnabled()).toBe(true);
    await pickAgent(page);
    await setAccess(page, /Accès complet/);
    await composer.fill("Corrige la réponse");
    await composer.press("Enter");
    await page.getByText("C'est fait, la réponse vaut 42.").waitFor();
    const made = new URL(page.url()).pathname;
    await context.close();
    return made;
  })();
  return thread;
}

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

/** From here on the server gives no file of the app any more: what opens was already there. */
const noMoreFiles = (page: Page) => page.route(/\/assets\//, (route) => route.abort());
/** A page on `address`, once the file of the screen `chunk` names has arrived by itself. */
async function drawn(address: string, chunk: RegExp): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await context.newPage();
  const arrived = page.waitForResponse((r) => chunk.test(r.url()) && r.ok());
  await page.goto(address);
  await arrived;
  return page;
}

describe("the screens one tap away, once the page is drawn", () => {
  it("« Nouveau projet » opens with no file left to fetch", async () => {
    const page = await drawn(url, /\/assets\/NewProjectDialog-[^/]+\.js/);
    const open = page.getByRole("button", { name: "Nouveau projet" }).first();
    await open.waitFor();
    await noMoreFiles(page);
    await open.click();
    await page.getByRole("dialog", { name: "Nouveau projet" }).waitFor();
    await page.context().close();
  });

  it("« Modifications » opens with no file left to fetch", async () => {
    const page = await drawn(
      new URL(await threadWithWorkspace(), url).href + new URL(url).hash,
      /\/assets\/ReviewPanel-[^/]+\.js/,
    );
    const open = page.getByRole("button", { name: /^Modifications/ });
    await open.waitFor();
    await noMoreFiles(page);
    await open.click();
    await page.getByRole("dialog", { name: "Modifications" }).waitFor();
    await page.context().close();
  });

  it("« Projets », « Pull requests » and « /log » show with no file left to fetch", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    await page.goto(url);
    const composer = page.getByRole("combobox", { name: "Message" });
    await expect.poll(() => composer.isEnabled()).toBe(true);
    await noMoreFiles(page);
    await composer.fill("/log");
    await composer.press("Enter");
    await page.getByRole("region", { name: "Journal" }).waitFor();
    const pages = page.getByRole("navigation", { name: "Pages" });
    await pages.getByRole("button", { name: "Projets", exact: true }).click();
    await page.getByRole("region", { name: "Projets" }).waitFor();
    await pages.getByRole("button", { name: /^Pull requests/ }).click();
    await page.getByRole("tablist", { name: "Pull requests" }).waitFor();
    await context.close();
  });
});

describe("a screen whose file could not be fetched", () => {
  // Whether a browser fetches again a file whose `import()` failed is its own business: the
  // Chromium of this repository's Playwright does not, a newer one does. Nothing here depends
  // on it: the file stays missing for as long as the page is not loaded again.
  const file = /\/assets\/NewProjectDialog-[^/]+\.js/;
  const failed = (page: Page) =>
    page.getByRole("alertdialog", { name: "Impossible de charger cet écran" });
  /** The sheet is in place (risen), so it answers Escape and its veil a tap. */
  const risen = (page: Page) =>
    expect.poll(() => page.locator(".sheet.on").count(), { timeout: 5_000 }).toBe(1);
  /** What the server answers for a file an update removed: 404, no body, never the page. */
  const missing = async (page: Page, state: { gone: boolean; asked: number }) =>
    page.route(file, (route) => {
      state.asked++;
      return state.gone
        ? route.fulfill({ status: 404, headers: { "cache-control": "no-store" }, body: "" })
        : route.continue();
    });

  it("says so in a sheet closed like any other, without fetching in a loop", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    const state = { gone: true, asked: 0 };
    await missing(page, state);
    await page.goto(url);
    const open = page.getByRole("button", { name: "Nouveau projet" }).first();
    await open.click();
    await failed(page).waitFor();
    await risen(page);
    // Its veil: a tap beside the window closes it.
    await page.mouse.click(1200, 400);
    await expect.poll(() => failed(page).count(), { timeout: 3_000 }).toBe(0);
    // Escape too, as for every sheet.
    await open.click();
    await failed(page).waitFor();
    await risen(page);
    await page.keyboard.press("Escape");
    await expect.poll(() => failed(page).count(), { timeout: 3_000 }).toBe(0);
    // At most once when the page opened and once per opening, on a browser that asks again.
    expect(state.asked).toBeGreaterThanOrEqual(1);
    expect(state.asked).toBeLessThanOrEqual(3);
    await context.close();
  });

  it("offers « Réessayer » once, then the page, which brings the screen back", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    const state = { gone: true, asked: 0 };
    await missing(page, state);
    await page.goto(url);
    const open = page.getByRole("button", { name: "Nouveau projet" }).first();
    await open.click();
    await failed(page).waitFor();
    const again = failed(page).getByRole("button", { name: "Réessayer" });
    const reload = failed(page).getByRole("button", { name: "Recharger la page" });
    expect(await reload.count()).toBe(0);
    // The file is still missing: the second failure offers the page instead of a dead button.
    await again.click();
    await reload.waitFor();
    expect(await again.count()).toBe(0);
    // Closed and opened again, the screen starts over with « Réessayer ».
    await risen(page);
    await page.keyboard.press("Escape");
    await expect.poll(() => failed(page).count(), { timeout: 3_000 }).toBe(0);
    await open.click();
    await again.waitFor();
    await again.click();
    await reload.waitFor();
    // The file is there again. The page loaded again shows the screen on every browser.
    state.gone = false;
    const loaded = page.waitForEvent("load");
    await reload.click();
    await loaded;
    await open.click();
    await page.getByRole("dialog", { name: "Nouveau projet" }).waitFor();
    expect(await failed(page).count()).toBe(0);
    await context.close();
  });
});
