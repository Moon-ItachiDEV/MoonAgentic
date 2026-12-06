import { describe, expect, it } from "vitest";
import { type BotView, chatFrom, direction, parentOf, routeOf, viewKey, viewOf } from "./view.ts";

const bots = [{ id: "hermes" }, { id: "nova" }, { id: "ombre", hidden: true as const }];
const chat = (botId: string, from?: string): BotView => ({
  v: "chat",
  botId,
  ...(from ? { from } : {}),
});

describe("bots views, routes, transitions, and back navigation", () => {
  it("round-trips routes, computes viewKey and direction, and navigates parentOf/chatFrom", () => {
    const views: BotView[] = [
      { v: "home" },
      { v: "hidden" },
      chat("nova"),
      chat("nova", "bot:hermes"),
      { v: "profile", botId: "nova", from: "hidden" },
      { v: "routines", botId: "nova" },
      { v: "routine", botId: "nova", routineId: "r1" },
    ];
    for (const view of views) expect(viewOf(routeOf(view))).toEqual(view);
    expect([viewOf({ name: "home" }), viewOf({ name: "thread", threadId: "t1" })]).toEqual([
      undefined,
      undefined,
    ]);
    expect(viewKey(chat("nova", "hidden"))).toBe(viewKey(chat("nova")));
    expect(viewKey({ v: "routine", botId: "nova", routineId: "r1" })).not.toBe(
      viewKey({ v: "routine", botId: "nova", routineId: "r2" }),
    );

    const novaFromHermes = chat("nova", "bot:hermes");
    const dirs: [BotView, BotView, string][] = [
      [{ v: "home" }, chat("nova"), "fwd"],
      [chat("nova"), { v: "profile", botId: "nova" }, "fwd"],
      [{ v: "routine", botId: "nova", routineId: "r" }, { v: "home" }, "bck"],
      [chat("hermes"), novaFromHermes, "fwd"],
      [novaFromHermes, chat("hermes"), "bck"],
    ];
    for (const [from, to, exp] of dirs) expect(direction(from, to)).toBe(exp);

    const h = { from: "hidden" };
    const parents: [BotView, typeof bots | { id: string }[], BotView][] = [
      [novaFromHermes, bots, chat("hermes")],
      [chat("nova", "bot:gone"), bots, { v: "home" }],
      [chat("ombre", "hidden"), bots, { v: "hidden" }],
      [chat("ombre", "hidden"), [{ id: "ombre" }], { v: "home" }],
      [
        { v: "routine", botId: "ombre", routineId: "r", ...h },
        bots,
        { v: "routines", botId: "ombre", ...h },
      ],
      [{ v: "routines", botId: "ombre", ...h }, bots, { v: "profile", botId: "ombre", ...h }],
      [{ v: "profile", botId: "ombre", ...h }, bots, chat("ombre", "hidden")],
      [{ v: "hidden" }, bots, { v: "home" }],
    ];
    for (const [view, list, exp] of parents) expect(parentOf(view, list)).toEqual(exp);

    const opens: [BotView, string, BotView][] = [
      [{ v: "hidden" }, "ombre", chat("ombre", "hidden")],
      [chat("hermes"), "nova", novaFromHermes],
      [{ v: "home" }, "nova", chat("nova")],
      [{ v: "profile", botId: "nova", from: "bot:hermes" }, "nova", novaFromHermes],
      [{ v: "profile", botId: "atlas", from: "hidden" }, "nova", chat("nova")],
    ];
    for (const [view, id, exp] of opens) expect(chatFrom(view, id)).toEqual(exp);
  });
});
