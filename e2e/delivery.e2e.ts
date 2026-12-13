import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { startE2e, type E2eEnv, git, initE2eGitRepo } from "./harness.ts";
import { byBtn, byDlg, IPHONE, DESK, poll, scrollWidth, withPage } from "./ui.ts";
import { standIn } from "./stand-in.ts";
let env: E2eEnv, log: string;
const repo = "moon/demo",
  url = "https://github.com/" + repo + "/pull/42",
  head = "d".repeat(40);
const pr = {
  number: 42,
  url,
  title: "Nouvelle branche",
  headRefName: "feature",
  baseRefName: "main",
  headRefOid: head,
  isDraft: false,
  isCrossRepository: false,
  body: "Dépend de #41",
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  files: { totalCount: 0, nodes: [] },
  commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { state: "SUCCESS" } } }] },
};
function response(sha: string) {
  const check = {
    __typename: "CheckRun",
    name: "Bureau",
    status: "COMPLETED",
    conclusion: "SUCCESS",
    checkSuite: { commit: { oid: sha }, workflowRun: { databaseId: 1, runAttempt: 2 } },
  };
  return {
    data: {
      repository: {
        nameWithOwner: repo,
        pullRequest: {
          ...pr,
          headRefOid: sha,
          state: "OPEN",
          commits: {
            nodes: [
              {
                commit: {
                  oid: sha,
                  statusCheckRollup: { contexts: { totalCount: 1, nodes: [check] } },
                },
              },
            ],
          },
        },
      },
    },
  };
}
beforeAll(async () => {
  env = await startE2e({
    prefix: "moon-delivery-",
    prepare: ({ dir, dataDir }) => {
      mkdirSync(dataDir, { recursive: true });
      const folder = path.join(dir, "demo"),
        bin = path.join(dir, "bin");
      initE2eGitRepo(folder, { "demo.txt": "test" });
      git(folder, "remote", "add", "origin", "https://github.com/moon/demo.git");
      git(folder, "config", "protocol.https.allow", "never");
      const store = new Store(path.join(dataDir, "state.sqlite"));
      store.addProject({ id: "project", path: folder, name: "Démo", createdAt: 1 });
      store.close();
      log = path.join(dir, "operations.txt");
      const data = {
        data: {
          repository: {
            nameWithOwner: repo,
            defaultBranchRef: { name: "main" },
            pullRequests: { totalCount: 1, nodes: [pr] },
            recent: { nodes: [{ number: 41 }] },
          },
        },
      };
      standIn(
        bin,
        "gh",
        `import {appendFileSync,readFileSync} from 'node:fs';
   if(process.argv.slice(2).join(' ')!=='api graphql --input -')process.exit(1)
   const {query,variables}=JSON.parse(readFileSync(0,'utf8'))
   appendFileSync(${JSON.stringify(log)},query.split('(')[0]+' '+JSON.stringify(variables)+'\\n')
   const result=query.startsWith('query Edges')?${JSON.stringify(data)}:${JSON.stringify(response(head))}
   process.stdout.write(JSON.stringify(result))
  `,
      );
      return { PATH: bin + path.delimiter + process.env.PATH };
    },
  });
});
afterAll(() => env?.stop());
it("follows a linked project through GitHub reads and rejects two old successful heads", () =>
  withPage(env, { ...IPHONE, path: "/pull-requests" }, async (page, errors) => {
    await byBtn(page, "Dépendances et livraisons").click();
    const desk = byDlg(page, "Suivi GitHub");
    await byBtn(desk, "Lire sur GitHub").click();
    await desk.getByText("À examiner en premier · #42").waitFor();
    await byBtn(desk, "Contrôles de #42").click();
    await desk.getByText("Bureau · Réussi").waitFor();
    await desk.getByText("Essai 2").waitFor();
    await desk.getByText("Importer un relevé GitHub").click();
    for (const sha of ["a", "b", "d"]) {
      const revision = sha.repeat(40);
      await desk.getByLabel("Relevé JSON").setInputFiles({
        name: "checks.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(response(revision))),
      });
      await desk.getByText(revision, { exact: true }).first().waitFor();
      await poll(() => desk.getByText("Bureau · Réussi").count()).toBe(sha === "d" ? 1 : 0);
      expect(await scrollWidth(page)).toBeLessThanOrEqual(IPHONE.viewport.width);
    }
    // Queue older reads and finish them out of order after the last file has painted.
    await page.evaluate(() => {
      const previous = File.prototype.text;
      const waiting = new Map<string, () => void>();
      File.prototype.text = async function () {
        if (this.name !== "d.json")
          await new Promise<void>((resolve) => waiting.set(this.name, resolve));
        return previous.call(this);
      };
      window.addEventListener("delivery-finish", (e) =>
        waiting.get((e as CustomEvent<string>).detail)?.(),
      );
    });
    for (const sha of ["a", "b", "d"]) {
      await desk
        .getByLabel("Relevé JSON")
        .setInputFiles({
          name: sha + ".json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(response(sha.repeat(40)))),
        });
    }
    await desk.getByText("Bureau · Réussi").waitFor();
    for (const name of ["b.json", "a.json"]) {
      await page.evaluate(
        (name) =>
          new Promise<void>((resolve) => {
            window.dispatchEvent(new CustomEvent("delivery-finish", { detail: name }));
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }),
        name,
      );
      expect(await desk.getByText(head, { exact: true }).count()).toBe(2);
      expect(await desk.getByText("Bureau · Réussi").count()).toBe(1);
    }
    const events = readFileSync(log, "utf8").trim().split("\n");
    expect(events.map((e) => e.split(" {")[0])).toEqual(["query Edges", "query Checks"]);
    expect(errors).toEqual([]);
  }));
it("does not turn a closed issue into a green test", () =>
  withPage(env, { ...DESK, path: "/pull-requests" }, async (page, errors) => {
    await byBtn(page, "Dépendances et livraisons").click();
    const desk = byDlg(page, "Suivi GitHub");
    await byBtn(desk, "Dossier de correction").click();
    await desk.getByLabel("Numéro de l’issue").fill("41");
    await desk.getByText("Importer un relevé GitHub").click();
    const source = {
      ...pr,
      state: "MERGED",
      baseRefOid: "f".repeat(40),
      repository: { nameWithOwner: repo },
      mergedAt: "2026-02-01",
      mergeCommit: { oid: head },
      commits: { nodes: [{ commit: { oid: head, committedDate: "2026-01-30" } }] },
    };
    const issue = {
      number: 41,
      title: "Bug",
      url,
      body: "Reproduction",
      state: "CLOSED",
      closedAt: "2026-02-01",
      timelineItems: { totalCount: 1, nodes: [{ source }] },
    };
    await desk.getByLabel("Relevé JSON").setInputFiles({
      name: "issue.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ repository: { nameWithOwner: repo, issue } })),
    });
    await desk.getByLabel("Changement à associer").selectOption(url);
    await desk.getByText("Preuves manquantes · 4").waitFor();
    const summary = desk.getByLabel("Synthèse modifiable");
    expect(await summary.inputValue()).toContain(
      "Test réussi sur la révision corrigée après le changement",
    );
    await summary.fill("À examiner ensemble");
    expect(await summary.inputValue()).toBe("À examiner ensemble");
    expect(errors).toEqual([]);
  }));
