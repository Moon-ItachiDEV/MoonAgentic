// « /revue » in the built app: a pull request read by several agents at once, against a real
// server, the demo agents and a stand-in `gh`.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composerOf, type E2eEnv, git, initE2eGitRepo, shots, startE2e } from "./harness.ts";
import { standIn } from "./stand-in.ts";
import * as ui from "./ui.ts";

const { addProject, byBtn, byDlg, byOpt, byRadio, byRegion, poll, ready, say, shot } = ui;
let env: E2eEnv;
let repo: string;
let ghLog: string;

beforeAll(async () => {
  env = await startE2e({
    prefix: "moonagentic-review-e2e-",
    env: { MOONAGENTIC_DEMO_DELAY_MS: shots ? "120" : "5" },
    prepare: ({ dir }) => {
      repo = path.join(dir, "demo");
      ghLog = path.join(dir, "gh-api.json");
      const bin = path.join(dir, "bin");
      mkdirSync(bin, { recursive: true });
      initE2eGitRepo(repo, { "src/answer.ts": "export const answer = 41;\n" });
      git(repo, "remote", "add", "origin", "https://github.com/moon/demo.git");
      // The gh stand-in supplies the PR and both commits are local. Keep the base
      // refresh from waiting on a real HTTPS fetch of the fictitious repository.
      git(repo, "config", "protocol.https.allow", "never");
      git(repo, "checkout", "-q", "-b", "answer");
      writeFileSync(
        path.join(repo, "src/answer.ts"),
        "export const answer = 42;\nexport const check = (n: number) => n === answer;\n",
      );
      git(repo, "commit", "-q", "-am", "La réponse");
      const head = git(repo, "rev-parse", "HEAD");
      git(repo, "checkout", "-q", "main");
      writeFileSync(
        path.join(dir, "pr.json"),
        JSON.stringify({
          number: 42,
          url: "https://github.com/moon/demo/pull/42",
          title: "Donne enfin la bonne réponse",
          state: "OPEN",
          isDraft: false,
          mergeable: "MERGEABLE",
          mergeStateStatus: "CLEAN",
          headRefOid: head,
          baseRefName: "main",
          statusCheckRollup: [],
        }),
      );
      writeFileSync(ghLog, JSON.stringify({ comments: [], statuses: [] }));
      standIn(
        bin,
        "gh",
        [
          "import { readFileSync, writeFileSync } from 'node:fs';",
          "const args = process.argv.slice(2);",
          `const prPath = ${JSON.stringify(path.join(dir, "pr.json"))};`,
          `const logPath = ${JSON.stringify(ghLog)};`,
          "if (args.slice(0, 2).join(' ') === 'pr view') {",
          "  process.stdout.write(readFileSync(prPath));",
          "  process.exit(0);",
          "}",
          "if (args[0] === 'pr' && args[1] === 'list') {",
          "  process.stdout.write('[]');",
          "  process.exit(0);",
          "}",
          "if (args[0] === 'api') {",
          "  const log = JSON.parse(readFileSync(logPath, 'utf8'));",
          "  if (args.includes('POST') && args.some((a) => a.includes('/issues/42/comments'))) {",
          "    const payload = JSON.parse(readFileSync(0, 'utf8'));",
          "    const item = { id: 701, body: payload.body, html_url: 'https://github.com/moon/demo/pull/42#issuecomment-701' };",
          "    log.comments.push(item);",
          "    writeFileSync(logPath, JSON.stringify(log));",
          "    process.stdout.write(JSON.stringify(item));",
          "    process.exit(0);",
          "  }",
          "  if (args.some((a) => a.includes('/issues/42/comments'))) {",
          "    process.stdout.write(JSON.stringify(log.comments));",
          "    process.exit(0);",
          "  }",
          "  if (args.includes('POST') && args.some((a) => a.includes('/statuses/'))) {",
          "    log.statuses.push(args);",
          "    writeFileSync(logPath, JSON.stringify(log));",
          "    process.stdout.write('{}');",
          "    process.exit(0);",
          "  }",
          "}",
          "process.exit(1);",
        ].join("\n"),
      );
      return { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` };
    },
  });
});
afterAll(() => env?.stop());

describe("/revue", () => {
  it("has three agents read the pull request and shows their findings put together", () =>
    ui.withPage(env, { viewport: { width: 1280, height: 860 } }, async (page, errors) => {
      const card = byRegion(page, "Revue de la PR #42");
      const snap = async (name: string) => {
        await shot(page, name);
        if (!shots) return;
        await page.waitForTimeout(400);
        await card.screenshot({ path: path.join(shots, `${name}-carte.png`) });
      };
      await addProject(page, repo, false);
      // Toggle « Relire automatiquement les PR » in project settings and check it stays on.
      await byBtn(page, "Paramètres du projet").click();
      const settings = byDlg(page, "Paramètres du projet");
      await byBtn(settings, "Environnement").click();
      const autoToggle = settings.getByRole("switch", { name: "Relire automatiquement les PR" });
      await autoToggle.waitFor();
      expect(await autoToggle.getAttribute("aria-checked")).toBe("false");
      await autoToggle.click();
      await poll(() => autoToggle.getAttribute("aria-checked")).toBe("true");
      await page.keyboard.press("Escape");
      await ui.directThread(page);
      await ready(page);
      await composerOf(page).fill("/rev");
      await byOpt(page, /revue/).first().waitFor();
      await say(page, "/revue 42");
      const dialog = byDlg(page, "Relire une PR");
      await dialog.waitFor();
      expect(await dialog.getByLabel("Numéro ou adresse de la PR").inputValue()).toBe("42");
      const pick = async (label: string, agent: string, model: RegExp) => {
        await byBtn(dialog, new RegExp(`^${label} : `)).click();
        const sheet = byDlg(page, label, true);
        const all = byBtn(sheet, "Tous", true);
        const wanted = byRadio(sheet.getByRole("group", { name: agent, exact: true }), model);
        await poll(async () => {
          if (await wanted.count()) return true;
          if (await all.count()) await all.click();
          return false;
        }).toBe(true);
        await wanted.click();
      };
      await pick("Relecteur OpenAI", "Agent de démo", /^Démo rapide/);
      await pick("Relecteur Anthropic", "Second agent de démo", /^Démo précis/);
      await pick("Relecteur Google", "Second agent de démo", /^Démo rapide/);
      await pick("Arbitre", "Agent de démo", /^Démo précis/);
      await shot(page, "r1-dialogue");
      const ink = async (name: string) => {
        const png = await dialog.locator(".rvsr b", { hasText: name }).first().screenshot();
        return page.evaluate(async (b64) => {
          const img = new Image();
          img.src = `data:image/png;base64,${b64}`;
          await img.decode();
          const canvas = document.createElement("canvas");
          [canvas.width, canvas.height] = [img.width, img.height];
          const draw = canvas.getContext("2d")!;
          draw.drawImage(img, 0, 0);
          const data = draw.getImageData(0, 0, img.width, img.height).data;
          let dark = 0;
          for (let i = 0; i < data.length; i += 4)
            if (data[i]! + data[i + 1]! + data[i + 2]! < 300) dark++;
          return dark;
        }, png.toString("base64"));
      };
      await byBtn(dialog, /^Relecteur Anthropic : /).hover();
      await page.waitForTimeout(150);
      expect(await ink("Démo précis")).toBeGreaterThan(20);
      await byBtn(dialog, "Lancer la revue").click();
      await card.waitFor();
      await card.getByText("Donne enfin la bonne réponse").waitFor();
      await snap("r2-en-cours");
      // Then they weigh each other's points, and the judge settles the one still disputed.
      const head = card.locator(".vfhd");
      await head.getByText("Verdict", { exact: true }).waitFor({ timeout: 30_000 });
      await head.getByText(/^\d+ points? · /).waitFor();
      await card.getByText("1 tranché").waitFor();
      await card.getByText(/\d+ confirmés?/).waitFor();
      const points = card.locator(".vff");
      const ruled = points.filter({ hasText: "Tranché par" });
      expect(await ruled.getAttribute("aria-label")).toMatch(/^Mineur : /);
      // Lines 1 and 2 of the file changed are one point, seen by all three, worst first.
      const first = points.first();
      expect(await first.getAttribute("aria-label")).toMatch(/^Critique : /);
      expect(await first.locator(".m .mono").textContent()).toBe("src/answer.ts:1");
      await first.getByText("3 sur 3").waitFor();
      await first.click();
      await first.getByText(/Gravité discutée/).waitFor();
      await ruled.click();
      await ruled
        .getByText(/pas d'accord/)
        .first()
        .waitFor();
      await snap("r4-synthese");
      await byBtn(card, "Avis et preuves").click();
      const proof = byDlg(page, "Avis et preuves");
      await proof
        .getByText(/Modèle commun avec/)
        .first()
        .waitFor();
      await byBtn(proof, "Justifier le point 1", true).click();
      const keep = byBtn(proof, "Retenir comme bloquant");
      expect(await keep.isDisabled()).toBe(true);
      await proof
        .getByLabel("Justification humaine")
        .fill("Reproduit dans le test local du total sur le commit sélectionné.");
      await proof.getByLabel("Test reproduit, si disponible").fill("somme.test.ts");
      await keep.click();
      await proof.getByText("Décision enregistrée").waitFor();
      await byBtn(proof, "Fermer", true).click();
      // Publishing from the review card posts the synthesis comment via stdin and the MoonAgentic Review status.
      await byBtn(card, "Publier sur GitHub").click();
      const publishedLink = card.getByRole("link", { name: "Publiée sur GitHub" });
      await publishedLink.waitFor({ timeout: 10_000 });
      expect(await publishedLink.getAttribute("href")).toBe(
        "https://github.com/moon/demo/pull/42#issuecomment-701",
      );
      const recorded = JSON.parse(readFileSync(ghLog, "utf8")) as {
        comments: { body: string }[];
        statuses: string[][];
      };
      expect(recorded.comments).toHaveLength(1);
      expect(recorded.comments[0]!.body).toContain("<!-- moonagentic-review -->");
      expect(recorded.comments[0]!.body).toContain("src/answer.ts:1");
      expect(recorded.comments[0]!.body).toContain("Décision humaine");
      expect(recorded.comments[0]!.body).not.toContain("Reproduit dans le test local");
      expect(recorded.statuses).toHaveLength(1);
      expect(recorded.statuses[0]).toContain("context=MoonAgentic Review");
      expect(recorded.statuses[0]).toContain("state=failure");
      // A touch on a reviewer keeps only its points, until the chip lets them all back.
      const rows = card.locator(".vfrb");
      await rows.first().click();
      expect(await rows.first().getAttribute("aria-pressed")).toBe("true");
      await byBtn(card, "Voir tous les points").click();
      expect(await rows.first().getAttribute("aria-pressed")).toBe("false");
      // Each reviewer has its own thread, which leads back to the review.
      await byBtn(card, /^Ouvrir le fil de /)
        .first()
        .click();
      await page.waitForURL((u) => u.pathname.startsWith("/t/"));
      await byBtn(page, /Relecteur de la « Revue de la PR #42 »/).click();
      await card.waitFor();
      await page.emulateMedia({ colorScheme: "dark" });
      await snap("r5-synthese-sombre");
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize(ui.IPHONE.viewport);
      await page.reload();
      await card.locator(".vfhd").getByText("Verdict", { exact: true }).waitFor();
      expect(await ui.scrollWidth(page)).toBeLessThanOrEqual(390);
      await snap("r6-mobile");
      expect(errors).toEqual([]);
    }));
});
