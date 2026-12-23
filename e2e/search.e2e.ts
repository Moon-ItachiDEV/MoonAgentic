// Exercise search through the production client and a temporary server.
// Only selected message lookups are held or refused to control response order.
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { startE2e, type E2eEnv } from "./harness.ts";
import { checkpoint } from "./checkpoints.ts";
import { byBtn, byOpt, DESK, IPHONE, poll, withPage, gone } from "./ui.ts";
let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({
    prefix: "moon-search-",
    prepare: ({ dir, dataDir }) => {
      mkdirSync(dataDir, { recursive: true });
      const store = new Store(path.join(dataDir, "state.sqlite"));
      for (const id of ["Lunaire", "Optique"]) {
        const folder = path.join(dir, id);
        mkdirSync(folder);
        store.addProject({ id, name: id, path: folder, createdAt: 1 });
      }
      const defaults = {
        agentId: "demo",
        projectId: "Lunaire",
        permissionMode: "supervised",
        status: "idle",
        createdAt: 1,
      } as const;
      const titles = [
        "Orion",
        "Orion",
        "Antarès",
        ...Array.from({ length: 16 }, (_, i) => "Orion — note " + (i + 1)),
      ];
      for (const [i, title] of titles.entries()) {
        store.addThread({
          ...defaults,
          id: "t" + i,
          title,
          updatedAt: 10 + i,
          projectId: i === 1 ? "Optique" : "Lunaire",
          archived: i === 2,
        });
      }
      const bots = ["Lumen", "Nova"].map((name, i) => {
        const id = name.toLowerCase(),
          threadId = "bot" + i;
        store.addThread({ ...defaults, id: threadId, title: name, bot: id, updatedAt: 2 + i });
        for (const [j, planet] of ["Jupiter", "Saturne"].entries())
          store.putItem(threadId, {
            id: id + j,
            kind: "user",
            text: name + " sur " + planet,
            at: 5 + j,
          });
        return {
          id,
          name,
          threadId,
          shape: "rond",
          color: "noir",
          profile: id,
          personality: "",
          accesses: [],
          pinned: true,
          notify: false,
          createdAt: 1,
        };
      });
      store.setSetting("bots", bots);
      store.close();
    },
  });
});
afterAll(() => env?.stop());

it("handles the very first search shortcut after mount, even before the initial snapshot", () =>
  withPage(env, { ...DESK, raw: true }, async (page, errors) => {
    const held: (() => void)[] = [];
    let pause = true;
    await page.routeWebSocket(/\/ws\b/, (socket) => {
      const server = socket.connectToServer();
      server.onMessage((data) => {
        if (pause) held.push(() => socket.send(data));
        else socket.send(data);
      });
    });
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        const scr = document.querySelector<HTMLElement>("#scr");
        if (!scr) return;
        observer.disconnect();
        const key = new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          key: "k",
          code: "KeyK",
        });
        document.body.dispatchEvent(key);
        scr.dataset.firstSearch = String(key.defaultPrevented);
      });
      observer.observe(document, { subtree: true, childList: true });
    });
    await page.goto(env.url);
    const screen = page.locator("#scr");
    await screen.waitFor();
    expect(await screen.getAttribute("data-connected")).toBe("no");
    expect(await screen.getAttribute("data-first-search")).toBe("true");
    const field = page.getByRole("combobox", { name: "Rechercher", exact: true });
    await field.fill("Orion", { timeout: 4500 });
    await poll(() => held.length).toBeGreaterThan(0);
    pause = false;
    for (const release of held) release();
    await page.locator("#scr[data-connected=yes]").waitFor();
    await poll(() => byOpt(page.locator("#ds-list")).count()).toBe(12);
    expect(await field.inputValue()).toBe("Orion");
    expect(errors).toEqual([]);
  }));

it("keeps recency between exact titles in different projects, and opens the first one on all four widths", () =>
  withPage(env, DESK, async (page, errors) => {
    const widths = [1366, 390, 320, 768] as const;
    for (const [index, width] of widths.entries()) {
      checkpoint(page, `recherche à ${width} px`);
      if (index) await page.goto(new URL("/", env.url).href);
      await page.setViewportSize({ width, height: 750 });
      // load can fire before React mounts. This case checks the ranking of
      // existing titles, so wait for the snapshot on the first width as well.
      await page.locator("#scr[data-connected=yes]").waitFor();
      await page.keyboard.press("Control+k");
      checkpoint(page, "raccourci de recherche envoyé");
      const field = page.getByRole("combobox", { name: "Rechercher", exact: true });
      const choices = byOpt(page.locator("#ds-list"));
      await field.waitFor();
      checkpoint(page, "recherche ouverte");
      await poll(() => choices.count()).toBe(8);
      expect(await choices.first().innerText()).toContain("Orion — note 16");
      await field.fill("Antare\u0300s");
      await choices.filter({ hasText: "Antarès" }).first().waitFor();
      expect(await choices.first().innerText()).toContain("Résolu");
      await field.fill("Orion");
      await poll(() => choices.count()).toBe(12);
      expect((await choices.first().innerText()).split("\n")).toEqual(["Orion", "Optique"]);
      expect((await choices.nth(1).innerText()).split("\n")).toEqual(["Orion", "Lunaire"]);
      expect(await choices.nth(2).innerText()).toContain("note 16");
      await field.press("Enter");
      await page.waitForURL(/\/t\/t1$/);
      await gone(field);
    }
    expect(errors).toEqual([]);
  }));

