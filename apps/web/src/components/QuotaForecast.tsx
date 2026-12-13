import type { AgentInfo, FavoriteRef, QuotaScenario } from "@moonagentic/protocol";
import { useEffect, useState, useSyncExternalStore } from "react";
import { connection, newId } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";

export function QuotaForecast({
  projectId,
  agents,
  onClose,
}: {
  projectId: string;
  agents: AgentInfo[];
  onClose: () => void;
}) {
  const threads = useSyncExternalStore(connection.subscribe, () => connection.getState().threads);
  const [selected, select] = useState("");
  const [unknown, setUnknown] = useState(false);
  const [tick, setTick] = useState(0);
  const [answer, setAnswer] = useState<{ at: number; lines: QuotaScenario[] }>();
  const [error, setError] = useState("");
  const name = (m: FavoriteRef) => {
    const a = agents.find((a) => a.id === m.agentId);
    return (
      (a?.name ?? m.agentId) +
      " · " +
      (a?.models?.find((x) => x.id === m.model)?.name ?? (m.model || "Modèle par défaut"))
    );
  };
  useEffect(() => {
    let live = true;
    setAnswer(undefined);
    setError("");
    void connection
      .ask({
        type: "project.quotaPreview",
        projectId,
        requestId: newId(),
        unknown,
        ...(selected ? { threadId: selected } : {}),
      })
      .then(
        (reply) => {
          if (live) setAnswer(reply);
        },
        () => {
          if (live) setError("Simulation indisponible. Vérifie le projet et la connexion.");
        },
      );
    return () => {
      live = false;
    };
  }, [projectId, selected, unknown, tick]);
  return (
    <Sheet
      open
      title="Simuler une limite"
      onClose={onClose}
      sub="Lecture seule · aucune session lancée"
    >
      <div className="detail-page">
        <label>
          Modèle qui atteint sa limite
          <select value={selected} onChange={(e) => select(e.target.value)}>
            <option value="">Tous les rôles · modèles principaux</option>
            {threads
              .filter((t) => t.projectId === projectId && !t.bot)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
          </select>
        </label>
        <label className="check-line">
          <input type="checkbox" checked={unknown} onChange={(e) => setUnknown(e.target.checked)} />
          Supposer tous les quotas inconnus
        </label>
        <small>
          En cas de limites successives, l’hôte examine d’abord les choix du projet, puis le secours
          du rôle. Il peut essayer un modèle dont le quota est inconnu. Les données en cache peuvent
          dater. Crédits, pourcentages et devises restent séparés.
        </small>
        <button className="b2 soft press" onClick={() => setTick((n) => n + 1)}>
          Recalculer avec les données en mémoire
        </button>
        {error && <p role="alert">{error}</p>}
        {answer && <small>Simulation du {new Date(answer.at).toLocaleString("fr-FR")}</small>}
        {answer?.lines.map((row) => {
          let rank = 0;
          return (
            <section className="detail-card" key={row.label}>
              <h4>{row.label}</h4>
              {row.primary && <p>Limite simulée · {name(row.primary)}</p>}
              {row.unavailable ? (
                <p>{row.unavailable}</p>
              ) : (
                <>
                  {row.choices.map((m, i) => (
                    <div key={i}>
                      <p>
                        <b>
                          {m.reason ? "Écarté" : `Essai ${++rank}`} · {name(m.ref)}
                        </b>{" "}
                        · {m.via === "role" ? "rôle" : "projet"}
                      </p>
                      {m.reason && <p>{m.reason}</p>}
                      <small>
                        {m.quota === "unknown"
                          ? "Quota inconnu"
                          : m.quota === "spent"
                            ? "Limite atteinte"
                            : "Aucune limite active connue"}
                        {m.readAt && " · relevé du " + new Date(m.readAt).toLocaleString("fr-FR")}
                        {m.reset &&
                          " · réinitialisation prévue le " +
                            new Date(m.reset).toLocaleString("fr-FR")}
                      </small>
                      {m.extra.map((s, n) => (
                        <p key={n}>{s}</p>
                      ))}
                      {m.losses.map((s, n) => (
                        <p key={n}>{s}</p>
                      ))}
                      {!m.reason && (
                        <p>
                          {m.back
                            ? row.returnAt
                              ? "Retour à vérifier à partir du " +
                                new Date(row.returnAt + 60_000).toLocaleString("fr-FR")
                              : "Retour automatique prévu · date inconnue"
                            : "Pas de retour automatique après réussite"}
                        </p>
                      )}
                    </div>
                  ))}
                  <p>
                    {rank ? "Après épuisement des secours" : "Sans secours admissible"} ·{" "}
                    {row.resume
                      ? "attente et nouvelle vérification du quota"
                      : "arrêt, reprise manuelle"}
                  </p>
                </>
              )}
            </section>
          );
        })}
        <small>
          La date de retour dépend du dernier relevé et de la fin du tour. Si la date est inconnue,
          l’hôte peut réessayer après 30 minutes. Les outils et les capacités réelles restent à
          confirmer par l’agent.
        </small>
        <button className="b2 soft press" onClick={onClose}>
          Fermer la simulation
        </button>
      </div>
    </Sheet>
  );
}
