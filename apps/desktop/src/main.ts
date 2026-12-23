// MoonAgentic's desktop shell: it runs the same server as `pnpm start` and shows the same
// interface in a window, with an icon by the clock so that it keeps running once closed.
import { randomUUID } from "node:crypto";
import { NativeDraft, sharedPaths } from "./native-draft.ts";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statfsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BaseWindow,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  type IpcMainEvent,
  Menu,
  type MenuItemConstructorOptions,
  Notification,
  nativeImage,
  powerMonitor,
  powerSaveBlocker,
  session,
  shell,
  Tray,
} from "electron";
import {
  BlackBox,
  formatAppMetrics,
  lasted,
  posixTopProcesses,
  reachable,
  systemSampler,
  windowsEvents,
  windowsTopProcesses,
} from "./black-box.ts";
import { DesktopCrashLog, formatDesktopError, redactDesktopLine } from "./crash-log.ts";
import {
  isTrustedInterfaceIpc,
  parseServerIpcMessage,
  validateNoticeCloseTag,
} from "./ipc-guards.ts";
import { trayRows, type TrayData } from "./tray-state.ts";
import {
  keepAwakeSpawn,
  SleepLease,
  shouldStayAwake,
  sleepPolicies,
  sleepReason,
  type SleepPolicy,
} from "./keep-awake.ts";
import {
  type DesktopNotice,
  MAX_MUTED_PROJECTS,
  readNotice,
  screenNotice,
  readNotificationPrefs,
} from "./notices.ts";
import { ServerProcess, type ServerState } from "./server-process.ts";
import { readSettings, writeSettings } from "./settings.ts";
import { adoptLoginShellPath } from "./shell-path.ts";
import { stateLabel, statusPage } from "./status-page.ts";
import { installerSpawn, Updater } from "./updater.ts";
import {
  allowPermission,
  buildAppUrl,
  decideWindowOpen,
  isServerOrigin,
  parseDesktopPort,
  serverOriginOf,
  serverPortOf,
} from "./window-policy.ts";

const APP_ID = "com.moonagentic.desktop";
const PORT = parseDesktopPort(process.env.MOONAGENTIC_PORT);
const HIDDEN_ARG = "--hidden";
// Destroy the hidden renderer after sitting in the tray so Electron drops to near-zero RAM/CPU;
// reopening restores the same bounds and route transparently. Set to 0 to disable.
const rawHibernateMs = process.env.MOONAGENTIC_TRAY_HIBERNATE_MS;
const parsedHibernateMs =
  rawHibernateMs !== undefined && rawHibernateMs !== "" ? Number(rawHibernateMs) : Number.NaN;
const TRAY_HIBERNATE_MS =
  Number.isFinite(parsedHibernateMs) && parsedHibernateMs >= 0 ? parsedHibernateMs : 120_000;
const here = path.dirname(fileURLToPath(import.meta.url));
const assets = path.join(here, "..", "assets");

// Cap Chromium's HTTP disk cache so the shell does not grow unbounded on disk or mapped memory.
app.commandLine.appendSwitch("disk-cache-size", String(32 * 1024 * 1024));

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
let temporarySettings = false;

let window: BrowserWindow | undefined;
let sessionSentinel: BaseWindow | undefined;
let tray: Tray | undefined;
let quitting = false;
const draftSlot = new NativeDraft();
const scopes = new Map<string, (dir?: string) => void>();
function shareScope(projectId: string) {
  return new Promise<string | undefined>((resolve) => {
    if (server.state.kind !== "ready" || systemLocked || isInterfaceLocked() || scopes.size >= 4) {
      resolve(undefined);
      return;
    }
    const nonce = randomUUID();
    const timer = setTimeout(() => {
      scopes.delete(nonce);
      resolve(undefined);
    }, 5000);
    timer.unref();
    scopes.set(nonce, (root) => {
      clearTimeout(timer);
      scopes.delete(nonce);
      resolve(root);
    });
    server.send({ moon: "share.project", nonce, projectId });
  });
}
function offerShare() {
  if (!app.isReady() || !tray) return;
  showWindow();
  if (window && !window.isDestroyed() && isServerPage(window.webContents.getURL()))
    window.webContents.send("moonagentic.share.ready");
}
function shareFiles(paths: string[]) {
  draftSlot.files(paths);
  offerShare();
}
let openingFiles: string[] = [];
let openingTimer: ReturnType<typeof setTimeout> | undefined;
app.on("open-file", (event, file) => {
  event.preventDefault();
  if (openingFiles.length < 9) openingFiles.push(file);
  clearTimeout(openingTimer);
  openingTimer = setTimeout(() => {
    const paths = openingFiles;
    openingFiles = [];
    shareFiles(paths);
  }, 100);
});
const sleepLease = new SleepLease();
let onBattery: boolean | undefined;
let trayData: TrayData | undefined;
let systemLocked = false;
let interfaceLocked =
  settings.interfaceLocked === true ||
  (typeof settings.lockDeadline === "number" && Date.now() >= settings.lockDeadline);
