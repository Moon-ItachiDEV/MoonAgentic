import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Route } from "./router.ts";

/** The browser's history, as the router uses it: entries, and the one shown. */
const entries: { state: unknown; path: string }[] = [{ state: null, path: "/" }];
let at = 0;
const back = vi.fn(() => {
  at = Math.max(0, at - 1);
});
let router: typeof import("./router.ts");

beforeAll(async () => {
  vi.stubGlobal("window", { addEventListener: () => undefined });
  vi.stubGlobal("location", {
    get pathname() {
      return entries[at]!.path;
    },
  });
  vi.stubGlobal("history", {
    get state() {
      return entries[at]!.state;
    },
    get length() {
      return entries.length;
    },
    pushState(state: unknown, _title: string, path: string) {
      entries.splice(at + 1, entries.length, { state, path });
      at += 1;
    },
    replaceState(state: unknown, _title: string, path: string) {
      entries[at] = { state, path };
    },
    back,
  });
  router = await import("./router.ts");
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("the bots' addresses", () => {
  it("names each page of the bots", () => {
    const cases: [Route, string][] = [
      [{ name: "bots" }, "/bots"],
      [{ name: "bots", hidden: true }, "/bots/masquees"],
      [{ name: "bot", botId: "nova" }, "/b/nova"],
      [{ name: "bot", botId: "nova", page: "profile" }, "/b/nova/profil"],
      [{ name: "bot", botId: "nova", page: "routines" }, "/b/nova/routines"],
      [{ name: "bot", botId: "nova", page: "routine", routineId: "a b" }, "/b/nova/routines/a%20b"],
    ];
    for (const [route, path] of cases) {
      expect(router.pathOf(route)).toBe(path);
      expect(router.routeOfPath(path)).toEqual(route);
    }
  });

  it("keeps where a conversation was opened from with its entry, not in its address", () => {
    expect(router.routeOfPath("/b/nova", "hidden")).toEqual({
      name: "bot",
      botId: "nova",
      from: "hidden",
    });
    router.navigate({ name: "bot", botId: "nova", from: "bot:hermes" });
    expect(entries[at]).toEqual({ path: "/b/nova", state: { prev: "/", from: "bot:hermes" } });
  });

  it("goes back through the history to the page just before, else in place of this one", () => {
    router.navigate({ name: "bots" });
    router.navigate({ name: "bot", botId: "nova" });
    router.navigateBack({ name: "bots" });
    expect(back).toHaveBeenCalledTimes(1);
    expect(entries[at]!.path).toBe("/bots");
    // Opened straight on a bot's profile (a link, a notification): « back » takes its place,
    // and adds no entry.
    entries.splice(0, entries.length, { state: null, path: "/b/nova/profil" });
    at = 0;
    router.navigateBack({ name: "bot", botId: "nova" });
    expect(back).toHaveBeenCalledTimes(1);
    expect(entries).toEqual([{ state: {}, path: "/b/nova" }]);
  });

  it("is no bots' page for an address no bot can have", () => {
    expect(router.routeOfPath("/b/nova/profil/x")).toEqual({ name: "home" });
    expect(router.routeOfPath("/b/%E0%A4%A")).toEqual({ name: "home" });
  });
});
