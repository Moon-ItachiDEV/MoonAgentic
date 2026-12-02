// « Exporter mes discussions » in Réglages › Confidentialité: every thread this device is
// sent, each one as Markdown, in one ZIP made here. Nothing is added on the server: a locked
// project's threads are not sent until its code is given, so they stay out of it.
import type { AgentInfo, Item, Project, Thread } from "@moonagentic/protocol";
import { exportFileName, threadMarkdown } from "./export.ts";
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
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/**
 * A ZIP of the files, stored as they are: Markdown is small, and any system opens it without
 * a library. Names are UTF-8 (flag 11), so accents and emoji in titles come out right.
 */
export function zip(files: ZipFile[], date: Date = new Date()): Uint8Array {
  const encoder = new TextEncoder();
  const { time, day } = dosTime(date);
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.path);
    const crc = crc32(file.data);
    const size = file.data.length;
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
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true);
    c.setUint16(12, time, true);
    c.setUint16(14, day, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, size, true);
    c.setUint32(24, size, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local, file.data);
    centrals.push(central);
    offset += local.length + size;
  }
  const centralSize = centrals.reduce((n, part) => n + part.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, centralSize, true);
  e.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + end.length);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A folder name made from a project's name: what no system refuses in a path. */
function folderName(name: string): string {
  const clean = name
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 60)
    .trim();
  return clean || "Projet";
}

/**
 * Where each thread goes in the archive: its project's folder, then a file named after its
 * title. A project's coordinator is « coordinateur.md »; two threads of the same name are
 * told apart by a number, as are two projects.
 */
export function exportPaths(threads: Thread[], projects: Project[]): Map<string, string> {
  const folders = new Map<string, string>();
  const takenFolders = new Set<string>();
  const folderOf = (projectId: string) => {
    let folder = folders.get(projectId);
    if (folder) return folder;
    const base = folderName(projects.find((p) => p.id === projectId)?.name ?? "Sans projet");
    folder = base;
    for (let n = 2; takenFolders.has(folder.toLowerCase()); n++) folder = `${base} ${n}`;
    takenFolders.add(folder.toLowerCase());
    folders.set(projectId, folder);
    return folder;
  };
  const paths = new Map<string, string>();
  const taken = new Set<string>();
  for (const thread of threads) {
    const folder = folderOf(thread.projectId);
    const file = thread.kind === "coordinator" ? "coordinateur.md" : exportFileName(thread.title);
    const stem = file.slice(0, -3);
    let path = `${folder}/${file}`;
    for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${folder}/${stem}-${n}.md`;
    taken.add(path.toLowerCase());
    paths.set(thread.id, path);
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

/**
 * The archive of every thread given: one Markdown file each, and « fils.json » listing them
 * with their project, agent and where their file is. Threads are read one after the other,
 * not to hold the server for the others.
 */
export async function exportArchive(options: {
  threads: Thread[];
  projects: Project[];
  agents: AgentInfo[];
  page: (threadId: string, before: number) => Promise<Page>;
  onProgress?: (done: number, total: number) => void;
  date?: Date;
}): Promise<Uint8Array> {
  const { threads, projects, agents } = options;
  const encoder = new TextEncoder();
  const paths = exportPaths(threads, projects);
  const files: ZipFile[] = [];
  const listed: Record<string, unknown>[] = [];
  options.onProgress?.(0, threads.length);
  for (const [i, thread] of threads.entries()) {
    const items = await threadItems(options.page, thread.id);
    const path = paths.get(thread.id)!;
    files.push({ path, data: encoder.encode(threadMarkdown(thread, items, agents)) });
    listed.push({
      id: thread.id,
      title: thread.title,
      project: projects.find((p) => p.id === thread.projectId)?.name ?? null,
      agent: agents.find((a) => a.id === thread.agentId)?.name ?? thread.agentId,
      ...(thread.model ? { model: thread.model } : {}),
      ...(thread.kind ? { kind: thread.kind } : {}),
      ...(thread.archived ? { archived: true } : {}),
      messages: items.filter((item) => item.kind === "user" || item.kind === "agent").length,
      file: path,
    });
    options.onProgress?.(i + 1, threads.length);
  }
  files.push({ path: "fils.json", data: encoder.encode(`${JSON.stringify(listed, null, 2)}\n`) });
  return zip(files, options.date);
}

/** The archive's name: the app's and the day's. */
export function archiveName(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `moonagentic-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.zip`;
}

/** Hands the browser the archive to save. */
export function downloadZip(fileName: string, data: Uint8Array): void {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: "application/zip" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
