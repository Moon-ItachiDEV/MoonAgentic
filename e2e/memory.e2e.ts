// Réglages › Mémoire in the built app against a real server: the notes by group, a note's card
// beside the list on a computer and on a page of its own on a phone, « Retenir », moving and forgetting
// a note, and Claude Code's own notes of a project.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const shots = process.env.E2E_SHOTS;

let server: ChildProcess;
let browser: Browser;
let url: string;
let dir: string;
let claudeNotes: string;

beforeAll(async () => {
  if (!existsSync(path.join(root, "apps/web/dist/index.html"))) {
    throw new Error("Lance d'abord « pnpm build » : ce test utilise l'app construite.");
  }
  dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-memory-e2e-"));
  const home = path.join(dir, "home");
  const alpha = path.join(dir, "Alpha");
  mkdirSync(alpha);
  mkdirSync(path.join(dir, "data"));
  const store = new Store(path.join(dir, "data", "state.sqlite"));
  store.addProject({ id: "alpha", name: "Alpha", path: alpha, createdAt: 0 });
  store.addProject({ id: "beta", name: "Beta", path: path.join(dir, "Beta"), createdAt: 1 });
  store.setProjectMemory("alpha", "- Lancer pnpm test avant chaque PR\n- Jamais de force-push");
  store.close();
  claudeNotes = path.join(
    home,
    ".claude",
    "projects",
    alpha.replace(/[^a-zA-Z0-9]/g, "-"),
    "memory",
  );
  mkdirSync(claudeNotes, { recursive: true });
  writeFileSync(
    path.join(claudeNotes, "tests.md"),
    "---\nname: tests\ndescription: Relancer seulement les tests rouges\ntype: feedback\n---\n\nLes runners Windows sont lents.\n",
  );
  writeFileSync(path.join(claudeNotes, "MEMORY.md"), "- [Tests](tests.md)\n");
  server = spawn(
    process.execPath,
    ["apps/server/src/bin.ts", "--demo", "--port", "0", "--data-dir", path.join(dir, "data")],
    {
      cwd: root,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        CLAUDE_CONFIG_DIR: "",
        HERMES_HOME: path.join(home, ".hermes"),
      },
      stdio: "pipe",
    },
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

const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
};

async function openMemory(page: Page) {
  await page.goto(url);
  await page.locator("#scr").waitFor();
  await page.goto(new URL("/reglages/memory", url).toString());
  const region = page.getByRole("region", { name: "Mémoire" });
  await region.getByRole("button", { name: "Retenir" }).waitFor();
  return region;
}

describe("Réglages › Mémoire", () => {
  it("lists the notes by group, opens one beside the list, remembers, moves and forgets", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const region = await openMemory(page);
    const alpha = region.getByRole("region", { name: "Alpha" });
    await expect
      .poll(() => alpha.locator(".memr .memt").allTextContents())
      .toEqual([
        "Lancer pnpm test avant chaque PR",
        "Jamais de force-push",
        "Relancer seulement les tests rouges",
      ]);
    // Notes older than the page have no author; Claude Code's says its file.
    await expect
      .poll(() => alpha.locator(".memr .mems").allTextContents())
      .toEqual(["", "", "tests.md"]);
    // With room for both, the first note is open beside the list.
    const card = region.locator(".memside");
    await expect
      .poll(() => card.locator(".memct").textContent())
      .toBe("Lancer pnpm test avant chaque PR");
    await alpha.getByRole("button", { name: "Relancer seulement les tests rouges" }).click();
    await expect
      .poll(() => card.locator(".memq2 blockquote").textContent())
      .toBe("Les runners Windows sont lents.");
    await shot(page, "memoire-1-note-claude");

    // « Retenir », for everywhere.
    await region.getByRole("button", { name: "Retenir" }).click();
    const pop = page.getByRole("dialog", { name: "Retenir" });
    await pop.getByRole("textbox", { name: "La note" }).fill("Répondre en français");
    await shot(page, "memoire-2-retenir");
    await pop.getByRole("button", { name: "Retenir" }).click();
    await expect.poll(() => pop.count()).toBe(0);
    const you = region.getByRole("region", { name: "À propos de toi" });
    await you.getByRole("button", { name: "Répondre en français" }).click();
    await expect.poll(() => card.locator(".memmeta").textContent()).toContain("Par toi");

    // Moved to Beta from its card.
    await card.getByRole("button", { name: "Partout" }).click();
    await page.getByRole("menuitemradio", { name: "Beta" }).click();
    const beta = region.getByRole("region", { name: "Beta" });
    await beta.getByRole("button", { name: "Répondre en français" }).waitFor();
    await expect.poll(() => you.count()).toBe(0);

    // Forgotten, after saying so: Claude Code's file goes with its line of the index.
    await alpha.getByRole("button", { name: "Relancer seulement les tests rouges" }).click();
    await card.getByRole("button", { name: "Oublier" }).click();
    await card.locator(".memyes").click();
    await expect
      .poll(() => alpha.locator(".memr .memt").allTextContents())
      .not.toContain("Relancer seulement les tests rouges");
    expect(readdirSync(claudeNotes)).toEqual(["MEMORY.md"]);

    // The search keeps only the notes that say it.
    await region.getByRole("searchbox", { name: "Chercher dans la mémoire" }).fill("force");
    await expect
      .poll(() => region.locator(".memr .memt").allTextContents())
      .toEqual(["Jamais de force-push"]);
    await shot(page, "memoire-3-recherche");
    await page.close();
  });

  it("opens a note on a page of its own on a phone, and goes back to the list", async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const region = await openMemory(page);
    expect(await region.locator(".memside").count()).toBe(0);
    await region.getByRole("button", { name: "Jamais de force-push" }).click();
    const note = page.getByRole("dialog", { name: "Note de la mémoire" });
    await expect.poll(() => note.locator(".memct").textContent()).toBe("Jamais de force-push");
    // It slides in over the whole screen.
    await expect.poll(() => note.evaluate((el) => getComputedStyle(el).transform)).toBe("none");
    expect(await note.evaluate((el) => el.getBoundingClientRect().width)).toBe(390);
    await shot(page, "memoire-4-telephone");
    await note.getByRole("button", { name: "Retour à la mémoire" }).click();
    await expect.poll(() => note.count()).toBe(0);
    // The settings are still open, on the list.
    await region.getByRole("button", { name: "Jamais de force-push" }).waitFor();
    // Escape takes the note back out, not the settings.
    await region.getByRole("button", { name: "Jamais de force-push" }).click();
    await expect.poll(() => note.count()).toBe(1);
    await page.keyboard.press("Escape");
    await expect.poll(() => note.count()).toBe(0);
    expect(new URL(page.url()).pathname).toBe("/reglages/memory");

    // « Retenir » is a page too, not a bubble.
    await region.getByRole("button", { name: "Retenir" }).click();
    const remember = page.getByRole("dialog", { name: "Retenir" });
    await expect.poll(() => remember.evaluate((el) => getComputedStyle(el).transform)).toBe("none");
    expect(await remember.evaluate((el) => el.getBoundingClientRect().width)).toBe(390);
    await remember.getByRole("textbox", { name: "La note" }).waitFor();
    await shot(page, "memoire-6-retenir-telephone");
    await remember.getByRole("button", { name: "Annuler" }).click();
    await expect.poll(() => remember.count()).toBe(0);
    await page.close();
  });

  it("lights up what was written today on opening, and brings in live a note written now", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const region = await openMemory(page);
    // Written earlier today, by the first test: a dot that says when, and a glow on opening.
    const today = region.getByRole("button", { name: "Répondre en français" });
    await expect.poll(() => today.getAttribute("class")).toContain("today");
    expect(await region.locator(".mem").getAttribute("class")).toContain("memanim");
    expect(await today.locator(".memdot").getAttribute("aria-label")).toMatch(
      /^Ajoutée à (\d\d:\d\d|l'instant)$/,
    );
    // Notes older than the page say no time, so no dot.
    expect(
      await region.getByRole("button", { name: "Jamais de force-push" }).locator(".memdot").count(),
    ).toBe(0);
    // Opened once, its dot goes out, and stays out on the next visit.
    await today.click();
    await expect.poll(() => today.locator(".memdot").count()).toBe(0);
    await page.reload();
    await region.getByRole("button", { name: "Jamais de force-push" }).waitFor();
    expect(await today.locator(".memdot").count()).toBe(0);

    // Written from another screen: it comes into its group here, with its dot.
    const other = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const there = await openMemory(other);
    await there.getByRole("button", { name: "Retenir" }).click();
    const pop = other.getByRole("dialog", { name: "Retenir" });
    await pop.getByRole("textbox", { name: "La note" }).fill("Tutoyer dans les réponses");
    await pop.getByRole("button", { name: "Retenir" }).click();
    const born = region.getByRole("button", { name: "Tutoyer dans les réponses" });
    await expect.poll(() => born.getAttribute("class")).toContain("memborn");
    expect(await born.locator(".memdot").getAttribute("aria-label")).toBe("Ajoutée à l'instant");
    await expect.poll(() => region.locator(".memn").getAttribute("class")).toContain("memup");
    await shot(page, "memoire-5-en-direct");
    await expect.poll(() => born.getAttribute("class"), { timeout: 5000 }).not.toContain("memborn");
    await other.close();
    await page.close();
  });
});
