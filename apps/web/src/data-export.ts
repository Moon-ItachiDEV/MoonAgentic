// « Exporter mes discussions » in Réglages › Confidentialité: every thread this device is
// sent, each one as Markdown, in one ZIP made here. Nothing is added on the server: a locked
// project's threads are not sent until its code is given, so they stay out of it.
import { settingsText } from "./i18n/messages/settings.ts";
import { tr } from "./i18n/text.ts";
import type { AgentInfo, Bot, Item, Project, Thread } from "@moonagentic/protocol";
import { exportFileName, portableName, threadMarkdown } from "./export.ts";
import { wholeThread } from "./whole-thread.ts";

/** One file of the archive, its path with `/` separators. */
export interface ZipFile {
  path: string;
  data: Uint8Array;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** The CRC-32 a ZIP keeps of each file. */
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The date and time as a ZIP writes them, in local time, to two seconds. */
function dosTime(date: Date): { time: number; day: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

/** Checks that a ZIP entry path stays strictly relative inside the archive folder. */
function checkZipPath(path: string): void {
  if (!path || path.startsWith("/") || path.includes("\\")) {
    throw new Error(settingsText("invalidArchivePath", path));
  }
  for (const part of path.split("/")) {
    if (!part || part === "." || part === "..") {
      throw new Error(settingsText("invalidArchivePath", path));
    }
  }
}

/**
 * The binary chunks of a stored ZIP (no extra full-archive copy before `new Blob(parts)`).
 * Names are UTF-8 (flag 11), so accents and emoji in titles come out right.
 */
export function zipParts(files: ZipFile[], date: Date = new Date()): Uint8Array[] {
  if (files.length > MAX_UINT16) {
    throw new Error(settingsText("tooManyFilesSingleZip"));
  }
  const encoder = new TextEncoder();
  const { time, day } = dosTime(date);
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    checkZipPath(file.path);
    const name = encoder.encode(file.path);
    if (name.length > MAX_UINT16) {
      throw new Error(settingsText("fileNameTooLongZip"));
    }
    const crc = crc32(file.data);
    const size = file.data.length;
    if (size > MAX_UINT32 || offset > MAX_UINT32) {
      throw new Error(settingsText("archiveLargerThanZipFormat"));
    }
    const local = new Uint8Array(30 + name.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(6, 0x0800, true);
    l.setUint16(8, 0, true);
    l.setUint16(10, time, true);
    l.setUint16(12, day, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, size, true);
    l.setUint32(22, size, true);
    l.setUint16(26, name.length, true);
    l.setUint16(28, 0, true);
    local.set(name, 30);
    const central = new Uint8Array(46 + name.length);
    const c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true);
    // Info-ZIP may reinterpret UTF-8 filenames from an MS-DOS creator as
    // CP437 even with flag 11 set. Use Unix metadata and private regular files.
    c.setUint16(4, (3 << 8) | 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true);
    c.setUint16(12, time, true);
    c.setUint16(14, day, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, size, true);
    c.setUint32(24, size, true);
    c.setUint16(28, name.length, true);
    c.setUint32(38, 0o100600 << 16, true);
    c.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local, file.data);
    centrals.push(central);
    offset += local.length + size;
  }
  const centralSize = centrals.reduce((n, part) => n + part.length, 0);
  if (offset > MAX_UINT32 || centralSize > MAX_UINT32) {
    throw new Error(settingsText("archiveLargerThanZipFormat"));
  }
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, centralSize, true);
  e.setUint32(16, offset, true);
  return [...locals, ...centrals, end];
}

/**
 * A ZIP of the files, stored as they are: Markdown is small, and any system opens it without
 * a library. Names are UTF-8 (flag 11), so accents and emoji in titles come out right.
 */
