// A project's page on a computer: the coordinator's conversation on the left, one of its
// threads opened beside it on the right. Both read as one page: the same background, the two
// composers alike and on one line, the coordinator's last words readable to their end, and a
// thread it names standing out from the text around it. The built app, the real server, the
// demo agent as the coordinator. On a 2K screen too, where each side keeps its conversation in
// a column of its own, centred, as wide as a thread's own page.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright";
import { addProject } from "./ui.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
/** Set to a folder to keep screenshots of each step there. */
const shots = process.env.E2E_SHOTS;

let server: ChildProcess;
let browser: Browser;
let url: string;
let dir: string;
let project: string;

beforeAll(async () => {
  if (!existsSync(path.join(root, "apps/web/dist/index.html"))) {
    throw new Error("Lance d'abord « pnpm build » : ce test utilise l'app construite.");
  }
  dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-split-e2e-"));
  project = path.join(dir, "projet");
  mkdirSync(path.join(project, "src"), { recursive: true });
  writeFileSync(path.join(project, "src/app.ts"), "export const answer = 41;\n");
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

const TITLE = "Améliorer le design des réglages";
const composer = (page: Page) => page.getByRole("combobox", { name: "Message" });
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
};

/** From a computer, once: the project's coordinator on the demo agent, a thread handed over. */
let seeding: Promise<string> | undefined;
const seeded = () => (seeding ??= seed());
async function seed() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(url);
  await addProject(page, project, false);
  const at = new URL(page.url()).pathname;
  await page.getByRole("button", { name: /^Modèle du coordinateur : / }).click();
  const models = page.getByRole("dialog", { name: "Modèle", exact: true });
  const demoModel = models
    .getByRole("group", { name: "Agent de démo", exact: true })
    .getByRole("radio")
    .first();
  await expect
    .poll(async () => {
      if (await demoModel.count()) return true;
      const all = models.getByRole("button", { name: "Tous", exact: true });
      if (await all.count()) await all.click();
      return false;
    })
    .toBe(true);
  await demoModel.click();
  await page.getByRole("button", { name: "Activer le coordinateur" }).click();
  await expect.poll(() => composer(page).isEnabled()).toBe(true);
  // A long conversation first: its end is under the composer until scrolled to.
  await composer(page).fill("/consignes");
  await composer(page).press("Enter");
  await page.getByText("Quand tu parles d'un fil").first().waitFor();
  // The demo agent then asks to change a file: allowed, its turn ends.
  await page.getByText("Autoriser", { exact: true }).first().click();
  await page.getByText("C'est fait, la réponse vaut 42.").waitFor();
  await composer(page).fill(`/confie ${TITLE}`);
  await composer(page).press("Enter");
  await page.getByText("S'il a des questions, il les posera dans le fil.").waitFor();
  await page.close();
  return at;
}

