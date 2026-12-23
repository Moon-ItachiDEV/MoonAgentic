import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { composerOf, startE2e } from "./harness.ts";
import { addProject, byBtn, DESK, pickAgent, poll, ready, say, setAccess, withPage } from "./ui.ts";

it("keeps a different draft saved in another tab when this tab sends", async () => {
  let dir = "";
  const env = await startE2e({
    prefix: "moonagentic-tab-draft-",
    prepare: ({ dir: home }) => {
      dir = path.join(home, "Atelier");
      mkdirSync(dir, { recursive: true });
    },
  });
  try {
    await withPage(env, DESK, async (page, errors, context) => {
      await addProject(page, dir);
      await pickAgent(page);
      await setAccess(page, /^Accès complet/);
      await say(page, "Crée le fil");
      const done = page.getByText("C'est fait, la réponse vaut 42.", { exact: true });
      await done.first().waitFor();
      const id = new URL(page.url()).pathname.split("/").at(-1)!;
      const saved = () =>
        page.evaluate(
          (key) => JSON.parse(localStorage.getItem("moonagentic.drafts") ?? "{}")[key]?.text ?? "",
          id,
        );
      await composerOf(page).fill("Version à envoyer");
      await poll(saved).toBe("Version à envoyer");
      const second = await context.newPage();
      await second.goto(page.url());
      await ready(second);
      await poll(() => composerOf(second).inputValue()).toBe("Version à envoyer");
      await composerOf(page).fill("Nouveau brouillon");
      await poll(saved).toBe("Nouveau brouillon");
      await composerOf(second).press("Enter");
      await done.nth(1).waitFor();
      await poll(() => composerOf(second).inputValue()).toBe("");
      await second.close();
      await page.reload();
      await ready(page);
      expect(await composerOf(page).inputValue()).toBe("Nouveau brouillon");
      await composerOf(page).press("Enter");
      await done.nth(2).waitFor();
      await poll(saved).toBe("");
      const third = await context.newPage();
      await third.goto(page.url());
      await ready(third);
      await Promise.all([composerOf(page).fill("Version A"), composerOf(third).fill("Version B")]);
      await page.reload();
      await ready(page);
      const primary = await composerOf(page).inputValue();
      expect(["Version A", "Version B"]).toContain(primary);
      await byBtn(page, /Comparer les brouillons/).click();
      const versions = page.getByRole("dialog", { name: /Brouillons de cet appareil/ });
      await versions.getByText("Version A", { exact: true }).waitFor();
      await versions.getByText("Version B", { exact: true }).waitFor();
      await byBtn(versions, "Restaurer cette version").first().click();
      await poll(() => composerOf(page).inputValue()).toBe(
        primary === "Version A" ? "Version B" : "Version A",
      );
      await third.close();
      expect(errors).toEqual([]);
    });
  } finally {
    await env.stop();
  }
});
