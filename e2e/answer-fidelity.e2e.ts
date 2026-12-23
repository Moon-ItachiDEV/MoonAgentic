// Check the actual, cleaned document. Markdown task inputs are removed by the
// sanitizer and a table can lose information inside a perfectly fitting page.
import { mkdirSync, writeFileSync } from "node:fs";
import { EOL } from "node:os";
import path from "node:path";
import type { Locator, Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Store } from "../apps/server/src/store.ts";
import { type E2eEnv, startE2e } from "./harness.ts";
import { png } from "./png.ts";
import { sampleTables, tableMetrics } from "./table-cells.ts";
import { IPHONE, byDlg, gone, poll, shot, withPage } from "./ui.ts";

const versions: [string, [number, number, number]][] = [
  ["avant/page.png", [240, 32, 32]],
  ["apres/page.png", [20, 200, 30]],
  ["exemple 2/page.png", [20, 40, 240]],
  ["page.png", [250, 200, 0]],
];

let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({
    prefix: "moonagentic-answer-fidelity-",
    prepare: ({ dir, dataDir }) => {
      const folder = path.join(dir, "lecture");
      for (const [file, color] of versions) {
        const full = path.join(folder, file);
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, png(140, 90, color));
      }
      mkdirSync(dataDir, { recursive: true });
      const db = new Store(path.join(dataDir, "state.sqlite"));
      try {
        db.addProject({ id: "m", name: "Lecture", path: folder, createdAt: 1 });
        for (const [id, title] of [
          ["lecture", "Vérification"],
          ["direct", "Tâches"],
          ["abc-123", "Arrivée"],
          ["exemples", "Syntaxe"],
          ["versions", "Images"],
          ["meme", "Doublon"],
          ["distant", "Image externe"],
        ] as const) {
          db.addThread({
            id,
            projectId: "m",
            agentId: "demo",
            permissionMode: "supervised",
            title,
            status: "idle",
            createdAt: 1,
            updatedAt: 2,
          });
          db.putItem(id, { id: `q-${id}`, kind: "user", text: "Fais le point", at: 1 });
        }
        db.putItem("direct", { id: "progression", kind: "agent", at: 2, text: "- [x" });
        db.putItem("exemples", {
          id: "liens",
          kind: "agent",
          at: 2,
          text: [
            "`[Voir](fil:abc-123)` et [vrai fil](fil:abc-123)",
            "```md\n[Voir](fil:abc-123)\n```",
            "- `[Voir](fil:abc-123)`\n- [liste](fil:abc-123)",
            "| Syntaxe | Action |\n| --- | --- |\n| `[Voir](fil:abc-123)` | [tableau](fil:abc-123) |",
            "Exemple échappé \\[Voir](fil:abc-123)",
            '<input type="text"><a data-thread="abc-123" role="link">Intrus</a>',
          ].join("\n\n"),
        });
        db.putItem("abc-123", { id: "cible", kind: "agent", text: "Bonne destination", at: 2 });
        db.putItem("meme", {
          id: "doublon",
          kind: "agent",
          at: 2,
          text: [
            `![Racine](<${path.join(folder, "page.png")}>)`,
            "Fichier enregistré :\n[page.png](page.png)",
            "Ouvrir [page.png](page.png) dans la visionneuse.",
          ].join("\n\n"),
        });
        db.putItem("distant", {
          id: "externe",
          kind: "agent",
          at: 2,
          text: "![Extérieure](https://exemple.invalid/page.png)\n\n[page.png](page.png)",
        });
        db.putItem("versions", {
          id: "fichiers",
          kind: "agent",
          at: 2,
          text: [
            "![Version A](avant/page.png)",
            "[page.png](avant/page.png)",
            "[page.png](apres/page.png)",
            "[page.png](<exemple 2/page.png>)",
            "[page.png](page.png)",
          ].join("\n\n"),
        });
        db.putItem("lecture", {
          id: "a",
          kind: "agent",
          at: 2,
          text: [
            "- [x] Compiler\n- [ ] Relire\n- \\[x\\] Exemple",
            "`[Voir](fil:abc-123)` et [vrai fil](fil:abc-123)",
            ...sampleTables,
          ].join("\n\n"),
        });
      } finally {
        db.close();
      }
    },
  });
});
afterAll(() => env?.stop());

