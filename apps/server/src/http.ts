import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import os from "node:os";
import path from "node:path";
import { constants as zlibConstants, createBrotliCompress, createGzip } from "node:zlib";
import {
  ARTIFACT_LIBRARY_HOSTS,
  MAX_FRAME_BYTES,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  UPLOAD_CHUNK,
  type RemoteAccess,
  type ServerMessage,
  tooLongText,
} from "@moonagentic/protocol";
import { ClientMessage } from "@moonagentic/protocol/schemas";
import { type WebSocket, WebSocketServer } from "ws";
import { AttachmentRefused, MAX_SIDECAR_FRAME_BYTES, type VideoMetaPatch } from "./attachments.ts";
import { ARTIFACTS_PATH } from "./artifacts.ts";
import { COORDINATOR_PATH } from "./coordinator-tools.ts";
import { HERMES_PATH } from "./hermes-tools.ts";
import { WIDGET_PATH } from "./widget.ts";
import { Revocations } from "./revocations.ts";
import { Devices } from "./devices.ts";
import type { DiagnosticsMonitor } from "./diagnostics.ts";
import { type Client, CoordinatorRefused, HermesRefused, type Hub } from "./hub.ts";
import { plainLabel } from "./labels.ts";
import { findRemoteAccess } from "./remote.ts";
import { RequestMemory } from "./requests.ts";
import { storageTrouble } from "./store.ts";

/** How often each connection is pinged. */
const HEARTBEAT_MS = 30_000;
/** Default ceiling on simultaneous WebSocket clients, the paired devices' all together. */
export const MAX_WS_CLIENTS = 64;
/**
 * The most one paired device keeps open: a phone that opened 64 left the computer refused
 * (N17). The computer has its own places, up to `MAX_WS_CLIENTS`.
 */
export const MAX_WS_PER_DEVICE = 16;
/**
 * What a connection may leave unread before it is cut: an iPhone asleep reads nothing, and
 * kept the server 107 MB for 100 messages (N17). Cut, it gets the whole state again when it
 * comes back. Far above a snapshot of thousands of threads.
 */
export const MAX_WS_BUFFERED_BYTES = 32 * 1024 * 1024;
/** Lifetime of a single-use WebSocket upgrade ticket returned by `POST /api/ws-ticket`. */
export const WS_TICKET_TTL_MS = 30_000;
const MAX_WS_TICKETS = 256;
const DEFAULT_RATE_WINDOW_MS = 60_000;
const DEFAULT_MAX_AUTH_FAILURES = 20;
const DEFAULT_MAX_API_REQUESTS = 240;
const DEFAULT_MAX_COORDINATOR_REQUESTS = 240;
const DEFAULT_MAX_WS_UPGRADES = 120;
/** What one artifact address may serve in a window: a page and its images, with room. */
const DEFAULT_MAX_ARTIFACT_REQUESTS = 2_000;

/** What to say of a failure; a write the database refused is said in the user's words. */
const refusal = (error: unknown): string => {
  const trouble = storageTrouble(error);
  if (trouble) return `${trouble} : rien n'a été enregistré.`;
  return error instanceof Error ? error.message : String(error);
};

/** A fresh access token: long enough that it cannot be guessed. */
export const newToken = () => randomBytes(24).toString("base64url");
/** Why a connection is closed when the token it came in with is replaced. */
export const TOKEN_RENEWED = 4001;
/** Why a device's connections are closed when it is revoked. */
export const DEVICE_REVOKED = 4003;
/** A pairing request is a code and a device name: never large. */
const MAX_PAIR_BODY = 4 * 1024;
/** A browser error report is a short message and clipped stack: never large. */
const MAX_CLIENT_ERROR_BODY = 8 * 1024;

/** Who a request comes from: the computer's own token, or a paired device. */
type Who = { owner: true } | { owner: false; deviceId: string };

/** Human-readable client source for server diagnostics (desktop app, local browser, or paired device). */
export function describeClientSource(
  who: Who,
  userAgent: string | undefined,
  deviceName?: string,
): string {
  if (who.owner) {
    if (!userAgent) return "ordinateur";
    if (/\bElectron\//i.test(userAgent)) return "app de bureau";
    return "navigateur local";
  }
  const tag = who.deviceId.slice(0, 8);
  const safeName = deviceName ? plainLabel(deviceName) : "";
  return safeName ? `${safeName} (appareil jumelé ${tag})` : `appareil jumelé (${tag})`;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  // The charset is said: Safari shows a script opened as a page in Latin-1 otherwise.
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

/** Text-based static assets worth compressing over HTTP (fonts and images are already compressed). */
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".svg", ".json", ".webmanifest"]);
/** Cap on cached compressed immutable assets in memory. */
const MAX_COMPRESSED_ASSETS = 64;
const MAX_COMPRESSED_ASSET_BYTES = 4 * 1024 * 1024;

/**
 * Picks the best supported HTTP content-encoding from an `Accept-Encoding` header,
 * honouring RFC 9110 quality values (`q=0` refuses an encoding; `br` wins ties over `gzip`).
 */
export function pickEncoding(header: string | string[] | undefined): "br" | "gzip" | undefined {
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (!raw) return undefined;
  let br: number | undefined;
  let gzip: number | undefined;
  let star: number | undefined;
  for (const part of raw.split(",")) {
    const [namePart, ...params] = part.trim().toLowerCase().split(";");
    const name = namePart?.trim();
    if (name !== "br" && name !== "gzip" && name !== "*") continue;
    let q = 1;
    for (const param of params) {
      const [k, v] = param.trim().split("=");
      if (k?.trim() === "q" && v !== undefined) {
        const parsed = Number(v.trim());
        q = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
      }
    }
    if (name === "br") br = Math.max(br ?? 0, q);
    else if (name === "gzip") gzip = Math.max(gzip ?? 0, q);
    else star = Math.max(star ?? 0, q);
  }
  const brQ = br ?? star ?? 0;
  const gzQ = gzip ?? star ?? 0;
  if (brQ <= 0 && gzQ <= 0) return undefined;
  return brQ >= gzQ ? "br" : "gzip";
}

/** Where the images sent with messages are received and read back. */
export const ATTACHMENTS_PATH = "/api/attachments";
/** Files sent to a bot's folder (« + » in its conversation): `POST /api/bots/<id>/files`. */
const BOT_FILES = /^\/api\/bots\/([^/]+)\/files$/;
/** The largest file sent to a bot: a phone's video fits. */
export const MAX_BOT_FILE_BYTES = 1024 * 1024 * 1024;

/** Where a request from this very machine comes from. */
const LOCAL = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
/** A coordinator's call is a tool name and a brief: never large. */
const MAX_COORDINATOR_BODY = 256 * 1024;
/**
 * A thread's bridge may also bring the text of a page it publishes (`publish_artifact`), up to
 * `MAX_ARTIFACT_TEXT` characters, written as JSON.
 */
const MAX_BRIDGE_BODY = 8 * 1024 * 1024;

/** Extracts the credential from a strict `Authorization: Bearer <token>` header. */
export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer (\S+)$/.exec(header);
  return match?.[1] ?? null;
}

const sameToken = (given: string | null, expected: string) => {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

const parseUrl = (raw: string): URL | undefined => {
  try {
    return new URL(raw, "http://localhost");
  } catch {
    return undefined;
  }
};

/**
 * Validates the `Origin` header on a WebSocket upgrade against the request's `Host`, blocking
 * cross-site WebSocket hijacking (CSWSH) from other web pages. Requests without an `Origin`
 * header (non-browser clients) are allowed and still require authentication.
 */
export function allowedWsOrigin(
  originHeader: string | undefined,
  hostHeader: string | undefined,
): boolean {
  if (originHeader === undefined) return true;
  if (!hostHeader) return false;
  let origin: URL;
  try {
    origin = new URL(originHeader);
  } catch {
    return false;
  }
  if (origin.protocol !== "http:" && origin.protocol !== "https:") return false;
  let target: URL;
  try {
    target = new URL(`${origin.protocol}//${hostHeader}`);
  } catch {
    return false;
  }
  if (
    target.username ||
    target.password ||
    target.pathname !== "/" ||
    target.search ||
    target.hash
  ) {
    return false;
  }
  return origin.host.toLowerCase() === target.host.toLowerCase();
}

export type RateLimitVerdict = { ok: true } | { ok: false; retryAfterSec: number };

/** Bounded sliding-window per-key rate limiter. */
export class RateLimiter {
  private readonly max: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly hits = new Map<string, number[]>();

  constructor(max: number, windowMs: number, maxKeys = 1024) {
    this.max = max;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
  }

  private prune(key: string, now: number): number[] {
    const list = this.hits.get(key);
    if (!list) return [];
    const cutoff = now - this.windowMs;
    const recent = list.filter((t) => t > cutoff);
    if (recent.length === 0) this.hits.delete(key);
    else if (recent.length !== list.length) this.hits.set(key, recent);
    return recent;
  }

  /** Checks whether `key` is already over the limit without counting a new hit. */
  check(key: string, now = Date.now()): RateLimitVerdict {
    const recent = this.prune(key, now);
    if (recent.length < this.max) return { ok: true };
    const retryAfterSec = Math.max(1, Math.ceil((recent[0]! + this.windowMs - now) / 1000));
    return { ok: false, retryAfterSec };
  }

  /** Records one hit for `key` (used for auth failures). */
  record(key: string, now = Date.now()): void {
    const recent = this.prune(key, now);
    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest !== undefined) this.hits.delete(oldest);
    }
    recent.push(now);
    this.hits.set(key, recent);
  }

  /** Checks and consumes one slot for `key`. */
  take(key: string, now = Date.now()): RateLimitVerdict {
    const verdict = this.check(key, now);
    if (!verdict.ok) return verdict;
    this.record(key, now);
    return verdict;
  }
}

