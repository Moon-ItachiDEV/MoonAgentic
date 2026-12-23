import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Page } from "playwright";
import type { Thread } from "@moonagentic/protocol";
import { Store } from "../apps/server/src/store.ts";
import { startE2e, type E2eEnv } from "./harness.ts";
import { byBtn, byDlg, byItem, IPHONE, DESK, poll, scrollWidth, withPage } from "./ui.ts";
let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({
    prefix: "moon-missions-",
    prepare: ({ dir, dataDir }) => {
      mkdirSync(dataDir, { recursive: true });
      const store = new Store(path.join(dataDir, "state.sqlite"));
      const folder = path.join(dir, "workspace");
      mkdirSync(path.join(folder, "src"), { recursive: true });
      writeFileSync(path.join(folder, "src", "demo.ts"), "const demo = 1;");
      store.addProject({ id: "project", path: folder, name: "Relecture", createdAt: 1 });
      for (const id of ["owner", "task", "task2", "helper"]) {
        const row: Thread = {
          id,
          projectId: "project",
          title: id === "owner" ? "Coordination" : "Lecture " + id,
          agentId: "demo",
          permissionMode: "supervised",
          status: "idle",
          createdAt: 100,
          updatedAt: 200,
          ...(id === "owner"
            ? { kind: "coordinator" }
            : id === "helper"
              ? { parentId: "task", role: "helper", archived: true }
              : { openedBy: "owner" }),
        };
        store.addThread(row);
        if (id !== "owner") {
          for (let k = 0; k < 3; k++) {
            const key = "user:" + k;
            store.putItem(id, {
              id: key,
              at: 1 + k,
              kind: "user",
              text: "Relecture " + k,
              from: "coordinator",
            });
            store.beginAttempt(row, key, "Pilote " + k);
            store.putItem(id, {
              id: "answer:" + k,
              at: 10 + k,
              kind: "agent",
              text: "Résultat de la tentative " + k,
              agentId: "demo",
              authorName: "Pilote " + k,
            });
            store.endAttempt(
              { ...row, status: k === 0 ? "error" : "idle", error: "Erreur de vérification" },
              key,
              k === 1,
            );
          }
        }
      }
      for (const id of ["result:task:user:0", "result:task:user:2", "missing"])
        store.putItem("owner", {
          id,
          kind: "result",
          threadId: "task",
          title: "Lecture task",
          summary: id === "missing" ? "Non attribué" : "Retour " + id,
          failed: id.endsWith("0"),
          files: [],
          at: 100,
        });
      for (const row of [
        { threadId: "task", total: 60, cost: { amount: 4, currency: "EUR" } },
        { threadId: "helper", total: 40, cost: { amount: 3, currency: "USD" } },
        { threadId: "task", total: 1 },
      ])
        store.recordUsage({
          ...row,
          input: row.total,
          output: 0,
          cached: 0,
          at: 1,
          agentId: "demo",
          projectId: "project",
        });
      for (const id of ["routine1", "routine2"])
        store.putPlannerTask({
          id,
          projectId: "project",
          text: id,
          state: "next",
          access: "ask",
          createdAt: Date.now(),
          at: Date.now() + 86400000,
          ...(id === "routine1" ? { repeat: "daily" as const } : {}),
        });
      store.close();
    },
  });
});
afterAll(() => env?.stop());
async function board(page: Page) {
  await byBtn(page, "Ajouter", true).click();
  await byItem(page, "Plus", true).click();
  await byBtn(byDlg(page, "Ajouter"), "Suivi des missions").click();
  const desk = byDlg(page, "Suivi des missions");
  await desk.waitFor();
  return desk;
}
it("finds the exact failure or an unknown link in one click on the original report", () =>
  withPage(env, { ...IPHONE, path: "/t/owner" }, async (page) => {
    for (const [text, known] of [
      ["Retour result:task:user:0", true],
      ["Non attribué", false],
    ] as const) {
      const result = page.locator(".rsl", { hasText: text });
      await byBtn(result, "Origine du rapport").click();
      const desk = byDlg(page, "Suivi des missions");
      if (known) {
        await desk.getByText("Erreur de vérification").waitFor();
        expect(await desk.getByText(/Échec · Pilote 0/).count()).toBe(1);
        expect(await desk.getByText(/Pilote [12]/).count()).toBe(0);
      } else {
        await byBtn(desk, /Lien inconnu/).waitFor();
        expect(await desk.getByText(/Pilote /).count()).toBe(0);
      }
      await byBtn(desk, "Toutes les tentatives").click();
      await desk.getByText(/Interrompu · Pilote 1/).waitFor();
      await byBtn(desk, "Fermer", true).click();
      await desk.waitFor({ state: "hidden" });
    }
  }));
