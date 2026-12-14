import { afterEach, describe, expect, it, vi } from "vitest";
import { keyBytes, mutedProjects, pushError, pushSupport } from "./push-device.ts";
import { stubStorage } from "./test-helpers.ts";

afterEach(() => vi.unstubAllGlobals());

describe("web push on this device", () => {
  it("does not publish a prefix if localStorage fails during enumeration", () => {
    vi.stubGlobal("localStorage", {
      length: 3,
      key(i: number) {
        if (i === 2) throw new Error("storage");
        return `moonagentic.notifications.muted.p${i}`;
      },
      getItem: () => "true",
    });
    expect(mutedProjects()).toBeUndefined();
  });

  it("decodes VAPID keys, lists muted projects, detects pushSupport, and localizes pushError", () => {
    const key =
      "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
    const bytes = keyBytes(key);
    expect([bytes.length, bytes[0], [...keyBytes("_-8")]]).toEqual([65, 4, [0xff, 0xef]]);

    const pre = "moonagentic.notifications";
    stubStorage("localStorage", {
      [`${pre}.muted.p2`]: "true",
      [`${pre}.muted.p1`]: "true",
      [`${pre}.muted.p3`]: "false",
      [pre]: "true",
    });
    expect(mutedProjects()).toEqual(["p1", "p2"]);

    vi.stubGlobal("window", { isSecureContext: false });
    expect(pushSupport()).toBe("insecure");
    vi.stubGlobal("window", { isSecureContext: true });
    vi.stubGlobal("navigator", {});
    expect(pushSupport()).toBe("unsupported");
    vi.stubGlobal("navigator", { serviceWorker: {} });
    vi.stubGlobal("window", { isSecureContext: true, PushManager: class {} });
    expect(pushSupport()).toBe("ok");
    const noop = () => undefined;
    vi.stubGlobal("moonDesktop", { notify: noop, close: noop, onOpen: noop });
    expect(pushSupport()).toBe("desktop");

    const abort = new DOMException(
      "Registration failed - push service not available",
      "AbortError",
    );
    expect(pushError(abort).message).toContain("Le service push de ce navigateur ne répond pas");
    expect(pushError(new DOMException("x", "NotAllowedError")).message).toContain("refusées");
    const other = new Error("Abonnement push incomplet.");
    expect(pushError(other)).toBe(other);
  });
});
