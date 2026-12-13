import { region } from "../i18n/locale.ts";
import { useEffect, useMemo, useState } from "react";
import { appLock } from "../app-lock.ts";
import { connection } from "../connection.ts";
import { paragraphs, Reader, type ReadStatus } from "./report.ts";

function localVoices() {
  try {
    return window.speechSynthesis?.getVoices().filter((v) => v.localService === true) ?? [];
  } catch {
    return [];
  }
}
function valid(threadId: string) {
  const state = connection.getState();
  const thread = state.threads.find((t) => t.id === threadId);
  return (
    !appLock.locked() &&
    !!thread &&
    state.ready &&
    state.status !== "unauthorized" &&
    state.projects.some((p) => p.id === thread.projectId && !p.locked)
  );
}
export function ReadAloud({ body, threadId }: { body: string; threadId: string }) {
  const [voices, setVoices] = useState(localVoices);
  const [chosen, setChosen] = useState<string>();
  const voice = chosen
    ? voices.find((v) => v.voiceURI === chosen)
    : (voices.find((v) => /^fr/i.test(v.lang)) ?? voices[0]);
  const [rate, setRate] = useState(1);
  const [technical, setTechnical] = useState(false);
  const lines = useMemo(() => paragraphs(body, technical), [body, technical]);
  const [current, update] = useState<{ index: number; status: ReadStatus }>({
    index: 0,
    status: "idle",
  });
  const reader = useMemo(
    () =>
      new Reader(
        lines,
        {
          speak(text, end, fail) {
            const verified =
              voice &&
              localVoices().find((v) => v.voiceURI === voice.voiceURI && v.name === voice.name);
            if (!verified || !valid(threadId)) {
              fail();
              return;
            }
            const say = new SpeechSynthesisUtterance(text);
            say.voice = verified;
            say.rate = rate;
            say.lang = verified.lang;
            say.onend = end;
            say.onerror = fail;
            window.speechSynthesis.speak(say);
          },
          cancel: () => window.speechSynthesis?.cancel(),
        },
        (index, status) => update({ index, status }),
      ),
    [lines, voice, threadId, rate],
  );
  useEffect(() => {
    const fresh = () => setVoices(localVoices());
    const check = () => {
      if (!valid(threadId)) reader.stop();
    };
    const stop = () => reader.stop();
    const unlock = appLock.subscribe(check);
    const unwatch = connection.subscribe(check);
    window.speechSynthesis?.addEventListener("voiceschanged", fresh);
    window.addEventListener("pagehide", stop);
    update({ index: 0, status: "idle" });
    return () => {
      reader.dispose();
      unlock();
      unwatch();
      window.speechSynthesis?.removeEventListener("voiceschanged", fresh);
      window.removeEventListener("pagehide", stop);
    };
  }, [reader, threadId]);
  return (
    <section className="detail-card">
      <h3>Écouter sur cet appareil</h3>
      {!voices.length ? (
        <p>
          Aucune voix locale vérifiée. Installe une voix hors ligne dans les réglages de l’appareil.
          Aucun texte n’a été envoyé.
        </p>
      ) : (
        <>
          <label>
            Voix locale
            <select
              onChange={(event) => setChosen(event.target.value)}
              value={voice?.voiceURI ?? ""}
            >
              {!voice && <option value="">Choisir une voix</option>}
              {voices.map((v, i) => (
                <option value={v.voiceURI} key={i}>
                  {v.name} · {v.lang}
                </option>
              ))}
            </select>
          </label>
          <label>
            Vitesse
            <select value={rate} onChange={(e) => setRate(Number(e.target.value))}>
              {[0.75, 1, 1.25, 1.5, 2].map((n) => (
                <option key={n} value={n}>
                  {n.toLocaleString(region())} ×
                </option>
              ))}
            </select>
          </label>
          <label className="check-line">
            <input
              type="checkbox"
              checked={technical}
              onChange={(e) => setTechnical(e.target.checked)}
            />
            Lire aussi le code et les tableaux
          </label>
          {lines.length ? (
            <>
              <p role="status">
                Paragraphe {current.index + 1} sur {lines.length} ·{" "}
                {
                  {
                    idle: "À l’arrêt",
                    paused: "En pause",
                    playing: "Lecture",
                    failed: "Voix locale indisponible",
                    done: "Terminé",
                  }[current.status]
                }
              </p>
              <p>{lines[current.index]}</p>
              <div className="detail-actions">
                <button
                  className="b2 soft press"
                  disabled={!current.index}
                  onClick={() => reader.move(-1)}
                >
                  Précédent
                </button>
                {current.status === "playing" ? (
                  <button className="b2 ink press" onClick={() => reader.pause()}>
                    Pause
                  </button>
                ) : (
                  <button className="b2 ink press" disabled={!voice} onClick={() => reader.play()}>
                    {current.status === "paused" ? "Reprendre" : "Écouter"}
                  </button>
                )}
                <button
                  className="b2 soft press"
                  disabled={current.index + 1 >= lines.length}
                  onClick={() => reader.move(1)}
                >
                  Suivant
                </button>
                <button className="b2 soft press" onClick={() => reader.stop()}>
                  Arrêter
                </button>
              </div>
              <small>
                La reprise repart du début du paragraphe. Fermer cette fenêtre arrête la lecture.
              </small>
            </>
          ) : (
            <p>Aucun paragraphe à lire avec ces réglages.</p>
          )}
        </>
      )}
    </section>
  );
}
