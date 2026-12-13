import { useState } from "react";
import { Sheet } from "../v2/Sheet.tsx";
import { mention } from "../commands.ts";
import { dictationSupported } from "../dictation.ts";
import { readTerms, saveTerms } from "./local.ts";
import { inertSpeech, parseLexicon, suggestTerms } from "./lexicon.ts";

export default function VoiceReview({
  project,
  bot,
  mode,
  transcript,
  onClose,
  onStart,
  onInsert,
}: {
  project: string;
  bot?: boolean;
  mode: "guide" | "terms" | "review";
  transcript: string;
  onClose: () => void;
  onStart: () => void;
  onInsert: (value: string) => void;
}) {
  const [text, setText] = useState(transcript);
  const [dictionary, setDictionary] = useState(() => readTerms(project));
  const [refused, setRefused] = useState<string[]>([]);
  const [error, setError] = useState("");
  const { words, errors } = parseLexicon(dictionary);
  const supported = dictationSupported();
  const suggestions = suggestTerms(text, words).filter((t) => !refused.includes(t.heard));
  return (
    <Sheet
      open
      title={
        mode === "guide"
          ? "Avant de dicter"
          : mode === "terms"
            ? bot
              ? "Lexique du bot"
              : "Lexique du projet"
            : "Relire la dictée"
      }
      onClose={onClose}
    >
      <div className="detail-page">
        <small>
          {supported
            ? "Ton navigateur propose la reconnaissance vocale. Il peut envoyer l’audio à son fournisseur. MoonAgentic ne connaît pas la destination exacte et ne conserve aucun enregistrement."
            : "La reconnaissance vocale n’est pas disponible dans ce navigateur ou sur cette connexion."}
        </small>
        {mode === "review" ? (
          <>
            <label>
              Transcription éditable
              <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            {suggestions.map((t) => {
              const accept = (word: string) =>
                setText(text.slice(0, t.from) + word + text.slice(t.to));
              return (
                <div key={t.from} className="detail-card">
                  <p>
                    « {t.original} » → <strong>{t.target}</strong>
                  </p>
                  <div className="detail-actions">
                    <button className="b2 soft press" onClick={() => accept(t.target)}>
                      Remplacer
                    </button>
                    {t.path && !bot && (
                      <button className="b2 soft press" onClick={() => accept(mention(t.target))}>
                        Insérer comme référence @
                      </button>
                    )}
                    <button
                      className="b2 soft press"
                      onClick={() => setRefused([...refused, t.heard])}
                    >
                      Ignorer ce terme
                    </button>
                  </div>
                </div>
              );
            })}
            {text !== inertSpeech(text) && (
              <p>La commande dictée restera du texte dans le brouillon.</p>
            )}
            <div className="detail-card">
              <h4>Texte à insérer</h4>
              <pre>{inertSpeech(text)}</pre>
            </div>
            <div className="detail-actions">
              <button
                className="b2 soft press"
                onClick={() => {
                  setText(transcript);
                  setRefused([]);
                }}
              >
                Rétablir la dictée
              </button>
              <button
                className="b2 ink press"
                disabled={!text.trim()}
                onClick={() => onInsert(inertSpeech(text))}
              >
                Insérer la dictée
              </button>
            </div>
          </>
        ) : mode === "guide" ? (
          <>
            <p>
              {bot
                ? "La transcription peut se tromper. Avant de l’envoyer, relis-la et insère-la dans le brouillon. Pour tes termes personnels, ouvre « Ajouter » puis « Lexique du bot »."
                : "La transcription peut se tromper. Vérifie le texte avant l’envoi. Tu peux définir tes propres termes dans « Ajouter », « Plus », puis « Lexique du projet »."}
            </p>
            <button className="b2 ink press" disabled={!supported} onClick={onStart}>
              Démarrer la reconnaissance
            </button>
          </>
        ) : (
          <>
            <p>
              Sur cet appareil, ajoute une expression par ligne. Dès qu’un terme est enregistré, tu
              pourras relire chaque dictée avant de l’insérer.
            </p>
            <label>
              Expression entendue = écriture souhaitée
              <textarea
                rows={9}
                value={dictionary}
                spellCheck={false}
                autoCorrect="off"
                maxLength={20000}
                onChange={(e) => {
                  setDictionary(e.target.value);
                  setError("");
                }}
                placeholder={"source app point té esse = src/app.ts\nsvelte kit = SvelteKit"}
              />
            </label>
            <small>
              {bot
                ? "Ce lexique est réservé à ce bot sur cet appareil."
                : "Un chemin ne devient une référence de fichier qu’à ta demande."}{" "}
              Efface le lexique et enregistre pour désactiver les suggestions.
            </small>
            {errors.slice(0, 5).map((s) => (
              <p key={s}>{s}</p>
            ))}
            {error && <p role="alert">{error}</p>}
            <button
              className="b2 ink press"
              disabled={errors.length > 0}
              onClick={() => {
                if (saveTerms(project, dictionary.trim())) onClose();
                else setError("Stockage indisponible sur cet appareil.");
              }}
            >
              Enregistrer le lexique
            </button>
          </>
        )}
        <button className="detail-link" onClick={onClose}>
          Annuler
        </button>
      </div>
    </Sheet>
  );
}
