import type { Page, Locator } from "playwright";
/** Run without a click or a programmatic focus. The same driver can be replayed
 * with an AT-SPI reader in a private desktop session. */
export const assignments = {
  search: "Alt+Shift+K",
  settings: "Alt+Shift+S",
  projects: "Alt+Shift+P",
  planner: "Alt+Shift+J",
  bots: "Alt+Shift+B",
  decisions: "Alt+Shift+D",
  compose: "Alt+Shift+M",
  lock: "",
};
export async function missions(
  page: Page,
  mark: (name: string) => void = () => {},
  press: (key: string) => Promise<void> = (key) => page.keyboard.press(key),
) {
  const completed: string[] = [];
  const note = (s: string) => {
    mark(s);
    completed.push(s);
  };
  const tab = async (to: Locator, back = false) => {
    await to.waitFor();
    const at: string[] = [];
    for (let i = 0; i < 80; i++) {
      if (await to.evaluate((el) => el === document.activeElement)) return;
      await press(back ? "Shift+Tab" : "Tab");
      const pos = await page.evaluate(() => {
        const a = document.activeElement;
        return a instanceof HTMLElement && a !== document.body
          ? a.tagName +
              "." +
              a.className +
              " " +
              (a.getAttribute("aria-label") || a.innerText).slice(0, 22)
          : "";
      });
      if (!pos)
        throw Error(
          "Focus returned to the document while seeking " +
            to.toString() +
            " after " +
            at.slice(-4),
        );
      at.push(pos);
    }
    throw Error("Unreachable " + to.toString() + " · " + at.slice(-7));
  };
  const focus = async (selector: string) =>
    page.waitForFunction((s) => document.activeElement?.matches(s), selector);
  const key = (name: keyof typeof assignments) => press(assignments[name]);
  const button = (name: string | RegExp) =>
    page.getByRole("button", { name, exact: typeof name === "string" });
  const panel = (name: string) => page.getByRole("dialog", { name, exact: true });
  const home = () => focus("#main");
  await page.locator("[data-connected=yes]").waitFor();

  await key("search");
  await focus(".dsearch input");
  await page.keyboard.type("Observatoire");
  await page.locator("#ds-list [role=option]").first().waitFor();
  await press("Enter");
  await page.waitForURL(/\/t\/fil$/);
  await home();
  note("search-result");

  for (const [name, title] of [
    ["Reprendre une lecture", "Reprendre une lecture"],
    ["Vues filtrées", "Vues de recherche"],
  ] as const) {
    await key("search");
    await focus(".dsearch input");
    const opener = button(name);
    await tab(opener);
    await press("Enter");
    const popup = panel(title);
    await popup.waitFor();
    await focus(".sheet,.sheet *");
    await press("Shift+Tab");
    await focus(".sheet *");
    await press("Tab");
    await focus(".sheet *");
    await press("Escape");
    await popup.waitFor({ state: "hidden" });
    await focus(".search-tools button");
    if (!(await opener.evaluate((el) => el === document.activeElement)))
      throw Error("Wrong focus after " + title);
    await press("Escape");
    await home();
    note(name);
  }
  await key("compose");
  await focus("#bottom textarea");
  await page.keyboard.type("Brouillon clavier");
  await key("projects");
  await focus("#bottom textarea");
  if (!page.url().endsWith("/t/fil")) throw Error("A shortcut interrupted editing");
  await press("Tab");
  note("protected-draft");

  await key("projects");
  await page.waitForURL(/\/projets$/);
  await home();
  await tab(page.locator("button.pjc").filter({ hasText: "Atelier" }).first());
  await press("Enter");
  await page.waitForURL(/\/p\//);
  await home();
  note("project");

  await key("planner");
  await home();
  await tab(page.locator(".pnhero.h1"));
  await press("Enter");
  await tab(page.locator(".pnwk [aria-checked=true]"));
  await press("Home");
  await focus(".pnwk button:first-child");
  await press("End");
  await focus(".pnwk button:last-child");
  await press("ArrowRight");
  await focus(".pnwk button:first-child[aria-checked=true]");
  note("agenda");

  await key("planner");
  await page.waitForURL(/\/planner$/);
  await home();
  await tab(button("Planifier une tâche"));
  await press("Enter");
  await tab(page.getByLabel("Ce qu'il faut faire", { exact: true }));
  await page.keyboard.type("Test du formulaire");
  await press("Escape");
  await focus("button.pnplus");
  note("plan-cancel");

  await key("decisions");
  await panel("Centre de décisions").waitFor();
  await tab(button(/^Historique/));
  await press("Enter");
  await page.locator(".sheet [aria-pressed=true]").filter({ hasText: "Historique" }).waitFor();
  await press("Escape");
  await focus("button.pnplus");
  note("decision-history");

  await key("bots");
  await tab(button("Réglages de Hermes"));
  await press("Enter");
  await page.waitForURL(/\/reglages\/hermes/);
  await focus("#ssub h1");
  await press("Escape");
  if (
    (await page.locator("#sroot:not([inert])").count()) &&
    (await page.evaluate(() => innerWidth < 900))
  )
    await press("Escape");
  await page.waitForURL(/\/bots/);
  await home();
  note("bot-settings");

  await key("settings");
  const search = page.getByRole("searchbox", { name: "Rechercher un réglage" });
  await tab(search);
  await page.keyboard.type("Apparence");
  await press("Enter");
  await page.waitForURL(/\/reglages\/appearance/);
  await focus("#ssub h1");
  await tab(page.getByLabel("Taille du texte", { exact: true }));
  await press("End");
  await tab(button("Appliquer l’affichage"));
  await press("Enter");
  await page.locator("html[data-reading='150']").waitFor();
  await focus(".display-status");
  const restore = button("Rétablir l’affichage précédent");
  await tab(restore, true);
  const control = await restore.elementHandle();
  await press("Enter");
  await page.locator("html[data-reading='100']").waitFor();
  await focus(".display-status");
  if (!(await control.evaluate((el) => el.isConnected && el.matches("button:disabled"))))
    throw Error("The control must remain in the accessibility tree after undo");
  await control.dispose();
  note("recover-display");
  return completed;
}
