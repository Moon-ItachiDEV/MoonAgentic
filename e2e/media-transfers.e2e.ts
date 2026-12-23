// Compare the very same message, local Markdown previews and attached images in fresh contexts.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Attachments } from "../apps/server/src/attachments.ts";
import { Store } from "../apps/server/src/store.ts";
import { startE2e, type E2eEnv } from "./harness.ts";
import { png } from "./png.ts";
import { withPage, byBtn, bySwitch, byNav, DESK, IPHONE, poll } from "./ui.ts";
let env: E2eEnv;
const small = png(72, 40, "noise");
const large = png(850, 500, "noise");
beforeAll(async () => {
  env = await startE2e({
    prefix: "moon-media-",
    prepare: ({ dir, dataDir }) => {
      const root = path.join(dir, "photos");
      mkdirSync(root);
      mkdirSync(dataDir, { recursive: true });
      const store = new Store(path.join(dataDir, "state.sqlite"));
      const attachments = new Attachments(path.join(dataDir, "attachments"));
      store.addProject({ id: "scans", name: "Photos", path: root, createdAt: 1 });
      store.addThread({
        id: "album",
        projectId: "scans",
        title: "Album du jour",
        agentId: "demo",
        permissionMode: "supervised",
        status: "idle",
        createdAt: 10,
        updatedAt: 10,
      });
      const links: string[] = [];
      const ids = [small, large, large].map((image, i) => {
        const local = "capture" + i + ".png";
        writeFileSync(path.join(root, local), image);
        links.push(`![Aperçu ${i}](${local})`);
        return attachments.add(image, "pièce" + i + ".png").id;
      });
      const images = attachments.bind("album", ids);
      store.putItem("album", {
        id: "mes-images",
        kind: "user",
        text: "Compare les captures",
        images,
        at: 1,
      });
      store.putItem("album", { id: "photos", kind: "agent", text: links.join("\n\n"), at: 2 });
      store.close();
    },
  });
});
afterAll(() => env?.stop());

it("meters all six real images, defers large files separately, and fetches only the requested preview", async () => {
  const results: { mode: string; media: number; messages: number }[] = [];
  for (const mode of ["normal", "save", "large", "manual"] as const) {
    await withPage(env, { ...IPHONE, raw: true }, async (page, errors) => {
      await page.addInitScript(
        (flag) => localStorage.setItem("moonagentic.media", JSON.stringify({ [flag]: true })),
        mode,
      );
      let media = 0,
        messages = 0;
      page.on("websocket", (s) =>
        s.on("framereceived", ({ payload }) => {
          messages += Buffer.byteLength(payload);
        }),
      );
      page.on("response", (response) => {
        if (
          /^\/api\/(artifacts|attachments)\//.test(new URL(response.url()).pathname) &&
          response.headers()["content-type"]?.startsWith("image/")
        )
          media += Number(response.headers()["content-length"]);
      });
      const url = new URL(env.url);
      url.pathname = "/t/album";
      await page.goto(url.href);
      await page.locator('[data-item="photos"]').waitFor();
      const decode = () =>
        page
          .locator(".md img[data-local],.u-imgs img")
          .evaluateAll((els) => els.filter((el) => (el as HTMLImageElement).naturalWidth).length);
      const automatic = mode === "normal" ? 6 : mode === "large" ? 2 : 0;
      await poll(() => page.locator(".manual-media").count()).toBe(6 - automatic);
      await poll(decode).toBe(automatic);
      const expected =
        automatic === 6 ? 4 * large.length + 2 * small.length : automatic * small.length;
      results.push({ mode, media, messages });
      expect(media).toBe(expected);
      if (automatic < 6) {
        await byBtn(page, /Charger Aperçu 1/).click();
        await poll(decode).toBe(automatic + 1);
        expect(media).toBe(expected + large.length);
      }
      await page.setViewportSize(DESK.viewport);
      await byBtn(page, "Réglages").first().click();
      await byBtn(byNav(page, "Réglages"), "Confidentialité").click();
      const meter = page.getByText(/^Messages · .*Médias ·/);
      await meter.waitFor();
      const mib = (media / 1024 / 1024).toLocaleString("fr-FR", { maximumFractionDigits: 2 });
      expect(await meter.innerText()).toContain("Médias · " + mib + " Mio");
      await byBtn(page, "Remettre à zéro", true).click();
      expect(await meter.innerText()).toContain("Médias · 0 o");
      expect(errors).toEqual([]);
    });
  }
  console.info("received in four fresh contexts before manual loading", JSON.stringify(results));
  const totals = results.map((r) => r.messages + r.media);
  expect(totals[1]!).toBeLessThan(0.6 * totals[0]!);
}, 60000);

it("uses the same saving preference in two already open views on one device", () =>
  withPage(env, { ...DESK, path: "/reglages/privacy" }, async (page, errors, context) => {
    const other = await context.newPage();
    try {
      await other.goto(page.url());
      const toggle = bySwitch(page, "Économiseur de données"),
        peer = bySwitch(other, "Économiseur de données");
      await peer.waitFor();
      await toggle.click();
      await poll(() => peer.getAttribute("aria-checked")).toBe("true");
      await peer.click();
      await poll(() => toggle.getAttribute("aria-checked")).toBe("false");
      expect(errors).toEqual([]);
    } finally {
      await other.close();
    }
  }));
