import { stamp } from "../i18n/locale.ts";
import type { AgentInfo, McpServerInfo, Project } from "@moonagentic/protocol";
import { useState, useMemo } from "react";
import { Sheet } from "../v2/Sheet.tsx";
import { matrixRows, type Catalog } from "./matrix.ts";

export function Matrix({
  servers,
  projects,
  agents,
  catalog,
  draft,
  onClose,
  apply,
  busy,
  error,
}: {
  servers: McpServerInfo[];
  projects: Project[];
  agents: AgentInfo[];
  catalog: Catalog;
  draft?: McpServerInfo;
  onClose: () => void;
  apply?: () => void;
  busy?: boolean;
  error?: string;
}) {
  const [id, choose] = useState(servers[0]?.id),
    [q, search] = useState(""),
    [changesOnly, filter] = useState(!!draft),
    [count, more] = useState(50);
  const server = servers.find((s) => s.id === id);
  const rows = useMemo(
    () => (server ? matrixRows(server, draft ?? server, projects, agents) : []),
    [server, draft, projects, agents],
  );
  const seen = server ? catalog[server.id] : undefined;
  const found = rows.filter(
    (row) =>
      (!changesOnly || !!row.change) &&
      (row.project + " " + row.agent).toLowerCase().includes(q.trim().toLowerCase()),
  );
  const when = (at: number) => stamp(at);
  return (
    <Sheet
      open
      tall
      onClose={onClose}
      title="Matrice des accès MCP"
      sub={draft ? "Avant et après le changement" : "Consultation sans connexion externe"}
    >
      <div className="detail-page">
        {servers.length > 1 && (
          <label>
            Connecteur
            <select value={id} onChange={(e) => choose(e.target.value)}>
              {servers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {server ? (
          <>
            <h3>
              {server.name} · {server.transport.toUpperCase()}
            </h3>
            <p>
              Connexion actuelle inconnue. La portée indique ce que le serveur propose aux nouvelles
              sessions. Les projets verrouillés restent masqués.
            </p>
            {server.transport === "http" && (
              <p>La réception dépend aussi de la prise en charge HTTP par l’agent.</p>
            )}
            <p>
              Entrées de connexion ·{" "}
              {server.secretNames.length
                ? server.secretNames.map((k) => k + " = ••••").join(", ")
                : "aucun secret déclaré"}
            </p>
            {seen?.failedAt && <p>Échec de vérification le {when(seen.failedAt)}.</p>}
            {seen?.at ? (
              <details className="detail-card" open>
                <summary>
                  Dernière liste · {seen.tools.length} outils · {when(seen.at)}
                </summary>
                {seen.tools.map((tool, i) => (
                  <p key={i}>
                    <strong>{tool.name}</strong> ·{" "}
                    {tool.inputs?.length
                      ? "champs annoncés · " + tool.inputs.join(", ")
                      : "entrées non précisées"}
                  </p>
                ))}
                <small>
                  La même règle de distribution s’applique à tous les outils de ce connecteur.
                  Aucune valeur d’argument transmise ici.
                </small>
              </details>
            ) : (
              <p>
                Outils inconnus. La vérification active se lance séparément dans la fiche du
                connecteur.
              </p>
            )}
            {draft && (
              <>
                <h4>
                  {rows.filter((r) => r.change > 0).length} accès ajoutés ·{" "}
                  {rows.filter((r) => r.change < 0).length} retirés
                </h4>
                <p>
                  Pour revenir à la portée précédente, utilise « Préparer le retour » dans cette
                  fiche avant de la fermer. Les sessions déjà ouvertes conservent leurs connexions.
                </p>
                <label className="check-line">
                  <input
                    type="checkbox"
                    checked={changesOnly}
                    onChange={(e) => filter(e.target.checked)}
                  />
                  Seulement les changements
                </label>
              </>
            )}
            <label>
              Projet ou agent
              <input type="search" value={q} onChange={(e) => search(e.target.value)} />
            </label>
            <small>{found.length} lignes · fils et revues</small>
            {found.slice(0, count).map((row, i) => (
              <details className="detail-card" key={i}>
                <summary>
                  {row.project} × {row.agent} · {row.review ? "revue" : "fil"} ·{" "}
                  {row.change > 0
                    ? "gain"
                    : row.change < 0
                      ? "retrait"
                      : row.next.allowed
                        ? "prévu"
                        : "exclu"}
                </summary>
                {draft && <p>Avant · {row.prev.reason}</p>}
                <p>
                  {draft ? "Après · " : ""}
                  {row.next.reason}
                </p>
                {!row.available && <p>Agent indisponible sur cette machine.</p>}
              </details>
            ))}
            {found.length > count && (
              <button type="button" className="b2 soft press" onClick={() => more(count + 50)}>
                Afficher la suite
              </button>
            )}
          </>
        ) : (
          <p>Connecteur indisponible.</p>
        )}
        {error && <p role="alert">{error}</p>}
        {apply && server && (
          <button type="button" className="b2 ink press" disabled={busy} onClick={apply}>
            Appliquer cette portée
          </button>
        )}
        <button type="button" className="b2 soft press" disabled={busy} onClick={onClose}>
          Retour
        </button>
      </div>
    </Sheet>
  );
}
