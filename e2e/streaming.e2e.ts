// A long answer written fast, in the built app against a real server: the page keeps up.
import path from "node:path";
import type { Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type E2eEnv, startE2e, writeFiles } from "./harness.ts";
import * as ui from "./ui.ts";

const { addProject, byBtn, gone, pickAgent, poll, ready, say, withPage } = ui;
let env: E2eEnv;
beforeAll(async () => {
  env = await startE2e({
    prefix: "moonagentic-flux-e2e-",
    env: { MOONAGENTIC_DEMO_DELAY_MS: "2" },
  });
});
afterAll(() => env?.stop());

const WORDS = "Une phrase de plus pour que la réponse dure, avec du **gras** et du `code`. "
  .repeat(16)
  .trim();
const OWN_HTML = [
  `Avant. ${WORDS}`,
  "- un point\n- un autre",
  "<title>Un titre de page</title>",
  `Entre les deux. ${WORDS}`,
  "<details>\n<summary>Voir le détail</summary>",
  "Dedans, avec du **gras**.",
  "</details>",
  `Un <b>gras jamais fermé. ${WORDS}`,
  "| a | b |\n| - | - |\n| 1 | 2 |",
  `Fin de la réponse. ${WORDS}`,
].join("\n\n");

const withThread = (name: string, fn: (page: Page) => Promise<void>, slowdown = 1) =>
  withPage(env, { raw: true }, async (page, _err, context) => {
    const project = path.join(env.dir, name.replaceAll(" ", "-"));
    writeFiles(project, { "README.md": "# Démo\n" });
    const devtools = await context.newCDPSession(page);
    await devtools.send("Emulation.setCPUThrottlingRate", { rate: slowdown });
    await page.goto(env.url);
    await addProject(page, project);
    await ready(page);
    await pickAgent(page);
    await fn(page);
  });
const fromEnd = (view: Locator) =>
  view.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
const waitFlux = async (page: Page, h2s = 12) => {
  await poll(() => page.locator(".md h2").count(), { timeout: 30_000 }).toBe(h2s);
  await gone(page.locator(".working"), 30_000);
};

