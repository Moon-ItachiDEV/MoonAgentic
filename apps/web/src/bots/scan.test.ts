import { describe, expect, it } from "vitest";
import { flattenPaper, gainFor, gainMap, scanName } from "./scan.ts";

type Rgb = readonly [number, number, number];
const W = 400;
const H = 300;
const DARK_WOOD: Rgb = [72, 52, 38];
const WOOD: Rgb = [190, 150, 110];
const PAPER: Rgb = [240, 235, 224];
const INK: Rgb = [46, 46, 46];
const RED: Rgb = [196, 44, 48];

type What = "table" | "paper" | "writing" | "stamp" | "block";
const PAGE = { x0: 60, y0: 30, x1: 340, y1: 270 };
const STAMP = { x: 300, y: 232, r: 8 };
const BLOCK = { x0: 100, y0: 215, x1: 124, y1: 239 };

const whatAt = (x: number, y: number): What => {
  if (x < PAGE.x0 || x >= PAGE.x1 || y < PAGE.y0 || y >= PAGE.y1) return "table";
  if (Math.hypot(x - STAMP.x, y - STAMP.y) <= STAMP.r) return "stamp";
  if (x >= BLOCK.x0 && x < BLOCK.x1 && y >= BLOCK.y0 && y < BLOCK.y1) return "block";
  if (x >= 80 && x < 320 && y >= 50 && y < 200 && y % 12 < 2) return "writing";
  return "paper";
};
/** How much of the light reaches a place: all of it at the left, `dim` of it at the right. */
const lightAt = (x: number, dim: number) => 1 - (1 - dim) * (x / (W - 1));

/**
 * The photo of a page on a table, lit from the left: lines of writing, a red stamp and a block
 * of ink, the last two in the page's shadow.
 */
function photo(table: Rgb, dim = 0.5): Uint8ClampedArray {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const what = whatAt(x, y);
      const colour =
        what === "table" ? table : what === "paper" ? PAPER : what === "stamp" ? RED : INK;
      const at = (y * W + x) * 4;
      const light = lightAt(x, dim);
      data[at] = colour[0] * light;
      data[at + 1] = colour[1] * light;
      data[at + 2] = colour[2] * light;
      data[at + 3] = 255;
    }
  }
  return data;
}

const luma = (data: Uint8ClampedArray, x: number, y: number) => {
  const at = (y * W + x) * 4;
  return (data[at]! * 77 + data[at + 1]! * 150 + data[at + 2]! * 29) >> 8;
};
const rgb = (data: Uint8ClampedArray, x: number, y: number): Rgb => {
  const at = (y * W + x) * 4;
  return [data[at]!, data[at + 1]!, data[at + 2]!];
};
/** The darkest and the brightest of the places of a kind. */
function span(data: Uint8ClampedArray, kind: What, far = 0): { min: number; max: number } {
  let min = 255;
  let max = 0;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if (whatAt(x, y) !== kind) continue;
      // The table is judged away from the page: what touches the page is lifted with it.
      if (
        far &&
        x >= PAGE.x0 - far &&
        x < PAGE.x1 + far &&
        y >= PAGE.y0 - far &&
        y < PAGE.y1 + far
      ) {
        continue;
      }
      const l = luma(data, x, y);
      min = Math.min(min, l);
      max = Math.max(max, l);
    }
  }
  return { min, max };
}

describe("how much a place is lifted", () => {
  it("lifts paper to white, the more the deeper its shadow", () => {
    expect(gainFor(246)).toBeCloseTo(1, 5);
    expect(gainFor(205)).toBeCloseTo(1.2, 5);
    expect(gainFor(123)).toBeCloseTo(2, 5);
    // Brighter than paper: never made darker.
    expect(gainFor(255)).toBe(1);
  });

  it("lifts nothing where it is too dark for paper, and never more than two and a half times", () => {
    expect(gainFor(0)).toBe(1);
    expect(gainFor(60)).toBe(1);
    let most = 1;
    for (let bright = 0; bright <= 255; bright += 1) {
      const gain = gainFor(bright);
      expect(gain).toBeGreaterThanOrEqual(1);
      most = Math.max(most, gain);
    }
    expect(most).toBeGreaterThan(2.4);
    expect(most).toBeLessThan(2.55);
  });

  it("lifts nothing where the brightest is coloured: wood, skin", () => {
    // Paper under a lamp is a little yellow: still paper.
    expect(gainFor(205, 0.07)).toBeCloseTo(1.2, 5);
    expect(gainFor(205, 0.2)).toBeCloseTo(1.2, 5);
    expect(gainFor(205, 0.28)).toBeGreaterThan(1.05);
    expect(gainFor(205, 0.28)).toBeLessThan(1.15);
    expect(gainFor(205, 0.36)).toBe(1);
    expect(gainFor(205, 0.6)).toBe(1);
  });
});

