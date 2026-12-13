import { readingText } from "../i18n/messages/reading.ts";
/** The source stays on the host. A note, a short quotation and the digest of
 * what was read stay on this device. One key per note to isolate concurrent edits. */
export interface Note {
  id: string;
  projectId: string;
  threadId: string;
  itemId: string;
  quote: string;
  memo: string;
  created: number;
  revision: string;
  whole: boolean;
}
const prefix = "moonagentic.note.";
const key = (n: Note) => prefix + encodeURIComponent(n.id);
const valid = (n: Note) =>
  n &&
  [n.id, n.projectId, n.threadId, n.itemId].every(
    (v) => typeof v === "string" && v && v.length <= 200,
  ) &&
  typeof n.quote === "string" &&
  n.quote.length <= 4096 &&
  typeof n.memo === "string" &&
  n.memo.length <= 2000 &&
  Number.isSafeInteger(n.created) &&
  typeof n.whole === "boolean" &&
  typeof n.revision === "string" &&
  /^[a-f0-9]{64}$/.test(n.revision);

export function notesFor(projectId: string, storage: Storage = localStorage): Note[] {
  const rows: Note[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (!k?.startsWith(prefix)) continue;
    const raw = storage.getItem(k);
    if (!raw) continue;
    try {
      const n: Note = JSON.parse(raw);
      if (valid(n) && key(n) === k && n.projectId === projectId) rows.push(n);
    } catch {
      /* an unreadable entry should not hide other notes */
    }
  }
  return rows.sort((a, b) => b.created - a.created);
}
export function updateNote(
  before: Note | undefined,
  next: Note | undefined,
  storage: Storage = localStorage,
) {
  const n = before ?? next;
  if (
    !n ||
    !valid(n) ||
    (next && (!valid(next) || n.id !== next.id || n.projectId !== next.projectId))
  )
    throw new Error(readingText("invalidBookmark"));
  if (storage.getItem(key(n)) !== (before ? JSON.stringify(before) : null))
    throw new Error(readingText("changedNote"));
  if (next) storage.setItem(key(n), JSON.stringify(next));
  else storage.removeItem(key(n));
}
export function findNotes(rows: Note[], text: string) {
  const normal = (v: string) => v.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const words = normal(text.trim()).split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((r) => {
    const s = normal(r.memo + "\n" + r.quote);
    return words.every((w) => s.includes(w));
  });
}
export async function revision(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
export const sourceState = (n: Note, current: string | null | undefined) =>
  current === undefined
    ? readingText("toCheck")
    : current === null
      ? readingText("unavailableSource")
      : current === n.revision
        ? readingText("same")
        : readingText("modified");
