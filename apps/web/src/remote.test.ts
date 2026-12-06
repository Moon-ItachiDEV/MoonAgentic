import type { RemoteAccess } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { addressText, remoteAdvice } from "./remote.ts";

const a0: RemoteAccess = { port: 4747, exposed: false, tailscale: "absent", addresses: [] };
const access = (over: Partial<RemoteAccess>): RemoteAccess => ({ ...a0, ...over });

describe("remote access, as told to the user", () => {
  it("labels address tones and gives actionable remote advice for each Tailscale/LAN state", () => {
    const httpsAddr = { kind: "tailscale-https" as const, url: "https://m.ts.net" };
    const lanAddr = { kind: "lan" as const, url: "http://192.168.1.20:4747" };
    expect(addressText(httpsAddr).tone).toBe("ok");
    expect(addressText(lanAddr).tone).toBe("warn");
    const funnel = addressText({ ...httpsAddr, public: true });
    expect(funnel.tone).toBe("warn");
    expect(funnel.detail).toContain("tout Internet");

    const ready = remoteAdvice(access({ tailscale: "ready", tailscaleName: "mini.ts.net" }));
    expect(ready?.command).toBe("tailscale serve --bg 4747");
    expect(ready?.text).toContain("mini.ts.net");
    expect(remoteAdvice(access({ tailscale: "ready", addresses: [httpsAddr] }))).toBeNull();
    expect(remoteAdvice(access({ tailscale: "stopped" }))?.text).toContain("pas connecté");
    expect(remoteAdvice(access({}))?.text).toContain("--host 0.0.0.0");
    expect(remoteAdvice(access({ exposed: true, addresses: [lanAddr] }))?.command).toBeUndefined();
  });
});
