import { activityOf, type TrayData } from "./tray-state.ts";
import { sleepPolicy, type SleepPolicy } from "./keep-awake.ts";
// Pure IPC sender and payload guards shared by Electron's main process and tests.
import { type DesktopNotice, readNotice } from "./notices.ts";
import { isServerOrigin } from "./window-policy.ts";

/** Maximum length for notification tags accepted across IPC boundaries. */
export const MAX_NOTICE_TAG_LENGTH = 200;

export interface TrustedInterfaceIpcCheck {
  hasWindow: boolean;
  windowDestroyed: boolean;
  senderFrame: { url: string } | null | undefined;
  mainFrame: unknown;
  serverOrigin: string | undefined;
}

/**
 * Accepts renderer->main IPC strictly from the live MoonAgentic server origin inside the
 * main window's top-level frame (never from subframes, child popups, `data:` status pages,
 * or untrusted origins).
 */
export function isTrustedInterfaceIpc(check: TrustedInterfaceIpcCheck): boolean {
  return (
    check.hasWindow &&
    !check.windowDestroyed &&
    !!check.senderFrame &&
    check.senderFrame === check.mainFrame &&
    isServerOrigin(check.senderFrame.url, check.serverOrigin)
  );
}

/** Validates a notification tag before closing it across IPC boundaries. */
export function validateNoticeCloseTag(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_NOTICE_TAG_LENGTH) {
    return undefined;
  }
  return value;
}

export type ServerIpcMessage =
  | { moon: "hello" }
  | { moon: "check" }
  | { moon: "install"; version: string }
  | { moon: "share.scope"; nonce: string; root?: string }
  | TrayData
  | {
      moon: "settings";
      openAtLogin?: boolean;
      preventSleep?: boolean;
      retrySave?: true;
      sleepPolicy?: SleepPolicy;
    }
  | { moon: "notice.show"; notice: DesktopNotice; mutedAs: string }
  | { moon: "notice.close"; tag: string };

/**
 * Parses and validates IPC messages sent by the child Node server process to the Electron shell.
 * Returns `undefined` for unknown commands or malformed payloads.
 */
export function parseServerIpcMessage(message: unknown): ServerIpcMessage | undefined {
  if (!message || typeof message !== "object" || Array.isArray(message)) return undefined;
  const m = message as Record<string, unknown>;
  switch (m.moon) {
    case "activity":
      return activityOf(m);
    case "hello":
      return { moon: "hello" };
    case "share.scope":
      if (typeof m.nonce !== "string" || m.nonce.length > 80) return;
      return {
        moon: "share.scope",
        nonce: m.nonce,
        ...(typeof m.root === "string" && m.root.length <= 32768 ? { root: m.root } : {}),
      };
    case "check":
      return { moon: "check" };
    case "install":
      return typeof m.version === "string" && m.version.length > 0 && m.version.length <= 100
        ? { moon: "install", version: m.version }
        : undefined;
    case "settings": {
      const openAtLogin = typeof m.openAtLogin === "boolean" ? m.openAtLogin : undefined;
      const preventSleep = typeof m.preventSleep === "boolean" ? m.preventSleep : undefined;
      return {
        moon: "settings",
        ...(m.retrySave === true ? { retrySave: true as const } : {}),
        ...(sleepPolicy(m.sleepPolicy) ? { sleepPolicy: sleepPolicy(m.sleepPolicy) } : {}),
        ...(openAtLogin !== undefined ? { openAtLogin } : {}),
        ...(preventSleep !== undefined ? { preventSleep } : {}),
      };
    }
    case "notice.show": {
      const notice = readNotice(m.notice);
      if (!notice) return undefined;
      const mutedAs = typeof m.mutedAs === "string" ? m.mutedAs.slice(0, 200) : "";
      return { moon: "notice.show", notice, mutedAs };
    }
    case "notice.close": {
      const tag = validateNoticeCloseTag(m.tag);
      return tag ? { moon: "notice.close", tag } : undefined;
    }
    default:
      return undefined;
  }
}
