// The whole app locked on this device: its screen is covered until the code is typed, while
// the agents keep working. The server keeps the code and checks it; this device only
// remembers that it is locked, so that reloading the page does not open it, and its other
// windows of the app lock with it.
import { appText } from "./i18n/messages/app.ts";
import { tr } from "./i18n/text.ts";
import { readPref, writePref } from "./prefs.ts";
import { isPageHidden, onPageVisibility } from "./visibility.ts";

const LOCKED = "appLocked";
const AFTER = "lockAfter";
const LAST_ACTIVE = "lockLastActive";
const HIDDEN_AT = "lockHiddenAt";
const ACTIVE_WRITE_MS = 10_000;

const readTimestamp = (key: string, now: number): number | undefined => {
  const raw = readPref(key);
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= now + 60_000 ? parsed : undefined;
};

const writeTimestamp = (key: string, value: number | undefined): void => {
  writePref(key, value === undefined ? "" : String(Math.round(value)));
};

/** When the app locks by itself: never, as soon as it is out of sight, or after a while away. */
export const LOCK_AFTER = [
  {
    value: "never",
    get label() {
      return tr("never");
    },
  },
  {
    value: "0",
    get label() {
      return appText("immediately");
    },
  },
  { value: "1", label: "1 min" },
  { value: "5", label: "5 min" },
  { value: "15", label: "15 min" },
  { value: "60", label: "1 h" },
] as const;

export type LockAfter = (typeof LOCK_AFTER)[number]["value"];

export function readLockAfter(): LockAfter {
  const kept = readPref(AFTER);
  return LOCK_AFTER.some((o) => o.value === kept) ? (kept as LockAfter) : "never";
}

/**
 * Whether a device set to lock after `after` locks now: it was last used at `lastActive`, and
 * went out of sight at `hiddenAt` if it did. Pure, so the rule is easy to test.
 */
export function shouldLock(
  after: LockAfter,
  now: number,
  lastActive: number,
  hiddenAt: number | undefined,
): boolean {
  if (after === "never") return false;
  if (after === "0") return hiddenAt !== undefined;
  return now - lastActive >= Number(after) * 60_000;
}

/** Keeps the lock when the device's storage takes nothing more (full, or refused). */
const COOKIE = "moonagentic-locked";

const cookieLocked = (): boolean => {
  try {
    return document.cookie.split(/;\s*/).includes(`${COOKIE}=1`);
  } catch {
    return false;
  }
};

/**
 * Writes the lock where a reload reads it: the device's storage, and a cookie beside it, so
 * that a storage that refuses the write does not open the app at the next load.
 */
const keep = (value: boolean): void => {
  writePref(LOCKED, value ? "1" : "0");
  try {
    document.cookie = value
      ? `${COOKIE}=1; path=/; max-age=31536000; SameSite=Strict`
      : `${COOKIE}=; path=/; max-age=0; SameSite=Strict`;
  } catch {
    // No cookies here either: the storage alone keeps it.
  }
};

let locked = readPref(LOCKED) === "1" || cookieLocked();
// Written now, while there is room: locking later only changes it, which a full storage takes.
if (readPref(LOCKED) === null) writePref(LOCKED, locked ? "1" : "0");
let after = readLockAfter();
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

/** Another window of the app on this device locked it, or opened it: this one follows. */
const follow = (value: boolean): void => {
  if (locked === value) return;
  locked = value;
  changed();
};
let others: BroadcastChannel | undefined;
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event: StorageEvent) => {
    if (event.key === `moonagentic.${LOCKED}`) follow(event.newValue === "1");
  });
  // Told also when the storage took nothing, and so said nothing to the other tabs.
  if (typeof BroadcastChannel === "function") {
    others = new BroadcastChannel("moonagentic.appLock");
    others.onmessage = (event: MessageEvent) => {
      if (event.data === "locked" || event.data === "open") follow(event.data === "locked");
    };
  }
}
const tell = (value: boolean): void => {
  try {
    others?.postMessage(value ? "locked" : "open");
  } catch {
    // Closed: the storage event still tells them.
  }
};

