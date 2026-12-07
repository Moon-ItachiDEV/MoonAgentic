import { MAX_IMAGE_BYTES, MAX_IMAGES_PER_MESSAGE, MAX_VIDEO_BYTES } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as I from "./images.ts";

const dt = (types: string[], files: string[], items: string[] = []) =>
  ({
    types,
    files: files.map((name) => ({ name })),
    items: items.map((name) => ({ kind: "file", getAsFile: () => ({ name }) })),
  }) as unknown as DataTransfer;

describe("images joined to a message", () => {
  it("plans, resizes, renames JPEGs, enforces limits, and filters paste/drop", async () => {
    for (const [mime, size, exp] of [
      ["image/png", 2000, "send"],
      ["image/webp", I.REDRAW_OVER_BYTES, "send"],
      ["image/jpeg", I.REDRAW_OVER_BYTES + 1, "redraw"],
      ["image/heic", 2000, "redraw"],
      ["image/bmp", 2000, "redraw"],
      ["image/gif", I.REDRAW_OVER_BYTES + 1, "send"],
      ["image/gif", MAX_IMAGE_BYTES + 1, "refuse"],
      ["image/svg+xml", 2000, "refuse"],
      ["video/mp4", 1024 * 1024, "video"],
      ["video/webm", MAX_VIDEO_BYTES, "video"],
      ["video/quicktime", MAX_VIDEO_BYTES + 1, "refuse"],
      ["application/pdf", 2000, "refuse"],
      ["", 2000, "refuse"],
    ] as const)
      expect(I.planFor(mime, size)).toBe(exp);

    expect(I.isVideoFile({ type: "video/mp4", name: "a.bin" })).toBe(true);
    expect(I.isVideoFile({ type: "", name: "capture.MOV" })).toBe(true);
    expect(I.isVideoFile({ type: "image/png", name: "fake.mp4" })).toBe(false);
    expect([
      I.formatDuration(0),
      I.formatDuration(5.2),
      I.formatDuration(65),
      I.formatDuration(NaN),
    ]).toEqual(["0:00", "0:05", "1:05", "0:00"]);

    const clip = new File([new Uint8Array(16)], "clip.mp4", { type: "video/mp4" });
    expect(await I.prepareImage(clip)).toEqual({ blob: clip, name: "clip.mp4" });
    const huge = { name: "huge.mp4", type: "video/mp4", size: MAX_VIDEO_BYTES + 1 } as File;
    await expect(I.prepareImage(huge)).rejects.toThrow(I.TOO_HEAVY_VIDEO);

    for (const [w, h, ew, eh] of [
      [800, 600, 800, 600],
      [4096, 2048, I.REDRAW_MAX_SIDE, I.REDRAW_MAX_SIDE / 2],
      [3000, 4000, 1536, 2048],
      [10_000, 2, 2048, 1],
    ] as const)
      expect(I.fitWithin(w, h)).toEqual({ width: ew, height: eh });

    const names = ["IMG_0042.HEIC", "capture d'écran.png", "sans-extension", ""].map(I.jpegName);
    expect(names).toEqual([
      "IMG_0042.jpg",
      "capture d'écran.jpg",
      "sans-extension.jpg",
      "image.jpg",
    ]);
    expect([
      I.roomFor(0, 3),
      I.roomFor(MAX_IMAGES_PER_MESSAGE - 2, 5),
      I.roomFor(MAX_IMAGES_PER_MESSAGE, 1),
    ]).toEqual([3, 2, 0]);

    const pasted = (t: DataTransfer | null) => I.pastedImages(t).map((f) => f.name);
    expect(pasted(dt(["Files"], ["capture.png"]))).toEqual(["capture.png"]);
    expect(pasted(dt(["Files"], [], ["ecran.png"]))).toEqual(["ecran.png"]);
    expect(pasted(dt(["text/html", "Files"], ["photo.jpg"]))).toHaveLength(1);
    expect(pasted(dt(["text/plain", "text/html", "Files"], ["cellules.png"]))).toEqual([]);
    expect([pasted(dt(["text/plain"], [])), pasted(null)]).toEqual([[], []]);
    expect([
      I.carriesFiles(dt(["Files"], [])),
      I.carriesFiles(dt(["text/plain"], [])),
      I.carriesFiles(null),
    ]).toEqual([true, false, false]);
  });
});