it.each([320, 390, 600, 768, 1366])(
  "keeps checklists, literal code and table cells readable at %i px",
  (width) =>
    withPage(
      env,
      { ...(width < 768 ? IPHONE : {}), raw: true, viewport: { width, height: 844 } },
      async (page) => {
        const url = new URL(env.url);
        url.pathname = "/t/lecture";
        await page.goto(url.href);
        const answer = page.locator('[data-item="a"] .md');
        const cells = answer.locator("td[data-num]");
        await cells.first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        const labels = answer.locator(".md-task");
        expect(await labels.allTextContents()).toEqual(["Terminée – ", "À faire – "]);
        expect(await answer.locator("li span[aria-hidden]").allTextContents()).toEqual([
          "[x]",
          "[ ]",
        ]);
        // The feed initially scrolls to the end of the tables. With
        // content-visibility:auto the static nodes can be present before
        // their rendered text is available. Read the actual list in view.
        const example = answer.locator("li").last();
        expect(await example.textContent()).toBe("[x] Exemple");
        await example.scrollIntoViewIfNeeded();
        await poll(() => example.innerText()).toBe("[x] Exemple");
        expect(await example.isVisible()).toBe(true);
        expect(await answer.locator("input,button").count()).toBe(0);
        expect(await answer.locator("code").textContent()).toBe("[Voir](fil:abc-123)");
        expect(await answer.locator("a[data-thread]").getAttribute("data-thread")).toBe("abc-123");
        expect(await cells.count()).toBe(16);
        if (width === 390) {
          await page.evaluate(() => {
            localStorage.setItem("moonagentic.language", "en");
            window.dispatchEvent(
              new StorageEvent("storage", { key: "moonagentic.language", newValue: "en" }),
            );
          });
          await poll(() => labels.allTextContents()).toEqual(["Done – ", "To do – "]);
          await poll(() => example.innerText()).toBe("[x] Exemple");
        }
        const value = answer.getByRole("cell", { name: "123456789012345", exact: true });
        // Mobile cards include their column name in their accessible text.
        const number = width > 640 ? value : answer.locator("td", { hasText: "123456789012345" });
        for (const scale of [100, 150]) {
          if (scale === 150)
            await page.evaluate(() => {
              const key = "moonagentic.reading";
              const newValue = JSON.stringify({ scale: 150 });
              localStorage.setItem(key, newValue);
              dispatchEvent(new StorageEvent("storage", { key, newValue }));
            });
          const layout = await answer.evaluate(tableMetrics);
          expect(layout.checked).toBe(width > 640 ? 30 : 20);
          expect(layout.overflow).toBeLessThanOrEqual(0);
          expect(layout.issues).toEqual([]);
          expect(layout.samples).toHaveLength(16);
          expect(layout.samples.filter((s) => s.lines !== 1)).toEqual([]);
          const size = ((width > 640 ? 14 : 16) * scale) / 100;
          expect(layout.samples).toContainEqual({
            value: "123456789012345",
            lines: 1,
            font: size,
            label: "Nombre total de requêtes",
          });
          expect(layout.samples).toContainEqual({
            value: "123,4 ms",
            lines: 1,
            font: size,
            label: "Durée de traitement au 95ᵉ centile",
          });
          await copy(page, number, "123456789012345");
        }
      },
    ),
);

it("opens the right image for three paths and a bare name with the same basename", () =>
  withPage(env, { ...IPHONE, raw: true }, async (page, errors) => {
    const url = new URL(env.url);
    url.pathname = "/t/versions";
    await page.goto(url.href);
    const files = page.locator('[data-item="fichiers"] .md [data-local]');
    await files.first().waitFor();
    expect(
      await files.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-local"))),
    ).toEqual(versions.map(([ref]) => ref));
    for (const [i, [, color]] of versions.entries()) {
      if (i % 2 === 0) await files.nth(i).click();
      else await files.nth(i).press("Enter");
      const viewer = byDlg(page);
      const image = viewer.locator("img");
      await image.waitFor();
      await poll(() =>
        image.evaluate(async (img: HTMLImageElement) => {
          await img.decode();
          const ctx = document.createElement("canvas").getContext("2d")!;
          ctx.drawImage(img, 0, 0);
          return [...ctx.getImageData(1, 1, 1, 1).data];
        }),
      ).toEqual([...color, 255]);
      await shot(page, `version-${i}`, 250);
      await page.keyboard.press("Escape");
      await gone(viewer);
    }
    url.pathname = "/t/meme";
    await page.goto(url.href);
    const same = page.locator('[data-item="doublon"] .md');
    await same.locator("img").waitFor();
    const caption = same.locator("p", { hasText: "Fichier enregistré" });
    await poll(() => caption.count()).toBe(1);
    await poll(() => caption.isHidden()).toBe(true);
    expect(await same.locator("a.md-file:visible").count()).toBe(1);
    // A remote image cannot hide a local link. The app's CSP must still
    // prevent an answer from sending data to another origin.
    let requested = false;
    await page.route("https://exemple.invalid/**", (route) => {
      requested = true;
      return route.abort();
    });
    url.pathname = "/t/distant";
    await page.goto(url.href);
    const external = page.locator('[data-item="externe"] .md');
    await external.locator("a.md-file").click();
    await poll(() =>
      byDlg(page)
        .locator("img")
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    ).toBe(140);
    expect(await external.locator("img").getAttribute("data-local")).toBeNull();
    expect(requested).toBe(false);
    expect(errors).toEqual([]);
  }));

