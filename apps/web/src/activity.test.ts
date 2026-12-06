import type { Item } from "@moonagentic/protocol";
import { Marked } from "marked";
import { describe, expect, it } from "vitest";
import * as A from "./activity.ts";
import { localFiles, markedRef } from "./local-files.ts";
import { makeAgentItem, makeUserItem } from "./test-helpers.ts";

const u = (id: string) => makeUserItem(id, id, 0);
const a = (id: string) => makeAgentItem(id, id, 0);
const th = (id: string): Item => ({ id, kind: "thought", text: id, at: 0 });
const tl = (
  id: string,
  title = id,
  toolKind = "read",
  status: "completed" | "failed" | "in_progress" = "completed",
  q = false,
): Item => ({
  id,
  kind: "tool",
  title,
  toolKind,
  status,
  content: [],
  ...(q ? { questions: [{ question: "?", options: ["a"] }] } : {}),
  at: 0,
});
const pm = (id: string, outcome: string | null, title = id): Item => ({
  id,
  kind: "permission",
  title,
  options: [],
  outcome,
  at: 0,
});
const det = (key: string, ...indices: number[]) => ({ kind: "detail", key, indices });
const row = (index: number) => ({ kind: "item", index });

describe("activity feed, labels, glyphs, and generated images", () => {
  it("folds turn details, keeps waiting prompts visible, and filters plan/internal tools", () => {
    const turn = [u("ask"), th("t1"), tl("r"), a("on"), tl("e"), pm("ok", "allow"), a("ans")];
    expect(A.activityFeed(turn)).toEqual([row(0), det("t1", 1, 2, 3, 4, 5), row(6)]);
    const q = tl("q", "q", "read", "completed", true);
    const split = [u("a"), tl("r1"), pm("ok?", null), q, u("b"), tl("r2")];
    expect(A.activityFeed(split)).toEqual([
      row(0),
      det("r1", 1),
      row(2),
      row(3),
      row(4),
      det("r2", 5),
    ]);

    for (const [p1, p2] of [
      ["Run exit_plan_mode", "Run enter_plan_mode"],
      ["Run mcp_moonagentic_update_plan", "mcp__moonagentic__update_plan"],
    ]) {
      const items = [u("a"), tl("p1", p1!, "other"), tl("r"), tl("p2", p2!, "other"), a("done")];
      expect(A.shownElsewhere(items[1])).toBe(true);
      expect(A.activityFeed(items)).toEqual([row(0), det("r", 2), row(4)]);
    }
    expect(A.shownElsewhere(tl("x", "update_plan", "other"))).toBe(false);
  });

  it("maps items to labels, glyphs, step counts, web/code searches, test runners, and safe emoji truncation", () => {
    const file = "File /C:/Users/a/code/MoonAgentic/apps/server/src/session.ts";
    const pairs: [Item | undefined, string | null, string][] = [
      [tl("x", file), "Lit session.ts…", "lit"],
      [tl("x", "Edit `src/App.tsx`", "edit"), "Modifie App.tsx…", "modifie"],
      [tl("x", "pnpm test", "execute"), "Lance les tests…", "tests"],
      [tl("x", "git status", "execute"), "Lance une commande…", "commande"],
      [tl("x", "grep foo", "search"), "Cherche dans le code…", "cherche"],
      [th("t"), "Réfléchit…", "pense"],
      [a("a"), "Écrit…", "ecrit"],
      [undefined, "Travaille…", "demarre"],
      [u("u"), null, "demarre"],
      [tl("m", "m", "move"), null, "modifie"],
      [tl("f", "f", "fetch"), null, "web"],
      [tl("o", "o", "other"), null, "travaille"],
      [tl("x", "pnpm lint", "execute"), null, "commande"],
      [tl("x", "pnpm build", "execute"), null, "commande"],
      [pm("p", null), null, "attend"],
      [pm("p", "allow_once"), null, "travaille"],
      [tl("q", "q", "read", "completed", true), null, "attend"],
    ];
    for (const [item, label, glyph] of pairs) {
      if (label) expect(A.activityLabel(item)).toBe(label);
      expect(A.activityGlyph(item)).toBe(glyph);
    }

    const web =
      "search_web|google_search|Run google_search|Recherche sur le web|Recherche web : nouveautés IA|" +
      "WebSearch|Search web: nouveautés IA décembre|Searching the web|Google Search|https://example.com";
    for (const title of web.split("|")) {
      const t = tl("x", title, "search");
      expect([A.activityLabel(t), A.activityGlyph(t)]).toEqual(["Cherche sur le web…", "web"]);
    }
    for (const title of ["grep web apps/web/src", "grep google src/", "rg internet apps/"]) {
      expect(A.activityLabel(tl("x", title, "search"))).toBe("Cherche dans le code…");
    }
    for (const title of ["pnpm test", "npx vitest run", "pytest -q", "jest --ci", "cargo test"]) {
      const t = tl("x", title, "execute");
      expect([A.activityGlyph(t), A.activityLabel(t)]).toEqual(["tests", "Lance les tests…"]);
    }
    const items = [tl("a"), th("t"), tl("b", "b", "read", "failed")];
    expect(A.activitySteps(items, [0, 1, 2])).toEqual({ steps: 2, failed: 1 });

    const cut = A.activityLabel(pm("i", null, `${"a".repeat(58)}😀 suite du titre`));
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    expect([lone.test(cut), cut.endsWith("…")]).toEqual([false, true]);
  });

  it("detects image generation tools, tracks in-progress state, and surfaces unshown generated images", () => {
    for (const t of ["generate_image", "Generate Image", "Générer une image", "image_gen"]) {
      expect(A.isImageGeneration(tl("i", t)), t).toBe(true);
    }
    for (const t of ["Lire images/plan.png", "view_file image.png", "`pnpm test`"]) {
      expect(A.isImageGeneration(tl("i", t)), t).toBe(false);
    }
    const running = tl("i", "generate_image", "read", "in_progress");
    const done = tl("i", "generate_image");
    expect(A.activityLabel(running)).toBe("Crée l'image…");
    expect(A.imageInProgress([th("t"), running], [0, 1])).toBe(running);
    expect(A.imageInProgress([running, done], [0, 1])).toBeUndefined();

    const saved = "C:\\Users\\BreezyHomeCinéma\\.codex\\generated_images\\019a\\ig_1.png";
    const made = (status: "completed" | "in_progress") =>
      ({ ...tl("i", "Image generation", "read", status), images: [saved] }) as Item;
    expect(
      A.unshownImages([u("u"), made("completed"), a("Voici Naruto sur les toits.")], [1]),
    ).toEqual([saved]);
    expect(A.unshownImages([u("u"), made("in_progress")], [1])).toEqual([]);
    expect(A.unshownImages([u("u"), made("completed"), a(`![a](${saved})`)], [1])).toEqual([]);
    expect(
      A.unshownImages([u("u"), made("completed"), a("Voici."), u("v"), a(saved)], [1]),
    ).toEqual([saved]);
    const html = new Marked(localFiles).parse(A.imagesMarkdown([saved]), { async: false });
    expect(markedRef(/<img src="([^"]+)"/.exec(html)![1]!.replace(/&amp;/g, "&"))).toBe(saved);
  });
});
