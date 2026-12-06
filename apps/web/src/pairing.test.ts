import { describe, expect, it } from "vitest";
import { deviceName, installHint, pairLink, seenAgo, shownCode } from "./remote.ts";

const SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const EDGE =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0";

describe("pairing and installing a device", () => {
  it("formats pairing link/code, names browsers, formats last-seen, and picks install hints", () => {
    const link = pairLink({ kind: "tailscale-https", url: "https://mini.ts.net" }, "ABCD2345");
    expect(link).toBe("https://mini.ts.net/#pair=ABCD2345");
    expect(shownCode("ABCD2345")).toBe("ABCD-2345");

    const wantNames = [
      "iPhone · Safari",
      "Téléphone Android · Chrome",
      "PC Windows · Edge",
      "Appareil",
    ];
    expect([SAFARI, ANDROID, EDGE, "curl/8"].map(deviceName)).toEqual(wantNames);

    const now = 10 * 86_400_000;
    const deltas = [30_000, 5 * 60_000, 3 * 3_600_000, 2 * 86_400_000];
    expect(deltas.map((d) => seenAgo(now - d, now))).toEqual([
      "à l'instant",
      "il y a 5 min",
      "il y a 3 h",
      "il y a 2 j",
    ]);

    expect(installHint(SAFARI, false)).toMatch(/Partager/);
    expect(installHint(SAFARI, true)).toBeNull();
    expect(installHint(SAFARI.replace("Version/18.0", "CriOS/131.0"), false)).toMatch(/Safari/);
    const andHint = installHint("Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile", false);
    expect(andHint).toMatch(/Installer/);
    expect(installHint("Mozilla/5.0 (Windows NT 10.0) Chrome/131.0", false)).toBeNull();
  });
});
