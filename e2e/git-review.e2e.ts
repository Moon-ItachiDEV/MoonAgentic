import { recordClip } from "./clip.ts";
// Git, review, project settings, artifacts, image attachments, and on-demand screen loading
// against the built app and a real demo server.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { png } from "./png.ts";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composerOf, type E2eEnv, git, initE2eGitRepo, startE2e, writeFiles } from "./harness.ts";
import * as ui from "./ui.ts";

const { byAlert, byBtn, byDlg, byItem, byNav, byRadio, byRegion, bySwitch, gone, poll } = ui;
const { addProject, DESK, PHONE, pickAgent, ready, say, scrollWidth, setAccess, shot } = ui;

/** The desktop shell as the page sees it: its sleep is played by `power` and `shown` events. */
function stubDesktop(page: Page) {
  return page.addInitScript(() => {
    const on = (event: string, f: (value: unknown) => void) => {
      const receive = (e: Event) => f((e as CustomEvent).detail);
      window.addEventListener(event, receive);
      return () => window.removeEventListener(event, receive);
    };
    Object.assign(window, {
      moonDesktop: {
        notify: async () => "unsupported",
        close: () => {},
        onOpen: () => {},
        onPower: (f: (s: unknown) => void) => on("power", f),
        onVisible: (f: (s: unknown) => void) => on("shown", f),
        saveView: (value: string | null) => {
          if (value) sessionStorage.setItem("view-test", value);
          else sessionStorage.removeItem("view-test");
        },
        takeView: async () => {
          const v = sessionStorage.getItem("view-test");
          sessionStorage.removeItem("view-test");
          return v;
        },
      },
    });
  });
}
const powerOf = (page: Page) => (detail: "suspend" | "resume") =>
  page.evaluate((d) => window.dispatchEvent(new CustomEvent("power", { detail: d })), detail);