let lockTimer: ReturnType<typeof setTimeout> | undefined;

function isInterfaceLocked(): boolean {
  if (interfaceLocked) return true;
  if (typeof settings.lockDeadline === "number" && Date.now() >= settings.lockDeadline) {
    interfaceLocked = true;
    settings.interfaceLocked = true;
    saveDesktopSettings();
    for (const tag of notices.keys()) closeDesktopNotice(tag);
    updateTray();
    return true;
  }
  return false;
}

function scheduleLockTimer(): void {
  clearTimeout(lockTimer);
  lockTimer = undefined;
  if (interfaceLocked || typeof settings.lockDeadline !== "number") return;
  const remaining = settings.lockDeadline - Date.now();
  if (remaining <= 0) {
    isInterfaceLocked();
    return;
  }
  lockTimer = setTimeout(
    () => {
      lockTimer = undefined;
      if (!isInterfaceLocked()) scheduleLockTimer();
    },
    Math.max(1, Math.min(2_000_000_000, remaining)),
  );
  lockTimer.unref();
}

/** The interface is shown, or on its way: the status page no longer replaces it. */
let appLoaded = false;
/** Last in-app path and bounds, restored when reopening after tray hibernation. */
let lastPath = "/";
let pendingPath: string | undefined;
// The URL can already be visible while the renderer is still fetching its
// scripts. Keep the last click here until the new page subscribes to opens.
let openReady = false;
let queuedOpen: string | undefined;
let lastBounds: { x: number; y: number; width: number; height: number } | undefined;
let lastMaximized = false;
let hibernateTimer: ReturnType<typeof setTimeout> | undefined;

if (!app.requestSingleInstanceLock()) {
  // MoonAgentic is already running: the one already open shows itself instead.
  app.quit();
} else {
  const files = sharedPaths(process.argv, app.isPackaged);
  if (files) draftSlot.files(files);
  app.on("second-instance", (_event, argv) => {
    const next = sharedPaths(argv, app.isPackaged);
    if (next) shareFiles(next);
    else showWindow();
  });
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
  // Smaller V8 young-gen semi-space cuts idle server RAM (~5 MB) and speeds cold startup.
  nodeArgs: ["--max-semi-space-size=2"],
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
  topProcesses: process.platform === "win32" ? windowsTopProcesses : posixTopProcesses,
});

/** Snapshot of Electron's own processes, called only on crashes or hangs (0 idle cost). */
function appMetricsNote(): string {
  try {
    const summary = formatAppMetrics(app.getAppMetrics());
    return summary ? ` · ${summary}` : "";
  } catch {
    return "";
  }
}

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
      ...(temporarySettings ? { temporarySettings: true } : {}),
      sleepPolicy: settings.sleepPolicy ?? "always",
      update: updater.state,
    },
  });
}

/** What the server asks, once the user did from one of their devices. */
function fromServer(message: unknown): void {
  const parsed = parseServerIpcMessage(message);
  if (!parsed) return;
  switch (parsed.moon) {
    case "share.scope":
      scopes.get(parsed.nonce)?.(parsed.root);
      return;
    case "activity":
      trayData = parsed;
      applySleepSetting();
      updateTray();
      return;
    case "hello":
      report();
      return;
    case "check":
      if (canUpdate) void updater.check();
      else report();
      return;
    case "install":
      void installUpdate(parsed.version);
      return;
    case "settings":
      if (parsed.openAtLogin !== undefined && loginItemSupported()) {
        app.setLoginItemSettings({ openAtLogin: parsed.openAtLogin, ...loginItemOptions() });
      }
      if (parsed.preventSleep !== undefined || parsed.sleepPolicy)
        setPreventSleep(parsed.preventSleep ?? settings.preventSleep, parsed.sleepPolicy);
      else if (parsed.retrySave && temporarySettings) saveDesktopSettings();
      updateTray();
      report();
      return;
    case "notice.show": {
      // While the interface is loaded, it handles notifications (and knows foreground focus).
      if (window && !window.isDestroyed() && appLoaded) return;
      if (!settings.notificationsEnabled) return;
      if (parsed.mutedAs && settings.mutedProjects?.includes(parsed.mutedAs)) return;
      void showDesktopNotice(parsed.notice);
      return;
    }
    case "notice.close":
      closeDesktopNotice(parsed.tag);
      return;
  }
}

/**
 * Replaces the app with the installer downloaded and checked. The server and its agents stop
 * first: Windows keeps a running program's files locked, the installer could not write them.
 * The installer runs silent, in the same folder, and starts MoonAgentic again once done.
 */
