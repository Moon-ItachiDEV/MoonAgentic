import { botsText } from "../i18n/messages/bots.ts";
// « Scanner » in a bot's « + »: the photo of a page, made to read like a scan. A web page cannot
// open the phone's own document scanner, so the paper is evened out here: how bright it is is
// measured all over the photo, its shadows are lifted to white, and the ink keeps its place and
// its colour. The photo is not cut to the page: what is around it, a wooden table or a hand,
// stays as it was taken.

/** The longest side of a scan: enough for small print, light enough to send from a phone. */
export const SCAN_MAX_SIDE = 2200;
const SCAN_QUALITY = 0.88;
/** Cells along the longest side of the grid the paper is measured on. */
const GRID = 40;
/** What paper becomes: white, a touch under, so the page keeps its edge on a white screen. */
const PAPER = 246;
/**
 * A place this dark holds no paper: nothing is lifted there. Paper starts above the second.
 * So set, no shadow is lifted more than two and a half times: more would turn the grain of the
 * photo into dirt.
 */
const NOT_PAPER = 60;
const SURELY_PAPER = 100;
/**
 * Paper is white, or near it under a lamp: a place no more coloured than the first is paper,
 * and one past the second, wood or skin, is not. From 0, grey, to 1, a pure colour.
 */
const PAPER_TINT = 0.2;
const NOT_PAPER_TINT = 0.36;
/** How finely a cell's brightness is counted: 64 steps of 4. */
const BINS = 64;
const BIN_SHIFT = 2;

const lumaOf = (r: number, g: number, b: number) => (r * 77 + g * 150 + b * 29) >> 8;
/** From 0 to 1 without a jolt at either end. */
const ease = (t: number) => {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
};

/**
 * How much a place is lifted for its paper to turn white, from how bright (0 to 255) and how
 * coloured (0 to 1) the brightest of it is: 1, nothing, where that is no paper.
 */
export function gainFor(bright: number, tint = 0): number {
  const sure =
    ease((bright - NOT_PAPER) / (SURELY_PAPER - NOT_PAPER)) *
    (1 - ease((tint - PAPER_TINT) / (NOT_PAPER_TINT - PAPER_TINT)));
  // Never under 1: what is brighter than paper is not made darker.
  return Math.max(1, 1 + (PAPER / Math.max(bright, 1) - 1) * sure);
}

export interface GainMap {
  cols: number;
  rows: number;
  /** The size of a cell, in pixels. */
  cell: number;
  /** How much each cell is lifted: 1 and above. */
  gains: Float32Array;
  /** The highest lift around each cell: what the paper at the very edge of a page takes. */
  reach: Float32Array;
}

/**
 * How much each cell of a coarse grid over the photo is lifted. A cell is judged on the
 * brightest tenth of it, so its writing does not count. A block of ink or a picture holds no
 * paper of its own and takes the lift of the paper around it: each cell takes the highest lift
 * nearby, then the lowest of those, which fills what is small and moves nothing else, the
 * page's edge least of all.
 */
export function gainMap(data: Uint8ClampedArray, width: number, height: number): GainMap {
  const cell = Math.max(1, Math.ceil(Math.max(width, height) / GRID));
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  // One pixel in four says enough of a cell's paper, unless the cell is a few pixels.
  const step = cell > 3 ? 2 : 1;
  const counts = new Uint32Array(cols * rows * BINS);
  const totals = new Uint32Array(cols * rows);
  for (let y = 0; y < height; y += step) {
    const row = Math.floor(y / cell) * cols;
    for (let x = 0; x < width; x += step) {
      const at = (y * width + x) * 4;
      const c = row + Math.floor(x / cell);
      counts[c * BINS + (lumaOf(data[at]!, data[at + 1]!, data[at + 2]!) >> BIN_SHIFT)]! += 1;
      totals[c]! += 1;
    }
  }
  // Where the brightest tenth of each cell starts.
  const from = new Uint8Array(cols * rows);
  for (let c = 0; c < cols * rows; c += 1) {
    let left = Math.max(1, Math.round(totals[c]! * 0.1));
    let bin = BINS - 1;
    for (; bin > 0; bin -= 1) {
      left -= counts[c * BINS + bin]!;
      if (left <= 0) break;
    }
    from[c] = bin;
  }
  // Its colour, to tell paper from what is as bright and is not: wood, skin.
  const sums = new Float64Array(cols * rows * 3);
  for (let y = 0; y < height; y += step) {
    const row = Math.floor(y / cell) * cols;
    for (let x = 0; x < width; x += step) {
      const at = (y * width + x) * 4;
      const c = row + Math.floor(x / cell);
      const r = data[at]!;
      const g = data[at + 1]!;
      const b = data[at + 2]!;
      if (lumaOf(r, g, b) >> BIN_SHIFT < from[c]!) continue;
      sums[c * 3]! += r;
      sums[c * 3 + 1]! += g;
      sums[c * 3 + 2]! += b;
    }
  }
  const own = new Float32Array(cols * rows);
  for (let c = 0; c < cols * rows; c += 1) {
    const r = sums[c * 3]!;
    const g = sums[c * 3 + 1]!;
    const b = sums[c * 3 + 2]!;
    const most = Math.max(r, g, b);
    const tint = most > 0 ? (most - Math.min(r, g, b)) / most : 0;
    own[c] = gainFor((from[c]! << BIN_SHIFT) + (1 << BIN_SHIFT) / 2, tint);
  }
  const around = (cells: Float32Array, pick: (a: number, b: number) => number) => {
    const to = new Float32Array(cells.length);
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        let kept = cells[r * cols + c]!;
        for (let dr = -1; dr <= 1; dr += 1) {
          for (let dc = -1; dc <= 1; dc += 1) {
            const rr = r + dr;
            const cc = c + dc;
            if (rr >= 0 && rr < rows && cc >= 0 && cc < cols) {
              kept = pick(kept, cells[rr * cols + cc]!);
            }
          }
        }
        to[r * cols + c] = kept;
      }
    }
    return to;
  };
  const gains = around(around(own, Math.max), Math.min);
  return { cols, rows, cell, gains, reach: around(gains, Math.max) };
}

