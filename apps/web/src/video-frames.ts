// Browser-side video frame extraction with scene-change detection and timestamped contact
// sheets. Dynamically imported ONLY when the user picks a video file (0 bytes in initial JS).
// Decodes sequentially on the sending device (so iPhone HEVC .mov works natively), then
// immediately releases the <video> hardware decoder and canvases.

export interface SceneSample {
  at: number;
  /** Mean absolute luminance difference (0–255) relative to the previous sample. */
  diff: number;
}

export interface VideoAnalysisMeta {
  duration: number;
  width: number;
  height: number;
  hasAudio?: boolean;
}

export interface ExtractedVideoFrame {
  kind: "poster" | "sheet" | "key";
  at?: number;
  blob: Blob;
}

export interface VideoAnalysis {
  meta: VideoAnalysisMeta;
  poster: Blob;
  frames: ExtractedVideoFrame[];
}

const PROBE_WIDTH = 64;
const PROBE_HEIGHT = 36;
const MAX_PROBES = 24;
const SCENE_THRESHOLD = 3.5;
const SHORT_VIDEO_SEC = 8;
const POSTER_MAX_SIDE = 720;
const KEYFRAME_MAX_SIDE = 1280;
const SHEET_MAX_WIDTH = 1560;
const JPEG_QUALITY = 0.8;
const SEEK_TIMEOUT_MS = 3_500;

/** Formats seconds as `m:ss` (or `m:ss.d` when tenths are shown). */
export function formatVideoTime(sec: number, tenths = false): string {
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

/** Mean absolute luminance difference (0–255) between two equal-sized RGBA buffers. */
export function frameDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  const len = Math.min(a.length, b.length);
  if (len < 4) return 0;
  let total = 0;
  const pixels = len >> 2;
  for (let i = 0; i < len; i += 4) {
    // Rec. 601 integer luminance approximation.
    const la = (a[i]! * 77 + a[i + 1]! * 150 + a[i + 2]! * 29) >> 8;
    const lb = (b[i]! * 77 + b[i + 1]! * 150 + b[i + 2]! * 29) >> 8;
    total += Math.abs(la - lb);
  }
  return total / pixels;
}

/**
 * Picks up to `maxKeys` sharp keyframe timestamps prioritizing real visual change peaks
 * (modals, toasts, page transitions, glitches) with minimum spacing, while keeping the
 * start and end of the clip represented.
 */
export function selectSceneTimestamps(
  samples: readonly SceneSample[],
  duration: number,
  maxKeys: number,
): number[] {
  const safeDur = Math.max(0.1, Number.isFinite(duration) ? duration : 0.1);
  const cap = Math.max(1, Math.round(maxKeys));
  if (safeDur < 0.6 || cap === 1) return [Math.min(0.1, safeDur / 2)];
  const first = Math.min(0.05, safeDur * 0.05);
  const last = Math.max(first, safeDur - Math.min(0.15, safeDur * 0.05));
  const minGap = safeDur / (cap * 1.6);

  const chosen: number[] = [];
  const canAdd = (t: number) => chosen.every((c) => Math.abs(c - t) >= minGap);

  // Prioritize strongest scene-change peaks first.
  const peaks = samples
    .filter((s) => s.diff >= SCENE_THRESHOLD && s.at > first && s.at < last)
    .sort((a, b) => b.diff - a.diff);

  for (const peak of peaks) {
    if (chosen.length >= Math.max(1, cap - 2)) break;
    if (canAdd(peak.at)) chosen.push(peak.at);
  }

  // Always include start and end when space allows (and clip is not completely static).
  const hasMotion = samples.some((s) => s.diff >= SCENE_THRESHOLD);
  if (chosen.length < cap && canAdd(first)) chosen.push(first);
  if (chosen.length < cap && hasMotion && canAdd(last)) chosen.push(last);

  // If the clip had smooth continuous motion without sharp peaks, fill evenly.
  if (chosen.length < Math.min(cap, 3)) {
    const target = Math.min(cap, safeDur < 2 ? 2 : cap);
    for (let i = 0; i < target && chosen.length < target; i++) {
      const t = target === 1 ? first : first + ((last - first) * i) / (target - 1);
      if (canAdd(t)) chosen.push(t);
    }
  }

  return chosen
    .map((t) => Math.round(t * 100) / 100)
    .sort((a, b) => a - b)
    .slice(0, cap);
}

