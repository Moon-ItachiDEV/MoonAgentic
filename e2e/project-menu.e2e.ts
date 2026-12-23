// The project's menu, dropped from its name, in the built app against a real server: its
// « Notifications » line says what this device does now, and on a phone it leaves on the page
// it was closed from, like a discussion's menu.
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { BrowserContext, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composerOf, type E2eEnv, startE2e } from "./harness.ts";
import * as ui from "./ui.ts";

const { addProject, byBtn, byChoice, byDlg, byItem, byRegion, DESK, gone, PHONE, poll, withPage } =
  ui;
let env: E2eEnv;
let projectUrl: string;

beforeAll(async () => {
  let repo = "";
  env = await startE2e({
    prefix: "moonagentic-menu-projet-e2e-",
    prepare: ({ dir }) => {
      repo = path.join(dir, "atelier");
      mkdirSync(repo, { recursive: true });
    },
  });
  await withPage(env, undefined, async (page) => {
    await addProject(page, repo, false);
    projectUrl = page.url();
  });
});
afterAll(() => env?.stop());

const withNotifying = (
  opts: Parameters<E2eEnv["openPage"]>[0],
  fn: (page: Page, context: BrowserContext) => Promise<void>,
) =>
  withPage(env, { ...opts, raw: true }, async (page, _err, context) => {
    await context.addInitScript(() => {
      Object.defineProperty(Notification, "permission", { get: () => "granted" });
      localStorage.setItem("moonagentic.notifications", "true");
    });
    await page.goto(env.url);
    await page.goto(projectUrl);
    await fn(page, context);
  });

/**
 * Presses the page under a phone's menu, which closes it, and says which of its pages each
 * frame showed while it left. The frames are watched from before the press.
 */
async function closedSeeing(page: Page, menu: string, sub: string) {
  await page.evaluate(
    ([menu, sub]) => {
      const pick = (p: Element) => (p.classList.contains("fwd") ? sub : "main");
      const pages: string[] = [];
      (window as unknown as { seen: Promise<string[]> }).seen = new Promise((resolve) => {
        let was = false;
        const look = () => {
          const el = document.querySelector(menu);
          if (!el && was) return resolve(pages);
          if (el) {
            was = true;
            pages.push(pick(el.querySelector(".pjp")!));
          }
          requestAnimationFrame(look);
        };
        look();
      });
    },
    [menu, sub] as const,
  );
  await page.mouse.click(195, 760);
  return page.evaluate(() => (window as unknown as { seen: Promise<string[]> }).seen);
}

