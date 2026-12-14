import { removeVersions, saveVersion } from "./draft-history.ts";
import { cutAt } from "./text-cut.ts";

// What is typed in a thread and not sent yet: kept for that thread, through another thread
// opened, a reload, or going back, on this device only. Sending it forgets it.

const DRAFTS_KEY = "moonagentic.drafts";
/** The threads whose draft is kept, the most recent first: older ones are forgotten. */
export const MAX_DRAFTS = 30;
/** What is kept of one draft at most. */
export const MAX_DRAFT_CHARS = 50_000;

type Drafts = Record<string, { text: string; at: number }>;

/** Kept here too: a device that keeps nothing (private mode) still has them until a reload. */
let memory: Drafts = {};
/**
 * What this page wrote that the storage refused (full, or taking nothing), by thread; null for
 * a draft forgotten. It stays this page's draft over what the storage still holds, until a
 * write goes through or the page is reloaded.
 */
const unsaved = new Map<string, { text: string; at: number } | null>();

function load(): Drafts {
  let read: Drafts = {};
  try {
    const raw = localStorage.getItem(DRAFTS_KEY);
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [id, draft] of Object.entries(parsed as Record<string, unknown>)) {
        if (!draft || typeof draft !== "object") continue;
        const { text, at } = draft as { text?: unknown; at?: unknown };
        if (typeof text === "string" && text && typeof at === "number") read[id] = { text, at };
      }
    }
  } catch {
    // Private mode or unreadable storage: keep using what this tab holds in memory.
    return memory;
  }
  for (const [id, draft] of unsaved) {
    if (draft) read[id] = draft;
    else delete read[id];
  }
  memory = read;
  return memory;
}

/** Writes every draft; `changed` is what this write is for, kept in the page if it fails. */
function save(
  entries: [string, { text: string; at: number }][],
  changed: Record<string, { text: string; at: number } | null>,
): void {
  if (observers.size) queueMicrotask(draftsChanged);
  memory = Object.fromEntries(entries);
  // Drop the oldest drafts if storage is nearly full, so the latest one still saves.
  for (let kept = entries.length; kept >= Math.min(1, entries.length); kept -= 1) {
    const slice = Object.fromEntries(entries.slice(0, kept));
    try {
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(slice));
      // What waited went with it, or was forgotten there. A draft of this page never written,
      // left out to make room, is still its own and waits on: the storage never had it.
      const left = new Set(entries.slice(kept).map(([id]) => id));
      for (const [id, draft] of unsaved) {
        if (!draft || !left.has(id)) unsaved.delete(id);
      }
      memory = { ...slice };
      for (const [id, draft] of unsaved) if (draft) memory[id] = draft;
      return;
    } catch {
      // Storage is full or private mode: try fewer entries, keeping memory intact if none fits.
    }
  }
  for (const [id, draft] of Object.entries(changed)) unsaved.set(id, draft);
}

const observers = new Set<() => void>();
function draftsChanged() {
  for (const listener of observers) listener();
}

/** Storage events arrive only in the other tabs. Also listen to this page's
 * writes, including drafts which cannot be stored on disk. */
export function onDraftChange(listener: () => void) {
  const receive = (event: StorageEvent) => {
    if (event.key === DRAFTS_KEY || event.key === null) listener();
  };
  observers.add(listener);
  if (typeof window !== "undefined") window.addEventListener("storage", receive);
  return () => {
    observers.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", receive);
  };
}
// First messages and media can disappear on restart even when storage is
// available. Keep just a count while the editor lives, never its contents.
const transient = new Set<{ count: number; thread: string | undefined }>();
export function trackTemporaryDrafts(count: number, thread?: string) {
  const entry = { count, thread };
  transient.add(entry);
  draftsChanged();
  return () => {
    if (transient.delete(entry)) draftsChanged();
  };
}

export function draftTally() {
  const drafts = load();
  const partial = new Set<string>();
  let temporary = 0;
  for (const entry of transient) {
    temporary += entry.count;
    if (entry.thread) partial.add(entry.thread);
  }
  // An editor may have a saved text and unsaved images, or a quota failure.
  // Count that draft once, in the list of items to protect.
  for (const [id, draft] of unsaved) if (draft && !partial.has(id)) temporary++;
  return {
    saved: Object.keys(drafts).filter((id) => !unsaved.has(id) && !partial.has(id)).length,
    temporary,
  };
}

/** The draft of a thread, or "" when there is none. */
export function readDraft(threadId: string): string {
  return load()[threadId]?.text ?? "";
}

const storedText = (text: string) => text.slice(0, cutAt(text, MAX_DRAFT_CHARS));

/**
 * Keeps what is typed in a thread. Pass the previous value when clearing a composer:
 * another tab may already have saved a different draft in the same thread.
 */
export function writeDraft(
  threadId: string,
  text: string,
  previous?: string,
  writer?: string,
): boolean | void {
  const drafts = { ...load() };
  if (!text.trim()) {
    removeVersions(new Set([threadId]), previous === undefined ? undefined : storedText(previous));
    if (!(threadId in drafts)) return;
    if (previous !== undefined && drafts[threadId]?.text !== storedText(previous)) return;
    delete drafts[threadId];
    return save(
      Object.entries(drafts).sort((a, b) => b[1].at - a[1].at),
      { [threadId]: null },
    );
  }
  const clipped = storedText(text);
  if (drafts[threadId]?.text === clipped) return;
  const version = writer
    ? saveVersion(
        { id: writer, thread: threadId, text: clipped, at: Date.now() },
        previous === undefined ? undefined : storedText(previous),
      )
    : true;
  delete drafts[threadId];
  const others = Object.entries(drafts)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_DRAFTS - 1);
  // Placed first so the draft just typed is never dropped on a same-millisecond tie.
  const draft = { text: clipped, at: Date.now() };
  save([[threadId, draft], ...others], { [threadId]: draft });
  return version && !unsaved.has(threadId);
}

/** Forgets the draft of a removed thread (or of several threads when a project is removed). */
export function forgetDrafts(threadIds: Iterable<string>): void {
  const drafts = { ...load() };
  const forgotten: Record<string, null> = {};
  const ids = new Set(threadIds);
  removeVersions(ids);
  for (const id of ids) {
    if (id in drafts) {
      delete drafts[id];
      forgotten[id] = null;
    }
  }
  if (Object.keys(forgotten).length)
    save(
      Object.entries(drafts).sort((a, b) => b[1].at - a[1].at),
      forgotten,
    );
}

/** Forgets every draft kept on this device (when its access was revoked). */
export function clearAllDrafts(): void {
  removeVersions();
  memory = {};
  unsaved.clear();
  transient.clear();
  try {
    localStorage.removeItem(DRAFTS_KEY);
  } catch {
    // private mode
  }
  draftsChanged();
}

/** For tests: forgets what this page holds, so the next read goes to the storage. */
export function forgetDraftsInMemory(): void {
  memory = {};
  unsaved.clear();
  transient.clear();
}
