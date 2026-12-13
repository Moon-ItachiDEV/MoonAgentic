import { readingText } from "../i18n/messages/reading.ts";
import { stamp } from "../i18n/locale.ts";
import { useEffect, useRef, useState } from "react";
import { connection } from "../connection.ts";
import { appLock } from "../app-lock.ts";
import { registration } from "../notifications.ts";
import { offlinePrefix, purgeReports, sealReport, shelf, shellName } from "./offline.ts";

export function OfflineCopy({ body, threadId }: { body: string; threadId: string }) {
  const [minutes, setMinutes] = useState(60);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<{ at: number; until: number; id: string }>();
  const field = useRef<HTMLInputElement>(null);
  const supported =
    window.isSecureContext &&
    "serviceWorker" in navigator &&
    "caches" in window &&
    !!window.crypto?.subtle;
  useEffect(() => {
    if (!saved) return;
    const refresh = () => {
      if (Date.now() >= saved.until || !localStorage.getItem(offlinePrefix + saved.id)) {
        purgeReports();
        setSaved(undefined);
      }
    };
    const timer = setTimeout(refresh, Math.max(1, saved.until - Date.now() + 1));
    window.addEventListener("storage", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("storage", refresh);
    };
  }, [saved]);
  async function save() {
    const state = connection.getState();
    const thread = state.threads.find((t) => t.id === threadId);
    if (!thread) return;
    const input = field.current!;
    const phrase = input.value;
    input.value = "";
    setError("");
    setBusy(true);
    try {
      if (!supported || !(await registration())) throw new Error(readingText("unsupported"));
      // Only the three static reader files are cached, never an app response.
      const cache = await caches.open(shellName);
      await cache.addAll(
        [shelf, "/lecture.js", "/lecture.css"].map(
          (url) => new Request(url, { cache: "reload", credentials: "omit" }),
        ),
      );
      const copy = await sealReport(
        { projectId: thread.projectId, title: thread.title, body },
        phrase,
        minutes,
      );
      const fresh = connection.getState();
      if (
        !input.isConnected ||
        appLock.locked() ||
        fresh.status !== "open" ||
        !fresh.ready ||
        !fresh.projects.some((p) => p.id === thread.projectId && !p.locked) ||
        !fresh.threads.some((t) => t.id === threadId && t.projectId === thread.projectId)
      )
        throw new Error(readingText("missingProject"));
      purgeReports();
      localStorage.setItem(offlinePrefix + copy.id, JSON.stringify(copy));
      setSaved({ id: copy.id, at: copy.at, until: copy.until });
    } catch (e) {
      setError(
        e instanceof Error && !(e instanceof DOMException || e instanceof TypeError)
          ? e.message
          : readingText("unavailable"),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="detail-card">
      <summary>{readingText("keep")}</summary>
      <p>{readingText("encryption")}</p>
      <small>{readingText("readerAdd")}</small>
      {!supported ? (
        <p>{readingText("readerNeeds")}</p>
      ) : saved ? (
        <>
          <p role="status">{readingText("copyDates", stamp(saved.at), stamp(saved.until))}</p>
          <button
            className="b2 soft press"
            onClick={() => {
              try {
                localStorage.removeItem(offlinePrefix + saved.id);
                setSaved(undefined);
              } catch {
                setError(readingText("eraseFailed"));
              }
            }}
          >
            {readingText("erase")}
          </button>
        </>
      ) : (
        <>
          <label>
            {readingText("expires")}
            <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
              <option value={15}>{readingText("quarterHour")}</option>
              <option value={60}>{readingText("hour")}</option>
              <option value={240}>{readingText("fourHours")}</option>
              <option value={480}>{readingText("eightHours")}</option>
            </select>
          </label>
          <label>
            {readingText("pass")}
            <input
              autoComplete="new-password"
              type="password"
              ref={field}
              minLength={12}
              maxLength={256}
              placeholder={readingText("length")}
            />
          </label>
          <button className="b2 ink press" disabled={busy} onClick={() => void save()}>
            {busy ? readingText("encrypting") : readingText("encrypt")}
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <a className="detail-link" href={shelf} target="_blank" rel="noopener noreferrer">
        {readingText("offline")}
      </a>
    </details>
  );
}
