export interface Selection {
  projectId?: string;
  number?: number;
  head?: string;
  repo?: string;
  threadId?: string;
}
const listeners = new Set<(selection: Selection) => void>();
export function onDelivery(listener: (selection: Selection) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function openDelivery(input: Selection = {}) {
  for (const listener of listeners) listener(input);
}
