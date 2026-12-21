import {
  handoffRevision,
  planModes,
  type AgentInfo,
  type HandoffReceipt,
  type Thread,
  type McpServerInfo,
} from "@moonagentic/protocol";
import { useState, useSyncExternalStore } from "react";
import { appLock } from "../app-lock.ts";
import { useLocale } from "../i18n/locale.ts";
import { handoffText } from "../i18n/messages/handoff.ts";
import { mcpInProject } from "../mcp-scope.ts";
import { compareRoute, confirmHandoff, type ProposedRoute } from "../thread-model.ts";
import { Sheet } from "../v2/Sheet.tsx";

const steps = {
  get agent() {
    return handoffText("agent");
  },
  get model() {
    return handoffText("model");
  },
  get mode() {
    return handoffText("mode");
  },
  get effort() {
    return handoffText("effort");
  },
  get done() {
    return handoffText("done");
  },
};
function destination(a: AgentInfo | undefined, id: string, model: string | undefined) {
  return [
    a?.name ?? id,
    a?.models?.find((m) => m.id === model)?.name ?? model ?? handoffText("defaultModel"),
  ].join(" · ");
}
function commands(a: AgentInfo | undefined) {
  return a?.commands?.map((c) => "/" + c.name).join(", ") || handoffText("noCommands");
}

export default function Handoff({
  thread,
  proposal,
  agents,
  servers,
  onClose,
}: {
  thread: Thread;
  proposal: ProposedRoute;
  agents: AgentInfo[];
  servers: McpServerInfo[];
  onClose: () => void;
}) {
  useLocale();
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const [before] = useState(thread);
  const [preview] = useState(() => compareRoute(thread, proposal.route, agents));
  const { from, to, model, effort, settings, planning, offered } = preview;
  const [receipt, setReceipt] = useState<HandoffReceipt>();
  const [consent, setConsent] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const switching = thread.agentId !== proposal.route.agentId;
  const exposure = servers
    .filter((s) => s.enabled && mcpInProject(s, thread.projectId))
    .map((s) => s.name);
  const scope = JSON.stringify([
    handoffRevision(thread),
    exposure,
    to?.name,
    proposal.route.agentId,
    model,
  ]);
  const blocked =
    thread.status === "running" ||
    thread.status === "waiting" ||
    !!thread.queue?.length ||
    !!thread.held;
  const nextEffort = Object.values(settings ?? {}).join(", ");
  const done =
    receipt?.phase === "done" &&
    receipt.live &&
    receipt.agentId === thread.agentId &&
    receipt.model === thread.model &&
    Object.entries(receipt.settings ?? {}).every(([k, v]) => thread.settings?.[k] === v);
  async function apply() {
    if (busy || blocked || !to || (switching && consent !== scope)) return;
    setBusy(true);
    setError("");
    setReceipt(undefined);
    try {
      const reply = await confirmHandoff(
        thread,
        to,
        { agentId: to.id, model, settings },
        planning,
        consent === scope,
      );
      setReceipt(reply);
    } catch (e) {
      setError(e instanceof Error ? e.message : handoffText("noReceipt"));
    } finally {
      setBusy(false);
      setConsent("");
    }
  }
  if (locked) return null;
  return (
    <Sheet open onClose={onClose} title={handoffText("title")} sub={thread.title}>
      <div className="detail-page">
        <section className="detail-card">
          <strong>
            {destination(from, before.agentId, before.model)} →{" "}
            {destination(to, proposal.route.agentId, model)}
          </strong>
          <p>
            {handoffText(planning ? "planOn" : "planOff")}
            {planning && !planModes(offered) && handoffText("planUnverified")}
          </p>
          <p>
            {handoffText(
              "effortLine",
              effort ?? handoffText("effortUnknown"),
              nextEffort || handoffText("effortDefault"),
            )}
            {effort && !nextEffort && handoffText("effortDropped")}
          </p>
          <p>{handoffText("toolsLine", commands(from), commands(to))}</p>
          <p>
            {handoffText(
              "mcpLine",
              exposure.join(", ") || handoffText("none"),
              thread.permissionMode,
            )}
          </p>
          <p>
            {handoffText(before.agentId !== proposal.route.agentId ? "crossAgent" : "sameAgent")}
            {handoffText("noMessageSent")}
          </p>
        </section>
        {receipt && (
          <section className="detail-card" role="status">
            <strong>
              {done
                ? handoffText("done")
                : receipt.phase === "done"
                  ? handoffText("changedAfter")
                  : handoffText("toCheck", steps[receipt.phase])}
            </strong>
            <p>
              {handoffText(receipt.live ? "liveSession" : "savedValues")} ·{" "}
              {destination(
                agents.find((a) => a.id === receipt.agentId),
                receipt.agentId,
                receipt.model,
              )}
            </p>
            <p>
              {handoffText(receipt.planning ? "planStateOn" : "planStateOff")} ·{" "}
              {Object.entries(receipt.settings ?? {})
                .map(([id, value]) => id + " = " + value)
                .join(", ") || handoffText("noSettings")}
            </p>
            {receipt.error && (
              <p>
                {receipt.error} {handoffText(receipt.changed ? "alreadyChanged" : "noChangeSaved")}
              </p>
            )}
          </section>
        )}
        {busy && <p role="status">{handoffText("checking")}</p>}
        {!done && !busy && (
          <>
            {blocked && <p role="status">{handoffText("blocked")}</p>}
            {!to?.available && <p role="alert">{handoffText("unavailable")}</p>}
            {error && <p role="alert">{error}</p>}
            {switching && (
              <label className="check-line">
                <input
                  type="checkbox"
                  checked={consent === scope}
                  onChange={(e) => setConsent(e.target.checked ? scope : "")}
                />
                {handoffText("consent", to?.name ?? proposal.route.agentId)}
              </label>
            )}
            <div className="detail-actions">
              <button type="button" className="b2 soft press" onClick={onClose}>
                {handoffText("cancel")}
              </button>
              <button
                type="button"
                className="b2 ink press"
                disabled={!to?.available || blocked || (switching && consent !== scope)}
                onClick={() => void apply()}
              >
                {handoffText(receipt || error ? "retry" : "apply")}
              </button>
            </div>
          </>
        )}
        {done && (
          <button type="button" className="b2 ink press" onClick={onClose}>
            {handoffText("back")}
          </button>
        )}
      </div>
    </Sheet>
  );
}
