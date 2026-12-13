// What the interface may ask of the desktop shell, and nothing more: notifications shown by
// the system itself, as Electron shows none from a service worker and has no Web Push.
// Electron runs a sandboxed preload as a plain script: `require`, no `import`.
const { contextBridge, ipcRenderer }: typeof import("electron") = require("electron");

let lastVisible: boolean | undefined;
const visibleListeners = new Set<(visible: boolean) => void>();
const openListeners = new Set<(threadId: string) => void>();

ipcRenderer.on("moonagentic.visible", (_event, visible: unknown) => {
  if (typeof visible !== "boolean") return;
  lastVisible = visible;
  for (const listener of visibleListeners) listener(visible);
});

ipcRenderer.on("moonagentic.open", (_event, threadId: unknown) => {
  if (typeof threadId !== "string") return;
  for (const listener of openListeners) listener(threadId);
});

contextBridge.exposeInMainWorld("moonDesktop", {
  notify: (notice: { title: string; body: string; tag: string; threadId: string }) =>
    ipcRenderer.invoke("moonagentic.notice.show", notice),
  close: (tag: string) => ipcRenderer.send("moonagentic.notice.close", tag),
  syncNotifications: (prefs: { enabled: boolean; mutedProjects: string[] }) =>
    ipcRenderer.send("moonagentic.notice.prefs", prefs),
  locked: (locked: boolean) => ipcRenderer.send("moonagentic.interface.locked", locked),
  saveView: (value: string | null) => ipcRenderer.send("moonagentic.view.save", value),
  takeView: () => ipcRenderer.invoke("moonagentic.view.take"),
  onPower: (listener: (phase: "suspend" | "resume") => void) => {
    const emit = (_event: unknown, value: unknown) => {
      if (value === "suspend" || value === "resume") listener(value);
    };
    ipcRenderer.on("moonagentic.power", emit);
    return () => ipcRenderer.removeListener("moonagentic.power", emit);
  },
  onOpen: (listener: (threadId: string) => void) => {
    openListeners.add(listener);
    return () => {
      openListeners.delete(listener);
    };
  },
  onVisible: (listener: (visible: boolean) => void) => {
    visibleListeners.add(listener);
    if (lastVisible !== undefined) listener(lastVisible);
    return () => {
      visibleListeners.delete(listener);
    };
  },
});