async function installUpdate(expected: string): Promise<void> {
  if (installing) return;
  if (updater.state.state !== "ready" || updater.state.version !== expected) {
    updater.fail("La version prête a changé. Vérifie la nouvelle version avant de confirmer.");
    return;
  }
  try {
    const fs = statfsSync(path.dirname(process.execPath));
    if (fs.bavail * fs.bsize < (updater.state.size ?? 0)) {
      updater.fail(
        "Espace disque insuffisant pour déployer la mise à jour. Libère de la place et réessaie.",
      );
      return;
    }
  } catch {
    /* No estimate on this volume. The backup and installer checks still apply. */
  }
  // Held: a look that ends while the server stops must not remove it before it starts.
  const installer = process.platform === "win32" ? updater.hold() : undefined;
  if (!installer) {
    updater.fail("Aucun installeur prêt sur cet ordinateur.");
    return;
  }
  installing = true;
  // Verify on disk before stopping the server (fast fail without interrupting active agents),
  // then re-verify right after `server.stop()` to keep the pre-spawn TOCTOU window minimal.
  const preCheck = await updater.verifyHeld();
  if (!preCheck.ok) {
    installing = false;
    blackBox.updateFailed(preCheck.reason);
    updater.fail(preCheck.reason);
    return;
  }
  blackBox.updating(updater.state.version ?? "une nouvelle version");
  keepAwakeDuringUpdate();
  await server.stop();
  const postCheck = await updater.verifyHeld();
  if (!postCheck.ok) {
    installing = false;
    blackBox.updateFailed(postCheck.reason);
    updater.fail(postCheck.reason);
    server.start();
    return;
  }
  const { file, args, options } = installerSpawn(postCheck.file, path.dirname(process.execPath));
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
  if (
    process.platform !== "win32" ||
    !settings.preventSleep ||
    (settings.sleepPolicy ?? "always") !== "always"
  )
    return;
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
  // When launched hidden (login item / `--hidden`), skip creating a BrowserWindow until opened:
  // the server relays notifications directly over IPC so renderer/GPU stay unloaded.
  // On first hidden launch after upgrading from a build that hadn't synced notification prefs yet,
  // load hidden once so localStorage syncs to settings.json, then hibernate.
  if (!openedAtLogin || draftSlot.offer()) {
    createWindow(true);
  } else if (settings.notificationsEnabled === undefined) {
    createWindow(false);
    scheduleHibernate();
  }
  openBlackBox();
  try {
    systemLocked = powerMonitor.getSystemIdleState(1) === "locked";
  } catch {
    /* Platform does not report lock state. */
  }
  readPower();
  applySleepSetting();
  createTray();
  scheduleLockTimer();
  if (settings.mutedOverflow) warnMuteLimit();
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
  const powerEvent = (phase: "suspend" | "resume") => {
    if (window && !window.isDestroyed() && isServerPage(window.webContents.getURL()))
      window.webContents.send("moonagentic.power", phase);
  };
  powerMonitor.on("suspend", () => {
    powerEvent("suspend");
    blackBox.note("L'ordinateur se met en veille.", true);
  });
  powerMonitor.on("resume", () => {
    powerEvent("resume");
    readPower();
    applySleepSetting();
    updateTray();
    blackBox.note("L'ordinateur sort de veille.");
  });
  powerMonitor.on("lock-screen", () => {
    systemLocked = true;
    for (const tag of notices.keys()) closeDesktopNotice(tag);
    updateTray();
    blackBox.note("Session verrouillée.");
  });
  powerMonitor.on("unlock-screen", () => {
    systemLocked = false;
    updateTray();
    blackBox.note("Session déverrouillée.");
  });
  powerMonitor.on("on-battery", () => {
    onBattery = true;
    applySleepSetting();
    updateTray();
    blackBox.note("Alimentation sur batterie.");
  });
  powerMonitor.on("on-ac", () => {
    onBattery = false;
    applySleepSetting();
    updateTray();
    blackBox.note("Alimentation sur secteur.");
  });
  powerMonitor.on("thermal-state-change", (details) => {
    if (details.state === "fair" || details.state === "serious" || details.state === "critical") {
      blackBox.note(`État thermique système : ${details.state}.`);
    }
  });
  powerMonitor.on("speed-limit-change", (details) => {
    if (details.limit < 100) {
      blackBox.note(`Processeur bridé par le système : ${details.limit} %.`);
    }
  });
  powerMonitor.on("shutdown", () => blackBox.stop("l'ordinateur s'arrête"));
  if (process.platform === "win32" && !sessionSentinel) {
    // Electron only emits `session-end` on a native window (HWND) on Windows. A zero-content
    // BaseWindow spawns no Chromium renderer/GPU process yet catches WM_ENDSESSION even when
    // launched `--hidden` or after tray hibernation.
    sessionSentinel = new BaseWindow({
      show: false,
      width: 0,
      height: 0,
      skipTaskbar: true,
      focusable: false,
    });
    sessionSentinel.on("session-end", () =>
      blackBox.stop("Windows s'arrête, redémarre ou ferme la session"),
    );
  }
}

/** Last live server origin (tracks ephemeral port assignment when `MOONAGENTIC_PORT=0`). */
let activeOrigin: string | undefined = PORT > 0 ? `http://127.0.0.1:${PORT}` : undefined;

