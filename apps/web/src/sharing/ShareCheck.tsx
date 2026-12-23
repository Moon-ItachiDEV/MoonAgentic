import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { appLock } from "../app-lock.ts";
import { Sheet } from "../v2/Sheet.tsx";
import { mask, scanner } from "./mask.ts";

export interface ShareProps {
  title?: string;
  source: string[];
  dest: string;
  label: string;
  disabled?: boolean;
  revision?: string;
  canSendEmpty?: boolean;
  extra?: (text: string, update: (value: string) => void) => ReactNode;
  onClose: () => void;
  onConfirm: (copies: string[]) => void;
}

/** Parent keys a review by its recipient and contents. Discard edits on lock or close. */
export default function ShareCheck(props: ShareProps) {
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  useEffect(() => {
    if (locked) props.onClose();
  }, [locked, props.onClose]);
  return locked ? null : <Copies {...props} />;
}

function Copies({
  title = "Vérifier le partage",
  source,
  dest,
  label,
  onClose,
  extra,
  onConfirm,
  disabled,
  revision,
  canSendEmpty,
}: ShareProps) {
  const [values, setValues] = useState(source);
  const [previous, setPrevious] = useState<string[]>();
  const [index, setIndex] = useState(0);
  const [term, setTerm] = useState("");
  const [accepted, setAccepted] = useState<string>();
  const checked = accepted === (revision ?? "");
  const setChecked = (on: boolean) => setAccepted(on ? (revision ?? "") : undefined);
  const editor = useRef<HTMLTextAreaElement>(null);
  const value = values[index]!;
  const [find] = useState(scanner);
  const findings = useMemo(() => find(values, term), [find, values, term]);
  const hits = findings[index]!;
  const total = findings.reduce((n, list) => n + list.length, 0);
  const update = (next: string[]) => {
    setChecked(false);
    setPrevious(values);
    setValues(next);
  };
  const change = (next: string) => update(values.with(index, next));
  return (
    <Sheet open title={title} sub="Copie locale · original conservé" onClose={onClose}>
      <div className="detail-page">
        <div className="detail-card">
          <h4>Destination</h4>
          <p>{dest}</p>
        </div>
        {extra?.(value, change)}
        <small>
          Analyse locale du texte uniquement. Des données privées peuvent passer inaperçues,
          notamment dans les images. Relis la copie avant de continuer.
        </small>
        {values.length > 1 && (
          <label>
            Discussion à relire
            <select value={index} onChange={(e) => setIndex(Number(e.target.value))}>
              {values.map((_, i) => (
                <option key={i} value={i}>
                  Discussion {i + 1} · {findings[i]!.length} à vérifier
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Copie finale
          <textarea
            ref={editor}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            rows={8}
            value={value}
            onChange={(e) => change(e.target.value)}
          />
        </label>
        <label>
          Autre terme à masquer
          <input
            type="text"
            autoComplete="off"
            spellCheck={false}
            placeholder="Texte exact, même casse"
            value={term}
            onChange={(e) => {
              setTerm(e.target.value);
              setChecked(false);
            }}
          />
        </label>
        <div className="detail-actions">
          <button
            className="b2 soft press"
            disabled={!total}
            onClick={() => {
              update(values.map((v, i) => mask(v, findings[i]!)));
              setTerm("");
            }}
          >
            Tout masquer ({total})
          </button>
          <button
            className="b2 soft press"
            disabled={!previous}
            onClick={() => {
              if (previous) {
                update(previous);
                setPrevious(undefined);
              }
            }}
          >
            Annuler la modification
          </button>
          <button
            className="b2 soft press"
            disabled={values === source}
            onClick={() => update(source)}
          >
            Rétablir l’original
          </button>
        </div>
        {hits.length > 0 && (
          <div className="detail-card">
            <h4>
              {hits.length} passage{hits.length > 1 ? "s" : ""} à vérifier
            </h4>
            {hits.slice(0, 20).map((hit) => (
              <div key={hit.from} className="detail-actions">
                <button
                  type="button"
                  className="detail-link"
                  onClick={() => {
                    editor.current?.focus();
                    editor.current?.setSelectionRange(hit.from, hit.to);
                  }}
                >
                  {hit.label} ·{" "}
                  <mark>
                    {value.slice(hit.from, Math.min(hit.to, hit.from + 32))}
                    {hit.to - hit.from > 32 && "…"}
                  </mark>
                </button>
                <button className="b2 soft press" onClick={() => change(mask(value, [hit]))}>
                  Masquer
                </button>
              </div>
            ))}
            {hits.length > 20 && (
              <small>20 premiers affichés. « Tout masquer » traite toutes les discussions.</small>
            )}
          </div>
        )}
        <label className="check-line">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          J’ai vérifié la destination et le contenu
        </label>
        <div className="detail-actions">
          <button className="b2 soft press" onClick={onClose}>
            Annuler
          </button>
          <button
            className="b2 ink press"
            disabled={!checked || disabled || (!canSendEmpty && !values.some((v) => v.trim()))}
            onClick={() => {
              if (!appLock.locked() && checked && !disabled) onConfirm(values);
            }}
          >
            {label}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
