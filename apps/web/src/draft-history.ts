// Separate keys are important here. Two tabs can read the same old value and
// overwrite each other's changes even if the latest-draft index is up to date.
export const DRAFT_VERSION_PREFIX = "moonagentic.draftVersion.";
const AGE = 14 * 86400_000;
const LIMIT = 6;
export type DraftVersion = { id: string; thread: string; text: string; at: number };

function read(key: string): DraftVersion | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      v &&
      typeof v.thread === "string" &&
      typeof v.id === "string" &&
      key === DRAFT_VERSION_PREFIX + v.id &&
      typeof v.at === "number" &&
      v.at > Date.now() - AGE &&
      typeof v.text === "string" &&
      v.text.trim()
    )
      return v;
  } catch {
    /* Old or incomplete data. */
  }
}
function prune(remove: (v: DraftVersion) => boolean) {
  const kept: DraftVersion[] = [];
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (!k?.startsWith(DRAFT_VERSION_PREFIX)) continue;
      const v = read(k);
      if (!v || remove(v)) localStorage.removeItem(k);
      else kept.push(v);
    }
  } catch {
    /* Storage is disabled. */
  }
  return kept.sort((a, b) => b.at - a.at);
}
export function versionsFor(thread: string) {
  return prune(() => false).filter((v) => v.thread === thread);
}
export function removeVersions(threads?: ReadonlySet<string>, text?: string) {
  prune((v) => (!threads || threads.has(v.thread)) && (text === undefined || v.text === text));
}
export function discardVersion(version: DraftVersion) {
  // Never remove a newer value written since the comparison opened.
  prune((v) => v.id === version.id && v.at === version.at && v.text === version.text);
}

/** One live slot per editor, replaced as that editor types. The first edit
 * supersedes only the exact draft it started from, never another writer. */
export function saveVersion(version: DraftVersion, previous?: string): boolean {
  const key = DRAFT_VERSION_PREFIX + version.id;
  try {
    const first = localStorage.getItem(key) === null;
    localStorage.setItem(key, JSON.stringify(version));
    if (first) {
      const keep = prune(
        (v) => v.id !== version.id && v.thread === version.thread && v.text === previous,
      );
      const ids = new Set(keep.slice(60).map((v) => v.id));
      for (const v of keep.filter((v) => v.thread === version.thread).slice(LIMIT)) ids.add(v.id);
      if (ids.size) prune((v) => ids.has(v.id) && v.id !== version.id);
    }
    return true;
  } catch {
    return false;
  }
}
