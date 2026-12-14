// The phone's keyboard, followed (apps/web/src/v2/keyboard.ts): the built app, the real server,
// on a touch screen the size of an iPhone, testing both window-height behaviors (iOS <=18/Android vs iOS 26+).
import path from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composerOf, type E2eEnv, shots, startE2e, writeFiles } from "./harness.ts";
import * as ui from "./ui.ts";

const { addProject, byBtn, byDlg, pickAgent, poll, ready, say, setAccess, shot, withPage } = ui;

let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({ prefix: "moonagentic-keyboard-e2e-" });
});
afterAll(() => env?.stop());

const WINDOWS = [
  { says: "keeps its height", shrinks: false },
  { says: "shrinks with the keyboard", shrinks: true },
];
let windowShrinks = false;
const PHONE = { width: 393, height: 852 };
const KEYBOARD = 336;
const GAP = 8;
const STORED = "moonagentic.keyboard.p";
const REST_BOTTOM = PHONE.height - KEYBOARD - GAP;
const HIDDEN_TABS = { seen: 0, reached: false, front: false };

interface Frame {
  t: number;
  bottom: number;
  height: number;
  up: number;
  left: number;
}
interface Played {
  keyboard(height: number, top?: number): void;
  film(): void;
  cut(): Frame[];
  busy(ms: number): void;
}
type Stage = Window & { played: Played };

