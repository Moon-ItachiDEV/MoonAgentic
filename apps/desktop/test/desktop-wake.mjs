// Started by scripts/electron.ts --verify-recovery, never from the installed app.
// Real preload, server and renderer. Native events are injected, the host stays awake.
import { app, BrowserWindow, powerMonitor, session } from "electron";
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
async function run() {
  await app.whenReady();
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
  writeFileSync(join(home, "passed"), "30");
}
import("../dist/main.js")
  .then(run)
  .catch((error) => console.error("Desktop resume failed", error.message))
  .finally(() => app.quit());
