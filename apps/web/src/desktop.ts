// The desktop app's window: its shell shows notifications itself, through the system.

export type DesktopNoticeResult = "unsupported" | "requested" | "shown" | "failed";

export interface DesktopShell {
  notify(notice: {
    title: string;
    body: string;
    tag: string;
    threadId: string;
  }): Promise<DesktopNoticeResult>;
  close(tag: string): void;
  syncNotifications?(prefs: { enabled: boolean; mutedProjects: string[] }): void;
  locked?(locked: boolean): void;
  saveView?(value: string | null): void;
  takeView?(): Promise<string | undefined>;
  onPower?(listener: (phase: "suspend" | "resume") => void): () => void;
  onOpen(listener: (threadId: string) => void): (() => void) | void;
  onVisible?(listener: (visible: boolean) => void): (() => void) | void;
}

/** The shell, when this page runs in MoonAgentic's desktop app; undefined in a browser. */
export const desktopShell = (): DesktopShell | undefined =>
  (globalThis as { moonDesktop?: DesktopShell }).moonDesktop;