const currentOrigin = () => serverOriginOf(server.state, PORT, activeOrigin);

/** The address with the token kept in the data folder now: it changes when renewed. */
function appUrl(routePath = "/"): string | undefined {
  let token: string | undefined;
  try {
    token = readFileSync(path.join(dataDir, "token"), "utf8").trim() || undefined;
  } catch {
    token = undefined;
  }
  return buildAppUrl({
    state: server.state,
    configuredPort: PORT,
    lastOrigin: activeOrigin,
    token,
    routePath,
  });
}

const isServerPage = (url: string) => isServerOrigin(url, currentOrigin());

function cancelHibernate(): void {
  if (hibernateTimer !== undefined) {
    clearTimeout(hibernateTimer);
    hibernateTimer = undefined;
  }
}

function rememberWindow(): void {
  if (!window || window.isDestroyed()) return;
  lastMaximized = window.isMaximized();
  lastBounds = window.getNormalBounds();
}

function hibernateWindow(): void {
  hibernateTimer = undefined;
  if (quitting || !window || window.isDestroyed() || window.isVisible()) return;
  // Bounds & maximized state were already captured in the `close` handler while visible;
  // re-reading `isMaximized()` on a hidden window can clobber `lastMaximized` to false.
  const dying = window;
  window = undefined;
  appLoaded = false;
  dying.destroy();
  void session.defaultSession.clearCache().catch(() => undefined);
  void session.defaultSession.clearCodeCaches({}).catch(() => undefined);
}

function scheduleHibernate(): void {
  cancelHibernate();
  if (TRAY_HIBERNATE_MS <= 0 || quitting) return;
  hibernateTimer = setTimeout(hibernateWindow, TRAY_HIBERNATE_MS);
  hibernateTimer.unref();
}