/**
 * Evens the paper out, in place, on the pixels of a canvas (`RGBA`): each one is lifted by what
 * turns the paper around it white. The three colours go up together, so a stamp stays red.
 */
export function flattenPaper(data: Uint8ClampedArray, width: number, height: number): void {
  const { cols, rows, cell, gains, reach } = gainMap(data, width, height);
  // The lift at each pixel, between the middles of the four cells around it.
  const along = new Float32Array(cols);
  const alongReach = new Float32Array(cols);
  for (let y = 0; y < height; y += 1) {
    const gy = Math.min(rows - 1, Math.max(0, (y + 0.5) / cell - 0.5));
    const r0 = Math.floor(gy);
    const r1 = Math.min(rows - 1, r0 + 1);
    const fy = gy - r0;
    for (let c = 0; c < cols; c += 1) {
      along[c] = gains[r0 * cols + c]! * (1 - fy) + gains[r1 * cols + c]! * fy;
      alongReach[c] = reach[r0 * cols + c]! * (1 - fy) + reach[r1 * cols + c]! * fy;
    }
    for (let x = 0; x < width; x += 1) {
      const gx = Math.min(cols - 1, Math.max(0, (x + 0.5) / cell - 0.5));
      const c0 = Math.floor(gx);
      const c1 = Math.min(cols - 1, c0 + 1);
      const fx = gx - c0;
      const most = alongReach[c0]! * (1 - fx) + alongReach[c1]! * fx;
      if (most <= 1.001) continue;
      const at = (y * width + x) * 4;
      const r = data[at]!;
      const g = data[at + 1]!;
      const b = data[at + 2]!;
      let gain = along[c0]! * (1 - fx) + along[c1]! * fx;
      // Between two cells the lift fades, and the paper at the very edge of a page would keep
      // half of its shadow. What the highest lift around turns to paper is paper, and takes
      // it; the table past the edge, darker under the same light, does not.
      if (most > gain) gain += (most - gain) * ease(((lumaOf(r, g, b) * most) / PAPER - 0.7) / 0.2);
      // A clamped array keeps each within 255.
      data[at] = r * gain;
      data[at + 1] = g * gain;
      data[at + 2] = b * gain;
    }
  }
}

const two = (n: number) => String(n).padStart(2, "0");

/** The name of a scan: its day and its time, as its file in the conversation shows them. */
export const scanName = (at: Date): string =>
  `Scan ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}h${two(at.getMinutes())}.jpg`;

/**
 * The photo of a page as a scan: turned upright, its paper evened out, a JPEG with a name of
 * its own. Throws when the browser cannot read the photo: it then goes as it is.
 */
export async function scanOf(file: File, at: Date = new Date()): Promise<File> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, SCAN_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error(botsText("browserCantDrawImages"));
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height);
    flattenPaper(pixels.data, width, height);
    context.putImageData(pixels, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", SCAN_QUALITY),
    );
    if (!blob) throw new Error(botsText("scanCouldntDone"));
    return new File([blob], scanName(at), { type: "image/jpeg", lastModified: at.getTime() });
  } finally {
    bitmap.close();
  }
}
