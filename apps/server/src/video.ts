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
  probe(file: string, signal?: AbortSignal): Promise<VideoProbe | undefined>;
  extractFrame(
    file: string,
    atSec: number,
    maxSide?: number,
    signal?: AbortSignal,
  ): Promise<Buffer | undefined>;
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

/**
 * What ffprobe's JSON says of a video: its duration, whether it has sound, and its size as a
 * viewer sees it. A phone held upright records lying down and notes a quarter turn (a display
 * matrix, `rotate` for older files): ffmpeg turns the images it extracts, so the size follows.
 */
export function probeFromFfprobe(stdout: string): VideoProbe {
  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: {
      codec_type?: string;
      width?: number;
      height?: number;
      duration?: string;
      tags?: { rotate?: string };
      side_data_list?: { rotation?: number | string }[];
    }[];
  };
  const streams = parsed.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video");
  const hasAudio = streams.some((s) => s.codec_type === "audio");
  const rawDuration = Number(parsed.format?.duration ?? video?.duration);
  const duration =
    Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration * 10) / 10 : undefined;
  const turn = Number(
    video?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ??
      video?.tags?.rotate ??
      0,
  );
  const onItsSide = Number.isFinite(turn) && Math.abs(Math.round(turn)) % 180 === 90;
  const coded = (side: number | undefined) => (side && side > 0 ? Math.round(side) : undefined);
  const width = coded(onItsSide ? video?.height : video?.width);
  const height = coded(onItsSide ? video?.width : video?.height);
  return {
    ...(duration !== undefined ? { duration } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    hasAudio,
  };
}

/** Reads duration, dimensions, and audio track presence via ffprobe when available. */
export async function probeVideoFile(
  file: string,
  signal?: AbortSignal,
): Promise<VideoProbe | undefined> {
  if (signal?.aborted || !(await hasFfprobe()) || signal?.aborted) return undefined;
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
      {
        timeout: PROBE_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        ...(signal ? { signal } : {}),
      },
    );
    return probeFromFfprobe(stdout);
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
  signal?: AbortSignal,
): Promise<Buffer | undefined> {
  if (signal?.aborted || !(await hasFfmpeg()) || signal?.aborted) return undefined;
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
        ...(signal ? { signal } : {}),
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

/**
 * How far before an instant that gave no image the question is asked again. ffmpeg gives the
 * first image at or after the instant asked: the end of a clip has none, and neither has a clip
 * of few images a second after its last one, though a viewer still sees an image there.
 */
const STEP_BACK_SEC = [0.25, 1, 3];
/** An answer slower than this failed for another reason: asking again would only wait again. */
const STEP_BACK_WITHIN_MS = 3_000;

/** The image a viewer sees at `at`: the one at that instant, else the last one before it. */
async function frameShownAt(
  backend: VideoBackend,
  file: string,
  at: number,
  maxSide: number,
  signal?: AbortSignal,
): Promise<Buffer | undefined> {
  if (signal?.aborted) return undefined;
  const asked = Date.now();
  const bytes = await backend.extractFrame(file, at, maxSide, signal);
  if (bytes || signal?.aborted || at <= 0 || Date.now() - asked > STEP_BACK_WITHIN_MS) return bytes;
  for (const back of STEP_BACK_SEC) {
    if (signal?.aborted) return undefined;
    const earlier = Math.max(0, Math.round((at - back) * 100) / 100);
    const again = await backend.extractFrame(file, earlier, maxSide, signal);
    if (again || signal?.aborted || earlier === 0) return again;
  }
  return undefined;
}

/** Extracts frames at `timestamps` with bounded concurrency (at most 2 ffmpeg workers). */
export async function extractVideoFrames(
  file: string,
  timestamps: readonly number[],
  maxSide: number = DEFAULT_MAX_SIDE,
  signal?: AbortSignal,
): Promise<ExtractedFrame[]> {
  if (signal?.aborted) return [];
  const backend = activeBackend;
  const list = timestamps.slice(0, MAX_VIDEO_FRAMES);
  const results = await eachAtMost(list, EXTRACT_CONCURRENCY, async (at) => {
    if (signal?.aborted) return undefined;
    const bytes = await frameShownAt(backend, file, at, maxSide, signal);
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
  signal?: AbortSignal,
): Promise<ImageRef[]> {
  const missing = refs.filter((r) => isVideoMime(r.mime) && !r.frames?.length);
  if (!missing.length || signal?.aborted || !(await activeBackend.hasFfmpeg()) || signal?.aborted) {
    return [...refs];
  }
  const updated = new Map<string, ImageRef>();
  for (const ref of missing) {
    if (signal?.aborted) break;
    const found = attachments.find(threadId, ref.id);
    if (!found) continue;
    const probe = await activeBackend.probe(found.file, signal);
    if (signal?.aborted) break;
    const duration = probe?.duration ?? found.image.duration;
    if (probe) attachments.updateMeta(ref.id, probe, threadId);
    const stamps = pickTimestamps(
      0.05,
      duration ? Math.max(0.05, duration - 0.1) : 10,
      4,
      duration,
    );
    const frames = await extractVideoFrames(found.file, stamps, DEFAULT_MAX_SIDE, signal);
    if (signal?.aborted) break;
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

  const installed = await activeBackend.hasFfmpeg();
  if (installed) {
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

  // Without ffmpeg, or when it drew nothing: the stored sidecar frames closest to the range asked.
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
  // Said as it is: an agent told that ffmpeg is missing has the user install what is there.
  const why = installed
    ? "ffmpeg n'a rien pu extraire de cette vidéo à cet instant (fichier illisible, ou instant hors de la vidéo)"
    : "ffmpeg n'est pas installé sur cet ordinateur";
  const note = blocks.length
    ? `${why} : voici les images déjà pré-extraites les plus proches (${names.join(", ")}). Fichier original : ${found.file}`
    : `${why} et aucune image pré-extraite n'est disponible. Fichier original : ${found.file}`;
  return { mcpContent: [{ type: "text", text: note }, ...blocks] };
}
