// MoonAgentic's desktop shell: it runs the same server as `pnpm start` and shows the same
// interface in a window, with an icon by the clock so that it keeps running once closed.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  ipcMain,
  type IpcMainEvent,
  Menu,
  type MenuItemConstructorOptions,
  Notification,
  nativeImage,
  powerMonitor,
  powerSaveBlocker,
  shell,
  Tray,
} from "electron";
import {
  BlackBox,
  reachable,
  systemSampler,
  windowsEvents,
  windowsTopProcesses,
} from "./black-box.ts";
import { DesktopCrashLog, formatDesktopError } from "./crash-log.ts";
import { keepAwakeSpawn, sleepBlockerKind } from "./keep-awake.ts";
import { readNotice } from "./notices.ts";
import { ServerProcess, type ServerState } from "./server-process.ts";
import { readSettings, writeSettings } from "./settings.ts";
import { adoptLoginShellPath } from "./shell-path.ts";
import { stateLabel, statusPage } from "./status-page.ts";
import { installerSpawn, Updater } from "./updater.ts";

const APP_ID = "com.moonagentic.desktop";
const PORT = Number(process.env.MOONAGENTIC_PORT ?? "4747");
const HIDDEN_ARG = "--hidden";
const here = path.dirname(fileURLToPath(import.meta.url));
const assets = path.join(here, "..", "assets");

// From the installer, the server sits in the app's resources; from the repository, in apps/.
const serverDir = app.isPackaged
  ? path.join(process.resourcesPath, "moonagentic", "server")
  : path.join(here, "..", "..", "server");
const dataDir = path.resolve(
  process.env.MOONAGENTIC_HOME ?? path.join(os.homedir(), ".moonagentic"),
);
const logDir = path.join(dataDir, "logs");
const crashLog = new DesktopCrashLog(logDir);
// Observe uncaught exceptions and unhandled rejections without swallowing Electron's own handling.
process.on("uncaughtExceptionMonitor", (error, origin) => {
  crashLog.write(`[main] ${origin} : ${formatDesktopError(error)}`);
});
const settingsFile = path.join(app.getPath("userData"), "settings.json");
const settings = readSettings(settingsFile);

let window: BrowserWindow | undefined;
let tray: Tray | undefined;
let quitting = false;
let sleepBlocker: number | undefined;
/** The interface is shown, or on its way: the status page no longer replaces it. */
let appLoaded = false;

if (!app.requestSingleInstanceLock()) {
  // MoonAgentic is already running: the one already open shows itself instead.
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
  void app.whenReady().then(start);
}

// Packaged builds pre-strip the server's TypeScript into plain JS (scripts/stage.ts) so
// Electron does not re-strip every module at each start; dev checkouts keep running `.ts`.
// Run `server` directly instead of the CLI supervisor wrapper (`bin`), since `ServerProcess`
// already supervises restarts, heartbeats, and daily logs — saving a whole Electron process.
const serverScript = existsSync(path.join(serverDir, "src", "server.js"))
  ? path.join(serverDir, "src", "server.js")
  : path.join(serverDir, "src", "server.ts");

const server = new ServerProcess({
  // Electron runs the server as Node would, and so does every process the server starts with
  // its own program (agent adapters), which inherit this variable.
  command: process.execPath,
  script: serverScript,
  args: ["--port", String(PORT), "--data-dir", dataDir],
  logDir,
  // Read at each start: on macOS, after the terminal's PATH is adopted. The server leaves
  // updates to the app (it looks at no git clone).
  env: () => ({ ...process.env, ELECTRON_RUN_AS_NODE: "1", MOONAGENTIC_DESKTOP: "1" }),
  onState: (state) => stateChanged(state),
  onMessage: (message) => fromServer(message),
});

/** The server's state as the black box writes it. */
const SERVER_WORDS: Record<ServerState["kind"], string> = {
  starting: "démarre",
  ready: "prêt",
  restarting: "redémarre",
  stopping: "s'arrête",
  stopped: "arrêté",
  failed: "en échec",
};

/** Minute by minute, what the computer looked like: read again after a freeze or a restart. */
const blackBox = new BlackBox({
  dir: logDir,
  version: app.getVersion(),
  sample: systemSampler(dataDir, () => SERVER_WORDS[server.state.kind]),
  online: () => reachable(),
  ...(process.platform === "win32" ? { topProcesses: windowsTopProcesses } : {}),
});

/** Only an installed app replaces itself: one run from the repository updates with git. */
const canUpdate = app.isPackaged && (process.platform === "win32" || process.platform === "darwin");
const updater = new Updater({
  current: app.getVersion(),
  platform: process.platform,
  dir: path.join(app.getPath("userData"), "updates"),
  onState: () => report(),
});
let installing = false;

