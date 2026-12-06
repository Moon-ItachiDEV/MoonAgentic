// Web Push: what is encrypted and signed, for whom, and when it is sent.
import {
  createDecipheriv,
  createECDH,
  createHmac,
  createPublicKey,
  randomBytes,
  verify,
} from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  type NotificationSettings,
  type ServerMessage,
  type Thread,
} from "@moonagentic/protocol";
import { Agents } from "../src/agents.ts";
import { Hub } from "../src/hub.ts";
import {
  dueSince,
  encryptPayload,
  knownPushService,
  MAX_PAYLOAD,
  MAX_SUBSCRIPTIONS,
  Push,
  type PushSend,
  vapidAuthorization,
  vapidKeys,
} from "../src/push.ts";
import { Store } from "../src/store.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function store() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-push-"));
  const s = new Store(path.join(dir, "state.sqlite"));
  cleanups.push(() => {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return s;
}

/** A browser's side: its keys, and how it reads what it receives. */
function browser() {
  const ecdh = createECDH("prime256v1");
  const publicKey = ecdh.generateKeys();
  const auth = randomBytes(16);
  const hmac = (key: Buffer, ...data: Buffer[]) => {
    const h = createHmac("sha256", key);
    for (const d of data) h.update(d);
    return h.digest();
  };
  return {
    p256dh: publicKey.toString("base64url"),
    auth: auth.toString("base64url"),
    /** RFC 8291, read the other way. */
    decrypt(body: Buffer): string {
      const salt = body.subarray(0, 16);
      expect(body.readUInt32BE(16)).toBe(4096);
      const idlen = body[20]!;
      const asPublic = body.subarray(21, 21 + idlen);
      const shared = ecdh.computeSecret(asPublic);
      const prkKey = hmac(auth, shared);
      const info = Buffer.concat([Buffer.from("WebPush: info\0"), publicKey, asPublic]);
      const ikm = hmac(prkKey, info, Buffer.from([1]));
      const prk = hmac(salt, ikm);
      const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0"), Buffer.from([1]));
      const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0"), Buffer.from([1]));
      const sealed = body.subarray(21 + idlen);
      const decipher = createDecipheriv("aes-128-gcm", cek.subarray(0, 16), nonce.subarray(0, 12));
      decipher.setAuthTag(sealed.subarray(sealed.length - 16));
      const plain = Buffer.concat([
        decipher.update(sealed.subarray(0, sealed.length - 16)),
        decipher.final(),
      ]);
      expect(plain[plain.length - 1]).toBe(2);
      return plain.subarray(0, -1).toString();
    },
  };
}

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc123";

/** A push service that keeps what it receives and answers with `status`. */
function service(status = 201) {
  const sent: { url: string; headers: Record<string, string>; body: Buffer }[] = [];
  let answer = status;
  const send: PushSend = async (url, init) => {
    sent.push({
      url,
      headers: init.headers as Record<string, string>,
      body: Buffer.from(init.body as Uint8Array),
    });
    return { status: answer };
  };
  return { sent, send, answer: (s: number) => void (answer = s) };
}

const thread = (over: Partial<Thread> = {}) =>
  ({
    id: "t1",
    projectId: "p1",
    title: "Refaire l'accueil",
    status: "running",
    ...over,
  }) as Thread;

describe("web push", () => {
  it("writes only to the known push services", () => {
    for (const ok of [
      ENDPOINT,
      "https://updates.push.services.mozilla.com/wpush/v2/x",
      "https://web.push.apple.com/QAbc",
      "https://wns2-par02p.notify.windows.com/w/?token=x",
    ]) {
      expect(knownPushService(ok), ok).toBe(true);
    }
    for (const bad of [
      "http://fcm.googleapis.com/fcm/send/x",
      "https://fcm.googleapis.com:8443/x",
      "https://user:pw@fcm.googleapis.com/x",
      "https://127.0.0.1/x",
      "https://localhost/x",
      "https://evil.example/fcm.googleapis.com",
      "https://fcm.googleapis.com.evil.example/x",
      "https://push.apple.com/x",
      "https://xpush.apple.com/x",
      "pas une adresse",
    ]) {
      expect(knownPushService(bad), bad).toBe(false);
    }
  });

  it("encrypts a message the browser alone can read", () => {
    const b = browser();
    const body = encryptPayload(Buffer.from('{"title":"Attend ta réponse"}'), b.p256dh, b.auth);
    expect(b.decrypt(body)).toBe('{"title":"Attend ta réponse"}');
    // Each message has its own salt and key: two of the same differ.
    expect(encryptPayload(Buffer.from("x"), b.p256dh, b.auth)).not.toEqual(
      encryptPayload(Buffer.from("x"), b.p256dh, b.auth),
    );
    expect(() => encryptPayload(Buffer.from("x"), "abc", b.auth)).toThrow(/invalides/);
  });

  it("gives what RFC 8291's own example gives", () => {
    const b = (text: string) => Buffer.from(text, "base64url");
    const body = encryptPayload(
      b("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24"),
      "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      "BTBZMqHH6r4Tts7J_aSIgg",
      {
        salt: b("DGv6ra1nlYgDCS1FRnbzlw"),
        asPrivate: b("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
      },
    );
    expect(body.toString("base64url")).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("keeps its key pair, and signs for each push service", () => {
    const s = store();
    const keys = vapidKeys(s);
    expect(vapidKeys(s).publicKey).toBe(keys.publicKey);
    expect(Buffer.from(keys.publicKey, "base64url")).toHaveLength(65);
    const now = Date.UTC(2026, 10, 23);
    const header = vapidAuthorization(ENDPOINT, keys, now);
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
    expect(k).toBe(keys.publicKey);
    const [h, c, sig] = jwt!.split(".");
    expect(JSON.parse(Buffer.from(c!, "base64url").toString())).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: now / 1000 + 12 * 3600,
      sub: "https://github.com/Moon-ItachiDEV/MoonAgentic",
    });
    const raw = Buffer.from(keys.publicKey, "base64url");
    const publicKey = createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: raw.subarray(1, 33).toString("base64url"),
        y: raw.subarray(33).toString("base64url"),
      },
      format: "jwk",
    });
    const signed = verify(
      "sha256",
      Buffer.from(`${h}.${c}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(sig!, "base64url"),
    );
    expect(signed).toBe(true);
  });

  it("sends a thread's notice to each browser, but those quiet about its project", async () => {
    const s = store();
    const svc = service();
    const push = new Push(s, { send: svc.send });
    const phone = browser();
    const tablet = browser();
    push.subscribe({ endpoint: ENDPOINT, ...phone, muted: [] }, "telephone");
    push.subscribe(
      { endpoint: "https://web.push.apple.com/tablette", ...tablet, muted: ["p1"] },
      "tablette",
    );
    push.know([thread()]);
    push.threadChanged(thread({ summary: "rien de neuf" }));
    expect(svc.sent).toEqual([]);
    push.threadChanged(thread({ status: "waiting" }));
    await expect.poll(() => svc.sent.length).toBe(1);
    const [sent] = svc.sent;
    expect(sent!.url).toBe(ENDPOINT);
    expect(sent!.headers).toMatchObject({
      "content-encoding": "aes128gcm",
      ttl: "86400",
      urgency: "high",
    });
    expect(sent!.headers.authorization).toMatch(/^vapid t=/);
    expect(sent!.headers.topic).toMatch(/^[\w-]{1,32}$/);
    expect(JSON.parse(phone.decrypt(sent!.body))).toEqual({
      title: "Attend ta réponse",
      body: "Refaire l'accueil",
      tag: "t1:waiting",
      threadId: "t1",
    });
    // A thread seen for the first time owes nothing.
    push.threadChanged(thread({ id: "t2", status: "waiting" }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(svc.sent).toHaveLength(1);
  });

  it.each<[string, unknown]>([
    ["a text", "corrupted"],
    ["an empty record", {}],
    ["keys that are not a curve's", { x: "AAAA", y: "AAAA", d: "AAAA" }],
  ])("makes a new key pair when the saved one is %s, and still sends", async (_, saved) => {
    const s = store();
    const svc = service();
    const push = new Push(s, { send: svc.send });
    push.subscribe({ endpoint: ENDPOINT, ...browser(), muted: [] }, "telephone");
    s.setSetting("push.vapid", saved);
    const escaped: unknown[] = [];
    const note = (error: unknown) => escaped.push(error);
    process.on("unhandledRejection", note);
    try {
      push.know([thread()]);
      push.threadChanged(thread({ status: "waiting" }));
      await expect.poll(() => svc.sent.length).toBe(1);
    } finally {
      await new Promise((resolve) => setTimeout(resolve, 20));
      process.off("unhandledRejection", note);
    }
    expect(escaped).toEqual([]);
    expect(svc.sent[0]!.headers.authorization).toMatch(/^vapid t=/);
    expect(s.getSetting<{ d?: unknown }>("push.vapid", {}).d).toEqual(expect.any(String));
  });

  it("says nothing of a locked project's threads", async () => {
    const s = store();
    const svc = service();
    let locked = true;
    const push = new Push(s, {
      send: svc.send,
      quiet: (projectId) => locked && projectId === "p1",
    });
    push.subscribe({ endpoint: ENDPOINT, ...browser(), muted: [] }, undefined);
    push.know([thread()]);
    push.threadChanged(thread({ status: "waiting" }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(svc.sent).toEqual([]);
    // Opened again, its next news is sent, and not the one missed meanwhile.
    locked = false;
    push.threadChanged(thread({ status: "waiting", summary: "toujours" }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(svc.sent).toEqual([]);
    push.threadChanged(thread({ status: "idle" }));
    push.threadChanged(thread({ status: "waiting" }));
    await expect.poll(() => svc.sent.length).toBe(1);
  });

  it("keeps a message within one record, a long title cut", async () => {
    const b = browser();
    expect(() => encryptPayload(Buffer.alloc(MAX_PAYLOAD), b.p256dh, b.auth)).not.toThrow();
    expect(encryptPayload(Buffer.alloc(MAX_PAYLOAD), b.p256dh, b.auth)).toHaveLength(4096);
    expect(() => encryptPayload(Buffer.alloc(MAX_PAYLOAD + 1), b.p256dh, b.auth)).toThrow(/long/);
    const s = store();
    const svc = service();
    const push = new Push(s, { send: svc.send });
    push.subscribe({ endpoint: ENDPOINT, ...b, muted: [] }, undefined);
    await push.deliver(
      { tag: "t:waiting", threadId: "t", title: "a", body: "é".repeat(5000), kind: "waiting" },
      "p",
    );
    const sent = JSON.parse(b.decrypt(svc.sent[0]!.body)) as { body: string };
    expect(sent.body).toHaveLength(200);
    expect(sent.body.endsWith("…")).toBe(true);
  });

  it("forgets the computer's browsers when asked, and leaves the devices'", () => {
    const s = store();
    const push = new Push(s, { send: service().send });
    const b = browser();
    push.subscribe({ endpoint: ENDPOINT, ...b, muted: [] }, undefined);
    push.subscribe({ endpoint: `${ENDPOINT}-tel`, ...b, muted: [] }, "telephone");
    push.forget((deviceId) => deviceId === undefined);
    expect(s.listPushSubscriptions().map((r) => r.endpoint)).toEqual([`${ENDPOINT}-tel`]);
  });

  it("forgets a browser the push service says is gone", async () => {
    const s = store();
    const svc = service(410);
    const push = new Push(s, { send: svc.send });
    push.subscribe({ endpoint: ENDPOINT, ...browser(), muted: [] }, undefined);
    await push.deliver(
      { tag: "t:waiting", threadId: "t", title: "a", body: "b", kind: "waiting" },
      "p",
    );
    expect(s.listPushSubscriptions()).toEqual([]);
  });

  it("refuses an unknown service, bad keys, too many browsers; forgets only its own", () => {
    const s = store();
    const push = new Push(s, { send: service().send });
    const b = browser();
    expect(() =>
      push.subscribe({ endpoint: "https://127.0.0.1/x", ...b, muted: [] }, undefined),
    ).toThrow(/pas reconnu/);
    expect(() =>
      push.subscribe({ endpoint: ENDPOINT, p256dh: "x", auth: b.auth, muted: [] }, undefined),
    ).toThrow(/invalides/);
    for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) {
      push.subscribe({ endpoint: `${ENDPOINT}${i}`, ...b, muted: [] }, `d${i}`);
    }
    expect(() => push.subscribe({ endpoint: `${ENDPOINT}x`, ...b, muted: [] }, undefined)).toThrow(
      /Déjà/,
    );
    // Said again by the same browser: replaced, not added.
    push.subscribe({ endpoint: `${ENDPOINT}0`, ...b, muted: ["p1"] }, "d0");
    expect(s.listPushSubscriptions()).toHaveLength(MAX_SUBSCRIPTIONS);
    expect(push.subscribed(`${ENDPOINT}0`, "d0")).toBe(true);
    expect(push.subscribed(`${ENDPOINT}0`, "d1")).toBe(false);
    push.unsubscribe(`${ENDPOINT}0`, "d1");
    expect(push.subscribed(`${ENDPOINT}0`, "d0")).toBe(true);
    push.unsubscribe(`${ENDPOINT}0`, "d0");
    expect(push.subscribed(`${ENDPOINT}0`, "d0")).toBe(false);
  });

  it("forgets a revoked device's browsers", () => {
    const s = store();
    const push = new Push(s, { send: service().send });
    const b = browser();
    s.addDevice({ id: "d1", name: "Téléphone", tokenHash: "h", createdAt: 1, lastSeen: 1 });
    push.subscribe({ endpoint: ENDPOINT, ...b, muted: [] }, "d1");
    push.subscribe({ endpoint: `${ENDPOINT}-pc`, ...b, muted: [] }, undefined);
    expect(s.removeDevice("d1")).toBe(true);
    expect(s.listPushSubscriptions().map((r) => r.endpoint)).toEqual([`${ENDPOINT}-pc`]);
  });

  it("is sent by the hub when a thread starts waiting for an answer", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-push-hub-"));
    mkdirSync(path.join(dir, ".home"));
    const s = new Store(path.join(dir, "state.sqlite"));
    const svc = service();
    const hub = new Hub(s, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
      pushSend: svc.send,
    });
    cleanups.push(async () => {
      await hub.close();
      s.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const replies: ServerMessage[] = [];
    const phone = { send: (m: ServerMessage) => void replies.push(m), deviceId: "telephone" };
    const b = browser();
    await hub.handle(phone, { type: "push.state", requestId: "r1" });
    expect(replies.at(-1)).toMatchObject({ type: "pushState", subscribed: false });
    await hub.handle(phone, {
      type: "push.subscribe",
      requestId: "r2",
      endpoint: ENDPOINT,
      ...b,
      muted: [],
    });
    await hub.handle(phone, { type: "push.state", requestId: "r3", endpoint: ENDPOINT });
    expect(replies.at(-1)).toMatchObject({ type: "pushState", subscribed: true });
    // The computer does not see the phone's browser as its own.
    const computer = { send: (m: ServerMessage) => void replies.push(m) };
    await hub.handle(computer, { type: "push.state", requestId: "r4", endpoint: ENDPOINT });
    expect(replies.at(-1)).toMatchObject({ type: "pushState", subscribed: false });

    const threadId = hub.createThread({
      projectId: hub.createProject("demo", dir),
      agentId: "demo",
      permissionMode: "full",
      text: "/choix",
    });
    await expect.poll(() => svc.sent.length, { timeout: 10_000 }).toBe(1);
    expect(JSON.parse(b.decrypt(svc.sent[0]!.body))).toMatchObject({
      title: "Attend ta réponse",
      threadId,
    });
  });
  it("tells no error at a restart about a thread the stop cut short", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-push-restart-"));
    mkdirSync(path.join(dir, ".home"));
    const s = new Store(path.join(dir, "state.sqlite"));
    const options = {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
    };
    const first = new Hub(s, new Agents({ demo: true }), options);
    const projectId = first.createProject("demo", dir);
    const threadId = first.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "bonjour",
    });
    await first.close();
    // The server stopped while the agent was at work.
    s.updateThread(threadId, { status: "running" });
    const svc = service();
    const hub = new Hub(s, new Agents({ demo: true }), { ...options, pushSend: svc.send });
    cleanups.push(async () => {
      await hub.close();
      s.close();
      rmSync(dir, { recursive: true, force: true });
    });
    expect(s.getThread(threadId)!.status).toBe("error");
    const b = browser();
    const phone = { send: () => undefined, deviceId: "telephone" };
    await hub.handle(phone, {
      type: "push.subscribe",
      requestId: "r",
      endpoint: ENDPOINT,
      ...b,
      muted: [],
    });
    await hub.handle(phone, { type: "thread.rename", threadId, title: "Veille du matin" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(svc.sent).toEqual([]);
  });

  describe("as the user chose in Réglages › Notifications", () => {
    const settings = (over: Partial<NotificationSettings>): NotificationSettings => ({
      ...DEFAULT_NOTIFICATION_SETTINGS,
      timeZone: "Europe/Paris",
      ...over,
    });
    /** A push with a clock the test moves, and one phone. */
    function setup(start: number) {
      const s = store();
      const svc = service();
      let now = start;
      const push = new Push(s, { send: svc.send, now: () => now, tickMs: 0 });
      const phone = browser();
      push.subscribe({ endpoint: ENDPOINT, ...phone, muted: [] }, "telephone");
      const titles = () =>
        svc.sent.map((m) => (JSON.parse(phone.decrypt(m.body)) as { title: string }).title);
      return { s, svc, push, titles, at: (t: number) => void (now = t) };
    }
    const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
    // 2026-12-02 at 14:00 and 23:30 in Paris, then 08:05 the next morning.
    const DAY = Date.UTC(2026, 11, 2, 13, 0);
    const NIGHT = Date.UTC(2026, 11, 2, 22, 30);
    const MORNING = Date.UTC(2026, 11, 3, 7, 5);

    it("sends to the phone only the kinds that go there", async () => {
      const { push, titles } = setup(DAY);
      push.setSettings(
        settings({ channels: { ...DEFAULT_NOTIFICATION_SETTINGS.channels, waiting: "computer" } }),
      );
      push.know([thread(), thread({ id: "t2" }), thread({ id: "t3" })]);
      push.threadChanged(thread({ status: "waiting" }));
      push.threadChanged(thread({ id: "t2", status: "error" }));
      // Ended well: in the app only, by default.
      push.threadChanged(thread({ id: "t3", status: "idle" }));
      await settle();
      expect(titles()).toEqual(["Fil en échec"]);
    });

    it("holds the night's notices, drops those answered meanwhile, and sends the rest in the morning", async () => {
      const { push, titles, at } = setup(NIGHT);
      push.setSettings(settings({ quiet: { on: true, from: "22:00", to: "08:00" } }));
      push.know([thread(), thread({ id: "t2" })]);
      push.threadChanged(thread({ status: "waiting" }));
      push.threadChanged(thread({ id: "t2", status: "waiting" }));
      push.threadChanged(thread({ id: "t2", status: "running" }));
      await settle();
      expect(titles()).toEqual([]);
      expect(push.heldNotices().map((n) => n.tag)).toEqual(["t1:waiting"]);
      push.tick();
      await settle();
      expect(titles()).toEqual([]);
      at(MORNING);
      push.tick();
      await settle();
      expect(titles()).toEqual(["Attend ta réponse"]);
      expect(push.heldNotices()).toEqual([]);
    });

    it("sends what was held at once when the quiet hours are turned off", async () => {
      const { push, titles } = setup(NIGHT);
      push.setSettings(settings({ quiet: { on: true, from: "22:00", to: "08:00" } }));
      push.know([thread()]);
      push.threadChanged(thread({ status: "waiting" }));
      push.setSettings(settings({ quiet: { on: false, from: "22:00", to: "08:00" } }));
      await settle();
      expect(titles()).toEqual(["Attend ta réponse"]);
    });

    it("sends the summary of the day once, at its time or within the hour after", async () => {
      const { s, push, svc, at } = setup(Date.UTC(2026, 11, 3, 6, 30));
      push.setSettings(settings({ digest: { on: true, at: "08:00" } }));
      push.know([thread({ status: "waiting" }), thread({ id: "t2", status: "error" })]);
      push.tick();
      await settle();
      expect(svc.sent).toEqual([]);
      at(MORNING);
      push.tick();
      push.tick();
      await settle();
      expect(svc.sent).toHaveLength(1);
      expect(s.getSetting("notifications.digestDay", "")).toBe("2026-12-03");
      expect(dueSince("08:59", "08:00", 60)).toBe(true);
      expect(dueSince("09:00", "08:00", 60)).toBe(false);
      expect(dueSince("07:59", "08:00", 60)).toBe(false);
    });

    it("keeps the choice for every device, and says it to each", async () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-push-settings-"));
      mkdirSync(path.join(dir, ".home"));
      const s = new Store(path.join(dir, "state.sqlite"));
      const hub = new Hub(s, new Agents({ demo: true }), {
        worktreesDir: path.join(dir, ".worktrees"),
        homeDir: path.join(dir, ".home"),
      });
      cleanups.push(async () => {
        await hub.close();
        s.close();
        rmSync(dir, { recursive: true, force: true });
      });
      const said: ServerMessage[] = [];
      const client = { send: (m: ServerMessage) => void said.push(m) };
      hub.connect(client);
      const chosen = settings({ digest: { on: true, at: "07:00" } });
      await hub.handle(client, { type: "notifications.set", settings: chosen });
      expect(said.at(-1)).toEqual({ type: "notifications", settings: chosen });
      expect(hub.snapshot().notifications).toEqual(chosen);
    });

    it("routes computer push subscriptions by onComputer and paired phones by onPhone", async () => {
      const s = store();
      const svc = service();
      const push = new Push(s, { send: svc.send, now: () => DAY, tickMs: 0 });
      const computer = browser();
      const phone = browser();
      const computerUrl = "https://fcm.googleapis.com/fcm/send/computer-1";
      push.subscribe({ endpoint: computerUrl, ...computer, muted: [] }, undefined);
      push.subscribe({ endpoint: ENDPOINT, ...phone, muted: [] }, "telephone");
      push.setSettings(
        settings({
          channels: {
            ...DEFAULT_NOTIFICATION_SETTINGS.channels,
            waiting: "computer",
            failed: "phone",
          },
        }),
      );
      push.know([thread(), thread({ id: "t2" })]);
      push.threadChanged(thread({ status: "waiting" }));
      push.threadChanged(thread({ id: "t2", status: "error" }));
      await settle();
      const toComputer = svc.sent
        .filter((m) => m.url === computerUrl)
        .map((m) => (JSON.parse(computer.decrypt(m.body)) as { title: string }).title);
      const toPhone = svc.sent
        .filter((m) => m.url === ENDPOINT)
        .map((m) => (JSON.parse(phone.decrypt(m.body)) as { title: string }).title);
      expect(toComputer).toEqual(["Attend ta réponse"]);
      expect(toPhone).toEqual(["Fil en échec"]);
    });

    it("drops quiet-hours held notices when the thread moved to a locked project before morning", async () => {
      const s = store();
      const svc = service();
      let now = NIGHT;
      const locked = new Set<string>();
      const push = new Push(s, {
        send: svc.send,
        now: () => now,
        tickMs: 0,
        quiet: (projectId) => locked.has(projectId),
      });
      const phone = browser();
      push.subscribe({ endpoint: ENDPOINT, ...phone, muted: [] }, "telephone");
      push.setSettings(
        settings({
          channels: { ...DEFAULT_NOTIFICATION_SETTINGS.channels, finished: "phone" },
          quiet: { on: true, from: "22:00", to: "08:00" },
        }),
      );
      push.know([thread({ id: "t1", projectId: "disc", status: "running" })]);
      push.threadChanged(thread({ id: "t1", projectId: "disc", status: "idle" }));
      expect(push.heldNotices()).toHaveLength(1);
      // Moved into secret project p2, then p2 is locked before morning.
      push.threadChanged(thread({ id: "t1", projectId: "p2", status: "idle" }));
      locked.add("p2");
      // Also a thread whose finished notice was held with unread=false, then deleted before morning.
      push.know([thread({ id: "t2", projectId: "disc", status: "running" })]);
      push.threadChanged(thread({ id: "t2", projectId: "disc", status: "idle" }));
      push.threadRemoved("t2");
      expect(push.heldNotices().map((n) => n.threadId)).toEqual(["t1"]);
      now = MORNING;
      push.tick();
      await settle();
      expect(svc.sent).toEqual([]);
    });

    it("respects archived/muted projects, quiet hours, DST spring-forward, and avoids premature digest burn", async () => {
      const s = store();
      const svc = service();
      let now = MORNING; // 08:05 Paris
      const archived = new Set(["arch"]);
      const push = new Push(s, {
        send: svc.send,
        now: () => now,
        tickMs: 0,
        archived: (p) => archived.has(p),
      });
      const phone = browser();
      push.subscribe({ endpoint: ENDPOINT, ...phone, muted: ["muted-p"] }, "telephone");
      push.know([
        thread({ id: "t-arch", projectId: "arch", status: "waiting" }),
        thread({ id: "t-muted", projectId: "muted-p", status: "waiting" }),
        thread({ id: "t-rev", projectId: "p1", parentId: "parent", status: "error" }),
      ]);
      // Enabling digest during 08:00–08:59 does not fire synchronously or burn the day.
      push.setSettings(settings({ digest: { on: true, at: "08:00" } }));
      await settle();
      expect(svc.sent).toEqual([]);
      expect(s.getSetting("notifications.digestDay", "")).toBe("");
      // Only archived, muted, and reviewer threads exist -> nothing sent and day not burned.
      push.tick();
      await settle();
      expect(svc.sent).toEqual([]);
      expect(s.getSetting("notifications.digestDay", "")).toBe("");
      // Quiet hours suppress the digest too.
      push.know([thread({ id: "t-real", projectId: "p1", status: "waiting" })]);
      push.setSettings(
        settings({
          quiet: { on: true, from: "22:00", to: "09:00" },
          digest: { on: true, at: "08:00" },
        }),
      );
      push.tick();
      await settle();
      expect(svc.sent).toEqual([]);
      // DST spring-forward in Europe/Paris: 2026-03-29 01:59 CET -> 03:00 CEST (02:00 skipped).
      now = Date.UTC(2026, 2, 29, 1, 5); // 03:05 CEST
      push.setSettings(
        settings({
          quiet: { on: false, from: "22:00", to: "08:00" },
          digest: { on: true, at: "02:00" },
        }),
      );
      push.tick();
      await settle();
      expect(svc.sent).toHaveLength(1);
      expect(s.getSetting("notifications.digestDay", "")).toBe("2026-03-29");
    });

    it("suppresses « Fil terminé » for cancelled turns", async () => {
      const s = store();
      const svc = service();
      const cancelled = new Set(["t1"]);
      const push = new Push(s, {
        send: svc.send,
        now: () => DAY,
        tickMs: 0,
        cancelled: (id) => cancelled.has(id),
      });
      const phone = browser();
      push.subscribe({ endpoint: ENDPOINT, ...phone, muted: [] }, "telephone");
      push.setSettings(
        settings({ channels: { ...DEFAULT_NOTIFICATION_SETTINGS.channels, finished: "phone" } }),
      );
      push.know([thread({ id: "t1", status: "running" })]);
      push.threadChanged(thread({ id: "t1", status: "idle" }));
      await settle();
      expect(svc.sent).toEqual([]);
    });

    it("relays computer-targeted notices and settled tags to the desktop shell", () => {
      const s = store();
      const shown: { tag: string; mutedAs: string }[] = [];
      const closed: string[] = [];
      const push = new Push(s, {
        send: service().send,
        now: () => DAY,
        tickMs: 0,
        onComputerNotice: (notice, mutedAs) => shown.push({ tag: notice.tag, mutedAs }),
        onNoticeSettled: (tag) => closed.push(tag),
      });
      push.setSettings(
        settings({ channels: { ...DEFAULT_NOTIFICATION_SETTINGS.channels, waiting: "computer" } }),
      );
      push.know([thread({ id: "t1", projectId: "p1", status: "running" })]);
      push.threadChanged(thread({ id: "t1", projectId: "p1", status: "waiting" }));
      expect(shown).toEqual([{ tag: "t1:waiting", mutedAs: "p1" }]);
      push.threadChanged(thread({ id: "t1", projectId: "p1", status: "running" }));
      expect(closed).toContain("t1:waiting");
    });
  });
});
