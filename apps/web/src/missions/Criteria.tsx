import { stamp } from "../i18n/locale.ts";
import type {
  ClientMessage,
  MissionEvidence,
  MissionChecklist,
  MissionVerdict,
  Artifact,
  Thread,
} from "@moonagentic/protocol";
import { useState } from "react";
import { connection, newId } from "../connection.ts";
import { ArtifactSheet } from "../components/Artifacts.tsx";
import { useMissionData } from "./useMissionData.ts";

type Change = NonNullable<Extract<ClientMessage, { type: "thread.missionCriteria" }>["change"]>;
const labels = {
  missing: "Preuve absente",
  changed: "À revoir · preuve modifiée",
  review: "À vérifier",
  refused: "Résultat refusé",
  accepted: "Validé explicitement",
};
const date = (v: number) => stamp(v);
function ref(e: MissionEvidence) {
  return JSON.stringify([e.kind, e.id, e.version]);
}
function title(e: MissionEvidence) {
  return [
    e.kind === "artifact" ? "Livrable v" + e.version : "Réponse " + e.version.slice(0, 7),
    e.label,
    date(e.at),
  ].join(" · ");
}

export function Criteria({
  thread,
  onOpen,
}: {
  thread: Thread;
  onOpen: (threadId: string, itemId: string) => void;
}) {
  const threadId = thread.id;
  const { data, run, busy, error, online } = useMissionData<MissionChecklist, Change>(
    async (change) =>
      (
        await connection.ask({
          type: "thread.missionCriteria",
          threadId,
          requestId: newId(),
          change,
        })
      ).checklist,
    threadId + ":" + thread.status + ":" + thread.updatedAt,
  );
  const [text, setText] = useState("");
  const [remove, setRemove] = useState("");
  const [choices, choose] = useState<Record<string, string>>({});
  const [view, setView] = useState<{ artifact: Artifact; version: number }>();
  function proof(e: MissionEvidence) {
    const artifact =
      e.kind === "artifact"
        ? data?.artifacts.find(
            (a) => a.id === e.id && a.versions?.some((v) => String(v.n) === e.version),
          )
        : undefined;
    const visible =
      !!artifact || (e.kind === "answer" && data?.choices.some((c) => ref(c) === ref(e)));
    return (
      <button
        type="button"
        className="detail-link"
        disabled={!visible || !online}
        onClick={() =>
          artifact ? setView({ artifact, version: Number(e.version) }) : onOpen(threadId, e.id)
        }
      >
        {title(e)}
        {!visible ? " · Indisponible" : ""}
      </button>
    );
  }
  const apply = (action: Change["action"]) =>
    data ? run({ expected: data.revision, action }) : Promise.resolve(false);
  return (
    <>
      <p>
        Les critères du demandeur restent indépendants des étapes du plan. Seule ta décision valide
        une version précise.
      </p>
      <label>
        Nouveau critère
        <input value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="detail-actions">
        <button
          type="button"
          className="b2 ink press"
          disabled={busy || !data || !text.trim()}
          onClick={async () => {
            if (await apply({ type: "add", text })) setText((x) => (x === text ? "" : x));
          }}
        >
          Ajouter le critère
        </button>
        <button type="button" className="b2 soft press" disabled={busy} onClick={() => void run()}>
          Actualiser les preuves
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {data?.capped && (
        <p>
          Les 50 dernières réponses et les 50 derniers livrables sont proposés en plus des preuves
          déjà utilisées.
        </p>
      )}
      {data?.criteria.map((c) => {
        const current = c.history[0];
        const selected = data.choices.find(
          (e) => ref(e) === (choices[c.id] ?? (current && ref(current.evidence))),
        );
        const vote = async (decision: MissionVerdict["decision"]) => {
          if (!selected) return;
          if (
            await apply({
              type: "verdict",
              criterion: c.id,
              kind: selected.kind,
              id: selected.id,
              version: selected.version,
              decision,
            })
          )
            choose((v) => ({ ...v, [c.id]: ref(selected) }));
        };
        return (
          <section className="detail-card" key={c.id}>
            <strong>{c.text}</strong>
            <span>
              {c.author} · {date(c.created)}
            </span>
            <strong role="status">{labels[c.state]}</strong>
            {current && (
              <>
                {proof(current.evidence)}
                <span>
                  {current.by} · {date(current.at)}
                </span>
              </>
            )}
            <label>
              Preuve à examiner
              <select
                value={selected ? ref(selected) : ""}
                onChange={(e) => choose({ ...choices, [c.id]: e.target.value })}
              >
                <option value="">Choisir une version</option>
                {data.choices.map((e) => (
                  <option key={ref(e)} value={ref(e)}>
                    {title(e)}
                  </option>
                ))}
              </select>
            </label>
            {selected && (!current || ref(selected) !== ref(current.evidence)) && proof(selected)}
            <div className="detail-actions">
              <button
                type="button"
                className="b2 soft press"
                disabled={busy || !selected}
                onClick={() => void vote("review")}
              >
                Relier sans valider
              </button>
              <button
                type="button"
                className="b2 soft press"
                disabled={busy || !selected}
                onClick={() => void vote("refused")}
              >
                Refuser
              </button>
              <button
                type="button"
                className="b2 ink press"
                disabled={busy || !selected}
                onClick={() => void vote("accepted")}
              >
                Valider cette version
              </button>
            </div>
            {c.history.length > 1 && (
              <details>
                <summary>Décisions précédentes · 30 dernières conservées</summary>
                {c.history.slice(1).map((v, i) => (
                  <div key={i}>
                    <p>
                      {labels[v.decision]} · {v.by} · {date(v.at)}
                    </p>
                    {proof(v.evidence)}
                  </div>
                ))}
              </details>
            )}
            <div className="detail-actions">
              <button
                type="button"
                className="b2 soft press"
                disabled={busy}
                onClick={() => {
                  if (remove === c.id) void apply({ type: "remove", criterion: c.id });
                  else setRemove(c.id);
                }}
              >
                {remove === c.id ? "Confirmer la suppression du critère" : "Retirer ce critère"}
              </button>
              {remove === c.id && (
                <button type="button" className="b2 soft press" onClick={() => setRemove("")}>
                  Conserver
                </button>
              )}
            </div>
          </section>
        );
      })}
      {view && online && <ArtifactSheet {...view} online onClose={() => setView(undefined)} />}
    </>
  );
}