/** In-page simulated keyboard + frame recorder injected before app boot. */
function play(shrinks: boolean) {
  let shown: { height: number; top: number } | null = null;
  const vv = window.visualViewport!;
  const real = (name: "height" | "offsetTop") =>
    Object.getOwnPropertyDescriptor(VisualViewport.prototype, name)!.get!;
  const [height, offsetTop] = [real("height"), real("offsetTop")];
  const whole = Object.getOwnPropertyDescriptor(window, "innerHeight")!.get!;
  Object.defineProperty(vv, "height", {
    get: () => (shown ? whole.call(window) - shown.height : height.call(vv)),
  });
  if (shrinks)
    Object.defineProperty(window, "innerHeight", {
      get: () => whole.call(window) - (shown ? shown.height : 0),
    });
  Object.defineProperty(vv, "offsetTop", { get: () => (shown ? shown.top : offsetTop.call(vv)) });
  let frames: Frame[] | null = null;
  const mark = document.createElement("div");
  mark.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;visibility:hidden";
  new ResizeObserver(() => {
    const comp = document.querySelector("#bottom .cmp");
    const text = comp?.querySelector("textarea");
    if (!frames || !comp || !text) return;
    const [box, at] = [comp.getBoundingClientRect(), text.getBoundingClientRect()];
    frames.push({
      t: Number(document.timeline.currentTime),
      bottom: box.bottom,
      height: box.height,
      up: box.bottom - at.top,
      left: at.left - box.left,
    });
  }).observe(mark);
  const tick = () => {
    if (frames) {
      if (!mark.isConnected) document.body.append(mark);
      mark.style.width = mark.style.width === "1px" ? "2px" : "1px";
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  (window as unknown as Stage).played = {
    keyboard(tall, top = 0) {
      shown = tall ? { height: tall, top } : null;
      vv.dispatchEvent(new Event("resize"));
    },
    film: () => void (frames = []),
    cut: () => {
      const out = frames ?? [];
      frames = null;
      return out;
    },
    busy: (ms) => {
      for (const end = performance.now() + ms; performance.now() < end;);
    },
  };
}

const composer = composerOf;
const keyboard = (page: Page, height: number, top = 0) =>
  page.evaluate(([h, t]) => (window as unknown as Stage).played.keyboard(h!, t), [height, top]);
const film = (page: Page) => page.evaluate(() => (window as unknown as Stage).played.film());
const cut = (page: Page) => page.evaluate(() => (window as unknown as Stage).played.cut());
const setStored = (page: Page) =>
  page.evaluate(([k, v]) => localStorage.setItem(k!, v!), [STORED, String(KEYBOARD)]);
const getStored = (page: Page) => page.evaluate((k) => localStorage.getItem(k), STORED);
const atRest = (page: Page) =>
  poll(() =>
    page.evaluate(
      () =>
        !document.querySelector(".cmp[data-morph]") &&
        [
          ...document.querySelectorAll("#top, #gstack, #bottom, #bottom .cmp, .tabbar button"),
        ].every((el) => el.getAnimations().length === 0),
    ),
  ).toBe(true);
const openKeyboard = async (page: Page, h = KEYBOARD, top = 0) => {
  await composer(page).tap();
  await keyboard(page, h, top);
  await atRest(page);
};
const dismissKeyboard = async (page: Page) => {
  await composer(page).blur();
  await keyboard(page, 0);
  await atRest(page);
};

const withPhone = (
  options: { reducedMotion?: "reduce"; knownHeight?: boolean },
  fn: (page: Page) => Promise<void>,
) => {
  const { knownHeight, ...ctxOpts } = options;
  return withPage(
    env,
    {
      raw: true,
      viewport: PHONE,
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: shots ? 3 : 1,
      ...ctxOpts,
    },
    async (page, _err, context) => {
      await context.addInitScript(play, windowShrinks);
      if (knownHeight)
        await context.addInitScript(
          ([k, v]) => localStorage.setItem(k!, v!),
          [STORED, String(KEYBOARD)],
        );
      await page.goto(env.url);
      await page.locator(".scr").waitFor();
      await composer(page).waitFor();
      await atRest(page);
      await fn(page);
    },
  );
};

function fastest(frames: Frame[], ...keys: (keyof Omit<Frame, "t">)[]): number {
  let most = 0;
  for (let i = 1; i < frames.length; i++) {
    const dt = frames[i]!.t - frames[i - 1]!.t;
    if (dt < 8) continue;
    for (const k of keys) most = Math.max(most, Math.abs(frames[i]![k] - frames[i - 1]![k]) / dt);
  }
  return most;
}
const pictures = (page: Page, count: number) =>
  page.evaluate(async (n) => {
    for (let i = 0; i < n; i++) await new Promise((done) => requestAnimationFrame(done));
  }, count);

async function picture(page: Page, top: number): Promise<string> {
  const clip = await page.evaluate((y) => {
    document.documentElement.style.transform = `translateY(${-y}px)`;
    const r = document.querySelector("#bottom .cmp")!.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }, top);
  const png = await page.screenshot({ clip });
  await page.evaluate(() => document.documentElement.style.removeProperty("transform"));
  return png.toString("base64");
}

async function tabsOverComposer(page: Page, top: number): Promise<boolean> {
  const show = (seen: boolean) =>
    page.evaluate((visible) => {
      const bar = document.querySelector<HTMLElement>(".tabbar")!;
      if (visible) bar.style.removeProperty("visibility");
      else bar.style.visibility = "hidden";
    }, seen);
  const still = await page.addStyleTag({ content: "* { caret-color: transparent !important; }" });
  let over = false;
  for (let tries = 0; tries < 5; tries++) {
    const withTabs = await picture(page, top);
    await show(false);
    const alone = await picture(page, top);
    await show(true);
    over = withTabs !== alone;
    if ((await picture(page, top)) === withTabs) break;
  }
  await still.evaluate((el) => (el as Element).remove());
  return over;
}

const look = (page: Page) =>
  page.evaluate(() => {
    const box = (sel: string) => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom) } : undefined;
    };
    const bar = document.querySelector<HTMLElement>(".tabbar");
    const tab = bar?.querySelector("button");
    const z = (el: Element) => Number(getComputedStyle(el).zIndex);
    return {
      keyboard: document.documentElement.dataset.kb !== undefined,
      shell: box(".scr"),
      top: box("#top"),
      greeting: box("#gstack"),
      composer: box("#bottom .cmp"),
      folded: !document.querySelector("#bottom .cmp.open"),
      tabs:
        bar && tab
          ? {
              seen: Number(getComputedStyle(tab).opacity),
              reached: !bar.inert,
              front: z(bar) > z(document.getElementById("bottom")!),
            }
          : null,
    };
  });

