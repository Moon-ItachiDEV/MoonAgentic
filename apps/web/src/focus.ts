// A message the quick search asked to show, picked up by the thread view once it has loaded.
let wanted: { threadId: string; itemId: string; section?: number } | null = null;
const listeners = new Set<() => void>();

export function focusItem(threadId: string, itemId: string, section?: number): void {
  wanted = { threadId, itemId, ...(section !== undefined ? { section } : {}) };
  for (const listener of listeners) listener();
}

/** True when a message waits to be shown in this thread. */
export const hasFocus = (threadId: string): boolean => wanted?.threadId === threadId;

/** Takes the message waiting to be shown in this thread, if any. */
export function takeFocus(threadId: string) {
  if (wanted?.threadId !== threadId) return undefined;
  const picked = wanted;
  wanted = null;
  return picked;
}

export function onFocusRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
