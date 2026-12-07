// Optional server-side video inspection powered by ffmpeg/ffprobe when present on PATH:
// fast input-seeking HD frame extraction for the `inspect_video` MCP tool, plus a fallback
// when a client's browser could not decode an exotic codec (e.g. HEVC on Windows).
import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type ImageRef, isVideoMime, MAX_VIDEO_FRAMES } from "@moonagentic/protocol";
import { eachAtMost } from "./branches.ts";
import { type Attachments, MAX_INLINE_IMAGE_BYTES, sniffImage } from "./attachments.ts";

const execFileAsync = promisify(execFile);

const PROBE_TIMEOUT_MS = 8_000;
const EXTRACT_TIMEOUT_MS = 10_000;
const MAX_FRAME_BUFFER = 4 * 1024 * 1024;
const DEFAULT_MAX_SIDE = 1280;
const EXTRACT_CONCURRENCY = 2;

export interface VideoProbe {
  duration?: number;
  width?: number;
  height?: number;
  hasAudio?: boolean;
}

export interface ExtractedFrame {
  at: number;
  bytes: Buffer;
}

export interface VideoBackend {
  hasFfmpeg(): Promise<boolean>;
  probe(file: string): Promise<VideoProbe | undefined>;
  extractFrame(file: string, atSec: number, maxSide?: number): Promise<Buffer | undefined>;
}

let cachedFfmpeg: Promise<boolean> | undefined;
let cachedFfprobe: Promise<boolean> | undefined;

async function hasBinary(cmd: string): Promise<boolean> {
  try {
    await execFileAsync(cmd, ["-version"], { timeout: 3_000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

export function hasFfmpeg(): Promise<boolean> {
  cachedFfmpeg ??= hasBinary("ffmpeg");
  return cachedFfmpeg;
}

function hasFfprobe(): Promise<boolean> {
  cachedFfprobe ??= hasBinary("ffprobe");
  return cachedFfprobe;
}

/** Reads duration, dimensions, and audio track presence via ffprobe when available. */
export async function probeVideoFile(file: string): Promise<VideoProbe | undefined> {
  if (!(await hasFfprobe())) return undefined;
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
      { timeout: PROBE_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true },
    );
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: { codec_type?: string; width?: number; height?: number; duration?: string }[];
    };
    const streams = parsed.streams ?? [];
    const video = streams.find((s) => s.codec_type === "video");
    const hasAudio = streams.some((s) => s.codec_type === "audio");
    const rawDuration = Number(parsed.format?.duration ?? video?.duration);
    const duration =
      Number.isFinite(rawDuration) && rawDuration > 0
        ? Math.round(rawDuration * 10) / 10
        : undefined;
    const width = video?.width && video.width > 0 ? Math.round(video.width) : undefined;
    const height = video?.height && video.height > 0 ? Math.round(video.height) : undefined;
    return {
      ...(duration !== undefined ? { duration } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      hasAudio,
    };
  } catch {
    return undefined;
  }
}

/**
 * Extracts a single sharp JPEG frame at `atSec` using fast input seeking (`-ss` before `-i`),
 * scaling down only when larger than `maxSide`. Returns undefined on failure or missing ffmpeg.
 */
export async function extractFrameWithFfmpeg(
  file: string,
  atSec: number,
  maxSide: number = DEFAULT_MAX_SIDE,
): Promise<Buffer | undefined> {
  if (!(await hasFfmpeg())) return undefined;
  const sec = Math.max(0, Number.isFinite(atSec) ? atSec : 0);
  const scale = `scale='min(${maxSide},iw)':'min(${maxSide},ih)':force_original_aspect_ratio=decrease`;
  try {
    const { stdout } = await execFileAsync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        sec.toFixed(3),
        "-i",
        file,
        "-frames:v",
        "1",
        "-vf",
        scale,
        "-q:v",
        "4",
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "pipe:1",
      ],
      {
        encoding: "buffer",
        maxBuffer: MAX_FRAME_BUFFER,
        timeout: EXTRACT_TIMEOUT_MS,
        windowsHide: true,
      },
    );
    return stdout.length > 0 && sniffImage(stdout) === "image/jpeg" ? stdout : undefined;
  } catch {
    return undefined;
  }
}

