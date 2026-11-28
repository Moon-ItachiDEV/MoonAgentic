// The planner in the built app against a real server: a card's work is started from the
// board, the card then moves as its thread really does, and each view has its own address.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright";
import { addProject } from "./ui.ts";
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
  dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-planner-e2e-"));
  const home = path.join(dir, "home");
  mkdirSync(home);
  server = spawn(
    process.execPath,
    ["apps/server/src/bin.ts", "--demo", "--port", "0", "--data-dir", path.join(dir, "data")],
    {
      cwd: root,
      env: { ...process.env, HOME: home, USERPROFILE: home },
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

/** A new project, with the page on its planner. */
async function onPlanner(name: string, viewport = { width: 1280, height: 820 }): Promise<Page> {
  const project = path.join(dir, name);
  mkdirSync(project);
  writeFileSync(path.join(project, "README.md"), "# Démo\n");
  const page = await browser.newPage({ viewport });
  await page.goto(url);
  await addProject(page, project);
  await expect.poll(() => page.getByRole("combobox", { name: "Message" }).isEnabled()).toBe(true);
  await pages(page).getByRole("button", { name: "Planner", exact: true }).click();
  await page.getByRole("tablist", { name: "Vue" }).waitFor();
  return page;
}

/** The sidebar's pages. */
const pages = (page: Page) => page.getByRole("navigation", { name: "Pages" });
const pathname = (page: Page) => new URL(page.url()).pathname;
/** The titles of the cards in a column of the board. */
const column = (page: Page, label: string) =>
  page.getByRole("region", { name: label, exact: true }).locator(".pc .pct").allTextContents();

describe("planner", () => {
  it("starts a card's work in a new thread, and moves the card as that thread does", async () => {
    const page = await onPlanner("lancer");
    await page.getByRole("button", { name: "Ajouter une tâche", exact: true }).click();
    await page.getByLabel("Nouvelle tâche, À faire").fill("Dire bonjour au projet");
    await page.keyboard.press("Enter");
    await expect.poll(() => column(page, "À faire")).toEqual(["Dire bonjour au projet"]);

    // « Lancer » on the card opens it on its launch: which agent, with what access.
    await page.getByRole("button", { name: "Lancer la tâche 1" }).click();
    const detail = page.getByRole("dialog", { name: "Tâche #1" });
    const launch = detail.getByRole("form", { name: "Lancer la tâche 1" });
    await launch.waitFor();
    // The demo agent, not a real one that may be installed on this machine.
    await launch.getByRole("button", { name: /^Modèle : / }).click();
    await page
      .getByRole("dialog", { name: "Modèle" })
      .getByRole("group", { name: "Agent de démo", exact: true })
      .getByRole("radio")
      .first()
      .click();
    // It asks before it acts: the card is seen at work for as long as it waits.
    await launch.getByRole("radio", { name: "Me demander" }).click();
    if (shots) {
      // Once the panel has slid in.
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(shots, "planner-lancer.png") });
    }
    await launch.getByRole("button", { name: "Lancer la tâche" }).click();

    // The card is at work with its agent, and its state is no longer the user's to set.
    await expect.poll(() => column(page, "En cours")).toEqual(["Dire bonjour au projet"]);
    await launch.waitFor({ state: "detached" });
    await detail.getByText("Suit son fil").waitFor();
    expect(await detail.getByRole("button", { name: "Livré" }).isDisabled()).toBe(true);
    expect(await detail.getByRole("button", { name: "Lancer", exact: true }).count()).toBe(0);
    if (shots) await page.screenshot({ path: path.join(shots, "planner-en-cours.png") });
    await page.keyboard.press("Escape");
    const card = page.locator(".pc", { hasText: "Dire bonjour au projet" });
    expect(await card.getByRole("button", { name: /Lancer/ }).count()).toBe(0);
    // The agent asks before changing a file: the card says so, and stays at work.
    await expect
      .poll(() => card.locator(".pcw").textContent(), { timeout: 15_000 })
      .toBe("Agent de démo · attend ton accord");
    expect(await column(page, "En cours")).toEqual(["Dire bonjour au projet"]);
    // Answered in its thread, from the card above the composer.
    await card.click();
    await detail.getByRole("button", { name: "Ouvrir le fil" }).click();
    const decision = page.locator(".dc");
    await decision.getByRole("button", { name: "Autoriser cette fois" }).click();
    await expect.poll(() => decision.count()).toBe(0);
    await pages(page).getByRole("button", { name: "Planner", exact: true }).click();

    // Its agent done, the work is to check: the card went there by itself.
    await expect
      .poll(() => column(page, "En test"), { timeout: 30_000 })
      .toEqual(["Dire bonjour au projet"]);
    expect(await column(page, "En cours")).toEqual([]);
    if (shots) await page.screenshot({ path: path.join(shots, "planner-en-test.png") });

    // The thread got the card's title as its first message.
    await card.click();
    await detail.getByRole("button", { name: "Ouvrir le fil" }).click();
    await expect.poll(() => pathname(page)).toMatch(/^\/t\//);
    await expect
      .poll(() => page.locator(".uw").first().textContent())
      .toContain("Dire bonjour au projet");
    await page.close();
  });

  it("starts a card by itself once the cards it waits for are done, told what they gave", async () => {
    const page = await onPlanner("enchainer");
    for (const title of ["Lecture Fable", "Lecture Neon", "Synthèse des lectures"]) {
      await page.getByRole("button", { name: "Ajouter une tâche", exact: true }).click();
      await page.getByLabel("Nouvelle tâche, À faire").fill(title);
      await page.keyboard.press("Enter");
      await page.locator(".pc", { hasText: title }).waitFor();
    }
    /** Opens the launch of card `n` on the demo agent, with full access: nothing asks. */
    // The board shows every project's cards: each one is found by its title.
    const titles = ["Lecture Fable", "Lecture Neon", "Synthèse des lectures"];
    const launchOf = async (n: number) => {
      await page
        .locator(".pc", { hasText: titles[n - 1]! })
        .getByRole("button", { name: `Lancer la tâche ${n}` })
        .click();
      const detail = page.getByRole("dialog", { name: `Tâche #${n}` });
      const launch = detail.getByRole("form", { name: `Lancer la tâche ${n}` });
      await launch.waitFor();
      await launch.getByRole("button", { name: /^Modèle : / }).click();
      await page
        .getByRole("dialog", { name: "Modèle" })
        .getByRole("group", { name: "Agent de démo", exact: true })
        .getByRole("radio")
        .first()
        .click();
      await launch.getByRole("radio", { name: "Accès complet" }).click();
      return { detail, launch };
    };

    // The synthesis waits for the two readings.
    const { detail, launch } = await launchOf(3);
    const after = launch.getByRole("group", { name: "Lancer après" });
    await after.getByRole("button", { name: /Lecture Fable/ }).click();
    await after.getByRole("button", { name: /Lecture Neon/ }).click();
    if (shots) {
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(shots, "planner-lancer-apres.png") });
    }
    await launch.getByRole("button", { name: "Lancer après #1 et #2" }).click();
    await launch.waitFor({ state: "detached" });
    await detail.getByText("Lancée après").waitFor();
    if (shots) await page.screenshot({ path: path.join(shots, "planner-detail-apres.png") });
    expect(await detail.getByText("#1 et #2").count()).toBe(1);
    await page.keyboard.press("Escape");
    const synthesis = page.locator(".pc", { hasText: "Synthèse des lectures" });
    await expect.poll(() => synthesis.locator(".pcw").textContent()).toBe("Après #1 et #2");
    if (shots) {
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(shots, "planner-carte-apres.png") });
    }

    // Both readings started and done: the synthesis starts by itself.
    for (const n of [1, 2]) {
      const { launch: own } = await launchOf(n);
      await own.getByRole("button", { name: "Lancer la tâche" }).click();
      await own.waitFor({ state: "detached" });
      await page.keyboard.press("Escape");
    }
    await expect
      .poll(async () => (await column(page, "En test")).filter((t) => titles.includes(t)).sort(), {
        timeout: 60_000,
      })
      .toEqual(titles);
    if (shots) await page.screenshot({ path: path.join(shots, "planner-synthese-faite.png") });

    // Its thread was told the card, then what each reading gave.
    await synthesis.click();
    await page
      .getByRole("dialog", { name: "Tâche #3" })
      .getByRole("button", { name: "Ouvrir le fil" })
      .click();
    await expect.poll(() => pathname(page)).toMatch(/^\/t\//);
    const first = page.locator(".uw").first();
    await expect.poll(() => first.textContent()).toContain("#1 · Lecture Fable");
    expect(await first.textContent()).toContain("#2 · Lecture Neon");
    // Each reading's whole last answer, even one still being saved when its turn ended.
    expect((await first.textContent())!.match(/la réponse vaut 42\./g)).toHaveLength(2);
    if (shots) await page.screenshot({ path: path.join(shots, "planner-fil-synthese.png") });
    await page.close();
  });

  it("shows on a phone what a card waits for", async () => {
    const page = await onPlanner("telephone");
    for (const title of ["Lecture Opus", "Synthèse courte"]) {
      await page.getByRole("button", { name: "Ajouter une tâche", exact: true }).click();
      await page.getByLabel("Nouvelle tâche, À faire").fill(title);
      await page.keyboard.press("Enter");
      await page.locator(".pc", { hasText: title }).waitFor();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page
      .locator(".pc", { hasText: "Synthèse courte" })
      .getByRole("button", { name: "Lancer la tâche 2" })
      .click();
    const launch = page.getByRole("form", { name: "Lancer la tâche 2" });
    await launch.waitFor();
    await launch
      .getByRole("group", { name: "Lancer après" })
      .getByRole("button", { name: /Lecture Opus/ })
      .click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    if (shots) {
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(shots, "planner-telephone-lancer-apres.png") });
    }
    await page.close();
  });

  it("gives the planned tasks and the timeline their own address", async () => {
    const page = await onPlanner("adresses");
    const tab = (name: string) => page.getByRole("tab", { name, exact: true });
    expect(pathname(page)).toBe("/planner");
    expect(await tab("Tableau").getAttribute("aria-selected")).toBe("true");

    // From the sidebar, the planned tasks open at their address, and are marked there.
    const entry = pages(page).getByRole("button", { name: /^Tâches planifiées/ });
    await entry.click();
    await expect.poll(() => pathname(page)).toBe("/planner/planifiees");
    await page.getByText("Aucune tâche planifiée").waitFor();
    expect(await entry.getAttribute("aria-current")).toBe("page");
    expect(
      await pages(page)
        .getByRole("button", { name: "Planner", exact: true })
        .getAttribute("aria-current"),
    ).toBeNull();

    // The address alone brings the view back: after a reload, and in a new window.
    await page.reload();
    await page.getByText("Aucune tâche planifiée").waitFor();

    await pages(page).getByRole("button", { name: "Planner", exact: true }).click();
    await tab("Timeline").click();
    await expect.poll(() => pathname(page)).toBe("/planner/timeline");
    await page.goBack();
    await expect.poll(() => pathname(page)).toBe("/planner");
    await expect.poll(() => tab("Tableau").getAttribute("aria-selected")).toBe("true");

    // An address that names no view is the board.
    await page.goto(new URL("/planner/nimporte", url).href);
    await expect.poll(() => tab("Tableau").getAttribute("aria-selected")).toBe("true");
    await page.close();
  });
});
