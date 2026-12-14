// The phone's finishes (audit of 2026-11-25, PR 11): the built app, the real server, the demo
// agent, on a touch screen the size of an iPhone.
import path from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composerOf, type E2eEnv, shots, startE2e, writeFiles } from "./harness.ts";
import * as ui from "./ui.ts";

const {
  byBtn,
  DESK,
  directThread,
  gone,
  IPHONE,
  pickAgent,
  poll,
  ready,
  say,
  setAccess,
  withPage,
} = ui;

let env: E2eEnv;
let project: string;
let waiting: string;
let idle: string;
let projectPage: string;

beforeAll(async () => {
  env = await startE2e({
    prefix: "moonagentic-phone-e2e-",
    prepare: ({ dir }) => {
      project = path.join(dir, "projet");
      writeFiles(project, { "src/app.ts": "export const answer = 41;\n" });
    },
  });
});
afterAll(() => env?.stop());

const composer = composerOf;
const shot = (page: Page, name: string) => ui.shot(page, name, 400);
const go = async (page: Page, pathname: string) => {
  await page.goto(new URL(pathname, env.url).href);
  await ready(page);
};

/** The controls on screen whose hit area, invisible margin included, is under 44 × 44 px. */
const smallTargets = (page: Page) =>
  page.evaluate(async () => {
    // Measured at rest: a button that pops in is drawn smaller for a moment.
    const moving = document
      .getAnimations()
      .filter((a) => a.effect?.getTiming().iterations !== Infinity)
      .map((a) => a.finished.catch(() => undefined));
    await Promise.race([Promise.all(moving), new Promise((r) => setTimeout(r, 2000))]);
    const small: string[] = [];
    const sel =
      "button, a[href], [role=button], [role=tab], [role=menuitem], [role=menuitemradio], [role=option], [role=switch], [role=checkbox], input:not([type=hidden]), select, textarea, summary";
    for (const e of document.querySelectorAll<HTMLElement>(sel)) {
      const r = e.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || (e as HTMLButtonElement).disabled) continue;
      if (e.closest("[inert]") || getComputedStyle(e).visibility === "hidden") continue;
      if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) continue;
      let opacity = 1;
      for (let x: HTMLElement | null = e; x; x = x.parentElement)
        opacity *= Number(getComputedStyle(x).opacity);
      if (opacity < 0.05) continue;
      let { width, height } = r;
      for (const pseudo of ["::before", "::after"]) {
        const p = getComputedStyle(e, pseudo);
        if (p.content === "none" || p.position !== "absolute") continue;
        const [t, b, l, rt] = [p.top, p.bottom, p.left, p.right].map(parseFloat);
        height = Math.max(height, r.height - Math.min(0, t!) - Math.min(0, b!));
        width = Math.max(width, r.width - Math.min(0, l!) - Math.min(0, rt!));
      }
      if (width < 43.5 || height < 43.5) {
        const name = e.getAttribute("aria-label") || e.textContent?.trim() || e.tagName;
        small.push(`${name.slice(0, 30)} ${Math.round(width)}×${Math.round(height)}`);
      }
    }
    return small;
  });

