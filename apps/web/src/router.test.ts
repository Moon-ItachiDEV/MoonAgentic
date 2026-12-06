import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Route } from "./router.ts";

const entries: { state: unknown; path: string }[] = [{ state: null, path: "/" }];
let at = 0;
const back = vi.fn(() => void (at = Math.max(0, at - 1)));
let r: typeof import("./router.ts");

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
    pushState: (state: unknown, _t: string, path: string) => {
      entries.splice(at + 1, entries.length, { state, path });
      at += 1;
    },
    replaceState: (state: unknown, _t: string, path: string) =>
      void (entries[at] = { state, path }),
    back,
  });
  r = await import("./router.ts");
});
afterAll(() => vi.unstubAllGlobals());

describe("the bots' addresses", () => {
  it("maps bot routes, preserves from-state, handles navigateBack, and rejects invalid paths", () => {
    const cases: [Route, string][] = [
      [{ name: "bots" }, "/bots"],
      [{ name: "bots", hidden: true }, "/bots/masquees"],
      [{ name: "bot", botId: "nova" }, "/b/nova"],
      [{ name: "bot", botId: "nova", page: "profile" }, "/b/nova/profil"],
      [{ name: "bot", botId: "nova", page: "routines" }, "/b/nova/routines"],
      [{ name: "bot", botId: "nova", page: "routine", routineId: "a b" }, "/b/nova/routines/a%20b"],
      // The Planner: its home page, and the agenda the phone shows as a page of its own.
      [{ name: "planner" }, "/planner"],
      [{ name: "planner", view: "agenda" }, "/planner/agenda"],
    ];
    for (const [route, path] of cases) {
      expect([r.pathOf(route), r.routeOfPath(path)]).toEqual([path, route]);
    }

    expect(r.routeOfPath("/b/nova", "hidden")).toEqual({
      name: "bot",
      botId: "nova",
      from: "hidden",
    });
    r.navigate({ name: "bot", botId: "nova", from: "bot:hermes" });
    expect(entries[at]).toEqual({ path: "/b/nova", state: { prev: "/", from: "bot:hermes" } });

    r.navigate({ name: "bots" });
    r.navigate({ name: "bot", botId: "nova" });
    r.navigateBack({ name: "bots" });
    expect([back.mock.calls.length, entries[at]!.path]).toEqual([1, "/bots"]);

    entries.splice(0, entries.length, { state: null, path: "/b/nova/profil" });
    at = 0;
    r.navigateBack({ name: "bot", botId: "nova" });
    expect(back).toHaveBeenCalledTimes(1);
    expect(entries).toEqual([{ state: {}, path: "/b/nova" }]);

    expect([r.routeOfPath("/b/nova/profil/x"), r.routeOfPath("/b/%E0%A4%A")]).toEqual([
      { name: "home" },
      { name: "home" },
    ]);
  });
});

describe("the artifacts' addresses", () => {
  it("gives every project's artifacts their own page, apart from the general one", () => {
    const cases: [Route, string][] = [
      [{ name: "artifacts" }, "/artefacts"],
      [{ name: "artifacts", projectId: "p 1" }, "/p/p%201/artefacts"],
    ];
    for (const [route, path] of cases) {
      expect(r.pathOf(route)).toBe(path);
      expect(r.routeOfPath(path)).toEqual(route);
    }
    // A project's page itself is still its page.
    expect(r.routeOfPath("/p/p1")).toEqual({ name: "project", projectId: "p1" });
  });
});
