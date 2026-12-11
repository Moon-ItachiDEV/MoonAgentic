import { afterEach, describe, expect, it, vi } from "vitest";
import { Attachments } from "../src/attachments.ts";
import {
  ensureVideoFrames,
  formatTimestamp,
  inspectVideoForThread,
  pickTimestamps,
  probeFromFfprobe,
  setVideoBackendForTest,
} from "../src/video.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

const MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

afterEach(() => {
  setVideoBackendForTest(null);
  vi.restoreAllMocks();
});

describe("server video inspection and fallback extraction", () => {
  it("formats timestamps and spaces requested sampling points cleanly", () => {
    expect(formatTimestamp(0)).toBe("0:00.0");
    expect(formatTimestamp(4.26)).toBe("0:04.3");
    expect(formatTimestamp(59.96)).toBe("1:00.0");
    expect(formatTimestamp(65.2, false)).toBe("1:05");
    expect(formatTimestamp(59.6, false)).toBe("1:00");

    expect(pickTimestamps(3, 3, 1, 20)).toEqual([3]);
    expect(pickTimestamps(0, 12, 4, 12)).toEqual([0, 3.98, 7.97, 11.95]);
    expect(pickTimestamps(25, 30, 3, 10)).toEqual([9.95]);
    expect(pickTimestamps(0, 10, 99, 10)).toHaveLength(6);
  });

  it("extracts fallback frames via ffmpeg when a video arrives without client frames", async () => {
    const dir = cleanup.dir("moonagentic-video-fallback-");
    const attachments = new Attachments(dir);
    const pending = attachments.add(MP4, "capture.mov");
    const [bound] = attachments.bind("fil-1", [pending.id]);

    // Without ffmpeg: leaves attachment untouched.
    setVideoBackendForTest({
      hasFfmpeg: async () => false,
      probe: async () => undefined,
      extractFrame: async () => undefined,
    });
    expect(await ensureVideoFrames(attachments, "fil-1", [bound!])).toEqual([bound]);

    // With ffmpeg: probes metadata and populates poster + keyframes.
    const calls: number[] = [];
    setVideoBackendForTest({
      hasFfmpeg: async () => true,
      probe: async () => ({ duration: 14.2, width: 1280, height: 720, hasAudio: true }),
      extractFrame: async (_file, at) => {
        calls.push(at);
        return JPEG;
      },
    });
    const [enriched] = await ensureVideoFrames(attachments, "fil-1", [bound!]);
    expect(calls.length).toBe(4);
    expect(enriched).toMatchObject({
      id: bound!.id,
      duration: 14.2,
      width: 1280,
      height: 720,
      hasAudio: true,
    });
    expect(enriched!.frames?.some((f) => f.kind === "poster")).toBe(true);
    expect(enriched!.frames?.filter((f) => f.kind === "key")).toHaveLength(4);

    // Calling again once frames exist is a no-op.
    calls.length = 0;
    await ensureVideoFrames(attachments, "fil-1", [enriched!]);
    expect(calls).toHaveLength(0);
  });

  it("answers inspect_video via ffmpeg HD extraction or falls back to pre-extracted sidecars", async () => {
    const dir = cleanup.dir("moonagentic-video-inspect-");
    const attachments = new Attachments(dir);
    const pending = attachments.add(MP4, "bug-ui.mp4");
    attachments.addFrame(pending.id, JPEG, {
      kind: "key",
      at: 2.0,
      meta: { duration: 10, width: 1920, height: 1080, hasAudio: false },
    });
    attachments.addFrame(pending.id, JPEG, { kind: "key", at: 7.5 });
    const [bound] = attachments.bind("fil-a", [pending.id]);

    // Wrong thread or missing video is refused.
    await expect(
      inspectVideoForThread(attachments, "fil-b", { videoId: bound!.id, atSec: 2 }),
    ).rejects.toThrow("n'existe pas");

    // With ffmpeg available: returns exact timestamp HD frames as MCP blocks.
    const requested: number[] = [];
    setVideoBackendForTest({
      hasFfmpeg: async () => true,
      probe: async () => undefined,
      extractFrame: async (_file, at) => {
        requested.push(at);
        return JPEG;
      },
    });
    const exact = await inspectVideoForThread(attachments, "fil-a", {
      videoId: bound!.id,
      atSec: 4.5,
    });
    expect(requested).toEqual([4.5]);
    expect(exact.mcpContent).toHaveLength(2);
    expect(exact.mcpContent[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("0:04.5"),
    });
    expect(exact.mcpContent[1]).toEqual({
      type: "image",
      mimeType: "image/jpeg",
      data: JPEG.toString("base64"),
    });

    // Without ffmpeg: serves closest pre-extracted sidecar frames cleanly.
    setVideoBackendForTest({
      hasFfmpeg: async () => false,
      probe: async () => undefined,
      extractFrame: async () => undefined,
    });
    const fallback = await inspectVideoForThread(attachments, "fil-a", {
      videoId: bound!.id,
      atSec: 7.2,
      count: 1,
    });
    expect(fallback.mcpContent).toHaveLength(2);
    expect(fallback.mcpContent[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("0:07.5"),
    });
    expect(fallback.mcpContent[1]).toEqual({
      type: "image",
      mimeType: "image/jpeg",
      data: JPEG.toString("base64"),
    });
  });

  it("reads a phone's upright video at the size a viewer sees", () => {
    const probe = (video: object) =>
      probeFromFfprobe(
        JSON.stringify({
          format: { duration: "12.04" },
          streams: [
            { codec_type: "audio" },
            { codec_type: "video", width: 1920, height: 1080, ...video },
          ],
        }),
      );
    expect(probe({})).toEqual({ duration: 12, width: 1920, height: 1080, hasAudio: true });
    // A display matrix, as phones write it: a quarter turn, either way.
    expect(
      probe({ side_data_list: [{ side_data_type: "Display Matrix", rotation: -90 }] }),
    ).toMatchObject({ width: 1080, height: 1920 });
    expect(probe({ side_data_list: [{ rotation: 90 }] })).toMatchObject({
      width: 1080,
      height: 1920,
    });
    // Older files say it in a tag.
    expect(probe({ tags: { rotate: "270" } })).toMatchObject({ width: 1080, height: 1920 });
    // Upside down, it is as wide as before.
    expect(probe({ side_data_list: [{ rotation: 180 }] })).toMatchObject({
      width: 1920,
      height: 1080,
    });
  });

  it("gives the image seen at the end of a clip, and says what ffmpeg really did", async () => {
    const dir = cleanup.dir("moonagentic-video-end-");
    const attachments = new Attachments(dir);
    const pending = attachments.add(MP4, "lent.mp4");
    attachments.addFrame(pending.id, JPEG, {
      kind: "key",
      at: 1,
      meta: { duration: 4, width: 320, height: 240 },
    });
    const [bound] = attachments.bind("fil-fin", [pending.id]);
    const images = (r: Awaited<ReturnType<typeof inspectVideoForThread>>) =>
      r.mcpContent.filter((b) => b.type === "image");
    const said = (r: Awaited<ReturnType<typeof inspectVideoForThread>>) =>
      (r.mcpContent[0] as { text: string }).text;

    // Five images a second: the last one is at 3.8 s, and ffmpeg has none at or after 3.95 s.
    const asked: number[] = [];
    setVideoBackendForTest({
      hasFfmpeg: async () => true,
      probe: async () => undefined,
      extractFrame: async (_file, at) => {
        asked.push(at);
        return at <= 3.8 ? JPEG : undefined;
      },
    });
    const end = await inspectVideoForThread(attachments, "fil-fin", {
      videoId: bound!.id,
      atSec: 4,
    });
    expect(asked).toEqual([3.95, 3.7]);
    expect(images(end)).toHaveLength(1);
    expect(said(end)).toContain("1 image HD extraite");

    // A file ffmpeg cannot read: the images already there, and no word of an ffmpeg to install.
    asked.length = 0;
    setVideoBackendForTest({
      hasFfmpeg: async () => true,
      probe: async () => undefined,
      extractFrame: async (_file, at) => {
        asked.push(at);
        return undefined;
      },
    });
    const unreadable = await inspectVideoForThread(attachments, "fil-fin", {
      videoId: bound!.id,
      atSec: 2,
    });
    expect(asked).toEqual([2, 1.75, 1, 0]);
    expect(said(unreadable)).toContain("n'a rien pu extraire");
    expect(said(unreadable)).not.toContain("n'est pas installé");
    expect(images(unreadable)).toHaveLength(1);

    // An ffmpeg that took its whole time to fail is not asked three more times.
    asked.length = 0;
    let clock = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    setVideoBackendForTest({
      hasFfmpeg: async () => true,
      probe: async () => undefined,
      extractFrame: async (_file, at) => {
        asked.push(at);
        clock += 10_000;
        return undefined;
      },
    });
    await inspectVideoForThread(attachments, "fil-fin", { videoId: bound!.id, atSec: 2 });
    expect(asked).toEqual([2]);
    vi.restoreAllMocks();

    // Without ffmpeg at all, that is what is said.
    setVideoBackendForTest({
      hasFfmpeg: async () => false,
      probe: async () => undefined,
      extractFrame: async () => undefined,
    });
    const without = await inspectVideoForThread(attachments, "fil-fin", {
      videoId: bound!.id,
      atSec: 2,
    });
    expect(said(without)).toContain("n'est pas installé");
  });

  it("stops probing and skips frame extraction when AbortSignal is aborted (#368)", async () => {
    const dir = cleanup.dir("moonagentic-video-abort-");
    const attachments = new Attachments(dir);
    const pending = attachments.add(MP4, "long.mp4");
    const [bound] = attachments.bind("fil-abort", [pending.id]);
    const ac = new AbortController();
    const extractFrame = vi.fn(async () => JPEG);
    let sawSignal: AbortSignal | undefined;
    setVideoBackendForTest({
      hasFfmpeg: async () => true,
      probe: async (_file, signal) => {
        sawSignal = signal;
        ac.abort();
        return { duration: 120, width: 1920, height: 1080, hasAudio: true };
      },
      extractFrame,
    });

    const result = await ensureVideoFrames(attachments, "fil-abort", [bound!], ac.signal);
    expect(sawSignal).toBe(ac.signal);
    expect(sawSignal?.aborted).toBe(true);
    expect(extractFrame).not.toHaveBeenCalled();
    expect(result[0]?.frames ?? []).toEqual([]);
  });
});