describe("streaming", () => {
  // On a slow device a lot is written between two looks at the page: it still follows.
  it.each([
    ["on a fast device", 1],
    ["on a slow device", 8],
  ])(
    "draws a fast answer a few times a second, follows it down, and ends on all of it, %s",
    (name, slowdown) =>
      withThread(
        name,
        async (page) => {
          // Counts each time the answer's Markdown is put on the page again, and when.
          await page.evaluate(() => {
            const seen = { draws: 0, grown: 0, first: 0, last: 0, awayFromEnd: 0 };
            (window as unknown as { seen: typeof seen }).seen = seen;
            new MutationObserver((changes) => {
              if (
                !changes.some(
                  (c) => c.type === "childList" && (c.target as Element).classList?.contains("md"),
                )
              )
                return;
              seen.draws += 1;
              seen.first ||= performance.now();
              seen.last = performance.now();
            }).observe(document.body, { subtree: true, childList: true });
            // Whenever the answer grows, the page follows before it is painted. Looked at right
            // after the app's own watch of that growth, which is set first and so runs first:
            // looked at any later, a piece drawn meanwhile would be read before it is followed.
            const watchGrowth = () => {
              const [view, feed] = [
                document.querySelector(".view"),
                document.querySelector(".feed"),
              ];
              if (!view || !feed) return requestAnimationFrame(watchGrowth);
              // The app sets its watch once the thread is on the page: ours a moment after.
              setTimeout(() => {
                new ResizeObserver(() => {
                  seen.grown += 1;
                  if (view.scrollHeight - view.scrollTop - view.clientHeight > 4)
                    seen.awayFromEnd += 1;
                }).observe(feed);
              }, 50);
            };
            watchGrowth();
          });
          await say(page, "/flux");
          // The turn is over: the composer offers to send again, not to stop.
          await poll(() => page.locator(".md h2").count(), { timeout: 30_000 }).toBe(12);
          await poll(() => page.locator(".md pre").count()).toBe(12);
          await gone(page.locator(".working"), 30_000);
          type Stats = {
            draws: number;
            grown: number;
            first: number;
            last: number;
            awayFromEnd: number;
          };
          const seen = await page.evaluate(() => (window as unknown as { seen: Stats }).seen);
          const seconds = (seen.last - seen.first) / 1000;
          // Nearly nine hundred words came, one at a time: the Markdown was worked out about ten
          // times a second, not once per word, and still while the answer was being written.
          expect(seen.draws).toBeGreaterThan(3);
          expect(seen.draws).toBeLessThanOrEqual(Math.ceil(seconds * 10) + 4);
          // The reader stayed at the end of the answer all along, and is there now.
          expect(seen.grown).toBeGreaterThan(3);
          expect(seen.awayFromEnd).toBe(0);
          expect(await fromEnd(page.locator(".view"))).toBeLessThanOrEqual(4);
          // All of it is there, to its last line.
          expect(await page.locator(".md").last().textContent()).toMatch(/return 42;\s*}\s*$/);
        },
        slowdown,
      ),
  );

  it("puts only the end of the answer on the page again: what was read stays as it is", () =>
    withThread("what was read stays", async (page) => {
      // Counts what each look at the answer puts on the page. Once a few parts are written,
      // the first is read: its title is remembered, and the text under it selected.
      await page.evaluate(() => {
        const seen = { draws: 0, added: 0, title: null as Element | null, selected: "" };
        (window as unknown as { seen: typeof seen }).seen = seen;
        new MutationObserver((changes) => {
          const drawn = changes.filter(
            (c) => c.type === "childList" && (c.target as Element).classList?.contains("md"),
          );
          if (!drawn.length) return;
          seen.draws += 1;
          for (const change of drawn) seen.added += change.addedNodes.length;
          const titles = document.querySelectorAll(".md h2");
          if (seen.title || titles.length < 3) return;
          seen.title = titles[0]!;
          getSelection()!.selectAllChildren(document.querySelector(".md p")!);
          seen.selected = getSelection()!.toString();
        }).observe(document.body, { subtree: true, childList: true });
      });
      await say(page, "/flux");
      await waitFlux(page);
      type Seen = { draws: number; added: number; title: Element | null; selected: string };
      const seen = await page.evaluate(() => {
        const { draws, added, title, selected } = (window as unknown as { seen: Seen }).seen;
        return {
          draws,
          added,
          selected,
          nodes: document.querySelector(".md")!.childNodes.length,
          sameTitle: title !== null && title === document.querySelector(".md h2"),
          stillSelected: getSelection()!.toString(),
        };
      });
      expect(seen.draws).toBeGreaterThan(3);
      // The title read is the one on the page, not another like it put in its place, and the
      // text selected under it is selected still: nothing took it off the page.
      expect(seen.sameTitle).toBe(true);
      expect(seen.selected).toContain("Voici une explication");
      expect(seen.stillSelected).toBe(seen.selected);
      // Each look put on the page what came since the last one, and the block it ended on
      // again. Had each put the whole answer, half of its nodes would have come every time.
      expect(seen.nodes).toBeGreaterThan(100);
      expect(seen.added).toBeLessThanOrEqual(seen.nodes + 4 * seen.draws + 10);
      // Written piece by piece, it is the page an answer read whole gives.
      const written = await page.locator(".md").innerHTML();
      await page.reload();
      await poll(() => page.locator(".md h2").count(), { timeout: 30_000 }).toBe(12);
      expect(await page.locator(".md").innerHTML()).toBe(written);
    }));

  it("leaves the reader where they went up to, while the answer goes on", () =>
    withThread("reader goes up", async (page) => {
      await say(page, "/flux");
      const view = page.locator(".view");
      // Enough is written to go up in.
      await poll(() => page.locator(".md h2").count(), { timeout: 30_000 }).toBeGreaterThan(4);
      await view.hover();
      await page.mouse.wheel(0, -600);
      let prev = -1;
      await poll(async () => {
        const cur = await view.evaluate((el) => el.scrollTop);
        const settled = cur === prev && (await fromEnd(view)) > 300;
        prev = cur;
        return settled;
      }).toBe(true);
      const at = await view.evaluate((el) => el.scrollTop);
      await gone(page.locator(".working"), 30_000);
      expect(await view.evaluate((el) => el.scrollTop)).toBe(at);
      // Back at the end, the next answer is followed again.
      await view.evaluate(
        (el) =>
          new Promise<void>((resolve) => {
            if (el.scrollHeight - el.scrollTop - el.clientHeight <= 4) return resolve();
            el.addEventListener("scroll", () => requestAnimationFrame(() => resolve()), {
              once: true,
            });
            el.scrollTo(0, el.scrollHeight);
          }),
      );
      await poll(() => fromEnd(view)).toBeLessThanOrEqual(4);
      await say(page, "/flux");
      await waitFlux(page, 24);
      expect(await fromEnd(view)).toBeLessThanOrEqual(4);
    }));

  // Kept last: until it is refused, the request the demo agent ends on is shown above the
  // composer of every thread, those of the other tests too.
  it("draws HTML of the answer's own, written piece by piece, as it reads whole", () =>
    withThread("html of its own", async (page) => {
      const answer = page.locator(".md", { hasText: "Tu m'as demandé" });
      const refuse = byBtn(page.locator(".dc"), /Refuser/);
      // Counts the looks at the answer once its HTML is there. At the second, the paragraph
      // before the HTML is remembered: what is before it stays as it is, as in any answer.
      await page.evaluate(() => {
        const seen = { withHtml: 0, before: null as Element | null };
        (window as unknown as { seen: typeof seen }).seen = seen;
        new MutationObserver((changes) => {
          if (
            !changes.some(
              (c) => c.type === "childList" && (c.target as Element).classList?.contains("md"),
            ) ||
            !document.querySelector(".md details")
          )
            return;
          seen.withHtml += 1;
          if (seen.withHtml === 2) seen.before = document.querySelector(".md:has(details) p");
        }).observe(document.body, { subtree: true, childList: true });
      });
      // The demo agent repeats what it is told, then asks before it changes a file: its answer
      // is all there, with the request.
      await say(page, OWN_HTML);
      await refuse.waitFor();
      const whole = () => poll(() => answer.textContent(), { timeout: 30_000 });
      await whole().toMatch(/» \(modèle [^)]+\)\.\s*$/);
      const written = await answer.innerHTML();
      const seen = await page.evaluate(() => {
        const { withHtml, before } = (
          window as unknown as { seen: { withHtml: number; before: Element | null } }
        ).seen;
        return {
          withHtml,
          sameBefore: before !== null && before === document.querySelector(".md:has(details) p"),
        };
      });
      // Its HTML came while it was written, and was put on the page again with what followed
      // it. What was before it is what was first put there: the page was not drawn anew since.
      expect(seen.withHtml).toBeGreaterThan(2);
      expect(seen.sameBefore).toBe(true);
      // The fold holds what was written in it, three blocks apart.
      expect(await answer.locator("details").count()).toBe(1);
      expect(await answer.locator("details strong").textContent()).toBe("gras");
      // The tag never closed reaches the end of the answer, as on a page read from its start.
      expect(await answer.locator("b", { hasText: "Fin de la réponse." }).count()).toBeGreaterThan(
        0,
      );
      // Written piece by piece, it is the page an answer read whole gives, to the last node.
      await page.reload();
      await refuse.waitFor();
      await whole().toMatch(/» \(modèle [^)]+\)\.\s*$/);
      expect(await answer.innerHTML()).toBe(written);
      await refuse.click();
      await page.getByText("D'accord, je ne touche à rien.").waitFor();
    }));

  it("highlights the word or two an agent marks, in the colour of its level", () =>
    withThread("highlighter", async (page) => {
      const answer = page.locator(".md", { hasText: "Tu m'as demandé" });
      const refuse = byBtn(page.locator(".dc"), /Refuser/);
      await say(
        page,
        "Elle ==!!efface la connexion== GitHub, le test ==!échoue parfois==, la PR est " +
          "==+prête à fusionner== et il reste ==38 %==. Si a == b == c, rien. " +
          '<mark data-hl="crit" class="dc" onclick="alert(1)">à la main</mark> ' +
          '<span data-hl="crit">pas un surlignage</span>',
      );
      await refuse.waitFor();
      await poll(() => answer.locator("mark").count(), { timeout: 30_000 }).toBe(5);
      const marks = await answer.locator("mark").evaluateAll((all) =>
        all.map((m) => ({
          text: m.textContent,
          cls: m.className,
          attrs: m.getAttributeNames().sort(),
          wraps: getComputedStyle(m).whiteSpace,
          drawn: getComputedStyle(m).backgroundImage !== "none",
        })),
      );
      // Each level keeps its words and takes its class; the answer's own « mark » is one too,
      // with nothing of what it wrote on it but its words.
      expect(marks.map((m) => [m.text, m.cls])).toEqual([
        ["efface la connexion", "hl hl-crit hl-short"],
        ["échoue parfois", "hl hl-warn hl-short"],
        ["prête à fusionner", "hl hl-ok hl-short"],
        ["38 %", "hl hl-info hl-short"],
        ["à la main", "hl hl-crit hl-short"],
      ]);
      expect(marks.every((m) => m.attrs.join() === "class")).toBe(true);
      // A word or two stays on one line, drawn as a stroke behind it.
      expect(marks.every((m) => m.wraps === "nowrap" && m.drawn)).toBe(true);
      // A comparison is left as it is written; a level on anything else is dropped.
      expect(await answer.textContent()).toContain("Si a == b == c, rien.");
      expect(await answer.locator("[data-hl]").count()).toBe(0);
      await refuse.click();
      await page.getByText("D'accord, je ne touche à rien.").waitFor();
    }));
});
