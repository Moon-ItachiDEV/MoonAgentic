// Skills installed from the app, in the built app against a real server: listed, given to
// other agents, removed, and installed by a command shown before it runs.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { type E2eEnv, startE2e } from "./harness.ts";
import * as ui from "./ui.ts";

const { byBtn, byChoice, byDlg, byItem, byRegion, bySwitch, DESK, gone, IPHONE, poll, withPage } =
  ui;

let env: E2eEnv;
let dir: string;
let home: string;

const skillMd = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;
const nodeLine = (lines: string[]) => {
  const script = path.join(mkdtempSync(path.join(dir, "script-")), "steps.mjs");
  writeFileSync(script, `${lines.join("\n")}\n`);
  return `"${process.execPath}" "${script}"`;
};
const askLine = (prompt: string) => [
  `process.stdout.write(${JSON.stringify(prompt)});`,
  "let answer = ''; process.stdin.setEncoding('utf8');",
  "for await (const chunk of process.stdin) { answer += chunk; if (answer.includes('\\n')) break; }",
  "answer = answer.trim();",
];
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

beforeAll(async () => {
  env = await startE2e({
    prefix: "moonagentic-skills-e2e-",
    prepare: (ctx) => {
      ({ dir, home } = ctx);
      put(path.join(home, ".claude/skills/pdf/SKILL.md"), skillMd("pdf", "Lire des PDF"));
      put(path.join(dir, "Alpha/.agents/skills/docx/SKILL.md"), skillMd("docx", "Écrire du Word"));
      mkdirSync(ctx.dataDir, { recursive: true });
      const store = new Store(path.join(ctx.dataDir, "state.sqlite"));
      store.addProject({ id: "alpha", name: "Alpha", path: path.join(dir, "Alpha"), createdAt: 0 });
      store.close();
      return { HERMES_HOME: path.join(home, ".hermes") };
    },
  });
});
afterAll(() => env?.stop());

const SIZES = {
  desk: DESK.viewport,
  ipad: { width: 1024, height: 768 },
  phone: IPHONE.viewport,
} as const;
const shot = (page: Page, name: string) => ui.shot(page, name, 600);
const lines = (card: Locator) =>
  card
    .locator("small")
    .allTextContents()
    .then((t) => t.join(" | "));
const trust = (page: Page) =>
  bySwitch(byDlg(page, "Lancer la commande ?"), "Je sais d'où vient cette commande").click();
const hangScript = () =>
  nodeLine(["console.log('Detected harnesses:');", "setTimeout(() => {}, 60_000);"]);

async function openSkills(page: Page) {
  await page.goto(env.url);
  await page.locator("#scr").waitFor();
  await page.goto(new URL("/reglages/skills", env.url).toString());
  const region = byRegion(page, "Skills");
  await byBtn(region, "Installer une skill").waitFor();
  return region;
}
const withSkillsPage = (
  viewport: (typeof SIZES)[keyof typeof SIZES],
  fn: (page: Page, region: Locator) => Promise<void>,
  beforeOpen?: (page: Page) => Promise<void>,
) =>
  withPage(env, { viewport, raw: true }, async (page) => {
    if (beforeOpen) await beforeOpen(page);
    await fn(page, await openSkills(page));
  });

async function startCommand(
  page: Page,
  container: Locator,
  cmd: string,
  opts: { launch?: "click" | "dblclick" | false; inspect?: (ask: Locator) => Promise<void> } = {},
) {
  await byBtn(container, "Installer une skill").click();
  await byItem(page, "Par commande").click();
  const pop = byDlg(page, "Par commande");
  await pop.getByLabel("Commande").fill(cmd);
  await byBtn(pop, "Voir ce qui va tourner").click();
  const ask = byDlg(page, "Lancer la commande ?");
  if (opts.inspect) await opts.inspect(ask);
  if (opts.launch !== false) {
    await trust(page);
    const btn = byBtn(ask, "Lancer");
    if (opts.launch === "dblclick") await btn.dblclick();
    else await btn.click();
  }
  return ask;
}

