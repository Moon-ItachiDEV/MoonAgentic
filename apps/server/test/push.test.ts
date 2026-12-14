// Web Push: encryption, VAPID signing, delivery, hub integration, and notification settings.
import * as crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  type NotificationSettings,
  type Thread,
} from "@moonagentic/protocol";
import { ClientMessage } from "@moonagentic/protocol/schemas";
import { Agents } from "../src/agents.ts";
import { Hub } from "../src/hub.ts";
import * as P from "../src/push.ts";
import { Store } from "../src/store.ts";
import { createHubEnv, TestClient, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc123";
const settle = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b);
const has = (a: unknown, b: object) => expect(a).toMatchObject(b);
const store = () => {
  const s = new Store(":memory:");
  cleanup.first(() => s.close());
  return s;
};
const thread = (over: Partial<Thread> = {}) =>
  ({ id: "t1", projectId: "p1", title: "Refaire l'accueil", status: "running", ...over }) as Thread;

function browser() {
  const ecdh = crypto.createECDH("prime256v1");
  const pub = ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  const hmac = (key: Buffer, ...data: Buffer[]) => {
    const h = crypto.createHmac("sha256", key);
    for (const d of data) h.update(d);
    return h.digest();
  };
  return {
    p256dh: pub.toString("base64url"),
    auth: auth.toString("base64url"),
    decrypt(body: Buffer): string {
      const salt = body.subarray(0, 16);
      eq(body.readUInt32BE(16), 4096);
      const idlen = body[20]!;
      const asPub = body.subarray(21, 21 + idlen);
      const info = Buffer.concat([Buffer.from("WebPush: info\0"), pub, asPub]);
      const ikm = hmac(hmac(auth, ecdh.computeSecret(asPub)), info, Buffer.from([1]));
      const prk = hmac(salt, ikm);
      const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0"), Buffer.from([1]));
      const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0"), Buffer.from([1]));
      const sealed = body.subarray(21 + idlen);
      const dec = crypto.createDecipheriv(
        "aes-128-gcm",
        cek.subarray(0, 16),
        nonce.subarray(0, 12),
      );
      dec.setAuthTag(sealed.subarray(sealed.length - 16));
      const plain = Buffer.concat([
        dec.update(sealed.subarray(0, sealed.length - 16)),
        dec.final(),
      ]);
      eq(plain[plain.length - 1], 2);
      return plain.subarray(0, -1).toString();
    },
  };
}

function service(status = 201) {
  const sent: { url: string; headers: Record<string, string>; body: Buffer }[] = [];
  const send: P.PushSend = async (url, init) => {
    sent.push({
      url,
      headers: init.headers as Record<string, string>,
      body: Buffer.from(init.body as Uint8Array),
    });
    return { status };
  };
  return { sent, send };
}

