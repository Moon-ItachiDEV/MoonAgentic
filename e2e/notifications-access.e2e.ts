// Consolidated notifications, Web Push, PWA manifest, /lock, and remote access E2E checks.
import { createECDH, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { BrowserContext, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ServerMessage, PendingRequest, Thread } from "@moonagentic/protocol";
import { DEFAULT_NOTIFICATION_SETTINGS } from "../packages/protocol/src/notification-settings.ts";
import { composerOf, type E2eEnv, startE2e } from "./harness.ts";
import { standIn } from "./stand-in.ts";
import * as ui from "./ui.ts";

const { addProject, byAlert, byBtn, byDlg, byHeading, byItem, bySwitch, gone, poll, ready } = ui;
const { openNotificationSettings, PHONE, pickAgent, say, scrollWidth, setAccess, shot } = ui;
const checked = (loc: Locator) => loc.getAttribute("aria-checked");

const shownNotifications = (page: Page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return ((await registration?.getNotifications()) ?? []).map(({ title, body, tag }) => ({
      title,
      body,
      tag,
    }));
  });

const FOCUS_SCRIPT = "window.__inFront = true; document.hasFocus = () => window.__inFront;";
const COUNT_SCRIPT = `(() => {
  const notices = (window.__notices = { shown: 0, showing: 0 });
  const show = ServiceWorkerRegistration.prototype.showNotification;
  ServiceWorkerRegistration.prototype.showNotification = function (...args) {
    notices.showing += 1;
    return show.apply(this, args).then(
      () => { notices.showing -= 1; notices.shown += 1; },
      (error) => { notices.showing -= 1; throw error; },
    );
  };
})();`;

const shownCount = (page: Page) =>
  page.evaluate(() => {
    const { shown, showing } = (
      window as unknown as { __notices: { shown: number; showing: number } }
    ).__notices;
    return showing ? -1 : shown;
  });

const watchTabMessage = (page: Page, type: "anyone-in-front" | "in-front") =>
  page.evaluate((expected) => {
    const observer = new BroadcastChannel("moonagentic.notifications");
    observer.onmessage = ({ data }) => {
      if (data?.type !== expected) return;
      document.body.dataset.heard = expected;
      observer.close();
    };
  }, type);

const holdWaitingAlert = (page: Page) =>
  page.evaluate(() => {
    const locks = navigator.locks;
    const request = locks.request.bind(locks);
    Object.defineProperty(locks, "request", {
      configurable: true,
      value: (name: string, opts: LockOptions, callback: LockGrantedCallback) => {
        if (!name.endsWith(":waiting")) return request(name, opts, callback);
        return request(name, opts, async (lock) => {
          await new Promise<void>((resolve) => {
            document.body.dataset.held = "yes";
            window.addEventListener("release-waiting", () => resolve(), { once: true });
          });
          await callback(lock);
          document.body.dataset.delivered = "yes";
        });
      },
    });
  });

const fakePush = (endpoint: string, p256dh: string, auth: string) => `(() => {
  let current = null;
  const make = (key) => ({
    endpoint: ${JSON.stringify(endpoint)},
    options: { applicationServerKey: key.buffer },
    toJSON: () => ({ endpoint: ${JSON.stringify(endpoint)}, keys: { p256dh: ${JSON.stringify(p256dh)}, auth: ${JSON.stringify(auth)} } }),
    unsubscribe: async () => { current = null; localStorage.removeItem("e2e.push"); return true; },
  });
  PushManager.prototype.getSubscription = async () => {
    const kept = localStorage.getItem("e2e.push");
    if (kept && !current) current = make(new Uint8Array(JSON.parse(kept)));
    return current;
  };
  PushManager.prototype.subscribe = async (options) => {
    const key = new Uint8Array(options.applicationServerKey);
    localStorage.setItem("e2e.push", JSON.stringify([...key]));
    return (current = make(key));
  };
})();`;

const withContext = (
  env: E2eEnv,
  fn: (context: BrowserContext, page: Page) => Promise<void>,
  setup: (context: BrowserContext) => Promise<void>,
) =>
  ui.withPage(env, { raw: true }, async (page, errors, context) => {
    await setup(context);
    await page.goto(env.url);
    await fn(context, page);
    expect(errors).toEqual([]);
  });

