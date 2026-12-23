import { proceduresText } from "../i18n/messages/procedures.ts";
import { stamp } from "../i18n/locale.ts";
import type { AgentInfo, Project } from "@moonagentic/protocol";
import { useLayoutEffect, useState } from "react";
import { tr } from "../i18n/text.ts";
import { localValue, missingLocalTime } from "./analysis.ts";
import { connection, newId } from "../connection.ts";
import { readPref, writePref } from "../prefs.ts";
import { Sheet } from "../v2/Sheet.tsx";
import { actions, bindPlan, delivery, template, type Phase } from "./procedure.ts";

const key = "planner.procedures";
function loadSlots(): (Phase[] | undefined)[] {
  try {
    const saved = JSON.parse(readPref(key) ?? "[]") as unknown;
    if (Array.isArray(saved)) return saved.slice(0, 5).map(template);
  } catch {
    /* fall back to the built-in plan */
  }
  return [];
}
function start() {
  return localValue(Date.now() + 3600000);
}
export function Procedure({
  projects,
  agents,
  onClose,
  onCreated,
}: {
  projects: Project[];
  agents: AgentInfo[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [saved, setSaved] = useState(loadSlots);
  const [slot, setSlot] = useState(0);
  const [phases, setPhases] = useState<Phase[]>(saved[0] ?? delivery);
  const [projectId, setProject] = useState("");
  const [objective, setObjective] = useState("");
  const [evidence, setEvidence] = useState("");
  const [when, setWhen] = useState(start);
  const [roles, setRoles] = useState<Record<number, string>>({});
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const patch = (i: number, update: Partial<Phase>) =>
    setPhases((list) => list.map((p, j) => (i === j ? { ...p, ...update } : p)));
  const change = (next: Phase[]) => {
    setPhases(next);
    setStatus("");
    setRoles({});
  };
  const plans = bindPlan(phases, objective, roles, evidence);
  const project = projects.find((p) => p.id === projectId);
  const withdrawn = !!projectId && !project;
  // Don't leave a stale preview exposed if the other screen locks the project.
  useLayoutEffect(() => {
    if (withdrawn) onClose();
  }, [withdrawn, onClose]);
  if (withdrawn) return null;
  const at = Date.parse(when);
  const invalidTime = missingLocalTime(when);
  const ready =
    !!project &&
    !!objective.trim() &&
    !invalidTime &&
    at > Date.now() &&
    plans.every((p) => !p.agentId || agents.some((a) => a.id === p.agentId && a.available));
  const save = () => {
    const next = loadSlots();
    next[slot] = template(phases);
    const encoded = JSON.stringify(next);
    writePref(key, encoded);
    if (readPref(key) !== encoded) {
      setStatus(proceduresText("storageUnavailableTemplateNotSaved"));
      return;
    }
    setSaved(next);
    setStatus(proceduresText("templateSavedDevice", slot + 1));
  };
  const create = async () => {
    if (!preview || !ready || busy) return;
    if (at <= Date.now()) {
      setError(proceduresText("chooseStartFuture"));
      return;
    }
    setBusy(true);
    try {
      await connection.ask({
        type: "planner.procedure",
        requestId: newId(),
        projectId,
        at,
        stages: plans,
      });
      onCreated(projectId);
    } catch (e) {
      setError(e instanceof Error ? e.message : proceduresText("creationRefused"));
      setBusy(false);
    }
  };
  return (
    <Sheet
      title={preview ? proceduresText("procedurePreview") : tr("procedures")}
      open
      onClose={onClose}
    >
      <div className="detail-page" key={String(preview)}>
        {error && <p role="alert">{error}</p>}
        {preview ? (
          <>
            <h3>
              {project?.name ?? proceduresText("projectUnavailable")} · {stamp(at)}
            </h3>
            <p>{proceduresText("accessConfirmationApprovePausedStep")}</p>
            {plans.map((p, i) => (
              <div className="detail-card" key={i}>
                <h4>
                  {proceduresText(
                    "step",
                    i + 1,
                    p.after === undefined
                      ? proceduresText("start")
                      : proceduresText("after", p.after + 1),
                    p.pause ? proceduresText("manualPause") : "",
                  )}
                </h4>
                <small>
                  {agents.find((a) => a.id === p.agentId)?.name ??
                    proceduresText("coordinatorsChoice")}
                </small>
                <p style={{ whiteSpace: "pre-wrap" }}>{p.text}</p>
              </div>
            ))}
            <div className="detail-actions">
              <button
                className="b2 soft press"
                disabled={busy}
                onClick={() => {
                  setPreview(false);
                  setError("");
                }}
              >
                {tr("edit")}
              </button>
              <button
                className="b2 ink press"
                disabled={busy || !ready}
                onClick={() => void create()}
              >
                {proceduresText("createTasks", plans.length)}
              </button>
            </div>
            {!ready && <p role="status">{proceduresText("checkStartAgentsProjectBefore")}</p>}
          </>
        ) : (
          <>
            <section className="detail-card">
              <h3>{proceduresText("templateDevice")}</h3>
              <label>
                {proceduresText("location")}
                <select
                  value={slot}
                  onChange={(e) => {
                    const i = Number(e.target.value);
                    setSlot(i);
                    change(saved[i] ?? delivery);
                  }}
                >
                  {Array.from({ length: 5 }, (_, i) => (
                    <option key={i} value={i}>
                      {proceduresText(
                        "template",
                        i + 1,
                        saved[i]
                          ? proceduresText("steps", saved[i]!.length)
                          : proceduresText("free"),
                      )}
                    </option>
                  ))}
                </select>
              </label>
              <small>{proceduresText("onlyPresetTitlesLinksPauses")}</small>
              <div className="detail-actions">
                <button className="b2 soft press" onClick={() => change(delivery)}>
                  {proceduresText("standardRelease")}
                </button>
                <button className="b2 soft press" onClick={() => change(saved[slot] ?? delivery)}>
                  {tr("refreshContent")}
                </button>
              </div>
            </section>
            <h3>{proceduresText("launchSettings")}</h3>
            <label>
              {proceduresText("destinationProject")}
              <select
                value={projectId}
                onChange={(e) => {
                  if (projectId) {
                    setObjective("");
                    setEvidence("");
                    setWhen(start());
                    setRoles({});
                    setError("");
                  }
                  setProject(e.target.value);
                }}
              >
                <option value="">{proceduresText("chooseProject")}</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {projectId && projects.length > 1 && (
              <small>{proceduresText("changingProjectClearsLaunchSettings")}</small>
            )}
            {!projects.length && <p>{proceduresText("openProjectChooseCoordinatorUse")}</p>}
            <label>
              {proceduresText("startDevice")}
              <input
                type="datetime-local"
                value={when}
                aria-invalid={invalidTime}
                onChange={(e) => setWhen(e.target.value)}
              />
            </label>
            {invalidTime && <p role="alert">{tr("plannerInvalidTime")}</p>}
            <label>
              {proceduresText("sharedGoal")}
              <textarea
                rows={2}
                maxLength={1500}
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
              />
            </label>
            <label>
              {proceduresText("evidenceProvideEachStepOptional")}
              <input
                maxLength={600}
                value={evidence}
                onChange={(e) => setEvidence(e.target.value)}
              />
            </label>
            {phases.map((p, i) => (
              <section className="detail-card" key={i}>
                <label>
                  {proceduresText("step2", i + 1)}
                  <select
                    value={p.action}
                    onChange={(e) => patch(i, { action: Number(e.target.value) })}
                  >
                    {actions.map((a, j) => (
                      <option key={j} value={j}>
                        {a()}
                      </option>
                    ))}
                  </select>
                </label>
                {i > 0 && (
                  <label>
                    {proceduresText("trigger")}
                    <select
                      value={p.after ?? ""}
                      onChange={(e) =>
                        patch(i, {
                          after: e.target.value === "" ? undefined : Number(e.target.value),
                        })
                      }
                    >
                      <option value="">{proceduresText("start")}</option>
                      {phases.slice(0, i).map((_, j) => (
                        <option key={j} value={j}>
                          {proceduresText("afterStep", j + 1)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  {proceduresText("agentCharge")}
                  <select
                    value={roles[i] ?? ""}
                    onChange={(e) => setRoles({ ...roles, [i]: e.target.value })}
                  >
                    <option value="">{proceduresText("coordinatorsChoice")}</option>
                    {agents
                      .filter((a) => a.available)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="check-line">
                  <input
                    type="checkbox"
                    checked={p.pause}
                    onChange={(e) => patch(i, { pause: e.target.checked })}
                  />
                  {proceduresText("pauseBeforeStep", i + 1)}
                </label>
              </section>
            ))}
            <div className="detail-actions">
              <button
                className="b2 soft press"
                disabled={phases.length >= 30}
                onClick={() =>
                  setPhases([...phases, { action: 0, after: phases.length - 1, pause: true }])
                }
              >
                {proceduresText("addStep")}
              </button>
              <button
                className="b2 soft press"
                disabled={phases.length === 1}
                onClick={() => {
                  setRoles({ ...roles, [phases.length - 1]: "" });
                  setPhases(phases.slice(0, -1));
                }}
              >
                {proceduresText("removeLastOne")}
              </button>
            </div>
            <button className="b2 soft press" onClick={save}>
              {proceduresText(
                "template2",
                saved[slot] ? proceduresText("replace") : proceduresText("save"),
                slot + 1,
              )}
            </button>
            {status && <p role="status">{status}</p>}
            {!ready && <small>{proceduresText("openPreviewChooseProjectStart")}</small>}
            <button className="b2 ink press" disabled={!ready} onClick={() => setPreview(true)}>
              {proceduresText("previewProcedure")}
            </button>
          </>
        )}
      </div>
    </Sheet>
  );
}
