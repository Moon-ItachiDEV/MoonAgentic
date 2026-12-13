import { region } from "./i18n/locale.ts";
import { useSyncExternalStore } from "react";
import { readPref, writePref } from "./prefs.ts";

export type MediaPrefs = { save: boolean; manual: boolean; large: boolean };
const key = "media";
const listeners = new Set<() => void>();
function load(): MediaPrefs {
  try {
    const raw = JSON.parse(readPref(key) ?? "{}") as Partial<MediaPrefs>;
    return { save: raw.save === true, manual: raw.manual === true, large: raw.large === true };
  } catch {
    return { save: false, manual: false, large: false };
  }
}
let prefs = load();
export const mediaPrefs = () => prefs;
export function changeMedia(change: Partial<MediaPrefs>) {
  prefs = { ...prefs, ...change };
  writePref(key, JSON.stringify(prefs));
  for (const listener of listeners) listener();
}
export function useMediaPrefs() {
  return useSyncExternalStore((cb) => {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  }, mediaPrefs);
}
export function deferMedia(pref: MediaPrefs, size?: number) {
  return pref.save || pref.manual || (pref.large && size !== undefined && size >= 1024 * 1024);
}
export const sizeLabel = (bytes: number) =>
  bytes < 1024
    ? `${bytes} o`
    : bytes < 1024 * 1024
      ? `${Math.ceil(bytes / 1024)} Kio`
      : `${(bytes / (1024 * 1024)).toLocaleString(region(), { maximumFractionDigits: 2 })} Mio`;

// Only counts survive the event. Never keep addresses, ticket values or content.
let messages = 0,
  media = 0;
const encoder = new TextEncoder();
export const receivedMessage = (payload: string) => {
  messages += encoder.encode(payload).byteLength;
};
export const receivedMedia = (bytes: number) => {
  if (Number.isFinite(bytes) && bytes > 0) media += bytes;
};
export const sessionTotals = () => ({ messages, media });
export const resetTotals = () => {
  messages = media = 0;
};
export function measureMedia() {
  if (typeof PerformanceObserver === "undefined") return;
  try {
    new PerformanceObserver((entries) => {
      for (const timing of entries.getEntries() as PerformanceResourceTiming[]) {
        if (!timing.transferSize) continue;
        const url = new URL(timing.name);
        if (url.origin !== location.origin) continue;
        if (
          (url.pathname.startsWith("/api/artifacts/") &&
            ["img", "video", "audio", "fetch"].includes(timing.initiatorType)) ||
          url.pathname.startsWith("/api/attachments/")
        ) {
          receivedMedia(timing.encodedBodySize);
        }
      }
    }).observe({ type: "resource", buffered: true });
  } catch {
    /* Resource Timing is unavailable in some webviews. */
  }
}