export interface RateLimitOptions {
  windowMs?: number;
  maxAuthFailures?: number;
  maxApiRequests?: number;
  maxCoordinatorRequests?: number;
  maxWsUpgrades?: number;
  maxArtifactRequests?: number;
}

/**
 * Whether a request's `Host` names this server: a loopback name, an address, this machine's
 * own name, a Tailscale name, or one listed in `MOONAGENTIC_ALLOWED_HOSTS`. A page of
 * another site whose name was pointed at 127.0.0.1 (DNS rebinding) is the same origin for
 * the browser: it could send anything, and lock the computer out of its own quotas (N8).
 */
/** What a local network adds to a machine's name: never a public domain. */
const LOCAL_SUFFIXES = [".local", ".lan", ".home", ".home.arpa", ".internal"];

/** What `sendOrCut` needs of a WebSocket. */
export interface HeldSocket {
  readonly readyState: number;
  readonly OPEN: number;
  readonly bufferedAmount: number;
  send(data: string, options?: { compress?: boolean }): void;
  terminate(): void;
}

/**
 * From this length a message is compressed. Below it (a streamed token, a pong) zlib would cost
 * more time than the bytes it saves. Decided here for each message: `ws` reads its own
 * `threshold` only when the compression context is not kept between messages.
 */
export const WS_COMPRESS_FROM = 1024;

/**
 * Sends to a connection, or cuts it when it holds more than `limit` bytes it did not read: it
 * reads no more, and it comes back. Checked after the message too, since that message alone can
 * be what leaves it over the limit.
 */
export function sendOrCut(ws: HeldSocket, data: string, limit: number): void {
  if (ws.readyState !== ws.OPEN) return;
  if (ws.bufferedAmount > limit) {
    ws.terminate();
    return;
  }
  ws.send(data, { compress: data.length >= WS_COMPRESS_FROM });
  if (ws.bufferedAmount > limit) ws.terminate();
}

export function allowedHost(
  hostHeader: string | undefined,
  machine = os.hostname(),
  extra = process.env.MOONAGENTIC_ALLOWED_HOSTS ?? "",
): boolean {
  // HTTP/1.0 sends none; a browser always does.
  if (hostHeader === undefined) return true;
  let name: string;
  try {
    const target = new URL(`http://${hostHeader}`);
    // A name and a port, nothing more: `evil.com@localhost` or `localhost/evil` is no Host.
    if (
      target.username ||
      target.password ||
      target.pathname !== "/" ||
      target.search ||
      target.hash ||
      hostHeader.includes("/") ||
      hostHeader.includes("?") ||
      hostHeader.includes("#")
    )
      return false;
    name = target.hostname.toLowerCase();
  } catch {
    return false;
  }
  if (name.startsWith("[") || isIP(name)) return true;
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  if (name.endsWith(".ts.net")) return true;
  // The machine's name, alone or under a suffix only a local network gives: under any other
  // domain, whoever owns it could point it at this machine. A Mac's name ends in .local.
  const own = machine.toLowerCase();
  const label = own.split(".")[0];
  if (own && name === own) return true;
  if (label && LOCAL_SUFFIXES.some((suffix) => name === `${label}${suffix}`)) return true;
  return extra
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .some((h) => h && (h === name || (h.startsWith(".") && name.endsWith(h))));
}

/** What `staticFile` answers for a built file that is not there (an old tab's asset). */
export const MISSING = Symbol("missing");

/**
 * Who the rate limiters count against: when a request arrives through loopback with
 * `X-Forwarded-For` (e.g. `tailscale serve`), count against the rightmost forwarded address
 * added by the local proxy rather than `127.0.0.1`, so a remote device cannot lock out the
 * computer itself or other devices.
 */
export function rateKey(req: Pick<IncomingMessage, "socket" | "headers">): string {
  const remoteIp = req.socket.remoteAddress ?? "unknown";
  if (LOCAL.has(remoteIp)) {
    const xff = req.headers["x-forwarded-for"];
    const raw = Array.isArray(xff) ? xff.join(",") : xff;
    if (raw) {
      const forwarded = raw
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
        .at(-1)
        ?.slice(0, 64);
      if (forwarded) return `forwarded:${forwarded}`;
    }
    return "local";
  }
  return remoteIp;
}

/**
 * The file of the built web app a request asks for, or the app's page for any other path
 * (the app has its own routes). A missing file under `/assets/` is `MISSING`, never the page:
 * a tab left open across an update asks for its old chunks, and HTML in their place would
 * break it in ways no one can read. Undefined when the address cannot be read.
 */
export function staticFile(webDir: string, rawUrl: string): string | typeof MISSING | undefined {
  const url = parseUrl(rawUrl);
  if (!url) return undefined;
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return undefined;
  }
  if (pathname.includes("\0")) return undefined;
  const requested = path.join(webDir, path.normalize(pathname));
  const inside = requested.startsWith(webDir + path.sep);
  let isFile = false;
  if (inside) {
    try {
      isFile = statSync(requested, { throwIfNoEntry: false })?.isFile() === true;
    } catch {
      // Long names (ENAMETOOLONG), unreadable segments, etc.: refuse cleanly, never crash.
      return undefined;
    }
  }
  if (isFile) return requested;
  if (inside && requested.startsWith(path.join(webDir, "assets") + path.sep)) return MISSING;
  // A file at the root that is not there (an icon an iPhone looks for on its own): the page
  // in its place would be read as a broken image, and the home screen would show a letter.
  if (
    inside &&
    /^\/[^/]+\.(?:png|ico|svg|jpe?g|webp|webmanifest|json|js|css|map|txt)$/i.test(pathname)
  )
    return MISSING;
  return path.join(webDir, "index.html");
}

let builtPage: { file: string; stamp: string; id: string | null } | undefined;
/**
 * The id the build wrote in the app's page (`<meta name="moonagentic-build">`), read again
 * only when the page changes on disk. Null without a built page or without the mark.
 */
export function buildId(webDir: string): string | null {
  const file = path.join(webDir, "index.html");
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return null;
  const stamp = `${stat.mtimeMs}:${stat.size}`;
  if (builtPage?.file === file && builtPage.stamp === stamp) return builtPage.id;
  let id: string | null = null;
  try {
    const found = /<meta\s+name="moonagentic-build"\s+content="([\w.-]{1,64})"/.exec(
      readFileSync(file, "utf8"),
    );
    id = found?.[1] ?? null;
  } catch {
    // Being rewritten by a build: asked again on the next call.
    return null;
  }
  builtPage = { file, stamp, id };
  return id;
}

/** How much of a refused upload is still read, and for how long, before it is cut. */
const REFUSED_DRAIN_BYTES = 2 * MAX_IMAGE_BYTES;
/**
 * The same for a file sent by who holds the token, which may be a video: one refused at its
 * first bytes still has all the rest to send, and would be cut before it reads why.
 */
const REFUSED_FILE_DRAIN_BYTES = 2 * MAX_VIDEO_BYTES;
const REFUSED_DRAIN_MS = 30_000;

/**
 * Reads and drops what is left of an upload already refused. Closing on a sender that is
 * still writing resets the connection on Windows before it has read the answer, and it
 * would see a network failure instead of the reason. Within limits: one that never stops
 * is cut.
 */
function dropRest(req: IncomingMessage, atMost = REFUSED_DRAIN_BYTES): void {
  if (req.readableEnded || req.destroyed) return;
  let left = atMost;
  const cut = () => req.socket.destroy();
  const timer = setTimeout(cut, REFUSED_DRAIN_MS);
  timer.unref();
  req.on("data", (chunk: Buffer) => {
    left -= chunk.length;
    if (left < 0) cut();
  });
  req.once("end", () => clearTimeout(timer));
  req.once("close", () => clearTimeout(timer));
  req.resume();
}

/** Parses a single HTTP `Range: bytes=…` header against `size`, returning `"invalid"` when unsatisfiable. */
export function parseByteRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | "invalid" | undefined {
  if (!header) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return "invalid";
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return "invalid";
  if (size <= 0) return "invalid";
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "invalid";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd ? Math.min(Number(rawEnd), size - 1) : size - 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start > end ||
    start >= size
  ) {
    return "invalid";
  }
  return { start, end };
}

/**
 * Serves an attachment (image or video) with HTTP `Range` (`206 Partial Content`) and `HEAD`
 * support required by Safari iOS `<video>` and seeking, while keeping `private, no-store` so
 * locking a project leaves nothing readable in the browser cache.
 */