it.each([false, true])(
  "keeps all six tabs accessible on narrow English screens with expanded labels %s",
  (expand) =>
    withPage(
      env,
      { ...IPHONE, raw: true, viewport: { width: 320, height: 680 } },
      async (page, errors) => {
        await page.addInitScript((grow) => {
          localStorage.setItem("moonagentic.language", "en");
          localStorage.setItem("moonagentic.region", "en-GB");
          localStorage.setItem("moonagentic.pseudo", grow ? "1" : "");
        }, expand);
        const url = new URL(env.url);
        url.pathname = "/t/task";
        await page.goto(url.href);
        await byBtn(page, /^Attempt log/).click();
        const desk = byDlg(page, /^Mission tracking/);
        await desk.getByText(/Failure .*Pilote 0/).waitFor();
        await desk.getByText("Erreur de vérification", { exact: true }).waitFor();
        for (const [tab, proof] of [
          ["Criteria", /Add criterion/],
          ["Files", /Compare with/],
          ["Budget", /101 tokens/],
          ["Queue", /Coordinator queue/],
          ["Activity", /Last observed/],
          ["Attempts", /Unknown link/],
        ] as const) {
          await byBtn(desk, new RegExp("^" + tab + "(?: élargi.*| é.*)?$"))
            .first()
            .click();
          await desk.getByText(proof).first().waitFor();
          expect(await scrollWidth(page)).toBeLessThanOrEqual(320);
          expect(await desk.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
            1,
          );
        }
        expect(errors).toEqual([]);
      },
    ),
  60_000,
);

it("keeps the failed, interrupted and successful attempts separate and opens evidence", () =>
  withPage(env, { ...IPHONE, path: "/t/task" }, async (page, errors) => {
    const desk = await board(page);
    await desk.getByText("Erreur de vérification").waitFor();
    expect(await byBtn(desk, /Lien inconnu/).count()).toBe(1);
    expect(await byBtn(desk, /Rapport d’échec/).count()).toBe(1);
    expect(await desk.getByText(/Interrompu · Pilote 1/).count()).toBe(1);
    expect(await scrollWidth(page)).toBeLessThanOrEqual(IPHONE.viewport.width);
    await byBtn(desk, /Réponse ·/)
      .last()
      .click();
    await page.getByText("Résultat de la tentative 0").waitFor();
    expect(errors).toEqual([]);
  }));
it("shows the live cap and the same project after navigating between missions", () =>
  withPage(env, { ...DESK, path: "/t/task2" }, async (page) => {
    const desk = await board(page);
    await byBtn(desk, "File", true).click();
    await desk.getByText(/places occupées/).waitFor();
    await byBtn(desk, "Tentatives", true).click();
    await desk.getByRole("combobox", { name: "Mission", exact: true }).selectOption("task");
    await byBtn(desk, /Lien inconnu/).waitFor();
    await byBtn(desk, /Rapport d’échec/).click();
    await poll(() => new URL(page.url()).pathname).toContain("project");
  }));

it("only approves a criterion on explicit choice and keeps that version after reload", () =>
  withPage(env, { ...IPHONE, path: "/t/task" }, async (page) => {
    const desk = await board(page);
    await byBtn(desk, "Critères", true).click();
    await desk.getByLabel("Nouveau critère").fill("Livraison mobile");
    await byBtn(desk, "Ajouter le critère").click();
    await desk.getByText("Preuve absente").waitFor();
    const submit = byBtn(desk, "Valider cette version");
    expect(await submit.isEnabled()).toBe(false);
    await desk.getByRole("combobox", { name: "Preuve à examiner" }).selectOption({ index: 1 });
    await byBtn(desk, "Relier sans valider").click();
    await desk.getByText("À vérifier", { exact: true }).waitFor();
    await submit.click();
    await desk.getByText("Validé explicitement").waitFor();
    await page.reload();
    await board(page);
    await byBtn(desk, "Critères", true).click();
    await desk.getByText("Validé explicitement").waitFor();
    await desk.getByText(/Décisions précédentes/).click();
    expect(await byBtn(desk, /Réponse .*Résultat de la tentative 2/).count()).toBe(2);
    expect(await scrollWidth(page)).toBeLessThanOrEqual(IPHONE.viewport.width);
  }));

it("compares changed plans and confirms allocation of the two named missions", () =>
  withPage(env, { ...IPHONE, path: "/t/task" }, async (page) => {
    const desk = await board(page);
    await byBtn(desk, "Fichiers", true).click();
    await desk.getByRole("combobox", { name: "Comparer avec" }).selectOption("task2");
    const fields = desk.getByRole("textbox", { name: /Chemins prévus/ });
    for (const field of [fields.first(), fields.last()]) await field.fill("src/demo.ts");
    await desk.getByText(/Même fichier et dossier partagé/).waitFor();
    await desk.getByRole("checkbox").last().check();
    await desk.getByText(/Lecture seule déclarée/).waitFor();
    await byBtn(desk, "Revoir la répartition").click();
    await desk.getByText(/Enregistrer pour .*Lecture task.*Lecture task2/).waitFor();
    await byBtn(desk, "Confirmer la répartition").click();
    await desk.getByText(/Répartition enregistrée/).waitFor();
    expect(await scrollWidth(page)).toBeLessThanOrEqual(IPHONE.viewport.width);
  }));

