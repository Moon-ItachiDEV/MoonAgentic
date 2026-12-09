import type { Item, Thread } from "@moonagentic/protocol";
import { type FeedBlock, shownElsewhere } from "./activity.ts";

/** A reviewer's thread, or the judge's, under a review. */
export const isReviewerThread = (thread: Thread) => !!thread.role;

/**
 * Folds what the review runs out of sight: its own messages (the brief), the tools and
 * thoughts of every turn, and what an agent said before its last word. What is left is what
 * the user reads: their own messages and the answers to them, each turn's last word for the
 * review (cut short), and what waits on the user.
 * `partial` says the items are the end of a longer timeline, not all of it.
 */
export function reviewerFeed(thread: Thread, items: Item[], partial = false): FeedBlock[] {
  const blocks: FeedBlock[] = [];
  let start = 0;
  while (start < items.length) {
    let end = start + 1;
    while (end < items.length && items[end]?.kind !== "user") end++;
    const first = items[start];
    // Threads from before the mark: a reviewer's first message was always the review's.
    const byTeam =
      first?.kind === "user" && (!!first.byTeam || (start === 0 && !partial && !!thread.role));
    const turn = Array.from({ length: end - start }, (_, i) => start + i);
    const lastAgent = turn.findLast((i) => items[i]?.kind === "agent");
    // In order, so the thread reads as it ran: a hidden item joins the detail just before
    // it, or opens one. Turns with nothing to show thus fold into one detail.
    for (const i of turn) {
      const item = items[i]!;
      if (shownElsewhere(item)) continue;
      const keep =
        (item.kind === "user" && !byTeam) ||
        item.kind === "permission" ||
        item.kind === "handoff" ||
        item.kind === "cancelled" ||
        (item.kind === "tool" && !!item.questions) ||
        (item.kind === "agent" && (!byTeam || i === lastAgent));
      const before = blocks.at(-1);
      if (keep) {
        blocks.push({
          kind: "item",
          index: i,
          ...(byTeam && item.kind === "agent" ? { clamp: true as const } : {}),
        });
      } else if (before?.kind === "detail") before.indices.push(i);
      else blocks.push({ kind: "detail", key: item.id, indices: [i] });
    }
    start = end;
  }
  return blocks;
}
