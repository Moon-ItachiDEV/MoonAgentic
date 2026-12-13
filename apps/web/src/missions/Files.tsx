import { stamp } from "../i18n/locale.ts";
import type { ClientMessage, MissionFiles, Thread } from "@moonagentic/protocol";
import { useState } from "react";
import { newId, connection } from "../connection.ts";
import { compareFiles } from "./risk.ts";
import { useMissionData } from "./useMissionData.ts";

type Change = NonNullable<Extract<ClientMessage, { type: "thread.missionFiles" }>["change"]>;
type Props = { thread: Thread; threads: Thread[] };
export function Files({ thread, threads }: Props) {
  const choices = threads.filter((t) => t.id !== thread.id && !t.archived);
  const [selected, select] = useState("");
  const other = choices.find((t) => t.id === selected) ?? choices[0];
  if (thread.archived || !other)
    return <p>Choisis deux missions non archivées pour comparer leurs fichiers.</p>;
  return (
    <>
      <label>
        Comparer avec
        <select value={other.id} onChange={(e) => select(e.target.value)}>
          {choices.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title} · {t.id.slice(-6)}
            </option>
          ))}
        </select>
      </label>
      <Pair key={other.id} left={thread} right={other} />
    </>
  );
}
type Draft = { paths: string; readOnly: boolean; note: string };
function Pair({ left, right }: { left: Thread; right: Thread }) {
  const { data, busy, error, run } = useMissionData<MissionFiles, Change>(
    async (change) =>
      (
        await connection.ask({
          type: "thread.missionFiles",
          threadId: left.id,
          other: right.id,
          requestId: newId(),
          change,
        })
      ).comparison,
    left.id + "|" + right.id,
  );
  const [edited, edit] = useState<Record<string, Draft>>({});
  const [saved, mark] = useState(false);
  const [confirm, review] = useState(false);
  if (!data)
    return (
      <>
        <p role="status">{error || "Lecture des deux dossiers…"}</p>
        <button className="b2 soft press" type="button" disabled={busy} onClick={() => void run()}>
          Actualiser les dossiers
        </button>
      </>
    );
  const sides = data.sides.map((s) => ({
    ...s,
    ...edited[s.id],
    paths:
      edited[s.id]?.paths
        .split("\n")
        .map((p) => p.trim().replaceAll("\\", "/"))
        .filter(Boolean) ?? s.paths,
  }));
  const risk = compareFiles({ ...data, sides });
  const write = async () => {
    if (!confirm) {
      review(true);
      return;
    }
    if (
      await run(
        sides.map(({ id, paths, readOnly, note, expected }) => ({
          id,
          paths,
          readOnly,
          note,
          expected,
        })),
      )
    ) {
      edit({});
      mark(true);
    }
    review(false);
  };
  return (
    <>
      <section className="detail-card">
        <strong>
          {data.shared
            ? "Dossier partagé"
            : sides.some((s) => s.unavailable)
              ? "Isolation à vérifier"
              : "Dossiers séparés"}
        </strong>
        <span>Observation du {stamp(data.at)}</span>
        <p role="status">{risk.reason}</p>
        {risk.partial && (
          <p>
            Vue partielle. Des chemins peuvent manquer. Aucun constat d’absence de conflit n’est
            possible.
          </p>
        )}
        {risk.common.length > 0 && <p>Chemins communs · {risk.common.join(", ")}</p>}
        {!!risk.close.length && !risk.common.length && (
          <p>Dossiers voisins · {risk.close.map((d) => d || "racine").join(", ")}</p>
        )}
        {data.shared && (
          <p>Les changements observés appartiennent au dossier. Leur auteur est inconnu.</p>
        )}
        <p>
          Cette répartition sert à la coordination humaine. Aucun message, changement Git ou arrêt
          de tâche.
        </p>
      </section>
      {sides.map((s, i) => {
        const t = i ? right : left;
        const d = edited[s.id] ?? { paths: s.paths.join("\n"), readOnly: s.readOnly, note: s.note };
        const patch = (delta: Partial<Draft>) => {
          edit({ ...edited, [s.id]: { ...d, ...delta } });
          mark(false);
          review(false);
        };
        return (
          <section className="detail-card" key={s.id}>
            <strong>
              {t.title} · {t.id.slice(-6)} · {s.branch || "Dossier de travail"}
            </strong>
            {s.unavailable ? (
              <p>État Git indisponible.</p>
            ) : (
              <details>
                <summary>Changements observés · {s.changes.length}</summary>
                {s.changes.map((p) => (
                  <div key={p}>{p}</div>
                ))}
              </details>
            )}
            {!!s.omitted && <p>{s.omitted} chemin(s) omis</p>}
            <label>
              Chemins prévus · un par ligne
              <textarea
                rows={3}
                disabled={busy}
                value={d.paths}
                onChange={(e) => patch({ paths: e.target.value })}
              />
            </label>
            <label className="check-line">
              <input
                type="checkbox"
                disabled={busy}
                checked={d.readOnly}
                onChange={(e) => patch({ readOnly: e.target.checked })}
              />
              Lecture seule prévue
            </label>
            <label>
              Répartition ou décalage
              <input
                maxLength={400}
                disabled={busy}
                value={d.note}
                placeholder="Ex. Attendre la fin des tests"
                onChange={(e) => patch({ note: e.target.value })}
              />
            </label>
          </section>
        );
      })}
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">Répartition enregistrée pour les deux missions.</p>}
      {confirm && (
        <p>
          Enregistrer pour « {left.title} » ({left.id.slice(-6)}) et « {right.title} » (
          {right.id.slice(-6)}) ?
        </p>
      )}
      <div className="detail-actions">
        <button
          type="button"
          className="b2 soft press"
          disabled={busy}
          onClick={() => {
            review(false);
            void run();
          }}
        >
          Actualiser les dossiers
        </button>
        <button
          type="button"
          className="b2 ink press"
          disabled={busy || !Object.keys(edited).length}
          onClick={() => void write()}
        >
          {confirm ? "Confirmer la répartition" : "Revoir la répartition"}
        </button>
      </div>
    </>
  );
}
