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
      if (!supported || !(await registration()))
        throw new Error("Lecture hors ligne indisponible sur cet appareil.");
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
        throw new Error("Projet indisponible.");
      purgeReports();
      localStorage.setItem(offlinePrefix + copy.id, JSON.stringify(copy));
      setSaved({ id: copy.id, at: copy.at, until: copy.until });
    } catch (e) {
      setError(
        e instanceof Error && !(e instanceof DOMException || e instanceof TypeError)
          ? e.message
          : "Copie impossible. Vérifie la connexion et l’espace disponible.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="detail-card">
      <summary>Garder une copie hors ligne</summary>
      <p>
        Cette copie figée reste chiffrée sur cet appareil. La phrase secrète est indispensable pour
        la lire. Sans réseau, un retrait d’accès ou un verrouillage distant ne peut pas l’effacer.
      </p>
      <small>
        Ajoute la liseuse aux favoris avant de partir. Le navigateur peut libérer son stockage. La
        liseuse affiche le texte brut sans ouvrir les liens ni charger les images et les pièces
        jointes.
      </small>
      {!supported ? (
        <p>Un navigateur compatible et une adresse HTTPS ou locale sont nécessaires.</p>
      ) : saved ? (
        <>
          <p role="status">
            Copie créée le {new Date(saved.at).toLocaleString("fr-FR")}. Expiration le{" "}
            {new Date(saved.until).toLocaleString("fr-FR")}.
          </p>
          <button
            className="b2 soft press"
            onClick={() => {
              try {
                localStorage.removeItem(offlinePrefix + saved.id);
                setSaved(undefined);
              } catch {
                setError("Effacement impossible.");
              }
            }}
          >
            Effacer la copie
          </button>
        </>
      ) : (
        <>
          <label>
            Expiration
            <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
              <option value={15}>15 minutes</option>
              <option value={60}>1 heure</option>
              <option value={240}>4 heures</option>
              <option value={480}>8 heures</option>
            </select>
          </label>
          <label>
            Phrase secrète de la copie
            <input
              autoComplete="new-password"
              type="password"
              ref={field}
              minLength={12}
              maxLength={256}
              placeholder="12 caractères minimum"
            />
          </label>
          <button className="b2 ink press" disabled={busy} onClick={() => void save()}>
            {busy ? "Chiffrement…" : "Chiffrer et conserver"}
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <a className="detail-link" href={shelf} target="_blank" rel="noopener noreferrer">
        Ouvrir la liseuse hors ligne
      </a>
    </details>
  );
}
