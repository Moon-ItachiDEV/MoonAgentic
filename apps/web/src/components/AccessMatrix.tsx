import {
  PERMISSION_MODES,
  type AccessComparison,
  type PermissionMode,
  type Thread,
} from "@moonagentic/protocol";
import { useEffect, useState, useSyncExternalStore } from "react";
import { connection, newId } from "../connection.ts";

const modeName = { supervised: "Demande d’abord", edits: "Éditions auto", full: "Accès complet" };
const resultName = { ask: "Confirmation", automatic: "Sans confirmation", unknown: "Incertain" };
const examples = (
  <>
    <p>
      Les lectures simples sont généralement automatiques. Avec Demande d’abord, les autres actions
      attendent ta réponse.
    </p>
    <p>
      Éditions auto ajoute les modifications dont tous les chemins restent dans le dossier du fil.
      Les commandes font l’objet d’un contrôle distinct.
    </p>
    <p>
      Accès complet permet aussi des commandes et des modifications hors projet. Le rôle, le mode
      plan et les règles de l’outil peuvent encore limiter l’action.
    </p>
  </>
);
export function AccessMatrix({
  thread,
  current,
  name,
  apply,
}: {
  thread?: Thread;
  current: PermissionMode;
  name?: string;
  apply: (mode: PermissionMode) => void;
}) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<PermissionMode>(current === "full" ? "supervised" : "full");
  const [result, setResult] = useState<AccessComparison[]>();
  const [failed, setFailed] = useState(false);
  const requests = useSyncExternalStore(connection.subscribe, () => connection.getState().requests);
  useEffect(() => {
    setResult(undefined);
    setFailed(false);
    if (!open || !thread) return;
    let here = true;
    connection.ask({ type: "thread.compareAccess", requestId: newId(), threadId: thread.id }).then(
      (reply) => {
        if (here) setResult(reply.agents);
      },
      () => {
        if (here) setFailed(true);
      },
    );
    return () => {
      here = false;
    };
  }, [open, thread, requests]);
  const valid =
    result?.[0]?.threadId === thread?.id &&
    result?.[0]?.current === current &&
    result?.[0]?.agentId === thread?.agentId;
  return (
    <details className="access-preview" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Comparer les accès avant de choisir</summary>
      {open && (
        <div className="detail-page">
          <small>
            Exemples pour {name ?? "l’agent"}. Seule la demande réelle détermine l’accès. Les
            changements de profil s’appliquent aussi aux demandes en attente.
          </small>
          {!thread ? (
            <>
              <h4>Estimation avant création du fil</h4>
              {examples}
            </>
          ) : (
            <>
              <label>
                Profil à comparer
                <select
                  value={target}
                  onChange={(event) => setTarget(event.target.value as PermissionMode)}
                >
                  {PERMISSION_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {modeName[mode]}
                    </option>
                  ))}
                </select>
              </label>
              {failed ? (
                <p role="alert">
                  La comparaison avec l’hôte est indisponible. Les droits restent incertains.
                </p>
              ) : !result ? (
                <p role="status">Vérification sur l’hôte…</p>
              ) : !valid ? (
                <p>Le fil a changé. Rouvre la comparaison.</p>
              ) : (
                <>
                  {result.map((a) => (
                    <section key={a.threadId} className="detail-card">
                      <h4>
                        {connection.getState().agents.find((agent) => agent.id === a.agentId)
                          ?.name ?? a.agentId}
                        {a.planning ? " · Mode plan" : ""}
                      </h4>
                      <small>
                        {modeName[a.current]} → {modeName[target]}
                      </small>
                      {a.actions.map((action, i) => {
                        const before = action.result[a.current],
                          after = action.result[target];
                        return (
                          <div key={i}>
                            <p>{action.title}</p>
                            {before === after ? (
                              <strong>{resultName[before]} · inchangé</strong>
                            ) : (
                              <strong>
                                {resultName[before]} → {resultName[after]}
                              </strong>
                            )}
                            <br />
                            <small>{action.rule}</small>
                          </div>
                        );
                      })}
                    </section>
                  ))}
                  <button
                    className="b2 ink press"
                    disabled={target === current}
                    onClick={() => {
                      const t = connection.getState().threads.find((t) => t.id === thread.id);
                      if (t?.permissionMode === current && t.agentId === thread.agentId)
                        apply(target);
                    }}
                  >
                    Appliquer {modeName[target]}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}
    </details>
  );
}
