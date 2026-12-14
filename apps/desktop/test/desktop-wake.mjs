// Started by scripts/electron.ts --verify-recovery, never from the installed app.
// Real preload, server and renderer. Native events are injected, the host stays awake.
import {
  app,
  BrowserWindow,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  session,
} from "electron";
import { SleepLease, shouldStayAwake } from "../dist/keep-awake.js";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync, realpathSync } from "node:fs";

const home = process.env.MOONAGENTIC_HOME;
if (
  !home ||
  process.env.MOONAGENTIC_PORT !== "0" ||
  !process.argv.some((arg) => arg.startsWith("--user-data-dir="))
)
  throw Error("Use scripts/electron.ts --verify-recovery.");
assert.equal(realpathSync(app.getPath("userData")), realpathSync(join(home, "profile")));
writeFileSync(
  join(home, "profile", "settings.json"),
  JSON.stringify({ preventSleep: false, notificationsEnabled: false, backgroundHintShown: true }),
  { flag: "wx" },
);
const until = async (check, message, timeout = 20000) => {
  const deadline = Date.now() + timeout;
  do {
    const found = await check();
    if (found) return found;
    await wait(25);
  } while (Date.now() < deadline);
  throw Error(message);
};
// Only the job count and power source are simulated. Exercise the platform's
// actual Electron resource without changing the user or system preferences.
function checkSleepLease() {
  const handles = new Set();
  const driver = {
    start(kind) {
      assert.equal(handles.size, 0);
      const id = powerSaveBlocker.start(kind);
      handles.add(id);
      assert.ok(powerSaveBlocker.isStarted(id));
      return id;
    },
    stop(id) {
      assert.ok(handles.has(id));
      powerSaveBlocker.stop(id);
      assert.ok(!powerSaveBlocker.isStarted(id));
      handles.delete(id);
    },
  };
  const lease = new SleepLease();
  const check = (jobs, onBattery, expected, enabled = true) => {
    lease.update(
      shouldStayAwake(enabled, "work-ac", jobs > 0, onBattery),
      driver,
      process.platform,
    );
    assert.equal(handles.size, expected);
    for (const id of handles) assert.ok(powerSaveBlocker.isStarted(id));
  };
  try {
    check(1, undefined, 0);
    check(1, false, 1);
    const first = [...handles];
    check(2, false, 1);
    check(1, false, 1);
    assert.deepEqual([...handles], first);
    check(1, true, 0);
    check(1, false, 1);
    check(0, false, 0);
    check(2, false, 1);
    check(2, false, 0, false);
  } finally {
    for (const id of handles) powerSaveBlocker.stop(id);
  }
  console.log("Desktop sleep policy passed", process.platform, "no blocker left");
}

// No system notification escapes the fixture. Exercise the actual renderer,
// IPC and main-frame failures, controlling only the native reply and click.
async function checkNoticeRecovery(win, test) {
  const shown = [];
  const supported = Notification.isSupported;
  const show = Notification.prototype.show;
  const request = (id) =>
    test(
      `window.moonDesktop.notify(${JSON.stringify({
        tag: "wake-" + id,
        threadId: id,
        title: "Recovery",
        body: "Smoke test",
      })})`,
    );
  try {
    Notification.isSupported = () => false;
    for (let i = 0; i < 5; i++) assert.equal(await request("probe"), "unsupported");
    Notification.isSupported = () => true;
    Notification.prototype.show = function () {
      const kind = shown.length ? "show" : "failed";
      shown.push(this);
      setTimeout(() => this.emit(kind), 50);
    };
    assert.equal(await request("probe"), "failed");
    assert.equal(await request("probe"), "shown");
    assert.equal(await request("/planner"), "shown");
    let cancelled = false,
      retried = false,
      second = false;
    const wc = win.webContents;
    wc.once("did-fail-load", () => shown[1].emit("click"));
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ["http://127.0.0.1/*", "http://localhost/*"] },
      (details, done) => {
        if (details.resourceType === "mainFrame") {
          if (!cancelled) {
            cancelled = true;
            return done({ cancel: true });
          }
          if (new URL(details.url).pathname === "/t/probe") retried = true;
        }
        // The URL is committed but no application listener is installed yet.
        if (retried && !second && details.resourceType === "script") {
          second = true;
          shown[2].emit("click");
        }
        done({});
      },
    );
    wc.reloadIgnoringCache();
    await until(
      () =>
        second &&
        !wc.isLoadingMainFrame() &&
        test(
          "location.pathname==='/planner' && !!document.querySelector('#scr[data-connected=yes]')",
        ),
      "Last notification lost during a retry",
    );
    assert.ok(cancelled && retried && second);
    console.log("Desktop notification recovery passed", process.platform);
  } finally {
    session.defaultSession.webRequest.onBeforeRequest(null);
    Notification.isSupported = supported;
    Notification.prototype.show = show;
  }
}

async function run() {
  await app.whenReady();
  checkSleepLease();
  let tickets = 0;
  session.defaultSession.webRequest.onCompleted(
    { urls: ["http://127.0.0.1/*", "http://localhost/*"] },
    (details) => {
      if (
        new URL(details.url).pathname === "/api/ws-ticket" &&
        details.statusCode >= 200 &&
        details.statusCode < 300
      )
        tickets++;
    },
  );
  const win = await until(
    () =>
      BrowserWindow.getAllWindows().find(
        (w) =>
          /^http:\/\/(127\.0\.0\.1|localhost):[0-9]+\//.test(w.webContents.getURL()) &&
          !w.webContents.isLoading(),
      ),
    "Desktop did not load from the loopback server",
    60000,
  );
  const test = (expression) => win.webContents.executeJavaScript(expression);
  await until(
    () =>
      tickets > 0 &&
      test("!!document.querySelector('#scr[data-connected=yes]') && !!window.moonDesktop?.onPower"),
    "Desktop did not reach the application",
  );
  const route = await test("location.pathname");
  const first = tickets;
  for (let i = 1; i <= 30; i++) {
    powerMonitor.emit("suspend");
    await until(
      () =>
        test(
          "document.body.innerText.includes('Fenêtre en veille') && !document.querySelector('#scr')",
        ),
      "Pre-sleep view still present",
    );
    powerMonitor.emit("resume");
    await until(
      () =>
        tickets >= first + i &&
        test(
          "!!document.querySelector('#scr[data-connected=yes]')&&document.body.innerText.includes('Fils modifiés depuis la veille')",
        ),
      "Access or resume summary missing at wake " + i,
    );
    assert.equal(await test("location.pathname"), route);
    await test("document.querySelector('.wake-report button').click()");
    await until(
      () => test("!document.querySelector('.wake-report')"),
      "Resume summary remained visible",
    );
  }
  assert.equal(tickets - first, 30);
  console.log("Desktop resume passed", process.platform, "30 cycles, 30 fresh tickets");
  await checkNoticeRecovery(win, test);
  writeFileSync(join(home, "passed"), "30");
}
import("../dist/main.js")
  .then(run)
  .catch((error) => console.error("Desktop resume failed", error.message))
  .finally(() => app.quit());