function serveMediaFile(
  req: IncomingMessage,
  res: ServerResponse,
  file: string,
  mime: string,
  size: number,
): void {
  const range = parseByteRange(req.headers.range, size);
  if (range === "invalid") {
    res.writeHead(416, {
      "content-range": `bytes */${size}`,
      "cache-control": "private, no-store",
    });
    res.end();
    return;
  }
  const common = {
    "content-type": mime,
    "accept-ranges": "bytes",
    // Never kept in browser disk cache so locking a project leaves nothing readable behind.
    "cache-control": "private, no-store",
    "content-disposition": "inline",
    "cross-origin-resource-policy": "same-origin",
  };
  if (req.method === "HEAD") {
    if (range) {
      res.writeHead(206, {
        ...common,
        "content-range": `bytes ${range.start}-${range.end}/${size}`,
        "content-length": range.end - range.start + 1,
      });
    } else {
      res.writeHead(200, { ...common, "content-length": size });
    }
    res.end();
    return;
  }
  const stream = range
    ? createReadStream(file, { start: range.start, end: range.end })
    : createReadStream(file);
  stream.on("error", () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(404, { "cache-control": "no-store" }).end();
  });
  res.on("close", () => stream.destroy());
  stream.once("open", () => {
    if (range) {
      res.writeHead(206, {
        ...common,
        "content-range": `bytes ${range.start}-${range.end}/${size}`,
        "content-length": range.end - range.start + 1,
      });
    } else {
      res.writeHead(200, { ...common, "content-length": size });
    }
    stream.pipe(res);
  });
}

/** Said when a paired device asks for what only the computer may do. */
const ONLY_ON_COMPUTER = "Seul l'ordinateur où tourne MoonAgentic peut faire ça.";

/** Reads a small JSON object; anything else, too large or unreadable, gives undefined. */
function readJson(req: IncomingMessage, max: number): Promise<Record<string, unknown> | undefined> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= max) chunks.push(chunk);
    });
    req.on("error", () => resolve(undefined));
    req.on("end", () => {
      if (size > max) return resolve(undefined);
      try {
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve(body && typeof body === "object" ? (body as Record<string, unknown>) : undefined);
      } catch {
        resolve(undefined);
      }
    });
  });
}

/**
 * Keeps the app out of other sites' frames (a hidden frame could collect a click on
 * "Autoriser"), and keeps an agent's answer from loading anything from elsewhere, which
 * would let it send data out through an image address.
 */
