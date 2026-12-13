import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { composerOf, type E2eEnv, startE2e, writeFiles } from "./harness.ts";
import { addProject, byBtn, byItem, DESK, IPHONE, pickAgent, poll, withPage } from "./ui.ts";

let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({ prefix: "moonagentic-composer-text-" });
});
afterAll(() => env?.stop());

function project(name: string) {
  const dir = path.join(env.dir, name);
  writeFiles(dir, {
    "src/app.ts": "export const answer = 42;",
    ".claude/skills/audit/SKILL.md": "---\nname: audit\ndescription: Relire\n---\nRelis.",
    ".moonagentic/commands/relis.md": "---\ndescription: Relis le code\n---\nLis $ARGUMENTS ici.\n",
  });
  return dir;
}

for (const [device, opts] of [
  ["desktop", DESK],
  ["phone", IPHONE],
] as const) {
  for (const [menu, expectation, target] of [
    ["Fichiers", "@src/app.ts", "app.ts"],
    ["Skills", "$audit", "audit"],
  ] as const) {
    it(`keeps the following word when adding ${menu} before it on ${device}`, () =>
      withPage(env, { ...opts, viewport: DESK.viewport }, async (page) => {
        await addProject(page, project(device + (menu === "Fichiers" ? "-path" : "-skill")));
        await page.setViewportSize(opts.viewport);
        const c = composerOf(page);
        const before = "Relis ";
        const after = "sans publier.";
        await c.fill(before + after);
        // Home alone targets a visual line. The narrow composer can wrap during
        // the resize from the desktop setup, so start at the document boundary.
        await c.press("Control+Home");
        for (let i = 0; i < before.length; i++) await c.press("ArrowRight");
        expect(await c.evaluate((e) => (e as HTMLTextAreaElement).selectionStart)).toBe(
          before.length,
        );
        await byBtn(page, "Ajouter", true).click();
        await byItem(page, new RegExp(menu)).click();
        await page
          .locator("#composer-suggest [role=option]")
          .filter({ hasText: target })
          .first()
          .click();
        expect(await c.inputValue()).toBe(before + expectation + " " + after);
        expect(await c.evaluate((e) => (e as HTMLTextAreaElement).selectionStart)).toBe(
          before.length + expectation.length + 1,
        );
      }));
  }
}

it("replaces a selected word and undoes the entire menu operation", () =>
  withPage(env, DESK, async (page) => {
    await addProject(page, project("undo"));
    const c = composerOf(page);
    await c.pressSequentially("Relis ceci sans publier.");
    await c.press("Home");
    for (let i = 0; i < 6; i++) await c.press("ArrowRight");
    for (let i = 0; i < 4; i++) await c.press("Shift+ArrowRight");
    await byBtn(page, "Ajouter", true).click();
    await byItem(page, /Fichiers/).click();
    await page
      .locator("#composer-suggest [role=option]")
      .filter({ hasText: "app.ts" })
      .first()
      .click();
    expect(await c.inputValue()).toBe("Relis @src/app.ts sans publier.");
    await c.press("Control+z");
    expect(await c.inputValue()).toBe("Relis ceci sans publier.");
    await c.press("Control+Shift+z");
    expect(await c.inputValue()).toBe("Relis @src/app.ts sans publier.");
  }));

it("preserves literal dollar expressions through a project command", () =>
  withPage(env, DESK, async (page) => {
    await addProject(page, project("literal"));
    await pickAgent(page);
    const c = composerOf(page);
    await c.fill("/rel");
    await page.locator("#composer-suggest [role=option]").filter({ hasText: "/relis" }).click();
    await c.fill("/relis $$ et $&");
    await c.press("Enter");
    await page.waitForURL(/\/t\//);
    const sent = page.locator(".view .uw .u").first();
    await poll(() => sent.textContent()).toContain("Lis");
    expect(await sent.textContent()).toBe("Lis $$ et $& ici.");
  }));

it("waits for the pending file suggestions before Enter can select a target", () =>
  withPage(env, { ...DESK, raw: true }, async (page) => {
    const sent: string[] = [];
    let release: (() => void) | undefined;
    let reject = true;
    await page.routeWebSocket(/\/ws\b/, (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((data) => {
        const msg = JSON.parse(String(data)) as { type: string; query?: string; text?: string };
        if (msg.type === "files.search" && msg.query?.startsWith("app")) {
          if (reject) {
            reject = false;
            socket.send(
              JSON.stringify({
                type: "error",
                requestId: JSON.parse(String(data)).requestId,
                message: "Indisponible",
              }),
            );
            return;
          }
          release = () => server.send(data);
          return;
        }
        if (msg.type === "thread.create" || msg.type === "thread.send") {
          sent.push(msg.text ?? "");
          return;
        }
        server.send(data);
      });
    });
    await page.goto(env.url);
    await addProject(page, project("pending"));
    await pickAgent(page);
    const c = composerOf(page);
    await c.fill("Lis @app");
    await page.getByText(/Recherche impossible/).waitFor();
    expect(await c.inputValue()).toBe("Lis @app");
    await c.press("Enter");
    await poll(() => !!release).toBe(true);
    await page.getByText("Je cherche dans le projet…").waitFor();
    await c.press("Enter");
    release!();
    await page
      .locator("#composer-suggest [role=option]")
      .filter({ hasText: "app.ts" })
      .first()
      .waitFor();
    expect(sent).toEqual([]);
    expect(await c.inputValue()).toBe("Lis @app");
    await c.press("Enter");
    expect(await c.inputValue()).toBe("Lis @src/app.ts ");

    // While a new search is pending, Shift+Enter keeps its newline and Escape
    // dismisses the suggestions so the user can intentionally send plain text.
    await c.fill("Lis @app2");
    await page.getByText("Je cherche dans le projet…").waitFor();
    await c.press("Shift+Enter");
    expect(await c.inputValue()).toBe("Lis @app2\n");
    await c.fill("Lis @app2");
    await page.getByText("Je cherche dans le projet…").waitFor();
    await c.press("Escape");
    expect(await c.getAttribute("aria-expanded")).toBe("false");
    expect(sent).toEqual([]);
    await c.press("Enter");
    await poll(() => sent).toEqual(["Lis @app2"]);
  }));

it("opens suggestions after non-breaking and ideographic spaces", () =>
  withPage(env, DESK, async (page) => {
    await addProject(page, project("unicode"));
    const c = composerOf(page);
    for (const prefix of ["Lis\u00a0", "Lis\u202f", "文書\u3000"]) {
      await c.fill(prefix + "@app");
      expect(await c.getAttribute("aria-expanded")).toBe("true");
      await page
        .locator("#composer-suggest [role=option]")
        .filter({ hasText: "app.ts" })
        .first()
        .waitFor();
      await c.press("Enter");
      expect(await c.inputValue()).toBe(prefix + "@src/app.ts ");
    }
  }));