describe("a photo of a page made a scan", () => {
  it("turns the paper white all over, in its shadow as in the light", () => {
    const data = photo(DARK_WOOD);
    const before = span(data, "paper");
    // In the photo the paper goes from white to grey.
    expect(before.max).toBeGreaterThan(215);
    expect(before.min).toBeLessThan(140);
    flattenPaper(data, W, H);
    const after = span(data, "paper");
    expect(after.min).toBeGreaterThanOrEqual(234);
    expect(after.max).toBeLessThanOrEqual(252);
  });

  it("keeps the writing dark", () => {
    const data = photo(DARK_WOOD);
    flattenPaper(data, W, H);
    expect(span(data, "writing").max).toBeLessThan(95);
    expect(span(data, "block").max).toBeLessThan(95);
  });

  it("leaves a dark table as it was taken", () => {
    const data = photo(DARK_WOOD);
    const taken = new Uint8ClampedArray(data);
    flattenPaper(data, W, H);
    let changed = 0;
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const nearPage =
          x >= PAGE.x0 - 20 && x < PAGE.x1 + 20 && y >= PAGE.y0 - 20 && y < PAGE.y1 + 20;
        if (!nearPage && luma(data, x, y) !== luma(taken, x, y)) changed += 1;
      }
    }
    expect(changed).toBe(0);
  });

  it("leaves a wooden table as bright as the paper's shadow as it was taken", () => {
    const data = photo(WOOD, 0.45);
    const taken = new Uint8ClampedArray(data);
    // At the left the wood is as bright as the paper is at the right.
    expect(luma(taken, 10, 150)).toBeGreaterThan(luma(taken, 330, 40));
    flattenPaper(data, W, H);
    expect(span(data, "table", 20)).toEqual(span(taken, "table", 20));
    expect(span(data, "paper").min).toBeGreaterThanOrEqual(234);
  });

  it("keeps a stamp red, lifted as the paper around it", () => {
    const data = photo(DARK_WOOD);
    const taken = new Uint8ClampedArray(data);
    flattenPaper(data, W, H);
    const [r0, g0, b0] = rgb(taken, STAMP.x, STAMP.y);
    const [r, g, b] = rgb(data, STAMP.x, STAMP.y);
    const lift = luma(data, STAMP.x + 14, STAMP.y) / luma(taken, STAMP.x + 14, STAMP.y);
    expect(lift).toBeGreaterThan(1.5);
    // As the paper, or a touch less: only paper takes the highest lift around.
    expect(r / r0).toBeGreaterThan(lift * 0.93);
    expect(r / r0).toBeLessThan(lift * 1.01);
    // The same red: its three colours went up together.
    expect(r / g).toBeCloseTo(r0 / g0, 0);
    expect(r / b).toBeCloseTo(r0 / b0, 0);
    expect(r).toBeGreaterThan(2.5 * g);
  });

  it("lifts a block of ink as one piece, with the paper around it", () => {
    const data = photo(DARK_WOOD);
    const taken = new Uint8ClampedArray(data);
    flattenPaper(data, W, H);
    const y = (BLOCK.y0 + BLOCK.y1) / 2;
    const liftAt = (x: number) => data[(y * W + x) * 4]! / taken[(y * W + x) * 4]!;
    const middle = liftAt((BLOCK.x0 + BLOCK.x1) / 2);
    const paper = luma(data, BLOCK.x0 - 6, y) / luma(taken, BLOCK.x0 - 6, y);
    expect(middle).toBeGreaterThan(1.1);
    expect(middle).toBeGreaterThan(paper * 0.93);
    expect(middle).toBeLessThan(paper * 1.01);
    expect(liftAt(BLOCK.x0 + 1)).toBeCloseTo(middle, 1);
    expect(liftAt(BLOCK.x1 - 2)).toBeCloseTo(middle, 1);
  });

  it("changes nothing in a photo with no paper in it", () => {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i += 1) {
      // A dark blue night, a lit orange window.
      const lit = i % W > 300 && i % W < 360;
      data.set(lit ? [230, 150, 60, 255] : [14, 18, 44, 255], i * 4);
    }
    const taken = new Uint8ClampedArray(data);
    flattenPaper(data, W, H);
    expect(data).toEqual(taken);
  });

  it("measures a photo of a few pixels too", () => {
    const data = new Uint8ClampedArray(5 * 4 * 4).fill(205);
    const map = gainMap(data, 5, 4);
    expect([map.cols, map.rows, map.cell]).toEqual([5, 4, 1]);
    for (const gain of map.gains) expect(gain).toBeCloseTo(246 / 206, 2);
    flattenPaper(data, 5, 4);
    expect(data[0]).toBeGreaterThanOrEqual(243);
  });
});

describe("the name of a scan", () => {
  it("says its day and its time", () => {
    expect(scanName(new Date(2026, 10, 30, 14, 5))).toBe("Scan 2026-11-30 14h05.jpg");
    expect(scanName(new Date(2027, 0, 3, 9, 41))).toBe("Scan 2027-01-03 09h41.jpg");
  });
});