/** Tells the server where the app stands, for every device to see. */
function report(): void {
  server.send({
    moon: "desktop",
    desktop: {
      platform: process.platform,
      version: app.getVersion(),
      packaged: canUpdate,
      ...(loginItemSupported()
        ? { openAtLogin: app.getLoginItemSettings(loginItemOptions()).openAtLogin }
        : {}),
      preventSleep: settings.preventSleep,
      update: updater.state,
    },
  });
}

/** What the server asks, once the user did from one of their devices. */
function fromServer(message: unknown): void {
  if (!message || typeof message !== "object") return;
  const m = message as { moon?: unknown; openAtLogin?: unknown; preventSleep?: unknown };
  switch (m.moon) {
    case "hello":
      report();
      return;
    case "check":
      if (canUpdate) void updater.check();
      else report();
      return;
    case "install":
      void installUpdate();
      return;
    case "settings":
      if (typeof m.openAtLogin === "boolean" && loginItemSupported()) {
        app.setLoginItemSettings({ openAtLogin: m.openAtLogin, ...loginItemOptions() });
      }
      if (typeof m.preventSleep === "boolean") setPreventSleep(m.preventSleep);
      updateTray();
      report();
      return;
  }
}

/**
 * Replaces the app with the installer downloaded and checked. The server and its agents stop
 * first: Windows keeps a running program's files locked, the installer could not write them.
 * The installer runs silent, in the same folder, and starts MoonAgentic again once done.
 */
async function installUpdate(): Promise<void> {
  if (installing) return;
  // Held: a look that ends while the server stops must not remove it before it starts.
  const installer = process.platform === "win32" ? updater.hold() : undefined;
  if (!installer) {
    updater.fail("Aucun installeur prêt sur cet ordinateur.");
    return;
  }
  installing = true;
  blackBox.updating(updater.state.version ?? "une nouvelle version");
  keepAwakeDuringUpdate();
  await server.stop();
  const { file, args, options } = installerSpawn(installer, path.dirname(process.execPath));
  const child = spawn(file, args, options);
  child.once("error", (error) => {
    installing = false;
    blackBox.updateFailed(`l'installeur n'a pas pu démarrer : ${error.message}`);
    updater.fail(`L'installeur n'a pas pu démarrer : ${error.message}`);
    server.start();
  });
  child.once("spawn", () => {
    child.unref();
    blackBox.stop(`mise à jour vers ${updater.state.version ?? "une nouvelle version"}`);
    quitting = true;
    app.quit();
  });
}

/**
 * The app closes for its installer and lets the computer sleep with it: on a computer with
 * only modern standby, it would fall asleep in the middle of the update. A small PowerShell
 * keeps it awake until the new version has started and holds it again itself.
 */
function keepAwakeDuringUpdate(): void {
  if (process.platform !== "win32" || !settings.preventSleep) return;
  try {
    const { file, args, options } = keepAwakeSpawn();
    const awake = spawn(file, args, options);
    awake.once("error", (error) =>
      crashLog.write(`[veille] impossible de garder Windows éveillé : ${error.message}`),
    );
    awake.unref();
  } catch (error) {
    crashLog.write(`[veille] impossible de garder Windows éveillé : ${formatDesktopError(error)}`);
  }
}

function start(): void {
  process.env.MOONAGENTIC_APP_VERSION = app.getVersion();
  app.setAppUserModelId(APP_ID);
  // On macOS, adopt the terminal's PATH first so the server and its agents inherit it.
  adoptLoginShellPath();
  // Start the server and open the window immediately so startup doesn't wait on tray or probes.
  server.start();
  const openedAtLogin =
    process.argv.includes(HIDDEN_ARG) || app.getLoginItemSettings().wasOpenedAtLogin;
  createWindow(!openedAtLogin);
  openBlackBox();
  applySleepSetting();
  createTray();
}

/**
 * Starts the black box: how the run before ended is written down first, with, after an end
 * nobody announced, what Windows' own log says of that moment. Then a measure every minute, and
 * what the computer says of sleep, wake and locks.
 */
function openBlackBox(): void {
  const opening = blackBox.open();
  if (opening.unexpected) {
    crashLog.write(`[boîte noire] ${opening.report[0] ?? "arrêt précédent inattendu"}`);
    if (process.platform === "win32") {
      const { from, to, focus } = opening.unexpected;
      void windowsEvents(from, to, focus).then((lines) => blackBox.append(lines));
    }
  }
  // Defer the first system/network telemetry sample slightly so it does not compete with
  // initial window creation and server boot.
  blackBox.run(undefined, 5_000);
  powerMonitor.on("suspend", () => blackBox.note("L'ordinateur se met en veille.", true));
  powerMonitor.on("resume", () => blackBox.note("L'ordinateur sort de veille."));
  powerMonitor.on("lock-screen", () => blackBox.note("Session verrouillée."));
  powerMonitor.on("unlock-screen", () => blackBox.note("Session déverrouillée."));
  powerMonitor.on("shutdown", () => blackBox.stop("l'ordinateur s'arrête"));
}

