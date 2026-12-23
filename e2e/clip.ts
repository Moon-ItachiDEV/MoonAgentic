import type { Page } from "playwright";
export async function recordClip(page: Page) {
  const webmBase64 = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const ctx = canvas.getContext("2d")!;
    const stream = canvas.captureStream(15);
    const mime = MediaRecorder.isTypeSupported("video/webm;codecs=vp8")
      ? "video/webm;codecs=vp8"
      : "video/webm";
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 200_000 });
    const chunks: BlobPart[] = [];
    rec.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
    const done = new Promise<Blob>((resolve) => {
      rec.onstop = () => resolve(new Blob(chunks, { type: "video/webm" }));
    });
    rec.start(100);
    const draw = (color: string, label: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 160, 90);
      ctx.fillStyle = "#fff";
      ctx.font = "bold 20px sans-serif";
      ctx.fillText(label, 24, 54);
    };
    draw("#c62828", "SCENE 1");
    await new Promise((r) => setTimeout(r, 450));
    draw("#1565c0", "SCENE 2");
    await new Promise((r) => setTimeout(r, 550));
    rec.stop();
    const blob = await done;
    stream.getTracks().forEach((t) => t.stop());
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  });
  return Buffer.from(webmBase64, "base64");
}