for (const [device, options] of [
  ["phone", IPHONE],
  ["desktop", DESK],
] as const) {
  it(
    "keeps the budget button under the pointer during a late journal response on " + device,
    () =>
      withPage(env, { ...options, path: "/t/task" }, async (page, errors) => {
        let deliver: (() => void) | undefined;
        await page.routeWebSocket(/\/ws\b/, (socket) => {
          const upstream = socket.connectToServer();
          upstream.onMessage((data) => {
            if (String(data).includes('"type":"missionJournal"')) {
              deliver = () => socket.send(data);
            } else socket.send(data);
          });
        });
        await page.reload();
        const desk = await board(page);
        const budget = byBtn(desk, "Budget", true);
        await poll(() => !!deliver).toBe(true);
        // Keep the journal withheld until the sheet's own entrance has
        // finished. A stable hover frame can still be mid-transition on CI.
        await poll(() => desk.evaluate((el) => el.classList.contains("on"))).toBe(true);
        await desk.evaluate(async (el) => {
          await Promise.allSettled(el.getAnimations().map((a) => a.finished));
          await document.fonts.ready;
        });
        await budget.hover();
        const at = await budget.boundingBox();
        if (!at) throw Error("Bouton Budget introuvable");
        await page.mouse.down();
        deliver!();
        await desk.getByText("Erreur de vérification").waitFor();
        const moved = await budget.boundingBox();
        await page.mouse.up();
        expect(moved).not.toBeNull();
        // .press scales on pointer down. Only the centre must stay fixed.
        expect(Math.abs(moved!.y + moved!.height / 2 - at.y - at.height / 2)).toBeLessThanOrEqual(
          1,
        );
        expect(Math.abs(moved!.x + moved!.width / 2 - at.x - at.width / 2)).toBeLessThanOrEqual(1);
        await desk.getByText(/101 jetons/).waitFor();
        expect(errors).toEqual([]);
      }),
    60_000,
  );
}

it("keeps currencies and missing prices visible across a reconfigured budget", () =>
  withPage(env, { ...IPHONE, path: "/t/task" }, async (page) => {
    const desk = await board(page);
    await byBtn(desk, "Budget", true).click();
    await desk.getByText(/101 jetons/).waitFor();
    await desk.getByText(/4 EUR/).waitFor();
    await desk.getByText(/3 USD/).waitFor();
    await desk.getByText(/2 \/ 3 relevés/).waitFor();
    await desk.getByLabel("Plafond").fill("100");
    await byBtn(desk, "Enregistrer le budget").click();
    await desk.getByText(/80 % et 100 %$/).waitFor();
    await desk.getByRole("checkbox", { name: /Inclure les délégations/ }).uncheck();
    await byBtn(desk, "Enregistrer le budget").click();
    await desk.getByText(/61 jetons/).waitFor();
    expect(await desk.getByText(/Seuils atteints/).count()).toBe(0);
    expect(await scrollWidth(page)).toBeLessThanOrEqual(IPHONE.viewport.width);
  }));