/** Where a box is on the page. */
const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} n'est pas à l'écran.`);
  return found;
};

describe("a project's page split between its coordinator and a thread", () => {
  for (const [scheme, width, height] of [
    ["light", 1440, 900],
    ["dark", 1440, 900],
    ["light", 2560, 1388],
  ] as const) {
    it(`reads as one page (${scheme}, ${width} px)`, async () => {
      const at = await seeded();
      const context = await browser.newContext({
        viewport: { width, height },
        colorScheme: scheme,
        deviceScaleFactor: shots ? 2 : 1,
      });
      const page = await context.newPage();
      await page.goto(url);
      await page.locator(".scr").waitFor();
      await page.goto(new URL(at, url).href);
      const last = page.getByText("S'il a des questions, il les posera dans le fil.");
      await last.waitFor();

      // The thread it names opens beside it.
      const link = page.locator(".md a.thlink", { hasText: TITLE }).first();
      await link.waitFor();
      await link.click();
      const pane = page.getByRole("complementary", { name: "Fils du projet" });
      await pane.getByText(`Corrige : ${TITLE}`).first().waitFor();
      // What the demo adds around the composers is put away: the thread's question answered,
      // its agent's quota notices hidden.
      // The demo agent may ask before or after the pane shows: answer it whenever it comes.
      const allow = page
        .getByRole("button", { name: "Autoriser pour ce fil" })
        .filter({ visible: true });
      const done = pane.getByText("C'est fait").first();
      for (const end = Date.now() + 20_000; !(await done.isVisible());) {
        if (Date.now() > end) throw new Error("Le fil n'a pas fini en 20 s.");
        if (await allow.count())
          await allow
            .first()
            .click({ timeout: 2_000 })
            .catch(() => {});
        await page.waitForTimeout(150);
      }
      const hide = page
        .getByRole("button", { name: "Masquer cet avertissement" })
        .filter({ visible: true });
      for (let n = 0; n < 4 && (await hide.count()); n++) await hide.first().click();
      // Once the panel has slid in, and the coordinator's conversation is at its end.
      await page.waitForTimeout(700);
      await page.locator(".main > .view").evaluate((v) => v.scrollTo(0, v.scrollHeight));
      await page.waitForTimeout(300);
      await page.mouse.move(700, 450);
      await shot(page, `ecran-partage-${scheme}-${width}`);

      // The thread it names stands out from the words around it.
      const look = await link.evaluate((a) => {
        const own = getComputedStyle(a);
        const text = getComputedStyle(a.closest("p")!);
        return {
          color: own.color,
          textColor: text.color,
          background: own.backgroundColor,
          cursor: own.cursor,
        };
      });
      expect.soft(look.color).not.toBe(look.textColor);
      expect.soft(look.background).not.toBe("rgba(0, 0, 0, 0)");
      expect.soft(look.cursor).toBe("pointer");

      // One page: the thread beside has the coordinator's own background.
      const backgrounds = await page.evaluate(() => ({
        left: getComputedStyle(document.querySelector(".main")!).backgroundColor,
        right: getComputedStyle(document.querySelector(".rpan")!).backgroundColor,
      }));
      expect.soft(backgrounds.right).toBe(backgrounds.left);

      // The two composers alike, on one line.
      const left = await box(page, ".main > .bottom .cmp");
      const right = await box(page, ".rpan .pbt .cmp");
      expect.soft(Math.abs(left.height - right.height)).toBeLessThanOrEqual(1);
      expect.soft(Math.abs(left.y + left.height - (right.y + right.height))).toBeLessThanOrEqual(1);

      // The coordinator's last line is above the fade that runs under its composer.
      // Its last words, whatever came last: the thread's news may have woken it meanwhile.
      const line = await page.locator(".main > .view .md").last().boundingBox();
      const fade = await box(page, ".main > .bfade");
      expect.soft(line!.y + line!.height).toBeLessThanOrEqual(fade.y + 1);

      // Each side centres its conversation and its composer: as much room on their left as on
      // their right, the coordinator's side running from the window's edge to the panel.
      const columns = await page.evaluate(() => {
        const rect = (selector: string) =>
          document.querySelector(selector)!.getBoundingClientRect();
        const inner = (selector: string) => {
          const el = document.querySelector(selector)!;
          const r = el.getBoundingClientRect();
          const css = getComputedStyle(el);
          return {
            left: r.left + parseFloat(css.paddingLeft),
            right: r.right - parseFloat(css.paddingRight),
          };
        };
        const main = rect(".main");
        const panel = rect(".rpan");
        const sides = (col: { left: number; right: number }, from: number, to: number) => ({
          before: col.left - from,
          after: to - col.right,
          width: col.right - col.left,
        });
        return {
          leftText: sides(inner(".main > .view"), main.left, panel.left),
          leftComposer: sides(rect(".main > .bottom .cmp"), main.left, panel.left),
          rightText: sides(inner(".rpan .pin > .view"), panel.left, panel.right),
          rightComposer: sides(rect(".rpan .pbt .cmp"), panel.left, panel.right),
        };
      });
      for (const [name, side] of Object.entries(columns)) {
        expect.soft(Math.abs(side.before - side.after), name).toBeLessThanOrEqual(2);
        expect.soft(side.width, name).toBeLessThanOrEqual(780);
      }
      await context.close();
    }, 90_000);
  }
});
