// The screen is drawn once per frame: what arrives faster than that waits for the next one.
import { isPageHidden } from "./visibility.ts";

/** How long a tab or tray-hidden window nobody looks at waits: no 60 FPS frame loop. */
export const HIDDEN_FRAME_MS = 200;

/** Runs once at the next frame the screen draws; the function returned calls it off. */
export function nextFrame(run: () => void): () => void {
  const visible = !isPageHidden();
  if (typeof requestAnimationFrame === "function" && visible) {
    const id = requestAnimationFrame(run);
    return () => cancelAnimationFrame(id);
  }
  const id = setTimeout(run, HIDDEN_FRAME_MS);
  return () => clearTimeout(id);
}

/** Notify views immediately on the first discrete event in a burst, then once
 * with the newest state. Bookkeeping (e.g. resolving a decision) must still run
 * for each event. Local actions and access changes flush pending work at once. */
export function viewUpdates(notify: () => void) {
  let cancel: (() => void) | undefined;
  let leading = false;
  let dirty = false;
  function flush() {
    cancel = undefined;
    leading = false;
    const pending = dirty;
    dirty = false;
    if (pending) notify();
  }
  return (mode: "now" | "burst" | "stream" = "now") => {
    if (mode === "now") {
      cancel?.();
      dirty = true;
      flush();
      return;
    }
    cancel ??= nextFrame(flush);
    if (mode === "burst" && !leading) {
      leading = true;
      dirty = false;
      notify();
    } else dirty = true;
  };
}
