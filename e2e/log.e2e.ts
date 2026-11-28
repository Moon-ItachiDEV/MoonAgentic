// « /log » in the built app against a real server: the server's journal in the chat, the lines
// about this thread first, copied whole to paste to an agent.
import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-log-e2e-"));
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

const pad = (n: number) => String(n).padStart(2, "0");
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

describe("/log", () => {
  it("shows the journal in the chat, copies it whole, and fits a phone", async () => {
    const project = path.join(dir, "journal");
    mkdirSync(project);
    writeFileSync(path.join(project, "README.md"), "# Démo\n");
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: new URL(url).origin,
    });
    const page = await context.newPage();
    await page.goto(url);
    await addProject(page, project);
    const composer = page.getByRole("combobox", { name: "Message" });
    await expect.poll(() => composer.isEnabled()).toBe(true);
    await pickAgent(page);
    await setAccess(page, /Accès complet/);
    await composer.fill("Bonjour");
    await composer.press("Enter");
    await page.waitForURL(/\/t\//);
    const threadId = decodeURIComponent(new URL(page.url()).pathname.split("/").pop()!);
    // A line as the coordinator writes it when it opens a thread, and one with a secret.
    appendFileSync(
      path.join(dir, "data", "logs", `moonagentic-${today()}.log`),
      `12:00:00 [coordinateur] fil ${threadId} ouvert par le coordinateur coo-123456 · agent demo (demandé)\n` +
        `12:00:01 GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n`,
    );

    await composer.fill("/lo");
    await page
      .getByRole("option", { name: /^\/log/ })
      .first()
      .click();
    const card = page.getByRole("region", { name: "Journal" });
    await card.getByRole("heading", { name: "Journal MoonAgentic" }).waitFor();
    expect(await composer.inputValue()).toBe("");
    await card.getByRole("heading", { name: "Ce fil", exact: true }).waitFor();
    await card.getByText("ouvert par le coordinateur coo-123456").first().waitFor();
    const shown = (await card.textContent()) ?? "";
    expect(shown).toContain("Agent de démo");
    expect(shown).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    if (shots) {
      await page.waitForTimeout(1500);
      await page.screenshot({ path: path.join(shots, "log.png") });
    }

    await card.getByRole("button", { name: "Copier" }).click();
    await card.getByRole("button", { name: "Copié" }).waitFor();
    // Windows' clipboard gives the lines back ended with \r\n.
    const copied = (await page.evaluate(() => navigator.clipboard.readText())).replace(
      /\r\n/g,
      "\n",
    );
    expect(copied.startsWith("# Journal MoonAgentic\n")).toBe(true);
    expect(copied).toContain(`(\`${threadId}\`)`);
    expect(copied).toContain("## Le serveur sur ce fil\n\n```text\n12:00:00 [coordinateur] fil");
    expect(copied).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");

    await card.getByRole("button", { name: "Fermer le journal" }).click();
    await expect.poll(() => card.count()).toBe(0);

    // On a phone, typed and sent: read up and down only, nothing wider than the screen.
    await page.setViewportSize({ width: 390, height: 844 });
    await composer.fill("/log");
    await composer.press("Enter");
    await card.getByText("ouvert par le coordinateur coo-123456").first().waitFor();
    const box = await card.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
    const wide = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(wide).toBe(0);
    if (shots) {
      await page.waitForTimeout(1500);
      await page.screenshot({ path: path.join(shots, "log-mobile.png") });
    }
    await context.close();
  });
});
