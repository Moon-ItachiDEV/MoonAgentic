// The bots' pages in the built app, on a computer and on a phone, with a stand-in for Hermes
// Agent: its profiles are folders, its cron jobs a file, and its `acp` is the demo agent.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { standIn } from "./stand-in.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

let server: ChildProcess;
let browser: Browser;
let url: string;
let dir: string;
/** Where the stand-in keeps Hermes's profiles: the default one is this folder itself. */
let hermesHome: string;

const routeUrl = (routePath: string) => {
  const parsed = new URL(url);
  parsed.pathname = routePath;
  return parsed.href;
};

/** The PATH without the folders holding a real `hermes` command. */
function withoutHermes(): string {
  const names = ["hermes", "hermes.exe", "hermes.cmd", "hermes.bat"];
  return (process.env.PATH ?? "")
    .split(path.delimiter)
    .filter((folder) => !names.some((name) => existsSync(path.join(folder, name))))
    .join(path.delimiter);
}

/** Hermes's command line, as much of it as MoonAgentic uses. */
const fakeHermes = (home: string, demo: string) => `
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const home = ${JSON.stringify(home)};
let args = process.argv.slice(2);
let profile = "default";
if (args[0] === "-p") {
  profile = args[1];
  args = args.slice(2);
}
const dir = (p) => (p === "default" ? home : path.join(home, "profiles", p));
const jobsFile = path.join(dir(profile), "cron", "jobs.json");
const jobs = () => (existsSync(jobsFile) ? JSON.parse(readFileSync(jobsFile, "utf8")).jobs : []);
const keep = (list) => {
  mkdirSync(path.dirname(jobsFile), { recursive: true });
  writeFileSync(jobsFile, JSON.stringify({ jobs: list }));
};
const said = (text, code = 0) => {
  process.stdout.write(text);
  process.exitCode = code;
};
const [a, b, c] = args;
if (a === "acp") {
  const agent = spawn(process.execPath, [${JSON.stringify(demo)}], { stdio: "inherit" });
  agent.on("exit", (code) => process.exit(code ?? 0));
} else if (a === "config" && b === "path") said(path.join(dir(profile), "config.yaml") + "\\n");
else if (a === "config" && b === "set") said("✓ Set\\n");
else if (a === "config" && b === "get") said(JSON.stringify({ default: "rapide", provider: "demo" }));
else if (a === "profile" && b === "show") {
  if (existsSync(dir(c))) said("Profile: " + c + "\\n");
  else said("", 1);
} else if (a === "profile" && b === "create") {
  mkdirSync(dir(c), { recursive: true });
  said("✓ Created profile " + c + "\\n");
} else if (a === "profile" && b === "delete") {
  rmSync(dir(c), { recursive: true, force: true });
  said("");
} else if (a === "cron" && b === "create") {
  const id = "job" + (jobs().length + 1);
  const name = args[args.indexOf("--name") + 1];
  const schedule = { kind: "cron", expr: c };
  keep([...jobs(), { id, name, prompt: args[3], schedule, schedule_display: c, enabled: true }]);
  said("Created job: " + id + "\\n");
} else if (a === "cron" && (b === "pause" || b === "resume")) {
  keep(jobs().map((j) => (j.id === c ? { ...j, enabled: b === "resume" } : j)));
  said("");
} else if (a === "cron" && b === "remove") {
  keep(jobs().filter((j) => j.id !== c));
  said("");
} else if (a === "cron" && b === "run") said("");
else {
  process.stderr.write("Commande inconnue de la doublure : " + args.join(" ") + "\\n");
  process.exitCode = 1;
}
`;