/** The address with the token kept in the data folder now: it changes when renewed. */
function appUrl(): string | undefined {
  try {
    const token = readFileSync(path.join(dataDir, "token"), "utf8").trim();
    return `http://127.0.0.1:${PORT}/#token=${encodeURIComponent(token)}`;
  } catch {
    return server.state.kind === "ready" ? server.state.url : undefined;
  }
}

const serverOrigin = `http://127.0.0.1:${PORT}`;
const isServerPage = (url: string) => {
  try {
    return new URL(url).origin === serverOrigin;
  } catch {
    return false;
  }
};

function createWindow(show: boolean): void {
  window = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 360,
    minHeight: 480,
    show,
    title: "MoonAgentic",
    backgroundColor: "#111113",
    autoHideMenuBar: true,
    icon: path.join(assets, "icon.png"),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(here, "preload.js"),
      // Hidden by the tray icon, the page still follows its agents and notifies.
      backgroundThrottling: false,
    },
  });
  const contents = window.webContents;
  // Links out of MoonAgentic (GitHub, a pull request) open in the usual browser.
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !isServerPage(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (isServerPage(url)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });
  contents.session.setPermissionRequestHandler((wc, permission, callback) => {
    callback(isServerPage(wc.getURL()) && ALLOWED.has(permission));
  });
  // The server can go down between saying it is ready and the page loading: the status page
  // comes back, and the interface is loaded again once the server is ready.
  contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    // -3 is a load replaced by another one, not a failure.
    if (!isMainFrame || code === -3 || !isServerPage(url)) return;
    crashLog.write(`[renderer] échec chargement (${code}) : ${description || "erreur inconnue"}`);
    appLoaded = false;
    if (server.state.kind === "ready") setTimeout(() => showStatus(server.state), 1_000);
    else showStatus(server.state);
  });
  const sendVisible = (visible: boolean) => {
    if (!window || window.isDestroyed()) return;
    if (isServerPage(window.webContents.getURL())) {
      window.webContents.send("moonagentic.visible", visible);
    }
  };
  // Covers `--hidden` / login-item starts where the window starts hidden without a `hide` event.
  contents.on("did-finish-load", () =>
    sendVisible(!!window && window.isVisible() && !window.isMinimized()),
  );
  window.on("hide", () => sendVisible(false));
  window.on("minimize", () => sendVisible(false));
  window.on("show", () => sendVisible(true));
  window.on("restore", () => sendVisible(true));
  // Windows ends the session (restart, shutdown, sign-out): an end the box was told of.
  window.on("session-end", () => blackBox.stop("Windows s'arrête, redémarre ou ferme la session"));
  window.on("close", (event) => {
    if (quitting) return;
    // Closing only hides it: the agents keep working, the tray icon brings it back.
    event.preventDefault();
    window?.hide();
    backgroundHint();
  });
  showStatus(server.state);
}

/** What the interface asks for: notifications, the microphone for dictation, the clipboard. */
const ALLOWED = new Set(["notifications", "media", "clipboard-sanitized-write", "clipboard-read"]);

/** Shown notices, kept by tag: one replaces the last, and a click still reaches its handler. */
const notices = new Map<string, Notification>();

/** Only the interface asks: its window's main frame, not a status page nor another site. */
const fromInterface = (event: IpcMainEvent) =>
  !!window &&
  event.senderFrame === window.webContents.mainFrame &&
  isServerPage(event.senderFrame.url);

ipcMain.on("moonagentic.notice.show", (event, value: unknown) => {
  const notice = readNotice(value);
  if (!notice || !fromInterface(event) || !Notification.isSupported()) return;
  notices.get(notice.tag)?.close();
  const shown = new Notification({
    title: notice.title,
    body: notice.body,
    icon: path.join(assets, "icon.png"),
  });
  notices.set(notice.tag, shown);
  const forget = () => {
    if (notices.get(notice.tag) === shown) notices.delete(notice.tag);
  };
  shown.on("click", () => {
    forget();
    showWindow();
    if (notice.threadId) window?.webContents.send("moonagentic.open", notice.threadId);
  });
  shown.on("close", forget);
  shown.show();
});

ipcMain.on("moonagentic.notice.close", (event, tag: unknown) => {
  if (typeof tag !== "string" || !fromInterface(event)) return;
  notices.get(tag)?.close();
  notices.delete(tag);
});

