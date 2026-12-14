// Similar labels come from the agent. Verify visible scope and the exact outbound
// request across threads, including replacement during a pointer gesture.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Page } from "playwright";
import type { PendingRequest, PermissionOption, PendingQuestion } from "@moonagentic/protocol";
import { Store } from "../apps/server/src/store.ts";
import { startE2e, type E2eEnv } from "./harness.ts";
import { withPage, byBtn, byDlg, IPHONE, poll, gone, scrollWidth } from "./ui.ts";
let env: E2eEnv;
const projects = ["Quartz", "Opales", "Jasmin"];
beforeAll(async () => {
  env = await startE2e({
    prefix: "moon-scopes-",
    prepare: ({ dir, dataDir }) => {
      mkdirSync(dataDir, { recursive: true });
      const store = new Store(path.join(dataDir, "state.sqlite"));
      for (const [index, name] of projects.entries()) {
        const folder = path.join(dir, "folder" + index);
        mkdirSync(folder);
        const projectId = "p" + index;
        store.addProject({ id: projectId, name, path: folder, createdAt: 100 });
        store.addThread({
          id: "t" + index,
          projectId,
          agentId: "demo",
          permissionMode: "supervised",
          status: "idle",
          updatedAt: 100,
          createdAt: 100,
          title: "Même fil",
        });
      }
      store.close();
    },
  });
});
afterAll(() => env?.stop());

function request(i: number, options: PermissionOption[]): PendingRequest {
  return {
    threadId: "t" + (i % 3),
    itemId: "ask-" + i,
    title: "Même demande",
    at: 100 + i,
    options,
  };
}
async function control(page: Page) {
  const responses: { threadId: string; itemId: string; optionId: string }[] = [];
  let update: (requests: PendingRequest[]) => void = () => {
    throw new Error("offline");
  };
  await page.routeWebSocket(/\/ws\b/, (socket) => {
    const host = socket.connectToServer();
    update = (requests) => socket.send(JSON.stringify({ type: "requests", requests }));
    socket.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === "permission.respond") responses.push(msg);
      else host.send(data);
    });
  });
  const url = new URL(env.url);
  url.pathname = "/t/t0";
  await page.goto(url.href);
  await page.locator("textarea[data-thread-id=t0]").waitFor();
  return { responses, update, card: page.locator(".dc") };
}
const one: PermissionOption = { kind: "allow_once", optionId: "same", name: "Accord" };
const durable: PermissionOption = { kind: "allow_always", optionId: "same", name: "Accord" };
const cases: [PermissionOption[], RegExp][] = [
  [[one], /Une seule fois .*peut démarrer/],
  [[durable], /Autorisation durable .*Durée exacte inconnue/],
  [[{ ...one, kind: "reject_once" }], /Une seule fois .*refusée/],
  [[{ ...one, kind: "reject_always" }], /Refus durable .*Durée exacte inconnue/],
  [
    [one, { kind: "allow_always", scope: "thread", optionId: "moon:thread", name: "Ce fil" }],
    /Ce fil uniquement .*redémarrage/,
  ],
];
const raw = {
  ...IPHONE,
  raw: true,
  reducedMotion: "reduce" as const,
  viewport: { width: 320, height: 710 },
};
it("separates multi-choice drafts, including a revised form with the same id and timestamp", () =>
  withPage(env, raw, async (page, errors) => {
    const answers: unknown[] = [];
    let ask: (questions: PendingQuestion[]) => void = () => {
      throw Error("offline");
    };
    await page.routeWebSocket(/\/ws\b/, (socket) => {
      const host = socket.connectToServer();
      ask = (questions) => socket.send(JSON.stringify({ type: "questions", questions }));
      socket.onMessage((data) => {
        const msg = JSON.parse(String(data));
        if (["permission.respond", "question.respond", "thread.send"].includes(msg.type))
          answers.push(msg);
        else host.send(data);
      });
    });
    const url = new URL(env.url);
    url.pathname = "/t/t0";
    await page.goto(url.href);
    await page.locator("textarea[data-thread-id=t0]").waitFor();
    const form = (index: number, title: string): PendingQuestion => ({
      threadId: "t" + index,
      itemId: "qa" + index,
      at: 100,
      questions: [{ question: title, options: ["Matin", "Soir"], multi: true }],
    });
    const a = form(0, "Horaires A"),
      b = form(1, "Horaires B");
    ask([a, b]);
    const card = page.locator(".dc");
    const next = byBtn(card, "Demande suivante");
    const field = card.getByLabel("Ta réponse");
    const check = async (label: "A" | "B") => {
      await poll(() => field.inputValue()).toBe("Brouillon " + label);
      for (const name of ["Matin", "Soir"]) {
        expect(await byBtn(card, new RegExp(name)).getAttribute("aria-pressed")).toBe(
          String((label === "A") === (name === "Matin")),
        );
      }
      expect(answers).toEqual([]);
    };
    for (const [label, option] of [
      ["A", "Matin"],
      ["B", "Soir"],
    ] as const) {
      await card.getByText("Horaires " + label).waitFor();
      await byBtn(card, new RegExp(option)).tap();
      await byBtn(card, /Autre chose/).tap();
      await field.fill("Brouillon " + label);
      await byBtn(card, "Plus tard").tap();
      await byBtn(page, /Rouvrir la demande/).tap();
      await check(label);
      await next.tap();
    }
    await check("A");
    await page.setViewportSize({ width: 710, height: 320 });
    await page.setViewportSize({ width: 320, height: 710 });
    await check("A");
    await next.tap();
    await check("B");
    await next.tap();
    await check("A");
    ask([form(0, "Remplacement A"), b]);
    await card.getByText("Remplacement A").waitFor();
    expect(await field.count()).toBe(0);
    expect(await byBtn(card, /Matin/).getAttribute("aria-pressed")).toBe("false");
    ask([b]);
    await gone(next);
    await check("B");
    await field.press("Enter");
    await poll(() => answers.length).toBe(1);
    expect(answers[0]).toMatchObject({
      type: "question.respond",
      threadId: "t1",
      itemId: "qa1",
      answers: [{ picks: ["Soir"], text: "Brouillon B" }],
    });
    expect(errors).toEqual([]);
  }));