describe("PWA, browser notifications, and Web Push", () => {
  let env: E2eEnv;
  let project: string;
  beforeAll(async () => {
    env = await startE2e({
      prefix: "moonagentic-notif-e2e-",
      fullChromium: true,
      prepare: ({ dir }) => {
        project = path.join(dir, "projet");
        mkdirSync(path.join(project, "src"), { recursive: true });
        writeFileSync(path.join(project, "src/app.ts"), "export const answer = 41;\n");
      },
    });
  });
  afterAll(() => env?.stop());

  it("serves a valid PWA manifest, PNG icons, iOS meta tags, and 404 for unknown icons", async () => {
    const manifest = await fetch(`${env.origin}/manifest.webmanifest`);
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get("content-type")).toContain("application/manifest+json");
    const app = (await manifest.json()) as {
      display: string;
      start_url: string;
      icons: { src: string; sizes: string; type: string; purpose: string }[];
    };
    expect(app.display).toBe("standalone");
    expect(app.start_url).toBe("/");
    const png = app.icons.filter((i) => i.type === "image/png");
    expect(png.map((i) => `${i.sizes} ${i.purpose}`).sort()).toEqual([
      "192x192 any",
      "512x512 any",
      "512x512 maskable",
    ]);
    for (const icon of [
      ...png.map((i) => i.src),
      "/apple-touch-icon.png",
      "/apple-touch-icon-precomposed.png",
    ]) {
      const res = await fetch(`${env.origin}${icon}`);
      expect(res.status, icon).toBe(200);
      expect(res.headers.get("content-type"), icon).toBe("image/png");
      const magic = String.fromCharCode(...new Uint8Array(await res.arrayBuffer()).subarray(1, 4));
      expect(magic, icon).toBe("PNG");
    }
    const ico = await fetch(`${env.origin}/favicon.ico`);
    expect(ico.status).toBe(200);
    expect(ico.headers.get("content-type")).toBe("image/x-icon");
    for (const missing of [
      "/apple-touch-icon-180x180.png",
      "/apple-touch-icon-120x120-precomposed.png",
    ])
      expect((await fetch(`${env.origin}${missing}`)).status, missing).toBe(404);
    await ui.withPage(env, { viewport: { width: 390, height: 800 } }, async (page) => {
      expect(await page.getAttribute('link[rel="apple-touch-icon"]', "href")).toBe(
        "/apple-touch-icon.png?v=3",
      );
      expect(await page.getAttribute('meta[name="apple-mobile-web-app-capable"]', "content")).toBe(
        "yes",
      );
    });
  });

  it("asks for browser notifications in settings and notifies only when the app is in background", () =>
    withContext(
      env,
      async (context, page) => {
        await addProject(page, project);
        await ready(page);
        await pickAgent(page);
        await openNotificationSettings(page);
        const toggle = bySwitch(page, "Notifications");
        await toggle.waitFor();
        expect(await checked(toggle)).toBe("false");
        await toggle.click();
        await page.getByText("Bloquées par le navigateur pour ce site").waitFor();
        expect(await checked(toggle)).toBe("false");
        await context.grantPermissions(["notifications"]);
        await toggle.click();
        await poll(() => checked(toggle)).toBe("true");
        await shot(page, "n1-reglage");
        await byBtn(page, "Essayer").click();
        await byBtn(page, "Envoyée").waitFor();
        await poll(() => shownCount(page)).toBe(1);
        expect((await shownNotifications(page)).map((n) => n.title)).toEqual(["MoonAgentic"]);
        const waiting = async () =>
          (await shownNotifications(page)).filter((n) => n.title === "Attend ta réponse");
        const allow = byBtn(page, "Autoriser cette fois");
        await byBtn(page, "Fermer les réglages").click();
        await say(page, "Corrige la réponse");
        await page.waitForURL(/\/t\//);
        await openNotificationSettings(page);
        await toggle.waitFor();
        await page.goBack();
        await allow.waitFor();
        expect(await shownCount(page)).toBe(1);
        expect(await waiting()).toEqual([]);
        const inbox = byDlg(page, "Centre de décisions");
        const decisions = byBtn(page, /^Décisions/);
        await decisions.click();
        await byBtn(inbox, "Examiner la demande").waitFor();
        expect(await inbox.getByRole("article").count()).toBe(1);
        await byBtn(inbox, "Tout marquer comme lu").click();
        await byBtn(inbox, "Examiner la demande").click();
        await gone(inbox);
        await allow.click();
        await decisions.click();
        const history = byBtn(inbox, /Historique/);
        await poll(() => history.textContent()).toBe("Historique (1)");
        await history.click();
        await inbox.getByText(/N’est plus en attente/).waitFor();
        expect(await inbox.getByRole("article").getByRole("button").count()).toBe(0);
        await byBtn(inbox, "Fermer", true).click();
        await gone(inbox);
        await page.evaluate(
          () => ((window as unknown as { __inFront: boolean }).__inFront = false),
        );
        const newAndSay = async (text: string) => {
          await byBtn(page, "Nouvelle discussion").first().click();
          await page.waitForURL((u) => !u.pathname.includes("/t/"));
          await say(page, text);
          await page.waitForURL(/\/t\//);
          return decodeURIComponent(new URL(page.url()).pathname.slice(3)) + ":waiting";
        };
        const secondTag = await newAndSay("Corrige encore");
        await poll(() => shownCount(page), { timeout: 20_000 }).toBe(2);
        expect(await waiting()).toMatchObject([{ body: "Corrige encore", tag: secondTag }]);
        await allow.click();
        await gone(allow);
        await poll(waiting).toEqual([]);
        const other = await context.newPage();
        await other.goto(new URL("/", env.url).href);
        await byBtn(other, "Nouvelle discussion").first().waitFor();
        await watchTabMessage(page, "in-front");
        const thirdTag = await newAndSay("Corrige une troisième fois");
        await allow.waitFor();
        // Wait for the other tab's reply and for this alert to release its
        // delivery lock before asserting there was no notification.
        await page.locator("body[data-heard=in-front]").waitFor();
        await page.evaluate(
          (tag) => navigator.locks.request(`moonagentic.notice.${tag}`, () => undefined),
          thirdTag,
        );
        expect(await shownCount(page)).toBe(2);
        expect(await waiting()).toEqual([]);
        // The card also shows requests from other threads. Finish this one
        // before opening a new thread with an identically labelled button.
        await allow.click();
        await gone(allow);
        await other.close();
        await openNotificationSettings(page);
        const privacy = bySwitch(page, "Masquer le contenu des alertes");
        await privacy.click();
        await poll(() => checked(privacy)).toBe("true");
        await byBtn(page, "Fermer les réglages").click();
        const maskedTag = await newAndSay("Corrige le dossier confidentiel");
        await allow.waitFor();
        // Wait for the browser to finish posting, as for the unmasked alert.
        await poll(() => shownCount(page), { timeout: 20_000 }).toBe(3);
        const privateAlert = async () =>
          (await shownNotifications(page)).filter((n) => n.tag.endsWith(":waiting"));
        await poll(privateAlert, { timeout: 20_000 }).toMatchObject([
          {
            title: "MoonAgentic",
            body: "Ouvre l’application pour consulter l’alerte.",
            tag: maskedTag,
          },
        ]);
        await allow.click();
        await gone(allow);
        await poll(privateAlert).toEqual([]);

        // Hold the browser arbitration after the initial snapshot. The user
        // answers on screen before the waiting alert is cleared for display.
        await holdWaitingAlert(page);
        await newAndSay("Corrige avant l’alerte");
        await page.locator("body[data-held=yes]").waitFor();
        await allow.click();
        await gone(allow);
        await page.evaluate(() => window.dispatchEvent(new Event("release-waiting")));
        await page.locator("body[data-delivered=yes]").waitFor();
        expect(await shownCount(page)).toBe(3);
        expect(await privateAlert()).toEqual([]);
        await openNotificationSettings(page);
        expect(await checked(privacy)).toBe("true");
        await privacy.click();
        await poll(() => checked(privacy)).toBe("false");
        await toggle.click();
        await poll(() => checked(toggle)).toBe("false");
        await page.reload();
        await toggle.waitFor();
        expect(await checked(toggle)).toBe("false");
      },
      async (context) => {
        await context.addInitScript(FOCUS_SCRIPT);
        await context.addInitScript(COUNT_SCRIPT);
      },
    ));

  async function controlledAlert(page: Page, context: BrowserContext) {
    await context.grantPermissions(["notifications"]);
    await page.addInitScript(COUNT_SCRIPT);
    await page.addInitScript(() => {
      localStorage.setItem("moonagentic.notifications", "true");
      document.hasFocus = () => false;
    });
    const thread: Thread = {
      id: "redacted",
      projectId: "private",
      title: "Demande à masquer",
      createdAt: 1,
      updatedAt: 1,
      status: "running",
      permissionMode: "supervised",
      agentId: "demo",
    };
    let send: (msg: ServerMessage) => void = () => {
      throw new Error("not connected");
    };
    let confirm: (() => void) | undefined;
    let close: () => Promise<void>;
    let resume: (() => void) | undefined;
    let first = true;
    await page.routeWebSocket(/\/ws\b/, (socket) => {
      close = () => socket.close({ code: 1000 });
      const upstream = socket.connectToServer();
      send = (msg) => socket.send(JSON.stringify(msg));
      socket.onMessage((data) => {
        const message = JSON.parse(String(data));
        if (message.type !== "notifications.set") return upstream.send(data);
        confirm = () =>
          send({ type: "notifications", settings: message.settings, changeId: message.changeId });
      });
      upstream.onMessage((data) => {
        const msg: ServerMessage = JSON.parse(String(data));
        if (msg.type !== "snapshot") return socket.send(data);
        const publish = () =>
          send({
            type: "snapshot",
            snapshot: {
              ...msg.snapshot,
              notifications: DEFAULT_NOTIFICATION_SETTINGS,
              projects: [{ id: "private", name: "Essai", path: "/exemple", createdAt: 1 }],
              threads: first
                ? [thread]
                : [{ ...thread, title: "Demande actuelle", status: "waiting" }],
              requests: [],
              questions: [],
            },
          });
        if (first) {
          publish();
          first = false;
        } else resume = publish;
      });
    });
    await page.goto(env.url);
    await page.locator("#scr[data-connected=yes]").waitFor();
    return {
      alert: () => send({ type: "thread", thread: { ...thread, status: "waiting" } }),
      received: () => !!confirm,
      acknowledge: () => confirm!(),
      disconnect: () => close(),
      reconnecting: () => !!resume,
      reconnect: () => resume!(),
    };
  }

  it("uses the stricter privacy choice while its receipt is still on the way", () =>
    ui.withPage(env, { raw: true }, async (page, errors, context) => {
      const source = await controlledAlert(page, context);
      await openNotificationSettings(page);
      const privacy = bySwitch(page, "Masquer le contenu des alertes");
      await privacy.click();
      await poll(() => checked(privacy)).toBe("true");
      await poll(source.received).toBe(true);
      await byBtn(page, "Fermer les réglages").click();
      source.alert();
      await poll(() => shownCount(page)).toBe(1);
      expect(await shownNotifications(page)).toEqual([
        {
          title: "MoonAgentic",
          body: "Ouvre l’application pour consulter l’alerte.",
          tag: "redacted:waiting",
        },
      ]);
      source.acknowledge();
      expect(errors).toEqual([]);
    }));

  it.each(["before the decision", "while the delivery lock is held", "during the tab check"])(
    "asks the other tab about pending privacy enabled %s",
    (when) =>
      ui.withPage(env, { raw: true }, async (page, errors, context) => {
        const sender = await controlledAlert(page, context);
        const other = await context.newPage();
        const receiver = await controlledAlert(other, context);
        await openNotificationSettings(page);
        const duringDelivery = when === "while the delivery lock is held";
        const duringCheck = when === "during the tab check";
        if (duringCheck) {
          // Keep the receiver's timeout from expiring until the user on the
          // other tab has changed the privacy choice after the original query.
          const now = Date.now();
          await other.clock.install({ time: now });
          await other.clock.pauseAt(now + 1000);
          await watchTabMessage(page, "anyone-in-front");
          receiver.alert();
          await poll(() => page.getAttribute("body", "data-heard")).toBe("anyone-in-front");
        }
        if (duringDelivery) {
          await holdWaitingAlert(other);
          receiver.alert();
          await other.locator("body[data-held=yes]").waitFor();
        }
        await bySwitch(page, "Masquer le contenu des alertes").click();
        await poll(sender.received).toBe(true);
        if (duringDelivery) {
          await other.evaluate(() => window.dispatchEvent(new Event("release-waiting")));
        } else if (duringCheck) {
          await other.clock.resume();
        } else receiver.alert();
        await poll(() => shownCount(other)).toBe(1);
        expect(await shownNotifications(other)).toEqual([
          {
            title: "MoonAgentic",
            body: "Ouvre l’application pour consulter l’alerte.",
            tag: "redacted:waiting",
          },
        ]);
        sender.acknowledge();
        await other.close();
        expect(errors).toEqual([]);
      }),
  );

  it("rechecks a waiting alert on the new snapshot after losing the connection during arbitration", () =>
    ui.withPage(env, { raw: true }, async (page, errors, context) => {
      const source = await controlledAlert(page, context);
      await holdWaitingAlert(page);
      source.alert();
      await page.locator("body[data-held=yes]").waitFor();
      await source.disconnect();
      // The socket has reopened, but the updated rights, privacy settings and
      // list of requests have not been released to the page yet.
      await poll(source.reconnecting).toBe(true);
      await page.locator("#scr[data-connected=yes]").waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event("release-waiting")));
      await page.locator("body[data-delivered=yes]").waitFor();
      expect(await shownCount(page)).toBe(0);
      // A retry must reacquire the lock and check the new data.
      await page.evaluate(() => {
        Reflect.deleteProperty(navigator.locks, "request");
      });
      source.reconnect();
      await poll(() => shownCount(page)).toBe(1);
      expect(await shownNotifications(page)).toEqual([
        { title: "Attend ta réponse", body: "Demande actuelle", tag: "redacted:waiting" },
      ]);
      expect(errors).toEqual([]);
    }));

  it("reconciles 100 incoming decision events, keeps failures in view and never offers actions for the 20 resolved items", () =>
    ui.withPage(env, { raw: true, ...ui.DESK, reducedMotion: "reduce" }, async (page, errors) => {
      await page.addInitScript(() => localStorage.setItem("moonagentic.language", "en"));
      const events = Array.from({ length: 50 }, (_, i): Thread => ({
        id: "audit-" + i,
        projectId: "decisions",
        title: "Mission " + i,
        createdAt: 1,
        updatedAt: 100 + i,
        status: i === 49 ? "error" : "waiting",
        agentId: "demo",
        permissionMode: "supervised",
        ...(i === 49 ? { error: "Diagnostic confidentiel" } : {}),
      }));
      const requests = events.slice(0, 49).map((t): PendingRequest => ({
        threadId: t.id,
        itemId: t.id + "-request",
        at: t.updatedAt,
        title: "Question confidentielle",
        options: [],
      }));
      let send: (msg: ServerMessage) => void = () => {
        throw new Error("not connected");
      };
      await page.routeWebSocket(/\/ws\b/, (socket) => {
        const upstream = socket.connectToServer();
        send = (msg) => socket.send(JSON.stringify(msg));
        upstream.onMessage((data) => {
          const msg: ServerMessage = JSON.parse(String(data));
          if (msg.type !== "snapshot") return socket.send(data);
          send({
            type: "snapshot",
            snapshot: {
              ...msg.snapshot,
              projects: [{ id: "decisions", name: "Exemple", path: "/projet", createdAt: 1 }],
              threads: [],
              requests,
              questions: [],
            },
          });
        });
      });
      await page.goto(env.url);
      const entry = byBtn(page, /^Decisions/);
      await entry.waitFor();
      await page.getByText("Exemple", { exact: true }).first().waitFor();
      for (const thread of events) send({ type: "thread", thread });
      for (const thread of events.slice(0, 30))
        send({ type: "thread", thread: { ...thread, updatedAt: thread.updatedAt + 100 } });
      for (const thread of events.slice(0, 20))
        send({
          type: "thread",
          thread: { ...thread, status: "idle", updatedAt: thread.updatedAt + 200 },
        });
      await entry.click();
      const inbox = byDlg(page, "Decision center");
      const articles = inbox.getByRole("article");
      await byBtn(inbox, "Pending (30)").waitFor();
      await poll(() => articles.count()).toBe(30);
      expect(await articles.first().innerText()).toContain("Failure · Mission 49");
      expect(await articles.getByText(/1 change since reading/).count()).toBe(30);
      expect(await byBtn(inbox, "Review request").count()).toBe(29);
      expect(await inbox.innerText()).not.toContain("confidentiel");
      await page.setViewportSize({ width: 320, height: 690 });
      await byBtn(inbox, "History (20)").click();
      await poll(() => articles.count()).toBe(20);
      expect(await articles.getByRole("button").count()).toBe(0);
      expect(await scrollWidth(page)).toBeLessThanOrEqual(320);
      await byBtn(inbox, "Mark all as read").click();
      await byBtn(inbox, "Clear read history").click();
      await byBtn(inbox, "History (0)").waitFor();
      expect(errors).toEqual([]);
    }));
  it("enables Web Push for the browser and displays pushes via the service worker", () =>
    withContext(
      env,
      async (context, page) => {
        await openNotificationSettings(page);
        const push = bySwitch(page, "Recevoir quand l'app est fermée");
        const notif = bySwitch(page, "Notifications", true);
        await notif.waitFor();
        expect(await push.count()).toBe(0);
        await notif.click();
        await push.waitFor();
        expect(await checked(push)).toBe("false");
        await push.click();
        await poll(() => checked(push)).toBe("true");
        await shot(page, "push-reglage", 400);
        await page.reload();
        await poll(() => checked(push)).toBe("true");
        const blank = await context.newPage();
        const cdp = await context.newCDPSession(blank);
        const registered = new Promise<string>((resolve) => {
          cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
            const mine = registrations.find(
              (r) => r.scopeURL.startsWith(env.origin) && !r.isDeleted,
            );
            if (mine) resolve(mine.registrationId);
          });
        });
        await cdp.send("ServiceWorker.enable");
        const registrationId = await registered;
        const hasSw = () => context.serviceWorkers().some((w) => w.url().startsWith(env.origin));
        await poll(hasSw).toBe(true);
        const worker = context.serviceWorkers().find((w) => w.url().startsWith(env.origin))!;
        await worker.evaluate(() => {
          const scope = self as unknown as { __shown: number };
          const show = ServiceWorkerRegistration.prototype.showNotification;
          scope.__shown = 0;
          ServiceWorkerRegistration.prototype.showNotification = async function (...args) {
            await show.apply(this, args);
            scope.__shown++;
          };
        });
        await page.close();
        await cdp.send("ServiceWorker.deliverPushMessage", {
          origin: env.origin,
          registrationId,
          data: JSON.stringify({
            title: "Attend ta réponse",
            body: "Corrige la réponse",
            tag: "t1:waiting",
            threadId: "t1",
          }),
        });
        await poll(() =>
          worker.evaluate(() => (self as unknown as { __shown: number }).__shown),
        ).toBe(1);
        const again = await context.newPage();
        await again.goto(new URL("/reglages/notifications", env.url).href);
        await poll(() => shownNotifications(again)).toEqual([
          { title: "Attend ta réponse", body: "Corrige la réponse", tag: "t1:waiting" },
        ]);
        const off = bySwitch(again, "Recevoir quand l'app est fermée");
        await poll(() => checked(off)).toBe("true");
        await off.click();
        await poll(() => checked(off)).toBe("false");
        await again.reload();
        await off.waitFor();
        expect(await checked(off)).toBe("false");
      },
      async (context) => {
        await context.grantPermissions(["notifications"]);
        const ecdh = createECDH("prime256v1");
        await context.addInitScript(
          fakePush(
            "https://fcm.googleapis.com/fcm/send/e2e",
            ecdh.generateKeys().toString("base64url"),
            randomBytes(16).toString("base64url"),
          ),
        );
      },
    ));
});

