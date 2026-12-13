import { tr } from "../i18n/text.ts";
import { region } from "../i18n/locale.ts";
import {
  DEFAULT_MAX_TURNS,
  dependencyProblem,
  plannerForecast,
  plannerTitle,
  plannerWaiting,
  plannerRevision,
  type PlannerTask,
  type Project,
  type Thread,
} from "@moonagentic/protocol";
import { useState } from "react";
import { Sheet } from "../v2/Sheet.tsx";
import { connection, newId } from "../connection.ts";
import { dependencies, projectLoad } from "./analysis.ts";

const fmt = (zone?: string) =>
  new Intl.DateTimeFormat(region(), {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: zone,
  });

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
  const local = fmt();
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
      <Sheet title={tr("missingTask")} open onClose={onClose}>
        <p className="detail-page">{tr("goneTask")}</p>
      </Sheet>
    );
  const graph = dependencies(tasks, id, after);
  const reason = after && dependencyProblem(map, id, after);
  const label = (t: PlannerTask) => plannerTitle(t.text);
  const chain = [...graph.parents.toReversed(), task];
  const obsolete = !initial || plannerRevision(task) !== plannerRevision(initial);
  const mayEdit = plannerWaiting(task) && !obsolete && !busy;
  const write = async (patch: { at: number } | { after: string | null }) => {
    if (!mayEdit) return;
    setBusy(true);
    setError("");
    try {
      await connection.ask({
        type: "planner.update",
        id,
        requestId: newId(),
        expected: plannerRevision(task),
        ...patch,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("changeRefused"));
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
  const invalidTime = date !== "" && (!Number.isFinite(at) || localValue(at) !== date);
  const move = !invalidTime && at > now && date !== localValue(task.at ?? now);
  const load = (change: boolean) => {
    const rows = projectLoad(tasks, threads, maxTurns, now, change ? { id, at } : undefined);
    const target = rows.find((row) => row.id === id);
    if (!target) return null;
    const near = rows.filter((s) => Math.abs(s.at - target.at) < 3600000 && !s.other);
    const occupied = rows.filter((s) => s.other);
    const wait = (v: number) => Math.ceil(v / 60000);
    return (
      <div className="detail-card">
        <h4>
          {change ? tr("proposedTime") : tr("currentTime")} · {local.format(target.at)}
        </h4>
        <small>
          {near.length} {tr("startsSoon")} {maxTurns} {tr("sharedSlots")}
        </small>
        {!!occupied.length && (
          <details>
            <summary>{tr("plannerWork", occupied.length)}</summary>
            <ul>
              {occupied.slice(0, 20).map((row) => (
                <li key={row.id}>
                  {row.agent} · {tr(row.other === "queued" ? "plannerQueued" : "plannerThread")}
                  {row.reason && " · " + row.reason}
                </li>
              ))}
            </ul>
            {occupied.length > 20 && <small>{tr("plannerWorkLimit")}</small>}
          </details>
        )}
        <ul>
          {near.map((row) => (
            <li key={row.id + "-" + row.at}>
              {local.format(row.at)} · {row.agent} · {label(map.get(row.id)!)}
              {row.reason && <strong> · {row.reason}</strong>}
              <br />
              <small>
                {row.blocked || !Number.isFinite(row.late)
                  ? tr("unknownWait")
                  : tr("waitRange", wait(row.early), wait(row.late))}
              </small>
            </li>
          ))}
        </ul>
      </div>
    );
  };
  return (
    <Sheet open onClose={onClose} title={tr("timing")} sub={label(task)}>
      <div className="detail-page">
        {(error || obsolete) && <p role="alert">{error || tr("changedTask")}</p>}
        {task.repeat && (
          <section className="detail-card">
            <h3>{tr("nextRuns")}</h3>
            <small>
              {host && task.state !== "paused" ? tr("hostCalendar", zone) : tr("estimateLocal")}
            </small>
            <ol>
              {times
                .filter((t) => t >= now)
                .slice(0, 5)
                .map((t) => (
                  <li key={t}>
                    {local.format(t)} {tr("plannerHere")}
                    {host && (
                      <>
                        {" "}
                        · {host.format(t)} {tr("onHost")}
                      </>
                    )}
                  </li>
                ))}
            </ol>
            <small>{tr("dstHint")}</small>
          </section>
        )}
        <div className="detail-actions">
          <h3>{tr("dependencies")}</h3>
          <button className="b2 soft press" aria-pressed={!linear} onClick={() => setLinear(false)}>
            {tr("diagram")}
          </button>
          <button className="b2 soft press" aria-pressed={linear} onClick={() => setLinear(true)}>
            {tr("list")}
          </button>
        </div>
        <p role="status">
          {graph.cycle
            ? tr("cycle")
            : graph.missing
              ? tr("dependencyMissing")
              : graph.blocking
                ? tr(
                    "firstBlocker",
                    label(graph.blocking),
                    graph.blocking.ask ? tr("humanWait") : "",
                  )
                : tr("nothingBlocks")}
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
            <summary>
              {graph.downstream.length} {tr("dependentTasks")}
            </summary>
            <ul>
              {graph.downstream.map((t) => (
                <li key={t.id}>
                  <button className="detail-link" onClick={() => onInspect(t.id)}>
                    {label(t)}
                  </button>{" "}
                  {tr("after")}{" "}
                  {t.after && map.has(t.after) ? label(map.get(t.after)!) : tr("unavailableTask")}
                </li>
              ))}
            </ul>
          </details>
        )}
        {plannerWaiting(task) && !task.repeat && (
          <>
            <label>
              {tr("simulateLink")}
              <select value={after} onChange={(e) => setAfter(e.target.value)}>
                <option value="">{tr("noTask")}</option>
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
                <p>{after ? tr("linkedHint") : tr("unlinkedHint")}</p>
                <button
                  className="b2 ink press"
                  disabled={!mayEdit || !!reason}
                  onClick={() => void write({ after: after || null })}
                >
                  {tr("confirmLink")}
                </button>
              </>
            )}
          </>
        )}
        {task.state === "next" && task.at !== undefined && !after && (
          <>
            <h3>{tr("compareLoad")}</h3>
            <small>{tr("loadHint")}</small>
            {load(false)}
            {!task.repeat && (
              <>
                <label>
                  {tr("otherTime")}
                  <input
                    type="datetime-local"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </label>
                {invalidTime && <p role="alert">{tr("plannerInvalidTime")}</p>}
                {move && load(true)}
                <button
                  className="b2 ink press"
                  disabled={!mayEdit || !move}
                  onClick={() => void write({ at })}
                >
                  {tr("confirmMove")}
                </button>
              </>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