const defaultBackend: VideoBackend = {
  hasFfmpeg,
  probe: probeVideoFile,
  extractFrame: extractFrameWithFfmpeg,
};

let activeBackend: VideoBackend = defaultBackend;

/** Test hook to inject a deterministic video backend without requiring ffmpeg on CI. */
export function setVideoBackendForTest(backend: VideoBackend | null): void {
  activeBackend = backend ?? defaultBackend;
}

export const videoBackend = (): VideoBackend => activeBackend;

/** Formats seconds as `m:ss` (or `m:ss.d` when fractional precision matters). */
export function formatTimestamp(sec: number, tenths = true): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  if (!tenths) {
    const whole = Math.round(rem);
    if (whole === 60) return `${mins + 1}:00`;
    return `${mins}:${String(whole).padStart(2, "0")}`;
  }
  const fixed = rem.toFixed(1);
  const [s = "0", d = "0"] = fixed.split(".");
  if (s === "60") return `${mins + 1}:00.0`;
  return `${mins}:${s.padStart(2, "0")}.${d}`;
}

/** Computes `count` well-spaced timestamps inside `[fromSec, toSec]`. */
export function pickTimestamps(
  fromSec: number,
  toSec: number,
  count: number,
  duration?: number,
): number[] {
  const limit = duration && duration > 0 ? Math.max(0, duration - 0.05) : undefined;
  const clamp = (v: number) =>
    Math.round(Math.max(0, limit !== undefined ? Math.min(v, limit) : v) * 100) / 100;
  const lo = clamp(Math.min(fromSec, toSec));
  const hi = clamp(Math.max(fromSec, toSec));
  const n = Math.max(1, Math.min(MAX_VIDEO_FRAMES, Math.round(count)));
  if (n === 1 || hi - lo < 0.05) return [lo];
  const step = (hi - lo) / (n - 1);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = clamp(lo + step * i);
    if (out.length === 0 || t - out[out.length - 1]! >= 0.04) out.push(t);
  }
  return out;
}

/** Extracts frames at `timestamps` with bounded concurrency (at most 2 ffmpeg workers). */
export async function extractVideoFrames(
  file: string,
  timestamps: readonly number[],
  maxSide: number = DEFAULT_MAX_SIDE,
): Promise<ExtractedFrame[]> {
  const backend = activeBackend;
  const list = timestamps.slice(0, MAX_VIDEO_FRAMES);
  const results = await eachAtMost(list, EXTRACT_CONCURRENCY, async (at) => {
    const bytes = await backend.extractFrame(file, at, maxSide);
    return bytes ? { at, bytes } : undefined;
  });
  return results.filter((f): f is ExtractedFrame => !!f);
}

/**
 * Fallback server-side frame extraction when a video arrived without browser-extracted frames
 * (e.g. a codec unsupported by Chromium on desktop) and ffmpeg is available on this machine.
 */
export async function ensureVideoFrames(
  attachments: Attachments,
  threadId: string,
  refs: readonly ImageRef[],
): Promise<ImageRef[]> {
  const missing = refs.filter((r) => isVideoMime(r.mime) && !r.frames?.length);
  if (!missing.length || !(await activeBackend.hasFfmpeg())) return [...refs];
  const updated = new Map<string, ImageRef>();
  for (const ref of missing) {
    const found = attachments.find(threadId, ref.id);
    if (!found) continue;
    const probe = await activeBackend.probe(found.file);
    const duration = probe?.duration ?? found.image.duration;
    if (probe) attachments.updateMeta(ref.id, probe, threadId);
    const stamps = pickTimestamps(
      0.05,
      duration ? Math.max(0.05, duration - 0.1) : 10,
      4,
      duration,
    );
    const frames = await extractVideoFrames(found.file, stamps, DEFAULT_MAX_SIDE);
    let latest = attachments.find(threadId, ref.id)?.image ?? ref;
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i]!;
      if (i === 0) {
        latest = attachments.addFrame(
          ref.id,
          f.bytes,
          { kind: "poster", at: f.at, meta: probe },
          threadId,
        );
      }
      latest = attachments.addFrame(
        ref.id,
        f.bytes,
        { kind: "key", at: f.at, meta: probe },
        threadId,
      );
    }
    updated.set(ref.id, latest);
  }
  return refs.map((r) => updated.get(r.id) ?? r);
}