export const appLock = {
  locked: (): boolean => locked,
  after: (): LockAfter => after,
  /**
   * When the desktop shell locks by itself what it shows outside the page (tray, notifications),
   * or null while the page does it. In sight, the page follows each touch and says when it
   * locks: an hour given then would pass while the app is in use. `leaving` says that the page
   * stops running now.
   */
  deadline(hasPin: boolean, leaving = false): number | null {
    if (!hasPin || after === "never") return null;
    if (locked) return 0;
    const now = Date.now();
    const away = leaving || isPageHidden();
    if (after === "0") return away ? now : null;
    const due = (readTimestamp(LAST_ACTIVE, now) ?? now) + Number(after) * 60_000;
    // Already past, the page is about to lock too.
    return away || due <= now ? due : null;
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  lock(): void {
    if (locked) return;
    locked = true;
    keep(true);
    tell(true);
    changed();
  },
  unlock(): void {
    if (!locked) return;
    locked = false;
    writeTimestamp(LAST_ACTIVE, Date.now());
    writeTimestamp(HIDDEN_AT, undefined);
    keep(false);
    tell(false);
    changed();
  },
  setAfter(value: LockAfter): void {
    after = value;
    writePref(AFTER, value);
    changed();
  },
};

/**
 * Locks the app by itself once it was left alone long enough. Returns what stops the watch.
 * Only while a code exists (`hasPin` says so now): without one, nothing could open it again.
 */
export function watchIdle(hasPin: () => boolean): () => void {
  const startNow = Date.now();
  let lastActive = readTimestamp(LAST_ACTIVE, startNow) ?? startNow;
  let hiddenAt = readTimestamp(HIDDEN_AT, startNow);
  let lastSavedAt = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const saveActive = (force = false) => {
    if (force || lastActive - lastSavedAt >= ACTIVE_WRITE_MS) {
      lastSavedAt = lastActive;
      writeTimestamp(LAST_ACTIVE, lastActive);
    }
  };
  const check = () => {
    if (locked || !hasPin()) return;
    if (shouldLock(after, Date.now(), lastActive, hiddenAt)) appLock.lock();
  };
  const syncTimer = () => {
    const needsTimer = !locked && after !== "never" && after !== "0";
    if (needsTimer && !timer) {
      timer = setInterval(check, 15_000);
    } else if (!needsTimer && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
  const active = (force = false) => {
    lastActive = Date.now();
    saveActive(force);
  };
  const persistHidden = () => {
    if (hiddenAt === undefined) hiddenAt = Date.now();
    writeTimestamp(LAST_ACTIVE, lastActive);
    writeTimestamp(HIDDEN_AT, hiddenAt);
  };
  const seen = () => {
    if (isPageHidden()) {
      persistHidden();
      check();
      return;
    }
    // Back in sight: the time away counts, then being here is being active again.
    check();
    hiddenAt = undefined;
    writeTimestamp(HIDDEN_AT, undefined);
    active(true);
  };
  // Check immediately on mount so a window recreated after tray hibernation locks if away too long.
  check();
  if (!locked && !isPageHidden()) {
    hiddenAt = undefined;
    writeTimestamp(HIDDEN_AT, undefined);
    active(true);
  }
  syncTimer();
  const unsubLock = appLock.subscribe(syncTimer);
  const unwatchVis = onPageVisibility(seen);
  const onPointerOrKey = () => active(false);
  const onPageHide = () => persistHidden();
  document.addEventListener("pointerdown", onPointerOrKey, true);
  document.addEventListener("keydown", onPointerOrKey, true);
  window.addEventListener("pagehide", onPageHide);
  return () => {
    if (timer) clearInterval(timer);
    unsubLock();
    unwatchVis();
    document.removeEventListener("pointerdown", onPointerOrKey, true);
    document.removeEventListener("keydown", onPointerOrKey, true);
    window.removeEventListener("pagehide", onPageHide);
  };
}