it(
  "withdraws a confirmed pause when another device resumes during review",
  () =>
    withPage(env, { ...DESK, path: "/t/task" }, async (page) => {
      let hold = false;
      let release: (() => void) | undefined;
      await page.routeWebSocket(/\/ws\b/, (socket) => {
        const upstream = socket.connectToServer();
        upstream.onMessage((data) => {
          if (hold && String(data).includes('"activityControl"')) {
            release = () => socket.send(data);
            return;
          }
          socket.send(data);
        });
      });
      const second = await page.context().newPage();
      try {
        await second.goto(page.url());
        const b = await board(second);
        await byBtn(b, "Activité", true).click();
        const choose = async (desk: typeof b) => {
          await desk.getByRole("checkbox", { name: /routine1/ }).check();
          await byBtn(desk, "Vérifier la sélection").click();
        };
        await choose(b);
        await byBtn(b, "Confirmer la suspension").click();
        const known = (desk: typeof b) =>
          desk.getByText("Arrêt confirmé sur l’hôte", { exact: true });
        await known(b).waitFor();
        await page.reload();
        const a = await board(page);
        await byBtn(a, "Activité", true).click();
        await known(a).waitFor();
        for (const desk of [a, b]) {
          await byBtn(desk, "Reprendre", true).click();
          await choose(desk);
        }
        const resume = (desk: typeof b) => byBtn(desk, "Confirmer la reprise", true);
        expect(await resume(a).isEnabled()).toBe(true);
        hold = true;
        await resume(b).click();
        await b
          .locator("section.detail-card", { hasText: "routine1" })
          .getByText("En file", { exact: true })
          .waitFor();
        expect(await known(b).count()).toBe(0);
        await poll(() => known(a).count()).toBe(0);
        await poll(() => !!release).toBe(true);
        expect(await resume(a).isDisabled()).toBe(true);
        hold = false;
        release!();
        await a.getByText(/La sélection a changé/).waitFor();
        expect(await resume(a).isDisabled()).toBe(true);
        await byBtn(a, "Annuler", true).click();
        expect(await known(a).count()).toBe(0);
      } finally {
        await second.close();
      }
    }),
  60000,
);
it("loses the stop receipt over WebSocket and waits for host confirmation before letting one routine resume", () =>
  withPage(env, { ...IPHONE, path: "/t/task" }, async (page) => {
    let armed = false,
      cut = false;
    await page.routeWebSocket(/\/ws\b/, (socket) => {
      if (cut) {
        void socket.close({ code: 1011, reason: "interrompu" });
        return;
      }
      const upstream = socket.connectToServer();
      upstream.onMessage((data) => {
        if (armed && String(data).includes('"activityControl"')) {
          armed = false;
          cut = true;
          void socket.close({ code: 1011, reason: "réponse perdue" });
          return;
        }
        if (!cut) socket.send(data);
      });
    });
    await page.reload();
    const desk = await board(page);
    await byBtn(desk, "Activité", true).click();
    const confirmed = desk.getByText("Arrêt confirmé sur l’hôte", { exact: true });
    const unknown = desk.getByText("État inconnu", { exact: true });
    for (const name of ["routine1", "routine2"])
      await desk.getByRole("checkbox", { name: new RegExp(name) }).check();
    await byBtn(desk, "Vérifier la sélection").click();
    expect(await confirmed.count()).toBe(0);
    armed = true;
    await byBtn(desk, "Confirmer la suspension").click();
    await poll(() => cut).toBe(true);
    await poll(() => unknown.count()).toBe(2);
    expect(await confirmed.count()).toBe(0);
    cut = false;
    await poll(() => confirmed.count(), { timeout: 20000 }).toBe(2);
    await byBtn(desk, "Reprendre", true).click();
    await desk.getByRole("checkbox", { name: /routine2/ }).check();
    await byBtn(desk, "Vérifier la sélection").click();
    await byBtn(desk, "Confirmer la reprise").click();
    await poll(() => confirmed.count()).toBe(1);
    await desk.getByRole("checkbox", { name: /routine1/ }).waitFor();
    expect(await scrollWidth(page)).toBeLessThanOrEqual(IPHONE.viewport.width);
  }));
it.each(["Budget", "Fichiers"])(
  "protects the pending edit during a refresh of %s from another screen",
  (tab) =>
    withPage(env, { ...DESK, path: "/t/task2" }, async (page) => {
      const budget = tab === "Budget";
      const second = await page.context().newPage();
      try {
        await second.goto(page.url());
        const a = await board(page);
        const b = await board(second);
        const field = (desk: typeof a) =>
          budget
            ? desk.getByLabel("Plafond", { exact: true })
            : desk.getByRole("textbox", { name: /Chemins prévus/ }).first();
        const save = (desk: typeof a) =>
          byBtn(desk, budget ? "Enregistrer le budget" : "Revoir la répartition", true);
        for (const desk of [a, b]) {
          await byBtn(desk, tab, true).click();
          if (!budget)
            await desk.getByRole("combobox", { name: "Comparer avec" }).selectOption("owner");
          await field(desk).fill(
            desk === a ? (budget ? "500" : "src/local.ts") : budget ? "600" : "src/new.ts",
          );
        }
        await save(b).click();
        if (!budget) await byBtn(b, "Confirmer la répartition", true).click();
        await b.getByText(budget ? /Budget enregistré/ : /Répartition enregistrée/).waitFor();
        await byBtn(a, budget ? "Actualiser les relevés" : "Actualiser les dossiers", true).click();
        await a
          .getByText(budget ? /Plafond suivi .*600/ : /src\/new.ts/)
          .first()
          .waitFor();
        expect(await save(a).isDisabled()).toBe(true);
        expect(await field(a).inputValue()).toBe(budget ? "500" : "src/local.ts");
        await byBtn(a, "Utiliser la version reçue", true).click();
        expect(await field(a).inputValue()).toBe(budget ? "600" : "src/new.ts");
      } finally {
        await second.close();
      }
    }),
  60_000,
);