async function copy(page: Page, source: Locator, expected: string) {
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: env.origin });
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await source.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.press("ControlOrMeta+c");
  // Chromium writes the platform's line separator to the native clipboard.
  await poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(
    expected.replaceAll("\n", EOL),
  );
}

it("reads nested task states in a streaming answer without introducing controls or changing copied text", () =>
  withPage(env, { ...IPHONE, raw: true }, async (page, errors) => {
    let rev = 2;
    let append!: (text: string) => void;
    await page.routeWebSocket(/\/ws\b/, (socket) => {
      socket.connectToServer();
      append = (text) =>
        socket.send(
          JSON.stringify({
            type: "append",
            threadId: "direct",
            itemId: "progression",
            text,
            rev: ++rev,
          }),
        );
    });
    const url = new URL(env.url);
    url.pathname = "/t/direct";
    await page.goto(url.href);
    const md = page.locator('[data-item="progression"] .md');
    await md.locator("li").waitFor();
    const labels = md.locator(".md-task");
    expect(await labels.count()).toBe(0);
    for (const [suffix, states] of [
      ["] Compiler\n- [", ["Terminée"]],
      [" ] Relire\n- [X] Tester", ["Terminée", "À faire", "Terminée"]],
      [
        "\n  - [ ] Vérifier\n- Ordinaire\n- \\[x\\] Exemple\n\n<input type='checkbox' checked>Fin",
        ["Terminée", "À faire", "Terminée", "À faire"],
      ],
    ] as const) {
      append(suffix);
      await poll(() => labels.allTextContents()).toEqual(states.map((s) => s + " – "));
      expect(await md.locator("input,button,a,[role=checkbox],[tabindex]").count()).toBe(0);
    }
    const spoken = await md.ariaSnapshot();
    for (const state of [
      "Terminée – Compiler",
      "À faire – Relire",
      "Terminée – Tester",
      "À faire – Vérifier",
      "Ordinaire",
      "[x] Exemple",
    ])
      expect(spoken).toContain(state);
    await copy(
      page,
      md.locator("ul").first(),
      "[x] Compiler\n[ ] Relire\n[x] Tester\n[ ] Vérifier\nOrdinaire\n[x] Exemple",
    );
    expect(errors).toEqual([]);
  }));

it("keeps literal thread syntax copyable and only opens parsed links with mouse, Enter and Space", () =>
  withPage(env, { raw: true }, async (page, errors) => {
    const url = new URL(env.url);
    url.pathname = "/t/exemples";
    await page.goto(url.href);
    const md = page.locator('[data-item="liens"] .md');
    const literal = "[Voir](fil:abc-123)";
    const code = md.locator("code");
    await code.first().waitFor();
    expect(await code.allTextContents()).toEqual([literal, literal + "\n", literal, literal]);
    expect(await md.locator("input,code a,a code").count()).toBe(0);
    expect(await md.getByRole("link").allTextContents()).toEqual(["vrai fil", "liste", "tableau"]);
    expect(await md.getByText("Exemple échappé " + literal, { exact: true }).count()).toBe(1);
    // Marked adds a trailing line break to the code element of a fenced
    // block. Chromium copies just the selected line, as written in the answer.
    for (let i = 0; i < 4; i++) {
      await code.nth(i).click();
      await copy(page, code.nth(i), literal);
      expect(new URL(page.url()).pathname).toBe("/t/exemples");
    }
    for (const [name, key] of [
      ["vrai fil", "click"],
      ["liste", "Enter"],
      ["tableau", "Space"],
    ] as const) {
      const link = md.getByRole("link", { name, exact: true });
      if (key === "click") await link.click();
      else await link.press(key);
      await page.waitForURL(/\/t\/abc-123/);
      await page.getByText("Bonne destination", { exact: true }).first().waitFor();
      await page.goBack();
      await md.waitFor();
    }
    expect(errors).toEqual([]);
  }));
