import { appText } from "./i18n/messages/app.ts";
import { tr } from "./i18n/text.ts";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLocale } from "./i18n/locale.ts";
import { routeOfPath } from "./router.ts";
import { connection } from "./connection.ts";
import { type DesktopShell } from "./desktop.ts";
import { draftTally } from "./drafts.ts";
import { appLock, shouldLock } from "./app-lock.ts";
import {
  checkpoint,
  parseView,
  restore,
  type Before,
  type WindowView,
  type ReviewView,
  type Restored,
} from "./desktop-resume.ts";

let windowView: WindowView = { pane: true, overview: false, plan: false };
let diff: { thread: string; view: ReviewView } | undefined;
export function trackWindow(view: WindowView) {
  windowView = view;
}
export function trackDiff(thread: string, view: ReviewView) {
  const current = { thread, view };
  diff = current;
  return () => {
    if (diff === current) diff = undefined;
  };
}
function capture() {
  const state = connection.getState();
  const review = diff?.thread === windowView.thread ? diff?.view : undefined;
  return checkpoint(state, { ...windowView, review }, connection.outstanding());
}
const TYPED = ["text", "search", "url", "email", "tel", "number", "textarea"];
/** Whether the page holds words or files that live nowhere else: taken down, it loses them. */
function unsaved() {
  if (draftTally().temporary > 0) return true;
  const fields = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    "#scr input, #scr textarea",
  );
  return [...fields].some((f) => TYPED.includes(f.type) && !f.readOnly && !!f.value.trim());
}
const health = () => {
  const s = connection.getState();
  return s.status === "unauthorized"
    ? "denied"
    : s.ready && s.status === "open"
      ? "ready"
      : s.status === "closed"
        ? "offline"
        : "checking";
};
export function DesktopSession({
  shell,
  children,
}: {
  shell: DesktopShell;
  /** `wakes` counts the returns from sleep: the page may have lived through them. */
  children: (restored: WindowView | undefined, wakes: number) => ReactNode;
}) {
  const en = useLocale().language === "en";
  const access = useSyncExternalStore(connection.subscribe, health);
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const [phase, setPhase] = useState<"opening" | "sleeping" | "checking" | "open">("opening");
  /** Asleep with something unsaved, the page stays, out of sight and out of reach. */
  const [kept, keep] = useState(false);
  const [wakes, woke] = useState(0);
  const [status, setStatus] = useState<Restored>();
  const [dismissed, dismiss] = useState(false);
  const before = useRef<Before | undefined>(undefined);
  const load = useRef<Promise<string | undefined> | undefined>(undefined);
  useEffect(() => {
    let active = true,
      loaded = false,
      started = false;
    const remember = () => {
      if (!connection.getState().ready) return;
      before.current = capture();
      shell.saveView?.(JSON.stringify(before.current));
    };
    const offPower = shell.onPower?.((event) => {
      started = true;
      if (event === "suspend") {
        remember();
        keep(unsaved());
        connection.desktopSleep();
        setPhase("sleeping");
      } else {
        if (!before.current) remember();
        shell.saveView?.(null);
        setPhase("checking");
        connection.desktopResume();
      }
    });
    load.current ??= Promise.resolve()
      .then(() => shell.takeView?.())
      .catch(() => undefined);
    void load.current.then((raw) => {
      if (!active || started) return;
      loaded = true;
      before.current = parseView(raw);
      setPhase(raw ? "checking" : "open");
    });
    const offVisible = shell.onVisible?.((visible) => {
      if (!loaded && !started) return;
      if (!visible) remember();
      else if (connection.getState().ready) {
        before.current = undefined;
        shell.saveView?.(null);
      }
    });
    return () => {
      active = false;
      offPower?.();
      offVisible?.();
    };
  }, [shell]);
  useEffect(() => {
    if (phase !== "checking" || access === "checking" || access === "offline") return;
    const prior = before.current;
    before.current = undefined;
    const s = connection.getState();
    if (access === "ready") {
      if (prior && s.lockPin && shouldLock(appLock.after(), Date.now(), prior.at, prior.at))
        appLock.lock();
      const route = routeOfPath(location.pathname);
      setStatus(
        restore(
          prior,
          s,
          route.name === "thread" ? route.threadId : undefined,
          route.name === "project" ? route.projectId : undefined,
        ),
      );
      dismiss(false);
    } else setStatus(undefined);
    woke((n) => n + 1);
    setPhase("open");
  }, [access, phase]);
  const away = phase !== "open";
  return (
    <>
      {away && (
        <div className="wake-check" role="status">
          {phase === "sleeping" ? (
            en ? (
              "Window sleeping"
            ) : (
              appText("windowAsleep")
            )
          ) : access === "offline" ? (
            <div>
              <p>
                {en
                  ? "Server unavailable. Check the connection before resuming."
                  : appText("serverUnavailableCheckConnectionBefore")}
              </p>
              <div style={{ display: "flex", gap: 8, justifyContent: "center", marginTop: 12 }}>
                <button
                  type="button"
                  className="b2 ink press"
                  onClick={() => connection.desktopResume()}
                >
                  {en ? "Retry" : tr("retry")}
                </button>
                <a className="b2 soft press" href="/lecture.html">
                  {en ? "Offline reader" : appText("offlineReader")}
                </a>
              </div>
            </div>
          ) : en ? (
            appText("checkingAccess")
          ) : (
            appText("checkingAccess2")
          )}
        </div>
      )}
      {(!away || kept) && (
        <div style={{ display: away ? "none" : "contents" }} inert={away}>
          {children(status?.view, wakes)}
        </div>
      )}
      {!away && status && !dismissed && !locked && access === "ready" && (
        <aside className="wake-report" aria-label={en ? "Wake summary" : "Retour de veille"}>
          <div role="status">
            <strong>{en ? "Wake summary" : "Retour de veille"}</strong>
            <p>{status.message}</p>
          </div>
          <button className="b2 soft press" onClick={() => dismiss(true)}>
            {en ? "Got it" : "Compris"}
          </button>
        </aside>
      )}
    </>
  );
}
