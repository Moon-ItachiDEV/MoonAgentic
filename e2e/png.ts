import { crc32, deflateSync } from "node:zlib";
/** A real PNG of one colour, or of incompressible noise when a heavy payload is needed. */
export function png(
  width: number,
  height: number,
  rgb: [number, number, number] | "noise",
): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (1 + width * 3));
  let seed = 7;
  for (let y = 0; y < height; y++) {
    const at = y * (1 + width * 3);
    for (let x = 0; x < width * 3; x++) {
      if (rgb === "noise") {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        rows[at + 1 + x] = seed >> 16;
      } else rows[at + 1 + x] = rgb[x % 3]!;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows, { level: rgb === "noise" ? 0 : 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