function createWindow(show: boolean, initialPath?: string): void {
  cancelHibernate();
  const created = new BrowserWindow({
    ...(lastBounds
      ? { x: lastBounds.x, y: lastBounds.y, width: lastBounds.width, height: lastBounds.height }
      : { width: 1280, height: 840 }),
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
      // Throttle background JS/timers when hidden or minimized: RFC 6455 WebSocket pong is
      // answered natively by Chromium's Network Service, and notifications relay over IPC.
      backgroundThrottling: true,
    },
  });
  window = created;
  openReady = false;
  queuedOpen = undefined; // A recreated window loads pendingPath directly.
  if (lastMaximized && show) created.maximize();
  const contents = created.webContents;
  const childWindowOptions: Electron.BrowserWindowConstructorOptions = {
    width: 1180,
    height: 820,
    minWidth: 360,
    minHeight: 480,
    title: "MoonAgentic",
    backgroundColor: "#111113",
    autoHideMenuBar: true,
    icon: path.join(assets, "icon.png"),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true,
    },
  };
  const hardenNavigation = (wc: Electron.WebContents) => {
    wc.setWindowOpenHandler(({ url }) => {
      const decision = decideWindowOpen(url, currentOrigin());
      if (decision.action === "external") {
        void shell.openExternal(decision.url);
        return { action: "deny" };
      }
      if (decision.action === "child-window") {
        return { action: "allow", overrideBrowserWindowOptions: childWindowOptions };
      }
      return { action: "deny" };
    });
    wc.on("did-create-window", (child) => {
      hardenNavigation(child.webContents);
    });
    wc.on("will-navigate", (event, url) => {
      if (isServerPage(url)) return;
      event.preventDefault();
      if (/^https?:/i.test(url)) void shell.openExternal(url);
    });
    wc.on("will-redirect", (event, url, _isInPlace, isMainFrame) => {
      if (!isMainFrame || isServerPage(url)) return;
      event.preventDefault();
    });
    wc.on("will-attach-webview", (event) => {
      event.preventDefault();
    });
  };
  hardenNavigation(contents);
  contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (window === created && isMainFrame && !isSameDocument) openReady = false;
  });
  const rememberPath = (url: string) => {
    if (window !== created || !isServerPage(url)) return;
    try {
      lastPath = new URL(url).pathname || "/";
      // A late event from the previous request, including removal of its
      // token fragment, must not consume a newer destination before startup.
      if (lastPath === pendingPath || openReady) pendingPath = undefined;
    } catch {
      // ignore malformed URL
    }
  };
  contents.on("did-navigate", (_event, url) => rememberPath(url));
  contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
    if (isMainFrame) rememberPath(url);
  });
  contents.session.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(allowPermission(permission, details, wc.getURL(), currentOrigin()));
  });
  contents.session.setPermissionCheckHandler((wc, permission, requestingOrigin, details) =>
    allowPermission(
      permission,
      {
        isMainFrame: details.isMainFrame,
        requestingUrl: details.requestingUrl || requestingOrigin,
        securityOrigin: details.securityOrigin || requestingOrigin,
      },
      wc?.getURL() ?? "",
      currentOrigin(),
    ),
  );
  // The server can go down between saying it is ready and the page loading: the status page
  // comes back, and the interface is loaded again once the server is ready.
  contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    // -3 is a load replaced by another one, not a failure.
    if (window !== created || !isMainFrame || code === -3 || !isServerPage(url)) return;
    crashLog.write(`[renderer] échec chargement (${code}) : ${description || "erreur inconnue"}`);
    appLoaded = false;
    if (server.state.kind === "ready") setTimeout(() => showStatus(server.state), 1_000);
    else showStatus(server.state);
  });
  contents.on("preload-error", (_event, preloadPath, error) => {
    const file = path.basename(preloadPath);
    crashLog.write(`[preload] erreur (${file}) : ${formatDesktopError(error)}`);
    blackBox.note(`[preload] erreur (${file})`);
  });
  const consoleErrTimes: number[] = [];
  let lastConsoleErr = { key: "", at: 0 };
  contents.on("console-message", (details) => {
    if (details.level !== "error") return;
    // Redact before slicing so a secret cut across char 300 cannot bypass token patterns.
    const msg = redactDesktopLine(details.message.trim()).slice(0, 300);
    if (!msg) return;
    const at = Date.now();
    while (consoleErrTimes.length > 0 && at - consoleErrTimes[0]! > 60_000) consoleErrTimes.shift();
    if (consoleErrTimes.length >= 10) return;
    if (lastConsoleErr.key === msg && at - lastConsoleErr.at < 15_000) return;
    consoleErrTimes.push(at);
    lastConsoleErr = { key: msg, at };
    const src = details.sourceId
      ? ` (${details.sourceId.split(/[?#]/)[0]}:${details.lineNumber})`
      : "";
    crashLog.write(`[console] ${msg}${src}`);
  });
  let unresponsiveAt: number | undefined;
  created.on("unresponsive", () => {
    unresponsiveAt = Date.now();
    const line = `[renderer] fenêtre figée (unresponsive)${appMetricsNote()}`;
    crashLog.write(line);
    blackBox.note(line);
  });
  created.on("responsive", () => {
    const elapsed =
      unresponsiveAt !== undefined ? ` après ${lasted(Date.now() - unresponsiveAt)}` : "";
    unresponsiveAt = undefined;
    const line = `[renderer] fenêtre débloquée${elapsed}`;
    crashLog.write(line);
    blackBox.note(line);
  });
  const sendVisible = (visible: boolean) => {
    if (created.isDestroyed()) return;
    if (isServerPage(created.webContents.getURL())) {
      created.webContents.send("moonagentic.visible", visible);
    }
  };
  // Covers hidden starts where the window starts hidden without a `hide` event.
  contents.on("did-finish-load", () =>
    sendVisible(!created.isDestroyed() && created.isVisible() && !created.isMinimized()),
  );
  created.on("hide", () => sendVisible(false));
  created.on("minimize", () => sendVisible(false));
  created.on("show", () => {
    cancelHibernate();
    sendVisible(true);
  });
  created.on("restore", () => sendVisible(true));
  created.on("closed", () => {
    cancelHibernate();
    if (window === created) {
      window = undefined;
      appLoaded = false;
    }
  });
  // Windows ends the session (restart, shutdown, sign-out): an end the box was told of.
  created.on("session-end", () => blackBox.stop("Windows s'arrête, redémarre ou ferme la session"));
  created.on("close", (event) => {
    if (quitting) return;
    // Closing only hides it: the agents keep working, the tray icon brings it back.
    event.preventDefault();
    rememberWindow();
    created.hide();
    scheduleHibernate();
    backgroundHint();
  });
  pendingPath = initialPath ?? pendingPath ?? lastPath;
  showStatus(server.state);
}

/** Shown notices, kept by tag: one replaces the last, and a click still reaches its handler. */
const notices = new Map<string, Notification>();

/** Only the interface asks: its window's main frame, not a status page nor another site. */
const fromInterface = (event: Pick<IpcMainEvent, "senderFrame">) =>
  isTrustedInterfaceIpc({
    hasWindow: !!window,
    windowDestroyed: window?.isDestroyed() ?? true,
    senderFrame: event.senderFrame,
    mainFrame: window?.webContents.mainFrame,
    serverOrigin: currentOrigin(),
  });

type NoticeResult = "unsupported" | "requested" | "shown" | "failed";

