import type { ReactNode } from "react";

/** Something the search can do: a command with its name, as Ctrl K lists it. */
export interface QuickAction {
  label: string;
  icon: ReactNode;
  /** Keys shown beside it. */
  keys?: string;
  run: () => void;
}

/** A character may span two UTF-16 code units, or combine a base and an accent. */
export function searchKey(text: string): string {
  return text.toLowerCase().normalize("NFC");
}

/** True when every character of `query` appears in `text`, in order. */
export function fuzzyMatch(query: string, text: string): boolean {
  const q = searchKey(query);
  if (!q) return true;
  let i = 0;
  for (const ch of searchKey(text)) {
    if (!q.startsWith(ch, i)) continue;
    i += ch.length;
    if (i === q.length) return true;
  }
  return false;
}

/** Preserve recency within each class, but never drop an exact title behind partial matches. */
export function recentMatches<T extends { title: string; updatedAt: number }>(
  threads: readonly T[],
  query: string,
  limit: number,
): T[] {
  const key = searchKey(query);
  const hits = threads.filter((thread) => fuzzyMatch(key, thread.title));
  if (!key || hits.length < 2)
    return hits.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
  const exact: T[] = [];
  const rest: T[] = [];
  for (const thread of hits) {
    (searchKey(thread.title.trim()) === key ? exact : rest).push(thread);
  }
  const byTime = (a: T, b: T) => b.updatedAt - a.updatedAt;
  return [...exact.sort(byTime), ...rest.sort(byTime)].slice(0, limit);
}
