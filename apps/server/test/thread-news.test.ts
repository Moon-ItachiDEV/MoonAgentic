import { describe, expect, it } from "vitest";
import {
  clipSaid,
  MAX_WAKES,
  NEWS_HEAD,
  newsLine,
  type News,
  ThreadNews,
} from "../src/thread-news.ts";
import { historyBefore } from "../src/history.ts";

const news = (threadId: string, line = `${threadId} a fini.`, still = () => true): News => ({
  threadId,
  line,
  still,
});

describe("what a coordinator hears of its threads", () => {
  it("names each thread as a link, with its last words, its error, or its question", () => {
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
  });

  it("keeps the start and the end of a long answer, where a question is", () => {
    const long = `Résultat d'abord. ${"détail ".repeat(400)}Question : faut-il garder le test ?`;
    const clipped = clipSaid(long);
    expect(clipped.length).toBeLessThan(1_500);
    expect(clipped.startsWith("Résultat d'abord.")).toBe(true);
    expect(clipped).toContain("[…]");
    expect(clipped.endsWith("faut-il garder le test ?")).toBe(true);
    expect(clipSaid("  court  ")).toBe("court");
    // A cut never splits an emoji in two.
    const emojis = clipSaid(`a${"🌙".repeat(1_000)}b`);
    expect(emojis).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  });

  it("tells all its news in one message, only the latest of each thread, never twice", () => {
    const told = new ThreadNews();
    told.add(news("a", "a attend."));
    told.add(news("a", "a a fini."));
    told.add(news("b"));
    told.add(news("other"));
    const mine = (n: News) => n.threadId !== "other";
    const wake = told.take("c", mine)!;
    expect(wake.text).toBe([NEWS_HEAD, "a a fini.", "b a fini."].join("\n\n"));
    expect(wake.last).toBe(false);
    expect(told.take("c", mine)).toBeUndefined();
    // Another coordinator's news stays for it.
    expect(told.take("c2", (n) => n.threadId === "other")?.text).toContain("other a fini.");
  });

  it("drops news no longer true, and wakes no one for it", () => {
    const told = new ThreadNews();
    told.add(news("a", "a a fini.", () => false));
    expect(told.take("c", () => true)).toBeUndefined();
    told.add(news("b"));
    expect(told.take("c", () => true)?.text).not.toContain("a a fini.");
  });

  it("wakes a coordinator a few times only, until the user writes to it again", () => {
    const told = new ThreadNews();
    const wakes = [];
    for (let i = 0; i < MAX_WAKES + 2; i++) {
      told.add(news(`t${i}`));
      wakes.push(told.take("c", () => true));
    }
    expect(wakes.filter(Boolean)).toHaveLength(MAX_WAKES);
    expect(wakes[MAX_WAKES - 1]?.last).toBe(true);
    expect(wakes.slice(0, MAX_WAKES - 1).every((w) => w && !w.last)).toBe(true);
    // Past the limit, its news is dropped rather than told later.
    told.userWrote("c");
    expect(told.take("c", () => true)).toBeUndefined();
    told.add(news("again"));
    expect(told.take("c", () => true)?.text).toContain("again a fini.");
  });

  it("is told as MoonAgentic's words to an agent that takes the conversation over", () => {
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
});