describe("web push crypto, endpoints, and subscriptions", () => {
  it("validates push hosts, encrypts RFC 8291 payloads, and signs VAPID JWTs", () => {
    const good = [
      ENDPOINT,
      "https://updates.push.services.mozilla.com/wpush/v2/x",
      "https://web.push.apple.com/QAbc",
      "https://wns2-par02p.notify.windows.com/w/?token=x",
    ];
    for (const ok of good) expect(P.knownPushService(ok), ok).toBe(true);
    const bads = [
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
    ];
    for (const bad of bads) expect(P.knownPushService(bad), bad).toBe(false);
    const b = browser();
    const enc = P.encryptPayload(Buffer.from('{"title":"Attend ta réponse"}'), b.p256dh, b.auth);
    eq(b.decrypt(enc), '{"title":"Attend ta réponse"}');
    const e1 = P.encryptPayload(Buffer.from("x"), b.p256dh, b.auth);
    expect(e1).not.toEqual(P.encryptPayload(Buffer.from("x"), b.p256dh, b.auth));
    expect(() => P.encryptPayload(Buffer.from("x"), "abc", b.auth)).toThrow(/invalides/);
    expect(P.encryptPayload(Buffer.alloc(P.MAX_PAYLOAD), b.p256dh, b.auth)).toHaveLength(4096);
    expect(() => P.encryptPayload(Buffer.alloc(P.MAX_PAYLOAD + 1), b.p256dh, b.auth)).toThrow(
      /long/,
    );
    const b64 = (t: string) => Buffer.from(t, "base64url");
    const rfc = P.encryptPayload(
      b64("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24"),
      "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      "BTBZMqHH6r4Tts7J_aSIgg",
      {
        salt: b64("DGv6ra1nlYgDCS1FRnbzlw"),
        asPrivate: b64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
      },
    );
    eq(
      rfc.toString("base64url"),
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
    const s = store();
    const keys = P.vapidKeys(s);
    eq(P.vapidKeys(s).publicKey, keys.publicKey);
    const raw = Buffer.from(keys.publicKey, "base64url");
    expect(raw).toHaveLength(65);
    const now = Date.UTC(2026, 10, 23);
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(P.vapidAuthorization(ENDPOINT, keys, now))!;
    eq(k, keys.publicKey);
    const [h, c, sig] = jwt!.split(".");
    eq(JSON.parse(b64(c!).toString()), {
      aud: "https://fcm.googleapis.com",
      exp: now / 1000 + 12 * 3600,
      sub: "https://github.com/Moon-ItachiDEV/MoonAgentic",
    });
    const jwk = {
      kty: "EC",
      crv: "P-256",
      x: raw.subarray(1, 33).toString("base64url"),
      y: raw.subarray(33).toString("base64url"),
    };
    const pubKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
    eq(
      crypto.verify(
        "sha256",
        Buffer.from(`${h}.${c}`),
        { key: pubKey, dsaEncoding: "ieee-p1363" },
        b64(sig!),
      ),
      true,
    );
  });

  it("delivers encrypted notices, skips muted/locked/first-seen, truncates body, and recovers corrupt VAPID", async () => {
    const svc = service();
    const push = new P.Push(store(), { send: svc.send });
    const phone = browser();
    push.subscribe({ endpoint: ENDPOINT, ...phone, muted: [] }, "telephone");
    push.subscribe(
      { endpoint: "https://web.push.apple.com/tab", ...browser(), muted: ["p1"] },
      "tab",
    );
    push.know([thread()]);
    push.threadChanged(thread({ summary: "rien de neuf" }));
    eq(svc.sent, []);
    push.threadChanged(thread({ status: "waiting" }));
    await expect.poll(() => svc.sent.length).toBe(1);
    eq(svc.sent[0]!.url, ENDPOINT);
    has(svc.sent[0]!.headers, { "content-encoding": "aes128gcm", ttl: "86400", urgency: "high" });
    expect(svc.sent[0]!.headers.authorization).toMatch(/^vapid t=/);
    expect(svc.sent[0]!.headers.topic).toMatch(/^[\w-]{1,32}$/);
    const dec0 = JSON.parse(phone.decrypt(svc.sent[0]!.body));
    eq(dec0, {
      title: "Attend ta réponse",
      body: "Refaire l'accueil",
      tag: "t1:waiting",
      threadId: "t1",
    });
    push.threadChanged(thread({ id: "t2", status: "waiting" }));
    await settle();
    expect(svc.sent).toHaveLength(1);
    await push.deliver(
      { tag: "t:waiting", threadId: "t", title: "a", body: "é".repeat(5000), kind: "waiting" },
      "p",
    );
    const longBody = (JSON.parse(phone.decrypt(svc.sent[1]!.body)) as { body: string }).body;
    eq([longBody.length, longBody.endsWith("…")], [200, true]);
    const lSvc = service();
    let locked = true;
    const lPush = new P.Push(store(), { send: lSvc.send, quiet: (id) => locked && id === "p1" });
    lPush.subscribe({ endpoint: ENDPOINT, ...browser(), muted: [] }, undefined);
    lPush.know([thread()]);
    lPush.threadChanged(thread({ status: "waiting" }));
    await settle();
    eq(lSvc.sent, []);
    locked = false;
    lPush.threadChanged(thread({ status: "waiting", summary: "toujours" }));
    await settle();
    eq(lSvc.sent, []);
    lPush.threadChanged(thread({ status: "idle" }));
    lPush.threadChanged(thread({ status: "waiting" }));
    await expect.poll(() => lSvc.sent.length).toBe(1);
    for (const saved of ["corrupted", {}, { x: "AAAA", y: "AAAA", d: "AAAA" }]) {
      const s = store();
      const vSvc = service();
      const vPush = new P.Push(s, { send: vSvc.send });
      vPush.subscribe({ endpoint: ENDPOINT, ...browser(), muted: [] }, "telephone");
      s.setSetting("push.vapid", saved);
      const escaped: unknown[] = [];
      const note = (e: unknown) => escaped.push(e);
      process.on("unhandledRejection", note);
      try {
        vPush.know([thread()]);
        vPush.threadChanged(thread({ status: "waiting" }));
        await expect.poll(() => vSvc.sent.length).toBe(1);
      } finally {
        await settle(20);
        process.off("unhandledRejection", note);
      }
      eq(escaped, []);
      expect(vSvc.sent[0]!.headers.authorization).toMatch(/^vapid t=/);
      eq(s.getSetting<{ d?: unknown }>("push.vapid", {}).d, expect.any(String));
    }
  });

  it("enforces subscription limits/ownership, drops 410s, forgets devices, and integrates with Hub", async () => {
    const s = store();
    const b = browser();
    const push = new P.Push(s, { send: service().send });
    const sub = (endpoint: string, dev?: string, extra = {}) =>
      push.subscribe({ endpoint, ...b, muted: [], ...extra }, dev);
    expect(() => sub("https://127.0.0.1/x")).toThrow(/pas reconnu/);
    expect(() => sub(ENDPOINT, undefined, { p256dh: "x" })).toThrow(/invalides/);
    for (let i = 0; i < P.MAX_SUBSCRIPTIONS; i++) sub(`${ENDPOINT}${i}`, `d${i}`);
    expect(() => sub(`${ENDPOINT}x`)).toThrow(/Déjà/);
    sub(`${ENDPOINT}0`, "d0", { muted: ["p1"] });
    expect(s.listPushSubscriptions()).toHaveLength(P.MAX_SUBSCRIPTIONS);
    eq(
      [push.subscribed(`${ENDPOINT}0`, "d0"), push.subscribed(`${ENDPOINT}0`, "d1")],
      [true, false],
    );
    push.unsubscribe(`${ENDPOINT}0`, "d1");
    eq(push.subscribed(`${ENDPOINT}0`, "d0"), true);
    push.unsubscribe(`${ENDPOINT}0`, "d0");
    eq(push.subscribed(`${ENDPOINT}0`, "d0"), false);
    const s2 = store();
    const p2 = new P.Push(s2, { send: service(410).send });
    s2.addDevice({ id: "d1", name: "Tel", tokenHash: "h", createdAt: 1, lastSeen: 1 });
    p2.subscribe({ endpoint: ENDPOINT, ...b, muted: [] }, undefined);
    p2.subscribe({ endpoint: `${ENDPOINT}-tel`, ...b, muted: [] }, "d1");
    p2.forget((id) => id === undefined);
    eq(
      s2.listPushSubscriptions().map((r) => r.endpoint),
      [`${ENDPOINT}-tel`],
    );
    eq([s2.removeDevice("d1"), s2.listPushSubscriptions()], [true, []]);
    p2.subscribe({ endpoint: ENDPOINT, ...b, muted: [] }, undefined);
    await p2.deliver(
      { tag: "t:waiting", threadId: "t", title: "a", body: "b", kind: "waiting" },
      "p",
    );
    eq(s2.listPushSubscriptions(), []);
    const svc = service();
    const env = createHubEnv({
      cleanup,
      prefix: "moonagentic-push-hub-",
      hubOptions: { pushSend: svc.send },
    });
    const { dir, homeDir, store: hs, hub, client, projectId } = env;
    const phone = new TestClient("telephone");
    const computer = new TestClient();
    await hub.handle(phone, { type: "push.state", requestId: "r1" });
    has(phone.messages.at(-1)!, { type: "pushState", subscribed: false });
    await hub.handle(phone, {
      type: "push.subscribe",
      requestId: "r2",
      endpoint: ENDPOINT,
      ...b,
      muted: [],
    });
    await hub.handle(phone, { type: "push.state", requestId: "r3", endpoint: ENDPOINT });
    has(phone.messages.at(-1)!, { type: "pushState", subscribed: true });
    await hub.handle(computer, { type: "push.state", requestId: "r4", endpoint: ENDPOINT });
    has(computer.messages.at(-1)!, { type: "pushState", subscribed: false });
    const tid = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "/choix",
    });
    await expect.poll(() => svc.sent.length, { timeout: 10_000 }).toBe(1);
    has(JSON.parse(b.decrypt(svc.sent[0]!.body)), { title: "Attend ta réponse", threadId: tid });
    const chosen: NotificationSettings = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      timeZone: "Europe/Paris",
      digest: { on: true, at: "07:00" },
    };
    await hub.handle(client, { type: "notifications.set", settings: chosen });
    eq(client.messages.at(-1), { type: "notifications", settings: chosen });
    const changeId = "0123456789abcdef0123456789abcdef";
    await hub.handle(client, { type: "notifications.set", settings: chosen, changeId });
    eq(client.messages.at(-1), { type: "notifications", settings: chosen, changeId });
    eq(hub.snapshot().notifications, chosen);
    await hub.close();
    hs.updateThread(tid, { status: "running" });
    const svc2 = service();
    const hub2 = new Hub(hs, new Agents({ demo: true }), {
      worktreesDir: `${dir}/.worktrees`,
      homeDir,
      prWatchMs: 0,
      pushSend: svc2.send,
    });
    cleanup.first(() => hub2.close());
    eq(hs.getThread(tid)!.status, "error");
    await hub2.handle(phone, { type: "thread.rename", threadId: tid, title: "Veille" });
    await settle(50);
    eq(svc2.sent, []);
  });
});

