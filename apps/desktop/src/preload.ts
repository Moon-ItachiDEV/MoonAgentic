/// <reference lib="dom" />
// What the interface may ask of the desktop shell, and nothing more: notifications shown by
// the system itself, as Electron shows none from a service worker and has no Web Push.
// Electron runs a sandboxed preload as a plain script: `require`, no `import`.
const { contextBridge, ipcRenderer, webUtils }: typeof import("electron") = require("electron");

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

// An Explorer/Finder drop goes through project validation just like the native chooser.
// The page cannot supply a path. Synthetic events and explicit file inputs are excluded.
if (typeof window !== "undefined") {
  const filesOnPage = (event: DragEvent) =>
    event.isTrusted &&
    event.dataTransfer?.types.includes("Files") &&
    !(
      event.target instanceof Element &&
      event.target.closest('input[type="file"],[role="dialog"],#bottom,[data-composer-drop]')
    );
  window.addEventListener(
    "dragover",
    (event) => {
      if (!filesOnPage(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    },
    true,
  );
  window.addEventListener(
    "drop",
    (event) => {
      if (!filesOnPage(event) || !event.dataTransfer) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const files = Array.from(event.dataTransfer.files).slice(0, 9);
      window.dispatchEvent(new Event("moonagentic.drop-end"));
      ipcRenderer.send(
        "moonagentic.share.drop",
        files.map((f) => webUtils.getPathForFile(f)),
      );
    },
    true,
  );
}
contextBridge.exposeInMainWorld("moonDesktop", {
  share: {
    peek: () => ipcRenderer.invoke("moonagentic.share.peek"),
    read: (id: string, projectId: string, expected?: string) =>
      ipcRenderer.invoke("moonagentic.share.read", id, projectId, expected),
    cancel: (id: string) => ipcRenderer.send("moonagentic.share.cancel", id),
    subscribe: (listener: () => void) => {
      const notify = () => listener();
      ipcRenderer.on("moonagentic.share.ready", notify);
      return () => ipcRenderer.removeListener("moonagentic.share.ready", notify);
    },
  },
  notify: (notice: { title: string; body: string; tag: string; threadId: string }) =>
    ipcRenderer.invoke("moonagentic.notice.show", notice),
  close: (tag: string) => ipcRenderer.send("moonagentic.notice.close", tag),
  syncNotifications: (prefs: { enabled: boolean; mutedProjects: string[] }) =>
    ipcRenderer.send("moonagentic.notice.prefs", prefs),
  locked: (locked: boolean, deadline?: number | null) =>
    ipcRenderer.send("moonagentic.interface.locked", locked, deadline),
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
    ipcRenderer.send("moonagentic.open.ready");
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