async function control(page: Page, initialFailure = true) {
  const queries: string[] = [];
  const delayed: (() => void)[] = [];
  let fail = initialFailure;
  await page.routeWebSocket(/\/ws\b/, (socket) => {
    const host = socket.connectToServer();
    socket.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type !== "search") return host.send(data);
      queries.push(msg.query);
      if (msg.query === "Saturne" && fail) {
        fail = false;
        return socket.send(
          JSON.stringify({ type: "error", requestId: msg.requestId, message: "Indisponible" }),
        );
      }
      if (!["Saturne", "Jupiter"].includes(msg.query)) return host.send(data);
      const bot = msg.threadId === "bot1" ? "Nova" : "Lumen";
      const hit = {
        threadId: msg.threadId ?? "bot0",
        itemId: bot.toLowerCase() + (msg.query === "Jupiter" ? 0 : 1),
        kind: "user",
        snippet: bot + " sur " + msg.query,
      };
      const release = () =>
        socket.send(JSON.stringify({ type: "searched", requestId: msg.requestId, hits: [hit] }));
      if (msg.query === "Saturne") delayed.push(release);
      else release();
    });
  });
  return { queries, delayed };
}
const chat = (page: Page) => page.locator(".bzpg:not(.gh):not(.under)");
const findInBot = async (page: Page, name: string) => {
  await byBtn(chat(page), "Actions", true).click();
  await page
    .getByRole("menu", { name: "Actions de " + name })
    .getByText("Rechercher dans la conversation")
    .click();
  return chat(page).getByRole("searchbox");
};
for (const bot of [false, true])
  it(`checks query size, failure and retry without stale hits in ${bot ? "a bot" : "Ctrl K"}`, () =>
    withPage(env, { ...IPHONE, raw: true, reducedMotion: "reduce" }, async (page, errors) => {
      const { queries, delayed } = await control(page);
      const url = new URL(env.url);
      url.pathname = bot ? "/b/lumen" : "/";
      await page.goto(url.href);
      await page.locator("[data-connected=yes]").first().waitFor();
      if (!bot) await page.keyboard.press("Control+k");
      const field = bot
        ? await findInBot(page, "Lumen")
        : page.getByRole("combobox", { name: "Rechercher", exact: true });
      const view = bot ? chat(page) : page.locator(".dsearch");
      const hits = byOpt(view);
      const before = page.url();
      const accepted = ["a".repeat(200), "🌙".repeat(100), "🌙".repeat(101)];
      for (const q of accepted) {
        await field.fill(" " + q + " ");
        await poll(() => queries.at(-1)).toBe(q);
      }
      for (const q of ["z".repeat(201), "🌙".repeat(201)]) {
        await field.fill(q);
        await view
          .getByRole("status")
          .filter({ hasText: /200 caractères/ })
          .waitFor();
        expect(await hits.count()).toBe(0);
      }
      await field.fill("Jupiter");
      await hits.filter({ hasText: "Lumen sur Jupiter" }).waitFor();
      expect(queries).toEqual([...accepted, "Jupiter"]);
      await field.fill("Saturne");
      const retry = byBtn(view, "Réessayer", true);
      await retry.waitFor();
      await field.press("Enter");
      expect(await hits.count()).toBe(0);
      await retry.click();
      await poll(() => delayed.length).toBe(1);
      await field.press("Enter");
      expect(await hits.count()).toBe(0);
      expect(page.url()).toBe(before);
      expect(await view.locator(".bzm.hit").count()).toBe(0);
      delayed[0]!();
      await hits.filter({ hasText: "Lumen sur Saturne" }).waitFor();
      expect(await retry.count()).toBe(0);
      await field.dispatchEvent("keydown", { key: "Enter", isComposing: true });
      expect(page.url()).toBe(before);
      expect(await view.locator(".bzm.hit").count()).toBe(0);
      await field.press("Enter");
      if (bot) await view.locator(".bzm.hit", { hasText: "Lumen sur Saturne" }).waitFor();
      else await gone(field);
      expect(errors).toEqual([]);
    }));

it("ignores reversed replies, Escape and a delayed match from a different conversation", () =>
  withPage(env, { ...IPHONE, raw: true, reducedMotion: "reduce" }, async (page, errors) => {
    const { delayed } = await control(page, false);
    const url = new URL(env.url);
    url.pathname = "/bots";
    await page.goto(url.href);
    const view = chat(page);
    const options = byOpt(view);
    const enterBot = async (name: string) => {
      await view.locator(".bzpin", { hasText: name }).click();
      await view.getByText(name + " sur Saturne", { exact: true }).waitFor();
      return findInBot(page, name);
    };
    const first = await enterBot("Lumen");
    await first.fill("Saturne");
    await poll(() => delayed.length).toBe(1);
    await first.fill("Jupiter");
    await options.filter({ hasText: "Lumen sur Jupiter" }).waitFor();
    delayed[0]!();
    await first.press("Enter");
    await view.locator(".bzm.hit", { hasText: "Lumen sur Jupiter" }).waitFor();
    await first.fill("Saturne");
    await poll(() => delayed.length).toBe(2);
    await first.press("Escape");
    await gone(first);
    delayed[1]!();
    expect(await options.count()).toBe(0);
    const again = await findInBot(page, "Lumen");
    await again.fill("Saturne");
    await poll(() => delayed.length).toBe(3);
    await page.goBack();
    const second = await enterBot("Nova");
    await second.fill("Saturne");
    await poll(() => delayed.length).toBe(4);
    delayed[2]!();
    await second.press("Enter");
    expect(await view.locator(".bzm.hit").count()).toBe(0);
    expect(await options.count()).toBe(0);
    delayed[3]!();
    await options.filter({ hasText: "Nova sur Saturne" }).waitFor();
    await second.press("Enter");
    await view.locator(".bzm.hit", { hasText: "Nova sur Saturne" }).waitFor();
    expect(errors).toEqual([]);
  }));
