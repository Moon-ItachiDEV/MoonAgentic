import { describe, expect, it } from "vitest";
import {
  allowPermission,
  buildAppUrl,
  decideWindowOpen,
  DEFAULT_DESKTOP_PORT,
  isServerOrigin,
  parseDesktopPort,
  serverOriginOf,
  serverPortOf,
} from "../src/window-policy.ts";

describe("desktop window & port policies", () => {
  it("parses MOONAGENTIC_PORT including ephemeral 0 and rejects invalid values", () => {
    expect(parseDesktopPort(undefined)).toBe(DEFAULT_DESKTOP_PORT);
    expect(parseDesktopPort("")).toBe(DEFAULT_DESKTOP_PORT);
    expect(parseDesktopPort("0")).toBe(0);
    expect(parseDesktopPort("4747")).toBe(4747);
    expect(parseDesktopPort("65535")).toBe(65535);
    expect(parseDesktopPort("-1")).toBe(DEFAULT_DESKTOP_PORT);
    expect(parseDesktopPort("65536")).toBe(DEFAULT_DESKTOP_PORT);
    expect(parseDesktopPort("not-a-port")).toBe(DEFAULT_DESKTOP_PORT);
  });

  it("derives live server origin, tray port, and appUrl dynamically for MOONAGENTIC_PORT=0", () => {
    const starting = { kind: "starting" as const };
    const ready = { kind: "ready" as const, url: "http://127.0.0.1:54321/#token=old" };
    const restarting = { kind: "restarting" as const, reason: "boom" };

    expect(serverOriginOf(starting, 0)).toBeUndefined();
    expect(buildAppUrl({ state: starting, configuredPort: 0, token: "abc" })).toBeUndefined();
    expect(isServerOrigin("http://127.0.0.1:0/", serverOriginOf(starting, 0))).toBe(false);

    const origin = serverOriginOf(ready, 0);
    expect(origin).toBe("http://127.0.0.1:54321");
    expect(serverPortOf(ready, 0)).toBe(54321);
    expect(isServerOrigin("http://127.0.0.1:54321/p/abc", origin)).toBe(true);
    expect(isServerOrigin("http://127.0.0.1:4747/", origin)).toBe(false);
    expect(
      buildAppUrl({ state: ready, configuredPort: 0, token: "fresh", routePath: "/f/123" }),
    ).toBe("http://127.0.0.1:54321/f/123#token=fresh");
    expect(buildAppUrl({ state: ready, configuredPort: 0, routePath: "/f/123" })).toBe(
      "http://127.0.0.1:54321/f/123#token=old",
    );

    // Retains last live origin across transient restart so IPC checks stay consistent.
    expect(serverOriginOf(restarting, 0, origin)).toBe("http://127.0.0.1:54321");
    expect(serverPortOf(restarting, 0, origin)).toBe(54321);

    // Fixed port still resolves before server is ready.
    expect(serverOriginOf(starting, 4747)).toBe("http://127.0.0.1:4747");
    expect(buildAppUrl({ state: starting, configuredPort: 4747, token: "t" })).toBe(
      "http://127.0.0.1:4747/#token=t",
    );
  });

  it("handles external links, same-origin artifact tabs, child app windows, and blocks unsafe schemes", () => {
    const origin = "http://127.0.0.1:4747";
    expect(decideWindowOpen("https://github.com/Moon-ItachiDEV/MoonAgentic", origin)).toEqual({
      action: "external",
      url: "https://github.com/Moon-ItachiDEV/MoonAgentic",
    });
    expect(
      decideWindowOpen("http://127.0.0.1:4747/api/artifacts/ticket123/index.html", origin),
    ).toEqual({
      action: "external",
      url: "http://127.0.0.1:4747/api/artifacts/ticket123/index.html",
    });
    expect(decideWindowOpen("http://127.0.0.1:4747/p/proj-1", origin)).toEqual({
      action: "child-window",
    });
    expect(decideWindowOpen("http://127.0.0.1:4747/api/ws-ticket", origin)).toEqual({
      action: "deny",
    });
    expect(decideWindowOpen("file:///C:/Windows/win.ini", origin)).toEqual({ action: "deny" });
    expect(decideWindowOpen("javascript:alert(1)", origin)).toEqual({ action: "deny" });
    expect(decideWindowOpen("not a url", origin)).toEqual({ action: "deny" });
  });

  it("grants permissions only to the live server origin's main frame for allowed capabilities", () => {
    const origin = "http://127.0.0.1:4747";
    expect(
      allowPermission(
        "media",
        { isMainFrame: true, requestingUrl: "http://127.0.0.1:4747/f/1" },
        "http://127.0.0.1:4747/f/1",
        origin,
      ),
    ).toBe(true);
    expect(
      allowPermission(
        "notifications",
        { isMainFrame: true, securityOrigin: "http://127.0.0.1:4747" },
        "http://127.0.0.1:4747/",
        origin,
      ),
    ).toBe(true);
    // Sandboxed / untrusted subframes sharing the parent page URL are denied.
    expect(
      allowPermission(
        "media",
        { isMainFrame: false, requestingUrl: "http://127.0.0.1:4747/api/artifacts/t/a.html" },
        "http://127.0.0.1:4747/f/1",
        origin,
      ),
    ).toBe(false);
    expect(
      allowPermission(
        "media",
        { isMainFrame: true, requestingUrl: "https://evil.example/" },
        "http://127.0.0.1:4747/f/1",
        origin,
      ),
    ).toBe(false);
    expect(
      allowPermission(
        "geolocation",
        { isMainFrame: true, requestingUrl: "http://127.0.0.1:4747/" },
        "http://127.0.0.1:4747/",
        origin,
      ),
    ).toBe(false);
    expect(
      allowPermission(
        "media",
        { isMainFrame: true, requestingUrl: "http://127.0.0.1:4747/" },
        "http://127.0.0.1:4747/",
        undefined,
      ),
    ).toBe(false);
  });
});