export interface InspectVideoInput {
  videoId: string;
  atSec?: number | undefined;
  fromSec?: number | undefined;
  toSec?: number | undefined;
  count?: number | undefined;
}

type McpContentBlock =
  { type: "text"; text: string } | { type: "image"; mimeType: string; data: string };

/**
 * MCP `inspect_video` handler: extracts HD JPEG frames at exact timestamps for a video
 * attached in the calling thread, returning native MCP text + image content blocks.
 * Falls back cleanly to pre-extracted sidecar frames when ffmpeg is not installed.
 */
export async function inspectVideoForThread(
  attachments: Attachments,
  threadId: string,
  input: InspectVideoInput,
): Promise<{ mcpContent: McpContentBlock[] }> {
  const found = attachments.find(threadId, input.videoId);
  if (!found || !isVideoMime(found.image.mime)) {
    throw new Error("Cette vidéo n'existe pas dans ce fil.");
  }
  const probe =
    found.image.duration === undefined ? await activeBackend.probe(found.file) : undefined;
  if (probe) attachments.updateMeta(found.image.id, probe, threadId);
  const duration = found.image.duration ?? probe?.duration;

  let timestamps: number[];
  if (input.atSec !== undefined) {
    timestamps = pickTimestamps(input.atSec, input.atSec, 1, duration);
  } else {
    const start = input.fromSec ?? 0;
    const end = input.toSec ?? duration ?? start + 10;
    timestamps = pickTimestamps(start, end, input.count ?? 4, duration);
  }

  if (await activeBackend.hasFfmpeg()) {
    const extracted = await extractVideoFrames(found.file, timestamps, DEFAULT_MAX_SIDE);
    if (extracted.length > 0) {
      const labels = extracted.map((f) => formatTimestamp(f.at)).join(", ");
      const header = [
        `Vidéo « ${found.image.name} » (${duration !== undefined ? formatTimestamp(duration) : "durée inconnue"})`,
        `${extracted.length} image${extracted.length > 1 ? "s" : ""} HD extraite${extracted.length > 1 ? "s" : ""} à : ${labels}.`,
      ].join(" — ");
      return {
        mcpContent: [
          { type: "text", text: header },
          ...extracted.map((f): McpContentBlock => ({
            type: "image",
            mimeType: "image/jpeg",
            data: f.bytes.toString("base64"),
          })),
        ],
      };
    }
  }

  // Fallback without ffmpeg: serve stored sidecar frames closest to the requested range.
  const stored = (found.image.frames ?? []).filter((f) => f.kind === "key" || f.kind === "sheet");
  const lo = Math.min(...timestamps);
  const hi = Math.max(...timestamps);
  const picked = stored
    .slice()
    .sort((a, b) => {
      const dist = (t: number | undefined) =>
        t === undefined ? 9999 : t < lo ? lo - t : t > hi ? t - hi : 0;
      return dist(a.at) - dist(b.at);
    })
    .slice(0, input.count ?? 4);
  const blocks: McpContentBlock[] = [];
  const names: string[] = [];
  for (const frame of picked) {
    const file = attachments.findFrame(threadId, found.image.id, frame.id);
    if (!file || file.size > MAX_INLINE_IMAGE_BYTES) continue;
    blocks.push({
      type: "image",
      mimeType: file.mime,
      data: readFileSync(file.file).toString("base64"),
    });
    names.push(
      frame.kind === "sheet"
        ? "planche-contact"
        : frame.at !== undefined
          ? formatTimestamp(frame.at)
          : frame.id,
    );
  }
  const note = blocks.length
    ? `ffmpeg n'est pas installé sur cet ordinateur : voici les images déjà pré-extraites les plus proches (${names.join(", ")}). Fichier original : ${found.file}`
    : `ffmpeg n'est pas installé sur cet ordinateur et aucune image pré-extraite n'est disponible. Fichier original : ${found.file}`;
  return { mcpContent: [{ type: "text", text: note }, ...blocks] };
}
