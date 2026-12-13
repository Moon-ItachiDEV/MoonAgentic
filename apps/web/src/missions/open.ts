export interface SelectedMission {
  projectId: string;
  threadId?: string;
}
const listeners = new Set<(data: SelectedMission) => void>();
export function onMissionDesk(listener: (data: SelectedMission) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function openMissionDesk(projectId: string, threadId?: string) {
  for (const listener of listeners) listener({ projectId, threadId });
}
