import { said } from "./i18n/messages/shared.ts";
import { appLock } from "./app-lock.ts";
import { inbox } from "./decisions.ts";
import { localNotices } from "./local-notices.ts";
// Browser notifications, on this device only: asked for in the settings, then shown when a
// thread starts waiting for the user or its pull request is ready, while MoonAgentic stays open in a tab.
import {
  MAX_MUTED_PROJECTS,
  type Notice,
  noticesFor,
  displayNotice,
  onComputer,
  onPhone,
  settledTags,
  type Thread,
} from "@moonagentic/protocol";
import { updateNotice } from "./app-update.ts";
import { connection } from "./connection.ts";
import { type DesktopNoticeResult, desktopShell } from "./desktop.ts";
import { tr } from "./i18n/text.ts";
import { MUTED_PREFIX, mutedProjects } from "./push-device.ts";
import { readPref, writePref } from "./prefs.ts";
import { navigate } from "./router.ts";
import { isPageHidden, onPageVisibility } from "./visibility.ts";

/**
 * `insecure`: the page is not served over HTTPS or from this machine, where browsers refuse
 * notifications. `unsupported`: this browser has none (an iPhone outside the home screen app).
 */
export type NotificationSupport = "ok" | "insecure" | "unsupported";

export function notificationSupport(): NotificationSupport {
  if (desktopShell()) return "ok";
  if (!window.isSecureContext) return "insecure";
  return "Notification" in window ? "ok" : "unsupported";
}

/** What the browser says of this site: `granted`, `denied`, or `default` while not asked. */
export const notificationPermission = (): NotificationPermission =>
  desktopShell() ? "granted" : notificationSupport() === "ok" ? Notification.permission : "denied";

/** True when the user turned them on here and the browser still allows them. */
export const notificationsOn = () =>
  readPref("notifications") === "true" && notificationPermission() === "granted";

let worker: Promise<ServiceWorkerRegistration | undefined> | undefined;
/** Whether this device stays quiet about one project, while it notifies of the others. */
export const projectMuted = (projectId: string) =>
  readPref(`notifications.muted.${projectId}`) === "true";

/** Never replace the desktop's last valid exclusions with an incomplete read. */
function syncDesktopNotificationPrefs(snapshot?: string[]): void {
  const desktop = desktopShell();
  if (!desktop?.syncNotifications) return;
  const list = snapshot ?? mutedProjects();
  if (!list) return;
  desktop.syncNotifications({ enabled: readPref("notifications") === "true", mutedProjects: list });
}

/** Only publish choices the device could keep. Existing oversized lists can still shrink. */
export function setProjectMuted(projectId: string, muted: boolean): string | undefined {
  const list = mutedProjects();
  if (!list) return tr("projectMuteStorage");
  const index = list.indexOf(projectId);
  const wasMuted = index >= 0;
  if (wasMuted === muted) return;
  if (muted && list.length >= MAX_MUTED_PROJECTS) return tr("projectMuteLimit", MAX_MUTED_PROJECTS);
  const key = MUTED_PREFIX + projectId;
  try {
    // Removing the key works even at quota, unlike replacing "true" with "false".
    if (muted) localStorage.setItem(key, "true");
    else localStorage.removeItem(key);
    if (localStorage.getItem(key) !== (muted ? "true" : null)) return tr("projectMuteStorage");
  } catch {
    return tr("projectMuteStorage");
  }
  if (muted) {
    list.push(projectId);
    list.sort();
  } else list.splice(index, 1);
  inbox.update(connection.getState(), projectMuted, true);
  syncDesktopNotificationPrefs(list);
}

/** Phones show a notification only through a service worker; a computer does without. */
export function registration(): Promise<ServiceWorkerRegistration | undefined> {
  worker ??=
    "serviceWorker" in navigator
      ? navigator.serviceWorker
          .register("/sw.js")
          .then(() => navigator.serviceWorker.ready)
          .catch(() => undefined)
      : Promise.resolve(undefined);
  return worker;
}

/** Turns them on, if the browser allows it. Resolves with its answer. */
export async function enableNotifications(): Promise<NotificationPermission> {
  if (notificationSupport() !== "ok") return "denied";
  // The desktop app shows them through the system, which asks nothing of the page.
  if (desktopShell()) {
    writePref("notifications", "true");
    syncDesktopNotificationPrefs();
    return "granted";
  }
  // Asked each time: a browser that already answered gives that answer back without a prompt.
  const permission = await Notification.requestPermission();
  if (permission === "granted") {
    writePref("notifications", "true");
    void registration();
  }
  return permission;
}

export function disableNotifications(): void {
  deferred.clear();
  writePref("notifications", "false");
  syncDesktopNotificationPrefs();
}

