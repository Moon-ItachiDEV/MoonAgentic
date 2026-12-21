// The desktop app's window: its shell shows notifications itself, through the system.

export type DesktopNoticeResult = "unsupported" | "requested" | "shown" | "failed";

export interface NativeOffer {
  id: string;
  source: "files" | "text";
  count: number;
  until: number;
}
export interface ShareContent {
  text: string;
  fingerprint: string;
  files: { name: string; type: string; size: number; image?: Uint8Array<ArrayBuffer> }[];
}
export interface DesktopShare {
  peek(): Promise<NativeOffer | undefined>;
  cancel(id: string): void;
  read(id: string, projectId: string, expected?: string): Promise<ShareContent | { error: string }>;
  subscribe(listener: () => void): () => void;
}
export interface DesktopDraft {
  id: string;
  projectId: string;
  agentId: string;
  threadId?: string;
  text: string;
  files: File[];
}
export interface DesktopShell {
  share?: DesktopShare;
  notify(notice: {
    title: string;
    body: string;
    tag: string;
    threadId: string;
  }): Promise<DesktopNoticeResult>;
  close(tag: string): void;
  syncNotifications?(prefs: { enabled: boolean; mutedProjects: string[] }): void;
  locked?(locked: boolean, deadline?: number | null): void;
  saveView?(value: string | null): void;
  takeView?(): Promise<string | undefined>;
  onPower?(listener: (phase: "suspend" | "resume") => void): () => void;
  onOpen(listener: (threadId: string) => void): (() => void) | void;
  onVisible?(listener: (visible: boolean) => void): (() => void) | void;
}

/** The shell, when this page runs in MoonAgentic's desktop app; undefined in a browser. */
export const desktopShell = (): DesktopShell | undefined =>
  (globalThis as { moonDesktop?: DesktopShell }).moonDesktop;
