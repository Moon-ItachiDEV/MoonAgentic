import { existsSync, readdirSync, utimesSync } from "node:fs";
import path from "node:path";
import { MAX_IMAGE_BYTES, MAX_IMAGES_PER_MESSAGE } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import {
  AttachmentRefused,
  Attachments,
  cleanName,
  MAX_INLINE_IMAGE_BYTES,
  MAX_PENDING,
  PENDING_TTL_MS,
  sniffImage,
} from "../src/attachments.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const GIF = Buffer.from("GIF89a....");
const WEBP = Buffer.from("RIFF\0\0\0\0WEBPVP8 ");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

function setup() {
  const dir = cleanup.dir("moonagentic-images-");
  return { dir, images: new Attachments(dir) };
}

const status = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof AttachmentRefused ? error.status : error;
  }
  return "accepted";
};

describe("images sent with a message", () => {
  it("sniffs magic bytes, validates size/type, sanitizes names, and caps pending uploads", () => {
    for (const [bytes, mime] of [
      [PNG, "image/png"],
      [JPEG, "image/jpeg"],
      [GIF, "image/gif"],
      [WEBP, "image/webp"],
      [SVG, undefined],
      [Buffer.from("#!/bin/sh\n"), undefined],
      [Buffer.alloc(0), undefined],
    ] as const) {
      expect(sniffImage(bytes)).toBe(mime);
    }

    const { images } = setup();
    expect(status(() => images.add(Buffer.alloc(0)))).toBe(400);
    expect(status(() => images.add(SVG, "dessin.svg"))).toBe(415);
    expect(status(() => images.add(Buffer.from("#!/bin/sh\n"), "photo.png"))).toBe(415);
    expect(status(() => images.add(Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)])))).toBe(413);

    expect(images.add(PNG, "../../etc/capture d'écran.png")).toMatchObject({
      name: ".. .. etc capture d'écran.png",
      mime: "image/png",
      size: PNG.length,
    });
    expect(images.add(JPEG).name).toBe("image.jpg");
    expect(cleanName("  \u0000\n ", "image/webp")).toBe("image.webp");
    expect(cleanName("a".repeat(500), "image/gif")).toHaveLength(120);

    const capped = setup().images;
    for (let n = 0; n < MAX_PENDING; n++) capped.add(PNG);
    expect(status(() => capped.add(PNG))).toBe(429);
  });

  it("binds images atomically, blocks path traversal, sweeps/forgets, and builds agent blocks", () => {
    const { dir, images } = setup();
    const one = images.add(PNG, "un.png");
    const two = images.add(JPEG, "deux.jpg");
    expect(images.find("fil-1", one.id)).toBeUndefined();
    expect(status(() => images.bind("fil-1", [one.id, "absente"]))).toBe(404);
    expect(status(() => images.bind("fil-1", [one.id, one.id]))).toBe(400);
    const tooMany = Array.from({ length: MAX_IMAGES_PER_MESSAGE + 1 }, (_, n) => `image-${n}`);
    expect(status(() => images.bind("fil-1", tooMany))).toBe(400);
    expect(existsSync(path.join(dir, "fil-1"))).toBe(false);

    expect(images.bind("fil-1", [one.id, two.id])).toEqual([one, two]);
    expect(images.find("fil-1", one.id)).toMatchObject({ image: one });
    expect(images.find("fil-2", one.id)).toBeUndefined();
    expect(status(() => images.bind("fil-2", [one.id]))).toBe(404);

    // Path traversal guards.
    expect(images.find("fil-1", `../fil-1/${one.id}`)).toBeUndefined();
    expect(images.find(`../${path.basename(dir)}/fil-1`, one.id)).toBeUndefined();
    expect(images.find(".", one.id)).toBeUndefined();
    const pending = images.add(PNG);
    expect(images.find("pending", pending.id)).toBeUndefined();
    expect(status(() => images.bind("../ailleurs", [pending.id]))).toBe(404);
    images.forget("..");
    images.forget("pending");
    images.discard(`../fil-1/${one.id}`);
    expect(images.find("fil-1", one.id)).toMatchObject({ image: one });
    expect(existsSync(path.join(dir, "pending"))).toBe(true);

    // Discard, TTL sweep, and forget.
    const removed = images.add(PNG);
    const old = images.add(PNG);
    images.discard(removed.id);
    expect(status(() => images.bind("fil-1", [removed.id]))).toBe(404);
    expect(readdirSync(path.join(dir, "pending")).some((f) => f.startsWith(removed.id))).toBe(
      false,
    );
    const longAgo = new Date(Date.now() - PENDING_TTL_MS - 60_000);
    for (const name of [`${old.id}.png`, `${old.id}.json`]) {
      utimesSync(path.join(dir, "pending", name), longAgo, longAgo);
    }
    images.sweep();
    expect(readdirSync(path.join(dir, "pending")).sort()).toEqual(
      [`${pending.id}.png`, `${pending.id}.json`].sort(),
    );
    images.forget("fil-1");
    expect(images.find("fil-1", one.id)).toBeUndefined();
    expect(existsSync(path.join(dir, "fil-1"))).toBe(false);

    // Agent prompt blocks: inline small images when supported, link large/unsupported ones.
    const small = images.add(PNG, "petite.png");
    const large = images.add(Buffer.concat([PNG, Buffer.alloc(MAX_INLINE_IMAGE_BYTES)]), "g.png");
    const sent = images.bind("fil-3", [small.id, large.id]);
    const [inline, linked] = images.blocks("fil-3", sent, true);
    expect(inline).toEqual({ type: "image", mimeType: "image/png", data: PNG.toString("base64") });
    expect(linked).toMatchObject({ type: "resource_link", name: "g.png", mimeType: "image/png" });
    const links = images.blocks("fil-3", sent, false);
    expect(links.map((b) => b.type)).toEqual(["resource_link", "resource_link"]);
    expect(links[0]).toMatchObject({ name: "petite.png", size: PNG.length });
    expect((links[0] as { uri: string }).uri).toMatch(/^file:\/\/.*fil-3\/[0-9a-f-]+\.png$/);
    images.forget("fil-3");
    expect(images.blocks("fil-3", sent, true)).toEqual([]);
  });
});