describe("git, review, project settings, artifacts, images, and on-demand screens", () => {
  let env: E2eEnv;
  beforeAll(async () => {
    env = await startE2e({ prefix: "moonagentic-gitreview-e2e-" });
  });
  afterAll(() => env?.stop());

  /** The folder of the repository's only thread. Asked of git: under « worktrees », the thread
   * of the test before may still be getting its own. */
  const worktreeOf = (repo: string) => {
    const all = git(repo, "worktree", "list", "--porcelain").matchAll(/^worktree (.+)$/gm);
    const threads = [...all].slice(1).map(([, folder]) => path.normalize(folder!.trim()));
    expect(threads).toHaveLength(1);
    return threads[0]!;
  };
  const run = <T>(
    opts: Parameters<E2eEnv["openPage"]>[0],
    fn: (page: Page, errors: Error[]) => Promise<T>,
  ) => ui.withPage(env, opts, fn);
  const withWorktree = <T>(
    repoName: string,
    fn: (ctx: { page: Page; repo: string; folder: string; errors: Error[] }) => Promise<T>,
    files: Record<string, string> = { "notes.md": "# Notes\n\nPremière ligne.\n" },
  ) =>
    run(undefined, async (page, errors) => {
      const repo = path.join(env.dir, repoName);
      initE2eGitRepo(repo, files);
      await addProject(page, repo);
      await ready(page);
      await pickAgent(page);
      await setAccess(page, /Accès complet/);
      await say(page, "Corrige la réponse");
      await page.getByText("C'est fait, la réponse vaut 42.").waitFor();
      const out = await fn({ page, repo, folder: worktreeOf(repo), errors });
      expect(errors).toEqual([]);
      return out;
    });

  it(
    "rechecks a sleeping desktop diff, restores its selection and explains a missing file",
    () =>
      withWorktree("wake-desktop", async ({ page, folder }) => {
        const note = path.join(folder, "notes.md");
        writeFileSync(note, "Relire ce passage.\n");
        writeFileSync(path.join(folder, "autre.md"), "Exclure ce fichier.\n");
        await stubDesktop(page);
        await page.reload();
        const panel = byDlg(page, "Modifications"),
          file = byDlg(page, "notes.md");
        const tick = (name: string) =>
          panel.getByRole("checkbox", { name: "Envoyer " + name, exact: true });
        const power = powerOf(page);
        await byBtn(page, /^Modifications/).click();
        await tick("autre.md").uncheck();
        await byBtn(panel, /^notes\.md/).click();
        await file.getByRole("row").filter({ hasText: "Relire ce passage." }).waitFor();
        const returned = async () => {
          await page.getByText(/Aucune action rejouée/).waitFor();
          await byBtn(page, "Compris", true).click();
        };
        for (const event of ["suspend", "hibernate"]) {
          if (event === "suspend") {
            await power("suspend");
            await page.getByText("Fenêtre en veille").waitFor();
            expect(await page.evaluate(() => sessionStorage.getItem("view-test"))).not.toMatch(
              /\.md|passage|Exclure/,
            );
            await power("resume");
          } else {
            await page.evaluate(() =>
              window.dispatchEvent(new CustomEvent("shown", { detail: false })),
            );
            await page.reload();
          }
          await returned();
          await file.getByRole("row").filter({ hasText: "Relire ce passage." }).waitFor();
          await byBtn(file, "Retour", true).click();
          expect(await tick("autre.md").isChecked()).toBe(false);
          expect(await tick("notes.md").isChecked()).toBe(true);
          await byBtn(panel, /^notes\.md/).click();
          await file.getByRole("row").filter({ hasText: "Relire ce passage." }).waitFor();
        }
        await power("suspend");
        await page.getByText("Fenêtre en veille").waitFor();
        git(folder, "restore", "--", "notes.md");
        await power("resume");
        await returned();
        await panel.getByText(/Fichier déplacé/).waitFor();
        expect(await tick("autre.md").isChecked()).toBe(false);
        expect(await tick("notes.md").count()).toBe(0);
      }),
    90000,
  );

  it("keeps an unsent first message and its image through a sleep, out of sight meanwhile", () =>
    run(undefined, async (page, errors) => {
      const repo = path.join(env.dir, "wake-draft");
      initE2eGitRepo(repo);
      await stubDesktop(page);
      await page.reload();
      await addProject(page, repo);
      await ready(page);
      await pickAgent(page);
      const power = powerOf(page);
      const joined = page.locator("#cmp.hasatt img");
      await composerOf(page).fill("Première demande pas encore envoyée");
      await page
        .locator('input[type="file"]')
        .first()
        .setInputFiles({
          name: "capture.png",
          mimeType: "image/png",
          buffer: png(40, 30, [200, 30, 30]),
        });
      await joined.first().waitFor();
      await byBtn(page, "Envoyer", true).and(page.locator(":enabled")).waitFor();
      // Twice: Windows may sleep again before the access was checked.
      await power("suspend");
      await power("resume");
      await power("suspend");
      await page.getByText("Fenêtre en veille").waitFor();
      expect(await composerOf(page).isVisible()).toBe(false);
      expect(await joined.first().isVisible()).toBe(false);
      await power("resume");
      await page.getByText(/Aucune action rejouée/).waitFor();
      await byBtn(page, "Compris", true).click();
      expect(await composerOf(page).inputValue()).toBe("Première demande pas encore envoyée");
      expect(await joined.count()).toBe(1);
      // The server still holds the image: the message leaves with it.
      await byBtn(page, "Envoyer", true).click();
      await poll(() => new URL(page.url()).pathname).toMatch(/^\/t\//);
      const sent = page.locator("#view img[alt='capture.png']").first();
      await sent.waitFor();
      await poll(() => sent.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(40);
      expect(errors).toEqual([]);
    }));

  it("checks an open review again after a sleep the page lived through", () =>
    withWorktree("wake-kept", async ({ page, folder }) => {
      writeFileSync(path.join(folder, "notes.md"), "Relire ce passage.\n");
      writeFileSync(path.join(folder, "autre.md"), "Garder ce fichier.\n");
      await stubDesktop(page);
      await page.reload();
      await composerOf(page).fill("Suite à écrire");
      const panel = byDlg(page, "Modifications");
      const tick = (name: string) =>
        panel.getByRole("checkbox", { name: "Envoyer " + name, exact: true });
      const power = powerOf(page);
      await byBtn(page, /^Modifications/).click();
      await tick("autre.md").uncheck();
      await tick("autre.md").check();
      await power("suspend");
      await page.getByText("Fenêtre en veille").waitFor();
      writeFileSync(path.join(folder, "notes.md"), "Changé pendant la veille.\n");
      await power("resume");
      await page.getByText(/Aucune action rejouée/).waitFor();
      await byBtn(page, "Compris", true).click();
      await panel.getByText(/Fichier déplacé, modifié/).waitFor();
      expect(await tick("autre.md").isChecked()).toBe(true);
      expect(await tick("notes.md").isChecked()).toBe(false);
      await byBtn(panel, "Fermer", true).first().click();
      expect(await composerOf(page).inputValue()).toBe("Suite à écrire");
    }));

  it("asks for the changes again when the connection drops before they come", () =>
    withWorktree("review-cut", async ({ page, folder }) => {
      writeFileSync(path.join(folder, "notes.md"), "Relire ce passage.\n");
      let asked = 0;
      await page.routeWebSocket(/\/ws\b/, (socket) => {
        const server = socket.connectToServer();
        socket.onMessage((message) => {
          if (typeof message === "string" && message.includes('"workspace.review"') && !asked++)
            return void socket.close({ code: 1012 });
          server.send(message);
        });
      });
      await page.reload();
      await byBtn(page, /^Modifications/).click();
      await byDlg(page, "Modifications")
        .getByRole("checkbox", { name: "Envoyer notes.md", exact: true })
        .waitFor({ timeout: 15_000 });
      expect(asked).toBeGreaterThan(1);
    }));

  describe("cleaning a project's branches", () => {
    it("deletes the merged moon/* branch after asking, and keeps the other", () => {
      const repo = path.join(env.dir, "branches-demo");
      initE2eGitRepo(repo, { "notes.md": "# Notes\n\nPremière ligne.\n" });
      for (const [branch, merge] of [
        ["moon/fini-aaaaaa", true],
        ["moon/en-cours-bbbbbb", false],
      ] as const) {
        git(repo, "checkout", "-q", "-b", branch, "main");
        writeFileSync(path.join(repo, `${branch.slice(5)}.md`), "Travail.\n");
        git(repo, "add", "-A");
        git(repo, "commit", "-q", "-m", `travail sur ${branch}`);
        git(repo, "checkout", "-q", "main");
        if (merge) git(repo, "merge", "-q", "--no-ff", "-m", `fusion de ${branch}`, branch);
      }
      const branches = () =>
        execFileSync("git", ["branch", "--format=%(refname:short)"], { cwd: repo })
          .toString()
          .split("\n")
          .filter(Boolean)
          .sort();
      return run(undefined, async (page, errors) => {
        await addProject(page, repo, false);
        await byBtn(page, "Paramètres du projet").click();
        const settings = byDlg(page, "Paramètres du projet");
        await byBtn(settings, "Environnement").click();
        await byBtn(settings, "Branches").click();
        const dialog = byDlg(page, "Branches");
        const merged = byBtn(dialog, /moon\/fini-aaaaaa/);
        await merged.waitFor();
        expect(await merged.getAttribute("aria-pressed")).toBe("true");
        await dialog.getByText("moon/en-cours-bbbbbb").waitFor();
        await dialog.getByText("1 commit pas fusionné").waitFor();
        expect(await dialog.locator("button[aria-pressed]").count()).toBe(1);
        await byBtn(dialog, "Supprimer 1 branche").click();
        const confirm = byAlert(page, "Supprimer 1 branche ?");
        await confirm.getByText("Ne peut pas être annulé").waitFor();
        await shot(page, "branches-confirmer");
        expect(branches()).toContain("moon/fini-aaaaaa");
        await byBtn(confirm, "Supprimer").click();
        await dialog.getByRole("status").getByText("1 branche supprimée.").waitFor();
        await gone(dialog.locator("button[aria-pressed]"));
        await dialog.getByText("moon/en-cours-bbbbbb").waitFor();
        await shot(page, "branches-fait");
        expect(branches()).toEqual(["main", "moon/en-cours-bbbbbb"]);
        const auto = bySwitch(dialog, "Supprimer après la fusion");
        expect(await auto.getAttribute("aria-checked")).toBe("true");
        await auto.click();
        await poll(() => auto.getAttribute("aria-checked")).toBe("false");
        await shot(page, "branches-garder");
        expect(errors).toEqual([]);
      });
    });
  });

  it("anchors 30 changed files and five coverage gaps to one revision and opens their failures", () =>
    withWorktree("review-evidence", async ({ page, folder }) => {
      const names = Array.from({ length: 30 }, (_, i) =>
        i >= 25 ? `rule${i - 25}.test.ts` : `rule${i}.ts`,
      );
      names.forEach((name, i) =>
        writeFileSync(
          path.join(folder, name),
          i >= 25
            ? `test("calcul ${i - 25}",()=>{})\n`
            : `export function total${i}(){ return ${i} }\n`,
        ),
      );
      git(folder, "add", "--", ...names);
      git(folder, "commit", "-qm", "Thirty changed files");
      const revision = git(folder, "rev-parse", "HEAD").trim();
      await byBtn(page, /^Modifications/).click();
      const panel = byDlg(page, "Modifications"),
        study = byDlg(page, "Relecture par bloc");
      await byBtn(panel, "Blocs, tests et couverture").click();
      await study.getByText(revision, { exact: true }).waitFor();
      const upload = async (sha: string) =>
        study.getByLabel("Rapport de tests et couverture").setInputFiles({
          name: "coverage.json",
          mimeType: "application/json",
          buffer: Buffer.from(
            JSON.stringify({
              revision: sha,
              coverage: names.map((file, i) => ({ file, line: 1, hits: i < 5 ? 0 : 1 })),
              tests: names.slice(0, 5).map((source, i) => ({
                source,
                lines: [1],
                name: "calcul " + i,
                status: i === 0 ? "failed" : "passed",
                file: names[25 + i],
                message: "Rapport du test " + i,
              })),
            }),
          ),
        });
      await upload("0".repeat(40));
      await study.getByText(/Ce rapport est écarté/).waitFor();
      expect(await study.getByText("Lignes couvertes", { exact: true }).count()).toBe(0);
      await upload(revision);
      await study.getByText(/5 tests exécutés/).waitFor();
      await study.getByLabel("Afficher les blocs").selectOption("gap");
      await poll(() => study.locator("[data-block]").count()).toBe(5);
      for (let i = 0; i < 5; i++) {
        await byBtn(study, new RegExp("total" + i + " ")).click();
        await study.getByText("Rapport du test " + i).waitFor();
        await byBtn(study, "Test associé · rule" + i + ".test.ts").click();
        await study.getByText(`test("calcul ${i}",()=>{})`, { exact: true }).waitFor();
        await byBtn(study, "Tous les blocs").click();
      }
      await byBtn(study, /total0/).click();
      await study.getByLabel("Intention du bloc").fill("Recette");
      await byBtn(study, "Marquer comme lu").click();
      await byBtn(study, "Tous les blocs").click();
      await study.getByText("Recette", { exact: true }).waitFor();
      await byBtn(study, /Lu · total0/).click();
      await byBtn(study, /export function total0/).click();
      const raw = byDlg(page, "rule0.ts");
      await raw
        .locator("[data-jump]")
        .getByText(/export function total0/)
        .waitFor();
      await byBtn(raw, /Échec · 1 tests?/).click();
      await study.getByText("Rapport du test 0").waitFor();
      await byBtn(study, "Fermer", true).click();
      writeFileSync(path.join(folder, "rule0.ts"), "const stale = true\n");
      await byBtn(page, /^Modifications/).click();
      await byBtn(panel, "Blocs, tests et couverture").click();
      await study.getByText(/Copie de travail · révision Git non confirmée/).waitFor();
      expect(await study.getByLabel("Rapport de tests et couverture").count()).toBe(0);
      expect(await git(folder, "rev-parse", "HEAD").trim()).toBe(revision);
    }));
  it("compares the same five cross-file changes and their tests with fewer screen switches", () =>
    withWorktree("review-pairs", async ({ page, folder }) => {
      const names = Array.from(
        { length: 5 },
        (_, i) => [`item${i}.ts`, `item${i}.test.ts`] as const,
      );
      for (const [i, [src, test]] of names.entries()) {
        writeFileSync(path.join(folder, src), `export function sum${i}(){return ${i}}\n`);
        writeFileSync(
          path.join(folder, test),
          `test("pair${i}",()=>expect(sum${i}()).toBe(${i}))\n`,
        );
      }
      await byBtn(page, /^Modifications/).click();
      const panel = byDlg(page, "Modifications"),
        study = byDlg(page, "Relecture par bloc");
      let raw = 0,
        grouped = 0;
      for (const [i, pair] of names.entries())
        for (const [k, file] of pair.entries()) {
          await panel.getByTitle(file, { exact: true }).click();
          raw++;
          const view = byDlg(page, file);
          await view
            .getByText(
              k
                ? `test("pair${i}",()=>expect(sum${i}()).toBe(${i}))`
                : `export function sum${i}(){return ${i}}`,
              { exact: true },
            )
            .waitFor();
          await byBtn(view, "Retour", true).click();
          raw++;
        }
      await byBtn(panel, "Blocs, tests et couverture").click();
      grouped++;
      for (const i of names.keys()) {
        await byBtn(study, new RegExp("sum" + i + " ")).click();
        grouped++;
        await study.getByText(`export function sum${i}(){return ${i}}`, { exact: true }).waitFor();
        await study
          .getByText(`1  test("pair${i}",()=>expect(sum${i}()).toBe(${i}))`, { exact: true })
          .waitFor();
        await byBtn(study, "Tous les blocs").click();
        grouped++;
      }
      await byBtn(study, "Retour", true).click();
      grouped++;
      expect(grouped).toBeLessThanOrEqual(raw * 0.75);
    }));
  it("transfers the selected worktree line and refuses a changed file", () =>
    withWorktree("relay-read", async ({ page, folder }) => {
      writeFileSync(
        path.join(folder, "lines.txt"),
        Array.from({ length: 200 }, (_, i) => "Ligne " + (i + 1)).join("\n"),
      );
      await byBtn(page, /^Modifications/).click();
      await ui.byTab(byDlg(page, "Modifications"), "Fichiers").click();
      await byBtn(page, /^lines\.txt/).click();
      await byBtn(page, "Relayer la lecture").click();
      await page.getByLabel("Ligne à afficher").fill("143");
      await byBtn(page, "Rendre disponible 10 minutes").click();
      await page.getByText(/Repère .* disponible jusqu/).waitFor();
      const receive = () =>
        ui.withPage(env, ui.IPHONE, async (phone) => {
          await composerOf(phone).waitFor();
          await phone.keyboard.press("Control+k");
          await byBtn(phone, "Reprendre une lecture").click();
          await byBtn(phone, /Fichier · /)
            .first()
            .click();
          const dialog = byDlg(phone, "Reprendre une lecture");
          await dialog.getByText("lines.txt · ligne 143").waitFor();
          await poll(() =>
            dialog
              .getByRole("row")
              .nth(142)
              .evaluate(
                (el) =>
                  el === document.activeElement &&
                  el.getBoundingClientRect().top > 0 &&
                  el.getBoundingClientRect().top < innerHeight,
              ),
          ).toBe(true);
        });
      await receive();
      writeFileSync(path.join(folder, "lines.txt"), "autre contenu");
      await ui.withPage(env, ui.IPHONE, async (phone) => {
        await composerOf(phone).waitFor();
        await phone.keyboard.press("Control+k");
        await byBtn(phone, "Reprendre une lecture").click();
        await byBtn(phone, /Fichier · /)
          .first()
          .click();
        await phone.getByText(/Lecture indisponible/).waitFor();
        expect(await phone.getByText(/autre contenu/).count()).toBe(0);
      });
    }));
  it(
    "recovers mixed line endings in an English restore preview, then reads a single covered line",
    () =>
      withWorktree(
        "restore-endings",
        async ({ page, folder }) => {
          const file = path.join(folder, "notes.md");
          const content = "Début\r\nFin\n";
          writeFileSync(file, content);
          await page.evaluate(() => {
            localStorage.setItem("moonagentic.language", "en");
            localStorage.setItem("moonagentic.region", "en-GB");
            localStorage.setItem("moonagentic.pseudo", "1");
          });
          await page.reload();
          const message = page.locator(".uw").first();
          await message.hover();
          await byBtn(message, /^Return here/).click();
          const preview = byDlg(page, /^Restore preview/);
          const mark = preview.getByRole("checkbox", { name: "notes.md" });
          await mark.check();
          await byBtn(preview, /^Restore selection/).click();
          await preview.getByText(/^Selection restored/).waitFor();
          expect(readFileSync(file, "utf8")).toContain("Original");
          await preview.getByLabel(/^State to restore/).selectOption({ index: 1 });
          await mark.check();
          await page.setViewportSize({ width: 320, height: 680 });
          await byBtn(preview, /^Restore selection/).click();
          await preview.getByText(/^Selection restored/).waitFor();
          expect(readFileSync(file, "utf8")).toBe(content);
          expect(
            await preview.locator(".detail-page").evaluate((el) => el.scrollWidth - el.clientWidth),
          ).toBeLessThanOrEqual(1);
          git(folder, "config", "core.safecrlf", "false");
          writeFileSync(file, "Changement\n");
          git(folder, "add", "--", "notes.md");
          git(folder, "commit", "-qm", "One change");
          const revision = git(folder, "rev-parse", "HEAD").trim();
          await page.setViewportSize(DESK.viewport);
          await page.reload();
          await byBtn(page, /^Changes/)
            .first()
            .click();
          await byBtn(byDlg(page, /^Changes/), /^Blocks, tests and coverage/).click();
          const study = byDlg(page, /^Review by block/);
          await page.setViewportSize({ width: 320, height: 680 });
          await study.getByLabel(/^Tests and coverage report/).setInputFiles({
            name: "report.json",
            mimeType: "application/json",
            buffer: Buffer.from(
              JSON.stringify({
                revision,
                coverage: "SF:notes.md\nDA:1,1\nend_of_record",
                tests: [{ name: "Exemple", source: "notes.md", status: "passed", lines: [1] }],
              }),
            ),
          });
          await study.getByText(/^1 test run\b/).waitFor();
          await study.locator("[data-block]").filter({ hasText: "notes.md" }).first().click();
          await study.getByText(/Covered .*1 hit\b/).waitFor();
          await study.getByText("Changement", { exact: true }).waitFor();
          expect(
            await study.locator(".detail-page").evaluate((el) => el.scrollWidth - el.clientWidth),
          ).toBeLessThanOrEqual(1);
        },
        { ".gitattributes": "*.md text eol=lf\n", "notes.md": "Original\n" },
      ),
    60000,
  );
  it("previews the index, blocks a late edit, and recovers only the selected paths without pruning messages", () =>
    withWorktree("restore-partial", async ({ page, folder }) => {
      const src = path.join(folder, "notes.md");
      writeFileSync(src, "Staged\n");
      git(folder, "add", "notes.md");
      writeFileSync(src, "Brouillon privé\n");
      const index = git(folder, "write-tree");
      const message = page.locator(".uw").first();
      await message.hover();
      await byBtn(message, "Revenir ici").click();
      const preview = byDlg(page, "Aperçu de la restauration");
      const marked = preview.getByRole("checkbox", { name: "notes.md" });
      await marked.check();
      await preview
        .getByText(/Index modifié · Modification locale/)
        .first()
        .waitFor();
      writeFileSync(path.join(folder, "arrive.txt"), "autre\n");
      await byBtn(preview, /Restaurer la sélection/).click();
      await preview
        .getByRole("alert")
        .filter({ hasText: /changé/ })
        .waitFor();
      expect(readFileSync(src, "utf8")).toContain("Brouillon");
      await byBtn(preview, "Actualiser l’aperçu").click();
      await marked.check();
      await byBtn(preview, /Restaurer la sélection/).click();
      await preview.getByText(/Sélection rétablie/).waitFor();
      expect(readFileSync(src, "utf8")).toContain("Première ligne");
      expect(readdirSync(folder)).toContain("arrive.txt");
      expect(git(folder, "write-tree")).toBe(index);
      await preview.getByLabel("État à restaurer").selectOption({ index: 1 });
      await marked.check();
      await byBtn(preview, /Restaurer la sélection/).click();
      await preview.getByText(/Sélection rétablie/).waitFor();
      expect(readFileSync(src, "utf8")).toContain("Brouillon privé");
      expect(git(folder, "write-tree")).toBe(index);
      await byBtn(preview, "Fermer", true).click();
      await message.getByText(/Corrige la réponse/).waitFor();
    }));
  it("marks an open bookmark unavailable when a different window rewinds past its source", () =>
    withWorktree("bookmark-restore", async ({ page }) => {
      await byBtn(page, "Options de lecture").last().click();
      const reader = byDlg(page, "Lecture de la réponse", true);
      await reader.getByText("Ajouter au carnet du projet").click();
      await reader.getByLabel("Note privée").fill("Version avant retour");
      await byBtn(reader, "Ajouter le repère").click();
      await reader.getByText(/Repère ajouté/).waitFor();
      const projectId = await page.evaluate(() => {
        const k = Object.keys(localStorage).find((key) => key.startsWith("moonagentic.note."))!;
        return (JSON.parse(localStorage.getItem(k)!) as { projectId: string }).projectId;
      });
      await page.keyboard.press("Escape");
      await gone(reader);
      const other = await page.context().newPage();
      try {
        await other.goto(new URL("/p/" + projectId, env.url).href);
        await byBtn(other, /^Projet /)
          .first()
          .click();
        await byItem(other, "Carnet du projet").click();
        const book = byDlg(other, "Carnet du projet");
        await book.getByText("Source identique").waitFor();
        await byBtn(book, "Modifier").click();
        await book.getByLabel("Modifier la note").fill("Modification en cours");
        const message = page.locator(".uw").first();
        await message.hover();
        await byBtn(message, "Revenir ici").click();
        await byBtn(
          page.getByRole("group", { name: "Revenir à ce message" }),
          "Revenir ici",
        ).click();
        await gone(message);
        await book.getByText("Source indisponible").waitFor({ timeout: 5000 });
        expect(await byBtn(book, "Voir la source").count()).toBe(0);
        expect(await book.getByLabel("Modifier la note").inputValue()).toBe(
          "Modification en cours",
        );
      } finally {
        await other.close();
      }
    }));

  it("compares two supervised drafts, returns to the original and deletes only one variant", () =>
    withWorktree("variant-page", async ({ page, folder }) => {
      const initial = page.url();
      writeFileSync(path.join(folder, "perso.txt"), "reste ici");
      const create = async (suffix: string) => {
        const first = page.locator(".uw").first();
        await first.hover();
        await byBtn(first, "Explorer une variante").click();
        const dialog = byDlg(page, "Explorer une variante", true);
        await dialog.getByLabel("Nom de la variante").fill("Option " + suffix);
        await dialog.getByLabel("Consigne à retravailler").fill("Brouillon " + suffix);
        await byBtn(dialog, "Créer le brouillon isolé").click();
        await poll(() => composerOf(page).inputValue()).toBe("Brouillon " + suffix);
        expect(await page.locator(".uw").count()).toBe(0);
        expect(page.url()).not.toBe(initial);
        await byBtn(page, "Revenir au message d’origine").click();
        await page.locator(".item.flash .uw").waitFor();
        await poll(() => page.url()).toBe(initial);
      };
      await create("A");
      await create("B");
      await byBtn(page, /Comparer les variantes \(2\)/).click();
      const compare = byDlg(page, "Comparer les variantes");
      await compare.getByText(/Brouillon A/).waitFor();
      await compare.getByText(/Brouillon B/).waitFor();
      const a = compare.locator("section").filter({ hasText: "Option A" });
      await byBtn(a, "Supprimer cette variante").click();
      await byBtn(a, "Confirmer la suppression").click();
      await gone(a);
      await compare.getByText(/Brouillon B/).waitFor();
      expect(readFileSync(path.join(folder, "perso.txt"), "utf8")).toBe("reste ici");
      expect(await page.locator(".uw").count()).toBe(1);
    }));
  it("keeps English variant controls readable without expanding the draft or its title", () =>
    withWorktree("variant-locale", async ({ page }) => {
      await say(page, "Question intacte");
      await poll(() =>
        page.getByText("C'est fait, la réponse vaut 42.", { exact: true }).count(),
      ).toBe(2);
      await page.evaluate(() => {
        localStorage.setItem("moonagentic.language", "en");
        localStorage.setItem("moonagentic.region", "fr-CA");
        localStorage.setItem("moonagentic.pseudo", "1");
      });
      await page.reload();
      const source = page.locator(".uw").nth(1);
      await source.hover();
      await byBtn(source, /^Explore a variant/).click();
      const dialog = byDlg(page, /^Explore a variant/);
      const name = dialog.getByLabel(/^Variant name/);
      await name.waitFor({ timeout: 4000 });
      expect(await name.inputValue()).not.toContain("élargi");
      await name.fill("Mon titre");
      expect(await dialog.getByLabel(/^Prompt to revise/).inputValue()).toBe("Question intacte");
      await dialog.locator("summary").filter({ hasText: "Previous context" }).click();
      await dialog.getByRole("checkbox", { name: /^You.*Corrige la réponse/ }).check();
      await page.setViewportSize({ width: 320, height: 680 });
      const create = byBtn(dialog, /^Create isolated draft/);
      await create.scrollIntoViewIfNeeded();
      expect(
        await create.evaluate(
          (el) =>
            el.getBoundingClientRect().right <= innerWidth + 1 &&
            el.scrollWidth <= el.clientWidth + 1 &&
            el.scrollHeight <= el.clientHeight + 1,
        ),
      ).toBe(true);
      await shot(page, "variant-en-mobile", 140);
      await create.click();
      await poll(() => composerOf(page).inputValue()).toBe(
        "Previous prompt\nCorrige la réponse\n\nNew prompt\nQuestion intacte",
      );
      await byBtn(page, /^Compare variants/).click();
      const compare = byDlg(page, /^Compare variants/);
      await compare.getByText("Mon titre", { exact: true }).waitFor();
      await compare.getByText(/^Local draft/).waitFor();
      expect(await scrollWidth(page)).toBeLessThanOrEqual(320);
    }));
  it("only sends selected context on request and compares two completed supervised variants", () =>
    withWorktree("variant-answers", async ({ page, folder }) => {
      const initial = page.url();
      const allowed = "C'est fait, la réponse vaut 42.";
      const refused = "D'accord, je ne touche à rien.";
      await say(page, "Puis autre chose");
      await poll(() => page.getByText(allowed, { exact: true }).count()).toBe(2);
      const note = path.join(folder, "notes.md");
      writeFileSync(note, "ne pas déplacer");
      const inputs = page.locator(".uw");
      const source = inputs.nth(1);
      const start = async (label: string, allow: boolean) => {
        await source.hover();
        await byBtn(source, "Explorer une variante").click();
        const dialog = byDlg(page, "Explorer une variante", true);
        await dialog.getByLabel("Nom de la variante").fill(label);
        await dialog.getByLabel("Consigne à retravailler").fill("Nouvelle piste " + label);
        await dialog.locator("summary").filter({ hasText: "Contexte précédent" }).click();
        await dialog.getByRole("checkbox", { name: /Toi.*Corrige la réponse/ }).check();
        expect(
          await dialog.getByRole("checkbox", { name: /Agent.*la réponse vaut/ }).isChecked(),
        ).toBe(false);
        await byBtn(dialog, "Créer le brouillon isolé").click();
        const draft =
          "Consigne précédente\nCorrige la réponse\n\nNouvelle consigne\nNouvelle piste " + label;
        await poll(() => composerOf(page).inputValue()).toBe(draft);
        await page.reload();
        await poll(() => composerOf(page).inputValue()).toBe(draft);
        expect(await inputs.count()).toBe(0);
        await composerOf(page).press("Enter");
        const decision = page.locator(".dc");
        await byBtn(decision, allow ? "Autoriser cette fois" : "Refuser").click({ timeout: 8000 });
        await page.getByText(allow ? allowed : refused, { exact: true }).waitFor();
        await byBtn(page, "Revenir au message d’origine").click();
        await page.locator(".item.flash .uw").filter({ hasText: "Puis autre chose" }).waitFor();
        await poll(() => page.url()).toBe(initial);
      };
      await start("Alpha", true);
      await start("Bêta", false);
      await byBtn(page, /Comparer les variantes \(2\)/).click();
      const sheet = byDlg(page, "Comparer les variantes");
      const result = (label: string) => sheet.locator("section").filter({ hasText: label });
      await result("Alpha").getByText(allowed, { exact: true }).waitFor({ timeout: 6000 });
      await result("Bêta").getByText(refused, { exact: true }).waitFor({ timeout: 6000 });
      await byBtn(result("Alpha"), "Supprimer cette variante").click();
      await byBtn(result("Alpha"), "Confirmer la suppression").click();
      await gone(result("Alpha"));
      await result("Bêta").getByText(refused, { exact: true }).waitFor();
      expect(readFileSync(note, "utf8")).toBe("ne pas déplacer");
      expect(await inputs.count()).toBe(2);
    }));

  describe("review remarks & sync against main", () => {
    // Observe the actual request without committing or publishing any files.
    const captureBatch = async (page: Page) => {
      await page.evaluate(() => {
        const send = WebSocket.prototype.send;
        WebSocket.prototype.send = function (data) {
          if (typeof data === "string") {
            const msg = JSON.parse(data);
            if (msg.type === "workspace.ship") {
              sessionStorage.setItem("capturedBatch", JSON.stringify(msg.files));
              queueMicrotask(() =>
                this.dispatchEvent(
                  new MessageEvent("message", {
                    data: JSON.stringify({
                      type: "error",
                      requestId: msg.requestId,
                      message: "Lot vérifié localement",
                    }),
                  }),
                ),
              );
              return;
            }
          }
          return send.call(this, data);
        };
      });
      const panel = byDlg(page, "Modifications");
      await byBtn(panel, "Commit et push", true).click();
      await panel.getByText("Lot vérifié localement").waitFor();
      return page.evaluate(() => JSON.parse(sessionStorage.getItem("capturedBatch")!));
    };

    it("keeps a manually narrowed commit selection closed to new files", () =>
      withWorktree("review-selection", async ({ page, folder }) => {
        writeFileSync(path.join(folder, "alpha.md"), "A\n");
        writeFileSync(path.join(folder, "beta.md"), "B\n");
        const panel = byDlg(page, "Modifications");
        const tick = (name: string) =>
          panel.getByRole("checkbox", { name: `Envoyer ${name}`, exact: true });
        await byBtn(page, /^Modifications/).click();
        await byBtn(panel, "Tout décocher", true).click();
        await tick("alpha.md").click();
        writeFileSync(path.join(folder, "arrive.md"), "C\n");
        await ui.byTab(panel, "Fichiers").click();
        await ui.byTab(panel, /^Modifications/).click();
        await tick("arrive.md").waitFor();
        expect(await tick("alpha.md").isChecked()).toBe(true);
        expect(await tick("beta.md").isChecked()).toBe(false);
        expect(await tick("arrive.md").isChecked()).toBe(false);
        expect(await captureBatch(page)).toEqual(["alpha.md"]);
        await tick("arrive.md").click();
        expect(await tick("arrive.md").isChecked()).toBe(true);
      }));

    it("retains a manual batch across closing and changing projects, and drops a missing path", () =>
      withWorktree("review-return", async ({ page, folder }) => {
        const original = page.url();
        const alpha = path.join(folder, "alpha.md");
        writeFileSync(alpha, "A\n");
        writeFileSync(path.join(folder, "beta.md"), "B\n");
        const panel = byDlg(page, "Modifications");
        const tick = (name: string) =>
          panel.getByRole("checkbox", { name: `Envoyer ${name}`, exact: true });
        const open = () => byBtn(page, /^Modifications/).click();
        const close = async () => {
          await byBtn(panel, "Fermer", true).click();
          await gone(panel);
        };
        await open();
        await byBtn(panel, "Tout décocher", true).click();
        await tick("alpha.md").click();
        await close();
        await open();
        await poll(() => tick("alpha.md").isChecked()).toBe(true);
        expect(await tick("beta.md").isChecked()).toBe(false);
        await close();
        const second = path.join(env.dir, "review-other");
        initE2eGitRepo(second, { "readme.txt": "Autre projet" });
        await page.goto(new URL("/", env.url).href);
        await addProject(page, second, false);
        writeFileSync(path.join(folder, "late.md"), "C\n");
        await page.goto(original);
        await open();
        await poll(() => tick("alpha.md").isChecked()).toBe(true);
        expect(await tick("beta.md").isChecked()).toBe(false);
        expect(await tick("late.md").isChecked()).toBe(false);
        const summary = panel.locator("details.commit-batch");
        await summary.locator("summary").click();
        expect(await summary.locator("li").allTextContents()).toEqual(["alpha.md"]);
        const moved = path.join(folder, "renamed.md");
        const refresh = async () => {
          await ui.byTab(panel, "Fichiers").click();
          await ui.byTab(panel, /^Modifications/).click();
        };
        renameSync(alpha, moved);
        await refresh();
        await tick("renamed.md").waitFor();
        expect(await tick("renamed.md").isChecked()).toBe(false);
        expect(await byBtn(panel, "Commit et push", true).isDisabled()).toBe(true);
        renameSync(moved, alpha);
        await refresh();
        await tick("alpha.md").waitFor();
        expect(await tick("alpha.md").isChecked()).toBe(false);
        await byBtn(panel, /^Tout cocher/).click();
        await byBtn(panel, "Tout décocher", true).waitFor();
        for (const name of ["alpha.md", "beta.md", "late.md"])
          expect(await tick(name).isChecked()).toBe(true);
      }));

    it("keeps excluded changes unticked when Git detects a rename", () =>
      withWorktree("review-rename", async ({ page, folder }) => {
        writeFileSync(path.join(folder, "notes.md"), "# Notes\n\nPremière ligne.\nFin\n");
        const panel = byDlg(page, "Modifications");
        const tick = (name: string) =>
          panel.getByRole("checkbox", { name: `Envoyer ${name}`, exact: true });
        await byBtn(page, /^Modifications/).click();
        await tick("notes.md").click();
        expect(await tick("notes.md").isChecked()).toBe(false);
        git(folder, "mv", "notes.md", "dossier.md");
        await ui.byTab(panel, "Fichiers").click();
        await ui.byTab(panel, /^Modifications/).click();
        await panel.getByTitle("notes.md → dossier.md", { exact: true }).waitFor();
        expect(await tick("dossier.md").isChecked()).toBe(false);
        await tick("dossier.md").click();
        const summary = panel.locator("details.commit-batch");
        await summary.locator("summary").click();
        expect(await summary.locator("li").allTextContents()).toEqual(["notes.md → dossier.md"]);
        expect(await captureBatch(page)).toEqual(["dossier.md", "notes.md"]);
      }));

    it("still lets the author read and remove saved remarks after the last diff disappears", () =>
      withWorktree("review-empty", async ({ page, folder }) => {
        const pathName = path.join(folder, "notes.md");
        writeFileSync(pathName, "# Notes\n\nRelire ce passage.\n");
        const panel = byDlg(page, "Modifications");
        const file = byDlg(page, "notes.md");
        await byBtn(page, /^Modifications/).click();
        await byBtn(panel, /^notes\.md/).click();
        await file.getByRole("row").filter({ hasText: "Relire ce passage." }).click();
        await file.getByPlaceholder("Ce que l'agent doit changer ici").fill("Commentaire conservé");
        await byBtn(file, "Ajouter", true).click();
        await byBtn(file, /Commentaire conservé$/).waitFor();
        await byBtn(file, "Fermer", true).click();
        await gone(byDlg(page));
        writeFileSync(pathName, "# Notes\n\nPremière ligne.\n");
        await byBtn(page, /^Modifications/).click();
        await panel.getByText("Rien n'a changé sur cette branche").waitFor();
        expect(await panel.getByText("Commentaire conservé", { exact: false }).count()).toBe(1);
        await page.reload();
        await byBtn(page, /^Modifications/).click();
        await panel.getByText("Commentaire conservé", { exact: false }).waitFor();
        await byBtn(panel, "Retirer", true).click();
        await gone(panel.getByText("Commentaire conservé", { exact: false }));
        await page.reload();
        await byBtn(page, /^Modifications/).click();
        await panel.getByText("Rien n'a changé sur cette branche").waitFor();
        expect(await panel.getByText("Commentaire conservé", { exact: false }).count()).toBe(0);
        await byBtn(panel, "Fermer", true).click();
        await gone(panel);
        writeFileSync(pathName, "# Notes\n\nRelire ce passage.\n");
        await byBtn(page, /^Modifications/).click();
        await byBtn(panel, /^notes\.md/).click();
        await file.getByRole("row").filter({ hasText: "Relire ce passage." }).waitFor();
        expect(await file.getByText("Commentaire conservé", { exact: false }).count()).toBe(0);
      }));

    it("keeps a remark through closing the panel and loading the page again, until it is sent", () =>
      withWorktree("drafts-demo", async ({ page, folder }) => {
        const code = "  Ligne à revoir, plus longue.  ";
        writeFileSync(path.join(folder, "notes.md"), "# Notes\n\n" + code + "\n");
        const [panel, file] = [byDlg(page, "Modifications"), byDlg(page, "notes.md")];
        const line = file.getByRole("row").filter({ hasText: "Ligne à revoir, plus longue." });
        const remark = byBtn(file, /Dis plutôt pourquoi$/);
        const toFile = async () => {
          await byBtn(page, /^Modifications/).click();
          await byBtn(panel, /^notes\.md/).click();
        };
        await toFile();
        await line.click();
        await file.getByPlaceholder("Ce que l'agent doit changer ici").fill("Dis plutôt pourquoi");
        await byBtn(file, "Ajouter", true).click();
        await remark.waitFor();
        await shot(page, "revue-commentaire");
        await byBtn(file, "Fermer", true).click();
        await gone(byDlg(page));
        await toFile();
        await remark.waitFor();
        const outgoing: string[] = [];
        page.on("websocket", (ws) =>
          ws.on("framesent", ({ payload }) => {
            const message = JSON.parse(String(payload));
            if (message.type === "thread.send") outgoing.push(message.text);
          }),
        );
        await page.reload();
        await toFile();
        await remark.waitFor();
        await page.setViewportSize({ width: 320, height: 680 });
        await byBtn(file, "Relire les remarques", true).click();
        const preview = byDlg(page, "Aperçu des remarques", true);
        await preview.getByText("notes.md", { exact: true }).waitFor();
        await preview.getByText("Ligne 3", { exact: true }).waitFor();
        expect(await preview.locator("section pre").textContent()).toBe(code);
        await preview.getByText("Dis plutôt pourquoi", { exact: true }).waitFor();
        await preview.getByText("Message complet", { exact: true }).click();
        const exact = await preview.locator("details pre").textContent();
        expect(exact).toContain(code);
        expect(outgoing).toEqual([]);
        expect(await scrollWidth(page)).toBeLessThanOrEqual(320);
        await byBtn(preview, "Fermer", true).click();
        await gone(preview);
        await byBtn(file, /^Envoyer à l'agent/).click();
        await poll(() => outgoing).toEqual([exact]);
        await page.getByText("Dis plutôt pourquoi").first().waitFor();
        await gone(remark, 15_000);
        await page.keyboard.press("Escape");
        await page.getByText("C'est fait, la réponse vaut 42.").nth(1).waitFor();
        await page.reload();
        await toFile();
        await line.waitFor();
        expect(await remark.count()).toBe(0);
      }));

    it("merges main in when it moved on, then drops one file's changes", () =>
      withWorktree("sync-demo", async ({ page, repo, folder }) => {
        writeFileSync(path.join(folder, "notes.md"), "# Notes\n\nLigne du fil, plus longue.\n");
        writeFileSync(path.join(repo, "autre.md"), "Arrivé sur main.\n");
        git(repo, "add", "-A");
        git(repo, "commit", "-q", "-m", "main avance");
        await byBtn(page, /^Modifications/).click();
        const panel = byDlg(page, "Modifications");
        await panel.getByText("main a avancé de 1 commit · fusion sans conflit").waitFor();
        await shot(page, "revue-main-avance");
        await byBtn(panel, "Synchroniser", true).click();
        await gone(panel.getByText(/main a avancé/), 30_000);
        expect(readFileSync(path.join(folder, "autre.md"), "utf8")).toBe("Arrivé sur main.\n");
        await byBtn(panel, /^notes\.md/).waitFor();
        expect(await panel.getByText("autre.md").count()).toBe(0);
        await byBtn(panel, /^notes\.md/).click();
        const file = byDlg(page, "notes.md");
        const rowOf = (name: string, text: string) =>
          byDlg(page, name).getByRole("row").filter({ hasText: text });
        await rowOf("notes.md", "Ligne du fil, plus longue.").waitFor();
        await byBtn(file, "Annuler les changements de notes.md").click();
        const sure = byAlert(page);
        await sure.getByText("Remettre ce fichier comme au départ de la branche ?").waitFor();
        await shot(page, "revue-annuler");
        await byBtn(sure, "Annuler les changements", true).click();
        await panel.getByText("Rien n'a changé sur cette branche").waitFor();
        expect(readFileSync(path.join(folder, "notes.md"), "utf8")).toBe(
          "# Notes\n\nPremière ligne.\n",
        );
        writeFileSync(path.join(folder, "nouveau.md"), "Écrit par l'agent.\n");
        await ui.byTab(panel, "Fichiers").click();
        const row = (name: string) => byBtn(panel, new RegExp(`^${name}`));
        await row("autre.md").waitFor();
        await row("nouveau.md").waitFor();
        await shot(page, "revue-fichiers");
        await row("autre.md").click();
        await rowOf("autre.md", "Arrivé sur main.").waitFor();
        await byBtn(byDlg(page, "autre.md"), "Retour", true).click();
        await ui.bySearch(panel, "Chercher un fichier").fill("nouv");
        await row("nouveau.md").click();
        await byBtn(byDlg(page, "nouveau.md"), "Voir les changements").click();
        await rowOf("nouveau.md", "Écrit par l'agent.").waitFor();
        await byBtn(byDlg(page, "nouveau.md"), "Annuler les changements de nouveau.md").waitFor();
      }));
  });

  describe("a project's settings", () => {
    it("sets its icon, writes its instructions, a command and a skill", () => {
      const repo = path.join(env.dir, "demo");
      initE2eGitRepo(repo, { "notes.md": "# Notes\n\nPremière ligne.\n" });
      return run(undefined, async (page, errors) => {
        await addProject(page, repo, false);
        const menu = page.getByRole("complementary", { name: "Menu" });
        await byBtn(page, "Paramètres du projet").click();
        const dialog = byDlg(page, "Paramètres du projet");
        const save = () => byBtn(dialog, "Enregistrer").click();
        await byBtn(dialog, "Icône et couleur").click();
        const icons = byDlg(page, "Icône et couleur");
        expect(await byRadio(icons.getByRole("radiogroup", { name: "Icône" })).count()).toBe(121);
        await icons.getByLabel("Chercher une icône").fill("fusee");
        await byRadio(icons, "Fusée", true).click();
        await byRadio(icons, "Menthe").click();
        const icon = byBtn(menu, /^demo/).locator(".pj-fold.pc-mint use");
        await poll(() => icon.getAttribute("href").catch(() => null), { timeout: 30_000 }).toBe(
          "#pi-rocket",
        );
        await poll(() => byRadio(icons, "Fusée", true).getAttribute("aria-checked")).toBe("true");
        await shot(page, "projet-apparence");
        await page.keyboard.press("Escape");
        await gone(icons);
        await byBtn(byNav(dialog, "Sections"), "Mémoire").click();
        await dialog.getByLabel("Contenu de AGENTS.md").fill("## Projet\n- Lance les tests.\n");
        await save();
        expect(existsSync(path.join(repo, "AGENTS.md"))).toBe(false);
        await byBtn(byDlg(page, "Valider les consignes"), "Confirmer la modification").click();
        await dialog.getByText("Pas encore commité").waitFor();
        expect(readFileSync(path.join(repo, "AGENTS.md"), "utf8")).toBe(
          "## Projet\n- Lance les tests.\n",
        );
        await byBtn(dialog, "Relier").click();
        await dialog.getByText("Relié").waitFor();
        expect(readFileSync(path.join(repo, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n");
        await shot(page, "projet-consignes");
        await dialog
          .getByLabel("Mémoire partagée du projet")
          .fill("- Toujours lancer pnpm test avant une PR.");
        await save();
        await gone(byBtn(dialog, "Enregistrer"));
        expect(existsSync(path.join(repo, ".moonagentic/memory.md"))).toBe(false);
        await byBtn(dialog, "Nouvelle commande").click();
        await dialog.getByLabel("Nom", { exact: true }).fill("deploy");
        await dialog.getByLabel("Description").fill("Déployer en préproduction");
        await dialog
          .getByLabel("Message envoyé à l'agent")
          .fill("Déploie $ARGUMENTS en préproduction.");
        await save();
        await byBtn(dialog, "Modifier /deploy").waitFor();
        expect(readFileSync(path.join(repo, ".moonagentic/commands/deploy.md"), "utf8")).toBe(
          "---\ndescription: Déployer en préproduction\n---\n\nDéploie $ARGUMENTS en préproduction.\n",
        );
        await byBtn(dialog, "Nouvelle skill").click();
        await dialog.getByLabel("Nom", { exact: true }).fill("tests-vitest");
        await dialog.getByLabel("Description").fill("Écrire des tests avec Vitest");
        await dialog
          .getByLabel("Instructions")
          .fill("Lance pnpm test.\nRépondre avec la clé resultat.");
        await save();
        const row = byBtn(dialog, /^tests-vitest/);
        await row.waitFor();
        const claudeSkill = path.join(repo, ".claude/skills/tests-vitest/SKILL.md");
        expect(existsSync(claudeSkill)).toBe(true);
        expect(existsSync(path.join(repo, ".agents/skills/tests-vitest/SKILL.md"))).toBe(true);
        await shot(page, "projet-skills");
        await row.click();
        const pop = byDlg(page, "tests-vitest");
        await byBtn(pop, "Modifier").click();
        await dialog
          .getByLabel("Instructions")
          .fill("Lance pnpm test, puis pnpm lint.\nRépondre avec la clé total.");
        const snapshot = readFileSync(claudeSkill, "utf8");
        await byBtn(dialog, "Tester la skill hors ligne").click();
        const bench = byDlg(page, "Banc d’essai de la skill");
        await byBtn(bench, "Charger un exemple fictif").click();
        const requests: string[] = [];
        const track = (request: { url: () => string }) => requests.push(request.url());
        page.on("request", track);
        await byBtn(bench, "Simuler sans envoi").click();
        await bench.getByText("1 rupture(s) sur 1", { exact: false }).waitFor();
        page.off("request", track);
        expect(requests).toEqual([]);
        expect(readFileSync(claudeSkill, "utf8")).toBe(snapshot);
        await byBtn(bench, "Joindre les exemples au brouillon").click();
        await gone(bench);
        expect(readFileSync(claudeSkill, "utf8")).toBe(snapshot);
        expect(await dialog.getByLabel("Instructions").inputValue()).toContain(
          "moonagentic-examples",
        );
        await byBtn(dialog, "Tester la skill hors ligne").click();
        const reopened = await bench.getByLabel(/Exemples JSON/).inputValue();
        expect(reopened).toContain('"resultat"');
        await byBtn(bench, "Simuler sans envoi").click();
        await bench.getByText("1 rupture(s) sur 1", { exact: false }).waitFor();
        await page.keyboard.press("Escape");
        await gone(bench);
        await save();
        await row.waitFor();
        expect(readFileSync(claudeSkill, "utf8")).toContain("pnpm lint");
        await row.click();
        await byBtn(pop, "Retirer cette skill").click();
        await byBtn(pop, "Retirer tests-vitest").click();
        await gone(row);
        expect(existsSync(path.join(repo, ".agents/skills/tests-vitest"))).toBe(false);
        expect(existsSync(path.join(repo, ".claude/skills/tests-vitest"))).toBe(false);
        await byBtn(dialog, "Fermer", true).click();
        await ui.directThread(page);
        await composerOf(page).fill("/depl");
        await poll(() => page.locator("#composer-suggest [role=option]").first().textContent(), {
          timeout: 30_000,
        }).toContain("/deploy");
        expect(errors).toEqual([]);
      });
    });

    it("previews substitutions and imports once on a phone", () =>
      run(PHONE, async (page, errors) => {
        const repo = path.join(env.dir, "profils");
        initE2eGitRepo(repo, { "notes.md": "Notes" });
        await byBtn(page, "Menu", true).first().click();
        await addProject(page, repo, false);
        await byBtn(page, "Projet profils").click();
        await byItem(page, "Paramètres du projet").click();
        const dialog = byDlg(page, "Paramètres du projet");
        await byBtn(dialog, "Profils de projet").click();
        const panel = byDlg(page, "Profils de projet");
        const field = panel.getByLabel("Ou coller le JSON du profil");
        const profile = {
          version: 1,
          roles: [{ role: "tests", agentId: "codex", model: "gpt-4" }],
          commands: ["resume"],
          skills: ["relecture"],
          conventions: ["fr"],
        };
        await field.fill(JSON.stringify({ ...profile, permission: "always" }));
        await panel.getByText(/Profil non reconnu/).waitFor();
        await field.fill(JSON.stringify(profile));
        await panel.getByLabel("Substitution tests").selectOption({ label: "demo" });
        const preview = byBtn(panel, "Voir les différences");
        await preview.click();
        await panel.getByText(/Skill relecture · absente du projet/).waitFor();
        const shared = path.join(repo, "AGENTS.md");
        expect(existsSync(shared)).toBe(false);
        await byBtn(panel, "Appliquer ces changements").click();
        await panel.getByText("Profil appliqué").waitFor();
        expect(readFileSync(shared, "utf8")).toBe("- Répondre en français.\n");
        await preview.click();
        await panel.getByText("Aucune modification").waitFor();
        expect(await byBtn(panel, "Appliquer ces changements").count()).toBe(0);
        await panel.getByText("Composer un profil à exporter").click();
        const download = page.waitForEvent("download");
        await byBtn(panel, "Télécharger le profil JSON").click();
        const exportedPath = path.join(env.dir, "exported-profile.json");
        await (await download).saveAs(exportedPath);
        const exported = JSON.parse(readFileSync(exportedPath, "utf8"));
        expect(exported).toMatchObject({
          roles: [{ role: "tests", agentId: "demo" }],
          conventions: ["fr"],
          skills: [],
          commands: [],
        });
        expect(errors).toEqual([]);
      }));

    it("reviews 20 rules, dismisses a hypothesis and checks both removals at the source", () =>
      run(undefined, async (page, errors) => {
        const repo = path.join(env.dir, "regles");
        const instructions = (format: string) =>
          Array.from(
            { length: 10 },
            (_, n) => "- Format0" + n + " exige la sortie " + format + " uniquement.",
          ).join("\n") + "\n";
        initE2eGitRepo(repo, { "AGENTS.md": instructions("JSON") });
        await addProject(page, repo, false);
        await byBtn(page, "Paramètres du projet").click();
        const panel = byDlg(page, "Paramètres du projet");
        await byBtn(byNav(panel, "Sections"), "Mémoire").click();
        const notes = panel.getByLabel("Mémoire partagée du projet");
        await notes.fill(instructions("CSV"));
        await byBtn(panel, "Enregistrer").click();
        await gone(byBtn(panel, "Enregistrer"));
        await byBtn(panel, "Examiner les règles du projet").click();
        const review = byDlg(page, "Origine des règles");
        await review.getByText("10 contradiction(s) possible(s)").waitFor();
        await review.getByText("20 règles et notes").waitFor();
        const pair = review.locator("details").filter({ hasText: "format00" });
        const expand = () => pair.locator("summary").click();
        await expand();
        await byBtn(pair, "Écarter cette hypothèse").click();
        await review.getByText("9 contradiction(s) possible(s)").waitFor();
        await byBtn(review, "Revoir les hypothèses écartées ici").click();
        await expand();
        await byBtn(pair, "Examiner le retrait").first().click();
        await byBtn(review, "Confirmer le retrait").click();
        await review.getByText("9 contradiction(s) possible(s)").waitFor();
        await byBtn(review, "Relire les sources").click();
        await review.getByText("19 règles et notes").waitFor();
        expect(await pair.count()).toBe(0);
        const file = path.join(repo, "AGENTS.md");
        const first = review
          .locator(":scope article, :scope section")
          .filter({ hasText: "AGENTS.md · ligne 1 ·" })
          .last();
        await byBtn(first, "Examiner le retrait").click();
        await review.getByText("Modification des consignes partagées du dépôt").waitFor();
        await review
          .getByText("Format00 exige la sortie JSON uniquement.", { exact: true })
          .waitFor();
        expect(readFileSync(file, "utf8")).toContain("Format00");
        await byBtn(review, "Confirmer le retrait").click();
        await review.getByText("18 règles et notes").waitFor();
        expect(readFileSync(file, "utf8")).not.toContain("Format00");
        expect(await notes.inputValue()).not.toContain("Format00");
        expect(errors).toEqual([]);
      }));

    it("archives the project, out of the list until it is taken back out", () =>
      run(undefined, async (page) => {
        const menu = page.getByRole("complementary", { name: "Menu" });
        const row = byBtn(menu, /^demo/);
        await row.click();
        await byBtn(page, "Projet demo").click();
        await byItem(page, "Archiver").click();
        const folded = byBtn(menu, /^Archivés/);
        await folded.waitFor();
        expect(await row.count()).toBe(0);
        expect(await folded.getAttribute("aria-expanded")).toBe("false");
        await folded.click();
        await row.waitFor();
        await shot(page, "projet-archive");
        await run(undefined, async (other) => {
          await byBtn(other.getByRole("complementary", { name: "Menu" }), /^Archivés/).waitFor();
        });
        await row.click();
        await byBtn(page, "Projet demo").click();
        await byItem(page, "Sortir des archives").click();
        await gone(folded);
        await row.waitFor();
      }));
  });

  describe("artifacts", () => {
    const PAGE = `<!doctype html><html lang="fr"><head><meta charset="utf-8" /><title>Maquette</title><link rel="stylesheet" href="style.css" /></head><body><h1>Maquette de l'accueil</h1><img id="local" src="../capture.png" alt="capture" /><img id="dehors" src="https://example.com/espion.png" alt="" /><script>document.body.insertAdjacentHTML("beforeend", '<p id="lance">script lancé</p>');</script></body></html>`;

    it("lists what the agent made in its branch and shows it in a sandbox", () =>
      withWorktree("artifacts-demo", async ({ page, folder }) => {
        const outside: string[] = [];
        page.on("response", (res) => {
          if (!res.url().startsWith(env.origin)) outside.push(res.url());
        });
        writeFiles(folder, {
          "maquettes/accueil.html": PAGE,
          "maquettes/style.css":
            "body { background: rgb(250, 240, 200); font-family: sans-serif } img { width: 120px }",
          "rapport.pdf": "%PDF-1.4\n%%EOF\n",
        });
        writeFileSync(path.join(folder, "capture.png"), png(240, 160, [58, 85, 214]));
        const pages = byNav(page, "Pages");
        await byBtn(pages, "Artefacts", true).click();
        await page.waitForURL(/\/artefacts$/);
        const list = byRegion(page, "Artefacts");
        const rows = list.locator(".acard");
        await poll(() => rows.count()).toBe(3);
        for (const name of [/^accueil\.html/, /^capture\.png/, /^rapport\.pdf/])
          await byBtn(list, name).waitFor();
        await shot(page, "artefacts-liste");
        const kinds = list.getByRole("group", { name: "Filtrer par type" });
        await byBtn(kinds, /^Images/).click();
        await poll(() => rows.count()).toBe(1);
        await byBtn(kinds, /^Tout/).click();
        await byBtn(list, /^accueil\.html/).click();
        const sheet = byDlg(page, "accueil.html");
        const frame = sheet.frameLocator("iframe");
        await ui.byHeading(frame, "Maquette de l'accueil").waitFor();
        const shown = page.frames().find((f) => f.url().includes("/api/artifacts/"))!;
        const bg = () => shown.evaluate(() => getComputedStyle(document.body).backgroundColor);
        await poll(bg).toBe("rgb(250, 240, 200)");
        const imgW = () =>
          shown.evaluate(() => (document.getElementById("local") as HTMLImageElement).naturalWidth);
        await poll(imgW).toBe(240);
        await frame.locator("#lance").waitFor();
        expect(await shown.evaluate(() => window.origin)).toBe("null");
        const parentRead = await shown.evaluate(() => {
          try {
            return String(window.parent.document.title);
          } catch {
            return "refusé";
          }
        });
        expect(parentRead).toBe("refusé");
        expect(outside).toEqual([]);
        await shot(page, "artefacts-page");
        const link = (await ui.byLink(sheet, "Nouvel onglet").getAttribute("href"))!;
        expect(link).toMatch(/^\/api\/artifacts\/[\w-]+\/maquettes\/accueil\.html$/);
        const status = (to: string) =>
          page.evaluate(async (u) => (await fetch(u, { credentials: "omit" })).status, to);
        expect(await status(link)).toBe(200);
        expect(await status(link.replace("maquettes/accueil.html", "notes.md"))).toBe(404);
        expect(await status(link.replace(/artifacts\/[\w-]+\//, "artifacts/faux/"))).toBe(404);
        await byBtn(sheet, "Fermer", true).click();
        await byBtn(list, /^capture\.png/).click();
        const image = byDlg(page, "capture.png").locator(".artst img");
        await poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(240);
        await byBtn(byDlg(page, "capture.png"), "Fermer", true).click();
        const pdf = page.waitForResponse((res) => res.url().endsWith("/rapport.pdf"));
        await byBtn(list, /^rapport\.pdf/).click();
        const answer = await pdf;
        expect(answer.status()).toBe(200);
        expect(answer.headers()["content-type"]).toBe("application/pdf");
        await byBtn(byDlg(page, "rapport.pdf"), "Ouvrir le fil").click();
        await page.waitForURL(/\/t\//);
        writeFileSync(
          path.join(folder, "logo.svg"),
          '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
        );
        await byBtn(pages, "Artefacts", true).click();
        await byBtn(list, /^logo\.svg/).waitFor();
      }));

    const withGatedConnection = (
      viewport: { width: number; height: number },
      fn: (page: Page, release: () => void) => Promise<void>,
    ) =>
      run({ viewport }, async (page) => {
        if (viewport.width >= 640) await byBtn(page, "Rechercher", true).waitFor();
        else await byBtn(byNav(page, "Sections"), "Planner").waitFor();
        const { promise: gate, resolve: release } = Promise.withResolvers<void>();
        await page.route("**/api/ws-ticket", async (route) => {
          await gate;
          await route.continue();
        });
        await fn(page, release);
      });

    it("lists the artifacts when opened at its address, before the connection is open", () =>
      withGatedConnection(DESK.viewport, async (page, release) => {
        await page.goto(new URL("/artefacts", env.url).href);
        release();
        await byBtn(byRegion(page, "Artefacts"), /^accueil\.html/).waitFor({ timeout: 15_000 });
        expect(await page.getByText("Pas de connexion").count()).toBe(0);
      }));

    it("finds messages for a search typed before the connection is open", () =>
      withGatedConnection(DESK.viewport, async (page, release) => {
        await page.reload();
        await byBtn(page, "Rechercher", true).waitFor();
        await page.keyboard.press("Control+k");
        const search = page.getByRole("combobox", { name: "Rechercher" });
        await search.waitFor();
        await page.keyboard.press("Control+k");
        await gone(search);
        await page.keyboard.press("Control+k");
        await search.fill("réponse vaut");
        release();
        const hit = ui.byOpt(byDlg(page, "Recherche"), /la réponse vaut 42/).first();
        await hit.waitFor({ timeout: 15_000 });
      }));

    // On a phone the artifacts are a page of the menu: the bottom bar's fourth tab is the Planner.
    const fromPhoneMenu = async (page: Page) => {
      await byBtn(page, "Menu", true).first().click();
      await byBtn(byNav(page, "Pages"), "Artefacts", true).click();
    };

    it("lists them from the phone's menu, opened before the connection is open", () =>
      withGatedConnection(PHONE.viewport, async (page, release) => {
        await page.reload();
        await fromPhoneMenu(page);
        release();
        await byBtn(byRegion(page, "Artefacts"), /^accueil\.html/).waitFor({ timeout: 15_000 });
      }));

    it("is a page of the phone's menu", () =>
      run({ viewport: PHONE.viewport }, async (page) => {
        await fromPhoneMenu(page);
        await page.waitForURL(/\/artefacts$/);
        await byBtn(byRegion(page, "Artefacts"), /^accueil\.html/).waitFor();
        await shot(page, "artefacts-telephone");
        expect(await scrollWidth(page)).toBeLessThanOrEqual(390);
      }));
  });

  describe("images jointes", () => {
    const drafts = (page: Page) => page.locator(".att .th");
    const sentImages = (page: Page) => page.locator(".u-img img");
    const sendBtn = (page: Page) => byBtn(page, "Envoyer");
    let threadUrl: string;
    const loadedImages = (page: Page) =>
      poll(() =>
        sentImages(page).evaluateAll((all) =>
          all.every((img) => (img as HTMLImageElement).naturalWidth > 0),
        ),
      ).toBe(true);
    const give = (
      page: Page,
      how: "paste" | "drop",
      files: { name: string; type: string; bytes: Buffer }[],
      text?: string,
    ) =>
      page.evaluate(
        ({ how, files, text }) => {
          const data = new DataTransfer();
          for (const f of files) {
            const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
            data.items.add(new File([bytes], f.name, { type: f.type }));
          }
          if (text !== undefined) data.setData("text/plain", text);
          const init = { bubbles: true, cancelable: true };
          if (how === "paste") {
            document
              .querySelector('textarea[aria-label="Message"]')!
              .dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, ...init }));
            return;
          }
          for (const type of ["dragenter", "dragover", "drop"])
            document.body.dispatchEvent(new DragEvent(type, { dataTransfer: data, ...init }));
        },
        {
          how,
          text,
          files: files.map((f) => ({
            name: f.name,
            type: f.type,
            base64: f.bytes.toString("base64"),
          })),
        },
      );
    const waiting = () => {
      const folder = path.join(env.dataDir, "attachments", "pending");
      return existsSync(folder)
        ? readdirSync(folder).filter((f) => !f.endsWith(".json") && !f.endsWith(".frames")).length
        : 0;
    };

    it(
      "previews a desktop selection and rechecks it before filling a new thread",
      () =>
        run(undefined, async (page, errors) => {
          const repo = path.join(env.dir, "selection-demo");
          initE2eGitRepo(repo, { "document.md": "# Titre" });
          await addProject(page, repo);
          await page.addInitScript(
            (bytes) => {
              let current = true;
              const offer = { id: "test-1", source: "files", count: 2, until: Date.now() + 300000 };
              Object.assign(window, {
                moonDesktop: {
                  notify: async () => "unsupported",
                  close: () => {},
                  onOpen: () => {},
                  share: {
                    subscribe: () => () => {},
                    peek: async () => (current ? offer : undefined),
                    cancel: (id: string) => {
                      if (id === offer.id) current = false;
                    },
                    read: async (id: string, projectId: string, expected?: string) => {
                      if (id !== offer.id || !current) throw Error();
                      const fingerprint = projectId + "-1";
                      sessionStorage.setItem(
                        expected ? "confirmed" : "inspected",
                        expected ?? fingerprint,
                      );
                      if (expected)
                        await new Promise<void>((done) => {
                          window.addEventListener("finish-share", () => done(), { once: true });
                        });
                      return {
                        fingerprint,
                        text: "Texte reçu",
                        files: [
                          { name: "document.md", type: "text/markdown", size: 9 },
                          {
                            name: "dessin.png",
                            type: "image/png",
                            size: bytes.length,
                            image: Uint8Array.from(bytes),
                          },
                        ],
                      };
                    },
                  },
                },
              });
            },
            Array.from(png(38, 28, [10, 20, 140])),
          );
          const sent: string[] = [];
          page.on("websocket", (ws) =>
            ws.on("framesent", ({ payload }) => {
              if (
                String(payload).includes("Texte reçu") ||
                String(payload).includes("Révisé avant envoi")
              )
                sent.push(String(payload).slice(0, 20));
            }),
          );
          await page.reload();
          const panel = byDlg(page, "Brouillon du bureau");
          await panel.getByLabel("Projet destinataire").selectOption({ label: "selection-demo" });
          await panel.getByLabel("Agent destinataire").selectOption({ label: "Agent de démo" });
          await byBtn(panel, "Charger l’aperçu").click();
          await poll(() =>
            panel
              .getByRole("img", { name: "dessin.png" })
              .evaluate((img: HTMLImageElement) => img.naturalWidth),
          ).toBe(38);
          const text = panel.getByLabel("Texte du brouillon");
          expect(await text.inputValue()).toBe("Texte reçu");
          await text.fill("Révisé avant envoi");
          const count = waiting();
          // The server can have the bytes before the renderer learns the pending
          // attachment id. Remove the image in exactly that window.
          let stored = false;
          let release!: () => void;
          const hold = new Promise<void>((resolve) => {
            release = resolve;
          });
          await page.route("**/api/attachments", async (route) => {
            if (route.request().method() !== "POST") return route.continue();
            const response = await route.fetch();
            stored = response.status() === 201;
            await hold;
            await route.fulfill({ response }).catch(() => undefined);
          });
          try {
            await byBtn(panel, "Placer dans le brouillon").click();
            await panel.getByText("Vérification en cours…").waitFor();
            // The desktop process may spend time rechecking the files. Do not
            // allow edits or attachment removals that would then be ignored.
            const changing = [
              await text.isEditable(),
              await panel.getByLabel("Inclure cette image").isEnabled(),
            ];
            await page.evaluate(() => window.dispatchEvent(new Event("finish-share")));
            await gone(panel);
            expect(changing).toEqual([false, false]);
            await poll(() => composerOf(page).inputValue()).toBe("Révisé avant envoi");
            await byBtn(page, /^Agent : Agent de démo/).waitFor();
            await drafts(page).getByRole("img", { name: "dessin.png" }).waitFor();
            await poll(waiting).toBe(count + 1);
            const [before, after] = await page.evaluate(() => [
              sessionStorage.getItem("inspected"),
              sessionStorage.getItem("confirmed"),
            ]);
            expect(after).toBeTruthy();
            expect(after).toBe(before);
            expect(sent).toEqual([]);
            await poll(() => stored).toBe(true);
            expect(
              await drafts(page)
                .filter({ has: page.locator("img") })
                .count(),
            ).toBe(1);
            await byBtn(page, "Retirer dessin.png").click();
            await poll(() => drafts(page).count()).toBe(0);
          } finally {
            release();
          }
          await poll(waiting).toBe(count);
          expect(errors).toEqual([]);
        }),
      45000,
    );

    it("joins images to a message, shows them in the thread and gives them to the agent", () => {
      const repo = path.join(env.dir, "images-demo");
      initE2eGitRepo(repo, { "README.md": "# Démo\n" });
      return run(undefined, async (page) => {
        const errors: string[] = [];
        page.on("pageerror", (err) => errors.push(err.message));
        page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
        await addProject(page, repo);
        await ready(page);
        await pickAgent(page);
        await setAccess(page, /Accès complet/);
        const [red, blue] = [png(40, 30, [220, 40, 40]), png(30, 40, [40, 80, 220])];
        await composerOf(page).click();
        await byBtn(page, "Ajouter", true).click();
        const chooser = page.waitForEvent("filechooser");
        await byItem(page, "Photos").click();
        await (await chooser).setFiles({ name: "rouge.png", mimeType: "image/png", buffer: red });
        await drafts(page).getByRole("img", { name: "rouge.png" }).waitFor();
        await poll(() => sendBtn(page).isEnabled()).toBe(true);
        expect(waiting()).toBe(1);
        await give(page, "paste", [{ name: "bleu.png", type: "image/png", bytes: blue }]);
        await poll(() => drafts(page).count()).toBe(2);
        await give(page, "drop", [{ name: "encore.png", type: "image/png", bytes: red }]);
        await poll(() => drafts(page).count()).toBe(3);
        await gone(page.locator(".att .th.sending"));
        expect(await page.locator(".cdrop").count()).toBe(0);
        expect(waiting()).toBe(3);
        await shot(page, "i1-composer");
        await byBtn(page, "Retirer encore.png").click();
        await poll(() => drafts(page).count()).toBe(2);
        await poll(waiting).toBe(2);
        await composerOf(page).focus();
        await give(page, "paste", [{ name: "cellules.png", type: "image/png", bytes: red }], "A1");
        expect(await drafts(page).count()).toBe(2);
        await give(page, "drop", [
          { name: "notes.txt", type: "text/plain", bytes: Buffer.from("x") },
        ]);
        await page.getByText("Seules les images (PNG, JPEG, GIF, WebP) et vidéos").waitFor();
        expect(await drafts(page).count()).toBe(2);
        await say(page, "Regarde ces deux images");
        await page.waitForURL(/\/t\//);
        threadUrl = page.url();
        await poll(() => sentImages(page).count()).toBe(2);
        await loadedImages(page);
        expect(await drafts(page).count()).toBe(0);
        expect(waiting()).toBe(0);
        await page.getByText("C'est fait, la réponse vaut 42.").waitFor();
        let back = await ui.openTurnDetail(page);
        const meta = `Pièces jointes : image/png, ${red.length} octets (image), image/png, ${blue.length} octets (image).`;
        await page.getByText(meta).waitFor();
        await back();
        await shot(page, "i2-fil");
        await page.reload();
        await poll(() => sentImages(page).count()).toBe(2);
        await loadedImages(page);
        await byBtn(page, "Agrandir rouge.png").click();
        const viewer = byDlg(page, "rouge.png");
        await viewer.getByRole("img").waitFor();
        await shot(page, "i3-agrandie");
        await page.keyboard.press("Escape");
        await gone(viewer);
        const heavy = png(1500, 1000, "noise");
        expect(heavy.length).toBeGreaterThan(4 * 1024 * 1024);
        const picker = page.getByLabel("Choisir des images");
        await picker.setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: heavy });
        await drafts(page).getByRole("img", { name: "photo.jpg" }).waitFor();
        await poll(() => sendBtn(page).isEnabled(), { timeout: 20_000 }).toBe(true);
        await sendBtn(page).click();
        await byBtn(page, "Agrandir photo.jpg").waitFor();
        await poll(() => sentImages(page).count()).toBe(3);
        await poll(() => page.getByText("C'est fait, la réponse vaut 42.").count()).toBe(2);
        back = await ui.openTurnDetail(page);
        await page.getByText(/Pièces jointes : image\/jpeg, \d+ octets \(image\)\./).waitFor();
        await back();
        const lastMsg = page.locator(".uw").last();
        expect(await lastMsg.locator(".u").count()).toBe(0);
        await lastMsg.hover();
        await byBtn(lastMsg, "Revenir ici").click();
        await byBtn(
          page.getByRole("group", { name: "Revenir à ce message" }),
          "Revenir ici",
        ).click();
        await drafts(page).getByRole("img", { name: "photo.jpg" }).waitFor();
        await poll(() => sentImages(page).count()).toBe(2);
        await poll(() => sendBtn(page).isEnabled()).toBe(true);
        expect(errors).toEqual([]);
      });
    });

    it("fits a phone's screen", () =>
      run({ viewport: { width: 390, height: 800 } }, async (page) => {
        await page.goto(threadUrl);
        await poll(() => sentImages(page).count()).toBe(2);
        const input = page.getByLabel("Choisir des images");
        await input.setInputFiles(
          [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
            name: `image-${n}.png`,
            mimeType: "image/png",
            buffer: png(20 + n, 20, [n * 30, 90, 160]),
          })),
        );
        await poll(() => drafts(page).count()).toBe(8);
        await gone(page.locator(".att .th.sending"));
        await input.setInputFiles({
          name: "de-trop.png",
          mimeType: "image/png",
          buffer: png(9, 9, [0, 0, 0]),
        });
        await page.getByText("Pas plus de 8 fichiers par message.").waitFor();
        expect(await drafts(page).count()).toBe(8);
        await shot(page, "i4-telephone");
        expect(await scrollWidth(page)).toBeLessThanOrEqual(390);
      }));

    it("analyzes a video in the browser, sends extracted frames + link to the agent, and streams playback on demand", () =>
      run(undefined, async (page) => {
        const errors: string[] = [];
        page.on("pageerror", (err) => errors.push(err.message));
        page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
        await page.goto(threadUrl);
        await ready(page);

        // Record a real playable WebM clip inside Chromium with a visual scene change (red -> blue).
        const webm = await recordClip(page);
        expect(webm.length).toBeGreaterThan(200);

        const beforePending = waiting();
        const picker = page.getByLabel("Choisir des images");
        await picker.setInputFiles({ name: "demo.webm", mimeType: "video/webm", buffer: webm });
        // Poster extracted in browser and sidecar frames uploaded without errors.
        await page.locator(".att .th.vid img").waitFor({ timeout: 15_000 });
        await gone(page.locator(".att .th.sending"), 15_000);
        await page.locator(".att .th.vid .th-dur").waitFor();
        expect(waiting()).toBe(beforePending + 1);

        await say(page, "Regarde cette vidéo");
        const playBtn = byBtn(page, "Lire demo.webm");
        await playBtn.waitFor({ timeout: 15_000 });
        expect(waiting()).toBe(beforePending);
        // Zero-idle-RAM invariant: no <video> mounted in the thread at rest.
        expect(await page.locator("video").count()).toBe(0);
        await poll(() => page.getByText("C'est fait, la réponse vaut 42.").count()).toBe(2);

        // Verify the agent received both the original video resource_link and extracted JPEG frames.
        const back = await ui.openTurnDetail(page);
        await page
          .getByText(/Pièces jointes : demo\.webm \(lien\), image\/jpeg, \d+ octets \(image\)/)
          .waitFor();
        await back();

        // Click to open the on-demand streaming player backed by a short-lived playback ticket.
        await playBtn.click();
        const dlg = byDlg(page, "demo.webm");
        const video = dlg.locator("video");
        await video.waitFor();
        expect(await video.getAttribute("src")).toMatch(/^\/api\/attachments\/t\//);
        await poll(() =>
          video.evaluate((v: HTMLVideoElement) => v.readyState),
        ).toBeGreaterThanOrEqual(1);
        await page.keyboard.press("Escape");
        await gone(dlg);
        expect(await page.locator("video").count()).toBe(0);
        expect(errors).toEqual([]);
      }));
  });

  describe("on-demand screens", () => {
    let wsThread: Promise<string> | undefined;
    const threadWithWorkspace = () =>
      (wsThread ??= withWorktree(
        "ondemand-demo",
        async ({ page }) => new URL(page.url()).pathname,
      ));
    const noMoreFiles = (page: Page) => page.route(/\/assets\//, (route) => route.abort());
    const withDrawn = (
      address: () => Promise<string>,
      chunk: RegExp,
      fn: (page: Page) => Promise<void>,
    ) =>
      run({ raw: true }, async (page) => {
        const arrived = page.waitForResponse((r) => chunk.test(r.url()) && r.ok());
        await page.goto(await address());
        await arrived;
        await fn(page);
      });

    it("« Nouveau projet » opens with no file left to fetch", () =>
      withDrawn(
        async () => env.url,
        /\/assets\/NewProjectDialog-[^/]+\.js/,
        async (page) => {
          const open = byBtn(page, "Nouveau projet").first();
          await open.waitFor();
          await noMoreFiles(page);
          await open.click();
          await byDlg(page, "Nouveau projet").waitFor();
        },
      ));

    it("« Modifications » opens with no file left to fetch", () =>
      withDrawn(
        async () => new URL(await threadWithWorkspace(), env.url).href + new URL(env.url).hash,
        /\/assets\/ReviewPanel-[^/]+\.js/,
        async (page) => {
          const open = byBtn(page, /^Modifications/);
          await open.waitFor();
          await noMoreFiles(page);
          await open.click();
          await byDlg(page, "Modifications").waitFor();
        },
      ));

    it("« Projets », « Pull requests » and « /log » show with no file left to fetch", () =>
      run(undefined, async (page) => {
        await ready(page);
        await noMoreFiles(page);
        await say(page, "/log");
        await byRegion(page, "Journal").waitFor();
        const pages = byNav(page, "Pages");
        await byBtn(pages, "Projets", true).click();
        await byRegion(page, "Projets").waitFor();
        await byBtn(pages, /^Pull requests/).click();
        await page.getByRole("tablist", { name: "Pull requests" }).waitFor();
      }));

    describe("a screen whose file could not be fetched", () => {
      const file = /\/assets\/NewProjectDialog-[^/]+\.js/;
      const failed = (page: Page) => byAlert(page, "Impossible de charger cet écran");
      const risen = (page: Page) =>
        poll(() => page.locator(".sheet.on").count(), { timeout: 5_000 }).toBe(1);
      const withMissing = (
        fn: (page: Page, state: { gone: boolean; asked: number }) => Promise<void>,
      ) =>
        run({ raw: true }, async (page) => {
          const state = { gone: true, asked: 0 };
          await page.route(file, (route) => {
            state.asked++;
            return state.gone
              ? route.fulfill({ status: 404, headers: { "cache-control": "no-store" }, body: "" })
              : route.continue();
          });
          await page.goto(env.url);
          await fn(page, state);
        });

      it("says so in a sheet closed like any other, without fetching in a loop", () =>
        withMissing(async (page, state) => {
          const open = byBtn(page, "Nouveau projet").first();
          await open.click();
          await failed(page).waitFor();
          await risen(page);
          await page.mouse.click(1200, 400);
          await gone(failed(page), 3_000);
          await open.click();
          await failed(page).waitFor();
          await risen(page);
          await page.keyboard.press("Escape");
          await gone(failed(page), 3_000);
          expect(state.asked).toBeGreaterThanOrEqual(1);
          expect(state.asked).toBeLessThanOrEqual(3);
        }));

      it("offers « Réessayer » once, then the page, which brings the screen back", () =>
        withMissing(async (page, state) => {
          const open = byBtn(page, "Nouveau projet").first();
          await open.click();
          await failed(page).waitFor();
          const [again, reload] = [
            byBtn(failed(page), "Réessayer"),
            byBtn(failed(page), "Recharger la page"),
          ];
          expect(await reload.count()).toBe(0);
          await again.click();
          await reload.waitFor();
          expect(await again.count()).toBe(0);
          await risen(page);
          await page.keyboard.press("Escape");
          await gone(failed(page), 3_000);
          await open.click();
          await again.waitFor();
          await again.click();
          await reload.waitFor();
          state.gone = false;
          const loaded = page.waitForEvent("load");
          await reload.click();
          await loaded;
          await open.click();
          await byDlg(page, "Nouveau projet").waitFor();
          expect(await failed(page).count()).toBe(0);
        }));
    });
  });
});
