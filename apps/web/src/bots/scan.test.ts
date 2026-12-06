import { describe, expect, it } from "vitest";
import { flattenPaper, gainFor, gainMap, scanName } from "./scan.ts";

type Rgb = readonly [number, number, number];
type What = "table" | "paper" | "writing" | "stamp" | "block";
const [W, H] = [400, 300];
const [DARK_WOOD, WOOD, PAPER, INK, RED] = [
  [72, 52, 38],
  [190, 150, 110],
  [240, 235, 224],
  [46, 46, 46],
  [196, 44, 48],
] as const;
const PAGE = { x0: 60, y0: 30, x1: 340, y1: 270 };
const STAMP = { x: 300, y: 232, r: 8 };
const BLOCK = { x0: 100, y0: 215, x1: 124, y1: 239 };

const inBox = (x: number, y: number, b: typeof PAGE, pad = 0) =>
  x >= b.x0 - pad && x < b.x1 + pad && y >= b.y0 - pad && y < b.y1 + pad;

const whatAt = (x: number, y: number): What => {
  if (!inBox(x, y, PAGE)) return "table";
  if (Math.hypot(x - STAMP.x, y - STAMP.y) <= STAMP.r) return "stamp";
  if (inBox(x, y, BLOCK)) return "block";
  return x >= 80 && x < 320 && y >= 50 && y < 200 && y % 12 < 2 ? "writing" : "paper";
};

function photo(table: Rgb, dim = 0.5): Uint8ClampedArray {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const w = whatAt(x, y);
      const c = w === "table" ? table : w === "paper" ? PAPER : w === "stamp" ? RED : INK;
      const light = 1 - (1 - dim) * (x / (W - 1));
      const i = (y * W + x) * 4;
      data.set([c[0] * light, c[1] * light, c[2] * light, 255], i);
    }
  }
  return data;
}

const luma = (d: Uint8ClampedArray, x: number, y: number) => {
  const i = (y * W + x) * 4;
  return (d[i]! * 77 + d[i + 1]! * 150 + d[i + 2]! * 29) >> 8;
};
const rgb = (d: Uint8ClampedArray, x: number, y: number): Rgb => {
  const i = (y * W + x) * 4;
  return [d[i]!, d[i + 1]!, d[i + 2]!];
};

function span(d: Uint8ClampedArray, kind: What, far = 0) {
  let [min, max] = [255, 0];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (whatAt(x, y) !== kind || (far && inBox(x, y, PAGE, far))) continue;
      const l = luma(d, x, y);
      if (l < min) min = l;
      if (l > max) max = l;
    }
  }
  return { min, max };
}

describe("scan gain, paper flattening, and naming", () => {
  it("computes gainFor across brightness and chroma limits", () => {
    for (const [b, c, exp] of [
      [246, undefined, 1],
      [205, undefined, 1.2],
      [123, undefined, 2],
      [205, 0.07, 1.2],
      [205, 0.2, 1.2],
    ] as const) {
      expect(gainFor(b, c)).toBeCloseTo(exp, 5);
    }
    expect([gainFor(255), gainFor(0), gainFor(60), gainFor(205, 0.36), gainFor(205, 0.6)]).toEqual([
      1, 1, 1, 1, 1,
    ]);
    let most = 1;
    for (let b = 0; b <= 255; b++) {
      const g = gainFor(b);
      expect(g).toBeGreaterThanOrEqual(1);
      most = Math.max(most, g);
    }
    expect(most).toBeGreaterThan(2.4);
    expect(most).toBeLessThan(2.55);
    expect(gainFor(205, 0.28)).toBeGreaterThan(1.05);
    expect(gainFor(205, 0.28)).toBeLessThan(1.15);
  });

  it("whitens shadowed paper while preserving writing, dark table, red stamp, and ink block", () => {
    const data = photo(DARK_WOOD);
    const taken = new Uint8ClampedArray(data);
    const before = span(data, "paper");
    expect(before.max).toBeGreaterThan(215);
    expect(before.min).toBeLessThan(140);
    flattenPaper(data, W, H);

    const after = span(data, "paper");
    expect(after.min).toBeGreaterThanOrEqual(234);
    expect(after.max).toBeLessThanOrEqual(252);
    expect(span(data, "writing").max).toBeLessThan(95);
    expect(span(data, "block").max).toBeLessThan(95);

    let changed = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++)
        if (!inBox(x, y, PAGE, 20) && luma(data, x, y) !== luma(taken, x, y)) changed++;
    }
    expect(changed).toBe(0);

    const [r0, g0, b0] = rgb(taken, STAMP.x, STAMP.y);
    const [r, g, b] = rgb(data, STAMP.x, STAMP.y);
    const lift = luma(data, STAMP.x + 14, STAMP.y) / luma(taken, STAMP.x + 14, STAMP.y);
    expect(lift).toBeGreaterThan(1.5);
    expect(r / r0).toBeGreaterThan(lift * 0.93);
    expect(r / r0).toBeLessThan(lift * 1.01);
    expect(r / g).toBeCloseTo(r0 / g0, 0);
    expect(r / b).toBeCloseTo(r0 / b0, 0);
    expect(r).toBeGreaterThan(2.5 * g);

    const y = (BLOCK.y0 + BLOCK.y1) / 2;
    const liftAt = (x: number) => data[(y * W + x) * 4]! / taken[(y * W + x) * 4]!;
    const mid = liftAt((BLOCK.x0 + BLOCK.x1) / 2);
    const paper = luma(data, BLOCK.x0 - 6, y) / luma(taken, BLOCK.x0 - 6, y);
    expect(mid).toBeGreaterThan(1.1);
    expect(mid).toBeGreaterThan(paper * 0.93);
    expect(mid).toBeLessThan(paper * 1.01);
    expect(liftAt(BLOCK.x0 + 1)).toBeCloseTo(mid, 1);
    expect(liftAt(BLOCK.x1 - 2)).toBeCloseTo(mid, 1);
  });

  it("leaves bright wood, paperless night photos untouched, handles tiny images, and formats scanName", () => {
    const wood = photo(WOOD, 0.45);
    const takenWood = new Uint8ClampedArray(wood);
    expect(luma(takenWood, 10, 150)).toBeGreaterThan(luma(takenWood, 330, 40));
    flattenPaper(wood, W, H);
    expect(span(wood, "table", 20)).toEqual(span(takenWood, "table", 20));
    expect(span(wood, "paper").min).toBeGreaterThanOrEqual(234);

    const night = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      night.set(i % W > 300 && i % W < 360 ? [230, 150, 60, 255] : [14, 18, 44, 255], i * 4);
    }
    const takenNight = new Uint8ClampedArray(night);
    flattenPaper(night, W, H);
    expect(night).toEqual(takenNight);

    const tiny = new Uint8ClampedArray(5 * 4 * 4).fill(205);
    const map = gainMap(tiny, 5, 4);
    expect([map.cols, map.rows, map.cell]).toEqual([5, 4, 1]);
    for (const gain of map.gains) expect(gain).toBeCloseTo(246 / 206, 2);
    flattenPaper(tiny, 5, 4);
    expect(tiny[0]).toBeGreaterThanOrEqual(243);

    expect(scanName(new Date(2026, 10, 30, 14, 5))).toBe("Scan 2026-11-30 14h05.jpg");
    expect(scanName(new Date(2027, 0, 3, 9, 41))).toBe("Scan 2027-01-03 09h41.jpg");
  });
});