beforeAll(async () => {
  if (!existsSync(path.join(root, "apps/web/dist/index.html"))) {
    throw new Error("Lance d'abord « pnpm build » : ce test utilise l'app construite.");
  }
  dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-bots-e2e-"));
  const home = path.join(dir, "home");
  mkdirSync(home);
  hermesHome = path.join(dir, "hermes");
  mkdirSync(hermesHome);
  const bin = path.join(dir, "bin");
  standIn(bin, "hermes", fakeHermes(hermesHome, path.join(root, "apps/server/src/demo-agent.ts")));
  server = spawn(
    process.execPath,
    ["apps/server/src/bin.ts", "--demo", "--port", "0", "--data-dir", path.join(dir, "data")],
    {
      cwd: root,
      // The stand-in, never the Hermes of the machine running the test.
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        HERMES_HOME: hermesHome,
        PATH: [bin, withoutHermes()].join(path.delimiter),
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

/** A page of the app opened with its token, as a paired device does. */
async function open(viewport: { width: number; height: number }, touch = false): Promise<Page> {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
  const page = await context.newPage();
  await page.goto(url);
  await page.locator("h1", { hasText: "Chargement…" }).waitFor({ state: "detached" });
  return page;
}

/** The bot's page shown: the others slide away under it. */
const shown = (page: Page) => page.locator(".bzpg:not(.gh):not(.under)");

describe("Bots", () => {
  it("makes a bot, talks with it, hides it, opens its pages and deletes it", async () => {
    const page = await open({ width: 1280, height: 820 });
    const errors: Error[] = [];
    page.on("pageerror", (err) => errors.push(err));

    // From the side bar: Hermes is there the first time, pinned, with no unread badge.
    const entry = page.locator(".drawer .ni", { hasText: "Bots" });
    await entry.click();
    await page.waitForURL(/\/bots$/);
    await shown(page).locator(".bzpin", { hasText: "Hermes" }).waitFor();
    expect(await entry.locator(".cnt").count()).toBe(0);

    // A new bot: named, made, and its conversation opened; creating it adds no unread badge.
    await page.getByRole("button", { name: "Nouveau bot" }).click();
    const sheet = page.getByRole("dialog", { name: "Créer un nouveau bot" });
    await sheet.getByLabel("Nom du bot").fill("Nova");
    await sheet.getByRole("button", { name: "Créer", exact: true }).click();
    await page.waitForURL(/\/b\/[^/]+$/);
    await shown(page).locator(".bzwho", { hasText: "Nova" }).waitFor();
    await page.getByText("Nova est créé").waitFor();
    expect(await entry.locator(".cnt").count()).toBe(0);
    // Its Hermes profile is made behind its conversation, « se prépare sur le PC » meanwhile:
    // slower than the page on a Windows runner.
    await shown(page).locator(".bzsetup").waitFor({ state: "detached" });
    expect(existsSync(path.join(hermesHome, "profiles", "nova"))).toBe(true);

    // It answers, and what it asks to do waits above its field.
    const field = shown(page).getByRole("textbox", { name: "Message" });
    await field.fill("Bonjour Nova");
    await field.press("Enter");
    await shown(page).locator(".bzm", { hasText: "Tu m'as demandé" }).waitFor();
    const card = shown(page).locator(".bzdock .dc");
    await card.waitFor();
    await card.getByRole("button", { name: "Refuser" }).click();
    await shown(page).getByText("D'accord, je ne touche à rien.").waitFor();
    await shown(page).getByText("Refusé : Modifier src/app.ts").waitFor();
    await card.waitFor({ state: "detached" });

    // Back on the list: its last words under its name. Marking unread updates the sidebar badge;
    // hiding an unread bot removes it from the badge until unhidden, and opening reads it.
    await shown(page).getByRole("button", { name: "Retour" }).click();
    await page.waitForURL(/\/bots$/);
    const row = shown(page).locator(".bzrow", { hasText: "Nova" });
    await row.getByText("D'accord, je ne touche à rien.").waitFor();
    expect(await entry.locator(".cnt").count()).toBe(0);
    await row.click({ button: "right" });
    await page
      .getByRole("menu", { name: "Actions de Nova" })
      .getByText("Marquer comme non lu")
      .click();
    await row.locator(".bzdot").waitFor();
    await expect.poll(() => entry.locator(".cnt.w").textContent()).toBe("1");
    expect(await entry.locator(".cnt.w").getAttribute("aria-label")).toBe("1 message non lu");
    await row.click({ button: "right" });
    await page.getByRole("menu", { name: "Actions de Nova" }).getByText("Masquer").click();
    await row.waitFor({ state: "detached" });
    await expect.poll(() => entry.locator(".cnt").count()).toBe(0);
    await shown(page)
      .getByRole("button", { name: /Discussions masquées/ })
      .click();
    await page.waitForURL(/\/bots\/masquees$/);
    await shown(page).locator(".bzhb", { hasText: "Nova" }).locator(".bzdot").waitFor();
    await shown(page).getByRole("button", { name: "Ne plus masquer" }).click();
    await page.waitForURL(/\/bots$/);
    await shown(page).locator(".bzrow", { hasText: "Nova" }).waitFor();
    await expect.poll(() => entry.locator(".cnt.w").textContent()).toBe("1");
    // A pinned bot marked unread shows its dot too and increments the badge.
    const hermesPin = shown(page).locator(".bzpin", { hasText: "Hermes" });
    await hermesPin.click({ button: "right" });
    await page
      .getByRole("menu", { name: "Actions de Hermes" })
      .getByText("Marquer comme non lu")
      .click();
    await hermesPin.locator(".bzdot").waitFor();
    await expect.poll(() => entry.locator(".cnt.w").textContent()).toBe("2");
    expect(await entry.locator(".cnt.w").getAttribute("aria-label")).toBe("2 messages non lus");
    await hermesPin.click({ button: "right" });
    await page
      .getByRole("menu", { name: "Actions de Hermes" })
      .getByText("Marquer comme lu")
      .click();
    await hermesPin.locator(".bzdot").waitFor({ state: "detached" });
    await expect.poll(() => entry.locator(".cnt.w").textContent()).toBe("1");

    // Its profile and its routines, one of which Hermes keeps for it.
    const cron = path.join(hermesHome, "profiles", "nova", "cron");
    mkdirSync(cron, { recursive: true });
    writeFileSync(
      path.join(cron, "jobs.json"),
      JSON.stringify({
        jobs: [
          {
            id: "job1",
            name: "Veille du matin",
            prompt: "Résume les nouvelles du jour.",
            schedule: { kind: "cron", expr: "0 7 * * *" },
            schedule_display: "0 7 * * *",
            enabled: true,
          },
        ],
      }),
    );
    await shown(page).locator(".bzrow", { hasText: "Nova" }).click();
    await expect.poll(() => entry.locator(".cnt").count()).toBe(0);
    await shown(page).getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menu", { name: "Actions de Nova" }).getByText("Voir le profil").click();
    await page.waitForURL(/\/profil$/);
    await shown(page)
      .getByRole("button", { name: /Routines/ })
      .click();
    await page.waitForURL(/\/routines$/);
    await shown(page).getByText("Veille du matin").click();
    await page.waitForURL(/\/routines\/job1$/);
    await shown(page).getByText("Résume les nouvelles du jour.").waitFor();
    await shown(page).getByRole("button", { name: "Lancer maintenant" }).click();
    await page.getByText("« Veille du matin » se lance").waitFor();

    // « Back » climbs the pages one by one, as the browser's own does.
    await page.goBack();
    await page.waitForURL(/\/routines$/);
    await shown(page).getByRole("button", { name: "Retour" }).click();
    await page.waitForURL(/\/profil$/);

    // Deleted from its profile: its Hermes profile goes, the list is shown.
    await shown(page).getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menu", { name: "Actions de Nova" }).getByText("Supprimer").click();
    await page
      .getByRole("alertdialog", { name: "Supprimer Nova ?" })
      .getByRole("button", { name: "Supprimer", exact: true })
      .click();
    await page.waitForURL(/\/bots$/);
    await page.getByText("Nova supprimé").waitFor();
    await shown(page).locator(".bzrow", { hasText: "Nova" }).waitFor({ state: "detached" });
    await expect.poll(() => existsSync(path.join(hermesHome, "profiles", "nova"))).toBe(false);
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it("keeps what is written while a bot waits for an answer, finds its words, and takes a page as a scan", async () => {
    const page = await open({ width: 1280, height: 820 });
    const errors: Error[] = [];
    page.on("pageerror", (err) => errors.push(err));
    await page.goto(routeUrl("/bots"));
    await page.getByRole("button", { name: "Nouveau bot" }).click();
    const sheet = page.getByRole("dialog", { name: "Créer un nouveau bot" });
    await sheet.getByLabel("Nom du bot").fill("Lumen");
    await sheet.getByRole("button", { name: "Créer", exact: true }).click();
    await shown(page).locator(".bzwho", { hasText: "Lumen" }).waitFor();
    await shown(page).locator(".bzsetup").waitFor({ state: "detached" });

    // It asks before it acts. What is written meanwhile waits for the end of its turn, and
    // « Arrêter » is there: it used to be refused by the server, and lost.
    const field = shown(page).getByRole("textbox", { name: "Message" });
    await field.fill("Range mes notes");
    await field.press("Enter");
    const card = shown(page).locator(".bzdock .dc");
    await card.waitFor();
    await field.fill("Et préviens-moi ensuite");
    await field.press("Enter");
    await shown(page).locator(".bzm.mine.q", { hasText: "Et préviens-moi ensuite" }).waitFor();
    expect(await field.inputValue()).toBe("");
    await shown(page).getByRole("button", { name: "Arrêter" }).waitFor();
    await card.getByRole("button", { name: "Autoriser cette fois" }).click();
    await shown(page).getByText("C'est fait, la réponse vaut 42.").waitFor();
    // Its answer given, the message that waited leaves in its turn: the bot reads it.
    await shown(page).locator(".bzm:not(.mine)", { hasText: "Et préviens-moi ensuite" }).waitFor();
    await card.getByRole("button", { name: "Refuser" }).click();
    await shown(page).getByText("D'accord, je ne touche à rien.").waitFor();
    await card.waitFor({ state: "detached" });

    // Its words are found from three letters, as the server looks for them: two said « rien »
    // whatever the conversation held.
    await shown(page).getByRole("button", { name: "Actions" }).click();
    await page
      .getByRole("menu", { name: "Actions de Lumen" })
      .getByText("Rechercher dans la conversation")
      .click();
    const find = shown(page).getByRole("searchbox", { name: "Rechercher dans la conversation" });
    await find.fill("vaut 42");
    const hits = shown(page).locator(".bzhits");
    await hits.getByRole("option").first().waitFor();
    await find.fill("42");
    await hits.waitFor({ state: "detached" });
    await find.fill("vaut 42");
    await hits.getByRole("option").first().click();
    await shown(page).locator(".bzm.hit", { hasText: "la réponse vaut 42" }).waitFor();
    await shown(page).getByRole("button", { name: "Fermer la recherche" }).click();

    // « + » as the mockup has it: over the left end of the field, wherever the field is on a
    // wide screen, once it has finished opening.
    await shown(page).getByRole("button", { name: "Ajouter" }).click();
    const entries = await page.locator(".bzadd .bzmi").allInnerTexts();
    expect(entries.map((text) => text.trim())).toEqual([
      "Photo ou vidéo",
      "Prendre une photo",
      "Scanner",
      "Choisir un fichier",
    ]);
    await expect
      .poll(
        async () => {
          const menu = (await page.locator(".bzadd").boundingBox())!;
          const box = (await shown(page).locator(".bzcmp").boundingBox())!;
          return (
            Math.abs(menu.x - box.x) <= 1 &&
            Math.abs(menu.y + menu.height - box.y - box.height) <= 1
          );
        },
        { timeout: 5000 },
      )
      .toBe(true);

    // The photo of a page, half of it in a shadow, is joined as a scan: named as one, its
    // paper white all over.
    const photo = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 480;
      canvas.height = 360;
      const g = canvas.getContext("2d")!;
      g.fillStyle = "#3a2a1e";
      g.fillRect(0, 0, 480, 360);
      const light = g.createLinearGradient(60, 0, 420, 0);
      light.addColorStop(0, "#f0ebe0");
      light.addColorStop(1, "#8a8781");
      g.fillStyle = light;
      g.fillRect(60, 30, 360, 300);
      g.fillStyle = "#2e2e2e";
      for (let y = 60; y < 300; y += 18) g.fillRect(84, y, 312, 3);
      return canvas.toDataURL("image/png").split(",")[1]!;
    });
    const chooser = page.waitForEvent("filechooser");
    await page.locator(".bzadd .bzmi", { hasText: "Scanner" }).click();
    await (
      await chooser
    ).setFiles({
      name: "IMG_0042.png",
      mimeType: "image/png",
      buffer: Buffer.from(photo, "base64"),
    });
    const scan = shown(page).locator(".bzatt span", {
      hasText: /Scan \d{4}-\d{2}-\d{2} \d{2}h\d{2}\.jpg/,
    });
    await scan.waitFor();
    await shown(page).locator(".bzatt span.busy").waitFor({ state: "detached" });
    const seen = await scan.locator("img").evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const g = canvas.getContext("2d")!;
      g.drawImage(img, 0, 0);
      const luma = (x: number, y: number) => {
        const [r, green, b] = g.getImageData(x, y, 1, 1).data;
        return (r! * 77 + green! * 150 + b! * 29) >> 8;
      };
      return {
        size: [canvas.width, canvas.height],
        lit: luma(70, 45),
        shadowed: luma(410, 45),
        writing: luma(240, 61),
        table: luma(20, 20),
      };
    });
    expect(seen.size).toEqual([480, 360]);
    expect(seen.lit).toBeGreaterThanOrEqual(236);
    expect(seen.shadowed).toBeGreaterThanOrEqual(232);
    expect(seen.writing).toBeLessThan(110);
    expect(seen.table).toBeLessThan(60);
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it("on a phone, goes back by a swipe from the edge, and opens a bot's menu by a long press", async () => {
    const page = await open({ width: 390, height: 844 }, true);
    const errors: Error[] = [];
    page.on("pageerror", (err) => errors.push(err));
    await page.goto(routeUrl("/bots"));
    const hermes = shown(page).locator(".bzpin", { hasText: "Hermes" });
    await hermes.waitFor();

    // A long press on Hermes: his menu, with his last words above it.
    const box = (await hermes.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.getByRole("menu", { name: "Actions de Hermes" }).waitFor();
    await page.mouse.up();
    // The press opened the menu only, not his conversation.
    expect(page.url()).toMatch(/\/bots$/);
    // Hermes keeps his name: no « Renommer », no « Masquer ».
    const menu = page.getByRole("menu", { name: "Actions de Hermes" });
    expect(await menu.getByText("Renommer").count()).toBe(0);
    expect(await menu.getByText("Masquer").count()).toBe(0);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });

    // His conversation, then back by a swipe from the left edge.
    await hermes.click();
    await page.waitForURL(/\/b\/hermes$/);
    await shown(page).locator(".bzwho", { hasText: "Hermes" }).waitFor();
    // The list has slid away under it: a swipe waits for that.
    await page.locator(".bzpg.gh").waitFor({ state: "detached" });
    // His conversation is empty: only its field, no big mascot in the middle (he had it removed).
    const chat = shown(page).locator(".bzscroll.chat");
    await shown(page).getByRole("textbox", { name: "Message" }).waitFor();
    expect(await chat.locator(".bzm").count()).toBe(0);
    expect(await chat.locator(".bl").count()).toBe(0);
    await page.mouse.move(6, 420);
    await page.mouse.down();
    for (let x = 20; x <= 300; x += 20) await page.mouse.move(x, 422);
    await page.mouse.up();
    await page.waitForURL(/\/bots$/);
    await shown(page).locator(".bzpin", { hasText: "Hermes" }).waitFor();
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it("on a phone, the « Bots » tab lists the bots above it and opens one, or all of them", async () => {
    const page = await open({ width: 390, height: 844 }, true);
    const errors: Error[] = [];
    page.on("pageerror", (err) => errors.push(err));
    await page.goto(routeUrl("/"));
    const tabs = page.getByRole("navigation", { name: "Sections" });
    // Four tabs, Bots between Projets and Artefacts.
    expect(await tabs.getByRole("button").allInnerTexts()).toEqual([
      "Nouveau",
      "Projets",
      "Bots",
      "Artefacts",
    ]);
    await tabs.getByRole("button", { name: "Bots" }).tap();
    const list = page.getByRole("menu", { name: "Bots" });
    await list.getByRole("menuitem", { name: /^Hermes/ }).tap();
    await page.waitForURL(/\/b\/hermes$/);
    await shown(page).locator(".bzwho", { hasText: "Hermes" }).waitFor();

    await page.goto(routeUrl("/"));
    await tabs.getByRole("button", { name: "Projets" }).tap();
    await page.getByRole("menu", { name: "Projets" }).waitFor();
    await tabs.getByRole("button", { name: "Bots" }).tap();
    await list.getByRole("menuitem", { name: "Tous les bots" }).tap();
    await page.waitForURL(/\/bots$/);
    await shown(page).locator(".bzpin", { hasText: "Hermes" }).waitFor();
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it("on a phone, keeps « Tous les bots » working even when the bots list chunk cannot be fetched", async () => {
    const page = await open({ width: 390, height: 844 }, true);
    const errors: Error[] = [];
    page.on("pageerror", (err) => errors.push(err));
    await page.route(/\/assets\/BotsTabList-[^/]+\.js/, (route) =>
      route.fulfill({ status: 404, headers: { "cache-control": "no-store" }, body: "" }),
    );
    await page.goto(routeUrl("/"));
    const tabs = page.getByRole("navigation", { name: "Sections" });
    await tabs.getByRole("button", { name: "Bots" }).tap();
    const list = page.getByRole("menu", { name: "Bots" });
    await list.getByRole("menuitem", { name: "Tous les bots" }).tap();
    await page.waitForURL(/\/bots$/);
    await shown(page).locator(".bzpin", { hasText: "Hermes" }).waitFor();
    expect(errors).toEqual([]);
    await page.context().close();
  });
});
