import { useLayoutEffect } from "react";
import { trackTemporaryDrafts } from "./drafts.ts";

/** Update the restart inventory only when the number of drafts changes. */
export function useTemporaryDrafts(count: number, thread?: string) {
  useLayoutEffect(() => {
    if (count > 0) return trackTemporaryDrafts(count, thread);
  }, [count, thread]);
}
