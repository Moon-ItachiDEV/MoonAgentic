// The images and videos sent with a message: kept on this machine, each with the thread it
// was sent in. Videos stream directly to disk and keep lightweight pre-extracted frames beside
// them so every agent (Claude, Codex, Antigravity) can inspect them fast without extra deps.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  createWriteStream,
  appendFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  ATTACHMENT_TYPES,
  UPLOAD_CHUNK,
  type UploadProgress,
  type AttachmentType,
  IMAGE_TYPES,
  type ImageRef,
  type ImageType,
  isVideoMime,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_MESSAGE,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_FRAMES,
  type VideoFrameRef,
  type VideoType,
} from "@moonagentic/protocol";
import { formatTimestamp } from "./video.ts";

/** An image an agent takes inside the message itself; a larger one is given as a file. */
export const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;
/** Largest pre-extracted sidecar frame (poster, contact sheet, or keyframe) kept per video. */
export const MAX_SIDECAR_FRAME_BYTES = 2 * 1024 * 1024;
/** How long an attachment sent to the server waits for its message before it is thrown away. */
export const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
/** How many attachments may wait for their message at once. */
export const MAX_PENDING = 64;
/** How many receipts of transfers already over are kept, so that none is sent twice. */
export const MAX_RECEIPTS = MAX_PENDING * 16;
const DRAFT_CANCEL_MS = 2 * 60_000;
interface DraftTransfer {
  cancelled: boolean;
  expires: number;
  id?: string;
}
/** How long a short-lived playback ticket works for `<video>` streaming. */
export const PLAYBACK_TICKET_TTL_MS = 10 * 60_000;
const MAX_PLAYBACK_TICKETS = 256;

/** Where attachments wait until the message they go with is sent. */
const PENDING = "pending";
interface Receipt {
  mime: AttachmentType;
  name: string;
  total: number;
  digest: string;
  expires: number;
}
/** The ids this module makes, and the thread ids it files attachments under: never a path. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;

/** A refusal the user can do something about: said as it is, with its HTTP status. */
export class AttachmentRefused extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * What kind of image the bytes are, read from the bytes themselves: what the browser or the
 * file's name says is never trusted. SVG is left out on purpose, as it can carry scripts.
 */
export function sniffImage(bytes: Uint8Array): ImageType | undefined {
  const starts = (...head: number[]) =>
    bytes.length >= head.length && head.every((byte, i) => bytes[i] === byte);
  const ascii = (at: number, word: string) =>
    bytes.length >= at + word.length &&
    [...word].every((letter, i) => bytes[at + i] === letter.charCodeAt(0));
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (ascii(0, "GIF87a") || ascii(0, "GIF89a")) return "image/gif";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  return undefined;
}

/** ISO Base Media `ftyp` brands that identify still images (HEIC/AVIF/JP2), not videos. */
const IMAGE_FTYP_BRANDS = new Set([
  "heic",
  "heix",
  "heim",
  "heis",
  "hevc",
  "hevx",
  "mif1",
  "msf1",
  "avif",
  "avis",
  "jp2 ",
  "jpx ",
  "CRX ",
]);

/**
 * What kind of video the bytes are (MP4, WebM, QuickTime MOV), read from the container magic
 * bytes themselves. Rejects still-image ISOBMFF containers such as HEIC/AVIF.
 */
export function sniffVideo(bytes: Uint8Array): VideoType | undefined {
  // WebM: EBML header (1A 45 DF A3) with DocType "webm" in the opening header.
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    const head = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 64)));
    if (head.includes("webm")) return "video/webm";
    return undefined;
  }
  // MP4 / QuickTime MOV: ISOBMFF `ftyp` box at offset 4.
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 && // f
    bytes[5] === 0x74 && // t
    bytes[6] === 0x79 && // y
    bytes[7] === 0x70 // p
  ) {
    const boxSize = ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
    if (boxSize !== 0 && (boxSize < 12 || boxSize > 1024)) return undefined;
    const brandBytes = bytes.subarray(8, 12);
    if (!brandBytes.every((b) => b >= 0x20 && b <= 0x7e)) return undefined;
    const brand = String.fromCharCode(...brandBytes);
    if (IMAGE_FTYP_BRANDS.has(brand)) return undefined;
    if (brand === "qt  ") return "video/quicktime";
    return "video/mp4";
  }
  return undefined;
}

/** What kind of image or video the bytes are, read from magic bytes alone. */
export function sniffAttachment(bytes: Uint8Array): AttachmentType | undefined {
  return sniffImage(bytes) ?? sniffVideo(bytes);
}

const EXTENSION: Record<AttachmentType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

const maxBytesFor = (type: AttachmentType) =>
  isVideoMime(type) ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;

const tooLargeError = (type: AttachmentType) =>
  new AttachmentRefused(
    isVideoMime(type)
      ? `Vidéo trop lourde : ${MAX_VIDEO_BYTES / 1024 / 1024} Mo au plus.`
      : `Image trop lourde : ${MAX_IMAGE_BYTES / 1024 / 1024} Mo au plus.`,
    413,
  );

/** A name fit to show and to hand to an agent: no folder, no control character, not too long. */
export function cleanName(given: string | undefined, type: AttachmentType): string {
  const base = (given ?? "")
    .replace(/[\\/]/g, " ")
    // oxlint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 120);
  const fallback = isVideoMime(type) ? "video" : "image";
  return base || `${fallback}.${EXTENSION[type]}`;
}

