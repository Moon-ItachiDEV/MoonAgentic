import { describe, expect, it, vi } from "vitest";
import {
  extractVideoAnalysis,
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

  /**
   * A browser's video and canvas, reduced to what the extraction asks of them. The video shows a
   * new scene every 7 s; with `quick`, it has `fastSeek`, which lands on the key image before the
   * instant asked (one every 4 s here), as Safari's and Firefox's does. Each image drawn is
   * remembered with the instant it shows, and each badge with what it says.
   */
  function fakeBrowser(quick: boolean) {
    type Fn = () => void;
    const listeners = new Map<string, Set<Fn>>();
    const emit = (type: string) => [...(listeners.get(type) ?? [])].forEach((fn) => fn());
    let at = 0;
    const land = (t: number) =>
      queueMicrotask(() => {
        at = t;
        emit("seeked");
      });
    const video = {
      src: "",
      readyState: 0,
      videoWidth: 640,
      videoHeight: 360,
      duration: 20,
      get currentTime() {
        return at;
      },
      set currentTime(t: number) {
        land(t);
      },
      ...(quick ? { fastSeek: (t: number) => land(Math.floor(t / 4) * 4) } : {}),
      addEventListener(type: string, fn: Fn, options?: { once?: boolean }) {
        const once: Fn = () => {
          listeners.get(type)?.delete(once);
          fn();
        };
        const kept = options?.once ? once : fn;
        Object.assign(fn, { kept });
        listeners.set(type, (listeners.get(type) ?? new Set()).add(kept));
      },
      removeEventListener(type: string, fn: Fn & { kept?: Fn }) {
        listeners.get(type)?.delete(fn.kept ?? fn);
      },
      load() {
        if (!video.src) return;
        queueMicrotask(() => {
          video.readyState = 4;
          emit("loadeddata");
        });
      },
      pause() {},
      removeAttribute() {
        video.src = "";
      },
    };
    const canvas = () => {
      const made = {
        width: 0,
        height: 0,
        shown: [] as number[],
        labels: [] as string[],
        getContext: () => ({
          drawImage: () => void made.shown.push(at),
          getImageData: () => ({
            data: new Uint8ClampedArray(64 * 36 * 4).fill(Math.floor(at / 7) * 90),
          }),
          fillText: (label: string) => void made.labels.push(label),
          measureText: () => ({ width: 40 }),
          ...Object.fromEntries(
            ["fillRect", "save", "restore", "beginPath", "roundRect", "rect", "fill"].map((n) => [
              n,
              () => {},
            ]),
          ),
        }),
        toBlob(done: (blob: Blob) => void) {
          done(new Blob([JSON.stringify({ shown: made.shown, labels: made.labels })]));
          made.shown = [];
          made.labels = [];
        },
      };
      return made;
    };
    vi.stubGlobal("document", {
      createElement: (tag: string) => (tag === "video" ? video : canvas()),
    });
  }

  for (const quick of [false, true]) {
    it(`labels each image kept with the instant it shows${quick ? ", where the browser seeks fast" : ""}`, async () => {
      fakeBrowser(quick);
      try {
        const analysis = await extractVideoAnalysis(new File(["x"], "clip.mp4"));
        const drawn = async (blob: Blob) =>
          JSON.parse(await blob.text()) as { shown: number[]; labels: string[] };
        const keys = analysis!.frames.filter((f) => f.kind === "key");
        expect(keys).toHaveLength(3);
        for (const key of keys) {
          const { shown, labels } = await drawn(key.blob);
          expect(shown).toHaveLength(1);
          expect(Math.abs(key.at! - shown[0]!)).toBeLessThan(0.1);
          expect(labels).toEqual([formatVideoTime(shown[0]!, true)]);
        }
        // The contact sheet: as many instants as images, each under its own time.
        const sheet = await drawn(analysis!.frames.find((f) => f.kind === "sheet")!.blob);
        expect(sheet.shown.length).toBeGreaterThanOrEqual(5);
        expect(new Set(sheet.shown).size).toBe(sheet.shown.length);
        expect(sheet.labels).toEqual(sheet.shown.map((t) => formatVideoTime(t, true)));
        // The two changes of scene, at 7 s and 14 s, are among the images kept.
        const scenes = new Set(keys.map((k) => Math.floor(k.at! / 7)));
        expect(scenes.size).toBeGreaterThanOrEqual(2);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  }
});
