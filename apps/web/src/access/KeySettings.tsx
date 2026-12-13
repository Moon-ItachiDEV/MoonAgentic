import { tr } from "../i18n/text.ts";
import { ActionResult } from "./ActionResult.tsx";
import { useState } from "react";
import { PrefSection, PrefRow } from "../v2/Pref.tsx";
import {
  choices,
  commands,
  conflicts,
  formatKey,
  type Keymap,
  names,
  none,
  original,
  saveKeys,
  useKeymap,
} from "./keys.ts";

export function KeySettings() {
  const saved = useKeymap();
  const [draft, set] = useState<Keymap>();
  const [message, tell] = useState("");
  const next = draft ?? saved;
  const duplicates = conflicts(next);
  const edit = (map: Keymap) => {
    set(map);
    tell("");
  };
  return (
    <PrefSection title={tr("keyboard")} text={tr("keyboardHint")}>
      <details className="key-map">
        <summary>{tr("keyMap")}</summary>
        <p>{tr("keyPanel")}</p>
        <p>{tr("keySearch")}</p>
        <p>{tr("keyCalendar")}</p>
        <p>{tr("keyConflicts")}</p>
      </details>
      {names.map((name) => (
        <PrefRow key={name} title={commands[name]} className="shortcut-line">
          <select
            className="display-choice"
            aria-label={commands[name]}
            aria-invalid={duplicates.includes(name) || undefined}
            value={next[name]}
            onChange={(e) => edit({ ...next, [name]: e.target.value })}
          >
            <option value="">{tr("none")}</option>
            {original[name] && <option value={original[name]}>{formatKey(original[name])}</option>}
            {choices.map((chord) => (
              <option value={chord} key={chord}>
                {formatKey(chord)}
                {names.some((n) => n !== name && next[n] === chord) ? tr("usedKey") : ""}
              </option>
            ))}
          </select>
        </PrefRow>
      ))}
      {duplicates.length > 0 && (
        <div className="display-status" role="alert">
          {tr("keyConflict")} {duplicates.map((name) => commands[name]).join(" / ")}
          {tr("onePerAction")}
        </div>
      )}
      <div className="display-actions detail-actions">
        <button className="b2 soft press" onClick={() => edit(none)}>
          {tr("disableAll")}
        </button>
        <button className="b2 soft press" onClick={() => edit(original)}>
          {tr("originalKeys")}
        </button>
        <button
          className="b2 ink press"
          disabled={!draft || duplicates.length > 0}
          onClick={() => {
            const kept = saveKeys(next);
            set(undefined);
            tell(kept ? tr("keysSaved") : tr("windowOnly"));
          }}
        >
          {tr("saveKeys")}
        </button>
      </div>
      <ActionResult message={message} />
    </PrefSection>
  );
}
