import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The shell's own choices; MoonAgentic's are kept by its server. */
export interface DesktopSettings {
  /** Keeps the computer from sleeping while MoonAgentic runs, so that it answers at night. */
  preventSleep: boolean;
  /** Said once that closing the window leaves MoonAgentic running. */
  backgroundHintShown: boolean;
  /** Synced from the interface so notifications keep working while the window is hibernated. */
  notificationsEnabled?: boolean;
  /** Project ids muted on this desktop device, synced from the interface. */
  mutedProjects?: string[];
}

export const DEFAULTS: DesktopSettings = { preventSleep: true, backgroundHintShown: false };

export function readSettings(file: string): DesktopSettings {
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as Partial<DesktopSettings>;
    const muted = Array.isArray(saved.mutedProjects)
      ? saved.mutedProjects.filter((id): id is string => typeof id === "string").slice(0, 500)
      : undefined;
    return {
      preventSleep:
        typeof saved.preventSleep === "boolean" ? saved.preventSleep : DEFAULTS.preventSleep,
      backgroundHintShown: saved.backgroundHintShown === true,
      ...(typeof saved.notificationsEnabled === "boolean"
        ? { notificationsEnabled: saved.notificationsEnabled }
        : {}),
      ...(muted ? { mutedProjects: muted } : {}),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function writeSettings(file: string, settings: DesktopSettings): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(settings, null, 2));
  } catch {
    // Kept for this run only.
  }
}
