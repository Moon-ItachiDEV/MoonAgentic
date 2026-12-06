// « /revue » in the built app: a pull request read by several agents at once, against a real
// server, the demo agents and a stand-in `gh`.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composerOf, type E2eEnv, git, initE2eGitRepo, shots, startE2e } from "./harness.ts";
import { standIn } from "./stand-in.ts";
import * as ui from "./ui.ts";

const { addProject, byBtn, byDlg, byOpt, byRadio, byRegion, poll, ready, say, shot } = ui;
let env: E2eEnv;
let repo: string;

beforeAll(async () => {
  env = await startE2e({
    prefix: "moonagentic-review-e2e-",
    env: { MOONAGENTIC_DEMO_DELAY_MS: shots ? "120" : "5" },
    prepare: ({ dir }) => {
      repo = path.join(dir, "demo");
      const bin = path.join(dir, "bin");
      mkdirSync(bin, { recursive: true });
      initE2eGitRepo(repo, { "src/answer.ts": "export const answer = 41;\n" });
      git(repo, "remote", "add", "origin", "https://github.com/moon/demo.git");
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
      standIn(
        bin,
        "gh",
        [
          "import { readFileSync } from 'node:fs';",
          "if (process.argv.slice(2, 4).join(' ') !== 'pr view') process.exit(1);",
          `process.stdout.write(readFileSync(${JSON.stringify(path.join(dir, "pr.json"))}));\n`,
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
      await addProject(page, repo);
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