export interface VideoMetaPatch {
  duration?: number | undefined;
  width?: number | undefined;
  height?: number | undefined;
  hasAudio?: boolean | undefined;
}

interface StoredAbout {
  name?: string;
  mime?: string;
  duration?: number;
  width?: number;
  height?: number;
  hasAudio?: boolean;
  frames?: VideoFrameRef[];
}

function cleanMeta(meta: VideoMetaPatch | undefined): VideoMetaPatch {
  if (!meta) return {};
  const out: VideoMetaPatch = {};
  if (typeof meta.duration === "number" && Number.isFinite(meta.duration) && meta.duration > 0) {
    out.duration = Math.round(meta.duration * 10) / 10;
  }
  if (typeof meta.width === "number" && Number.isFinite(meta.width) && meta.width > 0) {
    out.width = Math.round(meta.width);
  }
  if (typeof meta.height === "number" && Number.isFinite(meta.height) && meta.height > 0) {
    out.height = Math.round(meta.height);
  }
  if (typeof meta.hasAudio === "boolean") out.hasAudio = meta.hasAudio;
  return out;
}

function validFrames(raw: unknown): VideoFrameRef[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: VideoFrameRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const f = item as Partial<VideoFrameRef>;
    if (
      typeof f.id === "string" &&
      SAFE_NAME.test(f.id) &&
      (f.kind === "poster" || f.kind === "sheet" || f.kind === "key")
    ) {
      out.push({
        id: f.id,
        kind: f.kind,
        ...(typeof f.at === "number" && Number.isFinite(f.at) && f.at >= 0
          ? { at: Math.round(f.at * 10) / 10 }
          : {}),
      });
    }
  }
  return out.length ? out : undefined;
}

export class Attachments {
  private readonly dir: string;
  private readonly now: () => number;
  private readonly tickets = new Map<
    string,
    { threadId: string; id: string; deviceId?: string; expiresAt: number }
  >();

  constructor(dir: string, now: () => number = Date.now) {
    this.dir = dir;
    this.now = now;
  }

  private folder(threadId: string): string {
    if (!SAFE_NAME.test(threadId)) throw new AttachmentRefused("Fichier introuvable.", 404);
    return path.join(this.dir, threadId);
  }

  /**
   * The files of an attachment: its bytes, its metadata JSON, and for videos an optional
   * folder holding pre-extracted sidecar JPEG frames (poster, contact sheet, keyframes).
   */
  private files(
    folder: string,
    id: string,
    type: AttachmentType,
  ): { bytes: string; about: string; framesDir: string } {
    if (!SAFE_NAME.test(id)) throw new AttachmentRefused("Fichier introuvable.", 404);
    return {
      bytes: path.join(folder, `${id}.${EXTENSION[type]}`),
      about: path.join(folder, `${id}.json`),
      framesDir: path.join(folder, `${id}.frames`),
    };
  }

  /** Every file or sidecar folder an attachment of this id may have left in `folder`. */
  private allFiles(folder: string, id: string): string[] {
    if (!SAFE_NAME.test(id)) return [];
    return [
      path.join(folder, `${id}.json`),
      path.join(folder, `${id}.frames`),
      ...Object.values(EXTENSION).map((ext) => path.join(folder, `${id}.${ext}`)),
    ];
  }

  /**
   * The files waiting here, a transfer left halfway included. A receipt alone is not one: it
   * outlives its file, once sent, cancelled or refused.
   */
  private pendingCount(folder: string): number {
    return readdirSync(folder).filter(
      (file) => !file.endsWith(".json") && !file.endsWith(".tmp") && !file.endsWith(".frames"),
    ).length;
  }

  /** Makes room for one more receipt: the oldest whose file waits here no more go first. */
  private trimReceipts(folder: string): void {
    const names = new Set(readdirSync(folder));
    const over = [...names].filter((name) => {
      if (!name.endsWith(".receipt.json")) return false;
      const id = name.slice(0, -".receipt.json".length);
      return !names.has(`${id}.part`) && !names.has(`${id}.json`);
    });
    if (over.length < MAX_RECEIPTS) return;
    const byAge = over
      .map((name) => {
        const file = path.join(folder, name);
        return { file, at: statSync(file).mtimeMs };
      })
      .sort((x, y) => x.at - y.at);
    for (const { file } of byAge.slice(0, over.length - MAX_RECEIPTS + 1))
      rmSync(file, { force: true });
  }

  private about(folder: string, id: string): ImageRef | undefined {
    if (!SAFE_NAME.test(id)) throw new AttachmentRefused("Fichier introuvable.", 404);
    try {
      const read = JSON.parse(readFileSync(path.join(folder, `${id}.json`), "utf8")) as StoredAbout;
      const type = ATTACHMENT_TYPES.find((t) => t === read.mime);
      if (!type) return undefined;
      const { bytes } = this.files(folder, id, type);
      if (!existsSync(bytes)) return undefined;
      const meta = cleanMeta(read);
      const frames = isVideoMime(type) ? validFrames(read.frames) : undefined;
      return {
        id,
        name: cleanName(read.name, type),
        mime: type,
        size: statSync(bytes).size,
        ...(meta.duration !== undefined ? { duration: meta.duration } : {}),
        ...(meta.width !== undefined ? { width: meta.width } : {}),
        ...(meta.height !== undefined ? { height: meta.height } : {}),
        ...(meta.hasAudio !== undefined ? { hasAudio: meta.hasAudio } : {}),
        ...(frames ? { frames } : {}),
      };
    } catch {
      return undefined;
    }
  }

