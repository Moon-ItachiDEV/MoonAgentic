// Réglages › Utilisation in the built app against a real server: the turns the demo agent
// answers are counted with the tokens it says it used, and the page shows them for the month,
// by project and by model, with the thread that used them.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addProject, pickAgent } from "./ui.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const shots = process.env.MOONAGENTIC_E2E_SHOTS;

let server: ChildProcess;
let browser: Browser;
let url: string;
let dir: string;

beforeAll(async () => {
  if (!existsSync(path.join(root, "apps/web/dist/index.html"))) {
    throw new Error("Lance d'abord « pnpm build » : ce test utilise l'app construite.");
  }
  dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-usage-e2e-"));
  const repo = path.join(dir, "Atelier");
  const home = path.join(dir, "home");
  for (const d of [repo, home]) mkdirSync(d);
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

const composer = (page: Page) => page.getByRole("combobox", { name: "Message" });
/** A message the demo agent answers at once, saying it used 24 000 tokens. */
const ASK = "Je n'ai pas trouvé ton bloc de constats";

describe("Réglages › Utilisation", () => {
  it("shows the month's tokens, where they went and the thread that used them", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors: Error[] = [];
    page.on("pageerror", (err) => errors.push(err));
    await page.goto(url);
    await addProject(page, path.join(dir, "Atelier"));
    await pickAgent(page);
    for (let turn = 0; turn < 2; turn++) {
      await composer(page).fill(ASK);
      await composer(page).press("Enter");
      await expect
        .poll(() => page.locator(".md").filter({ hasText: '"findings"' }).count(), {
          timeout: 30_000,
        })
        .toBe(turn + 1);
      if (turn === 0) await page.waitForURL(/\/t\//);
    }
    // The turn is counted once it ended: the composer can send again.
    await expect
      .poll(() => page.getByRole("button", { name: "Arrêter" }).count(), { timeout: 15_000 })
      .toBe(0);

    await page.goto(new URL("/reglages/subscriptions", url).href);
    const hero = page.getByRole("region", { name: /^Tokens en / });
    await expect.poll(() => hero.locator(".usg-big b").textContent()).toBe("48 k");
    await expect.poll(() => hero.locator(".usg-stats").textContent()).toContain("Tours2");
    const where = page.getByRole("region", { name: "Où c'est parti" });
    const project = where.getByRole("button", { name: /Atelier/ });
    await expect.poll(() => project.textContent()).toContain("100 %");
    // The month's share of each model, under the figures.
    expect(await hero.locator(".usg-mxk").allTextContents()).toEqual(["Démo précis100 %"]);
    // Each model, with its agent and its turns.
    await where.getByRole("radio", { name: "Modèles" }).click();
    await expect.poll(() => where.locator(".usg-row").count()).toBe(1);
    expect(await where.locator(".usg-row").textContent()).toMatch(
      /Démo précis.*Agent de démo · 2 tours.*48 k.*100 %/,
    );
    await where.getByRole("radio", { name: "Projets" }).click();
    const most = page.getByRole("region", { name: "Ce qui a le plus consommé" });
    await expect
      .poll(() => most.locator(".usg-th").first().textContent())
      .toContain("2 tours · Atelier · Démo précis");
    if (shots) {
      await page.setViewportSize({ width: 1280, height: 1500 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(shots, "utilisation-clair.png") });
      await page.evaluate(() => localStorage.setItem("moonagentic.theme", "dark"));
      await page.reload();
      await hero.locator(".usg-stats").waitFor();
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(shots, "utilisation-sombre.png") });
      await page.evaluate(() => localStorage.setItem("moonagentic.theme", "light"));
      await page.setViewportSize({ width: 390, height: 1700 });
      await page.reload();
      await hero.locator(".usg-stats").waitFor();
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(shots, "utilisation-telephone.png") });
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.reload();
      await hero.locator(".usg-stats").waitFor();
    }

    // A project's detail: its days, and only its threads.
    await project.click();
    await most.locator(".usg-bars").waitFor();
    expect(await most.locator(".usg-sr").allTextContents()).toEqual(["Démo précis48 k100 %"]);
    expect(await most.locator(".usg-spl").textContent()).toBe("Modèles utilisés");
    if (shots) await most.screenshot({ path: path.join(shots, "utilisation-projet.png") });
    expect(await most.locator("h2").textContent()).toBe("Atelier");
    await page.getByRole("button", { name: "Tout voir" }).click();
    await expect.poll(() => most.locator("h2").textContent()).toBe("Ce qui a le plus consommé");

    // A model picked from the bar at the top opens its detail, with its projects.
    await hero.locator(".usg-mxk").click();
    await expect.poll(() => most.locator("h2").textContent()).toBe("Démo précis");
    expect(await most.locator(".usg-sr").allTextContents()).toEqual(["Atelier48 k100 %"]);
    await page.getByRole("button", { name: "Tout voir" }).click();

    // The thread's line opens it.
    await most.locator("a.usg-th").first().click();
    await page.waitForURL(/\/t\//);
    expect(errors).toEqual([]);
    await page.close();
  });
});