/** Brings the app back on that thread; the settings' trial notice names none. */
const openThread = (threadId: string) => {
  window.focus();
  if (threadId) navigate({ name: "thread", threadId });
};

function hideNoticeContent() {
  const state = connection.getState();
  return (
    appLock.locked() ||
    state.lockPin ||
    !!state.notifications.hideContent ||
    !!state.notificationEdit?.hideContent
  );
}

/** A native acknowledgement confirms acceptance. The system may still silence the notice. */
export async function requestNotice(
  source: Notice,
  validate?: () => Notice | undefined,
): Promise<DesktopNoticeResult | "sent"> {
  const desktop = desktopShell();
  try {
    const sw = desktop ? undefined : await registration();
    // Check other tabs after acquiring the delivery lock and waiting for
    // the service worker. A settings test is explicit and has no validator.
    const decision = !desktop && validate ? await askOtherTabs() : "show";
    if (decision === "skip") return "failed";
    const latest = validate ? validate() : source;
    if (!latest) return "failed";
    const raw = displayNotice(latest, decision === "hide" || hideNoticeContent());
    const notice = { ...raw, title: said(raw.title), body: said(raw.body) };
    const options = {
      body: notice.body,
      tag: notice.tag,
      icon: "/icon-192.png",
      data: { threadId: notice.threadId },
    };
    if (desktop) {
      return await desktop.notify({
        title: notice.title,
        body: notice.body,
        tag: notice.tag,
        threadId: notice.threadId,
      });
    }
    if (sw) {
      await sw.showNotification(notice.title, options);
      return "sent";
    }
    const shown = new Notification(notice.title, options);
    plain.get(notice.tag)?.close();
    plain.set(notice.tag, shown);
    shown.onclick = () => {
      shown.close();
      openThread(notice.threadId);
    };
    return "sent";
  } catch {
    return "failed";
  }
}

/** Notifications shown without a service worker, kept so they can be closed. */
const plain = new Map<string, Notification>();

/** Takes back a notification that has nothing left to say, wherever it is shown. */
async function closeNotice(tag: string): Promise<void> {
  const desktop = desktopShell();
  if (desktop) {
    desktop.close(tag);
    return;
  }
  plain.get(tag)?.close();
  plain.delete(tag);
  try {
    const sw = await registration();
    for (const shown of (await sw?.getNotifications({ tag })) ?? []) shown.close();
  } catch {
    // nothing to close
  }
}

/** True while the user has MoonAgentic in front of them in this tab or window. */
const inFront = () => !isPageHidden() && document.hasFocus();

const ASK_MS = 250;
const HOLD_MS = 3000;
/** How the tabs of this browser tell each other that one of them is in front of the user. */
const tabs = (() => {
  // A browser that has none, or refuses one here, only loses the check between tabs.
  try {
    return typeof BroadcastChannel === "function"
      ? new BroadcastChannel("moonagentic.notifications")
      : null;
  } catch {
    return null;
  }
})();

/** A different tab may be editing privacy while this one wins the right to
 * post. A foreground tab suppresses the alert even if a hidden one replied first. */
type TabDecision = "skip" | "hide" | "show";
function askOtherTabs(): Promise<TabDecision> {
  if (!tabs) return Promise.resolve("show");
  let hide = false;
  const ask = Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    const done = (answer: TabDecision) => {
      tabs.removeEventListener("message", heard);
      clearTimeout(timer);
      resolve(answer);
    };
    const heard = (event: MessageEvent) => {
      const data = event.data as { type?: string; ask?: string } | null;
      // Privacy can also tighten after the other tab answered the query.
      if (data?.type === "mask-pending") hide = true;
      if (data?.ask !== ask) return;
      if (data.type === "in-front") done("skip");
      else if (data.type === "hide-content") hide = true;
    };
    const timer = setTimeout(() => done(hide ? "hide" : "show"), ASK_MS);
    tabs.addEventListener("message", heard);
    tabs.postMessage({ type: "anyone-in-front", ask });
  });
}

function wantedHere(notice: Notice): boolean {
  if (notice.kind === "digest") return true;
  const state = connection.getState();
  return state.pairedDevice
    ? onPhone(state.notifications, notice.kind)
    : onComputer(state.notifications, notice.kind);
}

const deferred = localNotices();
let timer: ReturnType<typeof setTimeout> | undefined;
function flush() {
  if (!deferred.waiting() || !connection.hasCurrentSnapshot()) return;
  if (!notificationsOn() || (!desktopShell() && readPref("notifications.push") === "true")) {
    deferred.clear();
    return;
  }
  for (const item of deferred.pending(connection.getState(), Date.now())) void notify(item);
  schedule();
}
function schedule() {
  if (!timer && deferred.waiting())
    timer = setTimeout(() => {
      timer = undefined;
      flush();
    }, 30_000);
}

