// Where each kind of notice goes, the quiet hours of the night and the summary of the day: one
// choice, kept by the server, the same on every device. Pure, so the page and the server (for
// Web Push) read it the same way. Easy to test.

/** Per device. Keep in step with the standalone Electron shell. */
export const MAX_MUTED_PROJECTS = 4096;

/** What a notice is about. */
export const NOTICE_KINDS = ["waiting", "prReady", "failed", "finished", "bots", "update"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/**
 * Where a kind of notice is shown. `computer`: by the open app or the desktop app, on a device
 * that does not take Web Push. `phone`: through Web Push, the app closed too. `both`, or `app`:
 * nowhere but in the app itself (its pills and lists).
 */
export const NOTICE_CHANNELS = ["both", "computer", "phone", "app"] as const;
export type NoticeChannel = (typeof NOTICE_CHANNELS)[number];

/** A time of the day, « 08:00 ». */
export const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Where each kind of notice goes, the quiet hours and the summary of the day. Its zod schema
 * (`notificationSettingsSchema`) lives in index.ts, made after `z.config({ jitless: true })`:
 * made before, zod would try `Function`, which the app's own policy refuses.
 */
export interface NotificationSettings {
  channels: Record<NoticeKind, NoticeChannel>;
  /** Keep titles and details inside the unlocked application. */
  hideContent?: boolean;
  /** Phone notices of the night wait for its end; those that still hold are sent then. */
  quiet: { on: boolean; from: string; to: string };
  /** Once a day, on the phone: what waits for the user. */
  digest: { on: boolean; at: string };
  /** The user's time zone, as their device said when they last changed these. */
  timeZone: string;
}

/** As things were before this choice existed: every notice everywhere, nothing at night held. */
export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  channels: {
    waiting: "both",
    prReady: "both",
    failed: "both",
    finished: "app",
    bots: "both",
    update: "both",
  },
  quiet: { on: false, from: "22:00", to: "08:00" },
  digest: { on: false, at: "08:00" },
  timeZone: ownZone(),
};

/** This machine's time zone: the server's, until the user sets these from a device of theirs. */
function ownZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function zoneOk(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Settings as kept, read back safely: what cannot be read falls back on the defaults. */
export function readNotificationSettings(value: unknown): NotificationSettings {
  const d = DEFAULT_NOTIFICATION_SETTINGS;
  if (typeof value !== "object" || value === null) return d;
  const v = value as Partial<Record<keyof NotificationSettings, unknown>>;
  const channels = { ...d.channels };
  if (typeof v.channels === "object" && v.channels !== null) {
    for (const kind of NOTICE_KINDS) {
      const c = (v.channels as Record<string, unknown>)[kind];
      if (NOTICE_CHANNELS.includes(c as NoticeChannel)) channels[kind] = c as NoticeChannel;
    }
  }
  const q = v.quiet as Partial<NotificationSettings["quiet"]> | null | undefined;
  const g = v.digest as Partial<NotificationSettings["digest"]> | null | undefined;
  const clock = (t: unknown): t is string => typeof t === "string" && CLOCK.test(t);
  return {
    channels,
    ...(v.hideContent === true ? { hideContent: true } : {}),
    quiet:
      q && typeof q.on === "boolean" && clock(q.from) && clock(q.to)
        ? { on: q.on, from: q.from, to: q.to }
        : d.quiet,
    digest: g && typeof g.on === "boolean" && clock(g.at) ? { on: g.on, at: g.at } : d.digest,
    timeZone:
      typeof v.timeZone === "string" && v.timeZone.length <= 64 && zoneOk(v.timeZone)
        ? v.timeZone
        : d.timeZone,
  };
}

/** Whether a notice of that kind is shown by the open app or the desktop app. */
export const onComputer = (s: NotificationSettings, kind: NoticeKind) =>
  s.channels[kind] === "both" || s.channels[kind] === "computer";

/** Whether a notice of that kind goes through Web Push. */
export const onPhone = (s: NotificationSettings, kind: NoticeKind) =>
  s.channels[kind] === "both" || s.channels[kind] === "phone";

/** The day and time it is in that time zone: « 2026-12-02 » and « 08:05 ». */
export function localTime(now: number, tz: string): { day: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const p = (type: string) => parts.find((x) => x.type === type)?.value ?? "00";
  return { day: `${p("year")}-${p("month")}-${p("day")}`, time: `${p("hour")}:${p("minute")}` };
}

/** Whether `time` falls in the quiet hours, which may run past midnight (22:00 → 08:00). */
export function inQuietHours(time: string, from: string, to: string): boolean {
  if (from === to) return false;
  return from < to ? time >= from && time < to : time >= from || time < to;
}

/** Whether phone notices wait now. */
export const quietNow = (s: NotificationSettings, now: number) =>
  s.quiet.on && inQuietHours(localTime(now, s.timeZone).time, s.quiet.from, s.quiet.to);
