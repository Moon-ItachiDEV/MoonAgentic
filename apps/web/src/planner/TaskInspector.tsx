import {
  DEFAULT_MAX_TURNS,
  dependencyProblem,
  plannerForecast,
  plannerTitle,
  plannerWaiting,
  type PlannerTask,
  type Project,
  type Thread,
} from "@moonagentic/protocol";
import { useState } from "react";
import { Sheet } from "../v2/Sheet.tsx";
import { connection, newId } from "../connection.ts";
import { dependencies, projectLoad } from "./analysis.ts";

const fmt = (zone?: string) =>
  new Intl.DateTimeFormat("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: zone,
  });
const local = fmt();
function localValue(at: number) {
  const d = new Date(at);
  return new Date(at - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function TaskInspector({
  id,
  tasks,
  now,
  projects,
  threads,
  maxTurns = DEFAULT_MAX_TURNS,
  onInspect,
  onClose,
}: {
  id: string;
  tasks: PlannerTask[];
  now: number;
  projects: Map<string, Project>;
  threads: Thread[];
  maxTurns?: number;
  onInspect: (id: string) => void;
  onClose: () => void;
}) {
  const map = new Map(tasks.map((t) => [t.id, t]));
  const task = map.get(id);
  const [linear, setLinear] = useState(false);
  const [initial] = useState(task);
  const [after, setAfter] = useState(task?.after ?? "");
  const [date, setDate] = useState(task?.at ? localValue(task.at) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!task)
    return (
      <Sheet title="Tâche indisponible" open onClose={onClose}>
        <p className="detail-page">La tâche n’est plus visible.</p>
      </Sheet>
    );
  const graph = dependencies(tasks, id, after);
  const reason = after && dependencyProblem(map, id, after);
  const label = (t: PlannerTask) => plannerTitle(t.text);
  const chain = [...graph.parents.toReversed(), task];
  const obsolete =
    task.at !== initial?.at ||
    task.after !== initial?.after ||
    task.state !== initial?.state ||
    task.repeat !== initial?.repeat;
  const mayEdit = plannerWaiting(task) && !obsolete && !busy;
  const write = async (patch: { at: number } | { after: string | null }) => {
    if (!mayEdit) return;
    setBusy(true);
    setError("");
    try {
      await connection.ask({ type: "planner.update", id, requestId: newId(), ...patch });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Changement refusé.");
      setBusy(false);
    }
  };
  const times =
    task.calendar?.times ?? plannerForecast(task, now) ?? (task.at !== undefined ? [task.at] : []);
  const zone = task.calendar?.zone;
  let host: Intl.DateTimeFormat | undefined;
  try {
    if (zone) host = fmt(zone);
  } catch {
    /* An older browser may not support the host zone. */
  }
  const at = Date.parse(date);
  const move = Number.isFinite(at) && at > now && date !== localValue(task.at ?? now);
  const load = (change: boolean) => {
    const rows = projectLoad(tasks, threads, maxTurns, now, change ? { id, at } : undefined);
    const target = rows.find((row) => row.id === id);
    if (!target) return null;
    const near = rows.filter((s) => Math.abs(s.at - target.at) < 3600000);
    const wait = (v: number) => Math.ceil(v / 60000);
    return (
      <div className="detail-card">
        <h4>
          {change ? "Horaire proposé" : "Horaire actuel"} · {local.format(target.at)}
        </h4>
        <small>
          {near.length} départs à moins d’une heure · {maxTurns} places partagées
        </small>
        <ul>
          {near.map((row) => (
            <li key={row.id + "-" + row.at}>
              {local.format(row.at)} · {row.agent} · {label(map.get(row.id)!)}
              {row.reason && <strong> · {row.reason}</strong>}
              <br />
              <small>
                {row.blocked || !Number.isFinite(row.late)
                  ? "Attente indéterminée"
                  : `Attente estimée de ${wait(row.early)} à ${wait(row.late)} min`}
              </small>
            </li>
          ))}
        </ul>
      </div>
    );
  };
  return (
    <Sheet open onClose={onClose} title="Horaires et dépendances" sub={label(task)}>
      <div className="detail-page">
        {(error || obsolete) && (
          <p role="alert">
            {error ||
              "La tâche a changé sur un autre appareil. Rouvre cet aperçu avant de modifier le planning."}
          </p>
        )}
        {task.repeat && (
          <section className="detail-card">
            <h3>Prochains passages</h3>
            <small>
              {host && task.state !== "paused"
                ? `Calendrier de l’hôte · ${zone}`
                : "Estimation, à confirmer sur l’hôte"}
            </small>
            <ol>
              {times
                .filter((t) => t >= now)
                .slice(0, 5)
                .map((t) => (
                  <li key={t}>
                    {local.format(t)} ici{host && <> · {host.format(t)} sur l’hôte</>}
                  </li>
                ))}
            </ol>
            <small>
              Le changement d’heure suit l’horloge de l’hôte. L’heure de départ effective dépend de
              la disponibilité de l’agent.
            </small>
          </section>
        )}
        <div className="detail-actions">
          <h3>Dépendances</h3>
          <button className="b2 soft press" aria-pressed={!linear} onClick={() => setLinear(false)}>
            Schéma
          </button>
          <button className="b2 soft press" aria-pressed={linear} onClick={() => setLinear(true)}>
            Liste
          </button>
        </div>
        <p role="status">
          {graph.cycle
            ? "Cycle détecté"
            : graph.missing
              ? "Dépendance indisponible"
              : graph.blocking
                ? `Premier obstacle · ${label(graph.blocking)}${graph.blocking.ask ? " · réponse humaine attendue" : ""}`
                : "Aucune tâche bloquante"}
        </p>
        <ol className={linear ? "" : "pn-chain"}>
          {chain.map((t) => (
            <li key={t.id}>
              <button
                className="detail-link"
                type="button"
                disabled={t.id === id}
                onClick={() => onInspect(t.id)}
              >
                {label(t)} · {projects.get(t.projectId)?.name}
              </button>
            </li>
          ))}
        </ol>
        {!!graph.downstream.length && (
          <details>
            <summary>{graph.downstream.length} tâches dépendantes</summary>
            <ul>
              {graph.downstream.map((t) => (
                <li key={t.id}>
                  <button className="detail-link" onClick={() => onInspect(t.id)}>
                    {label(t)}
                  </button>{" "}
                  après{" "}
                  {t.after && map.has(t.after)
                    ? label(map.get(t.after)!)
                    : "une tâche indisponible"}
                </li>
              ))}
            </ul>
          </details>
        )}
        {plannerWaiting(task) && !task.repeat && (
          <>
            <label>
              Simuler une dépendance
              <select value={after} onChange={(e) => setAfter(e.target.value)}>
                <option value="">Aucune tâche</option>
                {tasks
                  .filter(
                    (t) =>
                      t.id !== id &&
                      !t.repeat &&
                      t.endedAt === undefined &&
                      !["done", "miss", "todo"].includes(t.state),
                  )
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {projects.get(t.projectId)?.name} · {label(t)}
                    </option>
                  ))}
              </select>
            </label>
            {reason && <p role="alert">{reason}</p>}
            {after !== (task.after ?? "") && (
              <>
                <p>
                  {after
                    ? "La tâche attendra la fin de sa dépendance. Son horaire sera retiré."
                    : "La tâche redeviendra une tâche à faire, sans date."}
                </p>
                <button
                  className="b2 ink press"
                  disabled={!mayEdit || !!reason}
                  onClick={() => void write({ after: after || null })}
                >
                  Confirmer le lien
                </button>
              </>
            )}
          </>
        )}
        {task.state === "next" && task.at !== undefined && !after && (
          <>
            <h3>Comparer la charge</h3>
            <small>
              Simulation locale des départs visibles, dans l’ordre prévu. Une place par
              coordinateur. Durées d’après les tâches terminées du projet ou, à défaut, de 1 à 15
              minutes. Les quotas et interventions humaines rendent les délais incertains.
            </small>
            {load(false)}
            {!task.repeat && (
              <>
                <label>
                  Autre horaire sur cet appareil
                  <input
                    type="datetime-local"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </label>
                {move && load(true)}
                <button
                  className="b2 ink press"
                  disabled={!mayEdit || !move}
                  onClick={() => void write({ at })}
                >
                  Confirmer le déplacement
                </button>
              </>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
