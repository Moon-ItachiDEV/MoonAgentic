import type { Item } from "@moonagentic/protocol";
import { useMemo, useRef, useState } from "react";
import { mediaPrefs } from "./transfers.ts";
import { connection, newId } from "./connection.ts";
import type { Held } from "./state.ts";

interface Range {
  threadId: string;
  epoch: string;
  boundary: number;
  first: number;
  earlier: number;
  items: Item[];
  last: number;
  missing: number;
}
type Action = { focus: string } | "next" | "previous";

/** Keep the live timeline contiguous so reconnects, exports and decisions
 * continue to use its original cursor. A new search supersedes the old one. */
export function useReadingRange(threadId: string, held: Held | undefined, end: Item[] | undefined) {
  const [saved, setSaved] = useState<Range>();
  const [error, setError] = useState<{ threadId: string; action: Action }>();
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  const range =
    saved?.threadId === threadId && held?.epoch === saved.epoch && held.first === saved.boundary
      ? saved
      : undefined;
  const items = useMemo(() => (range && end ? [...range.items, ...end] : end), [range, end]);
  const close = () => {
    version.current++;
    setSaved(undefined);
    setBusy(false);
    setError(undefined);
  };
  const fetch = async (action: Action) => {
    if (!held || (typeof action === "string" && !range)) return;
    const ticket = ++version.current;
    setBusy(true);
    setError(undefined);
    try {
      const reply = await connection.ask({
        type: "thread.page",
        requestId: newId(),
        threadId,
        apart: true,
        ...(mediaPrefs().save ? { size: 36 } : {}),
        before: action === "previous" ? range!.first : held.first,
        ...(action === "previous"
          ? {}
          : { excerpt: action === "next" ? { after: range!.last } : action }),
      });
      if (ticket !== version.current) return;
      const here = connection.getState().held[threadId];
      if (here?.epoch !== held.epoch || here.first !== held.first)
        throw new Error("Timeline changed");
      if (action === "previous") {
        setSaved({
          ...range!,
          items: [...reply.items, ...range!.items],
          first: reply.first,
          earlier: reply.earlier,
        });
      } else {
        if (!reply.excerpt) throw new Error("Missing range");
        setSaved(
          action === "next"
            ? { ...range!, items: [...range!.items, ...reply.items], ...reply.excerpt }
            : {
                threadId,
                epoch: held.epoch,
                boundary: held.first,
                items: reply.items,
                earlier: reply.earlier,
                first: reply.first,
                ...reply.excerpt,
              },
        );
      }
      return reply;
    } catch {
      if (ticket === version.current) setError({ threadId, action });
    } finally {
      if (ticket === version.current) setBusy(false);
    }
  };
  return {
    range,
    items,
    close,
    busy,
    fetch,
    retry: error?.threadId === threadId ? error.action : undefined,
  };
}
