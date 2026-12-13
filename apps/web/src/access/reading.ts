import { useSyncExternalStore } from "react";
import { readPref, writePref } from "../prefs.ts";

export const scales = [100, 112, 125, 150] as const;
export interface Display {
  scale: (typeof scales)[number];
  density: "normal" | "compact" | "roomy";
  contrast: boolean;
  motion: "system" | "reduce";
}
export const defaults: Display = {
  scale: 100,
  density: "normal",
  contrast: false,
  motion: "system",
};
export function parseDisplay(raw: string | null): Display {
  try {
    const v = JSON.parse(raw ?? "null");
    if (!v || typeof v !== "object") return defaults;
    return {
      scale: scales.includes(v.scale) ? v.scale : 100,
      contrast: v.contrast === true,
      motion: v.motion === "reduce" ? "reduce" : "system",
      density: v.density === "compact" || v.density === "roomy" ? v.density : "normal",
    };
  } catch {
    return defaults;
  }
}
let current = defaults;
const listeners = new Set<() => void>();
export const display = () => current;
export function onDisplay(f: () => void) {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}
export function displayData(d: Display) {
  return {
    "data-reading": String(d.scale),
    "data-density": d.density,
    "data-contrast": d.contrast ? "high" : "auto",
    "data-motion": d.motion,
  };
}
function apply(next: Display) {
  current = next;
  const root = document.documentElement;
  for (const [key, value] of Object.entries(displayData(next))) root.setAttribute(key, value);
  for (const f of listeners) f();
}
export function startDisplay() {
  apply(parseDisplay(readPref("reading")));
  window.addEventListener("storage", (e) => {
    if (e.key === "moonagentic.reading" || e.key === null) apply(parseDisplay(readPref("reading")));
  });
}
export function setDisplay(next: Display) {
  const raw = JSON.stringify(next);
  writePref("reading", raw);
  apply(next);
  return readPref("reading") === raw;
}
export function reducedMotion() {
  return (
    current.motion === "reduce" ||
    (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches)
  );
}
function subscribeMotion(f: () => void) {
  const off = onDisplay(f);
  const media =
    typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : undefined;
  media?.addEventListener?.("change", f);
  return () => {
    off();
    media?.removeEventListener?.("change", f);
  };
}
/** Running animations must also react to a change made in Settings. */
export function useReducedMotion() {
  return useSyncExternalStore(subscribeMotion, reducedMotion);
}
