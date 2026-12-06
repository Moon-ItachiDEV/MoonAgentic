import { describe, expect, it } from "vitest";
import { addressLine, deviceIcon, deviceLine, isHandheld } from "./privacy.ts";

describe("privacy page", () => {
  it("labels address safety, classifies devices, and formats pairing/last-seen lines", () => {
    const url = "https://mini.tail1234.ts.net";
    const ts = addressLine({ kind: "tailscale-https", url });
    expect(ts).toEqual({ title: "Tailscale", tone: "ok", pill: "Chiffré" });
    expect(addressLine({ kind: "tailscale", url }).pill).toBe("Chiffré");
    const lan = addressLine({ kind: "lan", url: "http://192.168.1.4:4711" });
    expect(lan).toEqual({ title: "Réseau local", tone: "warn", pill: "Non chiffré" });
    // Funnel opens it to the whole internet, whatever the kind of address.
    const funnel = addressLine({ kind: "tailscale-https", url, public: true });
    expect(funnel).toEqual({ title: "Tailscale Funnel", tone: "err", pill: "Public" });

    const [ip, pd, ph, pc, mac, tab] = [
      "iPhone · Safari",
      "iPad · Safari",
      "Téléphone Android · Chrome",
      "PC Windows · Edge",
      "Mac · Safari",
      "Tablette Android · Chrome",
    ];
    expect([ip, pd, ph, pc, mac].map(isHandheld)).toEqual([true, true, true, false, false]);
    expect([pd, tab, ip, pc].map(deviceIcon)).toEqual(["tablet", "tablet", "phone", "laptop"]);

    const at = new Date(2026, 10, 12, 9).getTime();
    const d = { id: "d", name: "iPhone", createdAt: at };
    expect(deviceLine(d, at)).toBe("Appairé le 12 novembre");
    expect(deviceLine({ ...d, lastSeen: at }, at + 3 * 3600_000)).toBe(
      "Appairé le 12 novembre · vu il y a 3 h",
    );
  });
});