it("shows ten distinct scopes across three projects, without answering on return", () =>
  withPage(env, raw, async (page, errors) => {
    const { card, update, responses } = await control(page);
    for (let i = 0; i < 10; i++) {
      const [options, meaning] = cases[i % cases.length]!;
      update([request(i, options)]);
      const details = byBtn(card, /Portée des choix/);
      await poll(async () => await details.innerText()).toContain(projects[i % 3]!);
      await details.tap();
      const scope = byDlg(page, "Portée des choix");
      await scope.getByText(meaning).waitFor();
      expect(await scope.innerText()).toContain("Agent de démo");
      expect(await scrollWidth(page)).toBeLessThanOrEqual(320);
      await byBtn(scope, "Retour sans répondre").tap();
      await gone(scope);
      if (options[0]!.kind === "reject_always")
        expect.soft(await byBtn(card, /Autre chose/).count()).toBe(0);
      expect(responses).toEqual([]);
    }
    expect(errors).toEqual([]);
  }));
for (const touch of [false, true])
  it(`does not grant a replacement permission that appears under a held ${touch ? "touch" : "pointer"}`, () =>
    withPage(env, raw, async (page, errors) => {
      const { card, update, responses } = await control(page);
      const grant = byBtn(card, /Accord/);
      update([request(1, [one])]);
      await grant.waitFor();
      const box = (await grant.boundingBox())!;
      const x = box.x + box.width / 2,
        y = box.y + box.height / 2;
      const input = await page.context().newCDPSession(page);
      if (touch)
        await input.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x, y }],
        });
      else {
        await page.mouse.move(x, y);
        await page.mouse.down();
      }
      update([request(2, [one])]);
      await card.getByText(/Jasmin/).waitFor();
      expect(
        await grant.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), { x, y }),
      ).toBe(true);
      if (touch)
        await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      else await page.mouse.up();
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
      expect(responses).toEqual([]);
      await grant.tap();
      await poll(() => responses.length).toBe(1);
      expect(responses[0]).toMatchObject({ threadId: "t2", itemId: "ask-2", optionId: "same" });
      expect(errors).toEqual([]);
    }));

it("withdraws a changed scope in English and does not apply the key being held", () =>
  withPage(env, raw, async (page, errors) => {
    await page.addInitScript(() => {
      localStorage.setItem("moonagentic.language", "en");
      localStorage.setItem("moonagentic.pseudo", "1");
    });
    const { card, update, responses } = await control(page);
    update([request(1, [one])]);
    await byBtn(card, /Scope of each choice/).tap();
    const scope = byDlg(page, /Scope of each choice/);
    await scope.getByText(/Once only .*No rule is created/).waitFor();
    expect(await scrollWidth(page)).toBeLessThanOrEqual(320);
    update([request(1, [durable])]);
    await gone(scope);
    const grant = byBtn(card, /Accord/);
    await grant.focus();
    await page.keyboard.down("Space");
    update([request(1, [one])]);
    await card.getByText(/Allowed once only/).waitFor();
    await page.keyboard.up("Space");
    expect(await scope.count()).toBe(0);
    await byBtn(card, /Scope of each choice/).click();
    await scope.getByText(/Once only .*No rule is created/).waitFor();
    expect(responses).toEqual([]);
    expect(errors).toEqual([]);
  }));
