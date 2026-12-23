// Real coordinator records, an empty directory per project, no access carried by the template.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PlannerTask } from "@moonagentic/protocol";
import { beforeAll, afterAll, it, expect } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { type E2eEnv, startE2e } from "./harness.ts";
import { withPage, byBtn, byDlg, DESK, IPHONE, gone, poll } from "./ui.ts";
let env: E2eEnv;
let db: DatabaseSync;
const targets = ["premier", "deuxième", "troisième"];
beforeAll(async () => {
  env = await startE2e({
    prefix: "moon-procedures-",
    prepare: ({ dir, dataDir }) => {
      mkdirSync(dataDir, { recursive: true });
      const store = new Store(path.join(dataDir, "state.sqlite"));
      for (const [i, name] of targets.entries()) {
        const folder = path.join(dir, "private" + i);
        mkdirSync(folder);
        const projectId = "p" + i;
        store.addProject({ id: projectId, name, path: folder, createdAt: 100 });
        store.addThread({
          id: "coord" + i,
          projectId,
          agentId: "demo",
          kind: "coordinator",
          permissionMode: "supervised",
          status: "idle",
          updatedAt: 100,
          createdAt: 100,
          title: "Coordination",
        });
      }
      store.close();
    },
  });
  db = new DatabaseSync(path.join(env.dataDir, "state.sqlite"), { readOnly: true });
});
afterAll(() => {
  db?.close();
  return env?.stop();
});
function tasks() {
  return db
    .prepare("SELECT data FROM planner_tasks")
    .all()
    .map((row) => JSON.parse(String(row.data)) as PlannerTask);
}

it("drops source parameters on a destination change and validates the real local clock", () =>
  withPage(
    env,
    { ...IPHONE, path: "/planner", timezoneId: "Europe/Paris" },
    async (page, errors) => {
      await byBtn(page, "Procédures", true).click();
      const form = byDlg(page, "Procédures", true),
        dest = form.getByLabel("Projet destinataire"),
        objective = form.getByLabel("Objectif commun"),
        evidence = form.getByLabel(/Preuve à fournir/),
        time = form.getByLabel("Départ sur cet appareil"),
        preview = byBtn(form, "Prévisualiser la procédure");
      await dest.selectOption("p0");
      await objective.fill("Source /privé/atelier");
      await evidence.fill("Preuve personnelle");
      await form.getByLabel("Agent responsable").first().selectOption("demo");
      const year = new Date().getFullYear() + 2;
      const lastSunday = 31 - new Date(Date.UTC(year, 2, 31)).getUTCDay();
      await time.fill(`${year}-03-${lastSunday}T02:30`);
      expect.soft(await preview.isDisabled()).toBe(true);
      await time.fill(`${year}-03-${lastSunday}T03:30`);
      expect(await preview.isEnabled()).toBe(true);
      await dest.selectOption("p1");
      expect.soft(await objective.inputValue()).toBe("");
      expect.soft(await evidence.inputValue()).toBe("");
      expect(await form.getByLabel("Agent responsable").first().inputValue()).toBe("");
      expect(await preview.isDisabled()).toBe(true);
      expect(errors).toEqual([]);
    },
  ));

it("creates three disjoint seven-step deliveries, retaining manual gates and no prior binding", () =>
  withPage(env, { ...DESK, path: "/planner" }, async (page, errors) => {
    const form = byDlg(page, "Procédures", true),
      preview = byDlg(page, "Aperçu de la procédure", true);
    const known = new Set<string>();
    for (const [i, name] of targets.entries()) {
      await byBtn(page, "Procédures", true).click();
      await form.getByLabel("Projet destinataire").selectOption("p" + i);
      await form.getByLabel("Objectif commun").fill("Livraison " + name);
      const evidence = form.getByLabel(/Preuve à fournir/);
      if (!i) {
        await evidence.fill("Rapport /privé/atelier");
        await form.getByLabel("Agent responsable").first().selectOption("demo");
        await byBtn(form, "Enregistrer le modèle 1", true).click();
      } else {
        expect(await evidence.inputValue()).toBe("");
        expect(await form.getByLabel("Agent responsable").first().inputValue()).toBe("");
      }
      await byBtn(form, "Prévisualiser la procédure").click();
      await preview.waitFor();
      expect(await preview.getByText(/Pause manuelle/).count()).toBe(2);
      expect(tasks()).toHaveLength(7 * i);
      await byBtn(preview, "Créer les 7 tâches").click();
      await gone(preview);
      const list = tasks().filter((t) => t.projectId === "p" + i);
      expect(list).toHaveLength(7);
      let parent: string | undefined;
      for (let n = 0; n < 7; n++) {
        const row = list.find((t) => t.after === parent)!;
        expect(row).toBeDefined();
        expect(known.has(row.id)).toBe(false);
        known.add(row.id);
        expect(row.access).toBe("ask");
        expect(row.threadId).toBeUndefined();
        expect(row.agentId).toBe(!i && !n ? "demo" : undefined);
        expect(row.state).toBe(n === 2 || n === 6 ? "paused" : "next");
        expect(row.text).toContain("Livraison " + name);
        expect(row.text.includes("/privé/atelier")).toBe(i === 0);
        parent = row.id;
      }
    }
    expect(known.size).toBe(21);
    expect(errors).toEqual([]);
  }));

it("withdraws private instructions on a remote lock, including the preview", () =>
  withPage(env, { ...DESK, raw: true }, async (page, errors) => {
    const replies = new Map<string, string>();
    let send: (data: string) => void = () => {
      throw new Error("offline");
    };
    await page.routeWebSocket(/\/ws\b/, (socket) => {
      const server = socket.connectToServer();
      send = (data) => server.send(data);
      server.onMessage((data) => {
        const msg = JSON.parse(String(data));
        if (msg.requestId) replies.set(msg.requestId, msg.type);
        socket.send(data);
      });
    });
    const call = async (type: string, rest: object = {}) => {
      send(JSON.stringify({ type, requestId: type, ...rest }));
      await poll(() => replies.get(type)).toBe("done");
    };
    const url = new URL(env.url);
    url.pathname = "/planner";
    await page.goto(url.href);
    await byBtn(page, "Procédures", true).waitFor();
    await call("lock.setPin", { pin: "561930" });
    try {
      await byBtn(page, "Procédures", true).click();
      const form = byDlg(page, "Procédures", true);
      await form.getByLabel("Projet destinataire").selectOption("p2");
      await form.getByLabel("Objectif commun").fill("Procédure confidentielle");
      await byBtn(form, "Prévisualiser la procédure").click();
      const secret = page.getByText(/Procédure confidentielle/);
      await secret.first().waitFor();
      await call("lock.project", { projectId: "p2" });
      await poll(() => secret.count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await call("lock.reset");
    }
  }));