describe("the project's menu", () => {
  // Neon's review of PR #192: the menu read the mute once, and kept it ever after.
  it("says the notifications as they are now, changed in another window", () =>
    withNotifying(DESK, async (page, context) => {
      const menuOf = (p: Page) => byBtn(p, /^Projet /);
      const line = (p: Page) => byItem(p, /^Notifications/);
      await menuOf(page).click();
      await poll(() => line(page).textContent()).toContain("Activées");
      await page.keyboard.press("Escape");
      const other = await context.newPage();
      await other.goto(projectUrl);
      await menuOf(other).click();
      await line(other).click();
      await byChoice(other, "Coupées").click();
      await other.close();
      await menuOf(page).click();
      await poll(() => line(page).textContent()).toContain("Coupées");
    }));

  it("keeps every desktop exclusion through reload and a remove/restore, rejecting a full list before writing", () =>
    withNotifying(DESK, async (page, context) => {
      const projectId = decodeURIComponent(
        new URL(projectUrl).pathname.split("/p/")[1]!.split("/")[0]!,
      );
      const ids = Array.from({ length: 4096 }, (_, i) => `p${i >= 501 ? i + 2 : i + 1}`);
      await context.addInitScript(() => {
        Object.assign(window, {
          moonDesktop: {
            notify: async () => "shown",
            close: () => {},
            onOpen: () => {},
            syncNotifications: (snapshot: unknown) => Object.assign(window, { snapshot }),
          },
        });
      });
      const line = byItem(page, /^Notifications/);
      const snapshot = () =>
        page.evaluate(() => {
          const data = (
            window as unknown as { snapshot?: { enabled: boolean; mutedProjects: string[] } }
          ).snapshot;
          if (!data?.enabled) return;
          const pre = "moonagentic.notifications.muted.";
          const disk = Object.keys(localStorage)
            .filter((k) => k.startsWith(pre) && localStorage.getItem(k) === "true")
            .map((k) => k.slice(pre.length))
            .sort();
          return JSON.stringify(disk) === JSON.stringify(data.mutedProjects.sort())
            ? disk
            : undefined;
        });
      const verify = async (expected: string[]) => {
        const current = await snapshot();
        expect(current?.length).toBe(expected.length);
        expect(current).toEqual([...expected].sort());
      };
      for (const size of [499, 500, 501, 600, 4096]) {
        const list = ids.slice(0, size);
        if (size === 501 || size === 600) list[500] = projectId;
        await page.evaluate((list) => {
          const pre = "moonagentic.notifications.muted.";
          for (const k of Object.keys(localStorage))
            if (k.startsWith(pre)) localStorage.removeItem(k);
          for (const id of list) localStorage.setItem(pre + id, "true");
        }, list);
        await page.reload();
        await byBtn(page, /^Projet /).click();
        await poll(() => line.textContent()).toContain(
          list.includes(projectId) ? "Coupées" : "Activées",
        );
        await verify(list);
        if (size === 600) {
          await line.click();
          await byChoice(page, "Activées").click();
          await poll(() => line.textContent()).toContain("Activées");
          await verify(list.filter((id) => id !== projectId));
          expect(
            await page.evaluate(
              (id) => localStorage.getItem("moonagentic.notifications.muted." + id),
              projectId,
            ),
          ).toBeNull();
          await gone(byChoice(page, "Activées"));
          await line.click();
          await byChoice(page, "Coupées").click();
          await poll(() => line.textContent()).toContain("Coupées");
          await verify(list);
        }
        if (size === 4096) {
          await line.click();
          await byChoice(page, "Coupées").click();
          await page.locator(".toast.on").filter({ hasText: "4096" }).waitFor({ timeout: 4000 });
          await verify(list);
          await byBtn(page, /^Projet /).click();
          await poll(() => line.textContent()).toContain("Activées");
        }
      }
    }));

  it("allows an immediate reopen while the previous project menu is fading out", () =>
    withNotifying({ ...DESK, reducedMotion: "no-preference" }, async (page) => {
      const opener = byBtn(page, /^Projet /);
      await opener.click();
      await byItem(page, /^Notifications/).waitFor();
      await opener.evaluate((button) => {
        const menu = document.querySelector(".ddm.pjm")!;
        const listener = new MutationObserver(() => {
          if (!menu.classList.contains("out")) return;
          listener.disconnect();
          const opts = { bubbles: true, cancelable: true };
          for (const name of ["pointerdown", "pointerup"])
            button.dispatchEvent(new PointerEvent(name, opts));
          const reached = button.dispatchEvent(new MouseEvent("click", opts));
          button.setAttribute("data-reopened", String(reached));
        });
        listener.observe(menu, { attributes: true, attributeFilter: ["class"] });
      });
      await page.keyboard.press("Escape");
      await poll(() => opener.getAttribute("data-reopened")).not.toBeNull();
      expect(await opener.getAttribute("data-reopened")).toBe("true");
      await page.locator(".ddm.pjm:not(.out)").waitFor({ timeout: 3000 });
      await poll(() => opener.getAttribute("aria-expanded")).toBe("true");
    }));

  it("does not claim to mute a project when its storage rejects the choice", () =>
    withNotifying(DESK, async (page) => {
      await page.evaluate(() => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key.startsWith("moonagentic.notifications.muted."))
            throw new DOMException("full", "QuotaExceededError");
          set.call(this, key, value);
        };
      });
      await byBtn(page, /^Projet /).click();
      await byItem(page, /^Notifications/).click();
      await byChoice(page, "Coupées").click();
      await page.locator(".toast.on").filter({ hasText: "stockage" }).waitFor({ timeout: 4000 });
      await byBtn(page, /^Projet /).click();
      await poll(() => byItem(page, /^Notifications/).textContent()).toContain("Activées");
    }));

  // Neon's review of PR #192: the Enter that ends a word typed through an IME (Japanese,
  // Chinese…) saved the name half typed, and took the field away.
  it("keeps the project's name field while a word is being composed", () =>
    withPage(env, DESK, async (page) => {
      await page.goto(projectUrl);
      await byBtn(page, "Paramètres du projet").click();
      const field = byDlg(page, "Paramètres du projet").getByLabel("Nom du projet");
      await field.click();
      await field.evaluate((el) =>
        el.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
        ),
      );
      expect(await field.evaluate((el) => el === document.activeElement)).toBe(true);
    }));

  // Neon's review of PR #192: closed from its « Notifications » page, the phone's menu showed
  // its first page while it went away.
  it("leaves on a phone with the page it was closed from", () =>
    withNotifying({ ...PHONE, isMobile: true }, async (page) => {
      await byBtn(page, /^Projet /).click();
      await byItem(page, /^Notifications/).click();
      await byChoice(page, "Activées").waitFor();
      // The page under the menu takes the press that closes it.
      const seen = await closedSeeing(page, ".ddm.pjm", "notif");
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((p) => p === "notif")).toBe(true);
    }));

  // Neon's review of PR #193: the discussion's menu on a phone did the same.
  it("leaves a discussion's menu on a phone with the page it was closed from", () =>
    withPage(env, { ...PHONE, isMobile: true }, async (page) => {
      const composer = composerOf(page);
      await composer.waitFor();
      await ui.ready(page);
      await composer.click();
      await byBtn(page, "Ajouter", true).click();
      await byItem(page, /^Projet/).click();
      const where = ui.whereChoices(page);
      await where
        .getByText(/^Hors projet/)
        .first()
        .click();
      await where.waitFor({ state: "hidden" });
      await composer.fill("Bonjour");
      // On a touch screen Enter is a new line (N32): the button sends, once it can.
      const send = byBtn(page, "Envoyer", true).last();
      await poll(() => send.isEnabled()).toBe(true);
      await send.tap();
      await page.waitForURL(/\/t\//);
      await byBtn(page, "Paramètres de la discussion").click();
      await byItem(page, /^Accès/).click();
      await byChoice(page, /^Demande d'abord/).waitFor();
      const seen = await closedSeeing(page, ".ddm.dsm", "access");
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((p) => p === "access")).toBe(true);
    }));

  it("lists the projects on their own page, found by name, and makes a new one from « + »", () =>
    withPage(env, DESK, async (page) => {
      const menu = page.getByRole("complementary", { name: "Menu" });
      // No « À traiter » any more: each line of the menu says what waits there.
      await menu.locator(".nip .ni").waitFor();
      expect(await byBtn(menu, /^À traiter/).count()).toBe(0);
      await menu.locator(".nip .ni").click();
      await page.waitForURL(/\/projets$/);
      const list = byRegion(page, "Projets");
      const card = byBtn(list, /^atelier/);
      await card.waitFor();
      await list.getByLabel("Chercher un projet").fill("zzz");
      await list.getByText("Aucun projet ne correspond").waitFor();
      await list.getByLabel("Chercher un projet").fill("ate");
      await card.waitFor();
      // Sorted as asked, kept for the next visit.
      await byBtn(list, "Trier").click();
      await byChoice(page, "A à Z").click();
      expect(await page.evaluate(() => localStorage.getItem("moonagentic.projectsSort"))).toBe(
        "name",
      );
      // The « + » beside « Projets » opens the same window as the page's button.
      await byBtn(menu, "Nouveau projet").click();
      await byDlg(page, "Nouveau projet").waitFor();
      await page.keyboard.press("Escape");
      await card.click();
      await page.waitForURL(/\/p\//);
    }));

  it("leaves Escape to what is under the sort menu once it is off the page", () =>
    withPage(env, DESK, async (page) => {
      await page.getByRole("complementary", { name: "Menu" }).locator(".nip .ni").click();
      await page.waitForURL(/\/projets$/);
      await byBtn(page, "Trier").click();
      const choice = byChoice(page, "A à Z");
      await choice.waitFor();
      // A menu's listeners are taken off a moment after it is: on a slow machine a key lands in
      // between. Pressed here the instant the menu is removed, where that moment starts.
      await page.evaluate(() => {
        const remove = Node.prototype.removeChild;
        const removed = function (this: Node, child: Node) {
          const out = remove.call(this, child);
          if (!(child instanceof Element) || !child.matches(".ddm")) return out;
          Node.prototype.removeChild = remove;
          let reached = false;
          const under = () => void (reached = true);
          window.addEventListener("keydown", under);
          const key = new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          });
          document.body.dispatchEvent(key);
          window.removeEventListener("keydown", under);
          document.body.dataset.escapeAfterMenu = `${reached} ${key.defaultPrevented}`;
          return out;
        };
        Node.prototype.removeChild = removed as typeof remove;
      });
      await choice.click();
      await poll(() => page.evaluate(() => document.body.dataset.escapeAfterMenu)).toBe(
        "true false",
      );
    }));

  it("closes « Nouveau projet » on Escape pressed before it has risen", () =>
    withPage(env, DESK, async (page) => {
      const plus = byBtn(page.getByRole("complementary", { name: "Menu" }), "Nouveau projet");
      await plus.waitFor();
      // Opened and left in the same moment, before the frame where it starts to rise: a slow
      // machine gives that moment to whoever presses Escape at once.
      const before = await plus.evaluate(async (button) => {
        // The frame where it rises is held back until Escape is pressed: left to the browser, it
        // sometimes came before the task below, and the sheet had risen already.
        const held = new Map<number, FrameRequestCallback>();
        const [request, cancel] = [window.requestAnimationFrame, window.cancelAnimationFrame];
        let last = 0;
        window.requestAnimationFrame = (cb) => (held.set(--last, cb), last);
        window.cancelAnimationFrame = (id) => {
          if (!held.delete(id)) cancel.call(window, id);
        };
        try {
          (button as HTMLButtonElement).click();
          // Wait for the lazy chunk and React commit while rAF is held back so the sheet is drawn
          // in the DOM but still before its first animation frame (not yet risen with `.on`).
          const deadline = Date.now() + 5_000;
          let drawn = document.querySelector('.sheet[aria-label="Nouveau projet"]');
          while (!drawn && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 10));
            drawn = document.querySelector('.sheet[aria-label="Nouveau projet"]');
          }
          // Flush one task so Sheet's Escape keydown effect has attached after mount.
          await new Promise((resolve) => setTimeout(resolve, 0));
          const risen = drawn?.classList.contains("on") ?? false;
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          return { drawn: drawn !== null, risen };
        } finally {
          window.requestAnimationFrame = request;
          window.cancelAnimationFrame = cancel;
          for (const cb of held.values()) request.call(window, cb);
        }
      });
      expect(before).toEqual({ drawn: true, risen: false });
      await gone(page.locator('.sheet[aria-label="Nouveau projet"]'), 5_000);
    }));

  it("reorders projects in the sidebar by drag-and-drop and keyboard, persisting across reloads and windows", () =>
    withPage(env, DESK, async (page, _err, context) => {
      const bravo = path.join(env.dir, "bravo");
      const charlie = path.join(env.dir, "charlie");
      mkdirSync(bravo, { recursive: true });
      mkdirSync(charlie, { recursive: true });
      await addProject(page, bravo, false);
      await addProject(page, charlie, false);
      // Leave on `atelier` so we can verify dragging `charlie` does not switch project.
      await page.goto(projectUrl);
      const menu = page.getByRole("complementary", { name: "Menu" });
      const names = () => menu.locator(".pj-list .pjr .pj .nm").allTextContents();
      await poll(names).toEqual(["atelier", "bravo", "charlie"]);

      const other = await context.newPage();
      await other.goto(env.url);
      const otherNames = () =>
        other
          .getByRole("complementary", { name: "Menu" })
          .locator(".pj-list .pjr .pj .nm")
          .allTextContents();
      await poll(otherNames).toEqual(["atelier", "bravo", "charlie"]);

      // Direct mouse drag on the `charlie` row above `atelier`.
      const row = (name: string) => menu.locator(".pj-list .pjr").filter({ hasText: name });
      const fromBox = (await row("charlie").boundingBox())!;
      const toBox = (await row("atelier").boundingBox())!;
      await page.mouse.move(fromBox.x + fromBox.width / 2, fromBox.y + fromBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(toBox.x + toBox.width / 2, toBox.y + 4, { steps: 10 });
      await page.mouse.up();

      await poll(names).toEqual(["charlie", "atelier", "bravo"]);
      await poll(otherNames).toEqual(["charlie", "atelier", "bravo"]);
      // Dropping must not have navigated away from `atelier`.
      expect(page.url()).toBe(projectUrl);

      // Escape mid-drag cancels without changing order.
      const bBox = (await row("bravo").boundingBox())!;
      const cBox = (await row("charlie").boundingBox())!;
      await page.mouse.move(bBox.x + bBox.width / 2, bBox.y + bBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(cBox.x + cBox.width / 2, cBox.y + 4, { steps: 6 });
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await poll(names).toEqual(["charlie", "atelier", "bravo"]);

      // Keyboard reordering on the grip handle persists across a full reload.
      const grip = row("charlie").locator(".pj-grip");
      await grip.focus();
      await page.keyboard.press("ArrowDown");
      await poll(names).toEqual(["atelier", "charlie", "bravo"]);
      await poll(otherNames).toEqual(["atelier", "charlie", "bravo"]);
      await other.close();

      await page.reload();
      await poll(names).toEqual(["atelier", "charlie", "bravo"]);
    }));
});
