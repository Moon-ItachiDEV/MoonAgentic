import { useId, useRef, useState } from "react";
import { Sheet } from "../v2/Sheet.tsx";
import { newId } from "../connection.ts";
import { MAX_DRAFT_CHARS } from "../drafts.ts";
import { loadVersions, saveVersions } from "./local.ts";
import { fieldTypes, resolveMission, type Version } from "./missions.ts";

const initial = (body: string): Version => ({
  id: newId(),
  version: 1,
  saved: 0,
  name: "",
  body,
  needs: "",
  exclude: "",
  result: "",
});
export default function MissionForm({
  project,
  source,
  fromMessage,
  onInsert,
  onClose,
}: {
  project: string;
  source: string;
  fromMessage: boolean;
  onInsert: (value: string, replace: boolean) => void;
  onClose: () => void;
}) {
  const [list, setList] = useState(() => loadVersions(project));
  const [base, setBase] = useState(() =>
    !fromMessage && !source && list.length ? list[0]! : initial(source),
  );
  const [original, setOriginal] = useState(base);
  const [form, setForm] = useState<Record<string, string>>({});
  const [typed, setTyped] = useState("sujet");
  const [kind, setKind] = useState("texte");
  const [optional, setOptional] = useState(false);
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const prefix = useId();
  const nextVersion =
    1 + Math.max(0, ...list.filter((v) => v.id === base.id).map((v) => v.version));
  const draft = { ...base, ...(base === original && base.saved ? {} : { version: nextVersion }) };
  const { fields, errors, problem, text } = resolveMission(draft, form);
  const changed = base !== original;
  const choose = (v: Version) => {
    setBase(v);
    setOriginal(v);
    setForm({});
    setConfirm(false);
    setMessage("");
  };
  const revise = (key: "name" | "body" | "needs" | "exclude" | "result", value: string) => {
    setBase({ ...base, [key]: value });
    setConfirm(false);
    setMessage("");
  };
  const setVersions = (versions: Version[]) => {
    const why = saveVersions(project, list, versions);
    if (why) {
      setMessage(why);
      return false;
    }
    setList(versions);
    return true;
  };
  const save = () => {
    if (problem) return;
    const saved = { ...draft, saved: Date.now() };
    if (!setVersions([saved, ...list])) return;
    choose(saved);
    setForm(form);
    setMessage(`Version ${saved.version} enregistrée.`);
  };
  const keyOf = (v: Version) => v.id + "-" + v.version;
  const define = () => {
    const el = bodyRef.current;
    if (!el) return;
    const word = `{{${typed}:${kind}${optional ? "?" : ""}}}`;
    const at = el.selectionStart;
    revise("body", base.body.slice(0, at) + word + base.body.slice(el.selectionEnd));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(at + word.length, at + word.length);
    });
  };
  return (
    <Sheet
      open
      title="Formulaires de mission"
      onClose={onClose}
      sub="Modèles de ce projet sur cet appareil"
    >
      <div className="detail-page">
        <small>
          Seul le modèle est enregistré sur cet appareil. Vérifie que le texte fixe ne contient
          aucune donnée sensible. Les valeurs saisies restent dans cette fenêtre jusqu’à
          l’insertion.
        </small>
        <label>
          Modèle et version
          <select
            value={original.saved ? keyOf(original) : ""}
            onChange={(e) =>
              choose(list.find((v) => keyOf(v) === e.target.value) ?? initial(source))
            }
          >
            <option value="">{source ? "Nouveau depuis ce message" : "Nouveau formulaire"}</option>
            {list.map((v) => (
              <option key={keyOf(v)} value={keyOf(v)}>
                {v.name} · v{v.version}
              </option>
            ))}
          </select>
        </label>
        <details className="detail-card" open={!original.saved}>
          <summary>Définir le modèle · v{draft.version}</summary>
          <label>
            Nom de la mission
            <input
              value={base.name}
              maxLength={100}
              onChange={(e) => revise("name", e.target.value)}
            />
          </label>
          <label>
            Consigne
            <textarea
              ref={bodyRef}
              rows={4}
              value={base.body}
              maxLength={20000}
              onChange={(e) => revise("body", e.target.value)}
              placeholder="Relis la branche {{cible:branche}}."
            />
          </label>
          <small>
            Sélectionne le passage à remplacer dans la consigne puis ajoute un paramètre. Réutilise
            les mêmes accolades dans les autres champs.
          </small>
          <label>
            Nom du paramètre
            <input maxLength={41} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <label>
            Type du paramètre
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              {fieldTypes.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label className="check-line">
            <input
              type="checkbox"
              checked={optional}
              onChange={(e) => setOptional(e.target.checked)}
            />
            Facultatif
          </label>
          <button
            className="b2 soft press"
            disabled={!/^[\p{L}][\p{L}0-9_-]{0,40}$/u.test(typed)}
            onClick={define}
          >
            Ajouter le paramètre
          </button>
          <label>
            Prérequis
            <textarea
              value={base.needs}
              maxLength={4000}
              onChange={(e) => revise("needs", e.target.value)}
            />
          </label>
          <label>
            Exclusions
            <textarea
              value={base.exclude}
              maxLength={4000}
              onChange={(e) => revise("exclude", e.target.value)}
            />
          </label>
          <label>
            Livrable attendu
            <textarea
              value={base.result}
              maxLength={4000}
              onChange={(e) => revise("result", e.target.value)}
            />
          </label>
          {problem && <p role="status">{problem}</p>}
          <button
            className="b2 soft press"
            disabled={!!problem || (!changed && !!base.saved)}
            onClick={save}
          >
            Enregistrer la version {draft.version}
          </button>
          {original.saved !== 0 && (
            <button
              className="detail-link"
              onClick={() => {
                if (!confirm) return setConfirm(true);
                const rest = list.filter((v) => v !== original);
                if (setVersions(rest)) choose(rest[0] ?? initial(source));
              }}
            >
              {confirm ? "Confirmer la suppression" : "Supprimer cette version"}
            </button>
          )}
        </details>
        {message && <p role="status">{message}</p>}
        <h4>Préparer la mission · v{draft.version}</h4>
        {fields.map((f) => (
          <label key={f.name}>
            {f.name} · {f.kind} · {f.required ? "obligatoire" : "facultatif"}
            <input
              value={Object.hasOwn(form, f.name) ? form[f.name]! : ""}
              maxLength={1000}
              aria-invalid={errors.has(f.name)}
              required={f.required}
              aria-describedby={errors.has(f.name) ? prefix + f.name : undefined}
              onChange={(e) => setForm({ ...form, [f.name]: e.target.value })}
            />
            {errors.has(f.name) && <small id={prefix + f.name}>{errors.get(f.name)}</small>}
          </label>
        ))}
        {text && (
          <div className="detail-card">
            <h4>Message à insérer</h4>
            <pre>{text}</pre>
          </div>
        )}
        {text.length > MAX_DRAFT_CHARS && <p>Le message dépasse la capacité du brouillon.</p>}
        <small>
          Vérifie les mentions de fichiers et de skills avant l’envoi. Tu pourras encore modifier le
          brouillon.
        </small>
        <div className="detail-actions">
          <button className="b2 soft press" onClick={onClose}>
            Annuler
          </button>
          <button
            className="b2 ink press"
            disabled={!text || text.length > MAX_DRAFT_CHARS}
            onClick={() => onInsert(text, !fromMessage)}
          >
            {!fromMessage && source ? "Remplacer le brouillon" : "Insérer dans le brouillon"}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
