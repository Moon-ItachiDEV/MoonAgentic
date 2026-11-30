// Which page of the bots is shown, and where « back » leads: worked out from the address alone.
import type { Bot } from "@moonagentic/protocol";
import type { Route } from "../router.ts";

/** A page of the bots: their list, the hidden ones, or a bot's conversation and its pages. */
export type BotView =
  | { v: "home" }
  | { v: "hidden" }
  | { v: "chat"; botId: string; from?: string }
  | { v: "profile"; botId: string; from?: string }
  | { v: "routines"; botId: string; from?: string }
  | { v: "routine"; botId: string; routineId: string; from?: string };

/** The bots' page an address shows, if it shows one. */
export function viewOf(route: Route): BotView | undefined {
  if (route.name === "bots") return route.hidden ? { v: "hidden" } : { v: "home" };
  if (route.name !== "bot") return undefined;
  const from = route.from ? { from: route.from } : {};
  if (route.page === "routine") {
    return route.routineId
      ? { v: "routine", botId: route.botId, routineId: route.routineId, ...from }
      : { v: "routines", botId: route.botId, ...from };
  }
  if (route.page === "profile") return { v: "profile", botId: route.botId, ...from };
  if (route.page === "routines") return { v: "routines", botId: route.botId, ...from };
  return { v: "chat", botId: route.botId, ...from };
}

/** The address of a page of the bots. */
export function routeOf(view: BotView): Route {
  if (view.v === "home") return { name: "bots" };
  if (view.v === "hidden") return { name: "bots", hidden: true };
  const from = view.from ? { from: view.from } : {};
  if (view.v === "chat") return { name: "bot", botId: view.botId, ...from };
  if (view.v === "routine") {
    return { name: "bot", botId: view.botId, page: "routine", routineId: view.routineId, ...from };
  }
  return { name: "bot", botId: view.botId, page: view.v, ...from };
}

/** Names a page: two views with the same key are the same page, drawn once. */
export const viewKey = (view: BotView): string =>
  view.v === "home" || view.v === "hidden"
    ? view.v
    : view.v === "routine"
      ? `routine:${view.botId}:${view.routineId}`
      : `${view.v}:${view.botId}`;

const DEPTH: Record<BotView["v"], number> = {
  home: 0,
  hidden: 1,
  chat: 2,
  profile: 3,
  routines: 4,
  routine: 5,
};

/**
 * Which way the pages move: the new one slides over the old (`fwd`), or the old one slides
 * away from over it (`bck`). From a bot's conversation to the one it was opened from is back.
 */
export function direction(prev: BotView, next: BotView): "fwd" | "bck" {
  if (prev.v === "chat" && next.v === "chat") {
    return prev.from === `bot:${next.botId}` ? "bck" : "fwd";
  }
  return DEPTH[next.v] >= DEPTH[prev.v] ? "fwd" : "bck";
}

/**
 * Where « back » leads: a conversation goes back to the bot's it was opened from, or to the
 * hidden ones while some remain, else to the list; a bot's pages go back one by one.
 */
export function parentOf(view: BotView, bots: readonly Pick<Bot, "id" | "hidden">[]): BotView {
  switch (view.v) {
    case "home":
    case "hidden":
      return { v: "home" };
    case "chat": {
      const other = view.from?.startsWith("bot:") ? view.from.slice(4) : undefined;
      if (other && other !== view.botId && bots.some((b) => b.id === other)) {
        return { v: "chat", botId: other };
      }
      if (view.from === "hidden" && bots.some((b) => b.hidden)) return { v: "hidden" };
      return { v: "home" };
    }
    case "profile":
      return { v: "chat", botId: view.botId, ...(view.from ? { from: view.from } : {}) };
    case "routines":
      return { v: "profile", botId: view.botId, ...(view.from ? { from: view.from } : {}) };
    case "routine":
      return { v: "routines", botId: view.botId, ...(view.from ? { from: view.from } : {}) };
  }
}

/** A bot's conversation, opened from a page: « back » there leads to that page. */
export function chatFrom(current: BotView, botId: string): BotView {
  const from =
    current.v === "hidden"
      ? "hidden"
      : current.v === "chat" && current.botId !== botId
        ? `bot:${current.botId}`
        : current.v !== "home" && "from" in current && current.botId === botId
          ? current.from
          : undefined;
  return { v: "chat", botId, ...(from ? { from } : {}) };
}