describe("Réglages › Notifications", () => {
  const cfg = (over: Partial<NotificationSettings>): NotificationSettings => ({
    ...DEFAULT_NOTIFICATION_SETTINGS,
    timeZone: "Europe/Paris",
    ...over,
  });
  const ch = (over: Partial<NotificationSettings["channels"]>) => ({
    ...DEFAULT_NOTIFICATION_SETTINGS.channels,
    ...over,
  });
  function setup(
    start: number,
    opts: Partial<ConstructorParameters<typeof P.Push>[1]> = {},
    muted: string[] = [],
  ) {
    const s = store();
    const svc = service();
    let now = start;
    const push = new P.Push(s, { send: svc.send, now: () => now, tickMs: 0, ...opts });
    const phone = browser();
    push.subscribe({ endpoint: ENDPOINT, ...phone, muted }, "telephone");
    const titles = () =>
      svc.sent.map((m) => (JSON.parse(phone.decrypt(m.body)) as { title: string }).title);
    return { s, svc, push, phone, titles, at: (t: number) => void (now = t) };
  }
  const DAY = Date.UTC(2026, 11, 2, 13, 0);
  const NIGHT = Date.UTC(2026, 11, 2, 22, 30);
  const MORNING = Date.UTC(2026, 11, 3, 7, 5);

  it("never drops the tail of a mute list between the wire, storage and Web Push", async () => {
    const { push, s, svc, phone } = setup(DAY);
    const subscribe = (muted: string[]) => ({
      type: "push.subscribe",
      requestId: "req",
      endpoint: ENDPOINT,
      p256dh: phone.p256dh,
      auth: phone.auth,
      muted,
    });
    const ids = Array.from({ length: 4097 }, (_, i) => `p${i >= 501 ? i + 2 : i + 1}`);
    for (const n of [499, 500, 501, 600, 4096]) {
      const muted = ids.slice(0, n);
      const sub = subscribe(muted);
      expect(ClientMessage.safeParse(sub).success).toBe(true);
      push.subscribe(sub, "telephone");
      expect(s.listPushSubscriptions()[0]?.muted).toEqual(muted);
    }
    const before = s.listPushSubscriptions();
    expect(ClientMessage.safeParse(subscribe(ids)).success).toBe(false);
    expect(() => push.subscribe(subscribe(ids), "telephone")).toThrow();
    expect(s.listPushSubscriptions()).toEqual(before);
    const candidates = [1, 500, 501, 502, 600].map((i) =>
      thread({ id: `t${i}`, projectId: `p${i}` }),
    );
    push.know(candidates);
    for (const t of candidates) push.threadChanged({ ...t, status: "waiting" });
    await settle();
    expect(
      svc.sent.map((m) => (JSON.parse(phone.decrypt(m.body)) as { threadId: string }).threadId),
    ).toEqual(["t502"]);
  });

  it("routes phone vs computer channels, shell relays, and suppresses cancelled turns", async () => {
    const shown: { tag: string; mutedAs: string }[] = [];
    const closed: string[] = [];
    const cancelled = new Set(["t-cancel"]);
    const { push, svc, phone } = setup(DAY, {
      cancelled: (id) => cancelled.has(id),
      onComputerNotice: (n, m) => shown.push({ tag: n.tag, mutedAs: m }),
      onNoticeSettled: (tag) => closed.push(tag),
    });
    const comp = browser();
    const compUrl = "https://fcm.googleapis.com/fcm/send/computer-1";
    push.subscribe({ endpoint: compUrl, ...comp, muted: [] }, undefined);
    push.setSettings(cfg({ channels: ch({ waiting: "computer", failed: "phone" }) }));
    push.know([thread(), thread({ id: "t2" }), thread({ id: "t3" }), thread({ id: "t-cancel" })]);
    push.threadChanged(thread({ status: "waiting" }));
    push.threadChanged(thread({ id: "t2", status: "error" }));
    push.threadChanged(thread({ id: "t3", status: "idle" }));
    push.setSettings(
      cfg({ channels: ch({ waiting: "computer", failed: "phone", finished: "phone" }) }),
    );
    push.threadChanged(thread({ id: "t-cancel", status: "idle" }));
    await settle();
    const titlesFor = (url: string, b: ReturnType<typeof browser>) =>
      svc.sent
        .filter((m) => m.url === url)
        .map((m) => (JSON.parse(b.decrypt(m.body)) as { title: string }).title);
    eq(
      [titlesFor(compUrl, comp), titlesFor(ENDPOINT, phone)],
      [["Attend ta réponse"], ["Fil en échec"]],
    );
    eq(shown, [{ tag: "t1:waiting", mutedAs: "p1" }]);
    push.threadChanged(thread({ status: "running" }));
    expect(closed).toContain("t1:waiting");
  });

  it("hides private titles and errors in the native relay and encrypted payload, keeping a working target", async () => {
    for (const byPin of [false, true]) {
      const relayed: unknown[] = [];
      const { push, svc, phone } = setup(DAY, {
        hasPin: () => byPin,
        onComputerNotice: (notice) => relayed.push(notice),
      });
      push.setSettings(cfg({ hideContent: !byPin }));
      push.know([thread()]);
      push.threadChanged(
        thread({ status: "error", title: "Dossier privé", error: "Trace privée" }),
      );
      await settle();
      expect(relayed).toHaveLength(1);
      expect(svc.sent).toHaveLength(1);
      for (const notice of [relayed[0], JSON.parse(phone.decrypt(svc.sent[0]!.body))]) {
        expect(notice).toMatchObject({ title: "MoonAgentic", threadId: "t1", tag: "t1:failed" });
        expect(JSON.stringify(notice)).not.toContain("privé");
      }
    }
  });
  it("honours a privacy change while an alert is waiting for the end of quiet hours", async () => {
    const { push, at, phone, svc } = setup(NIGHT);
    const quiet = { on: true, from: "22:00", to: "08:00" };
    push.setSettings(cfg({ quiet }));
    push.know([thread()]);
    push.threadChanged(thread({ status: "waiting", title: "Dossier privé" }));
    expect(push.heldNotices()).toHaveLength(1);
    push.setSettings(cfg({ quiet, hideContent: true }));
    at(MORNING);
    push.tick();
    await settle();
    expect(svc.sent).toHaveLength(1);
    const notice = JSON.parse(phone.decrypt(svc.sent[0]!.body));
    expect(notice).toMatchObject({ title: "MoonAgentic", threadId: "t1", tag: "t1:waiting" });
    expect(JSON.stringify(notice)).not.toContain("Dossier privé");
  });
  it("uses the current thread label at dawn instead of a superseded title", async () => {
    const { push, svc, phone, at } = setup(NIGHT);
    push.setSettings(cfg({ quiet: { on: true, from: "22:00", to: "08:00" } }));
    push.know([thread()]);
    push.threadChanged(thread({ status: "waiting", title: "Ancien libellé" }));
    push.threadChanged(thread({ status: "waiting", title: "Nouveau libellé" }));
    at(MORNING);
    push.tick();
    await settle();
    expect(svc.sent).toHaveLength(1);
    expect(JSON.parse(phone.decrypt(svc.sent[0]!.body))).toMatchObject({
      body: "Nouveau libellé",
      tag: "t1:waiting",
    });
  });
  it("holds quiet-hours notices, flushes on morning or disable, and drops locked/deleted threads", async () => {
    const { push, titles, at } = setup(NIGHT);
    push.setSettings(cfg({ quiet: { on: true, from: "22:00", to: "08:00" } }));
    push.know([thread(), thread({ id: "t2" })]);
    push.threadChanged(thread({ status: "waiting" }));
    push.threadChanged(thread({ id: "t2", status: "waiting" }));
    push.threadChanged(thread({ id: "t2", status: "running" }));
    await settle();
    eq([titles(), push.heldNotices().map((n) => n.tag)], [[], ["t1:waiting"]]);
    push.tick();
    await settle();
    eq(titles(), []);
    at(MORNING);
    push.tick();
    await settle();
    eq([titles(), push.heldNotices()], [["Attend ta réponse"], []]);
    const q = setup(NIGHT);
    q.push.setSettings(cfg({ quiet: { on: true, from: "22:00", to: "08:00" } }));
    q.push.know([thread()]);
    q.push.threadChanged(thread({ status: "waiting" }));
    q.push.setSettings(cfg({ quiet: { on: false, from: "22:00", to: "08:00" } }));
    await settle();
    eq(q.titles(), ["Attend ta réponse"]);
    const locked = new Set<string>();
    const l = setup(NIGHT, { quiet: (p) => locked.has(p) });
    l.push.setSettings(
      cfg({ channels: ch({ finished: "phone" }), quiet: { on: true, from: "22:00", to: "08:00" } }),
    );
    l.push.know([thread({ id: "t1", projectId: "disc" }), thread({ id: "t2", projectId: "disc" })]);
    l.push.threadChanged(thread({ id: "t1", projectId: "disc", status: "idle" }));
    l.push.threadChanged(thread({ id: "t1", projectId: "p2", status: "idle" }));
    locked.add("p2");
    l.push.threadChanged(thread({ id: "t2", projectId: "disc", status: "idle" }));
    l.push.threadRemoved("t2");
    eq(
      l.push.heldNotices().map((n) => n.threadId),
      ["t1"],
    );
    l.at(MORNING);
    l.push.tick();
    await settle();
    eq(l.svc.sent, []);
  });

  it("sends daily digest once, checks dueSince, and handles archived/muted/quiet/DST safely", async () => {
    const a = setup(Date.UTC(2026, 11, 3, 6, 30));
    a.push.setSettings(cfg({ digest: { on: true, at: "08:00" } }));
    a.push.know([thread({ status: "waiting" }), thread({ id: "t2", status: "error" })]);
    a.push.tick();
    await settle();
    eq(a.svc.sent, []);
    a.at(MORNING);
    a.push.tick();
    a.push.tick();
    await settle();
    eq([a.svc.sent.length, a.s.getSetting("notifications.digestDay", "")], [1, "2026-12-03"]);
    eq(
      [
        P.dueSince("08:59", "08:00", 60),
        P.dueSince("09:00", "08:00", 60),
        P.dueSince("07:59", "08:00", 60),
      ],
      [true, false, false],
    );
    const archived = new Set(["arch"]);
    const b = setup(MORNING, { archived: (p) => archived.has(p) }, ["muted-p"]);
    b.push.know([
      thread({ id: "t-arch", projectId: "arch", status: "waiting" }),
      thread({ id: "t-muted", projectId: "muted-p", status: "waiting" }),
      thread({ id: "t-rev", projectId: "p1", parentId: "parent", status: "error" }),
    ]);
    b.push.setSettings(cfg({ digest: { on: true, at: "08:00" } }));
    await settle();
    eq([b.svc.sent.length, b.s.getSetting("notifications.digestDay", "")], [0, ""]);
    b.push.tick();
    await settle();
    eq([b.svc.sent.length, b.s.getSetting("notifications.digestDay", "")], [0, ""]);
    b.push.know([thread({ id: "t-real", projectId: "p1", status: "waiting" })]);
    b.push.setSettings(
      cfg({ quiet: { on: true, from: "22:00", to: "09:00" }, digest: { on: true, at: "08:00" } }),
    );
    b.push.tick();
    await settle();
    eq(b.svc.sent, []);
    // DST spring-forward in Europe/Paris: 02:00 skipped -> fires at 03:05 CEST.
    b.at(Date.UTC(2026, 2, 29, 1, 5));
    b.push.setSettings(
      cfg({ quiet: { on: false, from: "22:00", to: "08:00" }, digest: { on: true, at: "02:00" } }),
    );
    b.push.tick();
    await settle();
    eq([b.svc.sent.length, b.s.getSetting("notifications.digestDay", "")], [1, "2026-03-29"]);

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("ok", { status: 201 }));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const auto = new P.Push(store(), { tickMs: 10 });
    try {
      const defSend = (
        auto as unknown as { send: (u: string, i: RequestInit) => Promise<Response> }
      ).send;
      expect((await defSend(ENDPOINT, { method: "POST" })).status).toBe(201);
      await new Promise((r) => setTimeout(r, 25));
      vi.spyOn(auto, "tick").mockImplementationOnce(() => {
        throw new Error("boom");
      });
      await new Promise((r) => setTimeout(r, 25));
      expect(errSpy).toHaveBeenCalled();
    } finally {
      auto.stop();
      fetchSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});