async function showDesktopNotice(notice: DesktopNotice): Promise<NoticeResult> {
  if (!Notification.isSupported()) return "unsupported";
  try {
    notices.get(notice.tag)?.close();
    const shown = new Notification({
      ...screenNotice(notice, systemLocked || isInterfaceLocked()),
      icon: path.join(assets, "icon.png"),
    });
    notices.set(notice.tag, shown);
    const forget = () => {
      if (notices.get(notice.tag) === shown) notices.delete(notice.tag);
    };
    return await new Promise<NoticeResult>((resolve) => {
      // Some platforms never acknowledge show(). A request alone is no delivery receipt.
      const timeout = setTimeout(() => resolve("requested"), 2000);
      const finish = (result: NoticeResult) => {
        clearTimeout(timeout);
        resolve(result);
      };
      const failed = () => {
        forget();
        finish("failed");
      };
      shown.once("failed", failed);
      shown.once("show", () => finish("shown"));
      shown.once("close", () => {
        forget();
        finish("requested");
      });
      shown.once("click", () => {
        forget();
        finish("shown");
        showWindow(notice.threadId || undefined);
      });
      try {
        shown.show();
      } catch {
        failed();
      }
    });
  } catch {
    return "failed";
  }
}

function closeDesktopNotice(tag: string): void {
  notices.get(tag)?.close();
  notices.delete(tag);
}

ipcMain.handle("moonagentic.notice.show", (event, value: unknown) => {
  const notice = readNotice(value);
  if (!notice || !fromInterface(event)) return "failed";
  return showDesktopNotice(notice);
});

ipcMain.on("moonagentic.open.ready", (event) => {
  if (!fromInterface(event)) return;
  openReady = true;
  const target = queuedOpen;
  queuedOpen = undefined;
  if (target) event.sender.send("moonagentic.open", target);
});

ipcMain.on("moonagentic.notice.close", (event, tag: unknown) => {
  const validTag = validateNoticeCloseTag(tag);
  if (!validTag || !fromInterface(event)) return;
  closeDesktopNotice(validTag);
});

// Single-use view data for the main window. Never filesystem paths, web storage,
// arbitrary navigation or commands. Do not retain it across a server change.
let viewBeforeSleep: { origin: string; value: string } | undefined;
ipcMain.on("moonagentic.view.save", (event, value: unknown) => {
  if (!fromInterface(event)) return;
  const origin = currentOrigin();
  viewBeforeSleep =
    origin && typeof value === "string" && value.length <= 64 * 1024
      ? { origin, value }
      : undefined;
});
ipcMain.handle("moonagentic.view.take", (event) => {
  if (!fromInterface(event)) return;
  const view = viewBeforeSleep;
  viewBeforeSleep = undefined;
  return view && view.origin === currentOrigin() ? view.value : undefined;
});
ipcMain.handle("moonagentic.share.peek", (event) =>
  fromInterface(event) && !systemLocked && !isInterfaceLocked() ? draftSlot.offer() : undefined,
);
ipcMain.on("moonagentic.share.drop", (event, files: unknown) => {
  if (
    !fromInterface(event) ||
    systemLocked ||
    isInterfaceLocked() ||
    !Array.isArray(files) ||
    files.length > 9 ||
    !files.every((f) => typeof f === "string")
  )
    return;
  shareFiles(files);
});
ipcMain.on("moonagentic.share.cancel", (event, id: unknown) => {
  if (fromInterface(event) && typeof id === "string") draftSlot.clear(id);
});
ipcMain.handle(
  "moonagentic.share.read",
  async (event, id: unknown, projectId: unknown, expected: unknown) => {
    if (
      !fromInterface(event) ||
      systemLocked ||
      isInterfaceLocked() ||
      typeof id !== "string" ||
      typeof projectId !== "string" ||
      projectId.length > 200 ||
      (expected !== undefined && typeof expected !== "string")
    )
      return { error: "Sélection inaccessible." };
    const result = await draftSlot.inspect(id, projectId, shareScope, expected);
    if (!fromInterface(event) || systemLocked || isInterfaceLocked())
      return { error: "Session verrouillée." };
    return result;
  },
);
ipcMain.on("moonagentic.interface.locked", (event, value: unknown, deadline?: unknown) => {
  if (!fromInterface(event) || typeof value !== "boolean") return;
  interfaceLocked = value;
  const validDeadline =
    typeof deadline === "number" && Number.isFinite(deadline) && deadline > 0
      ? deadline
      : undefined;
  const deadlineChanged =
    deadline === null
      ? settings.lockDeadline !== undefined
      : deadline !== undefined && validDeadline !== settings.lockDeadline;
  const lockChanged = settings.interfaceLocked !== value;
  settings.interfaceLocked = value;
  if (deadline === null) delete settings.lockDeadline;
  else if (validDeadline !== undefined) settings.lockDeadline = validDeadline;
  if (lockChanged || deadlineChanged) saveDesktopSettings();
  scheduleLockTimer();
  if (value) for (const tag of notices.keys()) closeDesktopNotice(tag);
  updateTray();
});
ipcMain.on("moonagentic.notice.prefs", (event, value: unknown) => {
  if (!fromInterface(event)) return;
  const prefs = readNotificationPrefs(value);
  if (!prefs) return;
  const prevMuted = settings.mutedProjects ?? [];
  const sameMuted =
    prevMuted.length === prefs.mutedProjects.length &&
    prevMuted.every((id, i) => id === prefs.mutedProjects[i]);
  if (
    settings.notificationsEnabled === prefs.enabled &&
    sameMuted &&
    settings.mutedOverflow === prefs.mutedOverflow
  )
    return;
  settings.notificationsEnabled = prefs.enabled;
  settings.mutedProjects = prefs.mutedProjects;
  settings.mutedOverflow = prefs.mutedOverflow;
  saveDesktopSettings();
  if (prefs.mutedOverflow) warnMuteLimit();
  updateTray();
});