/**
 * Picks up to `maxTiles` chronological timestamps for a contact sheet overview, combining
 * scene-change peaks with smooth timeline anchors so the full arc of the video is visible.
 */
export function selectSheetTimestamps(
  samples: readonly SceneSample[],
  duration: number,
  maxTiles = 9,
): number[] {
  const safeDur = Math.max(0.1, Number.isFinite(duration) ? duration : 0.1);
  const cap = Math.max(2, Math.min(9, Math.round(maxTiles)));
  const first = Math.min(0.05, safeDur * 0.03);
  const last = Math.max(first, safeDur - Math.min(0.15, safeDur * 0.03));
  const minGap = safeDur / (cap * 1.45);
  const chosen: number[] = [first];
  if (last - first >= minGap) chosen.push(last);

  const canAdd = (t: number) => chosen.every((c) => Math.abs(c - t) >= minGap);

  // Top scene peaks first so fleeting UI events land inside the contact sheet.
  const peaks = samples.filter((s) => s.diff >= SCENE_THRESHOLD).sort((a, b) => b.diff - a.diff);
  for (const peak of peaks) {
    if (chosen.length >= cap) break;
    if (canAdd(peak.at)) chosen.push(peak.at);
  }

  // Fill remaining slots evenly along the timeline.
  for (let i = 1; i < cap - 1 && chosen.length < cap; i++) {
    const t = first + ((last - first) * i) / (cap - 1);
    if (canAdd(t)) chosen.push(t);
  }

  return chosen
    .map((t) => Math.round(t * 100) / 100)
    .sort((a, b) => a - b)
    .slice(0, cap);
}

export function fitSize(
  width: number,
  height: number,
  maxSide: number,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxSide) return { width: Math.max(1, width), height: Math.max(1, height) };
  const scale = maxSide / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Moves the video to `atSec` and says where it then is, or undefined when it did not get there.
 * `fast` gives up the exact image for speed where the browser has `fastSeek` (Safari, Firefox):
 * it lands on a key image nearby, up to seconds away. Enough to compare images along the clip,
 * never for an image that is kept: that one is shown with its time, which must be its own.
 */
export function seekVideo(
  video: HTMLVideoElement,
  atSec: number,
  signal?: AbortSignal,
  fast = false,
): Promise<number | undefined> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(undefined);
    const target = Math.max(0, Math.min(atSec, Math.max(0, (video.duration || 0) - 0.02)));
    if (Math.abs(video.currentTime - target) < 0.015 && video.readyState >= 2) {
      return resolve(video.currentTime);
    }
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
      resolve(ok ? video.currentTime : undefined);
    };
    const onSeeked = () => finish(true);
    const onError = () => finish(false);
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(false), SEEK_TIMEOUT_MS);
    video.addEventListener("seeked", onSeeked, { once: true });
    video.addEventListener("error", onError, { once: true });
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      if (fast && typeof video.fastSeek === "function") video.fastSeek(target);
      else video.currentTime = target;
    } catch {
      finish(false);
    }
  });
}

function drawBadge(
  ctx: CanvasRenderingContext2D,
  label: string,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const fontSize = Math.max(12, Math.min(20, Math.round(h * 0.06)));
  ctx.save();
  ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
  const padX = Math.round(fontSize * 0.5);
  const padY = Math.round(fontSize * 0.25);
  const metrics = ctx.measureText(label);
  const bw = Math.ceil(metrics.width) + padX * 2;
  const bh = fontSize + padY * 2;
  const bx = x + w - bw - 8;
  const by = y + h - bh - 8;
  ctx.fillStyle = "rgba(0, 0, 0, 0.72)";
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") ctx.roundRect(bx, by, bw, bh, 6);
  else ctx.rect(bx, by, bw, bh);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.textBaseline = "middle";
  ctx.fillText(label, bx + padX, by + bh / 2);
  ctx.restore();
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality = JPEG_QUALITY): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

