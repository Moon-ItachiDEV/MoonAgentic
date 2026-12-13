import { stamp } from "../i18n/locale.ts";
import type { AttemptState, AttemptReport, Thread, MissionJournal } from "@moonagentic/protocol";
import { useEffect, useState } from "react";
import { connection, newId } from "../connection.ts";

const states: Record<AttemptState, string> = {
  idle: "Tour achevé",
  running: "En cours",
  waiting: "En attente",
  failed: "Échec",
  cancelled: "Interrompu",
  unknown: "Fin non documentée",
};
const date = (v: number) => stamp(v);
export function Journal({
  thread,
  reportId,
  onOpen,
}: {
  thread: Thread;
  reportId?: string;
  onOpen: (threadId: string, itemId?: string) => void;
}) {
  const [journal, setJournal] = useState<MissionJournal>();
  const [error, setError] = useState("");
  const [before, setBefore] = useState<number>();
  const [focus, setFocus] = useState(reportId);
  const [version, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    setJournal(undefined);
    void connection
      .ask({
        type: "thread.missionJournal",
        threadId: thread.id,
        requestId: newId(),
        before,
        reportId: focus,
      })
      .then(
        (r) => {
          if (active) setJournal(r.journal);
        },
        () => {
          if (active) setError("Journal indisponible. Réessaie une fois connecté.");
        },
      );
    return () => {
      active = false;
    };
  }, [thread.id, thread.status, before, focus, version]);
  function evidence(r: AttemptReport, unlinked = false) {
    return (
      <button
        type="button"
        className="detail-link"
        key={r.itemId}
        onClick={() => onOpen(r.threadId, r.itemId)}
      >
        {unlinked ? "Lien inconnu · " : ""}
        {r.failed ? "Rapport d’échec" : "Rapport"} · {date(r.at)} · {r.summary}
      </button>
    );
  }
  return (
    <>
      <div className="detail-actions">
        <strong>Journal des tentatives</strong>
        {focus && (
          <button className="b2 soft press" type="button" onClick={() => setFocus(undefined)}>
            Toutes les tentatives
          </button>
        )}
        <button
          type="button"
          className="b2 soft press"
          onClick={() => {
            setBefore(undefined);
            refresh((n) => n + 1);
          }}
        >
          Actualiser
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {thread.held && <p>En file · La mission n’a pas encore démarré.</p>}
      {journal?.partial && (
        <p role="status">
          Extrait limité aux événements et rapports disponibles. Ouvre le fil pour le détail.
        </p>
      )}
      {journal?.unlinked.map((r) => evidence(r, true))}
      {journal && !thread.held && !journal.attempts.length && !journal.unlinked.length && (
        <p>Aucun départ enregistré.</p>
      )}
      {journal?.attempts.map((a) => (
        <section className="detail-card" key={a.id}>
          <strong>
            {states[a.state]} · {a.agent ?? "Agent non documenté"} {a.model && "· " + a.model}
          </strong>
          <button type="button" className="detail-link" onClick={() => onOpen(thread.id, a.id)}>
            Départ · {date(a.start)} {a.end ? "→ " + date(a.end) : ""}
          </button>
          {a.error && <p>{a.error}</p>}
          {a.reports.map((r) => evidence(r))}
          {a.events.map((e) => (
            <button
              type="button"
              className="detail-link"
              key={e.itemId}
              onClick={() => onOpen(thread.id, e.itemId)}
            >
              {e.label} · {date(e.at)}
            </button>
          ))}
        </section>
      ))}
      {journal?.before && (
        <button type="button" className="b2 soft press" onClick={() => setBefore(journal.before)}>
          Tentatives précédentes
        </button>
      )}
    </>
  );
}
