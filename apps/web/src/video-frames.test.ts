import { describe, expect, it } from "vitest";
import {
  formatVideoTime,
  frameDiff,
  selectSceneTimestamps,
  selectSheetTimestamps,
} from "./video-frames.ts";

describe("browser video frame selection helpers", () => {
  it("formats video timestamps cleanly including 60-second rollover", () => {
    expect(formatVideoTime(0)).toBe("0:00");
    expect(formatVideoTime(5.4)).toBe("0:05");
    expect(formatVideoTime(59.6)).toBe("1:00");
    expect(formatVideoTime(65.4, true)).toBe("1:05.4");
    expect(formatVideoTime(59.96, true)).toBe("1:00.0");
  });

  it("computes mean absolute Rec. 601 luminance difference between RGBA buffers", () => {
    const black = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255]);
    const white = new Uint8ClampedArray([255, 255, 255, 255, 255, 255, 255, 255]);
    const mid = new Uint8ClampedArray([128, 128, 128, 255, 128, 128, 128, 255]);
    expect(frameDiff(black, black)).toBe(0);
    expect(frameDiff(black, white)).toBeGreaterThanOrEqual(254);
    expect(frameDiff(black, mid)).toBeGreaterThan(120);
    expect(frameDiff(black, mid)).toBeLessThan(135);
    expect(frameDiff(new Uint8ClampedArray(0), black)).toBe(0);
  });

  it("prioritizes visual scene-change peaks with spacing and keeps chronological order", () => {
    // 20-second clip with two sharp UI transitions at 6.5 s and 14.0 s.
    const samples = Array.from({ length: 21 }, (_, i) => ({
      at: i,
      diff: i === 6 ? 42 : i === 7 ? 38 : i === 14 ? 30 : 0.4,
    }));
    const picked = selectSceneTimestamps(samples, 20, 4);
    expect(picked).toHaveLength(4);
    // Chronological order.
    expect([...picked].sort((a, b) => a - b)).toEqual(picked);
    // Both distinct scene transitions (6 s and 14 s) are captured; nearby 7 s is suppressed by minGap.
    expect(picked).toContain(6);
    expect(picked).toContain(14);
    expect(picked).not.toContain(7);

    // Very short clip returns a single safe point.
    expect(selectSceneTimestamps([], 0.3, 4)).toHaveLength(1);

    // Completely static clip still fills evenly for context.
    const flat = selectSceneTimestamps(
      Array.from({ length: 10 }, (_, i) => ({ at: i, diff: 0 })),
      10,
      3,
    );
    expect(flat.length).toBeGreaterThanOrEqual(1);
    expect(flat.length).toBeLessThanOrEqual(3);
  });

  it("builds chronological contact sheet timestamps combining anchors and scene peaks", () => {
    const samples = Array.from({ length: 20 }, (_, i) => ({
      at: i * 1.5,
      diff: i === 5 ? 50 : i === 13 ? 35 : 0.5,
    }));
    const sheet = selectSheetTimestamps(samples, 30, 9);
    expect(sheet.length).toBeGreaterThanOrEqual(5);
    expect(sheet.length).toBeLessThanOrEqual(9);
    expect([...sheet].sort((a, b) => a - b)).toEqual(sheet);
    expect(sheet[0]).toBeCloseTo(0.05, 1);
    expect(sheet[sheet.length - 1]).toBeGreaterThan(29);
    expect(sheet).toContain(7.5);
    expect(sheet).toContain(19.5);
  });
});
