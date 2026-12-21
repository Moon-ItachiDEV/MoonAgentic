// Web Push: the notifications a phone shows while MoonAgentic is closed. The server keeps a
// key pair of its own (VAPID) and, for each browser that asked, the address of its push
// service and the keys to encrypt for it. Each message is encrypted for that browser alone
// (RFC 8291) and signed with the server's key (RFC 8292): the push service reads neither.
// Written with node:crypto, without a dependency.
import {
  createECDH,
  createHmac,
  createCipheriv,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";
import {
  type Bot,
  digestNotice,
  displayNotice,
  currentThreadNotice,
  finishedTag,
  localTime,
  MAX_MUTED_PROJECTS,
  type Notice,
  noticesFor,
  type NotificationSettings,
  onComputer,
  onPhone,
  quietNow,
  readNotificationSettings,
  settledTags,
  type Thread,
} from "@moonagentic/protocol";
import type { PushSubscriptionRow } from "./store.ts";

/** Where push subscriptions and the server's own keys are kept. */
export interface PushStorage {
  getSetting<T>(key: string, fallback: T): T;
  setSetting(key: string, value: unknown): void;
  listDevices(): { id: string; expiresAt?: number }[];
  listPushSubscriptions(): PushSubscriptionRow[];
  savePushSubscription(row: PushSubscriptionRow): void;
  removePushSubscription(endpoint: string): boolean;
}

const VAPID_SETTING = "push.vapid";
/** Where each kind of notice goes, the quiet hours and the summary of the day. */
export const NOTIFICATIONS_SETTING = "notifications";
/** The day the last summary was sent, in the user's time zone: one a day. */
const DIGEST_DAY_SETTING = "notifications.digestDay";
/** How often the quiet hours' end and the summary's time are looked for. */
const TICK_MS = 60_000;
/** A summary missed at its time (the computer asleep) still goes within this, not later. */
const DIGEST_LATE_MINUTES = 60;
/** Browsers that may be reached at once: more is a sign something is wrong. */
export const MAX_SUBSCRIPTIONS = 50;
/** How long a push service keeps a message for a phone that is off. */
const TTL_SECONDS = 24 * 60 * 60;
/** Who to reach about this server's messages, as push services ask: the project, no person. */
const SUBJECT = "https://github.com/Moon-ItachiDEV/MoonAgentic";
const SEND_TIMEOUT_MS = 15_000;
/** What one encrypted record holds, the 4096 bytes of a push less its header, tag and end. */
export const MAX_PAYLOAD = 4096 - 86 - 16 - 1;
/** A thread's title is cut there in a notice: a notification shows less anyway. */
const MAX_BODY = 200;

/**
 * The push services browsers use. Only those are written to: the address comes from a
 * device, and must not make the server send requests anywhere else, inside the network
 * included.
 */
const PUSH_HOSTS = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "push.services.mozilla.com",
  ".push.apple.com",
  ".notify.windows.com",
];

/** True for an `https` address of a known push service, with no port or credentials. */
export function knownPushService(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.some((known) =>
    known.startsWith(".") ? host.endsWith(known) && host.length > known.length : host === known,
  );
}

const b64 = (bytes: Buffer) => bytes.toString("base64url");
const unb64 = (text: string) => Buffer.from(text, "base64url");
const hmac = (key: Buffer, ...data: Buffer[]) => {
  const h = createHmac("sha256", key);
  for (const d of data) h.update(d);
  return h.digest();
};

/**
 * Encrypts one message for one browser, as RFC 8291 says, in a single record: a random salt,
 * a key pair made for this message alone, and the browser's own key and secret.
 */
export function encryptPayload(
  payload: Buffer,
  p256dh: string,
  auth: string,
  /** The salt and key pair a test gives, to compare with the RFC's own example. */
  fixed?: { salt: Buffer; asPrivate: Buffer },
): Buffer {
  if (payload.length > MAX_PAYLOAD) throw new Error("Message push trop long.");
  const uaPublic = unb64(p256dh);
  const authSecret = unb64(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length !== 16) {
    throw new Error("Clés de l'abonnement push invalides.");
  }
  const ecdh = createECDH("prime256v1");
  if (fixed) ecdh.setPrivateKey(fixed.asPrivate);
  const asPublic = fixed ? ecdh.getPublicKey() : ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, shared);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = hmac(prkKey, keyInfo, Buffer.from([1]));
  const salt = fixed?.salt ?? randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0"), Buffer.from([1])).subarray(
    0,
    16,
  );
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0"), Buffer.from([1])).subarray(
    0,
    12,
  );
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // The last record of the message ends with 2, and nothing pads it.
  const body = Buffer.concat([
    cipher.update(payload),
    cipher.update(Buffer.from([2])),
    cipher.final(),
  ]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body, cipher.getAuthTag()]);
}

