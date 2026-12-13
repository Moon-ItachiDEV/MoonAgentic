import { stamp } from "../i18n/locale.ts";
import { useState, useSyncExternalStore } from "react";
import { appLock } from "../app-lock.ts";
import { connection } from "../connection.ts";
import { inbox, visibleDecisions, type DecisionRow } from "../decisions.ts";
import { projectMuted } from "../notifications.ts";
import { Sheet } from "../v2/Sheet.tsx";

const label = {
  request: "Autorisation",
  question: "Question",
  waiting: "Réponse attendue",
  pr: "PR prête",
  failed: "Échec",
};

export function DecisionInbox({
  close,
  go,
}: {
  close: () => void;
  go: (threadId: string, itemId?: string) => void;
}) {
  const all = useSyncExternalStore(inbox.subscribe, inbox.get);
  const state = useSyncExternalStore(connection.subscribe, connection.getState);
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const [past, setPast] = useState(false),
    [unread, filter] = useState(false);
  const [limit, more] = useState(40);
  const ready = state.ready && state.status === "open" && !locked;
  const [feedback, tell] = useState("");
  const items = all.filter((row) => row.active !== past && (!unread || !!row.unread));
  function open(row: DecisionRow) {
    const current = connection.getState();
    if (appLock.locked() || !current.ready || current.status !== "open") return;
    const live = visibleDecisions(current, projectMuted).active.get(row.key);
    if (!live || live.stamp !== row.stamp) {
      tell("La demande a changé depuis sa lecture.");
      return;
    }
    inbox.read(row.key);
    close();
    go(live.threadId, live.itemId);
  }
  if (locked) return null;
  return (
    <Sheet
      open
      tall
      onClose={close}
      title="Centre de décisions"
      sub="Activité de cette session sur cet appareil"
    >
      <div className="detail-page">
        {!ready ? (
          <p role="status">
            Reconnexion en cours. Les actions reprendront après vérification des demandes.
          </p>
        ) : (
          <>
            <p>
              Les alertes de chaque demande sont regroupées ici, sans envoi supplémentaire. Les
              projets masqués et les bots silencieux sont exclus.
            </p>
            <div className="detail-actions">
              <button className="b2 soft press" aria-pressed={!past} onClick={() => setPast(false)}>
                En cours ({all.filter((r) => r.active).length})
              </button>
              <button className="b2 soft press" aria-pressed={past} onClick={() => setPast(true)}>
                Historique ({all.filter((r) => !r.active).length})
              </button>
            </div>
            <label className="check-line">
              <input type="checkbox" checked={unread} onChange={(e) => filter(e.target.checked)} />
              Seulement les changements non lus
            </label>
            <div className="detail-actions">
              <button
                type="button"
                className="detail-link"
                disabled={!all.some((x) => x.unread)}
                onClick={() => inbox.read()}
              >
                Tout marquer comme lu
              </button>
              {past && (
                <button type="button" className="detail-link" onClick={() => inbox.forgetRead()}>
                  Effacer l’historique lu
                </button>
              )}
            </div>
            <p role="status">
              {feedback || (!items.length ? "Rien à afficher." : items.length + " entrée(s)")}
            </p>
            {items.slice(0, limit).map((r) => {
              const thread = state.threads.find((t) => t.id === r.threadId);
              if (
                !thread ||
                state.projects.some((p) => p.id === thread.projectId && p.locked) ||
                (!thread.bot && projectMuted(thread.projectId))
              )
                return null;
              return (
                <article className="detail-card" key={r.key}>
                  <h4>
                    {label[r.kind]} · {thread.title}
                  </h4>
                  <small>
                    {r.active ? "En cours" : "Terminée"} · {stamp(r.at)}
                  </small>
                  {r.unread > 0 && (
                    <p>
                      {r.unread} changement(s) depuis lecture · {r.changes.join(" → ")}
                    </p>
                  )}
                  {r.active && (
                    <div className="detail-actions">
                      <button type="button" className="b2 ink press" onClick={() => open(r)}>
                        {r.itemId ? "Examiner la demande" : "Ouvrir le fil"}
                      </button>
                      {!!r.unread && (
                        <button
                          type="button"
                          className="detail-link"
                          onClick={() => inbox.read(r.key)}
                        >
                          Marquer comme lu
                        </button>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
            {items.length > limit && (
              <button type="button" className="b2 soft press" onClick={() => more(limit + 40)}>
                Voir la suite
              </button>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
