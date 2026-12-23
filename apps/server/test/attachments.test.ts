import { createHash, randomUUID } from "node:crypto";
import { readFileSync, existsSync, mkdirSync, readdirSync, utimesSync } from "node:fs";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import {
  UPLOAD_CHUNK,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_MESSAGE,
  MAX_VIDEO_FRAMES,
} from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import {
  AttachmentRefused,
  Attachments,
  cleanName,
  MAX_INLINE_IMAGE_BYTES,
  MAX_PENDING,
  MAX_RECEIPTS,
  PENDING_TTL_MS,
  PLAYBACK_TICKET_TTL_MS,
  sniffAttachment,
  sniffImage,
  sniffVideo,
} from "../src/attachments.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const GIF = Buffer.from("GIF89a....");
const WEBP = Buffer.from("RIFF\0\0\0\0WEBPVP8 ");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
]);
const MOV = Buffer.from([
  0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20, 0x00, 0x00, 0x02, 0x00,
  0x71, 0x74, 0x20, 0x20,
]);
const WEBM = Buffer.concat([
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84]),
  Buffer.from("webm"),
]);
const HEIC = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0x00, 0x00, 0x00, 0x00,
]);
const MKV = Buffer.concat([
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x88]),
  Buffer.from("matroska"),
]);

