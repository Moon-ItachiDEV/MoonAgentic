type Listener = (threadId: string, text: string, images: File[]) => void;

const listeners = new Set<Listener>();

/** Puts a message back in a thread's composer, such as one taken back by « Revenir ici ». */
export function fillComposer(threadId: string, text: string, images: File[] = []): void {
  for (const listener of listeners) listener(threadId, text, images);
}

export function onFillComposer(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const pickerListeners = new Set<(threadId: string) => void>();

/** Opens a thread's agent and model picker, as « Changer de modèle » does after a stop. */
export function openComposerPicker(threadId: string): void {
  for (const listener of pickerListeners) listener(threadId);
}

export function onOpenComposerPicker(listener: (threadId: string) => void): () => void {
  pickerListeners.add(listener);
  return () => pickerListeners.delete(listener);
}

/** A deliberate move to a newly created composer. Never persisted, never
 * sent to the agent. Expire if navigation is interrupted before it mounts. */
let waiting: { id: string; files: File[] } | undefined;
export function carryFiles(id: string, files: File[]) {
  if (!files.length) return;
  const handoff = { id, files };
  waiting = handoff;
  setTimeout(() => {
    if (waiting === handoff) waiting = undefined;
  }, 15000);
}
export function takeFiles(id: string) {
  if (waiting?.id !== id) return [];
  const { files } = waiting;
  waiting = undefined;
  return files;
}

type MissionListener = (threadId: string, text: string) => void;
const missions = new Set<MissionListener>();
export function openMission(threadId: string, text: string) {
  for (const listener of missions) listener(threadId, text);
}
export function onOpenMission(listener: MissionListener) {
  missions.add(listener);
  return () => {
    missions.delete(listener);
  };
}