const expectRestored = async (page: Page, before: Awaited<ReturnType<typeof look>>) => {
  const after = await look(page);
  expect(after).toEqual({ ...before, greeting: after.greeting });
};
const expectBottomsBounded = (frames: Frame[], restBottom: number) => {
  const bottoms = frames.map((f) => f.bottom);
  expect(Math.min(...bottoms)).toBeGreaterThan(REST_BOTTOM - 1);
  expect(Math.max(...bottoms)).toBeLessThan(restBottom + 1);
};

let seededLongThread: Promise<string> | undefined;
const longThreadPath = () =>
  (seededLongThread ??= withPage(env, undefined, async (desk) => {
    const project = path.join(env.dir, "projet");
    writeFiles(project, { "src/app.ts": "export const answer = 41;\n" });
    await addProject(desk, project);
    await pickAgent(desk);
    await setAccess(desk, /Accès complet/);
    await say(desk, Array.from({ length: 40 }, (_, i) => `Ligne ${i + 1}`).join("\n"));
    await desk.waitForURL((u) => u.pathname.startsWith("/t/"));
    await desk.locator(".feed .item").nth(1).waitFor();
    return new URL(desk.url()).pathname;
  }));

describe.each(WINDOWS)("the phone's keyboard, in a window that $says", ({ shrinks }) => {
  beforeAll(() => {
    windowShrinks = shrinks;
  });

  it("rests the composer on the keyboard and puts the tabs away, then gives the page back", () =>
    withPhone({}, async (page) => {
      const before = await look(page);
      expect(before.tabs).toEqual({ seen: 1, reached: true, front: true });
      expect(before.folded).toBe(true);
      await shot(page, "clavier-1-repos");
      await composer(page).tap();
      expect((await look(page)).keyboard).toBe(false);
      await keyboard(page, KEYBOARD);
      await atRest(page);
      const up = await look(page);
      expect(up.keyboard).toBe(true);
      expect(up.composer!.bottom).toBe(REST_BOTTOM);
      expect(up.top).toEqual(before.top);
      expect(up.greeting!.top).toBeGreaterThan(up.top!.bottom);
      expect(up.greeting!.bottom).toBeLessThan(up.composer!.top);
      expect(up.tabs).toEqual(HIDDEN_TABS);
      await shot(page, "clavier-2-ouvert");
      await composer(page).blur();
      expect((await look(page)).folded).toBe(true);
      await keyboard(page, 0);
      await atRest(page);
      await expectRestored(page, before);
      expect(await getStored(page)).toBe(String(KEYBOARD));
      await shot(page, "clavier-3-referme");
    }));

  it("moves the page at the touch once the keyboard's height is known", () =>
    withPhone({ knownHeight: true }, async (page) => {
      await page.evaluate(() => {
        document.addEventListener(
          "focus",
          (e) => {
            (window as unknown as { atFocus: object }).atFocus = {
              keyboard: document.documentElement.dataset.kb !== undefined,
              field: (e.target as HTMLElement).getBoundingClientRect().bottom,
            };
          },
          { capture: true, once: true },
        );
      });
      await composer(page).tap();
      const atFocus = await page.evaluate(
        () => (window as unknown as { atFocus: { keyboard: boolean; field: number } }).atFocus,
      );
      expect(atFocus.keyboard).toBe(true);
      expect(atFocus.field).toBeLessThanOrEqual(REST_BOTTOM);
      expect((await look(page)).tabs!.reached).toBe(false);
      await atRest(page);
      const waiting = await look(page);
      await keyboard(page, KEYBOARD);
      await atRest(page);
      expect(await look(page)).toEqual(waiting);
      expect(waiting.composer!.bottom).toBe(REST_BOTTOM);
    }));

  it("goes back from where it is when the keyboard is put away half way", () =>
    withPhone({ knownHeight: true }, async (page) => {
      const before = await look(page);
      await film(page);
      await composer(page).tap();
      await page.waitForTimeout(150);
      await composer(page).blur();
      await atRest(page);
      const frames = await cut(page);
      expect(frames.length).toBeGreaterThan(10);
      expect(fastest(frames, "bottom")).toBeLessThan(3);
      expect(fastest(frames, "height", "up", "left")).toBeLessThan(1);
      expectBottomsBounded(frames, before.composer!.bottom);
      await expectRestored(page, before);
    }));

  it("goes back from its last picture when the page was too busy to draw the next in time", () =>
    withPhone({ knownHeight: true }, async (page) => {
      const before = await look(page);
      await film(page);
      const turned = page.evaluate(async () => {
        const card = document.querySelector("#bottom .cmp")!;
        const bottom = () => card.getBoundingClientRect().bottom;
        const from = bottom();
        for (let i = 0; i < 600 && bottom() > from - 60; i++) {
          await new Promise((done) => requestAnimationFrame(done));
          await new Promise((done) => setTimeout(done, 0));
        }
        const at = bottom();
        (window as unknown as Stage).played.busy(80);
        card.querySelector("textarea")!.blur();
        return { from, at };
      });
      await composer(page).tap();
      const { from, at } = await turned;
      await atRest(page);
      const frames = await cut(page);
      expect(at).toBeLessThan(from - 60);
      expect(at).toBeGreaterThan(REST_BOTTOM + 5);
      expect(fastest(frames, "bottom")).toBeLessThan(3);
      expectBottomsBounded(frames, before.composer!.bottom);
      await expectRestored(page, before);
    }));

  it("forgets a keyboard that never shows", () =>
    withPhone({}, async (page) => {
      await setStored(page);
      const before = await look(page);
      await composer(page).tap();
      expect((await look(page)).keyboard).toBe(true);
      await poll(async () => (await look(page)).keyboard).toBe(false);
      await atRest(page);
      const after = await look(page);
      expect(after.tabs).toEqual(before.tabs);
      expect(after.composer!.bottom).toBe(before.composer!.bottom);
      const active = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
      expect(active).toBe("Message");
      expect(await getStored(page)).toBeNull();
      await composer(page).blur();
      await atRest(page);
      await composer(page).tap();
      expect((await look(page)).keyboard).toBe(false);
    }));

  it("moves nothing when the app gives the focus with no touch", () =>
    withPhone({}, async (page) => {
      await setStored(page);
      const before = await look(page);
      const touched = (isActive: boolean) =>
        page.evaluate((active) => {
          Object.defineProperty(navigator, "userActivation", {
            configurable: true,
            get: () => ({ isActive: active }),
          });
        }, isActive);
      await touched(false);
      await composer(page).focus();
      await atRest(page);
      const focused = await look(page);
      expect(focused.keyboard).toBe(false);
      expect(focused.tabs).toEqual(before.tabs);
      await page.waitForTimeout(300);
      expect((await look(page)).keyboard).toBe(false);
      expect(await getStored(page)).toBe(String(KEYBOARD));
      await composer(page).tap();
      expect((await look(page)).keyboard).toBe(true);
      await keyboard(page, KEYBOARD);
      await atRest(page);
      expect((await look(page)).composer!.bottom).toBe(REST_BOTTOM);
      await dismissKeyboard(page);
      await touched(true);
      await composer(page).focus();
      expect((await look(page)).keyboard).toBe(true);
    }));

  it("stays in sight when the system pushed the page up, and comes back down with it", () =>
    withPhone({}, async (page) => {
      const before = await look(page);
      await openKeyboard(page, 386, 430);
      const up = await look(page);
      expect(up.shell).toEqual({ top: 430, bottom: 430 + PHONE.height - 386 });
      expect(up.top!.top).toBe(430);
      expect(up.composer!.bottom).toBe(up.shell!.bottom - GAP);
      expect(await tabsOverComposer(page, 430)).toBe(false);
      expect(up.tabs).toEqual(HIDDEN_TABS);
      await composer(page).blur();
      const leaving = await look(page);
      expect(leaving.shell!.top).toBe(430);
      expect(leaving.keyboard).toBe(false);
      expect(leaving.tabs!.front).toBe(false);
      await keyboard(page, 0);
      await atRest(page);
      await expectRestored(page, before);
    }));

  it("finds the page where it is seen when the window does not say how far it was pushed", () =>
    withPhone({}, async (page) => {
      const before = await look(page);
      await composer(page).tap();
      await page.evaluate(() => (document.documentElement.style.transform = "translateY(-430px)"));
      await keyboard(page, 386);
      await atRest(page);
      const up = await look(page);
      expect(up.keyboard).toBe(true);
      expect(up.shell).toEqual({ top: 0, bottom: PHONE.height - 386 });
      expect(up.top!.top).toBe(0);
      expect(up.composer!.bottom).toBe(PHONE.height - 386 - GAP);
      expect(up.tabs).toEqual(HIDDEN_TABS);
      await composer(page).blur();
      await page.evaluate(() => document.documentElement.style.removeProperty("transform"));
      await keyboard(page, 0);
      await atRest(page);
      await expectRestored(page, before);
    }));

  it("lets what is written grow while the composer changes shape", () =>
    withPhone({}, async (page) => {
      await film(page);
      const changing = await page.evaluate(async (lines) => {
        const text = document.querySelector<HTMLTextAreaElement>("#bottom .cmp textarea")!;
        text.focus();
        for (let i = 0; i < 3; i++) await new Promise((done) => requestAnimationFrame(done));
        const shape = document.querySelector<HTMLElement>("#bottom .cmp")!.dataset.morph;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
          text,
          lines,
        );
        text.dispatchEvent(new Event("input", { bubbles: true }));
        return shape;
      }, "Une ligne\nDeux lignes\nTrois lignes");
      expect(changing).toBe("open");
      await atRest(page);
      const frames = await cut(page);
      // Shared headless Chromium on 2-core CI runners can sample at ~30 fps (~10 frames over 320 ms).
      expect(frames.length).toBeGreaterThanOrEqual(8);
      expect(Math.max(...frames.map((f) => f.up - f.height))).toBeLessThanOrEqual(0.5);
      const end = frames.at(-1)!;
      const now = await page.evaluate(() => {
        const box = document.querySelector("#bottom .cmp")!.getBoundingClientRect();
        const at = document.querySelector("#bottom .cmp textarea")!.getBoundingClientRect();
        return { height: box.height, up: box.bottom - at.top, lines: at.height };
      });
      expect(now.lines).toBeGreaterThan(60);
      expect(end.height).toBeCloseTo(now.height, 0);
      expect(end.up).toBeCloseTo(now.up, 0);
    }));

  it.each([
    { title: "from where it is when the mind changes while the composer changes shape", busy: 0 },
    {
      title: "from its last picture when the page was too busy to draw the next in time",
      busy: 80,
    },
  ])("turns back $title", ({ busy }) =>
    withPhone({}, async (page) => {
      await film(page);
      const turns = await page.evaluate(async (hold) => {
        const text = document.querySelector<HTMLTextAreaElement>("#bottom .cmp textarea")!;
        const card = document.querySelector("#bottom .cmp")!;
        const height = () => card.getBoundingClientRect().height;
        const until = async (reached: () => boolean) => {
          for (let i = 0; i < 300 && !reached(); i++)
            await new Promise((done) => requestAnimationFrame(done));
          // Sample and reverse on this very animation frame. A separate
          // timer can run after the composer has already finished folding.
          const at = height();
          (window as unknown as Stage).played.busy(hold);
          return at;
        };
        const line = height();
        text.focus();
        const first = await until(() => height() > line + 10);
        text.blur();
        let most = first;
        const second = await until(() => {
          most = Math.max(most, height());
          return height() < most - 4;
        });
        text.focus();
        return { line, first, second };
      }, busy);
      await atRest(page);
      const frames = await cut(page);
      const whole = frames.at(-1)!.height;
      expect(whole).toBeGreaterThan(turns.line + 20);
      for (const at of [turns.first, turns.second]) {
        expect(at).toBeGreaterThan(turns.line + 1);
        expect(at).toBeLessThan(whole - 1);
        // Keep the frame capture honest even when the main thread stalls.
        expect(frames.some((frame) => Math.abs(frame.height - at) < 1)).toBe(true);
      }
      expect(fastest(frames, "height", "up", "left")).toBeLessThan(0.5);
    }),
  );

  it("moves its text from where it was seen, whatever came above the composer", () =>
    withPhone({}, async (page) => {
      await page.evaluate(() => {
        const band = document.createElement("div");
        band.style.height = "64px";
        document.querySelector("#bottom .cw")!.prepend(band);
      });
      await film(page);
      await pictures(page, 3);
      await composer(page).tap();
      await atRest(page);
      const frames = await cut(page);
      expect(frames.length).toBeGreaterThan(10);
      expect(fastest(frames, "up", "left", "height")).toBeLessThan(1);
      expect(frames.at(-1)!.height).toBeGreaterThan(frames[0]!.height + 20);
    }));

  it("leaves a draft of several lines where it is until the keyboard shows", () =>
    withPhone({}, async (page) => {
      await setStored(page);
      await composer(page).fill("Une ligne\nDeux lignes\nTrois lignes");
      await composer(page).blur();
      await atRest(page);
      const before = await look(page);
      expect(before.keyboard).toBe(false);
      await composer(page).tap();
      await pictures(page, 2);
      const touched = await look(page);
      expect(touched.keyboard).toBe(false);
      expect(touched.composer).toEqual(before.composer);
      await keyboard(page, KEYBOARD, 120);
      await atRest(page);
      const up = await look(page);
      expect(up.keyboard).toBe(true);
      expect(up.shell!.top).toBe(120);
      expect(up.composer!.bottom).toBe(120 + REST_BOTTOM);
      await dismissKeyboard(page);
      await composer(page).fill("Une ligne");
      await composer(page).blur();
      await atRest(page);
      expect((await look(page)).keyboard).toBe(false);
      await composer(page).tap();
      expect((await look(page)).keyboard).toBe(true);
    }));

  it("keeps a thread's last lines above the composer", () =>
    withPhone({}, async (page) => {
      await page.goto(new URL(await longThreadPath(), env.url).href);
      await ready(page);
      const last = page.locator(".feed .item").last();
      await last.waitFor();
      await atRest(page);
      const ends = async () => {
        const b = (await last.boundingBox())!;
        return { line: Math.round(b.y + b.height), composer: (await look(page)).composer!.top };
      };
      const before = await ends();
      expect(before.line).toBeLessThanOrEqual(before.composer);
      await openKeyboard(page);
      const up = await look(page);
      expect(up.composer!.bottom).toBe(REST_BOTTOM);
      expect(up.top!.top).toBe(0);
      const raised = await ends();
      expect(raised.line).toBeLessThanOrEqual(raised.composer);
      expect(
        Math.abs(raised.composer - raised.line - (before.composer - before.line)),
      ).toBeLessThan(3);
      await shot(page, "clavier-4-fil");
      await dismissKeyboard(page);
      const after = await ends();
      expect(after.line).toBeLessThanOrEqual(after.composer);
    }));

  it("lets a press on the composer's model land with the keyboard up", () =>
    withPhone({}, async (page) => {
      await openKeyboard(page);
      const chip = (await byBtn(page, /^Agent : /).boundingBox())!;
      await page.touchscreen.tap(chip.x + chip.width / 2, chip.y + chip.height / 2);
      await byDlg(page, "Modèle", true).waitFor();
      await keyboard(page, 0);
      await atRest(page);
      expect((await look(page)).keyboard).toBe(false);
    }));

  it("changes at once for who asked for less motion", () =>
    withPhone({ reducedMotion: "reduce" }, async (page) => {
      await composer(page).tap();
      await keyboard(page, KEYBOARD);
      await pictures(page, 1);
      const up = await look(page);
      expect(up.composer!.bottom).toBe(REST_BOTTOM);
      expect(up.tabs).toEqual(HIDDEN_TABS);
      const still = await page.evaluate(() =>
        [
          ...document.querySelectorAll("#top, #gstack, #bottom, #bottom .cmp, .tabbar button"),
        ].every((el) => el.getAnimations().length === 0),
      );
      expect(still).toBe(true);
    }));
});