function warnMuteLimit(): void {
  void dialog
    .showMessageBox({
      type: "warning",
      message: "Notifications en arrière-plan suspendues",
      detail: `Le bureau accepte jusqu’à ${MAX_MUTED_PROJECTS} projets en sourdine. Réduis cette liste pour réactiver les notifications en arrière-plan.`,
      buttons: ["Compris"],
    })
    .catch(() => undefined);
}

function showStatus(state: ServerState): void {
  // A server that cannot start any more says why in the window, even after the app showed.
  if (state.kind === "failed") appLoaded = false;
  if (!window || window.isDestroyed() || appLoaded) return;
  if (state.kind === "ready") {
    appLoaded = true;
    const target = pendingPath ?? lastPath;
    queuedOpen = undefined;
    openReady = false;
    void window.loadURL(appUrl(target) ?? state.url);
    return;
  }
  void window.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(statusPage(state, logDir))}`,
  );
}

function showWindow(threadId?: string): void {
  cancelHibernate();
  const threadPath =
    threadId === "/planner"
      ? "/planner"
      : threadId
        ? `/t/${encodeURIComponent(threadId)}`
        : undefined;
  if (!window || window.isDestroyed()) {
    createWindow(true, threadPath);
    return;
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  if (threadId) {
    pendingPath = threadPath;
    if (appLoaded && isServerPage(window.webContents.getURL())) {
      if (openReady) window.webContents.send("moonagentic.open", threadId);
      else queuedOpen = threadId;
    } else if (appLoaded && threadPath) {
      queuedOpen = undefined;
      const target = appUrl(threadPath);
      if (target) void window.loadURL(target);
    }
  }
}

function backgroundHint(): void {
  if (settings.backgroundHintShown || !Notification.isSupported()) return;
  settings.backgroundHintShown = true;
  saveDesktopSettings();
  new Notification({
    title: "MoonAgentic tourne toujours",
    body: "Tes agents continuent. L'icône près de l'horloge rouvre la fenêtre ou quitte MoonAgentic.",
  }).show();
}

function stateChanged(state: ServerState): void {
  if (state.kind !== "ready") {
    trayData = undefined;
    viewBeforeSleep = undefined;
    applySleepSetting();
  }

  if (state.kind === "ready") {
    const nextOrigin = serverOriginOf(state, PORT);
    if (nextOrigin && nextOrigin !== activeOrigin) {
      activeOrigin = nextOrigin;
      // Ephemeral port changed across restart: reload the window on the new origin.
      appLoaded = false;
    }
  }
  if (state.kind === "restarting" || state.kind === "failed") {
    blackBox.note(`Serveur ${SERVER_WORDS[state.kind]} : ${state.reason}`);
  }
  showStatus(state);
  updateTray();
}

let warningOpen = false;
function saveDesktopSettings(): void {
  const previous = temporarySettings;
  temporarySettings = !writeSettings(settingsFile, settings);
  if (previous !== temporarySettings) {
    updateTray();
    // Saving from the native dialog or the tray must update connected
    // screens too. No previous toggle value is replayed during a retry.
    report();
  }
  if (!temporarySettings || warningOpen) return;
  warningOpen = true;
  void dialog
    .showMessageBox({
      type: "warning",
      message: "Réglages valables pour cette session seulement",
      detail:
        "Impossible d’enregistrer les réglages du bureau. Vérifie l’espace libre et les droits du dossier de profil, puis réessaie.",
      buttons: ["Réessayer", "Plus tard"],
      defaultId: 0,
      cancelId: 1,
    })
    .then(({ response }) => {
      warningOpen = false;
      if (response === 0 && temporarySettings && !quitting) saveDesktopSettings();
    })
    .catch(() => {
      warningOpen = false;
    });
}

function setPreventSleep(on: boolean, policy?: SleepPolicy): void {
  if (policy) settings.sleepPolicy = policy;
  settings.preventSleep = on;
  saveDesktopSettings();
  applySleepSetting();
}

function readPower() {
  try {
    onBattery = powerMonitor.isOnBatteryPower();
  } catch {
    onBattery = undefined;
  }
}
function applySleepSetting(): void {
  const needed =
    !quitting &&
    shouldStayAwake(settings.preventSleep, settings.sleepPolicy, !!trayData?.active, onBattery);
  sleepLease.update(needed, powerSaveBlocker, process.platform);
}

function activityItems(): MenuItemConstructorOptions[] {
  const rows = trayRows(trayData, systemLocked || isInterfaceLocked());
  return rows.map(({ label, target }, index) => ({
    label,
    enabled: !!target,
    click: () => {
      // A native menu may have been open while the server resolved the decision.
      const current = trayRows(trayData, systemLocked || isInterfaceLocked())[index];
      if (target && current?.target === target && server.state.kind === "ready") showWindow(target);
    },
  }));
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
  const locked = systemLocked || isInterfaceLocked();
  const label = stateLabel(server.state, serverPortOf(server.state, PORT, activeOrigin));
  tray.setToolTip(`MoonAgentic · ${label}`);
  const ready = server.state.kind === "ready";
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Ouvrir MoonAgentic", click: () => showWindow() },
      {
        label: "Préparer un brouillon",
        enabled: ready && !locked,
        submenu: [
          {
            label: "À partir de fichiers…",
            click: async () => {
              if (systemLocked || isInterfaceLocked()) return;
              const result = await dialog.showOpenDialog({
                title: "Fichiers du projet",
                properties: ["openFile", "multiSelections"],
              });
              if (!result.canceled && !systemLocked && !isInterfaceLocked())
                shareFiles(result.filePaths);
            },
          },
          {
            label: "Avec le texte du presse-papiers",
            click: async () => {
              if (systemLocked || isInterfaceLocked()) return;
              const content = await clipboard.readText().catch(() => "");
              if (systemLocked || isInterfaceLocked()) return;
              draftSlot.text(content);
              offerShare();
            },
          },
        ],
      },
      { label, enabled: false },
      ...(ready ? activityItems() : []),
      { type: "separator" },
      {
        label: "Ouvrir dans le navigateur",
        enabled: ready && !locked,
        click: () => {
          if (systemLocked || isInterfaceLocked()) return;
          const url = appUrl();
          if (url) void shell.openExternal(url);
        },
      },
      ...loginItemMenu(),
      ...(temporarySettings
        ? [
            {
              label: "Réglages temporaires · Réessayer d’enregistrer",
              click: saveDesktopSettings,
            },
          ]
        : []),
      ...(settings.mutedOverflow
        ? [
            {
              label: "Notifications en arrière-plan suspendues",
              click: warnMuteLimit,
            },
          ]
        : []),
      {
        label: "Empêcher la mise en veille",
        type: "checkbox",
        checked: settings.preventSleep,
        click: (item) => {
          setPreventSleep(item.checked);
          updateTray();
          report();
        },
      },
      { type: "separator" },
      {
        label: "Quand empêcher la veille",
        submenu: (Object.keys(sleepPolicies) as SleepPolicy[]).map((policy) => ({
          label: sleepPolicies[policy],
          type: "radio" as const,
          checked: policy === (settings.sleepPolicy ?? "always"),
          click: () => {
            setPreventSleep(settings.preventSleep, policy);
            updateTray();
            report();
          },
        })),
      },
      ...(!locked
        ? [
            {
              label: sleepReason(
                settings.preventSleep,
                settings.sleepPolicy,
                !!trayData?.active,
                onBattery,
              ),
              enabled: false,
            },
          ]
        : []),
      { label: "Redémarrer le serveur", click: () => void server.restart() },
      { label: "Ouvrir le dossier des journaux", click: () => void shell.openPath(logDir) },
      { type: "separator" },
      { label: "Quitter MoonAgentic", click: () => app.quit() },
    ]),
  );
}

app.on("render-process-gone", (_event, webContents, details) => {
  const line = `[renderer] processus arrêté : reason=${details.reason} exitCode=${details.exitCode}${appMetricsNote()}`;
  crashLog.write(line);
  blackBox.note(line);
  if (!window || window.isDestroyed() || window.webContents !== webContents) return;
  appLoaded = false;
  if (window.isVisible()) showStatus(server.state);
  else hibernateWindow();
});
app.on("child-process-gone", (_event, details) => {
  if (details.reason === "clean-exit") return;
  const label =
    details.serviceName || details.name ? ` name=${details.serviceName || details.name}` : "";
  const line = `[child] processus arrêté : type=${details.type}${label} reason=${details.reason} exitCode=${details.exitCode}${appMetricsNote()}`;
  crashLog.write(line);
  blackBox.note(line);
});
app.on("activate", () => showWindow());
// Closing hides (and later hibernates) the window without quitting the tray app.
app.on("window-all-closed", () => undefined);
app.on("before-quit", (event) => {
  cancelHibernate();
  clearTimeout(lockTimer);
  lockTimer = undefined;
  if (sessionSentinel && !sessionSentinel.isDestroyed()) {
    sessionSentinel.destroy();
    sessionSentinel = undefined;
  }
  blackBox.stop("MoonAgentic quitté");
  const stopping = quitting;
  quitting = true;
  applySleepSetting();
  if (server.state.kind === "stopped") return;
  // Agents are stopped before the app ends, so none is left running unseen.
  event.preventDefault();
  if (!stopping) void server.stop().then(() => app.quit());
});
