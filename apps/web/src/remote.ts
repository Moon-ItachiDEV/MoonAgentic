// How remote access is described to the user: pure, so it is easy to test.
import { settingsText } from "./i18n/messages/settings.ts";
import { tr } from "./i18n/text.ts";
import type { RemoteAccess, RemoteAddress } from "@moonagentic/protocol";

/** What kind of address this is, and what it means for who can read the traffic. */
export function addressText(address: RemoteAddress): {
  tone: "ok" | "warn";
  label: string;
  detail: string;
} {
  if (address.public) {
    return {
      tone: "warn",
      label: "Tailscale Funnel",
      detail: settingsText("funnelAddressAnswersWholeInternet"),
    };
  }
  if (address.kind === "tailscale-https") {
    return {
      tone: "ok",
      label: "Tailscale (HTTPS)",
      detail: settingsText("encryptedOnlyDevicesConnectedTailscale"),
    };
  }
  if (address.kind === "tailscale") {
    return {
      tone: "ok",
      label: "Tailscale",
      detail: settingsText("onlyDevicesConnectedTailscaleNetwork"),
    };
  }
  return {
    tone: "warn",
    label: settingsText("localNetwork"),
    detail: settingsText("notEncryptedOnlyUseNetwork"),
  };
}

/** The command that publishes MoonAgentic on the Tailscale network, over HTTPS. */
export const serveCommand = (port: number) => `tailscale serve --bg ${port}`;

/**
 * What to do when no address works yet, or how to get a better one. Nothing when the best
 * address is already there.
 */
export function remoteAdvice(access: RemoteAccess): { text: string; command?: string } | null {
  if (access.addresses.some((a) => a.kind === "tailscale-https")) return null;
  if (access.tailscale === "ready") {
    return {
      text: access.addresses.length
        ? settingsText("httpsAddressRunCommandMachine")
        : settingsText(
            "tailscaleConnectedButMoonagenticIsnt",
            access.tailscaleName ? ` (${access.tailscaleName})` : "",
          ),
      command: serveCommand(access.port),
    };
  }
  if (access.tailscale === "stopped") {
    return {
      text: settingsText("tailscaleInstalledButNotConnected"),
    };
  }
  if (access.addresses.length) {
    return {
      text: settingsText("tailscaleNotInstalledMachineAccess"),
    };
  }
  return {
    text: settingsText("moonagenticOnlyListensMachineTailscale"),
  };
}

/**
 * The link a phone scans to pair: the address, then the one-time code in the fragment, never
 * sent in HTTP. Unlike a token, the code is worth nothing once used or after a few minutes.
 */
export const pairLink = (address: RemoteAddress, code: string) =>
  `${address.url}/#pair=${encodeURIComponent(code)}`;

/** A code shown in two halves, easier to read aloud and type: `ABCD-EFGH`. */
export const shownCode = (code: string) =>
  code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;

/** What a device is called in the list, from what its browser says about itself. */
export function deviceName(userAgent: string): string {
  const system = /iPhone/.test(userAgent)
    ? "iPhone"
    : /iPad/.test(userAgent)
      ? "iPad"
      : /Android/.test(userAgent)
        ? /Mobile/.test(userAgent)
          ? settingsText("androidPhone")
          : settingsText("androidTablet")
        : /Macintosh/.test(userAgent)
          ? "Mac"
          : /Windows/.test(userAgent)
            ? settingsText("windowsPc")
            : /Linux/.test(userAgent)
              ? "Linux"
              : settingsText("device");
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /Firefox\/|FxiOS/.test(userAgent)
      ? "Firefox"
      : /Chrome\/|CriOS/.test(userAgent)
        ? "Chrome"
        : /Safari\//.test(userAgent)
          ? "Safari"
          : undefined;
  return browser ? `${system} · ${browser}` : system;
}

/** How long ago, said shortly: « à l'instant », « il y a 5 min », « il y a 3 j ». */
export function seenAgo(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 2) return tr("justNow");
  if (minutes < 60) return tr("minutesAgo", minutes);
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? tr("hoursAgo", hours) : tr("daysAgo", Math.floor(hours / 24));
}

/**
 * How to put the app on this device's home screen, or nothing when it is already there or
 * the browser offers it by itself. On an iPhone, only Safari's share menu does it, and web
 * notifications only reach an app installed that way.
 */
export function installHint(userAgent: string, installed: boolean): string | null {
  if (installed) return null;
  if (/iPhone|iPad/.test(userAgent)) {
    return /CriOS|FxiOS|EdgiOS/.test(userAgent)
      ? settingsText("installOpenPageSafariTap")
      : settingsText("installTapShareThenAdd");
  }
  if (/Android/.test(userAgent)) {
    return settingsText("installOpenBrowserMenuThen");
  }
  return null;
}

/** Whether the page runs as the installed app, on its own, rather than in a browser tab. */
export const runsInstalled = () =>
  (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) ||
  (typeof navigator !== "undefined" &&
    (navigator as Navigator & { standalone?: boolean }).standalone === true);
