import { tr } from "../i18n/text.ts";
import { region, useLocale } from "../i18n/locale.ts";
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
function sameVoice(a: SpeechSynthesisVoice, b: SpeechSynthesisVoice) {
  return a.voiceURI === b.voiceURI && a.name === b.name && a.lang === b.lang;
}

function voiceLanguage(lang: string, names?: Intl.DisplayNames) {
  if (!lang) return tr("voiceUnknown");
  try {
    return names?.of(lang) ?? lang;
  } catch {
    // Voice engines sometimes return private names instead of valid language tags.
    return lang;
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
  const { language, region: tag } = useLocale();
  const [chosen, setChosen] = useState<SpeechSynthesisVoice>();
  // Some local engines expose thousands of variants. Mount only one language at a time.
  const groups = useMemo(() => {
    const byLanguage = new Map<string, SpeechSynthesisVoice[]>();
    for (const v of voices) {
      const row = byLanguage.get(v.lang);
      if (row) row.push(v);
      else byLanguage.set(v.lang, [v]);
    }
    return byLanguage;
  }, [voices]);
  const languages = useMemo(() => {
    const names =
      typeof Intl.DisplayNames === "function"
        ? new Intl.DisplayNames(language, { type: "language" })
        : undefined;
    return [...groups.keys()]
      .map((lang) => ({ lang, label: voiceLanguage(lang, names) }))
      .sort((a, b) => a.label.localeCompare(b.label, language));
  }, [groups, language]);
  const voice = chosen
    ? groups.get(chosen.lang)?.find((v) => sameVoice(v, chosen))
    : (tag.startsWith(language + "-") && groups.get(tag)?.[0]) ||
      voices.find((v) => v.lang?.toLowerCase().split(/[-_]/)[0] === language) ||
      voices[0];
  const selectedLanguage =
    chosen && groups.has(chosen.lang) ? chosen.lang : (voice?.lang ?? languages[0]?.lang ?? "");
  const variants = groups.get(selectedLanguage) ?? [];
  useEffect(() => {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const fresh = () => {
      const found = localVoices();
      setVoices((prev) =>
        prev.length === found.length && prev.every((v, i) => sameVoice(v, found[i]!))
          ? prev
          : found,
      );
    };
    synth.addEventListener?.("voiceschanged", fresh);
    fresh();
    return () => synth.removeEventListener?.("voiceschanged", fresh);
  }, []);
  // Some engines provide voices asynchronously without emitting voiceschanged.
  // Stop looking once they appear or after two attempts. Manual retry stays available.
  useEffect(() => {
    if (voices.length || !window.speechSynthesis) return;
    const timers = [300, 1500].map((ms) => window.setTimeout(() => setVoices(localVoices()), ms));
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, [voices.length]);
  const [rate, setRate] = useState(1);
  const [technical, setTechnical] = useState(false);
  const lines = useMemo(() => paragraphs(body, technical), [body, technical, language, tag]);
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
            const verified = voice && localVoices().find((v) => sameVoice(v, voice));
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
    const check = () => {
      if (!valid(threadId)) reader.stop();
    };
    const stop = () => reader.stop();
    const unlock = appLock.subscribe(check);
    const unwatch = connection.subscribe(check);
    window.addEventListener("pagehide", stop);
    update({ index: 0, status: "idle" });
    return () => {
      reader.dispose();
      unlock();
      unwatch();
      window.removeEventListener("pagehide", stop);
    };
  }, [reader, threadId]);
  return (
    <section className="detail-card">
      <h3>Écouter sur cet appareil</h3>
      {!voices.length ? (
        <>
          <p>
            Aucune voix locale vérifiée. Installe une voix hors ligne dans les réglages de
            l’appareil. Aucun texte n’a été envoyé.
          </p>
          <button type="button" className="b2 soft press" onClick={() => setVoices(localVoices())}>
            {tr("retryVoices")}
          </button>
        </>
      ) : (
        <>
          {languages.length > 1 && (
            <label>
              {tr("voiceLanguage")}
              <select
                aria-label={tr("voiceLanguage")}
                value={selectedLanguage}
                onChange={(event) => setChosen(groups.get(event.target.value)?.[0])}
              >
                {languages.map(({ lang, label }) => (
                  <option key={lang} value={lang}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            {tr("voiceLocal")}
            <select
              aria-label={tr("voiceLocal")}
              onChange={(event) => setChosen(variants[Number(event.target.value)])}
              value={voice ? variants.indexOf(voice) : -1}
            >
              {!voice && (
                <option value={-1} disabled>
                  Choisir une voix
                </option>
              )}
              {variants.map((v, i) => (
                <option value={i} key={i}>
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
