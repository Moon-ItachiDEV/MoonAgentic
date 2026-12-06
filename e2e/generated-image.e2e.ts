// An image an agent generated, named in its answer as a path of the computer (as Antigravity
// does): shown in the thread and opened at full size, from a computer and from a phone, with
// its file to open or keep; the address it is served from serves that file alone.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Browser, devices, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composerOf, connectBrowser, E2E_ROOT, initE2eGitRepo } from "./harness.ts";
import * as ui from "./ui.ts";

const { addProject, byBtn, byDlg, byLink, DESK, gone, pickAgent, poll, ready, say, shot } = ui;
let server: ChildProcess;
let browser: Browser;
let url: string;
let dir: string;
let repo: string;
let threadPath: string;

beforeAll(async () => {
  if (!existsSync(path.join(E2E_ROOT, "apps/web/dist/index.html")))
    throw new Error("Lance d'abord « pnpm build » : ce test utilise l'app construite.");
  dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-image-e2e-"));
  repo = path.join(dir, "demo");
  mkdirSync(path.join(dir, "home"), { recursive: true });
  initE2eGitRepo(repo, { "notes.md": "# Notes\n\nPremière ligne.\n" });
  url = await startServer("0");
  browser = await connectBrowser();
});

function startServer(port: string): Promise<string> {
  const home = path.join(dir, "home");
  server = spawn(
    process.execPath,
    ["apps/server/src/server.ts", "--demo", "--port", port, "--data-dir", path.join(dir, "data")],
    {
      cwd: E2E_ROOT,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        MOONAGENTIC_DEMO_STEP_MS: "0",
        MOONAGENTIC_DEMO_IMAGE_MS: "800",
      },
      stdio: "pipe",
    },
  );
  return new Promise<string>((resolve, reject) => {
    let out = "";
    server.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString();
      const found = /http:\/\/\S+#token=\S+/.exec(out);
      if (found) resolve(found[0]);
    });
    server.stderr?.on("data", (chunk: Buffer) => process.stderr.write(chunk));
    server.once("exit", (code) => reject(new Error(`Le serveur s'est arrêté (code ${code}).`)));
  });
}
async function startAgain(port: string): Promise<string> {
  for (let tries = 0; ; tries++) {
    try {
      return await startServer(port);
    } catch (error) {
      if (tries >= 40 || !String(error).includes("(code 3)")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}
async function stopServer() {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once("exit", resolve));
    server.kill("SIGTERM");
    await exited;
  }
}
afterAll(async () => {
  await browser?.close();
  await stopServer();
  if (dir) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Windows may briefly keep a handle on a temp directory after process shutdown.
    }
  }
});

const loaded = (img: Locator) =>
  poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(480);
async function withDesk(
  fn: (page: Page, errors: Error[]) => Promise<void>,
  opts: Parameters<Browser["newPage"]>[0] = DESK,
) {
  const page = await browser.newPage(opts);
  const errors: Error[] = [];
  page.on("pageerror", (err) => errors.push(err));
  try {
    await fn(page, errors);
  } finally {
    await page.close();
  }
}
async function newThread(page: Page, ask = "Stp génère une image d'un pingouin") {
  await page.goto(url);
  await addProject(page, repo);
  await ready(page);
  await pickAgent(page);
  await say(page, ask);
}

