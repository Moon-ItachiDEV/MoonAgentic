import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Page, WebSocketRoute } from "playwright";
import { Store } from "../apps/server/src/store.ts";
import { composerOf, startE2e, type E2eEnv } from "./harness.ts";
import { byBtn, byDlg, poll } from "./ui.ts";

let env: E2eEnv;
let mobileToken: string;
const incidents = {
  control: "Message et dernière réponse affichés",
  closed: "Livraison en attente",
  offline: "Appareil de réception déconnecté",
  delegate: "Travail délégué terminé",
  receipt: "Aucun reçu de l’autre écran",
  drawing: "Affichage non confirmé",
  rejected: "Le serveur a refusé la demande",
  broken: "Le tour de l’agent est en erreur",
  waiting: "L’agent attend une décision",
  cancelled: "Le tour a été interrompu",
  missing: "Réception serveur non mesurée",
  retry: "Envoi retransmis avec le même identifiant",
} as const;
type Incident = keyof typeof incidents;
const examples = Object.keys(incidents) as Incident[];
beforeAll(async () => {
  env = await startE2e({
    prefix: "moon-journey-",
    prepare: ({ dir, dataDir }) => {
      mkdirSync(dataDir, { recursive: true });
      const store = new Store(path.join(dataDir, "state.sqlite"));
      const folder = path.join(dir, "Atelier");
      mkdirSync(folder);
      store.addProject({
        id: "atelier",
        name: "Atelier confidentiel",
        path: folder,
        createdAt: 100,
      });
      for (const id of examples) {
        store.addThread({
          id: "fil-" + id,
          title: "Libellé privé " + id,
          projectId: "atelier",
          agentId: "demo",
          plan:
            id === "delegate"
              ? { from: "tool", entries: [{ content: "Relecture", status: "pending" }] }
              : undefined,
          permissionMode: id === "waiting" || id === "cancelled" ? "supervised" : "full",
          status: "idle",
          createdAt: 100,
          updatedAt: 100,
        });
        store.putItem("fil-" + id, {
          kind: "user",
          id: "original",
          text: "Premier envoi",
          at: 100,
        });
      }
      store.close();
    },
  });
  const ticket = await fetch(env.origin + "/api/pair/start", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + env.token },
    body: "{}",
  });
  const { code } = await ticket.json();
  const phone = await fetch(env.origin + "/api/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name: "Téléphone privé" }),
  });
  expect(phone.ok).toBe(true);
  mobileToken = (await phone.json()).token;
});
afterAll(() => env?.stop());
async function visit(page: Page, route: string) {
  // Stay in the same tab, like the app router. A full reload clears an opt-in.
  await page.evaluate((route) => {
    history.pushState(null, "", route);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, route);
  await page.locator("[data-connected=yes]").waitFor();
  if (route.startsWith("/t/")) await page.locator('[data-item="original"]').waitFor();
}
const panel = (page: Page) => byDlg(page, "Trajet d’un envoi");
async function closePanel(page: Page) {
  await byBtn(panel(page), "Fermer", true).click();
  await panel(page).waitFor({ state: "detached" });
}

it.each(examples)("traces one message on a paired phone, with incident %s", async (id) => {
  const { page, context } = await env.openPage({ raw: true });
  const { page: phone, context: mobile } = await env.openPage({
    raw: true,
    viewport: { width: 320, height: 780 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    let block = false;
    let receiver: WebSocketRoute | undefined, peer: WebSocketRoute | undefined;
    let replay = false;
    const outbound: string[] = [];
    await phone.routeWebSocket(/\/ws\b/, (socket) => {
      if (block) {
        void socket.close({ code: 1011 });
        return;
      }
      receiver = socket;
      const upstream = socket.connectToServer();
      peer = upstream;
      socket.onMessage((data) => {
        const f = JSON.parse(String(data));
        if (
          f.type === "journey" &&
          ((id === "receipt" && f.operation.kind === "received") ||
            (id === "drawing" && f.operation.kind === "shown"))
        )
          return;
        upstream.send(data);
      });
    });
    await page.routeWebSocket(/\/ws\b/, (socket) => {
      const upstream = socket.connectToServer();
      socket.onMessage((data) => {
        const f = JSON.parse(String(data));
        if (f.type === "thread.send") {
          outbound.push(f.sendId);
          if (id === "rejected") {
            upstream.send(JSON.stringify({ ...f, expected: "révision périmée" }));
            return;
          }
          if (id === "retry" && !replay) {
            replay = true;
            void socket.close({ code: 1011 });
            return;
          }
        }
        upstream.send(data);
      });
      upstream.onMessage((data) => {
        const f = JSON.parse(String(data));
        if (
          id === "missing" &&
          f.type === "journey" &&
          f.update.kind === "track" &&
          f.update.events.length
        )
          return;
        socket.send(data);
      });
    });
    await Promise.all(
      [
        [page, env.token],
        [phone, mobileToken],
      ].map(async ([client, key]) => {
        const screen = client as Page;
        await screen.goto(
          env.origin + "/reglages/general#token=" + encodeURIComponent(key as string),
        );
        await screen.locator("[data-connected=yes]").waitFor();
        await byBtn(screen, "Suivre un envoi", true).click();
      }),
    );
    await byBtn(panel(phone), "Recevoir sur cet écran").click();
    const code = await panel(phone).locator(".path-code").innerText();
    expect(await panel(phone).evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await panel(page).getByLabel("Code de l’écran de réception").fill(code);
    await byBtn(panel(page), "Suivre le prochain envoi").click();
    await panel(page)
      .getByText(/Écrans reliés/)
      .waitFor();
    await panel(phone)
      .getByText(/Écran de réception prêt/)
      .waitFor();
    const route = "/t/fil-" + id;
    await Promise.all([closePanel(page), closePanel(phone)]);
    await visit(page, route);
    if (id !== "closed") await visit(phone, route);
    if (id === "offline") {
      block = true;
      await Promise.all([peer!.close({ code: 1000 }), receiver!.close({ code: 1011 })]);
      await phone.locator("[data-connected=yes]").waitFor({ state: "detached" });
    }
    const value =
      id === "delegate"
        ? "/delegue Relecture = Relis ce fichier"
        : "Donnée confidentielle " + id + (id === "broken" ? " boom" : "");
    const input = composerOf(page);
    const start = Date.now();
    await input.fill(value);
    await input.press("Enter");
    if (id === "cancelled") {
      await byBtn(page, "Arrêter", true).waitFor();
      await byBtn(page, "Arrêter", true).click();
    }
    await byBtn(page, "Voir le trajet", true).click();
    const sheet = panel(page);
    // Missing receipts must still be missing after the sending side has
    // finished. Don't accept an in-flight transition as an incident.
    if (["drawing", "receipt"].includes(id))
      await sheet.getByText("Tour terminé", { exact: true }).waitFor();
    if (["missing", "control"].includes(id))
      await sheet.getByText("Envoi confirmé", { exact: true }).waitFor();
    await sheet.getByText(new RegExp(incidents[id])).first().waitFor({ timeout: 20000 });
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThan(120000);
    if (id === "delegate") await sheet.getByText("Étape déléguée", { exact: true }).waitFor();
    if (id === "offline") block = false;
    if (id === "closed") await visit(phone, route);
    if (["closed", "offline", "retry"].includes(id))
      await sheet.getByText(/Message et dernière réponse affichés/).waitFor({ timeout: 20000 });
    if (["control", "closed", "offline", "retry"].includes(id))
      await phone
        .getByText(/C.est fait, la réponse vaut 42/)
        .first()
        .waitFor();
    if (id === "retry") {
      expect(outbound).toHaveLength(2);
      expect(new Set(outbound).size).toBe(1);
      await poll(() => phone.locator(".uw").filter({ hasText: value }).count()).toBe(1);
    }
    if (id === "control") {
      const pending = page.waitForEvent("download");
      await byBtn(sheet, "Télécharger l’extrait").click();
      const exported = path.join(env.dir, "extrait.json");
      await (await pending).saveAs(exported);
      const data = readFileSync(exported, "utf8");
      const json = JSON.parse(data);
      const stages = (events: { stage: string }[]) => events.map((e) => e.stage);
      expect(stages(json.local)).toEqual(
        expect.arrayContaining(["input", "submit", "socket", "confirmed"]),
      );
      expect(stages(json.server)).toEqual(
        expect.arrayContaining([
          "accepted",
          "saved",
          "receivedUser",
          "shownUser",
          "prompt",
          "answer",
          "shownAnswer",
          "done",
        ]),
      );
      expect(data).not.toMatch(
        /fil-|Donnée|Atelier|privé|Téléphone|réponse vaut|requestId|nonce|itemId|\.sqlite/i,
      );
      for (const secret of [env.token, mobileToken, ...outbound, code.replaceAll(" ", "")])
        expect(data.includes(secret)).toBe(false);
    }
    await byBtn(sheet, "Arrêter et effacer").click();
    await sheet.getByText(/Ouvre ce panneau/).waitFor();
    await closePanel(page);
    expect(await byBtn(page, "Voir le trajet", true).count()).toBe(0);
    process.stdout.write(`Trajet ${id} — ${elapsed} ms\n`);
  } finally {
    await mobile.close();
    await context.close();
  }
});
