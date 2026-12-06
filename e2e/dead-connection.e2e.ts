// A phone's connection that dies without a word (audit of 2026-11-25, N25 and N26): the
// network changed, the box restarted, the computer lost power. The browser thinks it still
// open for half a minute, and what the user did meanwhile was lost. A relay between the
// browser and the server swallows, at a « cut », all that passes on the connections it holds;
// new ones go through as before.
import net from "node:net";
import path from "node:path";
import { devices, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composerOf, type E2eEnv, startE2e, writeFiles } from "./harness.ts";
import * as ui from "./ui.ts";

const { addProject, byBtn, byHeading, DESK, gone, pickAgent, poll, ready, say, withPage } = ui;
let env: E2eEnv;
let relay: net.Server;
let url: string;
let project: string;
const held = new Set<{ dead: boolean; end: () => void }>();
const cut = () => {
  for (const conn of held) conn.dead = true;
  held.clear();
};
let refusing = false;

beforeAll(async () => {
  env = await startE2e({
    prefix: "moonagentic-dead-e2e-",
    prepare: ({ dir }) => {
      project = path.join(dir, "projet");
      writeFiles(project, { "src/app.ts": "export const answer = 41;\n" });
    },
  });
  const target = new URL(env.url);
  relay = net.createServer((client) => {
    if (refusing) return void client.destroy();
    const upstream = net.connect(Number(target.port), target.hostname);
    const conn = {
      dead: false,
      end: () => {
        client.destroy();
        upstream.destroy();
      },
    };
    held.add(conn);
    client.on("data", (data) => !conn.dead && upstream.write(data));
    upstream.on("data", (data) => !conn.dead && client.write(data));
    const ended = () => {
      if (conn.dead) return;
      held.delete(conn);
      conn.end();
    };
    client.on("close", ended);
    upstream.on("close", ended);
    client.on("error", () => undefined);
    upstream.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(relay.address() as net.AddressInfo).port}/${target.hash}`;
});
afterAll(async () => {
  for (const conn of held) conn.end();
  relay?.close();
  await env?.stop();
});

const idle = (page: Page) => gone(byBtn(page, "Arrêter", true), 15_000);
const withRelay = (fn: (page: Page) => Promise<void>) =>
  withPage(env, { ...DESK, raw: true }, async (page) => {
    await page.goto(url);
    await fn(page);
  });

describe("a connection that dies without a word", () => {
  it("still delivers the message and the « Autoriser » sent on it, once", () =>
    withRelay(async (page) => {
      await addProject(page, project);
      await ready(page);
      await pickAgent(page);
      // The demo agent asks before it changes a file: refused, its turn is over.
      await say(page, "Bonjour");
      await page.waitForURL(/\/t\//);
      const card = page.locator(".dc");
      await byBtn(card, /Refuser/).click();
      await page.getByText("D'accord, je ne touche à rien.").waitFor();
      await idle(page);
      cut();
      await say(page, "Corrige la réponse");
      const bubble = page.locator(".uw", { hasText: "Corrige la réponse" });
      await bubble.first().waitFor({ timeout: 30_000 });
      await byHeading(card, "Modifier src/app.ts").waitFor({ timeout: 30_000 });
      cut();
      await byBtn(card, "Autoriser cette fois").click();
      await page.getByText("C'est fait, la réponse vaut 42.").last().waitFor({ timeout: 30_000 });
      await idle(page);
      expect(await card.count()).toBe(0);
      await page.waitForTimeout(400);
      expect(await bubble.count()).toBe(1);
      expect(await page.getByText("C'est fait, la réponse vaut 42.").count()).toBe(1);
    }));

  it("keeps what was typed in a thread through going elsewhere, back, and a reload", () =>
    withRelay(async (page) => {
      const c = composerOf(page);
      await byBtn(page, /^Bonjour/)
        .first()
        .click();
      await page.waitForURL(/\/t\//);
      await ready(page);
      await c.fill("Moitié d'une idée");
      await byBtn(page, "Nouvelle discussion").first().click();
      await poll(() => c.inputValue()).toBe("");
      await page.goBack();
      await page.waitForURL(/\/t\//);
      await poll(() => c.inputValue()).toBe("Moitié d'une idée");
      await page.reload();
      await poll(() => c.inputValue()).toBe("Moitié d'une idée");
      // Sent, it is not kept any more.
      await c.press("Enter");
      await page.locator(".uw", { hasText: "Moitié d'une idée" }).first().waitFor();
      await page.reload();
      await ready(page);
      expect(await c.inputValue()).toBe("");
    }));

  it("shows « Reconnexion » under the phone's top bar, not over the thread's title", async () => {
    // The thread's address, found on the computer's screen.
    const thread = await withPage(env, { ...DESK, raw: true }, async (computer) => {
      await computer.goto(url);
      await byBtn(computer, /^Bonjour/)
        .first()
        .click();
      await computer.waitForURL(/\/t\//);
      return new URL(computer.url()).pathname;
    });
    await withPage(env, { ...devices["iPhone 15 Pro"], raw: true }, async (page) => {
      const address = new URL(url);
      address.pathname = thread;
      await page.goto(address.toString());
      const title = page.locator(".mtop .ttl");
      await title.waitFor();
      refusing = true;
      try {
        for (const conn of held) conn.end();
        held.clear();
        const pill = page.locator(".offp", { hasText: "Reconnexion" });
        await pill.waitFor({ timeout: 15_000 });
        const [over, shown] = [(await title.boundingBox())!, (await pill.boundingBox())!];
        expect(shown.y).toBeGreaterThanOrEqual(over.y + over.height);
      } finally {
        refusing = false;
      }
      await page.locator(".offp").waitFor({ state: "detached", timeout: 30_000 });
    });
  });
});