  // Include device identity in the storage key. Neither a URL nor the file's digest is
  // a capability for another paired device. The receipt outlives binding to a thread.
  private transferPaths(device: string, key: string) {
    if (!/^[a-f0-9-]{32,40}$/.test(key))
      throw new AttachmentRefused("Identifiant de transfert invalide.");
    const id = createHash("sha256")
      .update(JSON.stringify([device, key]))
      .digest("hex");
    const dir = path.join(this.dir, PENDING);
    return {
      dir,
      id,
      receipt: path.join(dir, id + ".receipt.json"),
      part: path.join(dir, id + ".part"),
    };
  }
  private readonly finalizing = new Set<string>();

  // Only for the race between removing a preview and learning its pending id.
  // Never reuse a client key as a filename, nor cancel a bound attachment.
  private readonly drafts = new Map<string, DraftTransfer>();
  private draftKey(device: string, key: string) {
    if (!/^[a-f0-9-]{32,40}$/.test(key))
      throw new AttachmentRefused("Identifiant de pièce jointe invalide.");
    const k = JSON.stringify([device, key]);
    const now = this.now();
    for (const [name, entry] of this.drafts) if (entry.expires <= now) this.drafts.delete(name);
    if (!this.drafts.has(k) && this.drafts.size >= MAX_PENDING * 4) {
      const oldest = [...this.drafts].find(([, e]) => Number.isFinite(e.expires));
      if (!oldest) throw new AttachmentRefused("Trop de transferts simultanés.", 429);
      this.drafts.delete(oldest[0]);
    }
    return k;
  }
  cancelDraft(device: string, key: string) {
    const k = this.draftKey(device, key);
    const entry = this.drafts.get(k);
    if (entry) {
      entry.cancelled = true;
      if (entry.id) this.discard(entry.id);
    } else {
      // The cancellation may reach the server first on another connection.
      this.drafts.set(k, { cancelled: true, expires: this.now() + DRAFT_CANCEL_MS });
    }
  }
  async addDraftStream(
    device: string,
    key: string,
    source: NodeJS.ReadableStream,
    options: { name?: string; contentLength?: number } = {},
  ) {
    const k = this.draftKey(device, key);
    if (this.drafts.has(k))
      throw new AttachmentRefused("Ce transfert est déjà connu ou annulé.", 409);
    const entry: DraftTransfer = {
      cancelled: false,
      expires: Infinity,
    };
    this.drafts.set(k, entry);
    try {
      const image = await this.addStream(source, options);
      entry.id = image.id;
      if (entry.cancelled) {
        this.discard(image.id);
        throw new AttachmentRefused("Envoi annulé.", 409);
      }
      return image;
    } finally {
      entry.expires = this.now() + DRAFT_CANCEL_MS;
    }
  }

  transferStatus(device: string, key: string): UploadProgress {
    const { dir, id, receipt, part } = this.transferPaths(device, key);
    if (!existsSync(receipt)) return { offset: 0 };
    const m = JSON.parse(readFileSync(receipt, "utf8")) as Receipt;
    if (m.expires <= this.now()) throw new AttachmentRefused("Transfert expiré.", 410);
    const image = this.about(dir, id);
    if (image) return { offset: image.size, image, digest: m.digest };
    if (!existsSync(part)) throw new AttachmentRefused("Pièce expirée ou déjà envoyée.", 410);
    return { offset: statSync(part).size, digest: m.digest };
  }
  cancelTransfer(device: string, key: string) {
    const { part, id } = this.transferPaths(device, key);
    if (this.finalizing.has(id)) throw new AttachmentRefused("Vérification en cours.", 409);
    rmSync(part, { force: true });
    this.discard(id);
  }

  async receiveChunk(
    device: string,
    key: string,
    options: { total: number; offset: number; name: string; digest: string },
    bytes: Buffer,
  ): Promise<UploadProgress> {
    const { total, offset, name, digest } = options;
    const { dir, id, receipt, part } = this.transferPaths(device, key);
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(total) ||
      total <= 0 ||
      total > MAX_VIDEO_BYTES ||
      offset + bytes.length > total ||
      bytes.length > UPLOAD_CHUNK ||
      !/^([a-f0-9]{64})$/.test(digest)
    ) {
      throw new AttachmentRefused("Position ou volume du transfert invalide.");
    }
    if (this.finalizing.has(id)) throw new AttachmentRefused("Vérification en cours.", 409);
    const progress = this.transferStatus(device, key);
    if (progress.digest && digest !== progress.digest)
      throw new AttachmentRefused("Le fichier a changé.", 409);
    if (progress.image) return progress;
    if (progress.offset !== offset)
      throw new AttachmentRefused(
        "Le transfert a avancé sur un autre appareil. Vérifie sa position.",
        409,
      );
    if (bytes.length !== Math.min(total - offset, UPLOAD_CHUNK))
      throw new AttachmentRefused("Fragment incomplet.");
    let m: Receipt;
    if (existsSync(receipt)) {
      m = JSON.parse(readFileSync(receipt, "utf8")) as Receipt;
      if (m.total !== total) throw new AttachmentRefused("Taille du fichier modifiée.", 409);
    } else {
      const mime = sniffAttachment(bytes);
      if (!mime) throw new AttachmentRefused("Image ou vidéo non reconnue.", 415);
      if (total > maxBytesFor(mime)) throw tooLargeError(mime);
      this.sweep();
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (this.pendingCount(dir) >= MAX_PENDING)
        throw new AttachmentRefused("Trop de fichiers en attente.", 429);
      this.trimReceipts(dir);
      m = {
        mime,
        digest,
        total,
        name: cleanName(name, mime),
        expires: this.now() + PENDING_TTL_MS,
      };
      rmSync(part, { force: true });
      writeFileSync(receipt, JSON.stringify(m), { flag: "wx", mode: 0o600 });
      writeFileSync(part, Buffer.alloc(0), { flag: "wx", mode: 0o600 });
    }
    if (bytes.length) appendFileSync(part, bytes);
    if (offset + bytes.length < total) return { offset: offset + bytes.length, digest };