describe("generated image", () => {
  it("shows in the thread, opens at full size, and can be opened or kept", () =>
    withDesk(async (page, errors) => {
      await newThread(page);
      const image = page.locator(".md img.md-img");
      await image.waitFor();
      await loaded(image);
      threadPath = new URL(page.url()).pathname;
      const src = (await image.getAttribute("src"))!;
      expect(src).toMatch(/^\/api\/artifacts\/[\w-]{43}\/pingouin_\d+\.png$/);
      await shot(page, "image-fil");
      // Its address serves it without the token, and nothing else.
      const status = (to: string) =>
        page.evaluate(async (to) => (await fetch(to, { credentials: "omit" })).status, to);
      expect(await status(src)).toBe(200);
      expect(await status(src.replace(/pingouin_\d+\.png$/, "notes.md"))).toBe(404);
      expect(await status(src.replace(/pingouin_\d+\.png$/, "..%2Fnotes.md"))).toBe(404);
      await image.click();
      const viewer = byDlg(page);
      await loaded(viewer.locator("img"));
      expect(await byLink(viewer, "Télécharger").getAttribute("download")).toMatch(
        /^pingouin_\d+\.png$/,
      );
      expect(await byLink(viewer, "Ouvrir").getAttribute("href")).toBe(src);
      await shot(page, "image-agrandie", 300);
      await page.keyboard.press("Escape");
      await gone(viewer);
      // The copy in the project, named by a file address, opens the same way.
      await page.locator(".md a.md-file", { hasText: "pingouin.png" }).click();
      await loaded(viewer.locator("img"));
      await byBtn(page, "Fermer").click();
      expect(errors).toEqual([]);
    }));

  it("shows on a phone too", async () => {
    const context = await browser.newContext({ ...devices["iPhone 13"] });
    try {
      const page = await context.newPage();
      await page.goto(url);
      await page.goto(new URL(threadPath, url).href);
      const image = page.locator(".md img.md-img");
      await image.waitFor();
      await loaded(image);
      // Never wider than the screen.
      expect(await image.evaluate((img) => img.getBoundingClientRect().right)).toBeLessThanOrEqual(
        390,
      );
      await shot(page, "image-telephone");
      await image.tap();
      await byLink(page, "Télécharger").waitFor();
      await shot(page, "image-telephone-agrandie", 300);
    } finally {
      await context.close();
    }
  });

  it("shows again once the server has started again", () =>
    withDesk(async (page) => {
      await page.goto(url);
      await page.goto(new URL(threadPath, url).href);
      const image = page.locator(".md img.md-img");
      await loaded(image);
      const before = await image.getAttribute("src");
      // Started again: the addresses it gave are gone with it.
      await stopServer();
      await startAgain(new URL(url).port);
      expect(await page.evaluate((src) => fetch(src!).then((r) => r.status), before)).toBe(404);
      // The thread shown again asks for a new address once the app is connected again.
      await poll(() => composerOf(page).isEnabled(), { timeout: 20_000 }).toBe(true);
      await byBtn(page, "Artefacts", true).click();
      await page.waitForURL(/\/artefacts$/);
      await page.goBack();
      await loaded(image);
      expect(await image.getAttribute("src")).not.toBe(before);
      expect(await page.locator(".md-img-gone").count()).toBe(0);
    }));

  it("is drawn in its place while generated, then shown though linked by its name alone", () =>
    withDesk(
      async (page, errors) => {
        await newThread(page, "Stp dessine une image de la lune");
        // While the agent's image tool works: its place, the time spent, no made-up percentage.
        const draft = page.locator(".img-draft");
        await draft.waitFor();
        expect(await draft.getByText("Crée l'image…").count()).toBe(1);
        expect(await draft.locator(".img-draft-time").textContent()).toMatch(/^\d+ s$/);
        await shot(page, "image-esquisse");
        // « [lune_….png](lune_….png) »: a name alone, the file in Antigravity's own folder.
        const image = page.locator(".md img.md-img");
        await image.waitFor({ timeout: 15_000 });
        await loaded(image);
        expect(await image.getAttribute("src")).toMatch(/\/lune_\d+\.png$/);
        await gone(draft);
        expect(await page.locator(".md a.md-file").count()).toBe(0);
        // Over its corner, what keeps it: a download on a computer.
        const keep = byBtn(page, /l'image$/);
        await keep.waitFor();
        const download = page.waitForEvent("download");
        await keep.click();
        expect((await download).suggestedFilename()).toMatch(/^lune_\d+\.png$/);
        await shot(page, "image-nom-seul");
        expect(errors).toEqual([]);
      },
      { ...DESK, acceptDownloads: true },
    ));

  it("is shown once made though the answer names no file, as Codex's is", () =>
    withDesk(async (page, errors) => {
      await newThread(page, "Stp peins une image de la lune");
      const draft = page.locator(".img-draft");
      await draft.waitFor();
      // « Voici la lune au-dessus des toits. »: the file is told in the tool's result only.
      const image = page.locator(".made-imgs img.md-img");
      await image.waitFor({ timeout: 15_000 });
      await loaded(image);
      expect(await image.getAttribute("src")).toMatch(/\/ig_\d+\.png$/);
      await gone(draft);
      await page.getByText("Voici la lune au-dessus des toits.").waitFor();
      expect(await page.locator(".md-img-gone").count()).toBe(0);
      await shot(page, "image-outil-seul");
      expect(errors).toEqual([]);
    }));
});
