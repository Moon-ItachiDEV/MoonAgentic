import { preparationText } from "../i18n/messages/preparation.ts";
import { tr } from "../i18n/text.ts";
import { useId, useRef, useState } from "react";
import { Sheet } from "../v2/Sheet.tsx";
import { newId } from "../connection.ts";
import { MAX_DRAFT_CHARS } from "../drafts.ts";
import { loadVersions, saveVersions } from "./local.ts";
import { fieldTypes, resolveMission, type Version, kindLabel } from "./missions.ts";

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
    setMessage(preparationText("versionSaved", saved.version));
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
      title={tr("forms")}
      onClose={onClose}
      sub={preparationText("projectsTemplatesDevice")}
    >
      <div className="detail-page">
        <small>{preparationText("onlyTemplateSavedDeviceCheck")}</small>
        <label>
          {preparationText("templateVersion")}
          <select
            value={original.saved ? keyOf(original) : ""}
            onChange={(e) =>
              choose(list.find((v) => keyOf(v) === e.target.value) ?? initial(source))
            }
          >
            <option value="">
              {source ? preparationText("newMessage") : preparationText("newForm")}
            </option>
            {list.map((v) => (
              <option key={keyOf(v)} value={keyOf(v)}>
                {v.name} · v{v.version}
              </option>
            ))}
          </select>
        </label>
        <details className="detail-card" open={!original.saved}>
          <summary>{preparationText("defineTemplateV", draft.version)}</summary>
          <label>
            {preparationText("missionName")}
            <input
              value={base.name}
              maxLength={100}
              onChange={(e) => revise("name", e.target.value)}
            />
          </label>
          <label>
            {preparationText("instruction")}
            <textarea
              ref={bodyRef}
              rows={4}
              value={base.body}
              maxLength={20000}
              onChange={(e) => revise("body", e.target.value)}
              placeholder={preparationText("reviewBranchCibleBranche")}
            />
          </label>
          <small>{preparationText("selectPassageReplaceInstructionThen")}</small>
          <label>
            {preparationText("parameterName")}
            <input maxLength={41} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <label>
            {preparationText("parameterType")}
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              {fieldTypes.map((t) => (
                <option key={t} value={t}>
                  {kindLabel(t)}
                </option>
              ))}
            </select>
          </label>
          <label className="check-line">
            <input
              type="checkbox"
              checked={optional}
              onChange={(e) => setOptional(e.target.checked)}
            />
            {preparationText("optional")}
          </label>
          <button
            className="b2 soft press"
            disabled={!/^[\p{L}][\p{L}0-9_-]{0,40}$/u.test(typed)}
            onClick={define}
          >
            {preparationText("addParameter")}
          </button>
          <label>
            {preparationText("prerequisites")}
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
            {preparationText("expectedDeliverable")}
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
            {preparationText("saveVersion", draft.version)}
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
              {confirm ? preparationText("confirmDeletion") : preparationText("deleteVersion")}
            </button>
          )}
        </details>
        {message && <p role="status">{message}</p>}
        <h4>{preparationText("prepareMissionV", draft.version)}</h4>
        {fields.map((f) => (
          <label key={f.name}>
            {f.name} · {kindLabel(f.kind)} ·{" "}
            {f.required ? preparationText("mandatory") : preparationText("facultative")}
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
            <h4>{preparationText("messageInsert")}</h4>
            <pre>{text}</pre>
          </div>
        )}
        {text.length > MAX_DRAFT_CHARS && <p>{preparationText("messageLongerThanDraftAllows")}</p>}
        <small>{preparationText("checkFileSkillMentionsBefore")}</small>
        <div className="detail-actions">
          <button className="b2 soft press" onClick={onClose}>
            {tr("cancel")}
          </button>
          <button
            className="b2 ink press"
            disabled={!text || text.length > MAX_DRAFT_CHARS}
            onClick={() => onInsert(text, !fromMessage)}
          >
            {!fromMessage && source
              ? preparationText("replaceDraft")
              : preparationText("insertIntoDraft")}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