    // Keep only a chunk in RAM, even during the last digest check. A crash before promotion
    // resumes at offset=total with an empty last fragment.
    this.finalizing.add(id);
    try {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(part)) hash.update(chunk);
      if (hash.digest("hex") !== digest) {
        rmSync(part, { force: true });
        throw new AttachmentRefused(
          "Copie incomplète. Retire le fichier et sélectionne-le à nouveau.",
          422,
        );
      }
      const paths = this.files(dir, id, m.mime);
      writeFileSync(paths.about, JSON.stringify({ name: m.name, mime: m.mime }), { mode: 0o600 });
      renameSync(part, paths.bytes);
      return { offset: total, digest, image: { id, name: m.name, mime: m.mime, size: total } };
    } finally {
      this.finalizing.delete(id);
    }
  }

  /** Keeps an image or small video buffer just received until the message it goes with is sent. */
  add(bytes: Buffer, name?: string): ImageRef {
    if (bytes.length === 0) throw new AttachmentRefused("Fichier vide.");
    const type = sniffAttachment(bytes);
    if (!type) {
      throw new AttachmentRefused(
        "Ce fichier n'est pas une image (PNG, JPEG, GIF, WebP) ni une vidéo (MP4, WebM, MOV).",
        415,
      );
    }
    if (bytes.length > maxBytesFor(type)) throw tooLargeError(type);
    this.sweep();
    const folder = path.join(this.dir, PENDING);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (this.pendingCount(folder) >= MAX_PENDING) {
      throw new AttachmentRefused(
        "Trop de fichiers en attente d'envoi : envoie ou retire ceux déjà joints.",
        429,
      );
    }
    const ref: ImageRef = {
      id: randomUUID(),
      name: cleanName(name, type),
      mime: type,
      size: bytes.length,
    };
    const files = this.files(folder, ref.id, type);
    writeFileSync(files.bytes, bytes, { mode: 0o600 });
    writeFileSync(files.about, JSON.stringify({ name: ref.name, mime: ref.mime }), {
      mode: 0o600,
    });
    return ref;
  }

  /**
   * Streams an uploaded image or video directly onto disk, sniffing magic bytes from the
   * opening 64 bytes so invalid or oversized uploads are rejected immediately without buffering
   * 50 MiB in RAM.
   */
  async addStream(
    source: NodeJS.ReadableStream,
    options: { name?: string | undefined; contentLength?: number | undefined } = {},
  ): Promise<ImageRef> {
    if (
      options.contentLength !== undefined &&
      Number.isFinite(options.contentLength) &&
      options.contentLength > MAX_VIDEO_BYTES
    ) {
      throw tooLargeError("video/mp4");
    }
    this.sweep();
    const folder = path.join(this.dir, PENDING);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (this.pendingCount(folder) >= MAX_PENDING) {
      throw new AttachmentRefused(
        "Trop de fichiers en attente d'envoi : envoie ou retire ceux déjà joints.",
        429,
      );
    }
    const id = randomUUID();
    const tmp = path.join(folder, `${id}.tmp`);
    const out = createWriteStream(tmp, { flags: "wx", mode: 0o600 });
    let outError: Error | undefined;
    out.on("error", (err) => {
      outError = err;
    });
    let total = 0;
    const headChunks: Buffer[] = [];
    let headSize = 0;
    let detected: AttachmentType | undefined;

    const cleanup = () => {
      out.destroy();
      try {
        rmSync(tmp, { force: true });
      } catch {
        // Windows may keep the handle open until `close`; retry once closed.
        out.once("close", () => {
          try {
            rmSync(tmp, { force: true });
          } catch {
            // `sweep()` will remove any leftover `.tmp` after `PENDING_TTL_MS`.
          }
        });
      }
    };

    try {
      await new Promise<void>((resolve, reject) => {
        if ((source as { destroyed?: boolean }).destroyed) {
          reject(new AttachmentRefused("Envoi interrompu.", 400));
          return;
        }
        if ((source as { readableEnded?: boolean }).readableEnded) {
          resolve();
          return;
        }
        let settled = false;
        const detach = () => {
          source.off("data", onData);
          source.off("end", onEnd);
          source.off("error", onError);
          source.off("close", onClose);
          out.off("drain", onDrain);
          out.off("error", onOutError);
        };
        const fail = (err: unknown) => {
          if (settled) return;
          settled = true;
          // Detach without calling `source.destroy()`: callers like `http.ts` drain the rest
          // of a refused upload (`dropRest`) so Windows clients read the 413/415 instead of ECONNRESET.
          detach();
          reject(err);
        };
        const finish = () => {
          if (settled) return;
          settled = true;
          detach();
          resolve();
        };
        const onOutError = (err: Error) => fail(err);
        const onError = (err: Error) => fail(err);
        const onClose = () => {
          if (!settled) fail(new AttachmentRefused("Envoi interrompu.", 400));
        };
        const onDrain = () => {
          if (!settled) source.resume();
        };
        const onEnd = () => finish();
        const onData = (raw: Buffer | string) => {
          if (settled) return;
          const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
          if (chunk.length === 0) return;
          total += chunk.length;
          if (!detected) {
            const take = Math.min(chunk.length, 64 - headSize);
            if (take > 0) {
              headChunks.push(chunk.subarray(0, take));
              headSize += take;
            }
            if (headSize >= 64) {
              detected = sniffAttachment(Buffer.concat(headChunks));
              if (!detected) {
                fail(
                  new AttachmentRefused(
                    "Ce fichier n'est pas une image (PNG, JPEG, GIF, WebP) ni une vidéo (MP4, WebM, MOV).",
                    415,
                  ),
                );
                return;
              }
              if (
                options.contentLength !== undefined &&
                Number.isFinite(options.contentLength) &&
                options.contentLength > maxBytesFor(detected)
              ) {
                fail(tooLargeError(detected));
                return;
              }
            }
          }
          const limit = detected ? maxBytesFor(detected) : MAX_VIDEO_BYTES;
          if (total > limit) {
            fail(tooLargeError(detected ?? "video/mp4"));
            return;
          }
          if (outError) {
            fail(outError);
            return;
          }
          if (!out.write(chunk)) source.pause();
        };

        out.on("error", onOutError);
        out.on("drain", onDrain);
        source.on("data", onData);
        source.once("end", onEnd);
        source.once("error", onError);
        source.once("close", onClose);
        source.resume();
      });
      if (outError) throw outError;
      // Wait for `close` (not just `finish`) so the fd is released before `renameSync` on Windows.
      await new Promise<void>((resolve, reject) => {
        out.once("error", reject);
        out.once("close", () => resolve());
        out.end();
      });
      if (total === 0) throw new AttachmentRefused("Fichier vide.");
      if (!detected) {
        detected = sniffAttachment(Buffer.concat(headChunks));
        if (!detected) {
          throw new AttachmentRefused(
            "Ce fichier n'est pas une image (PNG, JPEG, GIF, WebP) ni une vidéo (MP4, WebM, MOV).",
            415,
          );
        }
      }
      if (total > maxBytesFor(detected)) throw tooLargeError(detected);
      const ref: ImageRef = {
        id,
        name: cleanName(options.name, detected),
        mime: detected,
        size: total,
      };
      const files = this.files(folder, id, detected);
      renameSync(tmp, files.bytes);
      writeFileSync(files.about, JSON.stringify({ name: ref.name, mime: ref.mime }), {
        mode: 0o600,
      });
      return ref;
    } catch (error) {
      cleanup();
      throw error;
    }
  }

  /**
   * Stores a pre-extracted sidecar JPEG/WebP/PNG frame (`poster`, `sheet`, or `key`) beside a
   * video attachment (either still pending or already bound to a thread) and updates its
   * metadata JSON.
   */
  addFrame(
    id: string,
    bytes: Buffer,
    options: {
      kind: "poster" | "sheet" | "key";
      at?: number | undefined;
      meta?: VideoMetaPatch | undefined;
    },
    threadId?: string,
  ): ImageRef {
    const folder = threadId ? this.folder(threadId) : path.join(this.dir, PENDING);
    const current = this.about(folder, id);
    if (!current || !isVideoMime(current.mime)) {
      throw new AttachmentRefused("Vidéo introuvable.", 404);
    }
    if (bytes.length === 0) throw new AttachmentRefused("Image d'aperçu vide.");
    if (bytes.length > MAX_SIDECAR_FRAME_BYTES) {
      throw new AttachmentRefused("Image d'aperçu trop lourde.", 413);
    }
    const imgType = sniffImage(bytes);
    if (!imgType || imgType === "image/gif") {
      throw new AttachmentRefused("Format d'aperçu vidéo non pris en charge.", 415);
    }
    const existing = current.frames ?? [];
    const keys = existing.filter((f) => f.kind === "key");
    if (options.kind === "key" && keys.length >= MAX_VIDEO_FRAMES) {
      throw new AttachmentRefused("Nombre maximal d'images clés atteint.", 400);
    }
    const frameId =
      options.kind === "poster" ? "poster" : options.kind === "sheet" ? "sheet" : `k${keys.length}`;
    const files = this.files(folder, id, current.mime);
    mkdirSync(files.framesDir, { recursive: true, mode: 0o700 });
    // Remove any previous copy of the same slot (e.g. replaced poster with different ext).
    for (const ext of ["jpg", "png", "webp"]) {
      rmSync(path.join(files.framesDir, `${frameId}.${ext}`), { force: true });
    }
    writeFileSync(path.join(files.framesDir, `${frameId}.${EXTENSION[imgType]}`), bytes, {
      mode: 0o600,
    });
    const nextFrame: VideoFrameRef = {
      id: frameId,
      kind: options.kind,
      ...(typeof options.at === "number" && Number.isFinite(options.at) && options.at >= 0
        ? { at: Math.round(options.at * 10) / 10 }
        : {}),
    };
    const nextFrames = [...existing.filter((f) => f.id !== frameId), nextFrame];
    const patch = cleanMeta(options.meta);
    const merged: StoredAbout = {
      name: current.name,
      mime: current.mime,
      ...(patch.duration !== undefined
        ? { duration: patch.duration }
        : current.duration !== undefined
          ? { duration: current.duration }
          : {}),
      ...(patch.width !== undefined
        ? { width: patch.width }
        : current.width !== undefined
          ? { width: current.width }
          : {}),
      ...(patch.height !== undefined
        ? { height: patch.height }
        : current.height !== undefined
          ? { height: current.height }
          : {}),
      ...(patch.hasAudio !== undefined
        ? { hasAudio: patch.hasAudio }
        : current.hasAudio !== undefined
          ? { hasAudio: current.hasAudio }
          : {}),
      frames: nextFrames,
    };
    const tmp = `${files.about}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(merged), { mode: 0o600 });
    renameSync(tmp, files.about);
    return this.about(folder, id)!;
  }

  /** Updates video metadata (duration, dimensions, audio presence) without adding a frame. */
  updateMeta(id: string, meta: VideoMetaPatch, threadId?: string): ImageRef | undefined {
    const folder = threadId ? this.folder(threadId) : path.join(this.dir, PENDING);
    const current = this.about(folder, id);
    if (!current || !isVideoMime(current.mime)) return undefined;
    const patch = cleanMeta(meta);
    if (
      patch.duration === undefined &&
      patch.width === undefined &&
      patch.height === undefined &&
      patch.hasAudio === undefined
    ) {
      return current;
    }
    const files = this.files(folder, id, current.mime);
    const merged: StoredAbout = {
      name: current.name,
      mime: current.mime,
      ...(patch.duration !== undefined
        ? { duration: patch.duration }
        : current.duration !== undefined
          ? { duration: current.duration }
          : {}),
      ...(patch.width !== undefined
        ? { width: patch.width }
        : current.width !== undefined
          ? { width: current.width }
          : {}),
      ...(patch.height !== undefined
        ? { height: patch.height }
        : current.height !== undefined
          ? { height: current.height }
          : {}),
      ...(patch.hasAudio !== undefined
        ? { hasAudio: patch.hasAudio }
        : current.hasAudio !== undefined
          ? { hasAudio: current.hasAudio }
          : {}),
      ...(current.frames ? { frames: current.frames } : {}),
    };
    const tmp = `${files.about}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(merged), { mode: 0o600 });
    renameSync(tmp, files.about);
    return this.about(folder, id);
  }

  /**
   * Gives the attachments to the thread their message is sent in: from then on they are its
   * own. All of them or none: one that is missing leaves the others waiting.
   */
  bind(threadId: string, ids: readonly string[]): ImageRef[] {
    return this.bindForMessage(threadId, ids, (images) => images);
  }

  /** Move files and persist the message synchronously, undoing moves on either failure. */
  bindForMessage<T>(
    threadId: string,
    ids: readonly string[],
    persist: (images: ImageRef[]) => T,
  ): T {
    if (ids.length > MAX_IMAGES_PER_MESSAGE) {
      throw new AttachmentRefused(`${MAX_IMAGES_PER_MESSAGE} fichiers au plus par message.`);
    }
    if (new Set(ids).size !== ids.length) throw new AttachmentRefused("Fichier joint deux fois.");
    const from = path.join(this.dir, PENDING);
    const images = ids.map((id) => {
      const image = this.about(from, id);
      if (!image) {
        throw new AttachmentRefused("Un fichier joint n'est plus là : joins-le à nouveau.", 404);
      }
      return image;
    });
    if (!images.length) return persist(images);
    const to = this.folder(threadId);
    mkdirSync(to, { recursive: true, mode: 0o700 });
    const moved: [string, string][] = [];
    const move = (waiting: string, kept: string) => {
      renameSync(waiting, kept);
      moved.push([waiting, kept]);
    };
    try {
      for (const image of images) {
        const waiting = this.files(from, image.id, image.mime);
        const kept = this.files(to, image.id, image.mime);
        move(waiting.about, kept.about);
        move(waiting.bytes, kept.bytes);
        if (existsSync(waiting.framesDir)) move(waiting.framesDir, kept.framesDir);
      }
      return persist(images);
    } catch (error) {
      for (const [waiting, kept] of moved.reverse()) {
        try {
          renameSync(kept, waiting);
        } catch (rollbackError) {
          console.error("Restauration de la pièce jointe impossible", rollbackError);
        }
      }
      throw error;
    }
  }

  /**
   * Moves already-bound queued attachments from an archived coordinator to its successor while
   * running `persist` synchronously, undoing moves if either the filesystem move or DB write fails.
   */
  transferForHandover<T>(
    fromThreadId: string,
    toThreadId: string,
    images: readonly ImageRef[],
    persist: () => T,
  ): T {
    if (!images.length || fromThreadId === toThreadId) return persist();
    const from = this.folder(fromThreadId);
    const to = this.folder(toThreadId);
    const seen = new Set<string>();
    const unique = images.filter((image) => !seen.has(image.id) && (seen.add(image.id), true));
    mkdirSync(to, { recursive: true, mode: 0o700 });
    const moved: [string, string][] = [];
    const moveIfPresent = (src: string, dst: string) => {
      if (!existsSync(src)) return;
      renameSync(src, dst);
      moved.push([src, dst]);
    };
    try {
      for (const image of unique) {
        const src = this.files(from, image.id, image.mime);
        const dst = this.files(to, image.id, image.mime);
        moveIfPresent(src.about, dst.about);
        moveIfPresent(src.bytes, dst.bytes);
        moveIfPresent(src.framesDir, dst.framesDir);
      }
      return persist();
    } catch (error) {
      for (const [src, dst] of moved.reverse()) {
        try {
          renameSync(dst, src);
        } catch (rollbackError) {
          console.error("Restauration de la pièce jointe impossible", rollbackError);
        }
      }
      throw error;
    }
  }

  /** An attachment of the thread and the file that holds it, if it is there. */
  find(threadId: string, id: string): { image: ImageRef; file: string } | undefined {
    if (threadId === PENDING) return undefined;
    try {
      const folder = this.folder(threadId);
      const image = this.about(folder, id);
      return image ? { image, file: this.files(folder, id, image.mime).bytes } : undefined;
    } catch {
      return undefined;
    }
  }

  /** One sidecar frame file (`poster`, `sheet`, `k0`, …) of a thread's video, if present. */
  findFrame(
    threadId: string,
    id: string,
    frameId: string,
  ): { file: string; mime: ImageType; size: number } | undefined {
    if (threadId === PENDING || !SAFE_NAME.test(frameId)) return undefined;
    const found = this.find(threadId, id);
    if (!found || !isVideoMime(found.image.mime)) return undefined;
    const framesDir = this.files(this.folder(threadId), id, found.image.mime).framesDir;
    for (const mime of IMAGE_TYPES) {
      if (mime === "image/gif") continue;
      const candidate = path.join(framesDir, `${frameId}.${EXTENSION[mime]}`);
      if (existsSync(candidate)) {
        try {
          const st = statSync(candidate);
          if (st.isFile()) return { file: candidate, mime, size: st.size };
        } catch {
          return undefined;
        }
      }
    }
    return undefined;
  }

  /**
   * Short-lived opaque playback ticket for streaming a thread's attachment via `<video src>`
   * with HTTP Range requests without exposing the bearer token in the URL.
   */
  issueTicket(
    threadId: string,
    id: string,
    deviceId?: string,
  ): { ticket: string; expiresAt: number } {
    const now = this.now();
    for (const [key, entry] of this.tickets) {
      if (entry.expiresAt <= now) {
        this.tickets.delete(key);
        continue;
      }
      if (
        entry.threadId === threadId &&
        entry.id === id &&
        entry.deviceId === deviceId &&
        entry.expiresAt - now > PLAYBACK_TICKET_TTL_MS / 2
      ) {
        return { ticket: key, expiresAt: entry.expiresAt };
      }
    }
    while (this.tickets.size >= MAX_PLAYBACK_TICKETS) {
      const oldest = this.tickets.keys().next().value;
      if (oldest === undefined) break;
      this.tickets.delete(oldest);
    }
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = now + PLAYBACK_TICKET_TTL_MS;
    this.tickets.set(ticket, { threadId, id, ...(deviceId ? { deviceId } : {}), expiresAt });
    return { ticket, expiresAt };
  }

  /** Resolves an active playback ticket, or undefined when expired or unknown. */
  resolveTicket(ticket: string): { threadId: string; id: string } | undefined {
    const entry = this.tickets.get(ticket);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.tickets.delete(ticket);
      return undefined;
    }
    return { threadId: entry.threadId, id: entry.id };
  }

  /** Invalidates playback tickets belonging to revoked devices or a renewed computer token. */
  forgetTickets(whose: (deviceId: string | undefined) => boolean): void {
    for (const [key, entry] of this.tickets) {
      if (whose(entry.deviceId)) this.tickets.delete(key);
    }
  }

  /** Throws away an attachment that was joined to a message and then taken off before sending. */
  discard(id: string): void {
    for (const file of this.allFiles(path.join(this.dir, PENDING), id)) {
      rmSync(file, { recursive: true, force: true });
    }
  }

  /** Throws away the attachments of messages taken out of a thread, such as by a step back. */
  remove(threadId: string, ids: readonly string[]): void {
    for (const id of ids) {
      try {
        for (const file of this.allFiles(this.folder(threadId), id)) {
          rmSync(file, { recursive: true, force: true });
        }
      } catch {
        // Still being read (Windows), or not an id of ours: it goes with the thread.
      }
    }
  }

  /** The thread is deleted: its attachments and playback tickets go with it. */
  forget(threadId: string): void {
    if (!SAFE_NAME.test(threadId) || threadId === PENDING) return;
    for (const [key, entry] of this.tickets) {
      if (entry.threadId === threadId) this.tickets.delete(key);
    }
    rmSync(path.join(this.dir, threadId), { recursive: true, force: true });
  }

  /** Throws away attachments that have waited too long for a message that never came. */
  sweep(now: number = Date.now()): void {
    const folder = path.join(this.dir, PENDING);
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      return;
    }
    const done = new Set<string>();
    for (const name of names) {
      if (!name.endsWith(".receipt.json")) continue;
      const id = name.slice(0, -".receipt.json".length);
      const receipt = path.join(folder, name);
      const part = path.join(folder, `${id}.part`);
      try {
        let expired = now - statSync(receipt).mtimeMs > PENDING_TTL_MS;
        if (!expired) {
          try {
            const parsed = JSON.parse(readFileSync(receipt, "utf8")) as Partial<Receipt>;
            if (typeof parsed.expires === "number" && parsed.expires <= now) expired = true;
          } catch {
            // Unreadable receipt: fall back to mtime expiration above.
          }
        }
        if (expired) {
          rmSync(receipt, { force: true });
          rmSync(part, { force: true });
          done.add(name);
          done.add(`${id}.part`);
        }
      } catch {
        // Gone meanwhile: nothing left to throw away.
      }
    }
    for (const name of names) {
      if (done.has(name)) continue;
      const file = path.join(folder, name);
      try {
        if (now - statSync(file).mtimeMs > PENDING_TTL_MS) {
          rmSync(file, { recursive: true, force: true });
          if (name.endsWith(".part")) {
            const id = name.slice(0, -".part".length);
            rmSync(path.join(folder, `${id}.receipt.json`), { force: true });
          }
        }
      } catch {
        // Gone meanwhile: nothing left to throw away.
      }
    }
  }

  /**
   * What the agent receives for each attachment of a message:
   * - Images: inline base64 when supported and within `MAX_INLINE_IMAGE_BYTES`, else `resource_link`.
   * - Videos: `resource_link` to the original video + structured metadata text (pointing to
   *   `inspect_video` when available) + pre-extracted visual frames adapted to the agent
   *   (overview sheet only for native-video agents like Antigravity/Gemini; sheet + sharp
   *   scene-change keyframes for image-only agents like Claude Code and Codex).
   */
  blocks(
    threadId: string,
    images: readonly ImageRef[],
    takesImages: boolean,
    options?: { nativeVideo?: boolean; hasInspectTool?: boolean },
  ): AttachmentBlock[] {
    return images.flatMap((image): AttachmentBlock[] => {
      const found = this.find(threadId, image.id);
      if (!found) return [];
      if (!isVideoMime(found.image.mime)) {
        if (takesImages && found.image.size <= MAX_INLINE_IMAGE_BYTES) {
          return [
            {
              type: "image",
              mimeType: found.image.mime,
              data: readFileSync(found.file).toString("base64"),
            },
          ];
        }
        return [
          {
            type: "resource_link",
            uri: pathToFileURL(found.file).href,
            name: found.image.name,
            mimeType: found.image.mime,
            size: found.image.size,
          },
        ];
      }

      // Video attachment: combine original file link, concise context, and extracted frames.
      const out: AttachmentBlock[] = [
        {
          type: "resource_link",
          uri: pathToFileURL(found.file).href,
          name: found.image.name,
          mimeType: found.image.mime,
          size: found.image.size,
        },
      ];

      const frames = found.image.frames ?? [];
      const sheet = frames.find((f) => f.kind === "sheet");
      const keys = frames.filter((f) => f.kind === "key");
      const poster = frames.find((f) => f.kind === "poster");

      const inlineTargets: VideoFrameRef[] = !takesImages
        ? []
        : options?.nativeVideo
          ? sheet
            ? [sheet]
            : poster
              ? [poster]
              : []
          : sheet || keys.length
            ? [...(sheet ? [sheet] : []), ...keys]
            : poster
              ? [poster]
              : [];

      const attachedLabels: string[] = [];
      const inlineBlocks: AttachmentBlock[] = [];
      for (const frame of inlineTargets) {
        const file = this.findFrame(threadId, found.image.id, frame.id);
        if (!file || file.size > MAX_INLINE_IMAGE_BYTES) continue;
        inlineBlocks.push({
          type: "image",
          mimeType: file.mime,
          data: readFileSync(file.file).toString("base64"),
        });
        if (frame.kind === "sheet") attachedLabels.push("planche-contact horodatée");
        else if (frame.kind === "poster") attachedLabels.push("image d'aperçu");
        else if (frame.at !== undefined)
          attachedLabels.push(`image clé ${formatTimestamp(frame.at)}`);
        else attachedLabels.push("image clé");
      }

      const details: string[] = [`video_id: ${found.image.id}`];
      if (found.image.duration !== undefined) {
        details.push(formatTimestamp(found.image.duration));
      }
      if (found.image.width && found.image.height) {
        details.push(`${found.image.width}×${found.image.height}`);
      }
      if (found.image.hasAudio !== undefined) {
        details.push(found.image.hasAudio ? "audio: oui" : "audio: non");
      }
      const notes = [
        `[Vidéo jointe « ${found.image.name} » (${details.join(", ")}) — fichier local : ${found.file}.`,
      ];
      if (attachedLabels.length) {
        notes.push(`Images extraites ci-dessous : ${attachedLabels.join(", ")}.`);
      }
      if (options?.hasInspectTool) {
        notes.push(
          `Utilise l'outil inspect_video avec video_id="${found.image.id}" pour zoomer en HD sur un instant précis.`,
        );
      }
      out.push({ type: "text", text: `${notes.join(" ")}]` });
      out.push(...inlineBlocks);
      return out;
    });
  }
}

/** An attachment block as an agent receives it. */
export type ImageBlock =
  | { type: "image"; mimeType: string; data: string }
  | { type: "resource_link"; uri: string; name: string; mimeType: string; size: number };

export type AttachmentBlock = ImageBlock | { type: "text"; text: string };
