import { describe, expect, it } from "vitest";
import { addressLine, deviceIcon, deviceLine, isHandheld } from "./privacy.ts";

describe("privacy page", () => {
  it("says how safe each address is", () => {
    const url = "https://mini.tail1234.ts.net";
    expect(addressLine({ kind: "tailscale-https", url })).toEqual({
      title: "Tailscale",
      tone: "ok",
      pill: "Chiffré",
    });
    expect(addressLine({ kind: "tailscale", url }).pill).toBe("Chiffré");
    expect(addressLine({ kind: "lan", url: "http://192.168.1.4:4711" })).toEqual({
      title: "Réseau local",
      tone: "warn",
      pill: "Non chiffré",
    });
    // Funnel opens it to the whole internet, whatever the kind of address.
    expect(addressLine({ kind: "tailscale-https", url, public: true })).toEqual({
      title: "Tailscale Funnel",
      tone: "err",
      pill: "Public",
    });
  });

  it("draws phones and tablets apart from computers", () => {
    expect(isHandheld("iPhone · Safari")).toBe(true);
    expect(isHandheld("iPad · Safari")).toBe(true);
    expect(isHandheld("Téléphone Android · Chrome")).toBe(true);
    expect(isHandheld("PC Windows · Edge")).toBe(false);
    expect(isHandheld("Mac · Safari")).toBe(false);
    expect(deviceIcon("iPad · Safari")).toBe("tablet");
    expect(deviceIcon("Tablette Android · Chrome")).toBe("tablet");
    expect(deviceIcon("iPhone · Safari")).toBe("phone");
    expect(deviceIcon("PC Windows · Edge")).toBe("laptop");
  });

  it("says when a device was paired and last seen", () => {
    const createdAt = new Date(2026, 10, 12, 9).getTime();
    expect(deviceLine({ id: "d", name: "iPhone", createdAt }, createdAt)).toBe(
      "Appairé le 12 novembre",
    );
    expect(
      deviceLine(
        { id: "d", name: "iPhone", createdAt, lastSeen: createdAt },
        createdAt + 3 * 3600_000,
      ),
    ).toBe("Appairé le 12 novembre · vu il y a 3 h");
  });
});
