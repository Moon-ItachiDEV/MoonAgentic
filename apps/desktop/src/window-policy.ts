// Pure URL, port, popup, and permission policies for Electron's main process.
import type { ServerState } from "./server-process.ts";

/** Default local port when `MOONAGENTIC_PORT` is unset or invalid. */
export const DEFAULT_DESKTOP_PORT = 4747;

/** Permissions the MoonAgentic interface itself may ask for (never subframes or other origins). */
export const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set([
  "notifications",
  "media",
  "clipboard-sanitized-write",
  "clipboard-read",
]);

/** Parses `MOONAGENTIC_PORT`, accepting `0` (ephemeral free port) and falling back to 4747. */
export function parseDesktopPort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_DESKTOP_PORT;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 65_535 ? n : DEFAULT_DESKTOP_PORT;
}

/**
 * Resolves the live local server origin from `state.url` when ready (essential when
 * `MOONAGENTIC_PORT=0` picks an ephemeral port), falling back to `lastOrigin` or the fixed port.
 */
export function serverOriginOf(
  state: ServerState,
  configuredPort: number,
  lastOrigin?: string,
): string | undefined {
  if (state.kind === "ready") {
    try {
      return new URL(state.url).origin;
    } catch {
      // fall through
    }
  }
  if (lastOrigin) return lastOrigin;
  return configuredPort > 0 ? `http://127.0.0.1:${configuredPort}` : undefined;
}

/** Resolves the numeric port shown in the tray label, reflecting ephemeral port assignment. */
export function serverPortOf(
  state: ServerState,
  configuredPort: number,
  lastOrigin?: string,
): number {
  const origin = serverOriginOf(state, configuredPort, lastOrigin);
  if (origin) {
    try {
      const port = Number(new URL(origin).port);
      if (Number.isInteger(port) && port > 0) return port;
    } catch {
      // fall through
    }
  }
  return configuredPort;
}

/** True when `url` matches the live local MoonAgentic server origin. */
export function isServerOrigin(url: string, origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/** Builds an authenticated local app URL for `routePath`, supporting dynamic `PORT=0`. */
export function buildAppUrl(options: {
  state: ServerState;
  configuredPort: number;
  lastOrigin?: string;
  token?: string;
  routePath?: string;
}): string | undefined {
  const safePath = options.routePath?.startsWith("/") ? options.routePath : "/";
  const origin = serverOriginOf(options.state, options.configuredPort, options.lastOrigin);
  if (options.token && origin) {
    return `${origin}${safePath}#token=${encodeURIComponent(options.token)}`;
  }
  if (options.state.kind !== "ready") return undefined;
  if (safePath === "/") return options.state.url;
  try {
    const u = new URL(options.state.url);
    u.pathname = safePath;
    return u.toString();
  } catch {
    return options.state.url;
  }
}

export type WindowOpenDecision =
  { action: "external"; url: string } | { action: "child-window" } | { action: "deny" };

/**
 * Decides how `setWindowOpenHandler` handles `target="_blank"` / `window.open`:
 * - external `http(s)` links open in the user's default browser;
 * - same-origin served artifacts/files (`/api/artifacts/...`, ticket-protected & CSP-sandboxed)
 *   open in the default browser (« Nouvel onglet »);
 * - same-origin in-app routes (e.g. « Ouvrir dans une nouvelle fenêtre » on `/p/<id>`) open in a
 *   hardened secondary Electron window;
 * - non-HTTP schemes and other `/api/` endpoints are denied.
 */
export function decideWindowOpen(url: string, origin: string | undefined): WindowOpenDecision {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { action: "deny" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { action: "deny" };
  if (!origin || parsed.origin !== origin) return { action: "external", url: parsed.href };
  if (parsed.pathname.startsWith("/api/artifacts/"))
    return { action: "external", url: parsed.href };
  if (parsed.pathname.startsWith("/api/")) return { action: "deny" };
  return { action: "child-window" };
}

/**
 * Authorizes Electron permission requests/checks only for allowed capabilities from the live
 * server origin's main frame (never from sandboxed or untrusted subframes).
 */
export function allowPermission(
  permission: string,
  details: { isMainFrame?: boolean; requestingUrl?: string; securityOrigin?: string },
  fallbackUrl: string,
  origin: string | undefined,
): boolean {
  if (!ALLOWED_PERMISSIONS.has(permission)) return false;
  if (details.isMainFrame === false) return false;
  const candidate = details.requestingUrl || details.securityOrigin || fallbackUrl;
  return isServerOrigin(candidate, origin);
}