function setup(now?: () => number) {
  const dir = cleanup.dir("moonagentic-images-");
  return { dir, images: new Attachments(dir, now) };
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

    // A failure in the middle of moving the second file must restore both uploads.
    mkdirSync(path.join(dir, "blocked", `${two.id}.json`), { recursive: true });
    expect(() => images.bind("blocked", [one.id, two.id])).toThrow();
    expect(images.find("blocked", one.id)).toBeUndefined();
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

  it("sniffs videos, streams uploads safely, manages sidecar frames/tickets, and adapts blocks per agent", async () => {
    for (const [bytes, mime] of [
      [MP4, "video/mp4"],
      [MOV, "video/quicktime"],
      [WEBM, "video/webm"],
      [HEIC, undefined],
      [MKV, undefined],
      [PNG, undefined],
    ] as const) {
      expect(sniffVideo(bytes)).toBe(mime);
    }
    expect(sniffAttachment(MP4)).toBe("video/mp4");
    expect(sniffAttachment(PNG)).toBe("image/png");
    expect(cleanName("", "video/quicktime")).toBe("video.mov");

    let clock = 1_000_000;
    const { dir, images } = setup(() => clock);

    // Stream upload in small chunks.
    const streamed = await images.addStream(
      Readable.from([MP4.subarray(0, 8), MP4.subarray(8), Buffer.alloc(128, 0x42)]),
      { name: "bug-ui.mp4" },
    );
    expect(streamed).toMatchObject({
      name: "bug-ui.mp4",
      mime: "video/mp4",
      size: MP4.length + 128,
    });

    // Reject invalid bytes and oversized images early without destroying the source stream
    // (so `http.ts` can drain the rest via `dropRest` instead of causing ECONNRESET on Windows).
    const badStream = new PassThrough();
    const badDone = images.addStream(badStream, { name: "bad.mp4" });
    badStream.write(Buffer.alloc(128, 0x00));
    await expect(badDone).rejects.toMatchObject({ status: 415 });
    expect(badStream.destroyed).toBe(false);
    badStream.end();

    const heavyStream = new PassThrough();
    const heavyDone = images.addStream(heavyStream, {
      name: "heavy.png",
      contentLength: MAX_IMAGE_BYTES + 12,
    });
    heavyStream.write(Buffer.concat([PNG, Buffer.alloc(64)]));
    await expect(heavyDone).rejects.toMatchObject({ status: 413 });
    expect(heavyStream.destroyed).toBe(false);
    heavyStream.end();

    expect(readdirSync(path.join(dir, "pending")).some((f) => f.endsWith(".tmp"))).toBe(false);

    // Sidecar frames + metadata + cap enforcement.
    const withPoster = images.addFrame(streamed.id, JPEG, {
      kind: "poster",
      at: 0.1,
      meta: { duration: 15.4, width: 1280, height: 720, hasAudio: true },
    });
    expect(withPoster).toMatchObject({ duration: 15.4, width: 1280, height: 720, hasAudio: true });
    images.addFrame(streamed.id, JPEG, { kind: "sheet" });
    for (let i = 0; i < MAX_VIDEO_FRAMES; i++) {
      images.addFrame(streamed.id, JPEG, { kind: "key", at: i * 2.5 });
    }
    expect(status(() => images.addFrame(streamed.id, JPEG, { kind: "key", at: 15 }))).toBe(400);
    expect(status(() => images.addFrame(streamed.id, GIF, { kind: "poster" }))).toBe(415);

    expect(() =>
      images.bindForMessage("failed", [streamed.id], () => {
        throw new Error("écriture");
      }),
    ).toThrow("écriture");
    expect(images.findFrame("failed", streamed.id, "poster")).toBeUndefined();
    // Bind moves video + .frames folder cleanly to thread directory.
    const [bound] = images.bind("fil-vid", [streamed.id]);
    expect(bound!.frames?.length).toBe(MAX_VIDEO_FRAMES + 2);
    expect(images.findFrame("fil-vid", bound!.id, "poster")?.mime).toBe("image/jpeg");
    expect(images.findFrame("fil-vid", bound!.id, "sheet")?.mime).toBe("image/jpeg");
    expect(images.findFrame("fil-vid", bound!.id, "../evil")).toBeUndefined();

    // Handover transfer rolls back video + frames if persistence throws, and moves them on success.
    expect(() =>
      images.transferForHandover("fil-vid", "fil-next", [bound!], () => {
        throw new Error("handover-fail");
      }),
    ).toThrow("handover-fail");
    expect(images.findFrame("fil-vid", bound!.id, "poster")?.mime).toBe("image/jpeg");
    expect(images.find("fil-next", bound!.id)).toBeUndefined();
    images.transferForHandover("fil-vid", "fil-next", [bound!], () => undefined);
    expect(images.find("fil-vid", bound!.id)).toBeUndefined();
    expect(images.findFrame("fil-next", bound!.id, "poster")?.mime).toBe("image/jpeg");
    images.transferForHandover("fil-next", "fil-vid", [bound!], () => undefined);

    // Adaptive blocks: image-only agent receives link + context text + sheet + keyframes.
    const standard = images.blocks("fil-vid", [bound!], true, {
      nativeVideo: false,
      hasInspectTool: true,
    });
    expect(standard[0]).toMatchObject({ type: "resource_link", mimeType: "video/mp4" });
    expect(standard[1]).toMatchObject({
      type: "text",
      text: expect.stringContaining(`video_id="${bound!.id}"`),
    });
    expect(standard.slice(2).every((b) => b.type === "image")).toBe(true);
    expect(standard.slice(2)).toHaveLength(MAX_VIDEO_FRAMES + 1); // sheet + 6 keys

    // Native-video agent (Antigravity/Gemini): link + text + overview sheet only.
    const native = images.blocks("fil-vid", [bound!], true, {
      nativeVideo: true,
      hasInspectTool: true,
    });
    expect(native).toHaveLength(3);
    expect(native[2]).toMatchObject({ type: "image", mimeType: "image/jpeg" });

    // Non-vision agent: link + text only.
    const noVision = images.blocks("fil-vid", [bound!], false);
    expect(noVision.map((b) => b.type)).toEqual(["resource_link", "text"]);

    // Playback tickets: reuse, expiry, per-device revocation, and thread deletion cleanup.
    const t1 = images.issueTicket("fil-vid", bound!.id, "dev-1");
    const t2 = images.issueTicket("fil-vid", bound!.id, "dev-1");
    expect(t2.ticket).toBe(t1.ticket);
    expect(images.resolveTicket(t1.ticket)).toEqual({ threadId: "fil-vid", id: bound!.id });
    images.forgetTickets((dev) => dev === "dev-1");
    expect(images.resolveTicket(t1.ticket)).toBeUndefined();

    const tOwner = images.issueTicket("fil-vid", bound!.id);
    clock += PLAYBACK_TICKET_TTL_MS + 1;
    expect(images.resolveTicket(tOwner.ticket)).toBeUndefined();

    const tFresh = images.issueTicket("fil-vid", bound!.id);
    images.forget("fil-vid");
    expect(images.resolveTicket(tFresh.ticket)).toBeUndefined();
    expect(images.findFrame("fil-vid", bound!.id, "poster")).toBeUndefined();
  });
});

