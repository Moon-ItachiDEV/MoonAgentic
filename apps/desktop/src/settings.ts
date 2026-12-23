import { sleepPolicy, type SleepPolicy } from "./keep-awake.ts";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readNotificationPrefs } from "./notices.ts";

/** The shell's own choices; MoonAgentic's are kept by its server. */
export interface DesktopSettings {
  /** Keeps the computer from sleeping while MoonAgentic runs, so that it answers at night. */
  preventSleep: boolean;
  sleepPolicy?: SleepPolicy;
  /** Said once that closing the window leaves MoonAgentic running. */
  backgroundHintShown: boolean;
  /** Synced from the interface so notifications keep working while the window is hibernated. */
  notificationsEnabled?: boolean;
  /** Project ids muted on this desktop device, synced from the interface. */
  mutedProjects?: string[];
  /** A partial mute list is unsafe. Suspend background alerts until the interface syncs a valid list. */
  mutedOverflow?: boolean;
  /** Whether the interface PIN lock is active, so --hidden restarts stay locked. */
  interfaceLocked?: boolean;
  /** Epoch ms when idle auto-lock expires, enforced even while the window is hibernated. */
  lockDeadline?: number;
}

export const DEFAULTS: DesktopSettings = { preventSleep: true, backgroundHintShown: false };

export function readSettings(file: string): DesktopSettings {
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as Partial<DesktopSettings>;
    const prefs = readNotificationPrefs({ enabled: true, mutedProjects: saved.mutedProjects });
    const overflow = prefs?.mutedOverflow || saved.mutedOverflow === true;
    return {
      preventSleep:
        typeof saved.preventSleep === "boolean" ? saved.preventSleep : DEFAULTS.preventSleep,
      ...(sleepPolicy(saved.sleepPolicy) ? { sleepPolicy: sleepPolicy(saved.sleepPolicy) } : {}),
      backgroundHintShown: saved.backgroundHintShown === true,
      ...(typeof saved.notificationsEnabled === "boolean"
        ? { notificationsEnabled: saved.notificationsEnabled }
        : {}),
      ...(prefs ? { mutedProjects: prefs.mutedProjects } : {}),
      ...(overflow ? { mutedOverflow: true, notificationsEnabled: false } : {}),
      ...(typeof saved.interfaceLocked === "boolean"
        ? { interfaceLocked: saved.interfaceLocked }
        : {}),
      ...(typeof saved.lockDeadline === "number" &&
      Number.isFinite(saved.lockDeadline) &&
      saved.lockDeadline > 0
        ? { lockDeadline: saved.lockDeadline }
        : {}),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Keep the previous settings intact until the new file is complete. */
export function writeSettings(file: string, settings: DesktopSettings): boolean {
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(temp, JSON.stringify(settings, null, 2), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    renameSync(temp, file);
    return true;
  } catch {
    try {
      unlinkSync(temp);
    } catch {
      // The temporary file might never have been created.
    }
    return false;
  }
}