function detectAudio(video: HTMLVideoElement): boolean | undefined {
  const v = video as HTMLVideoElement & {
    mozHasAudio?: boolean;
    webkitAudioDecodedByteCount?: number;
    audioTracks?: { length: number };
  };
  if (typeof v.mozHasAudio === "boolean") return v.mozHasAudio;
  if (v.audioTracks && typeof v.audioTracks.length === "number") return v.audioTracks.length > 0;
  if (typeof v.webkitAudioDecodedByteCount === "number" && v.webkitAudioDecodedByteCount > 0) {
    return true;
  }
  return undefined;
}

export async function resolveDuration(
  video: HTMLVideoElement,
  signal?: AbortSignal,
): Promise<number> {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  if (video.duration !== Infinity) return 0;
  // Streaming / MediaRecorder WebM containers omit header duration until seeked past the end.
  await new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeEventListener("durationchange", onChange);
      video.removeEventListener("seeked", finish);
      video.removeEventListener("error", finish);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const onChange = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) finish();
    };
    const timer = setTimeout(finish, SEEK_TIMEOUT_MS);
    video.addEventListener("durationchange", onChange);
    video.addEventListener("seeked", finish, { once: true });
    video.addEventListener("error", finish, { once: true });
    signal?.addEventListener("abort", finish, { once: true });
    try {
      video.currentTime = 1e7;
    } catch {
      finish();
    }
  });
  const resolved = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  if (resolved > 0 && !signal?.aborted) await seekVideo(video, 0, signal);
  return resolved;
}

/**
 * Decodes `file` once in a detached muted `<video>`, detects visual scene changes, and
 * generates a lightweight poster, an optional timestamped 3×3 contact sheet (for clips > 8 s),
 * and sharp HD keyframes for agent vision analysis. Returns `null` when the browser cannot
 * decode the file's codec (the raw video still uploads for server ffmpeg / native Gemini).
 */
