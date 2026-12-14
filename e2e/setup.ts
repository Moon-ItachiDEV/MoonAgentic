// With E2E_FAILURES set (as in CI), a failed check leaves a picture of each page still open,
// named after it, and prints what each page says and the errors it logged: what the page
// showed says more than a timeout, above all on Windows.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright";
import { beforeEach } from "vitest";

const out = process.env.E2E_FAILURES;
const STATE_KEY = Symbol.for("moonagentic.e2e.failureCapture");
type CaptureState = {
  browsers: Set<Browser>;
  logs: WeakMap<Page, string[]>;
  patched: boolean;
};
const state: CaptureState = ((globalThis as Record<symbol, unknown>)[STATE_KEY] as
  CaptureState | undefined) ?? {
  browsers: new Set<Browser>(),
  logs: new WeakMap<Page, string[]>(),
  patched: false,
};
(globalThis as Record<symbol, unknown>)[STATE_KEY] = state;
const { browsers, logs } = state;

function follow(context: BrowserContext): BrowserContext {
  const watch = (page: Page) => {
    if (logs.has(page)) return;
    const log: string[] = [];
    logs.set(page, log);
    page.on("pageerror", (error) => log.push(`erreur : ${error.message}`));
    page.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warning")
        log.push(`${message.type()} : ${message.text()}`);
    });
  };
  context.pages().forEach(watch);
  context.on("page", watch);
  return context;
}

function trackBrowser(browser: Browser): Browser {
  if (browsers.has(browser)) return browser;
  browsers.add(browser);
  browser.on("disconnected", () => browsers.delete(browser));
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...a) => follow(await newContext(...a));
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...a) => {
    const page = await newPage(...a);
    if (!logs.has(page)) follow(page.context());
    return page;
  };
  return browser;
}

if (out) {
  // With `isolate: false`, Vitest re-executes setup files per test file while `chromium`
  // remains cached in the worker; patch it once so wrappers and listeners never stack.
  if (!state.patched) {
    state.patched = true;
    const launch = chromium.launch.bind(chromium);
    chromium.launch = async (...args: Parameters<typeof chromium.launch>) =>
      trackBrowser(await launch(...args));
    const connect = chromium.connect.bind(chromium) as (...args: unknown[]) => Promise<Browser>;
    chromium.connect = (async (...args: unknown[]) =>
      trackBrowser(await connect(...args))) as typeof chromium.connect;
  }
  beforeEach(({ task, onTestFailed }) => {
    onTestFailed(async () => {
      mkdirSync(out, { recursive: true });
      const name = `${path.basename(task.file?.name ?? "e2e")}-${task.name}`
        .replace(/[^\p{L}\p{N}.-]+/gu, "-")
        .slice(0, 120);
      const attempt = randomUUID();
      let n = 0;
      for (const browser of browsers) {
        for (const context of browser.contexts()) {
          for (const page of context.pages()) {
            n++;
            await page
              .screenshot({ path: path.join(out, `${name}-${attempt}-${n}.png`), timeout: 5000 })
              .catch(() => undefined);
            const text = await page
              .evaluate(() => document.body?.innerText ?? "")
              .catch(() => "(page illisible)");
            console.error(
              [
                `── ${task.name} · page ${n} · ${attempt}`,
                text.replace(/\n{2,}/g, "\n").slice(0, 2000),
                ...(logs.get(page) ?? []).slice(-20),
              ].join("\n"),
            );
          }
        }
      }
    });
  });
}