export function zip(files: ZipFile[], date: Date = new Date()): Uint8Array<ArrayBuffer> {
  const parts = zipParts(files, date);
  const total = parts.reduce((n, part) => n + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A folder name made from a project's name: what no system refuses in a path. */
function folderName(name: string): string {
  // JSON can retain an unpaired surrogate, UTF-8 cannot. Resolve this
  // before making the manifest, truncating, or checking for a collision.
  const plain = name
    .replace(/\p{Cs}/gu, "\ufffd")
    .normalize("NFC")
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+|[\s.]+$/g, "");
  const clean = [...plain]
    .slice(0, 60)
    .join("")
    .replace(/^[\s.]+|[\s.]+$/g, "");
  if (!clean || clean === "." || clean === "..") return tr("project");
  return portableName(clean, "projet");
}

/** Keeps a Markdown filename stem valid on Windows (no reserved device names or trailing dots). */
function safeStem(stem: string): string {
  const clean = stem.replace(/^[\s.]+|[\s.]+$/g, "");
  if (!clean || clean === "." || clean === "..") return "discussion";
  return portableName(clean, "fil");
}

// Be conservative across filesystems: include multi-letter uppercase
// mappings (Straße), both forms of sigma, and canonical Unicode equivalents.
const pathKey = (name: string) => name.toLowerCase().toUpperCase().normalize("NFC");

/** Reserve a path and remember where to resume for the next identical title.
 * Already suffixed titles are reservations of their own. */
function reserve(taken: Map<string, number>, base: string, separator: string) {
  const key = pathKey(base);
  let n = taken.get(key);
  if (n === undefined) {
    taken.set(key, 2);
    return base;
  }
  while (taken.has(key + separator + n)) n++;
  taken.set(key, n + 1);
  taken.set(key + separator + n, 2);
  return base + separator + n;
}

/**
 * Where each thread goes in the archive: its project's folder, then a file named after its
 * title. A project's coordinator is « coordinateur.md »; two threads of the same name are
 * told apart by a number, as are two projects.
 */
export function exportPaths(threads: Thread[], projects: Project[]): Map<string, string> {
  const folders = new Map<string, string>();
  // Reserve the top-level index name so a project named « fils.json » cannot collide with it.
  const takenFolders = new Map([[pathKey("fils.json"), 2]]);
  const projectNames = new Map(projects.map((p) => [p.id, p.name]));
  const folderOf = (projectId: string) => {
    let folder = folders.get(projectId);
    if (folder) return folder;
    const base = folderName(projectNames.get(projectId) ?? settingsText("noProject"));
    folder = reserve(takenFolders, base, " ");
    folders.set(projectId, folder);
    return folder;
  };
  const paths = new Map<string, string>();
  const taken = new Map<string, number>();
  for (const thread of threads) {
    const folder = folderOf(thread.projectId);
    const raw = thread.kind === "coordinator" ? "coordinateur.md" : exportFileName(thread.title);
    const stem = safeStem(raw.slice(0, -3));
    paths.set(thread.id, reserve(taken, `${folder}/${stem}`, "-") + ".md");
  }
  return paths;
}

/** A stretch of a timeline, as the server sends it with `thread.page`. */
export interface Page {
  items: Item[];
  first: number;
  earlier: number;
}

/** All of a thread, its end first, then what is before it a page at a time. */
export async function threadItems(
  page: (threadId: string, before: number) => Promise<Page>,
  threadId: string,
): Promise<Item[]> {
  const end = await page(threadId, Number.MAX_SAFE_INTEGER);
  return wholeThread((before) => page(threadId, before), end.items, end.first, end.earlier);
}

/** Options shared by `exportArchive` and `exportArchiveParts`. */
export interface ExportArchiveOptions {
  threads: Thread[];
  projects: Project[];
  agents: AgentInfo[];
  bots?: readonly Pick<Bot, "id" | "name">[];
  page: (threadId: string, before: number) => Promise<Page>;
  onProgress?: (done: number, total: number) => void;
  /** Called before/after each thread: return true to abort (e.g. app locked or view unmounted). */
  shouldStop?: () => boolean;
  /** Called before fetching and before finalizing: threads returning false are omitted (e.g. locked mid-export). */
  isAllowed?: (thread: Thread) => boolean;
  date?: Date;
}

/** Thrown when an export is cancelled (e.g. app locked or user left the page). */
export class ExportCancelled extends Error {
  constructor() {
    super(settingsText("exportCancelled"));
    this.name = "ExportCancelled";
  }
}

export async function buildArchiveFiles(options: ExportArchiveOptions): Promise<ZipFile[]> {
  const { threads, projects, agents, shouldStop, isAllowed } = options;
  const encoder = new TextEncoder();
  const paths = exportPaths(threads, projects);
  const kept: { thread: Thread; file: ZipFile; meta: Record<string, unknown> }[] = [];
  options.onProgress?.(0, threads.length);
  for (const [i, thread] of threads.entries()) {
    if (shouldStop?.()) throw new ExportCancelled();
    if (isAllowed && !isAllowed(thread)) {
      options.onProgress?.(i + 1, threads.length);
      continue;
    }
    let items: Item[];
    try {
      items = await threadItems(options.page, thread.id);
    } catch (error) {
      if (shouldStop?.()) throw new ExportCancelled();
      // Skip a thread that vanished or was locked while the export ran.
      if (isAllowed && !isAllowed(thread)) {
        options.onProgress?.(i + 1, threads.length);
        continue;
      }
      throw error;
    }
    if (shouldStop?.()) throw new ExportCancelled();
    if (isAllowed && !isAllowed(thread)) {
      options.onProgress?.(i + 1, threads.length);
      continue;
    }
    const path = paths.get(thread.id)!;
    kept.push({
      thread,
      file: { path, data: encoder.encode(threadMarkdown(thread, items, agents, options.bots)) },
      meta: {
        id: thread.id,
        title: thread.title,
        project: projects.find((p) => p.id === thread.projectId)?.name ?? null,
        agent: agents.find((a) => a.id === thread.agentId)?.name ?? thread.agentId,
        ...(thread.model ? { model: thread.model } : {}),
        ...(thread.kind ? { kind: thread.kind } : {}),
        ...(thread.archived ? { archived: true } : {}),
        messages: items.filter((item) => item.kind === "user" || item.kind === "agent").length,
        file: path,
      },
    });
    options.onProgress?.(i + 1, threads.length);
  }
  if (shouldStop?.()) throw new ExportCancelled();
  // Re-check right before finalizing so a project locked mid-export never slips into the ZIP.
  const final = isAllowed ? kept.filter((entry) => isAllowed(entry.thread)) : kept;
  const files = final.map((entry) => entry.file);
  const listed = final.map((entry) => entry.meta);
  files.push({ path: "fils.json", data: encoder.encode(`${JSON.stringify(listed, null, 2)}\n`) });
  return files;
}

/**
 * The archive of every thread given: one Markdown file each, and « fils.json » listing them
 * with their project, agent and where their file is. Threads are read one after the other,
 * not to hold the server for the others.
 */
export async function exportArchive(options: ExportArchiveOptions): Promise<Uint8Array> {
  return zip(await buildArchiveFiles(options), options.date);
}

/** Same as `exportArchive`, returning ZIP chunks for `new Blob(parts)` without an extra full copy. */
export async function exportArchiveParts(options: ExportArchiveOptions): Promise<Uint8Array[]> {
  return zipParts(await buildArchiveFiles(options), options.date);
}

/** The archive's name: the app's and the day's. */
export function reviewedArchive(copies: readonly string[]): Uint8Array[] {
  const enc = new TextEncoder();
  const files = copies.map((copy, i) => ({
    path: `discussion-${i + 1}.md`,
    data: enc.encode(copy),
  }));
  const index = files.map(({ path }) => ({ file: path }));
  return zipParts([
    ...files,
    { path: "fils.json", data: enc.encode(JSON.stringify(index, null, 2)) },
  ]);
}

export function archiveName(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `moonagentic-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.zip`;
}

/** Hands the browser the archive to save. */
export function downloadZip(fileName: string, data: Uint8Array | Uint8Array[]): void {
  const parts = Array.isArray(data) ? data : [data];
  const url = URL.createObjectURL(new Blob(parts as BlobPart[], { type: "application/zip" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  // iOS Safari asks the user to confirm before starting the download: keep the URL alive long enough.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
