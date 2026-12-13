import { mkdirSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Locator, Page } from "playwright";
import { Store } from "../../apps/server/src/store.ts";
import { startE2e, type E2eEnv } from "../../e2e/harness.ts";
import { workload, type Scenario, type Sample } from "./metrics.ts";
import { installProbe, sample } from "./probe.ts";

const marker = "azursondex";
function prepare({ dir, dataDir }: { dir: string; dataDir: string }) {
  mkdirSync(dataDir, { recursive: true });
  const store = new Store(path.join(dataDir, "state.sqlite"));
  try {
    store.transaction(() => {
      for (let i = 0; i < workload.projects; i++) {
        const name = i === 0 ? "Vanille" : `Projet ${i}`;
        const folder = path.join(dir, name);
        mkdirSync(folder);
        store.addProject({ id: "m" + i, name, path: folder, createdAt: i + 1 });
      }
      store.addThread({
        id: "fil",
        title: "Observatoire",
        projectId: "m0",
        agentId: "demo",
        permissionMode: "full",
        status: "idle",
        createdAt: 1,
        updatedAt: 2,
      });
      for (let i = 1; i <= workload.exchanges; i++) {
        store.putItem("fil", {
          kind: "user",
          id: "q" + i,
          text: `Question ${i}${i === 7 ? " " + marker : ""} ?`,
          at: 2 * i,
        });
        store.putItem("fil", {
          kind: "agent",
          id: "a" + i,
          text: `Réponse ${i}.\n\nUne phrase supplémentaire pour la mise en page.`,
          at: 2 * i + 1,
        });
      }
    });
    store.indexSearch();
    if (store.searchItems(marker).length !== 1) throw new Error("Index de recherche incomplet");
  } finally {
    store.close();
  }
}
async function pair(env: E2eEnv) {
  const ticket = await fetch(env.origin + "/api/pair/start", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + env.token },
    body: "{}",
  });
  if (!ticket.ok) throw new Error("Invitation impossible");
  const { code } = await ticket.json();
  const phone = await fetch(env.origin + "/api/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name: "Téléphone de mesure" }),
  });
  if (!phone.ok) throw new Error("Jumelage impossible");
  return (await phone.json()).token as string;
}
async function open(env: E2eEnv, mobile: boolean) {
  const { page } = await env.openPage({
    raw: true,
    viewport: mobile ? workload.mobile : workload.desktop,
    locale: "fr-FR",
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: "block",
  });
  await page.addInitScript(installProbe);
  const token = mobile ? await pair(env) : env.token;
  await page.goto(env.origin + "/t/fil#token=" + encodeURIComponent(token));
  await page.locator("[data-connected=yes]").waitFor();
  await page.locator(`[data-item="q${workload.exchanges}"]`).waitFor({ state: "attached" });
  return page;
}

const now = () => performance.timeOrigin + performance.now();
async function measure(
  page: Page,
  key: Scenario,
  marker: string,
  hold: number,
  act: () => Promise<unknown>,
  target: Locator,
  other?: Page,
) {
  const arm = (client: Page) =>
    client.evaluate((w) => window.bench.arm(w), { key, marker, receiver: client !== page, hold });
  if (other) await arm(other);
  await arm(page);
  const start = now();
  await act();
  await target.waitFor({ state: "attached", timeout: 10000 });
  const found = now();
  const dest = await (other ?? page).evaluate(() => window.bench.finish());
  const source = other ? await page.evaluate(() => window.bench.finish()) : dest;
  return sample(key, start, found, source, dest);
}

export async function repeat(
  hold: Record<Scenario, number>,
): Promise<{ browser: string; measurements: Record<Scenario, Sample> }> {
  const env = await startE2e({ prefix: "moon-bench-", prepare });
  try {
    const [page, phone] = await Promise.all([open(env, false), open(env, true)]);
    await delay(350);
    const composer = page.locator('textarea[aria-label="Message"]');
    const commands = await measure(
      page,
      "commands",
      "revue",
      0,
      () => composer.fill("/rev"),
      page.locator("#composer-suggest [role=option]").filter({ hasText: "revue" }).first(),
    );
    await composer.fill("");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+k");
    const searchBox = page.locator('input[aria-controls="ds-list"]');
    await searchBox.waitFor();
    const hit = page.locator("#ds-list [role=option]").filter({ hasText: marker }).first();
    const search = await measure(
      page,
      "search",
      marker,
      hold.search,
      () => searchBox.fill(marker),
      hit,
    );
    const jump = await measure(
      page,
      "jump",
      "q7",
      hold.jump,
      () => hit.click(),
      page.locator('[data-item="q7"]'),
    );
    await delay(450);
    const message = "Relais vers le téléphone";
    await composer.fill(message);
    const relay = await measure(
      page,
      "relay",
      message,
      hold.relay,
      () => composer.press("Enter"),
      phone.locator(".uw").filter({ hasText: message }).first(),
      phone,
    );
    await page
      .getByText(/C.est fait, la réponse vaut 42/)
      .first()
      .waitFor({ state: "attached" });
    await page.goto(env.origin + "/projets");
    await page.locator("[data-connected=yes]").waitFor();
    await page
      .locator(".pjc")
      .nth(workload.projects - 1)
      .waitFor({ state: "attached" });
    const projects = await measure(
      page,
      "projects",
      "Vanille",
      0,
      () => page.locator(".pjs input").fill("Vanille"),
      page.locator(".pjc:only-child").filter({ hasText: "Vanille" }),
    );
    return {
      browser: env.browser.version(),
      measurements: { commands, search, jump, relay, projects },
    };
  } finally {
    await env.stop();
  }
}