async function slowToServer(page: Page, type: string, ms: number) {
  const held = new Set<ReturnType<typeof setTimeout>>();
  page.once("close", () => held.forEach(clearTimeout));
  await page.routeWebSocket(/\/ws/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      if (typeof message === "string" && message.includes(`"type":"${type}"`)) {
        const timer = setTimeout(() => {
          held.delete(timer);
          server.send(message);
        }, ms);
        held.add(timer);
      } else server.send(message);
    });
  });
}

describe("skills", () => {
  it("lists the skills of every project and of a project, and gives one to another agent", () =>
    withSkillsPage(
      SIZES.desk,
      async (page, region) => {
        const pdf = byBtn(region, /^pdf/);
        await pdf.waitFor();
        expect(await lines(pdf)).toBe("Claude Code | Trouvée sur le PC");
        expect(await lines(byBtn(region, /^docx/))).toBe("Codex | Alpha · Trouvée sur le PC");
        await byBtn(byRegion(region, "Documents"), /^pdf/).waitFor();
        await shot(page, "skills-desk");
        await pdf.click();
        const pop = byDlg(page, "pdf");
        await pop.waitFor();
        expect((await pop.boundingBox())!.y).toBeGreaterThan((await pdf.boundingBox())!.y);
        await shot(page, "skill-detail-desk");
        await bySwitch(pop, "Codex").click();
        await poll(() => existsSync(path.join(home, ".agents/skills/pdf/SKILL.md"))).toBe(true);
        await poll(() => lines(pdf)).toBe("Claude Code, Codex | Trouvée sur le PC");
        await bySwitch(pop, "Claude Code").click();
        await poll(() => lines(pdf)).toBe("Codex | Trouvée sur le PC");
        expect(existsSync(path.join(home, ".claude/skills/pdf"))).toBe(false);
        await poll(() => bySwitch(pop, "Claude Code").isDisabled()).toBe(false);
        expect(await bySwitch(pop, "Codex").isDisabled()).toBe(true);
        await byBtn(pop, /^Projets/).click();
        await byChoice(page, "Alpha").click();
        await poll(() => existsSync(path.join(dir, "Alpha/.agents/skills/pdf/SKILL.md"))).toBe(
          true,
        );
        await poll(() => pop.isVisible()).toBe(false);
        const moved = byBtn(region, /^pdf/);
        await moved.click();
        const again = byDlg(page, "pdf");
        await byBtn(again, "Retirer cette skill").click();
        await byBtn(again, "Retirer pdf").click();
        await gone(moved);
        expect(existsSync(path.join(dir, "Alpha/.agents/skills/pdf"))).toBe(false);
      },
      (page) => slowToServer(page, "skills.setAgents", 300),
    ));

  it.each(Object.entries(SIZES))(
    "installs by a command shown before it runs, and answers it (%s)",
    (device, size) =>
      withSkillsPage(size, async (page, region) => {
        const name = `demo-${device}`;
        const command = nodeLine([
          "import { mkdirSync, writeFileSync } from 'node:fs';",
          ...askLine("Ok to proceed? (y) "),
          `mkdirSync('.claude/skills/${name}', { recursive: true });`,
          `writeFileSync('.claude/skills/${name}/SKILL.md', '---\\ndescription: Démo\\n---\\n');`,
          "console.log('got ' + answer);",
        ]);
        await startCommand(page, region, command, {
          inspect: async (ask) => {
            await ask.getByText(home, { exact: true }).waitFor();
            await ask.getByText("Script tiers").waitFor();
            expect(await byBtn(ask, "Lancer").isDisabled()).toBe(true);
            expect(existsSync(path.join(home, ".claude/skills", name))).toBe(false);
          },
        });
        const running = byDlg(page, "Installation");
        const answer = running.getByLabel("Réponse au script");
        await answer.waitFor();
        await shot(page, `skill-cours-${device}`);
        await answer.fill("y");
        await byBtn(running, "Envoyer").click();
        const done = byDlg(page, "Terminée");
        await done.getByText("Skills ajoutées").waitFor();
        await done.locator(".it", { hasText: name }).getByText("Nouvelle").waitFor();
        await done.getByText("got y").waitFor();
        await shot(page, `skill-fin-${device}`);
        await byBtn(done, "Terminé").click();
        const card = byBtn(region, new RegExp(`^${name}`));
        expect(await lines(card)).toBe("Claude Code | à l'instant · Commande");
        expect(readFileSync(path.join(home, ".claude/skills", name, "SKILL.md"), "utf8")).toContain(
          "Démo",
        );
      }),
  );

  it("starts a command once when « Lancer » is pressed twice, and keeps its window while it runs", () =>
    withSkillsPage(SIZES.desk, async (page, region) => {
      const cmd = nodeLine([
        "import { appendFileSync } from 'node:fs';",
        "appendFileSync('compte.txt', 'x\\n');",
        ...askLine("Encore ? "),
        "console.log('fin');",
      ]);
      await startCommand(page, region, cmd, { launch: "dblclick" });
      const running = byDlg(page, "Installation");
      await running.getByLabel("Réponse au script").waitFor();
      await byBtn(region, "Installer une skill").click();
      await page.waitForTimeout(400);
      expect(await running.isVisible()).toBe(true);
      await running.getByLabel("Réponse au script").fill("n");
      await byBtn(running, "Envoyer").click();
      await byDlg(page, "Terminée").getByText("fin").waitFor();
      await page.waitForTimeout(300);
      expect(readFileSync(path.join(home, "compte.txt"), "utf8")).toBe("x\n");
    }));

  it("offers the defaults to a command that says nothing while it waits, as Impeccable does", () =>
    withSkillsPage(SIZES.desk, async (page, region) => {
      const cmd = nodeLine([
        "import { mkdirSync, writeFileSync } from 'node:fs';",
        "console.log('Detected harnesses:');",
        "let got = ''; process.stdin.setEncoding('utf8');",
        "for await (const chunk of process.stdin) got += chunk;",
        "console.log('Install target [1]: ' + JSON.stringify(got));",
        "mkdirSync('.claude/skills/muette', { recursive: true });",
        "writeFileSync('.claude/skills/muette/SKILL.md', '---\\ndescription: Muette\\n---\\n');",
      ]);
      await startCommand(page, region, cmd);
      const running = byDlg(page, "Installation");
      await running.getByText("Detected harnesses:").waitFor();
      const defaults = byBtn(running, "Choix par défaut");
      await defaults.waitFor({ timeout: 10_000 });
      await running.getByLabel("Réponse au script").waitFor();
      await shot(page, "skill-silencieuse");
      await defaults.click();
      const done = byDlg(page, "Terminée");
      await done.getByText('Install target [1]: ""').waitFor();
      await done.locator(".it", { hasText: "muette" }).getByText("Nouvelle").waitFor();
    }));

  it("says a command was stopped, not that it failed, and whether it changed anything", () =>
    withSkillsPage(SIZES.desk, async (page, region) => {
      await startCommand(page, region, hangScript());
      const running = byDlg(page, "Installation");
      await running.getByText("Detected harnesses:").waitFor();
      await byBtn(running, "Arrêter").click();
      const stopped = byDlg(page, "Arrêtée");
      await stopped.getByText("Rien de modifié").waitFor();
      await shot(page, "skill-arretee");
      expect(await stopped.getByText(/Code de sortie/).count()).toBe(0);
      await byBtn(stopped, "Terminé").click();
    }));

  it("files a skill under another usage, and sorts the cards by place or by date", () => {
    put(
      path.join(home, ".claude/skills/maquettes/SKILL.md"),
      skillMd("maquettes", "Interfaces et CSS"),
    );
    return withSkillsPage(SIZES.desk, async (page, region) => {
      await byBtn(byRegion(region, "Front-end"), /^maquettes/).click();
      await byBtn(byDlg(page, "maquettes"), /^Usage/).click();
      await byChoice(page, "Serveur").click();
      await byBtn(byRegion(region, "Serveur"), /^maquettes/).waitFor();
      await page.keyboard.press("Escape");
      await page.reload();
      await byBtn(byRegion(region, "Serveur"), /^maquettes/).waitFor();
      await shot(page, "skills-usage");
      await byBtn(region, /^Ranger/).click();
      await byChoice(page, "Par endroit").click();
      await byRegion(region, "Tous les projets").waitFor();
      await byBtn(byRegion(region, "Alpha"), /^docx/).waitFor();
      await page.reload();
      await byRegion(region, "Tous les projets").waitFor();
      await byBtn(region, /^Ranger/).click();
      await byChoice(page, "Par usage").click();
    });
  });

  it("shows a command still running when the settings are opened again, and puts it away once ended", () =>
    withSkillsPage(SIZES.desk, async (page, region) => {
      await startCommand(page, region, hangScript());
      await byDlg(page, "Installation").getByText("Detected harnesses:").waitFor();
      await page.reload();
      const again = await openSkills(page);
      const card = byBtn(again, /Detected harnesses:/);
      await card.waitFor();
      await shot(page, "skills-installation-en-cours");
      const stopped = page.locator(".sknow", { hasText: "Installation arrêtée" });
      expect(await stopped.count()).toBe(0);
      await card.click();
      const running = byDlg(page, "Installation");
      await running.getByText("Detected harnesses:").waitFor();
      await byBtn(running, "Arrêter").click();
      await byDlg(page, "Arrêtée").getByText("Rien de modifié").waitFor();
      await page.keyboard.press("Escape");
      await gone(stopped);
      await page.reload();
      await openSkills(page);
      await page.waitForTimeout(300);
      expect(await stopped.count()).toBe(0);
    }));

  it("never runs a line that hides a second command, and says why", () =>
    withSkillsPage(SIZES.desk, async (page, region) => {
      const cmd = `npx skills add owner/repo && ${nodeLine(["1"])}`;
      const ask = await startCommand(page, region, cmd, { launch: false });
      await ask.getByText("Ne sera pas lancée").waitFor();
      await ask.getByText(/Une seule commande à la fois/).waitFor();
      await shot(page, "skill-refusee");
      expect(await byBtn(ask, "Lancer").count()).toBe(0);
      await byBtn(ask, "Annuler").click();
    }));

  it("writes from the project's settings a skill just installed there", () =>
    withPage(env, DESK, async (page) => {
      await page.locator("#scr").waitFor();
      await page.goto(new URL("/p/alpha", env.url).toString());
      await byBtn(page, "Paramètres du projet").click();
      const dialog = byDlg(page, "Paramètres du projet");
      await byBtn(ui.byNav(dialog, "Sections"), "Mémoire").click();
      await byBtn(dialog, /^docx/).waitFor();
      await byBtn(dialog, "Installer une skill").click();
      await byItem(page, "Par commande").click();
      const pop = byDlg(page, "Par commande");
      await byBtn(pop, /^Projets/)
        .getByText("Alpha")
        .waitFor();
      const cmd = nodeLine([
        "import { mkdirSync, writeFileSync } from 'node:fs';",
        "mkdirSync('.claude/skills/neuve', { recursive: true });",
        "writeFileSync('.claude/skills/neuve/SKILL.md', '---\\nname: neuve\\ndescription: Neuve\\n---\\nFais ceci.\\n');",
      ]);
      await pop.getByLabel("Commande").fill(cmd);
      await byBtn(pop, "Voir ce qui va tourner").click();
      await trust(page);
      await byBtn(byDlg(page, "Lancer la commande ?"), "Lancer").click();
      await byBtn(byDlg(page, "Terminée"), "Terminé").click();
      await byBtn(dialog, /^neuve/).click();
      await byBtn(byDlg(page, "neuve"), "Modifier").click();
      await poll(() => dialog.getByLabel("Instructions").inputValue()).toContain("Fais ceci.");
    }));
});