/** Arbitrate across tabs, and never deliver an alert from a previous session. */
async function notify(notice: Notice): Promise<void> {
  const desktop = desktopShell();
  const token = connection.getToken();
  const check = () => {
    if (token !== connection.getToken() || !notificationsOn() || inFront()) return;
    if (!desktop && readPref("notifications.push") === "true") return;
    const state = connection.getState();
    if (!connection.hasCurrentSnapshot()) {
      if (state.ready && state.status !== "unauthorized") deferred.interrupted(notice);
      return;
    }
    const current = deferred.check(notice, state, projectMuted, Date.now());
    schedule();
    return current;
  };
  if (!check()) return;
  if (desktop || !("locks" in navigator)) {
    await requestNotice(notice, check);
    return;
  }
  await navigator.locks.request(
    `moonagentic.notice.${notice.tag}`,
    { ifAvailable: true },
    async (lock) => {
      // Another tab took it: the notice is its to show.
      if (!lock) return;
      if ((await requestNotice(notice, check)) === "failed") return;
      // Held a moment, so a tab that was slower to hear of the change finds it taken.
      await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
    },
  );
}

let started = false;
/** Watches the threads from now on, and notifies of what changes while this is turned on. */
export function startNotifications(): void {
  if (started) return;
  started = true;
  // A click on a notification of the desktop app brings its window back on that thread; the
  // service worker serves only browsers.
  const desktop = desktopShell();
  if (desktop) {
    desktop.onOpen((id) => (id === "/planner" ? navigate({ name: "planner" }) : openThread(id)));
    let lastPin: boolean | undefined;
    const syncLock = (leaving = false) => {
      const hasPin = Boolean(connection.getState().lockPin);
      lastPin = hasPin;
      desktop.locked?.(appLock.locked(), appLock.deadline(hasPin, leaving));
    };
    syncLock();
    appLock.subscribe(() => syncLock());
    connection.subscribe(() => {
      const hasPin = Boolean(connection.getState().lockPin);
      if (hasPin !== lastPin) syncLock();
    });
    window.addEventListener("pagehide", () => syncLock(true));
    desktop.onPower?.((phase) => syncLock(phase === "suspend"));
    // Once the lock's own watch has written when the app was last used.
    onPageVisibility(() => queueMicrotask(() => syncLock()));
    syncDesktopNotificationPrefs();
  } else if (notificationsOn()) void registration();
  // A touch on a notification shown by the service worker comes back as a message.
  navigator.serviceWorker?.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as { type?: string; threadId?: unknown } | null;
    if (data?.type === "moonagentic.open" && typeof data.threadId === "string") {
      openThread(data.threadId);
    }
  });
  tabs?.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as { type?: string; ask?: string } | null;
    if (data?.type !== "anyone-in-front") return;
    if (inFront()) tabs.postMessage({ type: "in-front", ask: data.ask });
    else if (hideNoticeContent()) tabs.postMessage({ type: "hide-content", ask: data.ask });
  });
  let masked = false;
  function announceMask() {
    const next = hideNoticeContent();
    if (next && !masked) tabs?.postMessage({ type: "mask-pending" });
    masked = next;
  }
  appLock.subscribe(announceMask);
  let session = connection.getToken();
  let before: Thread[] | undefined;
  let lastApp: unknown;
  let lastSettings: unknown;
  function record() {
    announceMask();
    const state = connection.getState();
    if (session !== connection.getToken() || state.status === "unauthorized") {
      inbox.clear();
      deferred.clear();
      before = undefined;
      lastSettings = undefined;
      session = connection.getToken();
    }
    if (connection.hasCurrentSnapshot()) inbox.update(state, projectMuted);
  }
  record();
  window.addEventListener("storage", (e) => {
    if (e.key?.startsWith(MUTED_PREFIX)) inbox.update(connection.getState(), projectMuted, true);
  });

  connection.onTransition(() => {
    const state = connection.getState();
    record();
    if (!connection.hasCurrentSnapshot()) {
      lastSettings = undefined;
      return;
    }
    if (lastSettings !== state.notifications) {
      lastSettings = state.notifications;
      flush();
    }
    // A newer version of MoonAgentic, once per version on this device.
    if (state.app !== lastApp) {
      lastApp = state.app;
      const update = updateNotice(state.app, readPref("update.told"));
      if (update && notificationsOn() && wantedHere(update)) {
        writePref("update.told", state.app!.update.version!);
        void notify(update);
      }
    }
    if (state.threads === before) return;
    const was = before;
    before = state.threads;
    if (!was || !notificationsOn()) return;
    // An answer given in the app takes the notification about it away.
    for (const tag of settledTags(was, state.threads)) {
      deferred.forget(tag);
      void closeNotice(tag);
    }
    for (const notice of noticesFor(was, state.threads, state.bots)) void notify(notice);
  });
}
