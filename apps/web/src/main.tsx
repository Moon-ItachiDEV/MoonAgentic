import { applyLanguage } from "./i18n/locale.ts";
import { watchFocus } from "./access/focus.ts";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/newsreader/opsz.css";
import "./v2/tokens.css";
import "./v2/app.css";
import "./v2/details.css";
import "./v2/wide.css";
import "./v2/real.css";
import "./v2/thread.css";
import "./v2/projet.css";
import "./v2/fenetres.css";
import "./v2/parametres.css";
import "./v2/maj.css";
import "./v2/reading.css";
import { startDisplay } from "./access/reading.ts";
import { measureMedia } from "./transfers.ts";
import { watchKeyboard } from "./v2/keyboard.ts";
import { watchTabs } from "./v2/tab-slide.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DesktopSession } from "./DesktopSession.tsx";
import { desktopShell } from "./desktop.ts";
import { App } from "./App.tsx";
import { AppFailed, ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { startUpdateBanner } from "./components/UpdateBanner.tsx";
import { installGlobalErrorHandlers, reportUiError } from "./diagnostics.ts";
import { startNotifications } from "./notifications.ts";
import { startPush } from "./push.ts";
import { applyTheme } from "./theme.ts";
import { watchDevice } from "./v2/use-screen.ts";
import { watchPageVisibility } from "./visibility.ts";

installGlobalErrorHandlers();
measureMedia();
applyTheme();
applyLanguage();
startDisplay();
watchFocus();
watchDevice();
watchTabs();
watchKeyboard();
watchPageVisibility();

const shell = desktopShell();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary fallback={(error, reload) => <AppFailed error={error} reload={reload} />}>
      {shell?.onPower ? (
        <DesktopSession shell={shell}>
          {(view, wakes) => <App restored={view} wakes={wakes} />}
        </DesktopSession>
      ) : (
        <App />
      )}
    </ErrorBoundary>
  </StrictMode>,
);

// What runs beside the page never keeps it from showing: a browser missing one of these
// (an iPhone app on the home screen has its own) loses that part alone.
for (const [name, start] of [
  ["notifications", startNotifications],
  ["push", startPush],
  ["update", startUpdateBanner],
] as const) {
  try {
    start();
  } catch (error) {
    reportUiError(`start.${name}`, error);
  }
}
