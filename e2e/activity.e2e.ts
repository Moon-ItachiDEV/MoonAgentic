// Réglages › Activité in the built app against a real server: a thread opened and its turn
// show up as lines of today, the filters keep what they say, a line opens its detail beside
// the list on a computer and in a sheet on a phone, and nothing is wider than a phone.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium } from "playwright";
import { addProject, pickAgent, setAccess } from "./ui.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
  dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-activity-e2e-"));
  const home = path.join(dir, "home");
  mkdirSync(home);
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

describe("Réglages › Activité", () => {
  it("lists what happened today, filters it, and shows a line's detail", async () => {
    const project = path.join(dir, "atelier");
    mkdirSync(project);
    writeFileSync(path.join(project, "README.md"), "# Démo\n");
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    await page.goto(url);
    await addProject(page, project);
    const composer = page.getByRole("combobox", { name: "Message" });
    await expect.poll(() => composer.isEnabled()).toBe(true);
    await pickAgent(page);
    await setAccess(page, /Accès complet/);
    await composer.fill("Bonjour");
    await composer.press("Enter");
    await page.waitForURL(/\/t\//);
    await page
      .getByText(/Réponse de démo|Bonjour/)
      .first()
      .waitFor();

    await page.goto(new URL("/reglages/activity", url).href);
    const today = page.getByRole("region", { name: "Aujourd'hui" });
    // The turn's end comes once the agent answered, and the page asks again by itself.
    await today.getByText(/^Tour terminé – /).waitFor({ timeout: 20_000 });
    await today.getByText(/^Fil ouvert – /).waitFor();

    // « Seul » keeps the agent's turn, not the thread the user opened.
    await page.getByRole("tab", { name: /^Seul/ }).click();
    await expect.poll(() => today.getByText(/^Fil ouvert – /).count()).toBe(0);
    await today.getByText(/^Tour terminé – /).waitFor();
    await page.getByRole("tab", { name: /^Tous/ }).click();

    // The newest line is open beside the list; a click opens another.
    await today.getByText(/^Fil ouvert – /).click();
    const detail = page.locator(".actdet");
    await detail.getByText("Par toi").waitFor();
    await detail.getByText("Agent de démo").first().waitFor();
    if (shots) {
      await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(shots, "activite-bureau.png") });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(shots, "activite-bureau-sombre.png") });
      await page.emulateMedia({ colorScheme: "light" });
    }

    // The search finds by the thread's words, and says when nothing matches.
    const search = page.getByLabel("Rechercher dans l'activité");
    await search.fill("zzz introuvable");
    await page.getByText("Rien ne correspond.").waitFor();
    await search.fill("");

    // On a phone: nothing wider than the screen, a line opens a sheet.
    await page.setViewportSize({ width: 390, height: 844 });
    await today.getByText(/^Fil ouvert – /).waitFor();
    const wide = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(wide).toBe(0);
    if (shots) {
      await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(shots, "activite-telephone.png") });
    }
    await today.getByText(/^Tour terminé – /).click();
    // A page of its own, pushed over the list as the settings' pages are, not a sheet.
    const pushed = page.locator(".actpage.in");
    await pushed.getByText("Durée").waitFor();
    expect(await page.locator(".sheet.on").count()).toBe(0);
    if (shots) {
      await page.waitForTimeout(800);
      await page.screenshot({ path: path.join(shots, "activite-telephone-detail.png") });
    }
    await pushed.getByRole("button", { name: "Retour : Activité" }).click();
    await expect.poll(() => page.locator(".actpage").count()).toBe(0);
    await today.getByText(/^Tour terminé – /).waitFor();
  });
});
