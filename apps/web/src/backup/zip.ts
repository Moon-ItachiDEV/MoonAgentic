import { backupText } from "../i18n/messages/backup.ts";
import { crc32 } from "../data-export.ts";

export const MAX_ARCHIVE = 64 * 1024 * 1024;
export const MAX_THREADS = 2000;
const utf8 = new TextDecoder("utf-8", { fatal: true });
export function check(
  value: unknown,
  detail = backupText("incompleteArchiveIncompatibleZipFormat"),
): asserts value {
  if (!value) throw new Error(detail);
}
export function decode(bytes: Uint8Array) {
  try {
    return utf8.decode(bytes);
  } catch {
    throw new Error(backupText("fileDoesNotContainUtf"));
  }
}
/** Only the uncompressed ZIP dialect emitted by data-export. Never extract paths or
 * interpret untrusted HTML. Reconcile both directories and reject hidden bytes. */
export async function readZip(data: Uint8Array<ArrayBuffer>, signal?: AbortSignal) {
  check(data.length <= MAX_ARCHIVE && data.length >= 22, backupText("chooseMoonagenticZip64Mib"));
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  const u32 = (p: number) => view.getUint32(p, true);
  const u16 = (p: number) => view.getUint16(p, true);
  const end = data.length - 22;
  check(u32(end) === 0x06054b50 && u32(end + 4) === 0 && u16(end + 20) === 0);
  const n = u16(end + 10);
  const central = u32(end + 16);
  check(n >= 2 && n <= MAX_THREADS + 2 && u16(end + 8) === n && central + u32(end + 12) === end);
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const names = new Set<string>();
  const damaged: string[] = [];
  let pos = 0,
    dir = central,
    yielded = 0;
  for (let i = 0; i < n; i++) {
    if (i % 32 === 0 || pos - yielded >= 1024 * 1024) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      yielded = pos;
    }
    signal?.throwIfAborted();
    check(
      dir + 46 <= end &&
        pos + 30 <= central &&
        u32(dir) === 0x02014b50 &&
        u32(pos) === 0x04034b50 &&
        u32(dir + 42) === pos,
    );
    check(
      u16(dir + 8) === 0x800 &&
        u16(dir + 10) === 0 &&
        u32(dir + 30) === 0 &&
        u16(dir + 34) === 0 &&
        u16(pos + 28) === 0,
    );
    check(data.subarray(pos + 4, pos + 28).every((b, j) => b === data[dir + 6 + j]));
    const size = u32(dir + 24),
      len = u16(dir + 28);
    const start = pos + 30 + len;
    check(
      len > 0 &&
        len <= 1024 &&
        dir + 46 + len <= end &&
        size === u32(dir + 20) &&
        start + size <= central,
    );
    const name = data.subarray(pos + 30, start);
    check(name.every((b, j) => b === data[dir + 46 + j]));
    const file = decode(name);
    const key = file.normalize("NFC").toLowerCase();
    check(
      !names.has(key) &&
        !/[\\:\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(file) &&
        file.split("/").every((p) => !!p && p !== "." && p !== ".."),
      backupText("ambiguousFileNamePathNot"),
    );
    names.add(key);
    const bytes = data.subarray(start, start + size);
    if (crc32(bytes) !== u32(pos + 14)) damaged.push(file);
    files.set(file, bytes);
    pos = start + size;
    dir += 46 + len;
  }
  check(pos === central && dir === end);
  check(!damaged.length, backupText("damagedFilesCrc") + damaged.join(" · "));
  return files;
}