const startSupervised = async (page: Page, prompt: string) => {
  await directThread(page);
  await pickAgent(page);
  await setAccess(page, /Demande d'abord/);
  await say(page, prompt);
  await page.locator(".dc").waitFor();
};

/**
 * From a computer, once for the file whichever test runs first: one thread asks before it
 * writes, the other has answered.
 */
let seeding: Promise<void> | undefined;
const seeded = () =>
  (seeding ??= withPage(env, DESK, async (page) => {
    await ui.addProject(page, project, false);
    projectPage = new URL(page.url()).pathname;
    await startSupervised(page, "Corrige le calcul des frais de port");
    waiting = new URL(page.url()).pathname;
    await directThread(page);
    await pickAgent(page);
    await setAccess(page, /Accès complet/);
    await say(page, "Bonjour");
    await page.waitForURL((u) => u.pathname.startsWith("/t/") && u.pathname !== waiting);
    idle = new URL(page.url()).pathname;
  }));

const withPhone = async (fn: (page: Page) => Promise<void>) => {
  await seeded();
  return withPage(env, { ...IPHONE, deviceScaleFactor: shots ? 3 : 1 }, async (page) => {
    await page.locator(".scr").waitFor();
    await fn(page);
  });
};

describe("on a phone", () => {
  it("folds the card of another thread to one line while the keyboard is up (N27)", () =>
    withPhone(async (page) => {
      // The other thread waits on a permission: its card is here too.
      await go(page, idle);
      const [card, folded] = [page.locator(".dc"), page.locator(".dcf")];
      // No keyboard yet: the card is whole.
      await composer(page).blur();
      await card.waitFor();
      // The keyboard comes up: what is left of the screen goes to the conversation.
      await composer(page).tap();
      await page.setViewportSize({ width: 390, height: 464 });
      await folded.waitFor();
      expect(await card.count()).toBe(0);
      expect((await folded.boundingBox())!.height).toBeLessThan(60);
      await shot(page, "n27-clavier");
      // A tap opens it, the keyboard still up.
      await folded.tap();
      await card.waitFor();
      const active = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
      expect(active).toBe("Message");
      // Put off again, it stays folded when another request comes, the keyboard still up.
      await byBtn(card, "Plus tard").tap();
      await folded.waitFor();
      await withPage(env, DESK, async (desk) => {
        await startSupervised(desk, "Renomme la fonction de calcul");
        await folded.locator(".n").waitFor();
        expect(await card.count()).toBe(0);
        await byBtn(desk, "Arrêter", true).click();
        await gone(folded.locator(".n"));
      });
      await page.setViewportSize(IPHONE.viewport);
      await composer(page).blur();
      // Let the composer finish folding back down before tapping the folded card above it.
      await gone(page.locator(".cmp.open, .cmp[data-morph]"));
      await folded.tap();
      await card.waitFor();
      await composer(page).tap();
      await page.setViewportSize({ width: 390, height: 464 });
      await folded.waitFor();
    }));

  it("goes to a new line with Enter, and sends with the button (N32)", () =>
    withPhone(async (page) => {
      await go(page, idle);
      await composer(page).tap();
      await page.keyboard.type("Première ligne");
      await page.keyboard.press("Enter");
      await page.keyboard.type("Seconde ligne");
      expect(await composer(page).inputValue()).toBe("Première ligne\nSeconde ligne");
      expect(await smallTargets(page)).toEqual([]);
      await byBtn(page, "Envoyer", true).tap();
      await poll(() => composer(page).inputValue()).toBe("");
      // The demo agent quotes the user's words and can already have
      // answered before the composer clears on a busy runner.
      const sent = page.locator('.feed .item[data-item^="user:"]', { hasText: "Seconde ligne" });
      await sent.waitFor();
      expect(await sent.textContent()).toContain("Première ligne\nSeconde ligne");
      // The quoted step folds away once the final answer is displayed.
      await sent
        .locator('xpath=following-sibling::*[starts-with(@data-item, "agent:")]')
        .filter({ hasText: "C'est fait, la réponse vaut 42." })
        .waitFor();
      expect(await sent.count()).toBe(1);
    }));

  it("reads a table as a list, every word whole", async () => {
    await seeded();
    const rows = [
      ["Reprise après redémarrage (50 000 messages)", "66,2 ms", "0,3 ms", "220×"],
      ["Premier `snapshot()` (12 projets Git, après préchauffage)", "508,9 ms", "11,1 ms", "45,8×"],
      ["Chargement web froid jusqu'à l'UI prête (Playwright)", "351,6 ms", "287,7 ms", "-18 %"],
      [
        "Sauvegarde avant suppression sur MoonAgentic (~70 000 fichiers ignorés)",
        "~1 800 ms",
        "71,6 ms",
        "25×",
      ],
    ];
    const table = [
      "| Opération mesurée | Avant | Après | Gain |",
      "| --- | --- | --- | --- |",
      ...rows.map((r) => `| ${r.join(" | ")} |`),
    ].join("\n");
    await withPage(env, DESK, async (desk) => {
      await startSupervised(desk, `Mesures\n\n${table}\n\nFin`);
      const asked = new URL(desk.url()).pathname;
      await withPhone(async (page) => {
        await go(page, asked);
        const answer = page.locator(".a .md table", { hasText: "287,7" }).last();
        await answer.waitFor();
        await answer.scrollIntoViewIfNeeded();
        await shot(page, "tableau-telephone");
        const cut = await answer.evaluate((t) => {
          const out: string[] = [];
          for (const cell of t.querySelectorAll("th, td")) {
            const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
            for (let n = walk.nextNode(); n; n = walk.nextNode()) {
              for (const m of n.textContent!.matchAll(/\S+/g)) {
                const range = document.createRange();
                range.setStart(n, m.index);
                range.setEnd(n, m.index + m[0].length);
                if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1)
                  out.push(m[0]);
              }
            }
          }
          return out;
        });
        expect(cut).toEqual([]);
        expect(await answer.locator("td[data-num]").count()).toBe(12);
        expect(
          await answer
            .locator("tr")
            .last()
            .evaluate((tr) => getComputedStyle(tr).display),
        ).toBe("grid");
        const before = await answer
          .locator("td[data-num]")
          .first()
          .evaluate((td) => getComputedStyle(td, "::before").content);
        expect(before).toBe('"Avant"');
      });
      await ui.stopTurn(desk);
    });
  });

  it("says the quota in a few words, whole (N29)", () =>
    withPhone(async (page) => {
      await go(page, idle);
      const warning = page.locator(".updb.qw .tx");
      await warning.waitFor();
      const text = (await warning.evaluate((el) => el.firstChild?.textContent ?? "")).replace(
        /\s/g,
        " ",
      );
      expect(text).toBe("86 % (5 h)");
      expect(await warning.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await shot(page, "n29-quota");
    }));

  it("keeps every control of the home page, the settings and a project at 44 px under the finger (M3)", () =>
    withPhone(async (page) => {
      await go(page, "/");
      expect(await smallTargets(page)).toEqual([]);
      for (const [pathname, wait] of [
        ["/reglages/general", () => ui.bySwitch(page).first().waitFor()],
        ["/reglages/privacy", () => byBtn(page, "Verrouiller", true).waitFor()],
        [projectPage, () => page.locator(".plabel").waitFor()],
      ] as const) {
        await page.goto(new URL(pathname, env.url).href);
        await wait();
        expect(await smallTargets(page)).toEqual([]);
      }
    }));

  it("leaves a dictation the phone never says is over", () =>
    withPhone(async (page) => {
      // An iPhone's recognizer can go quiet for good: asked to stop, it says nothing.
      await page.addInitScript(() => {
        class Quiet {
          lang = "";
          continuous = false;
          interimResults = false;
          onresult = null;
          onerror = null;
          onend = null;
          start() {}
          stop() {}
          abort() {}
        }
        (window as unknown as { SpeechRecognition: typeof Quiet }).SpeechRecognition = Quiet;
      });
      await go(page, idle);
      await byBtn(page, "Dicter", true).tap();
      await byBtn(page, "Démarrer la reconnaissance").tap();
      await page.locator(".cmp.voice").waitFor();
      await byBtn(page, "Terminer la dictée", true).tap();
      // The composer is the user's again: before, only starting the app again gave it back.
      await gone(page.locator(".cmp.voice"));
      await byBtn(page, "Dicter", true).waitFor();
    }));

  it("asks for a permission once, on the card, and keeps it with the steps once answered (M2)", () =>
    withPhone(async (page) => {
      await go(page, waiting);
      const card = page.locator(".dc");
      await card.waitFor();
      expect(await page.locator(".feed .ask").count()).toBe(0);
      await byBtn(card, /Portée des choix/).tap();
      const scope = page.getByRole("dialog", { name: "Portée des choix" });
      await scope
        .getByText(/Une seule fois/)
        .first()
        .waitFor();
      await byBtn(scope, "Retour sans répondre").tap();
      await gone(scope);
      await card.waitFor();
      await shot(page, "m2-permission");
      expect(await smallTargets(page)).toEqual([]);
      await byBtn(card, /Autoriser/)
        .first()
        .tap();
      await gone(card);
      await page.getByText(/Réponse transmise à l’agent/).waitFor();
      await page.locator(".feed .item", { hasText: "C'est fait, la réponse vaut 42." }).waitFor();
      await page.locator(".det .fold").last().tap();
      const history = page.locator(".feed .ask.done").first();
      await history.waitFor();
      await history.getByText(/Ce fil uniquement|Une seule fois/).waitFor();
      await page.reload();
      await page.locator(".det .fold").last().tap();
      await history.getByText(/Ce fil uniquement|Une seule fois/).waitFor();
    }));
});

describe("on a computer", () => {
  it("sends with Enter, and says the quota whole", async () => {
    await seeded();
    await withPage(env, undefined, async (page) => {
      await page.locator(".scr").waitFor();
      await go(page, idle);
      const warning = page.locator(".updb.qw .tx");
      await warning.waitFor();
      expect((await warning.textContent())?.replace(/\s/g, " ")).toContain(
        "Agent de démo a utilisé 86 % (5 h).",
      );
      await say(page, "Encore une");
      await poll(() => composer(page).inputValue()).toBe("");
    });
  });
});