/** The server's key pair for VAPID, made once and kept. */
export interface VapidKeys {
  /** The public key, uncompressed and base64url, as browsers take it. */
  publicKey: string;
  privateKey: KeyObject;
}

export function vapidKeys(storage: PushStorage): VapidKeys {
  const saved = keysOf(storage.getSetting<unknown>(VAPID_SETTING, undefined));
  if (saved) return saved;
  // None yet, or one that cannot be read (a damaged file, an edit made by hand): a new pair.
  // Browsers subscribed with the old one subscribe again, as after a new install.
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const exported = privateKey.export({ format: "jwk" });
  const jwk = { x: exported.x!, y: exported.y!, d: exported.d! };
  storage.setSetting(VAPID_SETTING, jwk);
  return keysOf(jwk)!;
}

/** The key pair a saved value holds; nothing when it does not hold a sound one. */
function keysOf(jwk: unknown): VapidKeys | undefined {
  if (typeof jwk !== "object" || jwk === null) return undefined;
  const { x, y, d } = jwk as { x?: unknown; y?: unknown; d?: unknown };
  if (typeof x !== "string" || typeof y !== "string" || typeof d !== "string") return undefined;
  try {
    return {
      publicKey: b64(Buffer.concat([Buffer.from([4]), unb64(x), unb64(y)])),
      privateKey: createPrivateKey({ key: { kty: "EC", crv: "P-256", x, y, d }, format: "jwk" }),
    };
  } catch {
    return undefined;
  }
}