describe("interrupted transfers", () => {
  it("resumes a file at the committed offset across restart, single receipt after a lost response", async () => {
    const { dir, images } = setup();
    const key = randomUUID();
    const source = Buffer.concat([PNG, Buffer.alloc(UPLOAD_CHUNK + 48, 5)]);
    const meta = {
      name: "témoin.png",
      offset: 0,
      total: source.length,
      digest: createHash("sha256").update(source).digest("hex"),
    };
    const part = source.subarray(0, UPLOAD_CHUNK),
      end = source.subarray(UPLOAD_CHUNK);
    await expect(images.receiveChunk("one", key, meta, part)).resolves.toMatchObject({
      offset: UPLOAD_CHUNK,
    });
    const recovered = new Attachments(dir);
    expect(recovered.transferStatus("two", key)).toEqual({ offset: 0 });
    expect(recovered.transferStatus("one", key)).toEqual({
      offset: UPLOAD_CHUNK,
      digest: meta.digest,
    });
    await expect(recovered.receiveChunk("one", key, meta, part)).rejects.toMatchObject({
      status: 409,
    });
    const last = { ...meta, offset: UPLOAD_CHUNK };
    const progress = await recovered.receiveChunk("one", key, last, end);
    expect(progress.image?.size).toBe(source.length);
    expect(recovered.transferStatus("one", key)).toEqual(progress);
    expect(await recovered.receiveChunk("one", key, last, end)).toEqual(progress);
    const id = progress.image!.id;
    const bound = recovered.bind("thread", [id]);
    expect(bound[0]?.id).toBe(id);
    expect(readFileSync(recovered.find("thread", id)!.file).equals(source)).toBe(true);
    expect(() => recovered.transferStatus("one", key)).toThrow("déjà envoyée");
    recovered.cancelTransfer("one", key);
    expect(recovered.find("thread", id)?.image.id).toBe(id);
  });
  it("rejects incomplete or damaged fragments, expires unfinished files and never overwrites a different transfer", async () => {
    let now = Date.now();
    const { images } = setup(() => now);
    const key = randomUUID();
    const opts = { name: "demo", offset: 0, total: PNG.length, digest: "0".repeat(64) };
    await expect(images.receiveChunk("a", key, opts, PNG.subarray(1))).rejects.toThrow("incomplet");
    await expect(images.receiveChunk("a", key, opts, PNG)).rejects.toMatchObject({ status: 422 });
    expect(() => images.transferStatus("a", key)).toThrow("expirée");
    const waiting = randomUUID();
    await images.receiveChunk(
      "a",
      waiting,
      { ...opts, total: UPLOAD_CHUNK + 12 },
      Buffer.concat([PNG, Buffer.alloc(UPLOAD_CHUNK - PNG.length)]),
    );
    await expect(
      images.receiveChunk("a", waiting, { ...opts, digest: "a".repeat(64) }, PNG),
    ).rejects.toMatchObject({ status: 409 });
    now += PENDING_TTL_MS;
    expect(() => images.transferStatus("a", waiting)).toThrow("expiré");
    images.cancelTransfer("a", waiting);
    expect(() => images.transferStatus("a", "not-a-transfer")).toThrow("invalide");
  });
});