export async function extractVideoAnalysis(
  file: File,
  signal?: AbortSignal,
): Promise<VideoAnalysis | null> {
  if (typeof document === "undefined" || typeof URL === "undefined") return null;
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.crossOrigin = "anonymous";

  const probeCanvas = document.createElement("canvas");
  const renderCanvas = document.createElement("canvas");

  try {
    const loaded = await new Promise<boolean>((resolve) => {
      if (signal?.aborted) return resolve(false);
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        video.removeEventListener("loadeddata", onReady);
        video.removeEventListener("error", onError);
        signal?.removeEventListener("abort", onAbort);
        resolve(ok);
      };
      const onReady = () => finish(true);
      const onError = () => finish(false);
      const onAbort = () => finish(false);
      const timer = setTimeout(() => finish(false), 8_000);
      video.addEventListener("loadeddata", onReady, { once: true });
      video.addEventListener("error", onError, { once: true });
      signal?.addEventListener("abort", onAbort, { once: true });
      video.src = objectUrl;
      video.load();
    });
    if (!loaded || signal?.aborted) return null;

    const width = video.videoWidth;
    const height = video.videoHeight;
    const duration = await resolveDuration(video, signal);
    if (!width || !height || !duration || signal?.aborted) return null;

    // 1. Fast low-res grayscale scene-change detection pass.
    const samples: SceneSample[] = [];
    probeCanvas.width = PROBE_WIDTH;
    probeCanvas.height = PROBE_HEIGHT;
    const probeCtx = probeCanvas.getContext("2d", { willReadFrequently: true });
    if (probeCtx && duration >= 1.5) {
      const probeCount = Math.min(MAX_PROBES, Math.max(6, Math.round(duration / 0.45)));
      let prev: Uint8ClampedArray | null = null;
      let prevAt = -1;
      for (let i = 0; i < probeCount; i++) {
        if (signal?.aborted) return null;
        const wanted = (duration * i) / Math.max(1, probeCount - 1);
        // Where the quick look landed is what the image is of: a change is dated from there.
        const at = await seekVideo(video, wanted, signal, true);
        // The same key image as the look before says nothing new.
        if (at === undefined || Math.abs(at - prevAt) < 0.01) continue;
        prevAt = at;
        probeCtx.drawImage(video, 0, 0, PROBE_WIDTH, PROBE_HEIGHT);
        const curr = probeCtx.getImageData(0, 0, PROBE_WIDTH, PROBE_HEIGHT).data;
        const diff = prev ? frameDiff(prev, curr) : 0;
        samples.push({ at, diff });
        prev = new Uint8ClampedArray(curr);
      }
    }
    if (signal?.aborted) return null;

    const renderCtx = renderCanvas.getContext("2d");
    if (!renderCtx) return null;

    // 2. Crisp poster thumbnail for the chat bubble (never mounts <video> at rest).
    const posterWanted = Math.min(0.1, duration * 0.05);
    const posterAt =
      Math.round(((await seekVideo(video, posterWanted, signal)) ?? posterWanted) * 100) / 100;
    const posterSize = fitSize(width, height, POSTER_MAX_SIDE);
    renderCanvas.width = posterSize.width;
    renderCanvas.height = posterSize.height;
    renderCtx.drawImage(video, 0, 0, posterSize.width, posterSize.height);
    const poster = await canvasToJpeg(renderCanvas);
    if (!poster || signal?.aborted) return null;

    const frames: ExtractedVideoFrame[] = [{ kind: "poster", at: posterAt, blob: poster }];

    // 3. Adaptive frame strategy:
    //    - Short clips (<= 8 s): up to 5 crisp HD keyframes with timestamp badges.
    //    - Longer clips (> 8 s): 1 timestamped 3×3 contact sheet + 3 HD scene-change keyframes.
    if (duration > SHORT_VIDEO_SEC) {
      const sheetTimes = selectSheetTimestamps(samples, duration, 9);
      const cols = sheetTimes.length <= 4 ? 2 : 3;
      const rows = Math.ceil(sheetTimes.length / cols);
      const gap = 4;
      const tileW = Math.min(512, Math.floor((SHEET_MAX_WIDTH - gap * (cols + 1)) / cols));
      const tileH = Math.max(1, Math.round((tileW * height) / width));
      renderCanvas.width = cols * tileW + (cols + 1) * gap;
      renderCanvas.height = rows * tileH + (rows + 1) * gap;
      renderCtx.fillStyle = "#111";
      renderCtx.fillRect(0, 0, renderCanvas.width, renderCanvas.height);
      let drawn = 0;
      for (let i = 0; i < sheetTimes.length; i++) {
        if (signal?.aborted) return null;
        const at = await seekVideo(video, sheetTimes[i]!, signal);
        if (at === undefined) continue;
        const col = i % cols;
        const row = Math.floor(i / cols);
        const x = gap + col * (tileW + gap);
        const y = gap + row * (tileH + gap);
        renderCtx.drawImage(video, x, y, tileW, tileH);
        drawBadge(renderCtx, formatVideoTime(at, true), x, y, tileW, tileH);
        drawn += 1;
      }
      if (drawn > 0) {
        const sheetBlob = await canvasToJpeg(renderCanvas, JPEG_QUALITY);
        if (sheetBlob) frames.push({ kind: "sheet", blob: sheetBlob });
      }
    }

    const keyCount = duration > SHORT_VIDEO_SEC ? 3 : 5;
    const keyTimes = selectSceneTimestamps(samples, duration, keyCount);
    const keySize = fitSize(width, height, KEYFRAME_MAX_SIDE);
    renderCanvas.width = keySize.width;
    renderCanvas.height = keySize.height;
    for (const wanted of keyTimes) {
      if (signal?.aborted) return null;
      const shown = await seekVideo(video, wanted, signal);
      if (shown === undefined) continue;
      const at = Math.round(shown * 100) / 100;
      renderCtx.drawImage(video, 0, 0, keySize.width, keySize.height);
      drawBadge(renderCtx, formatVideoTime(at, true), 0, 0, keySize.width, keySize.height);
      const blob = await canvasToJpeg(renderCanvas, JPEG_QUALITY);
      if (blob) frames.push({ kind: "key", at, blob });
    }

    const hasAudio = detectAudio(video);
    return {
      meta: {
        duration: Math.round(duration * 10) / 10,
        width,
        height,
        ...(hasAudio !== undefined ? { hasAudio } : {}),
      },
      poster,
      frames,
    };
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(objectUrl);
    probeCanvas.width = 0;
    probeCanvas.height = 0;
    renderCanvas.width = 0;
    renderCanvas.height = 0;
  }
}
