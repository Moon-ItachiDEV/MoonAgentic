// Web Push on this device: the notifications that arrive while MoonAgentic is closed. The
// browser subscribes with the server's public key; the server then sends each notice through
// the browser's push service, encrypted for this browser alone.
import { appText } from "./i18n/messages/app.ts";
import { MAX_MUTED_PROJECTS } from "@moonagentic/protocol";
import { tr } from "./i18n/text.ts";
import { connection, newId } from "./connection.ts";
import { notificationsOn, registration } from "./notifications.ts";
import { readPref, writePref } from "./prefs.ts";
import { keyBytes, mutedProjects, pushError, pushSupport } from "./push-device.ts";

export { pushSupport } from "./push-device.ts";

/** True once the user asked for them on this device. */
export const pushOn = () => readPref("notifications.push") === "true";

const sameKey = (a: ArrayBuffer | null | undefined, b: Uint8Array) =>
  !!a && a.byteLength === b.length && new Uint8Array(a).every((byte, i) => byte === b[i]);

async function pushManager(): Promise<PushManager> {
  const sw = await registration();
  if (!sw) throw new Error(appText("browserCouldntStartServiceWorker"));
  return sw.pushManager;
}

/** Subscribes this browser, or again with the same address, and tells the server. */
async function subscribe(): Promise<void> {
  const manager = await pushManager();
  const { publicKey } = await connection.ask({ type: "push.state", requestId: newId() });
  const key = keyBytes(publicKey);
  let sub = await manager.getSubscription();
  // Made with another server's key: of no use here.
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await manager
    .subscribe({ userVisibleOnly: true, applicationServerKey: key })
    .catch((e: unknown) => {
      throw pushError(e);
    });
  const json = sub.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) throw new Error(appText("incompletePushSubscription"));
  const muted = mutedProjects();
  if (!muted) throw new Error(tr("projectMuteStorage"));
  if (muted.length > MAX_MUTED_PROJECTS)
    throw new Error(tr("projectMuteLimit", MAX_MUTED_PROJECTS));
  await connection.ask({
    type: "push.subscribe",
    requestId: newId(),
    endpoint: json.endpoint,
    p256dh,
    auth,
    muted,
  });
}

/** Turns them on: asks the browser, then the server. Rejects with why it could not. */
export async function enablePush(): Promise<void> {
  if (pushSupport() !== "ok") throw new Error(appText("browserDoesntReceivePushNotifications"));
  await subscribe();
  writePref("notifications.push", "true");
}

export async function disablePush(): Promise<void> {
  writePref("notifications.push", "false");
  const sub = await (await pushManager()).getSubscription();
  if (!sub) return;
  await connection.ask({ type: "push.unsubscribe", requestId: newId(), endpoint: sub.endpoint });
  await sub.unsubscribe();
}

/** The last time this browser was said again to the server, while it is under way. */
let syncing: Promise<void> | undefined;

/**
 * Whether the server reaches this browser now, once a subscription under way has ended. When
 * it does not, this device no longer counts on it: the page's own notifications come back.
 */
export async function pushReached(): Promise<boolean> {
  if (pushSupport() !== "ok") return false;
  await syncing;
  const sub = await (await pushManager()).getSubscription();
  const reached =
    !!sub &&
    (
      await connection.ask({
        type: "push.state",
        requestId: newId(),
        endpoint: sub.endpoint,
      })
    ).subscribed;
  if (!reached) writePref("notifications.push", "false");
  return reached;
}

/**
 * Says again where this browser is reached and what it mutes: after a project is muted, and
 * at each connection, as the browser may have changed its address meanwhile, or the server
 * forgotten the computer's browsers when its token was renewed.
 */
export function syncPush(): void {
  if (!pushOn() || !notificationsOn() || pushSupport() !== "ok") return;
  const run = subscribe()
    .catch(() => undefined)
    .finally(() => {
      if (syncing === run) syncing = undefined;
    });
  syncing = run;
}

let started = false;
/** Says it each time the connection opens. */
export function startPush(): void {
  if (started) return;
  started = true;
  let open = false;
  connection.subscribe(() => {
    const now = connection.getState().status === "open" && connection.getState().ready;
    if (now && !open) syncPush();
    open = now;
  });
}