describe("drafts removed before the browser obtains the attachment id", () => {
  it("takes back a completed upload by its own device key and never a bound message", async () => {
    const { images, dir } = setup();
    const key = randomUUID();
    const a = await images.addDraftStream("device-a", key, Readable.from([PNG]));
    const b = await images.addDraftStream("device-b", key, Readable.from([JPEG]));
    expect(b.id).not.toBe(a.id);
    images.cancelDraft("device-b", key);
    images.cancelDraft("device-b", key);
    expect(readdirSync(path.join(dir, "pending")).sort()).toEqual([a.id + ".json", a.id + ".png"]);
    images.bind("fil", [a.id]);
    images.cancelDraft("device-a", key);
    expect(images.find("fil", a.id)?.image).toMatchObject({ id: a.id });
  });
  it("honours cancellation before, during and immediately after an upload", async () => {
    const { images, dir } = setup();
    const early = randomUUID();
    images.cancelDraft("owner", early);
    await expect(images.addDraftStream("owner", early, Readable.from([PNG]))).rejects.toMatchObject(
      { status: 409 },
    );
    const inFlight = randomUUID();
    const stream = new PassThrough();
    const pending = images.addDraftStream("owner", inFlight, stream);
    stream.write(MP4);
    images.cancelDraft("owner", inFlight);
    stream.end();
    await expect(pending).rejects.toMatchObject({ status: 409 });
    expect(readdirSync(path.join(dir, "pending"))).toEqual([]);
    const late = randomUUID();
    await images.addDraftStream("owner", late, Readable.from([PNG]));
    images.cancelDraft("owner", late);
    expect(readdirSync(path.join(dir, "pending"))).toEqual([]);
  });
  it("rejects collisions and clears temporary keys after the acknowledgement window", async () => {
    let now = 1000;
    const { images } = setup(() => now);
    const key = randomUUID();
    const upload = () => images.addDraftStream("owner", key, Readable.from([PNG]));
    expect(() => images.cancelDraft("owner", "invalid")).toThrow(AttachmentRefused);
    const first = await upload();
    await expect(upload()).rejects.toMatchObject({ status: 409 });
    now += 120001;
    expect((await upload()).id).not.toBe(first.id);
  });

  it("never refuses a file for transfers already sent, cancelled or damaged", async () => {
    const { dir, images } = setup();
    const digest = createHash("sha256").update(PNG).digest("hex");
    const send = (key: string, sum = digest) =>
      images.receiveChunk("a", key, { name: "x", offset: 0, total: PNG.length, digest: sum }, PNG);
    const sent = randomUUID();
    for (let i = 0; i < MAX_PENDING; i++) {
      const key = i === 0 ? sent : randomUUID();
      if (i % 3 === 2) {
        await expect(send(key, "0".repeat(64))).rejects.toMatchObject({ status: 422 });
        continue;
      }
      const { image } = await send(key);
      if (i % 3 === 1) images.cancelTransfer("a", key);
      else images.bind("fil", [image!.id]);
    }
    // None of them waits here any more, whichever way the next file comes.
    expect(images.add(PNG)).toMatchObject({ mime: "image/png" });
    await expect(images.addStream(Readable.from([PNG]))).resolves.toMatchObject({
      mime: "image/png",
    });
    await expect(send(randomUUID())).resolves.toMatchObject({ offset: PNG.length });
    // Its receipt still keeps the first from being sent twice.
    await expect(send(sent)).rejects.toMatchObject({ status: 410 });

    // They do not pile up either: past the limit the oldest go, never one still waiting.
    const pending = path.join(dir, "pending");
    const { utimesSync, writeFileSync } = await import("node:fs");
    const receipts = () => readdirSync(pending).filter((f) => f.endsWith(".receipt.json"));
    const waiting = receipts().filter((f) =>
      readdirSync(pending).includes(f.replace(".receipt.json", ".json")),
    );
    expect(waiting).toHaveLength(1);
    for (const [i, file] of receipts().entries())
      utimesSync(path.join(pending, file), Date.now() / 1000, Date.now() / 1000 - 600 + i);
    const old = JSON.stringify({ expires: Date.now() + PENDING_TTL_MS });
    while (receipts().length < MAX_RECEIPTS + 40)
      writeFileSync(path.join(pending, `${randomUUID()}.receipt.json`), old);
    await send(randomUUID());
    expect(receipts().length).toBeLessThanOrEqual(MAX_RECEIPTS + 2);
    expect(receipts()).toEqual(expect.arrayContaining(waiting));
  });

  it("counts abandoned transfers toward MAX_PENDING and sweeps paired .part cleanly", async () => {
    let now = Date.now();
    const { dir, images } = setup(() => now);
    const pending = path.join(dir, "pending");
    const key = randomUUID();
    const data = Buffer.concat([PNG, Buffer.alloc(UPLOAD_CHUNK, 3)]);
    const digest = createHash("sha256").update(data).digest("hex");
    await images.receiveChunk(
      "a",
      key,
      { name: "chunk.png", offset: 0, total: data.length, digest },
      data.subarray(0, UPLOAD_CHUNK),
    );
    const receiptName = readdirSync(pending).find((f) => f.endsWith(".receipt.json"))!;
    const partName = receiptName.replace(".receipt.json", ".part");
    // Advance clock past receipt TTL and sweep: both receipt and .part must disappear.
    now += PENDING_TTL_MS + 1;
    images.sweep(now);
    expect(readdirSync(pending)).toEqual([]);

    // Recreate a stale orphan .part with no receipt and verify offset=0 succeeds (no EEXIST).
    const { writeFileSync } = await import("node:fs");
    const orphanFile = path.join(pending, partName);
    writeFileSync(orphanFile, "stale");
    await images.receiveChunk(
      "a",
      key,
      { name: "fresh.png", offset: 0, total: data.length, digest },
      data.subarray(0, UPLOAD_CHUNK),
    );

    // Fill MAX_PENDING with transfers left halfway and verify the next one is refused with 429.
    for (let i = 0; i < MAX_PENDING; i++) {
      writeFileSync(path.join(pending, `r-${i}.part`), "half");
      writeFileSync(
        path.join(pending, `r-${i}.receipt.json`),
        JSON.stringify({
          mime: "image/png",
          digest,
          total: 10,
          name: "x.png",
          expires: now + 9999,
        }),
      );
    }
    await expect(
      images.receiveChunk(
        "a",
        randomUUID(),
        { name: "over.png", offset: 0, total: data.length, digest },
        data.subarray(0, UPLOAD_CHUNK),
      ),
    ).rejects.toMatchObject({ status: 429 });
  });
});
