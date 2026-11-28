// The screens one tap away from the page: « Nouveau projet », « Modifications », « À traiter »,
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

  it("« À traiter », « Pull requests » and « /log » show with no file left to fetch", async () => {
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
    await pages.getByRole("button", { name: /^À traiter/ }).click();
    await page.getByRole("region", { name: "À traiter" }).waitFor();
    await pages.getByRole("button", { name: /^Pull requests/ }).click();
    await page.getByRole("tablist", { name: "Pull requests" }).waitFor();
    await context.close();
  });
});

describe("a screen whose file could not be fetched", () => {
  const file = /\/assets\/NewProjectDialog-[^/]+\.js/;
  const failed = (page: Page) =>
    page.getByRole("alertdialog", { name: "Impossible de charger cet écran" });
  /** The sheet is in place (risen), so it answers Escape and its veil a tap. */
  const risen = (page: Page) =>
    expect.poll(() => page.locator(".sheet.on").count(), { timeout: 5_000 }).toBe(1);

  it("is asked for again at the next opening, without reloading the page", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    let asked = 0;
    // The first fetch fails (a phone just woken up); the next ones go through.
    await page.route(file, (route) => {
      asked++;
      return asked === 1 ? route.abort("connectionreset") : route.continue();
    });
    await page.goto(url);
    const open = page.getByRole("button", { name: "Nouveau projet" }).first();
    await open.waitFor();
    await expect.poll(() => asked).toBe(1);
    await open.click();
    await page.getByRole("dialog", { name: "Nouveau projet" }).waitFor();
    expect(asked).toBe(2);
    await context.close();
  });

  it("says so in a sheet closed like any other, and comes back with « Réessayer »", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    let gone = true;
    let asked = 0;
    // What the server answers for a file an update removed: 404, no body, never the page.
    await page.route(file, (route) => {
      asked++;
      return gone
        ? route.fulfill({ status: 404, headers: { "cache-control": "no-store" }, body: "" })
        : route.continue();
    });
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
    // Nothing was fetched in a loop meanwhile: once when the page opened, once per opening.
    expect(asked).toBe(3);
    // The file is there again: « Réessayer » shows the screen, the page is not reloaded.
    await open.click();
    await failed(page).waitFor();
    gone = false;
    await failed(page).getByRole("button", { name: "Réessayer" }).click();
    await page.getByRole("dialog", { name: "Nouveau projet" }).waitFor();
    await expect.poll(() => failed(page).count(), { timeout: 3_000 }).toBe(0);
    await context.close();
  });
});
