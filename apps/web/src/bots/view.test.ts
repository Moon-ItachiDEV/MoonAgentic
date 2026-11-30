import { describe, expect, it } from "vitest";
import { type BotView, chatFrom, direction, parentOf, routeOf, viewKey, viewOf } from "./view.ts";

const bots = [{ id: "hermes" }, { id: "nova" }, { id: "ombre", hidden: true as const }];

describe("the bots' pages and their addresses", () => {
  it("goes from a page to its address and back", () => {
    const views: BotView[] = [
      { v: "home" },
      { v: "hidden" },
      { v: "chat", botId: "nova" },
      { v: "chat", botId: "nova", from: "bot:hermes" },
      { v: "profile", botId: "nova", from: "hidden" },
      { v: "routines", botId: "nova" },
      { v: "routine", botId: "nova", routineId: "r1" },
    ];
    for (const view of views) expect(viewOf(routeOf(view))).toEqual(view);
  });

  it("shows no bots' page for another address", () => {
    expect(viewOf({ name: "home" })).toBeUndefined();
    expect(viewOf({ name: "thread", threadId: "t1" })).toBeUndefined();
  });

  it("draws a page once whatever it was opened from", () => {
    expect(viewKey({ v: "chat", botId: "nova", from: "hidden" })).toBe(
      viewKey({ v: "chat", botId: "nova" }),
    );
    expect(viewKey({ v: "routine", botId: "nova", routineId: "r1" })).not.toBe(
      viewKey({ v: "routine", botId: "nova", routineId: "r2" }),
    );
  });
});

describe("the way pages move", () => {
  it("slides a deeper page over, and a shallower one back", () => {
    expect(direction({ v: "home" }, { v: "chat", botId: "nova" })).toBe("fwd");
    expect(direction({ v: "chat", botId: "nova" }, { v: "profile", botId: "nova" })).toBe("fwd");
    expect(direction({ v: "routine", botId: "nova", routineId: "r" }, { v: "home" })).toBe("bck");
  });

  it("goes back to the conversation another was opened from", () => {
    const nova: BotView = { v: "chat", botId: "nova", from: "bot:hermes" };
    expect(direction({ v: "chat", botId: "hermes" }, nova)).toBe("fwd");
    expect(direction(nova, { v: "chat", botId: "hermes" })).toBe("bck");
  });
});

describe("« back »", () => {
  it("leads from a conversation to the bot's it was opened from, while that bot is there", () => {
    expect(parentOf({ v: "chat", botId: "nova", from: "bot:hermes" }, bots)).toEqual({
      v: "chat",
      botId: "hermes",
    });
    expect(parentOf({ v: "chat", botId: "nova", from: "bot:gone" }, bots)).toEqual({ v: "home" });
  });

  it("leads to the hidden ones while some remain, else to the list", () => {
    expect(parentOf({ v: "chat", botId: "ombre", from: "hidden" }, bots)).toEqual({
      v: "hidden",
    });
    expect(parentOf({ v: "chat", botId: "ombre", from: "hidden" }, [{ id: "ombre" }])).toEqual({
      v: "home",
    });
  });

  it("goes up a bot's pages one by one, keeping where its conversation was opened from", () => {
    const from = { from: "hidden" };
    expect(parentOf({ v: "routine", botId: "ombre", routineId: "r", ...from }, bots)).toEqual({
      v: "routines",
      botId: "ombre",
      ...from,
    });
    expect(parentOf({ v: "routines", botId: "ombre", ...from }, bots)).toEqual({
      v: "profile",
      botId: "ombre",
      ...from,
    });
    expect(parentOf({ v: "profile", botId: "ombre", ...from }, bots)).toEqual({
      v: "chat",
      botId: "ombre",
      ...from,
    });
    expect(parentOf({ v: "hidden" }, bots)).toEqual({ v: "home" });
  });
});

describe("a conversation opened from a page", () => {
  it("remembers the hidden ones, or the other bot's conversation", () => {
    expect(chatFrom({ v: "hidden" }, "ombre")).toEqual({
      v: "chat",
      botId: "ombre",
      from: "hidden",
    });
    expect(chatFrom({ v: "chat", botId: "hermes" }, "nova")).toEqual({
      v: "chat",
      botId: "nova",
      from: "bot:hermes",
    });
    expect(chatFrom({ v: "home" }, "nova")).toEqual({ v: "chat", botId: "nova" });
  });

  it("keeps, from the bot's own pages, where its conversation was opened from", () => {
    expect(chatFrom({ v: "profile", botId: "nova", from: "bot:hermes" }, "nova")).toEqual({
      v: "chat",
      botId: "nova",
      from: "bot:hermes",
    });
    expect(chatFrom({ v: "profile", botId: "atlas", from: "hidden" }, "nova")).toEqual({
      v: "chat",
      botId: "nova",
    });
  });
});
