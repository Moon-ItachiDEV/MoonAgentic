import { preparationText } from "../i18n/messages/preparation.ts";
import { tr } from "../i18n/text.ts";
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
          ? preparationText("beforeDictate")
          : mode === "terms"
            ? bot
              ? preparationText("botVocabulary")
              : tr("projectLexicon")
            : preparationText("reviewDictation")
      }
      onClose={onClose}
    >
      <div className="detail-page">
        <small>
          {supported
            ? preparationText("browserOffersSpeechRecognitionMay")
            : preparationText("speechRecognitionNotAvailableBrowser")}
        </small>
        {mode === "review" ? (
          <>
            <label>
              {preparationText("editableTranscript")}
              <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            {suggestions.map((t) => {
              const accept = (word: string) =>
                setText(text.slice(0, t.from) + word + text.slice(t.to));
              return (
                <div key={t.from} className="detail-card">
                  <p>
                    {preparationText("quoted", t.original)} → <strong>{t.target}</strong>
                  </p>
                  <div className="detail-actions">
                    <button className="b2 soft press" onClick={() => accept(t.target)}>
                      {preparationText("replace")}
                    </button>
                    {t.path && !bot && (
                      <button className="b2 soft press" onClick={() => accept(mention(t.target))}>
                        {preparationText("insertReference")}
                      </button>
                    )}
                    <button
                      className="b2 soft press"
                      onClick={() => setRefused([...refused, t.heard])}
                    >
                      {preparationText("ignoreTerm")}
                    </button>
                  </div>
                </div>
              );
            })}
            {text !== inertSpeech(text) && <p>{preparationText("dictatedCommandWillStayText")}</p>}
            <div className="detail-card">
              <h4>{preparationText("textInsert")}</h4>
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
                {preparationText("restoreDictation")}
              </button>
              <button
                className="b2 ink press"
                disabled={!text.trim()}
                onClick={() => onInsert(inertSpeech(text))}
              >
                {preparationText("insertDictation")}
              </button>
            </div>
          </>
        ) : mode === "guide" ? (
          <>
            <p>
              {bot
                ? preparationText("transcriptMayWrongBeforeSending")
                : preparationText("transcriptMayWrongCheckText")}
            </p>
            <button className="b2 ink press" disabled={!supported} onClick={onStart}>
              {preparationText("startRecognition")}
            </button>
          </>
        ) : (
          <>
            <p>{preparationText("deviceAddOneExpressionPer")}</p>
            <label>
              {preparationText("expressionHeardDesiredSpelling")}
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
              {preparationText(
                "clearVocabularySaveTurnSuggestions",
                bot
                  ? preparationText("vocabularyBelongsBotDevice")
                  : preparationText("pathOnlyBecomesFileReference"),
              )}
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
                else setError(preparationText("storageUnavailableDevice"));
              }}
            >
              {preparationText("saveVocabulary")}
            </button>
          </>
        )}
        <button className="detail-link" onClick={onClose}>
          {tr("cancel")}
        </button>
      </div>
    </Sheet>
  );
}
