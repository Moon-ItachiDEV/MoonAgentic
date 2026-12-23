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

/** Search already normalized keys. Walk complete query code points so two
 * different emoji sharing the same leading surrogate never match. */
function subsequence(key: string, title: string) {
  if (key.length > title.length) return false;
  let start = 0;
  for (const ch of key) {
    if (ch.length === 1 && /[\ud800-\udfff]/.test(ch)) return false;
    const at = title.indexOf(ch, start);
    if (at < 0) return false;
    start = at + ch.length;
  }
  return true;
}

/** True when every character of `query` appears in `text`, in order. */
export function fuzzyMatch(query: string, text: string): boolean {
  return !query || subsequence(searchKey(query), searchKey(text));
}

/** Preserve recency within each class, but never drop an exact title behind partial matches. */
export function recentMatches<T extends { title: string; updatedAt: number }>(
  threads: readonly T[],
  query: string,
  limit: number,
): T[] {
  const key = searchKey(query);
  const byTime = (a: T, b: T) => b.updatedAt - a.updatedAt;
  if (!key) return [...threads].sort(byTime).slice(0, limit);
  const exact: T[] = [];
  const rest: T[] = [];
  for (const thread of threads) {
    const title = searchKey(thread.title);
    if (subsequence(key, title)) (title.trim() === key ? exact : rest).push(thread);
  }
  return [...exact.sort(byTime), ...rest.sort(byTime)].slice(0, limit);
}