export function securityHeaders(host: string | undefined): Record<string, string> {
  // Some browsers do not count the page's own WebSocket address as 'self'.
  const sockets = host && /^[\w.:[\]-]+$/.test(host) ? ` ws://${host} wss://${host}` : "";
  return {
    "content-security-policy": [
      "default-src 'self'",
      // `blob:` is an image or video this page read itself (joined to a message or being analyzed).
      "img-src 'self' data: blob:",
      "media-src 'self' blob:",
      "style-src 'self' 'unsafe-inline'",
      `connect-src 'self'${sockets}`,
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
}

/**
 * How an artifact is served: inside the app's own frame alone, as a sandbox of its own. A
 * page's scripts run there with an opaque origin: nothing of the app's (its token, its
 * storage, its pages) is in reach, nothing can be fetched or sent (no `connect-src`, no
 * form, no top navigation, no pop-up), and only what sits beside the page is loaded, plus,
 * when `libraries` is on, the few known libraries and fonts of `ARTIFACT_LIBRARY_HOSTS`.
 * A PDF is shown by the browser's own reader, which a sandbox would turn away: nothing in it
 * runs with the app's rights either.
 */
export function artifactHeaders(type: string, libraries = false): Record<string, string> {
  const pdf = type === "application/pdf";
  const hosts = (list: readonly string[]) => (libraries ? list.map((h) => ` ${h}`).join("") : "");
  return {
    "content-security-policy": (pdf
      ? ["default-src 'none'", "frame-ancestors 'self'"]
      : [
          "sandbox allow-scripts",
          "default-src 'none'",
          `script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:${hosts(ARTIFACT_LIBRARY_HOSTS.scripts)}`,
          "img-src 'self' data: blob:",
          `style-src 'self' 'unsafe-inline'${hosts([...ARTIFACT_LIBRARY_HOSTS.styles, ...ARTIFACT_LIBRARY_HOSTS.scripts])}`,
          `font-src 'self' data:${hosts([...ARTIFACT_LIBRARY_HOSTS.fonts, ...ARTIFACT_LIBRARY_HOSTS.scripts])}`,
          "media-src 'self' data: blob:",
          "connect-src 'none'",
          "worker-src 'none'",
          "frame-src 'self' blob: data:",
          "base-uri 'none'",
          "form-action 'none'",
          "frame-ancestors 'self'",
        ]
    ).join("; "),
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
    // No resource policy: the page, sandboxed, has an origin of its own, and loads its images
    // and styles from here. Only its address, secret and short-lived, lets them be read.
    // Its modules and fonts are asked for in CORS mode, from that opaque origin (`null`).
    "access-control-allow-origin": "*",
    "content-disposition": "inline",
  };
}

/**
 * Reads a client message. A rejected request still names its `requestId`, so the client
 * waiting on it hears back instead of waiting forever.
 */
export function decode(data: string): { message: ClientMessage } | { error: ServerMessage } {
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return { error: { type: "error", message: "Message illisible." } };
  }
  const parsed = ClientMessage.safeParse(raw);
  if (parsed.success) return { message: parsed.data };
  const requestId =
    typeof raw === "object" && raw !== null && "requestId" in raw ? raw.requestId : undefined;
  return {
    error: {
      type: "error",
      ...(typeof requestId === "string" && requestId.length <= 200 ? { requestId } : {}),
      message: tooLong(parsed.error.issues) ?? "Message invalide.",
    },
  };
}

/** A text over the limit says what the limit is, so the user knows what to cut. */
function tooLong(
  issues: readonly { code: string; path: PropertyKey[]; origin?: string; maximum?: unknown }[],
): string | undefined {
  for (const issue of issues) {
    if (issue.code !== "too_big" || issue.origin !== "string" || issue.path.at(-1) !== "text") {
      continue;
    }
    return tooLongText(Number(issue.maximum));
  }
  return undefined;
}

/**
 * Serves the built web app (when there is one), the `/ws` endpoint clients talk to, and what
 * the settings need about the server itself: how to reach it from another device, and a new
 * token on request.
 */
export function createHttpServer(options: {
  hub: Hub;
  token: string;
  webDir?: string;
  /** Keeps a renewed token, so it is still the one after a restart. */
  onTokenRenewed?: (token: string) => void;
  /** How often each connection is pinged; one that has not answered by the next is closed. */
  heartbeatMs?: number;
  /** How the server can be reached from elsewhere; asked again each time, as it changes. */
  remoteAccess?: (host: string, port: number) => Promise<RemoteAccess>;
  /** Maximum number of simultaneous WebSocket clients: the computer's, and the devices'. */
  maxClients?: number;
  /** Maximum number of simultaneous WebSocket clients of one paired device. */
  maxPerDevice?: number;
  /** What a connection may leave unread before it is cut. */
  maxBufferedBytes?: number;
  /** Lifetime of a single-use WebSocket ticket issued by `POST /api/ws-ticket`. */
  wsTicketTtlMs?: number;
  /** Custom rate-limiting parameters (for tests or hardened deployments). */
  rateLimit?: RateLimitOptions;
  /** The paired devices; kept in memory alone when not given. */
  devices?: Devices;
  /** Runtime crash & performance diagnostics monitor. */
  diagnostics?: DiagnosticsMonitor;
}): Server {
  const { hub, webDir, diagnostics } = options;
  let token = options.token;
  const devices = options.devices ?? new Devices();
  const identify = (given: string | null): Who | undefined => {
    if (sameToken(given, token)) return { owner: true };
    const deviceId = devices.authenticate(given);
    return deviceId ? { owner: false, deviceId } : undefined;
  };
  /** Each open connection, with who opened it: a revoked device's are closed. */
  const sockets = new Map<WebSocket, Who>();
  /** Each open connection's latest spare ws.ticket, replaced when a pong proves it alive. */
  const spares = new Map<WebSocket, string>();
  /** Compressed immutable `/assets/*` buffers kept in memory so hot JS/CSS are zipped once. */
  const compressedAssets = new Map<string, Buffer>();
  const remote = options.remoteAccess ?? findRemoteAccess;
  const maxClients = options.maxClients ?? MAX_WS_CLIENTS;
  const maxPerDevice = options.maxPerDevice ?? MAX_WS_PER_DEVICE;
  const maxBuffered = options.maxBufferedBytes ?? MAX_WS_BUFFERED_BYTES;
  const wsTicketTtlMs = options.wsTicketTtlMs ?? WS_TICKET_TTL_MS;
  const rateWindowMs = options.rateLimit?.windowMs ?? DEFAULT_RATE_WINDOW_MS;
  const authFailures = new RateLimiter(
    options.rateLimit?.maxAuthFailures ?? DEFAULT_MAX_AUTH_FAILURES,
    rateWindowMs,
  );
  const apiLimiter = new RateLimiter(
    options.rateLimit?.maxApiRequests ?? DEFAULT_MAX_API_REQUESTS,
    rateWindowMs,
  );
  const coordLimiter = new RateLimiter(
    options.rateLimit?.maxCoordinatorRequests ?? DEFAULT_MAX_COORDINATOR_REQUESTS,
    rateWindowMs,
  );
  const coordAuthFailures = new RateLimiter(
    options.rateLimit?.maxAuthFailures ?? DEFAULT_MAX_AUTH_FAILURES,
    rateWindowMs,
  );
  const wsLimiter = new RateLimiter(
    options.rateLimit?.maxWsUpgrades ?? DEFAULT_MAX_WS_UPGRADES,
    rateWindowMs,
  );
  // Counted by address given, apart from the rest: a page of 250 images took the whole
  // quota of its device, the next connection's ticket with it (N8).
  const artifactLimiter = new RateLimiter(
    options.rateLimit?.maxArtifactRequests ?? DEFAULT_MAX_ARTIFACT_REQUESTS,
    rateWindowMs,
  );
  /** Single-use short-lived tickets issued for WebSocket upgrades, with whom each is for. */
  const wsTickets = new Map<string, { expiresAt: number; who: Who }>();
  const issueWsTicket = (who: Who, ttlMs = wsTicketTtlMs): string => {
    const now = Date.now();
    for (const [key, { expiresAt }] of wsTickets) {
      if (expiresAt <= now) wsTickets.delete(key);
    }
    while (wsTickets.size >= MAX_WS_TICKETS) {
      const oldest = wsTickets.keys().next().value;
      if (oldest === undefined) break;
      wsTickets.delete(oldest);
    }
    const ticket = newToken();
    wsTickets.set(ticket, { expiresAt: now + ttlMs, who });
    return ticket;
  };
  const consumeWsTicket = (given: string | null): Who | undefined => {
    if (!given) return undefined;
    const found = wsTickets.get(given);
    if (found === undefined) return undefined;
    wsTickets.delete(given);
    return found.expiresAt > Date.now() ? found.who : undefined;
  };
  /** The requests of each device and their answers, for a page that asks again. */
  const requests = new RequestMemory(
    undefined,
    undefined,
    undefined,
    (projectId) => hub.lockedProject?.(projectId) ?? false,
  );
  /** Drops the tickets and closes the connections that `whose` says are no longer let in. */
  const shutOut = (whose: (who: Who) => boolean, code: number, reason: string) => {
    for (const [key, { who }] of wsTickets) if (whose(who)) wsTickets.delete(key);
    for (const [socket, who] of sockets) {
      if (!whose(who)) continue;
      sockets.delete(socket);
      spares.delete(socket);
      socket.close(code, reason);
    }
    // The addresses it was given to show artifacts stop too, and its cached request replies go.
    hub.artifactLinks.forget((deviceId) =>
      whose(deviceId ? { owner: false, deviceId } : { owner: true }),
    );
    hub.attachments.forgetTickets((deviceId) =>
      whose(deviceId ? { owner: false, deviceId } : { owner: true }),
    );
    requests.forgetWhere((device) =>
      whose(device === "owner" ? { owner: true } : { owner: false, deviceId: device }),
    );
  };
  const ofDevice = (id: string) => (who: Who) => !who.owner && who.deviceId === id;

  const revoked = new Revocations();
  const activeWindows = (id: string) =>
    [...sockets].filter(([ws, who]) => ofDevice(id)(who) && ws.readyState === ws.OPEN);
  const report = () => ({
    devices: devices.list().map((d) => ({ ...d, sessions: activeWindows(d.id).length })),
    revocations: revoked.report(),
  });
  const revoke = (id: string, expired: boolean) => {
    const device = devices.list().find((d) => d.id === id);
    if (!device || !devices.revoke(id)) return false;
    const windows = activeWindows(id);
    const receipts = revoked.start(device.name, expired, windows.length);
    try {
      windows.forEach(([ws], i) =>
        sendOrCut(
          ws,
          JSON.stringify({ type: "device.removed", receipt: receipts[i] }),
          maxBuffered,
        ),
      );
    } finally {
      shutOut(ofDevice(id), DEVICE_REVOKED, "device revoked");
    }
    hub.activity.device({ state: "revoked", id, name: device.name });
    return true;
  };
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let nextExpiry = Infinity;
  const scheduleExpiry = () => {
    clearTimeout(expiryTimer);
    nextExpiry = Infinity;
    for (const device of devices.list()) {
      if (device.expiresAt === undefined) continue;
      if (device.expiresAt > Date.now()) {
        nextExpiry = Math.min(nextExpiry, device.expiresAt);
        continue;
      }
      try {
        revoke(device.id, true);
      } catch (e) {
        // Authentication also checks the persistent deadline. Closing sockets
        // does not depend on being able to delete a row on a full disk.
        shutOut(ofDevice(device.id), DEVICE_REVOKED, "device expired");
        hub.storageFailed(e);
        nextExpiry = Math.min(nextExpiry, Date.now() + 10_000);
      }
    }
    if (Number.isFinite(nextExpiry)) {
      expiryTimer = setTimeout(
        scheduleExpiry,
        Math.max(1, Math.min(2_000_000_000, nextExpiry - Date.now())),
      );
      expiryTimer.unref();
    }
  };
  const checkExpiry = () => {
    if (Date.now() >= nextExpiry) scheduleExpiry();
  };

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  const tooMany = (res: ServerResponse, retryAfterSec: number) => {
    res.writeHead(429, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "retry-after": String(retryAfterSec),
    });
    res.end(JSON.stringify({ message: "Trop de requêtes. Réessaie dans un instant." }));
  };

  const handleRequest = (req: IncomingMessage, res: ServerResponse) => {
    for (const [name, value] of Object.entries(securityHeaders(req.headers.host)))
      res.setHeader(name, value);
    if (!allowedHost(req.headers.host)) {
      dropRest(req);
      res.writeHead(421, { "content-type": "text/plain; charset=utf-8" });
      res.end("Ce nom ne désigne pas ce serveur MoonAgentic.");
      return;
    }
    checkExpiry();
    const given = bearerToken(req.headers.authorization);
    const remoteIp = req.socket.remoteAddress ?? "unknown";
    const clientKey = rateKey(req);
    const crossSite =
      !allowedWsOrigin(req.headers.origin, req.headers.host) ||
      req.headers["sec-fetch-site"] === "cross-site";
    // Requests from another site, or with no token at all, never consume the local API quota.
    const authGate = (): Who | undefined => {
      if (crossSite) {
        dropRest(req);
        res.writeHead(403).end();
        return undefined;
      }
      if (!given) {
        dropRest(req);
        res.writeHead(401).end();
        return undefined;
      }
      const limit = apiLimiter.take(clientKey);
      if (!limit.ok) {
        dropRest(req);
        tooMany(res, limit.retryAfterSec);
        return undefined;
      }
      const authLimit = authFailures.check(clientKey);
      if (!authLimit.ok) {
        dropRest(req);
        tooMany(res, authLimit.retryAfterSec);
        return undefined;
      }
      const who = identify(given);
      if (!who) {
        authFailures.record(clientKey);
        dropRest(req);
        res.writeHead(401).end();
        return undefined;
      }
      return who;
    };
    const requirePost = (drop = true): boolean => {
      if (req.method === "POST") return true;
      if (drop) dropRest(req);
      res.writeHead(405).end();
      return false;
    };
    const requireJsonPost = (message: string): boolean => {
      if (!requirePost()) return false;
      if (/^application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "")) return true;
      dropRest(req);
      json(res, 415, { message });
      return false;
    };
    if (req.url === "/api/revocation/ack") {
      if (crossSite) {
        dropRest(req);
        res.writeHead(403).end();
        return;
      }
      if (!requireJsonPost("Reçu attendu.")) return;
      const limit = apiLimiter.take(clientKey);
      if (!limit.ok) {
        dropRest(req);
        tooMany(res, limit.retryAfterSec);
        return;
      }
      void readJson(req, MAX_PAIR_BODY)
        .then((body) => {
          if (typeof body?.receipt === "string" && body.receipt.length === 43)
            revoked.confirm(body.receipt);
          res.writeHead(204).end();
        })
        .catch(() => res.writeHead(400).end());
      return;
    }
    if (req.url === "/api/auth") {
      if (!authGate()) return;
      res.writeHead(204).end();
      return;
    }
    if (req.url === WIDGET_PATH) {
      // The iPhone widgets: a paired device's token, reading only.
      if (!authGate()) return;
      if (req.method !== "GET") {
        dropRest(req);
        res.writeHead(405).end();
        return;
      }
      hub.widget().then(
        (data) => json(res, 200, data),
        (error: unknown) => {
          hub.storageFailed(error);
          if (!res.writableEnded) json(res, 500, { message: refusal(error) });
        },
      );
      return;
    }
    if (req.url === "/api/ws-ticket") {
      const who = authGate();
      if (!who || !requirePost(false)) return;
      json(res, 200, { ticket: issueWsTicket(who) });
      return;
    }
    if (req.url === COORDINATOR_PATH) {
      // Only a coordinator's bridge, started on this machine, comes here: never a browser,
      // never through the remote access. Its own token says which project it may touch;
      // the app's token opens nothing here.
      const from = req.socket.remoteAddress ?? "";
      if (!LOCAL.has(from) || req.headers["x-forwarded-for"] || req.headers.origin) {
        res.writeHead(403).end();
        return;
      }
      if (!requirePost(false)) return;
      const limit = coordLimiter.take(remoteIp);
      if (!limit.ok) return tooMany(res, limit.retryAfterSec);
      const authLimit = coordAuthFailures.check(remoteIp);
      if (!authLimit.ok) return tooMany(res, authLimit.retryAfterSec);
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BRIDGE_BODY) req.destroy();
        else chunks.push(chunk);
      });
      req.on("error", () => undefined);
      req.on("end", () => {
        let body: { tool?: unknown; args?: unknown; exchange?: unknown };
        try {
          const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            json(res, 400, { error: "Requête illisible." });
            return;
          }
          body = parsed as typeof body;
        } catch {
          json(res, 400, { error: "Requête illisible." });
          return;
        }
        if (body.exchange === true) {
          // The bridge's first words: what it was started with, for the token it will use.
          try {
            json(res, 200, { token: hub.coordinatorExchange(given ?? "") });
          } catch {
            coordAuthFailures.record(remoteIp);
            json(res, 401, { error: "Accès refusé." });
          }
          return;
        }
        const tool = typeof body.tool === "string" ? body.tool : "";
        const abort = new AbortController();
        res.once("close", () => {
          if (!res.writableEnded) abort.abort();
        });
        hub.coordinatorCall(given ?? "", tool, body.args, abort.signal).then(
          (result) => {
            if (!res.writableEnded) json(res, 200, { result });
          },
          (error: unknown) => {
            if (error instanceof CoordinatorRefused) coordAuthFailures.record(remoteIp);
            if (!res.writableEnded) {
              json(res, error instanceof CoordinatorRefused ? 401 : 400, {
                error: error instanceof Error ? error.message : String(error),
              });
            }
          },
        );
      });
      return;
    }
    if (req.url === HERMES_PATH) {
      // Only Hermes's bridge, started on this computer, comes here: never a browser, never
      // through the remote access. Its own access opens it; the app's token opens nothing here.
      const from = req.socket.remoteAddress ?? "";
      if (!LOCAL.has(from) || req.headers["x-forwarded-for"] || req.headers.origin) {
        dropRest(req);
        res.writeHead(403).end();
        return;
      }
      if (!requirePost()) return;
      const limit = coordLimiter.take(`hermes:${remoteIp}`);
      if (!limit.ok) return tooMany(res, limit.retryAfterSec);
      const authLimit = coordAuthFailures.check(`hermes:${remoteIp}`);
      if (!authLimit.ok) return tooMany(res, authLimit.retryAfterSec);
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_COORDINATOR_BODY) req.destroy();
        else chunks.push(chunk);
      });
      req.on("error", () => undefined);
      req.on("end", () => {
        let body: { tool?: unknown; args?: unknown };
        try {
          const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            json(res, 400, { error: "Requête illisible." });
            return;
          }
          body = parsed as typeof body;
        } catch {
          json(res, 400, { error: "Requête illisible." });
          return;
        }
        const tool = typeof body.tool === "string" ? body.tool : "";
        const abort = new AbortController();
        res.once("close", () => {
          if (!res.writableEnded) abort.abort();
        });
        hub.hermesCall(given ?? "", tool, body.args, abort.signal).then(
          (result) => {
            if (!res.writableEnded) json(res, 200, { result });
          },
          (error: unknown) => {
            if (error instanceof HermesRefused) coordAuthFailures.record(`hermes:${remoteIp}`);
            if (!res.writableEnded) {
              json(res, error instanceof HermesRefused ? 401 : 400, {
                error: error instanceof Error ? error.message : String(error),
              });
            }
          },
        );
      });
      return;
    }
    if (req.url === "/api/remote" || req.url === "/api/remote/token") {
      const who = authGate();
      if (!who) return;
      const renew = req.url === "/api/remote/token";
      if (req.method !== (renew ? "POST" : "GET")) {
        res.writeHead(405).end();
        return;
      }
      if (renew && !who.owner) return json(res, 403, { message: ONLY_ON_COMPUTER });
      if (renew) {
        const next = newToken();
        try {
          options.onTokenRenewed?.(next);
        } catch (error) {
          // The old token stays: one that a restart would forget must not be handed out.
          json(res, 500, { message: error instanceof Error ? error.message : String(error) });
          return;
        }
        token = next;
        // Every window still on the old token is shown out, once this one has the new one.
        // Those are the ones open now: one this window opens with the new token stays. Paired
        // devices have tokens of their own: they stay too.
        for (const [key, { who: w }] of wsTickets) if (w.owner) wsTickets.delete(key);
        // So do the addresses given to show artifacts and video attachments.
        hub.artifactLinks.forget((deviceId) => deviceId === undefined);
        hub.attachments.forgetTickets((deviceId) => deviceId === undefined);
        // And the browsers it subscribed to Web Push: the computer's own say so again when they
        // connect with the new token. The new token is in use from here: a database that
        // refuses this must not keep it from the window that asked for it.
        try {
          hub.push.forget((deviceId) => deviceId === undefined);
        } catch (error) {
          hub.storageFailed(error);
          console.error("Notifications des fenêtres de l'ancien jeton :", refusal(error));
        }
        const old = [...sockets].filter(([, w]) => w.owner).map(([socket]) => socket);
        // Detached at once so no heartbeat can mint a new ticket for an old owner socket before close.
        for (const socket of old) {
          sockets.delete(socket);
          spares.delete(socket);
        }
        res.once("close", () => {
          for (const socket of old) socket.close(TOKEN_RENEWED, "token renewed");
        });
        json(res, 200, { token });
        return;
      }
      const address = server.address();
      const listening = typeof address === "object" && address ? address : undefined;
      remote(listening?.address ?? "127.0.0.1", listening?.port ?? 0).then(
        (access) => json(res, 200, access),
        (error: unknown) =>
          json(res, 500, { message: error instanceof Error ? error.message : String(error) }),
      );
      return;
    }
    if (req.url === "/api/diagnostics") {
      const who = authGate();
      if (!who) return;
      if (req.method !== "GET") {
        res.writeHead(405).end();
        return;
      }
      if (!diagnostics) {
        return json(res, 503, { message: "Diagnostic indisponible sur ce serveur." });
      }
      diagnostics.buildReport().then(
        (report) => {
          if (!res.writableEnded) json(res, 200, report);
        },
        (error: unknown) => {
          if (!res.writableEnded) {
            json(res, 500, { message: error instanceof Error ? error.message : String(error) });
          }
        },
      );
      return;
    }
    if (req.url === "/api/log") {
      const who = authGate();
      if (!who || !requireJsonPost("Demande de journal attendue en JSON.")) return;
      void readJson(req, MAX_CLIENT_ERROR_BODY)
        .then((body) => {
          if (res.writableEnded) return;
          if (!diagnostics)
            return json(res, 503, { message: "Journal indisponible sur ce serveur." });
          // `{}` outside a thread, `{ threadId }` in one: anything else is a mistake, said so.
          const threadId = body?.threadId;
          if (
            !body ||
            (threadId !== undefined && (typeof threadId !== "string" || !threadId.trim()))
          ) {
            return json(res, 400, { message: "Demande de journal mal formée." });
          }
          const about = threadId ? hub.journalOf(threadId) : undefined;
          if (threadId && !about) return json(res, 404, { message: "Fil introuvable." });
          json(res, 200, {
            ...diagnostics.journal(about?.ids ?? [], hub.hasLockedProjects()),
            ...(about?.running ? { running: about.running } : {}),
          });
        })
        .catch((error: unknown) => {
          hub.storageFailed(error);
          if (!res.writableEnded) json(res, 500, { message: refusal(error) });
        });
      return;
    }
    if (req.url === "/api/activity") {
      const who = authGate();
      if (!who || !requireJsonPost("Demande d'historique attendue en JSON.")) return;
      void readJson(req, MAX_CLIENT_ERROR_BODY)
        .then((body) => {
          if (res.writableEnded) return;
          // `{}` for the newest lines, `{ before: { at, id } }` for those before one.
          const before: unknown = body?.before;
          const valid =
            before === undefined ||
            (typeof before === "object" &&
              before !== null &&
              typeof (before as { at?: unknown }).at === "number" &&
              Number.isFinite((before as { at: number }).at) &&
              typeof (before as { id?: unknown }).id === "string");
          if (!body || !valid)
            return json(res, 400, { message: "Demande d'historique mal formée." });
          json(res, 200, hub.activityPage(before as { at: number; id: string } | undefined));
        })
        .catch((error: unknown) => {
          hub.storageFailed(error);
          if (!res.writableEnded) json(res, 500, { message: refusal(error) });
        });
      return;
    }
    if (req.url === "/api/client-error") {
      const who = authGate();
      if (!who || !requireJsonPost("Rapport d'erreur attendu en JSON.")) return;
      void readJson(req, MAX_CLIENT_ERROR_BODY)
        .then((body) => {
          if (diagnostics && body) {
            const device = who.owner
              ? "ordinateur"
              : (devices.list().find((d) => d.id === who.deviceId)?.name ?? "appareil jumelé");
            diagnostics.recordClientError(body, device);
          }
          if (!res.writableEnded) res.writeHead(204).end();
        })
        .catch(() => {
          if (!res.writableEnded) res.writeHead(500).end();
        });
      return;
    }
    if (req.url === "/api/pair") {
      // A device with a code shown on the computer: the only call here without a token.
      if (crossSite) {
        dropRest(req);
        res.writeHead(403).end();
        return;
      }
      const limit = apiLimiter.take(clientKey);
      if (!limit.ok) {
        dropRest(req);
        return tooMany(res, limit.retryAfterSec);
      }
      const authLimit = authFailures.check(clientKey);
      if (!authLimit.ok) {
        dropRest(req);
        return tooMany(res, authLimit.retryAfterSec);
      }
      // JSON only: another site cannot send it without the browser asking first, which this
      // server never allows, so it cannot try codes from a page open on this computer.
      if (!requireJsonPost("Une demande d'appairage s'envoie en JSON.")) return;
      void readJson(req, MAX_PAIR_BODY).then((body) => {
        const code = typeof body?.code === "string" ? body.code : "";
        const name = typeof body?.name === "string" ? body.name : "";
        let paired: ReturnType<Devices["pair"]>;
        try {
          paired = devices.pair(code, name);
        } catch (error) {
          hub.storageFailed(error);
          return json(res, 409, { message: refusal(error) });
        }
        if (!paired) {
          authFailures.record(clientKey);
          return json(res, 401, {
            message: "Ce code ne marche pas : il a expiré ou a déjà servi. Demandes-en un nouveau.",
          });
        }
        hub.activity.device({ state: "paired", id: paired.device.id, name: paired.device.name });
        json(res, 200, paired);
      });
      return;
    }
    if (req.url === "/api/pair/start" || req.url?.startsWith("/api/devices")) {
      // Only the computer pairs and revokes devices: a phone that was lost cannot add others.
      const who = authGate();
      if (!who) return;
      if (!who.owner) return json(res, 403, { message: ONLY_ON_COMPUTER });
      if (req.url === "/api/pair/start" && req.method === "POST") {
        return json(res, 200, devices.startPairing());
      }
      if (req.url === "/api/devices" && req.method === "GET") {
        return json(res, 200, report());
      }
      if (
        (req.url === "/api/devices/expiry" || req.url === "/api/devices/revoke") &&
        req.method === "POST"
      ) {
        void readJson(req, MAX_PAIR_BODY)
          .then((body) => {
            const id = typeof body?.id === "string" ? body.id : "";
            if (req.url === "/api/devices/expiry") {
              const at = body?.expiresAt;
              if ((at !== null && typeof at !== "number") || !devices.setExpiry(id, at))
                return json(res, 400, { message: "Appareil inconnu ou expiration invalide." });
            } else if (!revoke(id, false)) {
              return json(res, 404, { message: "Cet appareil n'est plus là." });
            }
            scheduleExpiry();
            json(res, 200, report());
          })
          .catch((error: unknown) => {
            hub.storageFailed(error);
            if (!res.writableEnded) json(res, 500, { message: refusal(error) });
          });
        return;
      }
      const known = [
        "/api/pair/start",
        "/api/devices",
        "/api/devices/expiry",
        "/api/devices/revoke",
      ];
      res.writeHead(known.includes(req.url ?? "") ? 405 : 404).end();
      return;
    }
    const asked = parseUrl(req.url ?? "/")?.pathname ?? "";
    if (asked.startsWith(`${ARTIFACTS_PATH}/`)) {
      // An artifact shown in the app (inside a sandboxed iframe with an opaque origin):
      // its short-lived ticket in the URL is the permission, not same-origin headers.
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405).end();
        return;
      }
      const notFound = () => void res.writeHead(404, { "cache-control": "no-store" }).end();
      const [ticket, ...rest] = asked.slice(ARTIFACTS_PATH.length + 1).split("/");
      // An address never given costs a look in a table, and counts against nothing.
      if (!ticket || !hub.artifactLinks.known(ticket)) return notFound();
      const limit = artifactLimiter.take(ticket);
      if (!limit.ok) return tooMany(res, limit.retryAfterSec);
      let file: string;
      try {
        const parts = rest.map(decodeURIComponent);
        // A part may not hide a separator of its own.
        if (!ticket || !parts.length || parts.some((p) => !p || /[\\/]/.test(p))) return notFound();
        file = parts.join("/");
      } catch {
        return notFound();
      }
      void hub.artifactLinks.resolve(ticket, file).then(
        (found) => {
          if (!found) return notFound();
          for (const [name, value] of Object.entries(
            artifactHeaders(found.type, hub.artifactLibraries()),
          ))
            res.setHeader(name, value);
          res.removeHeader("x-frame-options");
          res.writeHead(200, { "content-type": found.type, "content-length": found.size });
          if (req.method === "HEAD") return void res.end();
          const stream = createReadStream(found.file);
          stream.on("error", () => res.destroy());
          res.on("close", () => stream.destroy());
          stream.pipe(res);
        },
        () => (res.headersSent ? res.destroy() : notFound()),
      );
      return;
    }
    const botFiles = BOT_FILES.exec(asked);
    if (botFiles) {
      // A photo, a video or any file sent to a bot: written in its folder, under « Reçus ».
      if (!authGate() || !requirePost()) return;
      const tooLarge = `Fichier trop lourd : ${MAX_BOT_FILE_BYTES / 1024 / 1024 / 1024} Go au plus.`;
      if (Number(req.headers["content-length"] ?? 0) > MAX_BOT_FILE_BYTES) {
        json(res, 413, { message: tooLarge });
        dropRest(req);
        return;
      }
      let botId: string;
      try {
        botId = decodeURIComponent(botFiles[1]!);
      } catch {
        json(res, 404, { message: "Ce bot n'existe plus." });
        dropRest(req);
        return;
      }
      if (hub.lockedBot(botId)) {
        json(res, 403, { message: "Ce projet est verrouillé : saisis le code pour l'ouvrir." });
        dropRest(req);
        return;
      }
      let target: ReturnType<Hub["bots"]["incoming"]>;
      try {
        let name = "";
        try {
          name = decodeURIComponent(String(req.headers["x-file-name"] ?? ""));
        } catch {
          // A name that cannot be read: « fichier ».
        }
        target = hub.bots.incoming(botId, name);
      } catch (error) {
        json(res, 404, { message: error instanceof Error ? error.message : String(error) });
        dropRest(req);
        return;
      }
      let size = 0;
      // A sender that gave no length, or a false one, is cut once it goes past the limit.
      const limit = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          size += chunk.length;
          if (size > MAX_BOT_FILE_BYTES) done(new Error(tooLarge));
          else done(null, chunk);
        },
      });
      const out = createWriteStream(target.temp, { flags: "wx", mode: 0o600 });
      const abortUpload = () => {
        out.destroy();
        target.abort();
        if (!out.closed) out.once("close", () => target.abort());
      };
      pipeline(req, limit, out)
        .then(
          () => {
            try {
              json(res, 201, target.finish());
            } catch (error) {
              abortUpload();
              json(res, 500, { message: error instanceof Error ? error.message : String(error) });
            }
          },
          (error: unknown) => {
            abortUpload();
            if (!res.writableEnded && !res.destroyed) {
              json(res, size > MAX_BOT_FILE_BYTES ? 413 : 500, {
                message: error instanceof Error ? error.message : String(error),
              });
            }
          },
        )
        .catch(() => undefined);
      return;
    }
    if (asked === ATTACHMENTS_PATH || asked.startsWith(`${ATTACHMENTS_PATH}/`)) {
      const parts = asked.slice(ATTACHMENTS_PATH.length).split("/").filter(Boolean);
      // Short-lived opaque playback ticket for `<video src>` streaming with HTTP Range without
      // putting the bearer token in the URL. Checked against `/lock` (`hub.imagesShown`) on every
      // request so locking a project cuts off playback immediately.
      if (parts.length === 2 && parts[0] === "t") {
        if (crossSite) {
          res.writeHead(403).end();
          return;
        }
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.writeHead(405).end();
          return;
        }
        const resolved = hub.attachments.resolveTicket(parts[1]!);
        const found =
          resolved && hub.imagesShown(resolved.threadId)
            ? hub.attachments.find(resolved.threadId, resolved.id)
            : undefined;
        if (!found) {
          res.writeHead(404, { "cache-control": "no-store" }).end();
          return;
        }
        serveMediaFile(req, res, found.file, found.image.mime, found.image.size);
        return;
      }

      // All other attachment routes require authentication.
      const who = authGate();
      if (!who) return;
      const refused = (error: unknown) => {
        if (res.writableEnded || res.destroyed) return;
        if (error instanceof AttachmentRefused) json(res, error.status, { message: error.message });
        else json(res, 500, { message: error instanceof Error ? error.message : String(error) });
      };

      if (parts.length === 1 && parts[0] === "resume") {
        const device = who.owner ? "owner" : who.deviceId;
        const key = String(req.headers["x-upload-key"] ?? "");
        try {
          if (req.method === "GET")
            return json(res, 200, hub.attachments.transferStatus(device, key));
          if (req.method === "DELETE") {
            hub.attachments.cancelTransfer(device, key);
            res.writeHead(204).end();
            return;
          }
          if (req.method !== "POST") {
            res.writeHead(405).end();
            return;
          }
          const length = Number(req.headers["content-length"]);
          if (length > UPLOAD_CHUNK) throw new AttachmentRefused("Fragment trop grand.", 413);
          let name = "";
          try {
            name = decodeURIComponent(String(req.headers["x-file-name"] ?? ""));
          } catch {
            // Unreadable filename falls back to a generated name for the file type.
          }
          const options = {
            name,
            total: Number(req.headers["x-upload-total"]),
            offset: Number(req.headers["x-upload-offset"]),
            digest: String(req.headers["x-upload-sha256"] ?? ""),
          };
          const chunks: Buffer[] = [];
          let size = 0;
          const keep = (chunk: Buffer) => {
            size += chunk.length;
            if (size <= UPLOAD_CHUNK) {
              chunks.push(chunk);
              return;
            }
            chunks.length = 0;
            req.off("data", keep);
            refused(new AttachmentRefused("Fragment trop grand.", 413));
            dropRest(req);
          };
          req.on("data", keep);
          req.on("error", () => undefined);
          req.on("end", () => {
            if (size > UPLOAD_CHUNK) return;
            void hub.attachments
              .receiveChunk(device, key, options, Buffer.concat(chunks))
              .then((progress) => {
                if (!res.writableEnded && !res.destroyed) json(res, 200, progress);
              }, refused);
          });
        } catch (error) {
          dropRest(req);
          refused(error);
        }
        return;
      }

      const draftKey = req.headers["x-draft-key"];
      const device = who.owner ? "owner" : who.deviceId;
      if (parts.length === 0 && req.method === "DELETE" && typeof draftKey === "string") {
        try {
          hub.attachments.cancelDraft(device, draftKey);
          res.writeHead(204).end();
        } catch (error) {
          refused(error);
        }
        return;
      }
      if (parts.length === 0 && req.method === "POST") {
        const rawLength = req.headers["content-length"];
        const contentLength = rawLength !== undefined ? Number(rawLength) : undefined;
        if (
          contentLength !== undefined &&
          Number.isFinite(contentLength) &&
          contentLength > MAX_VIDEO_BYTES
        ) {
          refused(
            new AttachmentRefused(
              `Vidéo trop lourde : ${MAX_VIDEO_BYTES / 1024 / 1024} Mo au plus.`,
              413,
            ),
          );
          dropRest(req, REFUSED_FILE_DRAIN_BYTES);
          return;
        }
        let name: string | undefined;
        try {
          name = decodeURIComponent(String(req.headers["x-file-name"] ?? "")) || undefined;
        } catch {
          // A name that cannot be read: one is made up from the kind of file.
        }
        const upload =
          typeof draftKey === "string"
            ? hub.attachments.addDraftStream(device, draftKey, req, { name, contentLength })
            : hub.attachments.addStream(req, { name, contentLength });
        upload.then(
          (ref) => {
            if (!res.writableEnded && !res.destroyed) json(res, 201, ref);
          },
          (error: unknown) => {
            dropRest(req, REFUSED_FILE_DRAIN_BYTES);
            refused(error);
          },
        );
        return;
      }

      if (parts.length === 2 && parts[1] === "frame" && req.method === "POST") {
        const kind = String(req.headers["x-frame-kind"] ?? "");
        if (kind !== "poster" && kind !== "sheet" && kind !== "key") {
          refused(new AttachmentRefused("Type d'image d'aperçu invalide.", 400));
          dropRest(req);
          return;
        }
        const rawAt = req.headers["x-frame-at"];
        const parsedAt = rawAt !== undefined ? Number(rawAt) : undefined;
        const at =
          parsedAt !== undefined && Number.isFinite(parsedAt) && parsedAt >= 0
            ? parsedAt
            : undefined;
        let meta: VideoMetaPatch | undefined;
        if (req.headers["x-video-meta"]) {
          try {
            const parsed: unknown = JSON.parse(
              decodeURIComponent(String(req.headers["x-video-meta"])),
            );
            if (parsed && typeof parsed === "object") meta = parsed as VideoMetaPatch;
          } catch {
            // Ignore malformed optional metadata header.
          }
        }
        if (Number(req.headers["content-length"] ?? 0) > MAX_SIDECAR_FRAME_BYTES) {
          refused(new AttachmentRefused("Image d'aperçu trop lourde.", 413));
          dropRest(req);
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        const keep = (chunk: Buffer) => {
          size += chunk.length;
          if (size <= MAX_SIDECAR_FRAME_BYTES) return void chunks.push(chunk);
          chunks.length = 0;
          req.off("data", keep);
          refused(new AttachmentRefused("Image d'aperçu trop lourde.", 413));
          dropRest(req);
        };
        req.on("data", keep);
        req.on("error", () => undefined);
        req.on("end", () => {
          if (size > MAX_SIDECAR_FRAME_BYTES) return;
          try {
            const updated = hub.attachments.addFrame(parts[0]!, Buffer.concat(chunks), {
              kind,
              at,
              meta,
            });
            json(res, 200, updated);
          } catch (error) {
            refused(error);
          }
        });
        return;
      }

      if (parts.length === 1 && req.method === "DELETE") {
        // Taken off the message before it was sent; one already sent belongs to its thread.
        hub.attachments.discard(parts[0]!);
        res.writeHead(204).end();
        return;
      }

      if (parts.length === 3 && parts[2] === "ticket" && req.method === "POST") {
        const found = hub.imagesShown(parts[0]!)
          ? hub.attachments.find(parts[0]!, parts[1]!)
          : undefined;
        if (!found) {
          res.writeHead(404, { "cache-control": "no-store" }).end();
          return;
        }
        const { ticket, expiresAt } = hub.attachments.issueTicket(
          parts[0]!,
          parts[1]!,
          who.owner ? undefined : who.deviceId,
        );
        json(res, 200, { url: `${ATTACHMENTS_PATH}/t/${ticket}`, expiresAt });
        return;
      }

      if (parts.length === 2 && (req.method === "GET" || req.method === "HEAD")) {
        // A locked project's attachments stay on this computer, like the rest of its threads.
        const found = hub.imagesShown(parts[0]!)
          ? hub.attachments.find(parts[0]!, parts[1]!)
          : undefined;
        if (!found) {
          res.writeHead(404, { "cache-control": "no-store" }).end();
          return;
        }
        serveMediaFile(req, res, found.file, found.image.mime, found.image.size);
        return;
      }

      if (parts.length === 3 && (req.method === "GET" || req.method === "HEAD")) {
        const frame = hub.imagesShown(parts[0]!)
          ? hub.attachments.findFrame(parts[0]!, parts[1]!, parts[2]!)
          : undefined;
        if (!frame) {
          res.writeHead(404, { "cache-control": "no-store" }).end();
          return;
        }
        serveMediaFile(req, res, frame.file, frame.mime, frame.size);
        return;
      }

      res.writeHead(parts.length <= 3 ? 405 : 404).end();
      return;
    }
    if (!webDir) {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405).end();
      return;
    }
    if (req.url === "/api/build") {
      // Which version of the app is built here, so a tab opened before an update offers to
      // reload. It says no more than the page itself, which anyone reaching the server reads.
      if (req.method === "HEAD") {
        res
          .writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
          .end();
        return;
      }
      json(res, 200, { id: buildId(webDir) });
      return;
    }
    const file = staticFile(webDir, req.url ?? "/");
    if (!file) {
      res.writeHead(400).end();
      return;
    }
    if (file === MISSING) {
      res.writeHead(404, { "cache-control": "no-store" }).end();
      return;
    }
    const ext = path.extname(file);
    const immutable = file.includes(`${path.sep}assets${path.sep}`);
    const compressible = COMPRESSIBLE.has(ext);
    const encoding = compressible ? pickEncoding(req.headers["accept-encoding"]) : undefined;
    const headers: Record<string, string | number> = {
      "content-type": TYPES[ext] ?? "application/octet-stream",
      // The page is never kept: an iPhone app on the home screen that kept an old one
      // would ask for files a newer build no longer has.
      "cache-control": immutable
        ? "public, max-age=31536000, immutable"
        : ext === ".html"
          ? "no-store"
          : "no-cache",
    };
    if (compressible) headers["vary"] = "Accept-Encoding";
    if (encoding) headers["content-encoding"] = encoding;

    let cacheKey: string | undefined;
    if (encoding) {
      const stat = statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) {
        res.writeHead(404, { "cache-control": "no-store" }).end();
        return;
      }
      if (stat.size <= MAX_COMPRESSED_ASSET_BYTES) {
        // Keyed by path, mtime, size and encoding so even non-immutable files (`index.html`,
        // `/boot.js`) are compressed once per build while still sending `no-store`/`no-cache`.
        cacheKey = `${file}\0${stat.mtimeMs}:${stat.size}\0${encoding}`;
        const cached = compressedAssets.get(cacheKey);
        if (cached) {
          res.writeHead(200, { ...headers, "content-length": cached.byteLength });
          if (req.method === "HEAD") res.end();
          else res.end(cached);
          return;
        }
      }
    }

    const stream = createReadStream(file);
    // A file that vanished or cannot be read ends this response, not the server.
    stream.on("error", () => res.destroy());
    // A reader who leaves before the end would otherwise leave the file open.
    res.on("close", () => stream.destroy());
    stream.once("open", () => {
      if (req.method === "HEAD") {
        stream.destroy();
        res.writeHead(200, headers);
        res.end();
        return;
      }
      if (!encoding) {
        res.writeHead(200, headers);
        stream.pipe(res);
        return;
      }
      const zip =
        encoding === "br"
          ? createBrotliCompress({ params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } })
          : createGzip({ level: 6 });
      let completed = false;
      let aborted = false;
      const chunks: Buffer[] | undefined = cacheKey ? [] : undefined;
      let total = 0;
      stream.on("error", () => {
        aborted = true;
        zip.destroy();
      });
      zip.on("error", () => {
        aborted = true;
        stream.destroy();
        res.destroy();
      });
      res.on("close", () => {
        if (!completed) {
          aborted = true;
          zip.destroy();
        }
      });
      res.writeHead(200, headers);
      stream.pipe(zip).pipe(res);
      if (chunks) {
        zip.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total <= MAX_COMPRESSED_ASSET_BYTES) chunks.push(chunk);
          else chunks.length = 0;
        });
      }
      zip.on("end", () => {
        completed = true;
        if (!aborted && cacheKey && chunks && total > 0 && total <= MAX_COMPRESSED_ASSET_BYTES) {
          if (!compressedAssets.has(cacheKey) && compressedAssets.size >= MAX_COMPRESSED_ASSETS) {
            compressedAssets.delete(compressedAssets.keys().next().value!);
          }
          compressedAssets.set(cacheKey, Buffer.concat(chunks, total));
        }
      });
    });
  };

  const server = createServer((req, res) => {
    try {
      handleRequest(req, res);
    } catch (error) {
      console.error("Requête HTTP :", error);
      if (!res.headersSent) res.writeHead(500, { "cache-control": "no-store" }).end();
      else res.destroy();
    }
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    // Large snapshots, timelines and diffs compress sharply. Which messages are compressed is
    // decided at each send (`WS_COMPRESS_FROM`), not by `threshold` here.
    perMessageDeflate: true,
  });
  /** Connections open and being opened, by whom: "owner", or a device's id. */
  const open = new Map<string, number>();
  const upgrading = new Map<string, number>();
  // A phone that left the network never says goodbye: a connection that does not answer a
  // ping by the next one is closed, so nothing is kept for a window that is gone.
  const alive = new WeakSet<WebSocket>();
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
  // A connection that died without a word is replaced without asking for a ticket: the
  // browser would send that on a connection it kept, which may have died too. Each open one
  // holds the next ticket, renewed once a pong proves it is still alive, so a dead socket
  // never loses the last ticket it received.
  const spareTtlMs = 2 * heartbeatMs;
  const giveSpare = (ws: WebSocket) => {
    const who = sockets.get(ws);
    if (!who || ws.readyState !== ws.OPEN) return;
    const before = spares.get(ws);
    if (before !== undefined) wsTickets.delete(before);
    const ticket = issueWsTicket(who, spareTtlMs);
    spares.set(ws, ticket);
    // A secret never goes through the compressed stream, where its length next to text someone
    // else chose could give it away.
    ws.send(JSON.stringify({ type: "ws.ticket", ticket, ttlMs: spareTtlMs }), { compress: false });
  };
  /**
   * Actions whose order matters to the client (`setArchived` before `send`): serialized per
   * socket without blocking behind slow read requests (`artifacts.list`, `workspace.review`…).
   * `ping` is intentionally excluded so a slow ordered action (such as resolving a thread with a
   * worktree on Windows) never starves the client's liveness/confirm `pong`; because WebSocket
   * frames arrive in TCP order, every action sent before a `ping` is already received and queued
   * when `ping` is answered.
   */
  const ORDERED_ON_SOCKET = new Set([
    "thread.send",
    "thread.setArchived",
    "thread.cancel",
    "thread.resume",
    "permission.respond",
    "question.respond",
  ]);
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, heartbeatMs);
  heartbeat.unref();
  server.on("upgrade", (req, socket, head) => {
    // Node strips its HTTP socket error listener before emitting "upgrade". Catch resets
    // right away so early rejections (`socket.end(...)`) cannot trigger uncaughtException.
    const onEarlyError = () => socket.destroy();
    socket.on("error", onEarlyError);
    // Destroy rejected upgrade sockets once the HTTP response flushes, as `ws` does: Node no
    // longer enforces HTTP idle timeouts after emitting "upgrade", so half-open clients would
    // otherwise keep sockets alive forever.
    const rejectUpgrade = (response: string) => {
      socket.once("finish", () => socket.destroy());
      socket.end(response);
    };
    try {
      const url = parseUrl(req.url ?? "/");
      if (url?.pathname !== "/ws") {
        rejectUpgrade("HTTP/1.1 401 Unauthorized\r\n\r\n");
        return;
      }
      if (!allowedHost(req.headers.host)) {
        rejectUpgrade("HTTP/1.1 421 Misdirected Request\r\n\r\n");
        return;
      }
      if (!allowedWsOrigin(req.headers.origin, req.headers.host)) {
        rejectUpgrade("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
      const clientKey = rateKey(req);
      const limit = wsLimiter.take(clientKey);
      if (!limit.ok) {
        rejectUpgrade(
          `HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${limit.retryAfterSec}\r\n\r\n`,
        );
        return;
      }
      const authLimit = authFailures.check(clientKey);
      if (!authLimit.ok) {
        rejectUpgrade(
          `HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${authLimit.retryAfterSec}\r\n\r\n`,
        );
        return;
      }
      checkExpiry();
      const who =
        consumeWsTicket(url.searchParams.get("ticket")) ??
        identify(bearerToken(req.headers.authorization));
      if (!who) {
        authFailures.record(clientKey);
        rejectUpgrade("HTTP/1.1 401 Unauthorized\r\n\r\n");
        return;
      }
      // The computer has its places, each device its own few: one device cannot take them all.
      const whose = who.owner ? "owner" : who.deviceId;
      const held = (open.get(whose) ?? 0) + (upgrading.get(whose) ?? 0);
      let devicesHeld = 0;
      for (const [key, n] of open) if (key !== "owner") devicesHeld += n;
      for (const [key, n] of upgrading) if (key !== "owner") devicesHeld += n;
      if (who.owner ? held >= maxClients : held >= maxPerDevice || devicesHeld >= maxClients) {
        rejectUpgrade("HTTP/1.1 503 Service Unavailable\r\n\r\n");
        return;
      }
      const count = (map: Map<string, number>, by: number) => {
        const n = (map.get(whose) ?? 0) + by;
        if (n > 0) map.set(whose, n);
        else map.delete(whose);
      };
      count(upgrading, 1);
      let settled = false;
      const finishUpgrade = () => {
        if (settled) return;
        settled = true;
        count(upgrading, -1);
        socket.off("close", finishUpgrade);
        socket.off("error", finishUpgrade);
      };
      socket.once("close", finishUpgrade);
      socket.once("error", finishUpgrade);
      wss.handleUpgrade(req, socket, head, (ws) => {
        finishUpgrade();
        // A broken connection closes on its own; without a listener its error would stop the server.
        ws.on("error", () => ws.terminate());
        socket.off("error", onEarlyError);
        count(open, 1);
        ws.once("close", () => count(open, -1));
        const ua =
          typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined;
        const client: Client = {
          send: (message: ServerMessage) => {
            requests.answered(whose, message);
            sendOrCut(ws, JSON.stringify(message), maxBuffered);
          },
          // A ping is written after all that was sent before it, the compressed messages too.
          flushed: () =>
            new Promise<void>((resolve) => {
              if (ws.readyState !== ws.OPEN) resolve();
              else ws.ping(undefined, undefined, () => resolve());
            }),
          ...(who.owner ? {} : { deviceId: who.deviceId }),
          source: () =>
            describeClientSource(
              who,
              ua,
              who.owner ? undefined : devices.list().find((d) => d.id === who.deviceId)?.name,
            ),
        };
        const disconnect = hub.connect(client);
        sockets.set(ws, who);
        // Its last ticket stays good until it expires: it is for the connection that follows.
        ws.on("close", () => {
          sockets.delete(ws);
          spares.delete(ws);
        });
        giveSpare(ws);
        alive.add(ws);
        ws.on("pong", () => {
          if (alive.has(ws)) return;
          alive.add(ws);
          giveSpare(ws);
        });
        ws.on("close", disconnect);
        let ordered = Promise.resolve();
        ws.on("message", (data) => {
          // Shut out (device revoked, token renewed), it is closing: `ws` still hands over what
          // arrives until the other side answers the close, up to 30 s, and none of it is done.
          checkExpiry();
          if (!sockets.has(ws)) return;
          const decoded = decode(data.toString());
          if ("error" in decoded) {
            client.send(decoded.error);
            return;
          }
          const message = decoded.message;
          const requestId = "requestId" in message ? message.requestId : undefined;
          const memoryId =
            requestId && message.type !== "reading.list" && message.type !== "reading.resume"
              ? requestId
              : undefined;
          // Asked again by a page whose connection died before the answer: answered, not redone.
          if (
            memoryId &&
            !requests.take(whose, memoryId, client, hub.requestProjects?.(message) ?? [])
          ) {
            return;
          }
          const run = () => {
            checkExpiry();
            if (!sockets.has(ws)) {
              if (memoryId) requests.done(whose, memoryId);
              return Promise.resolve();
            }
            return hub
              .handle(client, message)
              .catch((error: unknown) => {
                client.send({
                  type: "error",
                  ...(requestId ? { requestId } : {}),
                  message: error instanceof Error ? error.message : String(error),
                });
              })
              .finally(() => {
                if (memoryId) requests.done(whose, memoryId);
              });
          };
          if (ORDERED_ON_SOCKET.has(message.type)) ordered = ordered.then(run);
          else void run();
        });
      });
    } catch (error) {
      console.error("Upgrade WebSocket :", error);
      socket.destroy();
    }
  });
  // A coordinator's bridge runs on this machine: it reaches the server on the loopback.
  server.on("listening", () => {
    scheduleExpiry();
    const address = server.address();
    if (typeof address === "object" && address) {
      // Listening on the IPv6 loopback alone, nothing answers on 127.0.0.1.
      const host =
        address.address === "::1"
          ? "[::1]"
          : address.address === "::" || address.address === "0.0.0.0" || LOCAL.has(address.address)
            ? "127.0.0.1"
            : undefined;
      // Bound to one outside address only: no loopback to answer on, so no coordinator tools.
      hub.coordinatorUrl = host ? `http://${host}:${address.port}` : undefined;
    }
  });
  server.on("close", () => {
    clearInterval(heartbeat);
    clearTimeout(expiryTimer);
    wsTickets.clear();
    compressedAssets.clear();
    wss.close();
  });
  return server;
}
