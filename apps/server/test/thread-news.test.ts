import { describe, expect, it } from "vitest";
import { historyBefore } from "../src/history.ts";
import {
  clipSaid,
  MAX_WAKES,
  type News,
  NEWS_HEAD,
  newsLine,
  ThreadNews,
} from "../src/thread-news.ts";

const news = (threadId: string, line = `${threadId} a fini.`, still = () => true): News => ({
  threadId,
  line,
  still,
});

describe("ThreadNews, newsLine, and clipSaid", () => {
  it("formats thread updates, clips long answers without splitting surrogate pairs, and labels history", () => {
    expect(
      newsLine({
        kind: "done",
        threadId: "t1",
        title: "Export [Safari]",
        said: "Fait.\nTout passe.",
      }),
    ).toBe("[Export Safari](fil:t1) a fini son tour.\nSes derniers mots :\n> Fait.\n> Tout passe.");
    expect(newsLine({ kind: "failed", threadId: "t2", title: "Audit", error: "Quota fini." })).toBe(
      "[Audit](fil:t2) s'est arrêté sur une erreur : Quota fini.",
    );
    const question = { question: "Quelle couleur ?", options: ["Bleu", "Vert"] };
    expect(
      newsLine({ kind: "waiting", threadId: "t3", title: "Logo", questions: [question] }),
    ).toBe(
      "[Logo](fil:t3) attend, son tour retenu, une réponse à sa question : « Quelle couleur ? » (Bleu / Vert).",
    );
    expect(
      newsLine({
        kind: "done",
        threadId: "t4",
        title: "Logo",
        said: "Je demande.",
        questions: [question],
      }),
    ).toContain("Il pose une question à choix : « Quelle couleur ? » (Bleu / Vert).");

    const clipped = clipSaid(
      `Résultat d'abord. ${"détail ".repeat(400)}Question : faut-il garder le test ?`,
    );
    expect(clipped.length).toBeLessThan(1_500);
    expect(clipped.startsWith("Résultat d'abord.")).toBe(true);
    expect(clipped).toContain("[…]");
    expect(clipped.endsWith("faut-il garder le test ?")).toBe(true);
    expect(clipSaid("  court  ")).toBe("court");
    expect(clipSaid(`a${"🌙".repeat(1_000)}b`)).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );

    const history = historyBefore(
      [
        { id: "u1", kind: "user", text: "Audite le projet", at: 1 },
        { id: "u2", kind: "user", text: `${NEWS_HEAD}\n\nx a fini.`, from: "threads", at: 2 },
        { id: "u3", kind: "user", text: "Et maintenant ?", at: 3 },
      ],
      "u3",
      (id) => id,
    )!;
    expect(history).toContain("Utilisateur : Audite le projet");
    expect(history).toContain(`MoonAgentic : ${NEWS_HEAD}`);
    expect(history).not.toContain(`Utilisateur : ${NEWS_HEAD}`);
  });

  it("coalesces per-thread news, drops stale entries, and caps consecutive wakes until user writes", () => {
    const told = new ThreadNews();
    told.add(news("a", "a attend."));
    told.add(news("a", "a a fini."));
    told.add(news("b"));
    told.add(news("other"));
    const mine = (n: News) => n.threadId !== "other";
    expect(told.take("c", mine)).toEqual({
      text: [NEWS_HEAD, "a a fini.", "b a fini."].join("\n\n"),
      last: false,
    });
    expect(told.take("c", mine)).toBeUndefined();
    expect(told.take("c2", (n) => n.threadId === "other")?.text).toContain("other a fini.");

    const stale = new ThreadNews();
    stale.add(news("a", "a a fini.", () => false));
    expect(stale.take("c", () => true)).toBeUndefined();
    stale.add(news("b"));
    expect(stale.take("c", () => true)?.text).not.toContain("a a fini.");

    const capped = new ThreadNews();
    const wakes = [];
    for (let i = 0; i < MAX_WAKES + 2; i++) {
      capped.add(news(`t${i}`));
      wakes.push(capped.take("c", () => true));
    }
    expect(wakes.filter(Boolean)).toHaveLength(MAX_WAKES);
    expect(wakes[MAX_WAKES - 1]?.last).toBe(true);
    expect(wakes.slice(0, MAX_WAKES - 1).every((w) => w && !w.last)).toBe(true);
    capped.userWrote("c");
    expect(capped.take("c", () => true)).toBeUndefined();
    capped.add(news("again"));
    expect(capped.take("c", () => true)?.text).toContain("again a fini.");
  });
});