/** The `Authorization` header for one push service, signed with the server's key. */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, now = Date.now()): string {
  const header = b64(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64(
    Buffer.from(
      JSON.stringify({
        aud: new URL(endpoint).origin,
        exp: Math.floor(now / 1000) + 12 * 60 * 60,
        sub: SUBJECT,
      }),
    ),
  );
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), {
    key: keys.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `vapid t=${header}.${claims}.${b64(signature)}, k=${keys.publicKey}`;
}

/** What the service worker receives: enough to show the notice and open its thread. */
export interface PushMessage {
  title: string;
  body: string;
  tag: string;
  threadId: string;
}

export type PushSend = (url: string, init: RequestInit) => Promise<{ status: number }>;

/**
 * Sends the notices threads owe to the browsers that asked for Web Push, as the page does
 * while it is open. Each browser decides on arrival whether to show it: not while the app is
 * in front of the user there.
 */
/** Whether `time` is `at` or up to `late` minutes past it, the same day: « 08:00 » to « 08:59 ». */
export function dueSince(time: string, at: string, late: number): boolean {
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const past = minutes(time) - minutes(at);
  return past >= 0 && past < late;
}

/** Also catches a scheduled wall-clock hour skipped by a DST spring-forward jump. */
function digestDue(
  now: number,
  timeZone: string,
  at: string,
  late: number,
): {
  day: string;
  due: boolean;
} {
  const current = localTime(now, timeZone);
  if (dueSince(current.time, at, late)) return { day: current.day, due: true };
  const earlier = localTime(now - late * 60_000, timeZone);
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const crossed =
    earlier.day === current.day &&
    minutes(earlier.time) < minutes(at) &&
    minutes(current.time) >= minutes(at);
  return { day: current.day, due: crossed };
}

/** What a device would mute to silence every bot: none does, each bot has its own switch. */
const BOTS_MUTE_KEY = "bots";

export class Push {
  private readonly storage: PushStorage;
  private readonly send: PushSend;
  private readonly onError: (error: unknown) => void;
  private readonly quiet: (projectId: string) => boolean;
  private readonly archived: (projectId: string) => boolean;
  private readonly hasPin: () => boolean;
  private readonly cancelled: (threadId: string) => boolean;
  private readonly bots: () => readonly Bot[];
  private readonly now: () => number;
  private readonly onComputerNotice: ((notice: Notice, mutedAs: string) => void) | undefined;
  private readonly onNoticeSettled: ((tag: string) => void) | undefined;
  private keys: VapidKeys | undefined;
  private cachedSettings: NotificationSettings | undefined;
  /** Each thread as last seen, to tell what changed. */
  private readonly seen = new Map<string, Thread>();
  /**
   * The notices the quiet hours hold for paired devices, by tag: a newer one about the same
   * thing replaces the older, and one that no longer holds is dropped. Sent once quiet hours end.
   */
  private readonly held = new Map<string, { notice: Notice; projectId: string; mutedAs: string }>();
  private readonly timer: NodeJS.Timeout | undefined;

  constructor(
    storage: PushStorage,
    options: {
      send?: PushSend;
      onError?: (error: unknown) => void;
      /** A project nothing is said of for now: one locked with /lock. */
      quiet?: (projectId: string) => boolean;
      /** No window may be open to tell us whether this device is locked. */
      hasPin?: () => boolean;
      /** A project archived by the user: excluded from the daily digest. */
      archived?: (projectId: string) => boolean;
      /** Whether a thread's current turn was cancelled: suppresses « Fil terminé ». */
      cancelled?: (threadId: string) => boolean;
      /** The user's bots: their conversations notify as each bot's switch says. */
      bots?: () => readonly Bot[];
      /** Relays computer-targeted notices to the desktop shell (used while its window is hibernated). */
      onComputerNotice?: (notice: Notice, mutedAs: string) => void;
      /** Closes a desktop notice once its thread has been answered, read, or removed. */
      onNoticeSettled?: (tag: string) => void;
      now?: () => number;
      /** How often to look at the clock (`tick`); 0 for none, as tests call it themselves. */
      tickMs?: number;
    } = {},
  ) {
    this.storage = storage;
    this.send =
      options.send ??
      (async (url, init) => {
        // A push service that answers with a redirect would send the signed header elsewhere.
        const res = await fetch(url, {
          ...init,
          redirect: "error",
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        // Only its status is read: what it says beside is let go.
        await res.body?.cancel().catch(() => undefined);
        return res;
      });
    this.onError = options.onError ?? (() => undefined);
    this.hasPin = options.hasPin ?? (() => false);
    this.quiet = options.quiet ?? (() => false);
    this.archived = options.archived ?? (() => false);
    this.cancelled = options.cancelled ?? (() => false);
    this.bots = options.bots ?? (() => []);
    this.onComputerNotice = options.onComputerNotice;
    this.onNoticeSettled = options.onNoticeSettled;
    this.now = options.now ?? Date.now;
    const tickMs = options.tickMs ?? TICK_MS;
    if (tickMs > 0) {
      this.timer = setInterval(() => {
        try {
          this.tick();
        } catch (error) {
          console.error("Notifications :", error instanceof Error ? error.message : error);
        }
      }, tickMs);
      this.timer.unref();
    }
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** Where each kind of notice goes, the quiet hours and the summary of the day, as kept. */
  settings(): NotificationSettings {
    this.cachedSettings ??= readNotificationSettings(
      this.storage.getSetting<unknown>(NOTIFICATIONS_SETTING, undefined),
    );
    return this.cachedSettings;
  }

  setSettings(settings: NotificationSettings): void {
    this.storage.setSetting(NOTIFICATIONS_SETTING, settings);
    this.cachedSettings = settings;
    // Nothing held any longer once the night is no longer quiet (do not trigger the daily
    // digest synchronously here, or enabling it between 08:00 and 08:59 fires before the user
    // picks another hour).
    this.flushHeld(settings, this.now());
  }

  /** The notices the quiet hours hold now, oldest first. */
  heldNotices(): Notice[] {
    return [...this.held.values()].map((h) => h.notice);
  }

  /** Revalidates and delivers held phone notices once quiet hours are over. */
  private flushHeld(settings: NotificationSettings, now: number): void {
    if (!this.held.size || quietNow(settings, now)) return;
    const held = [...this.held.values()];
    this.held.clear();
    for (const h of held) {
      let projectId = h.projectId;
      let mutedAs = h.mutedAs;
      let notice = h.notice;
      if (h.notice.threadId) {
        const current = this.seen.get(h.notice.threadId);
        if (!current) continue;
        const latest = currentThreadNotice(h.notice, current, current.bot ? this.bots() : []);
        if (!latest) continue;
        notice = latest;
        projectId = current.projectId;
        mutedAs = current.bot ? BOTS_MUTE_KEY : current.projectId;
      }
      if (projectId && (this.quiet(projectId) || this.archived(projectId))) continue;
      if (h.notice.kind !== "digest" && !onPhone(settings, h.notice.kind)) continue;
      this.deliver(notice, mutedAs, (s) => !!s.deviceId).catch((error: unknown) =>
        console.error("Notifications :", error instanceof Error ? error.message : error),
      );
    }
  }

  /**
   * Looks at the clock: once the quiet hours end, sends what they held and still holds; at the
   * summary's time, sends it to paired devices, once a day.
   */
  tick(): void {
    const settings = this.settings();
    if (!this.held.size && !settings.digest.on) return;
    const now = this.now();
    this.flushHeld(settings, now);
    if (!settings.digest.on || quietNow(settings, now)) return;
    const { day, due } = digestDue(now, settings.timeZone, settings.digest.at, DIGEST_LATE_MINUTES);
    if (!due) return;
    if (this.storage.getSetting<string>(DIGEST_DAY_SETTING, "") === day) return;
    const phones = this.storage.listPushSubscriptions().filter((s) => !!s.deviceId);
    if (!phones.length) return;
    const threads = [...this.seen.values()];
    const perPhone = phones
      .map((sub) => ({
        sub,
        notice: digestNotice(
          threads,
          (projectId) =>
            this.quiet(projectId) || this.archived(projectId) || sub.muted.includes(projectId),
        ),
      }))
      .filter((entry): entry is { sub: PushSubscriptionRow; notice: Notice } => !!entry.notice);
    if (!perPhone.length) return;
    try {
      this.storage.setSetting(DIGEST_DAY_SETTING, day);
    } catch (error) {
      console.error("Notifications :", error instanceof Error ? error.message : error);
      return;
    }
    for (const { sub, notice } of perPhone) {
      this.deliver(notice, "", (s) => s.endpoint === sub.endpoint).catch((error: unknown) =>
        console.error("Notifications :", error instanceof Error ? error.message : error),
      );
    }
  }

  publicKey(): string {
    this.keys ??= vapidKeys(this.storage);
    return this.keys.publicKey;
  }

  /** Keeps where one browser is reached, replacing what it said before. */
  subscribe(
    sub: { endpoint: string; p256dh: string; auth: string; muted: string[] },
    deviceId: string | undefined,
    now = Date.now(),
  ): void {
    if (!knownPushService(sub.endpoint)) {
      throw new Error("Ce service de notifications push n'est pas reconnu.");
    }
    // Reject the whole change before replacing a working subscription. Silently
    // accepting a prefix could deliver notices from an excluded project.
    if (sub.muted.length > MAX_MUTED_PROJECTS)
      throw new Error(`Au maximum ${MAX_MUTED_PROJECTS} projets en sourdine par appareil.`);
    // Checked now rather than at the first notice.
    encryptPayload(Buffer.from("{}"), sub.p256dh, sub.auth);
    const all = this.storage.listPushSubscriptions();
    const known = all.find((s) => s.endpoint === sub.endpoint);
    if (!known && all.length >= MAX_SUBSCRIPTIONS) {
      throw new Error(`Déjà ${MAX_SUBSCRIPTIONS} appareils reçoivent les notifications.`);
    }
    this.storage.savePushSubscription({
      endpoint: sub.endpoint,
      p256dh: sub.p256dh,
      auth: sub.auth,
      ...(deviceId ? { deviceId } : {}),
      muted: [...new Set(sub.muted)],
      createdAt: known?.createdAt ?? now,
    });
  }

  /**
   * Forgets the browsers of the devices `whose` names: the computer's own, when its token is
   * renewed, as one who had the old token may have subscribed a browser of theirs.
   */
  forget(whose: (deviceId: string | undefined) => boolean): void {
    for (const sub of this.storage.listPushSubscriptions()) {
      if (whose(sub.deviceId)) this.storage.removePushSubscription(sub.endpoint);
    }
  }

  /** Forgets a browser, when it was this device's. */
  unsubscribe(endpoint: string, deviceId: string | undefined): void {
    const known = this.storage.listPushSubscriptions().find((s) => s.endpoint === endpoint);
    if (known && known.deviceId === deviceId) this.storage.removePushSubscription(endpoint);
  }

  /** Whether this device's browser at that address is reached. */
  subscribed(endpoint: string, deviceId: string | undefined): boolean {
    return this.storage
      .listPushSubscriptions()
      .some((s) => s.endpoint === endpoint && s.deviceId === deviceId);
  }

  /** Called with each thread as it changes: sends what it now owes. */
  threadChanged(thread: Thread): void {
    const was = this.seen.get(thread.id);
    this.seen.set(thread.id, thread);
    if (!was) return;
    // Answered, read or set right meanwhile: what the night held about it has nothing to say.
    for (const tag of settledTags([was], [thread])) {
      this.held.delete(tag);
      this.onNoticeSettled?.(tag);
    }
    // Even if `unread` was never set (background tab, coordinator, tool-only turn), restarting or
    // archiving the thread invalidates any held « Fil terminé » notice.
    if (thread.archived || thread.status !== "idle") this.held.delete(finishedTag(thread.id));
    const bots = thread.bot ? this.bots() : [];
    for (const notice of noticesFor([was], [thread], bots)) {
      if (notice.kind === "finished" && this.cancelled(thread.id)) continue;
      // A bot's switch is what silences it: the project its conversation is kept in is not.
      this.tell(notice, thread.projectId, thread.bot ? BOTS_MUTE_KEY : thread.projectId);
    }
  }

  threadRemoved(threadId: string): void {
    const was = this.seen.get(threadId);
    this.seen.delete(threadId);
    if (was) {
      for (const tag of settledTags([was], [])) {
        this.held.delete(tag);
        this.onNoticeSettled?.(tag);
      }
    }
    // Drop any held notices for a deleted thread (even if `unread` was false when held).
    for (const [tag, entry] of this.held) {
      if (entry.notice.threadId === threadId) this.held.delete(tag);
    }
  }

  /** A notice of no thread (a new version ready): sent as the user chose for its kind. */
  tellApp(notice: Notice): void {
    this.tell(notice, "");
  }

  /** Remembers how things are, so only what changes from now on is sent. */
  know(threads: Thread[]): void {
    for (const thread of threads) this.seen.set(thread.id, thread);
  }

  /**
   * Sent from wherever things change, as the user chose for its kind: computer browsers
   * (`!deviceId`) follow `onComputer`, paired devices (`!!deviceId`) follow `onPhone` and the
   * quiet hours of the night.
   */
  private tell(notice: Notice, projectId: string, mutedAs = projectId): void {
    if (projectId && (this.quiet(projectId) || this.archived(projectId))) return;
    const settings = this.settings();
    if (notice.kind !== "digest" && onComputer(settings, notice.kind)) {
      this.onComputerNotice?.(this.presentation(notice), mutedAs);
      this.deliver(notice, mutedAs, (s) => !s.deviceId).catch((error: unknown) =>
        console.error("Notifications :", error instanceof Error ? error.message : error),
      );
    }
    if (notice.kind === "digest" || onPhone(settings, notice.kind)) {
      if (notice.kind !== "digest" && quietNow(settings, this.now())) {
        this.held.delete(notice.tag);
        this.held.set(notice.tag, { notice, projectId, mutedAs });
        return;
      }
      this.deliver(notice, mutedAs, (s) => !!s.deviceId).catch((error: unknown) =>
        console.error("Notifications :", error instanceof Error ? error.message : error),
      );
    }
  }

  private presentation(notice: Notice) {
    return displayNotice(notice, this.hasPin() || !!this.settings().hideContent);
  }

  /** Sends one notice to every browser that asked, but those quiet about its project. */
  async deliver(
    notice: Notice,
    projectId: string,
    match: (sub: PushSubscriptionRow) => boolean = () => true,
  ): Promise<void> {
    const now = Date.now();
    const expired = new Set(
      this.storage
        .listDevices()
        .filter((d) => d.expiresAt !== undefined && d.expiresAt <= now)
        .map((d) => d.id),
    );
    const subs = this.storage
      .listPushSubscriptions()
      .filter(
        (s) =>
          (!s.deviceId || !expired.has(s.deviceId)) && match(s) && !s.muted.includes(projectId),
      );
    if (!subs.length) return;
    this.keys ??= vapidKeys(this.storage);
    // Resolve privacy at delivery time, including digests and held notices.
    const shown = this.presentation(notice);
    const message: PushMessage = {
      title: shown.title,
      body: shown.body.length > MAX_BODY ? `${shown.body.slice(0, MAX_BODY - 1)}…` : shown.body,
      tag: notice.tag,
      threadId: notice.threadId,
    };
    const payload = Buffer.from(JSON.stringify(message));
    await Promise.all(
      subs.map(async (sub) => {
        try {
          const res = await this.send(sub.endpoint, {
            method: "POST",
            headers: {
              "content-encoding": "aes128gcm",
              "content-type": "application/octet-stream",
              ttl: String(TTL_SECONDS),
              urgency: "high",
              // A newer notice about the same thing replaces one not delivered yet.
              topic: b64(hmac(Buffer.from("topic"), Buffer.from(notice.tag))).slice(0, 32),
              authorization: vapidAuthorization(sub.endpoint, this.keys!),
            },
            body: new Uint8Array(encryptPayload(payload, sub.p256dh, sub.auth)),
          });
          // The browser dropped it: no need to keep it.
          if (res.status === 404 || res.status === 410) {
            this.storage.removePushSubscription(sub.endpoint);
          } else if (res.status >= 400) {
            this.onError(new Error(`Service push : réponse ${res.status}.`));
          }
        } catch (error) {
          this.onError(error);
        }
      }),
    );
  }
}