function showStatus(state: ServerState): void {
  // A server that cannot start any more says why in the window, even after the app showed.
  if (state.kind === "failed") appLoaded = false;
  if (!window || appLoaded) return;
  if (state.kind === "ready") {
    appLoaded = true;
    void window.loadURL(appUrl() ?? state.url);
    return;
  }
  void window.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(statusPage(state, logDir))}`,
  );
}

function showWindow(): void {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function backgroundHint(): void {
  if (settings.backgroundHintShown || !Notification.isSupported()) return;
  settings.backgroundHintShown = true;
  writeSettings(settingsFile, settings);
  new Notification({
    title: "MoonAgentic tourne toujours",
    body: "Tes agents continuent. L'icône près de l'horloge rouvre la fenêtre ou quitte MoonAgentic.",
  }).show();
}

function stateChanged(state: ServerState): void {
  if (state.kind === "restarting" || state.kind === "failed") {
    blackBox.note(`Serveur ${SERVER_WORDS[state.kind]} : ${state.reason}`);
  }
  showStatus(state);
  updateTray();
}

function setPreventSleep(on: boolean): void {
  settings.preventSleep = on;
  writeSettings(settingsFile, settings);
  applySleepSetting();
}

function applySleepSetting(): void {
  if (settings.preventSleep && sleepBlocker === undefined) {
    // On Windows this keeps the screen on: the only request modern standby gives way to.
    sleepBlocker = powerSaveBlocker.start(sleepBlockerKind(process.platform));
  } else if (!settings.preventSleep && sleepBlocker !== undefined) {
    powerSaveBlocker.stop(sleepBlocker);
    sleepBlocker = undefined;
  }
}

function trayImage() {
  if (process.platform === "darwin") {
    // A template image: macOS draws it in the menu bar's own color.
    const image = nativeImage.createFromPath(path.join(assets, "trayTemplate.png"));
    image.setTemplateImage(true);
    return image;
  }
  return nativeImage.createFromPath(path.join(assets, "tray.png"));
}

function createTray(): void {
  tray = new Tray(trayImage());
  tray.on("click", () => showWindow());
  updateTray();
}

const loginItemOptions = () => (process.platform === "win32" ? { args: [HIDDEN_ARG] } : {});

const loginItemSupported = () => process.platform === "win32" || process.platform === "darwin";

/** Starting with the session, where Electron can set it up: Windows and macOS. */
function loginItemMenu(): MenuItemConstructorOptions[] {
  if (!loginItemSupported()) return [];
  return [
    {
      label: process.platform === "darwin" ? "Ouvrir à la connexion" : "Lancer avec Windows",
      type: "checkbox",
      checked: app.getLoginItemSettings(loginItemOptions()).openAtLogin,
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked, ...loginItemOptions() });
        updateTray();
        report();
      },
    },
  ];
}

function updateTray(): void {
  if (!tray) return;
  const label = stateLabel(server.state, PORT);
  tray.setToolTip(`MoonAgentic · ${label}`);
  const ready = server.state.kind === "ready";
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Ouvrir MoonAgentic", click: () => showWindow() },
      { label, enabled: false },
      { type: "separator" },
      {
        label: "Ouvrir dans le navigateur",
        enabled: ready,
        click: () => {
          const url = appUrl();
          if (url) void shell.openExternal(url);
        },
      },
      ...loginItemMenu(),
      {
        label: "Empêcher la mise en veille",
        type: "checkbox",
        checked: settings.preventSleep,
        click: (item) => {
          setPreventSleep(item.checked);
          report();
        },
      },
      { type: "separator" },
      { label: "Redémarrer le serveur", click: () => void server.restart() },
      { label: "Ouvrir le dossier des journaux", click: () => void shell.openPath(logDir) },
      { type: "separator" },
      { label: "Quitter MoonAgentic", click: () => app.quit() },
    ]),
  );
}

app.on("render-process-gone", (_event, _webContents, details) => {
  crashLog.write(
    `[renderer] processus arrêté : reason=${details.reason} exitCode=${details.exitCode}`,
  );
});
app.on("child-process-gone", (_event, details) => {
  if (details.reason === "clean-exit") return;
  crashLog.write(
    `[child] processus arrêté : type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`,
  );
});
app.on("activate", () => showWindow());
// The window only hides, so this comes only from quitting: nothing to do but quit.
app.on("window-all-closed", () => undefined);
app.on("before-quit", (event) => {
  blackBox.stop("MoonAgentic quitté");
  const stopping = quitting;
  quitting = true;
  if (server.state.kind === "stopped") return;
  // Agents are stopped before the app ends, so none is left running unseen.
  event.preventDefault();
  if (!stopping) void server.stop().then(() => app.quit());
});
