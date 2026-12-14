import type { Item } from "@moonagentic/protocol";

export type ArchiveReader = {
  threadId: string;
  focus: string;
  liveFrom?: string;
  before: number;
  after: number;
};

/** A search result and the live tail. Only simple conversations in this experiment:
 * never hide a permission, an activity, a plan or part of a review behind the gap. */
export function archiveWindow(items: readonly Pick<Item, "id" | "kind">[], reader: ArchiveReader) {
  if (items.length < 1000 || items.some((i) => i.kind !== "user" && i.kind !== "agent")) return;
  const target = items.findIndex((i) => i.id === reader.focus);
  if (target < 0 || target >= items.length - 240) return;
  // Cut on turn boundaries and leave the last 120 messages reachable at all times.
  const priorTurn = (at: number) => {
    while (at > 0 && items[at]?.kind !== "user") at--;
    return at;
  };
  const start = priorTurn(Math.max(0, target - 60 - reader.before));
  const previous = reader.liveFrom ? items.findIndex((x) => x.id === reader.liveFrom) : -1;
  const tail = priorTurn(
    previous < 0 ? items.length - 120 : Math.min(items.length - 120, previous),
  );
  if (target >= tail) return;
  let gap = Math.min(target + 61 + reader.after, tail);
  while (gap < tail && items[gap]?.kind !== "user") gap++;
  return { start, gap, tail };
}