describe("/lock", () => {
  const ANSWER = "C'est fait, la réponse vaut 42.";
  let env: E2eEnv;
  let repo: string;
  beforeAll(async () => {
    env = await startE2e({
      prefix: "moonagentic-lock-e2e-",
      prepare: ({ dir }) => {
        repo = path.join(dir, "secret");
        mkdirSync(repo);
      },
    });
  });
  afterAll(() => env?.stop());

  it("hides a project from every window until its code is given, and locks the whole app", () =>
    ui.withPage(env, undefined, (page, errors) =>
      ui.withPage(env, undefined, async (other) => {
        await addProject(page, repo);
        await ready(page);
        await pickAgent(page);
        await setAccess(page, /Accès complet/);
        await say(page, "Corrige la réponse");
        await page.getByText(ANSWER).waitFor();
        await page.waitForURL(/\/t\//);
        await other.goto(page.url());
        await other.getByText(ANSWER).waitFor();
        const menu = page.getByRole("complementary", { name: "Menu" });
        await byBtn(menu, /^secret/).click();
        await page.waitForURL(/\/p\//);
        await byBtn(page, "Projet secret").click();
        await byItem(page, "Verrouiller par code").click();
        await byDlg(page, "Choisis ton code").waitFor();
        await page.keyboard.type("123456");
        await byDlg(page, "Confirme ton code").waitFor();
        await shot(page, "lock-code");
        await page.keyboard.type("123456");
        await page.getByText("secret verrouillé").waitFor();
        const notice = page.locator(".toast.on");
        await byBtn(notice, "Fermer").click({ timeout: 5_000 });
        await gone(notice);
        await menu.getByRole("img", { name: "Verrouillé" }).waitFor();
        await gone(page.getByText(ANSWER));
        await gone(page.getByText("Corrige la réponse"));
        await other.getByText("Ce fil n'existe plus, ou son projet est verrouillé").waitFor();
        await gone(other.getByText(ANSWER));
        await page.getByText("secret est verrouillé").waitFor();
        await shot(page, "lock-projet");
        await byBtn(page, "Déverrouiller", true).click();
        const pad = byDlg(page, "secret est verrouillé");
        await pad.waitFor();
        await page.keyboard.type("000000");
        await pad.getByText("Code incorrect.").waitFor();
        await gone(pad.getByText("Code incorrect."));
        await page.keyboard.type("123456");
        await pad.getByText("Déverrouillé", { exact: true }).waitFor();
        const line = byBtn(menu, /^Corrige la réponse/).first();
        await line.waitFor();
        await other.getByText(ANSWER).waitFor();
        await line.click();
        await page.getByText(ANSWER).waitFor();
        await say(page, "/lock");
        await menu.getByRole("img", { name: "Verrouillé" }).waitFor();
        await gone(other.getByText(ANSWER));
        await notice.getByText("secret verrouillé").waitFor();
        await gone(notice, 12_000);
        await page.goto(new URL("/reglages/privacy", env.url).toString());
        await byBtn(page, "Changer le code").waitFor();
        expect(await checked(bySwitch(page, "Déverrouiller secret"))).toBe("true");
        await shot(page, "lock-reglages");
        const shut = byDlg(page, "App verrouillée");
        const lockApp = async () => {
          await page.keyboard.press("Control+Shift+L");
          await shut.waitFor();
        };
        const unlockApp = async () => {
          await page.keyboard.type("123456");
          await gone(shut);
        };
        await lockApp();
        await page.keyboard.type("000000");
        await poll(() => shut.count()).toBe(1);
        await page.waitForTimeout(1200);
        await unlockApp();
        await lockApp();
        await page.reload();
        await shut.waitFor();
        await unlockApp();
        await lockApp();
        await page.route("**/api/ws-ticket", async (route) => {
          await new Promise((resolve) => setTimeout(resolve, 400));
          await route.continue();
        });
        await page.reload();
        await shut.waitFor();
        await unlockApp();
        await page.unroute("**/api/ws-ticket");
        expect(errors).toEqual([]);
      }),
    ));

  it("shows the unlock pad on a phone", () =>
    ui.withPage(env, PHONE, async (page) => {
      await byBtn(ui.byNav(page, "Sections"), "Projets").click();
      await byItem(page, /^secret/).click();
      await byBtn(page, "Déverrouiller", true).click();
      const pad = byDlg(page, "secret est verrouillé");
      await pad.waitFor();
      for (const digit of "123") await byBtn(pad, digit, true).click();
      await shot(page, "lock-telephone");
      for (const digit of "456") await byBtn(pad, digit, true).click();
      await pad.getByText("Déverrouillé", { exact: true }).waitFor();
    }));
});

describe("Réglages → Accès distant", () => {
  const IPHONE_UA =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  let env: E2eEnv;
  beforeAll(async () => {
    env = await startE2e({
      prefix: "moonagentic-remote-e2e-",
      prepare: ({ dir }) => {
        const bin = path.join(dir, "bin");
        mkdirSync(bin);
        standIn(
          bin,
          "tailscale",
          `import { readFileSync } from 'node:fs';\nconst dir = ${JSON.stringify(dir)};\nprocess.stdout.write(readFileSync(\`\${dir}/\${process.argv[2] === 'serve' ? 'serve.json' : 'status.json'}\`));\n`,
        );
        writeFileSync(
          path.join(dir, "status.json"),
          JSON.stringify({
            BackendState: "Running",
            Self: { DNSName: "mini.tail1234.ts.net.", TailscaleIPs: ["100.64.0.7"] },
          }),
        );
        writeFileSync(path.join(dir, "serve.json"), "{}");
        return { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` };
      },
    });
  });
  afterAll(() => env?.stop());

  it("keeps a device paired after the bulk removal confirmation was opened", async () => {
    const separate = await startE2e({ prefix: "moon-revoke-batch-" });
    try {
      const headers = {
        "content-type": "application/json",
        authorization: "Bearer " + separate.token,
      };
      const pair = async (name: string) => {
        const start = await fetch(separate.origin + "/api/pair/start", {
          method: "POST",
          headers,
          body: "{}",
        });
        expect(start.status).toBe(200);
        const { code } = (await start.json()) as { code: string };
        const paired = await fetch(separate.origin + "/api/pair", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name, code }),
        });
        expect(paired.status).toBe(200);
      };
      await pair("Bureau");
      await pair("Tablette");
      await ui.withPage(separate, { path: "/reglages/privacy" }, async (page, errors) => {
        await byBtn(page, "Révoquer tout").click();
        const confirm = byAlert(page);
        await confirm.getByText("Révoquer les 2 appareils ?").waitFor();
        await pair("Nouveau téléphone");
        await byBtn(confirm, "Tout révoquer").click();
        await gone(confirm);
        const response = await fetch(separate.origin + "/api/devices", { headers });
        const list = (await response.json()) as { devices: { name: string }[] };
        expect(list.devices.map((d) => d.name)).toEqual(["Nouveau téléphone"]);
        await byBtn(page, "Révoquer Nouveau téléphone").waitFor();
        expect(errors).toEqual([]);
      });
    } finally {
      await separate.stop();
    }
  });

  it("pairs a phone with a one-time code, renews the computer's token, and revokes the phone", () => {
    const opened = new URL(env.url);
    const view = { width: 390, height: 800 };
    return ui.withPage(env, { path: "/reglages/remote", viewport: view }, (page, errors, context) =>
      ui.withPage(
        env,
        { viewport: view, userAgent: IPHONE_UA, raw: true },
        async (phone, phoneErrors) => {
          await byHeading(page, "Accès distant").waitFor();
          await page.getByText("Aucune", { exact: true }).waitFor();
          await page.getByText(`tailscale serve --bg ${opened.port}`).waitFor();
          await page.getByText("Aucun pour l'instant").waitFor();
          expect(await byBtn(page, "Appairer un appareil").count()).toBe(0);
          expect(await page.content()).not.toContain(env.token);
          writeFileSync(
            path.join(env.dir, "serve.json"),
            JSON.stringify({
              TCP: { "443": { HTTPS: true } },
              Web: {
                "mini.tail1234.ts.net:443": {
                  Handlers: { "/": { Proxy: `http://127.0.0.1:${opened.port}` } },
                },
              },
            }),
          );
          await byBtn(page, "Actualiser").click();
          await byBtn(page, "Appairer un appareil").click();
          const shown = page.getByLabel("Code d'appairage", { exact: true });
          await shown.waitFor();
          const code = ((await shown.textContent()) ?? "").replace("-", "");
          expect(code).toMatch(/^[A-Z2-9]{8}$/);
          await page.getByRole("img", { name: "QR code d'appairage" }).waitFor();
          await shot(page, "appairer-code", 0, true);
          expect(await scrollWidth(page)).toBeLessThanOrEqual(390);
          await phone.goto(`${env.origin}/#pair=${code}`);
          await composerOf(phone).waitFor();
          expect(new URL(phone.url()).hash).toBe("");
          await page.getByRole("status").getByText("iPhone · Safari appairé").waitFor();
          await byBtn(page, "Fermer", true).click();
          const revoke = byBtn(page, "Révoquer iPhone · Safari");
          await revoke.waitFor();
          await shot(page, "appareils", 0, true);
          await phone.goto(`${env.origin}/reglages/remote`);
          await phone.getByText("Appairé", { exact: true }).waitFor();
          expect(await byBtn(phone, /Renouveler/).count()).toBe(0);
          await ui.withPage(env, { raw: true }, async (again) => {
            await again.goto(`${env.origin}/#pair=${code}`);
            await byHeading(again, "Appairer cet appareil").waitFor();
            await again.getByText("il a expiré ou a déjà servi").waitFor();
            await shot(again, "appairer-telephone");
          });
          await phone.goto(`${env.origin}/#pair=${code}`);
          await phone.getByText("Appairage refusé").waitFor();
          await composerOf(phone).waitFor();
          await phone.goto(`${env.origin}/reglages/remote`);
          const tab = await context.newPage();
          await tab.goto(env.origin);
          await ready(tab);
          await byBtn(page, "Renouveler le jeton de cet ordinateur").click();
          await byBtn(byAlert(page), "Renouveler").click();
          await byAlert(page).waitFor({ state: "detached" });
          const auth = (given: string) =>
            fetch(`${env.origin}/api/auth`, { headers: { authorization: `Bearer ${given}` } }).then(
              (r) => r.status,
            );
          await poll(() => auth(env.token)).toBe(401);
          expect(await auth(readFileSync(path.join(env.dataDir, "token"), "utf8"))).toBe(204);
          await phone.reload();
          await phone.getByText("Appairé", { exact: true }).waitFor();
          await ready(tab);
          expect(await byHeading(tab, "Appairer cet appareil").count()).toBe(0);
          await tab.close();
          await phone.evaluate(() => {
            localStorage.setItem("moonagentic.drafts", JSON.stringify({ d: "Fictif" }));
            localStorage.setItem("moonagentic.draftVersion.test", "incomplete");
          });
          // A receipt on the open channel is authoritative. Even if the
          // secondary HTTP probe cannot reach the server, retire this session.
          await phone.route("**/api/auth", (route) => route.abort());
          await revoke.click();
          await byBtn(byAlert(page), "Révoquer").click();
          await gone(revoke);
          await byBtn(page, "Accès, expirations et reçus de retrait").click();
          await page.getByText(/Effacement local signalé/).waitFor();
          expect(
            await phone.evaluate(() =>
              ["moonagentic.token", "moonagentic.drafts", "moonagentic.draftVersion.test"].map(
                (key) => localStorage.getItem(key),
              ),
            ),
          ).toEqual([null, null, null]);
          await byHeading(phone, "Appairer cet appareil").waitFor();
          expect(await phone.getByText("il a expiré").count()).toBe(0);
          await phone.getByText("Cet appareil a été retiré depuis l'ordinateur").waitFor();
          await phone.reload();
          await phone.getByText("Cet appareil a été retiré depuis l'ordinateur").waitFor();
          await ui.withPage(env, undefined, async (other) => {
            await byHeading(other, "Appairer cet appareil").waitFor();
          });
          expect([...errors, ...phoneErrors]).toEqual([]);
        },
      ),
    );
  });
});
