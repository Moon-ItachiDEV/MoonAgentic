import { useSyncExternalStore } from "react";
import { readPref, writePref } from "../prefs.ts";

export type Language = "fr" | "en";
export const regions = [
  "fr-FR",
  "fr-CA",
  "fr-BE",
  "fr-CH",
  "en-US",
  "en-GB",
  "en-CA",
  "en-AU",
] as const;
export type Region = (typeof regions)[number];
export interface Locale {
  language: Language;
  region: Region;
}

export function parseLocale(language: unknown, region: unknown): Locale {
  const lang = language === "en" ? "en" : "fr";
  return {
    language: lang,
    region: regions.includes(region as Region)
      ? (region as Region)
      : lang === "fr"
        ? "fr-FR"
        : "en-US",
  };
}
const read = () => parseLocale(readPref("language"), readPref("region"));
let current = read();
export const locale = () => current;
export const english = () => locale().language === "en";
export const region = () => locale().region;

// The region (independent of interface language) selects the order, digit
// separators, month names and hour cycle. Avoid ambiguous purely numeric dates.
export const number = (n: number, options?: Intl.NumberFormatOptions) =>
  n.toLocaleString(region(), options);
export const date = (
  at: number | Date,
  options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" },
) => new Intl.DateTimeFormat(region(), options).format(at);
const clocks = new Map<Region, Intl.DateTimeFormat>();
// An Intl formatter captures its default zone at construction. Keep only the
// region in the cache and read local clock fields afresh after a zone change.
function wallTime(hour: number, minute: number) {
  let clock = clocks.get(region());
  if (!clock) {
    clock = new Intl.DateTimeFormat(region(), {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "UTC",
    });
    clocks.set(region(), clock);
  }
  return clock.format(Date.UTC(2000, 0, 1, hour, minute));
}
export function time(at: number | Date) {
  const local = typeof at === "number" ? new Date(at) : at;
  return wallTime(local.getHours(), local.getMinutes());
}
/** Localize a clock label only. Input values and stored schedules stay HH:MM. */
export function clockLabel(raw: string) {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw)) return raw;
  return wallTime(Number(raw.slice(0, 2)), Number(raw.slice(3)));
}
export const stamp = (at: number | Date) => date(at) + " · " + time(at);
const listeners = new Set<() => void>();
export function applyLanguage() {
  if (typeof document !== "undefined") document.documentElement.lang = current.language;
}
function change(next: Locale) {
  if (next.language === current.language && next.region === current.region) return;
  current = next;
  applyLanguage();
  for (const f of listeners) f();
}
function receive(ev: StorageEvent) {
  if (!ev.key || ev.key === "moonagentic.language" || ev.key === "moonagentic.region")
    change(read());
}
function subscribe(f: () => void) {
  if (!listeners.size) window.addEventListener("storage", receive);
  listeners.add(f);
  return () => {
    listeners.delete(f);
    if (!listeners.size) window.removeEventListener("storage", receive);
  };
}
export const useLocale = () => useSyncExternalStore(subscribe, locale);
export function setLocale(next: Locale) {
  const safe = parseLocale(next.language, next.region);
  writePref("language", safe.language);
  writePref("region", safe.region);
  change(safe);
  return readPref("language") === safe.language && readPref("region") === safe.region;
}
