import { describe, expect, it } from "vitest";
import {
  lanAddresses,
  parseTailscaleServe,
  parseTailscaleStatus,
  remoteAccess,
  type TailscaleProbe,
} from "../src/remote.ts";

const STATUS = JSON.stringify({
  BackendState: "Running",
  Self: {
    DNSName: "mini.tail1234.ts.net.",
    TailscaleIPs: ["100.64.0.7", "fd7a:115c:a1e0::7"],
    Online: true,
  },
});

const serve = (proxy: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    TCP: { "443": { HTTPS: true } },
    Web: { "mini.tail1234.ts.net:443": { Handlers: { "/": { Proxy: proxy } } } },
    ...extra,
  });

describe("Tailscale parsing, LAN addresses, and remoteAccess", () => {
  it("parses Tailscale status and serve configs (HTTPS, port 80, Funnel, Foreground, and ignored targets)", () => {
    expect(parseTailscaleStatus(STATUS)).toEqual({
      running: true,
      name: "mini.tail1234.ts.net",
      ips: ["100.64.0.7", "fd7a:115c:a1e0::7"],
    });
    expect(parseTailscaleStatus(JSON.stringify({ BackendState: "NeedsLogin" })).running).toBe(
      false,
    );
    expect(parseTailscaleStatus("pas du JSON")).toEqual({ running: false, ips: [] });

    for (const proxy of ["http://127.0.0.1:4747", "http://localhost:4747", "4747"]) {
      expect(parseTailscaleServe(serve(proxy), 4747), proxy).toEqual([
        { kind: "tailscale-https", url: "https://mini.tail1234.ts.net" },
      ]);
    }
    for (const proxy of ["http://127.0.0.1:80", "http://127.0.0.1", "80"]) {
      expect(parseTailscaleServe(serve(proxy), 80), proxy).toHaveLength(1);
    }
    const underPath = JSON.stringify({
      TCP: { "443": { HTTPS: true } },
      Web: {
        "mini.tail1234.ts.net:443": { Handlers: { "/moon": { Proxy: "http://127.0.0.1:4747" } } },
      },
    });
    for (const ignored of [
      serve("http://127.0.0.1"),
      serve("http://127.0.0.1:3000"),
      serve("http://192.168.1.9:4747"),
      serve("https+insecure://127.0.0.1:4747"),
      underPath,
      "{}",
      "",
    ]) {
      expect(parseTailscaleServe(ignored, 4747)).toEqual([]);
    }

    const funnel = JSON.stringify({
      TCP: { "8443": { HTTPS: true } },
      Web: {
        "mini.tail1234.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4747" } } },
      },
      AllowFunnel: { "mini.tail1234.ts.net:8443": true },
    });
    expect(parseTailscaleServe(funnel, 4747)).toEqual([
      { kind: "tailscale-https", url: "https://mini.tail1234.ts.net:8443", public: true },
    ]);
    const fg = JSON.stringify({ Foreground: { abc: JSON.parse(serve("http://127.0.0.1:4747")) } });
    expect(parseTailscaleServe(fg, 4747)).toEqual([
      { kind: "tailscale-https", url: "https://mini.tail1234.ts.net" },
    ]);
  });

  it("filters real non-loopback IPv4 LAN addresses and builds remoteAccess across bind hosts", () => {
    expect(
      lanAddresses(
        {
          lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
          eth0: [
            { address: "192.168.1.20", family: "IPv4", internal: false },
            { address: "fe80::1", family: "IPv6", internal: false },
          ],
          tailscale0: [{ address: "100.64.0.7", family: "IPv4", internal: false }],
          dead: [{ address: "169.254.3.4", family: "IPv4", internal: false }],
        } as unknown as Parameters<typeof lanAddresses>[0],
        ["100.64.0.7"],
      ),
    ).toEqual(["192.168.1.20"]);

    const ready: TailscaleProbe = { state: parseTailscaleStatus(STATUS), served: [] };
    const served: TailscaleProbe = {
      ...ready,
      served: [{ kind: "tailscale-https", url: "https://mini.tail1234.ts.net" }],
    };
    const stopped: TailscaleProbe = { state: { running: false, ips: [] }, served: [] };
    const lan = ["192.168.1.20"];

    expect(remoteAccess({ host: "127.0.0.1", port: 4747, tailscale: undefined, lan })).toEqual({
      port: 4747,
      exposed: false,
      tailscale: "absent",
      addresses: [],
    });
    expect(remoteAccess({ host: "127.0.0.1", port: 4747, tailscale: ready, lan })).toEqual({
      port: 4747,
      exposed: false,
      tailscale: "ready",
      tailscaleName: "mini.tail1234.ts.net",
      addresses: [],
    });
    expect(remoteAccess({ host: "127.0.0.1", port: 4747, tailscale: stopped, lan }).tailscale).toBe(
      "stopped",
    );
    expect(
      remoteAccess({ host: "127.0.0.1", port: 4747, tailscale: served, lan }).addresses,
    ).toEqual([{ kind: "tailscale-https", url: "https://mini.tail1234.ts.net" }]);
    expect(remoteAccess({ host: "0.0.0.0", port: 4747, tailscale: served, lan }).addresses).toEqual(
      [
        { kind: "tailscale-https", url: "https://mini.tail1234.ts.net" },
        { kind: "tailscale", url: "http://mini.tail1234.ts.net:4747" },
        { kind: "lan", url: "http://192.168.1.20:4747" },
      ],
    );
    expect(
      remoteAccess({ host: "0.0.0.0", port: 4747, tailscale: undefined, lan }).addresses,
    ).toEqual([{ kind: "lan", url: "http://192.168.1.20:4747" }]);
    expect(
      remoteAccess({ host: "100.64.0.7", port: 4747, tailscale: ready, lan }).addresses,
    ).toEqual([{ kind: "tailscale", url: "http://100.64.0.7:4747" }]);
    expect(
      remoteAccess({ host: "192.168.1.20", port: 4747, tailscale: ready, lan }).addresses,
    ).toEqual([{ kind: "lan", url: "http://192.168.1.20:4747" }]);
  });
});
