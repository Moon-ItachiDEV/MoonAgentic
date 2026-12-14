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
import { mcpInProject } from "../mcp-scope.ts";
import { compareRoute, confirmHandoff, type ProposedRoute } from "../thread-model.ts";
import { Sheet } from "../v2/Sheet.tsx";

const steps = {
  agent: "Agent",
  model: "Modèle",
  mode: "Mode plan",
  effort: "Effort",
  done: "Terminé",
};
function destination(a: AgentInfo | undefined, id: string, model: string | undefined) {
  return [
    a?.name ?? id,
    a?.models?.find((m) => m.id === model)?.name ?? model ?? "Modèle par défaut",
  ].join(" · ");
}
function commands(a: AgentInfo | undefined) {
  return a?.commands?.map((c) => "/" + c.name).join(", ") || "Commandes non annoncées";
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
      setError(
        e instanceof Error ? e.message : "Aucune confirmation. Vérifie le fil avant de réessayer.",
      );
    } finally {
      setBusy(false);
      setConsent("");
    }
  }
  if (locked) return null;
  return (
    <Sheet open onClose={onClose} title="Vérifier la passation" sub={thread.title}>
      <div className="detail-page">
        <section className="detail-card">
          <strong>
            {destination(from, before.agentId, before.model)} →{" "}
            {destination(to, proposal.route.agentId, model)}
          </strong>
          <p>
            Mode plan {planning ? "actif → maintien obligatoire" : "inactif → inactif"}.{" "}
            {planning &&
              !planModes(offered) &&
              "Prise en charge à vérifier. En cas de refus, la passation s’arrête."}
          </p>
          <p>
            Effort {effort ?? "non indiqué"} → {nextEffort || "valeur de l’agent"}.{" "}
            {effort &&
              !nextEffort &&
              "L’ancien niveau ne figure pas dans les choix connus. Il ne sera pas imposé."}
          </p>
          <p>
            Outils déclarés · {commands(from)} → {commands(to)}. Les outils internes du fournisseur
            peuvent varier.
          </p>
          <p>
            Connexions MCP du projet · {exposure.join(", ") || "aucune"}. Accès du fil conservé ·{" "}
            {thread.permissionMode}.
          </p>
          <p>
            {before.agentId !== proposal.route.agentId
              ? "La nouvelle session peut accéder au dossier du fil. Au prochain message, l’agent pourra recevoir l’historique récent ou les échanges depuis son dernier passage, les références aux pièces jointes et la mémoire applicable."
              : "Même agent. Le contexte de la discussion reste accessible au modèle choisi, qui peut utiliser un autre fournisseur."}{" "}
            Aucun message n’est envoyé par cette vérification.
          </p>
        </section>
        {receipt && (
          <section className="detail-card" role="status">
            <strong>
              {done
                ? "Terminé"
                : receipt.phase === "done"
                  ? "Le fil a changé depuis la vérification"
                  : "À vérifier · " + steps[receipt.phase]}
            </strong>
            <p>
              {receipt.live ? "Session observée" : "Valeurs enregistrées, session non confirmée"} ·{" "}
              {destination(
                agents.find((a) => a.id === receipt.agentId),
                receipt.agentId,
                receipt.model,
              )}
            </p>
            <p>
              Mode plan {receipt.planning ? "actif" : "inactif"} ·{" "}
              {Object.entries(receipt.settings ?? {})
                .map(([id, value]) => id + " = " + value)
                .join(", ") || "Aucun réglage annoncé"}
            </p>
            {receipt.error && (
              <p>
                {receipt.error}{" "}
                {receipt.changed
                  ? "Le fil a déjà changé. Vérifie les valeurs avant tout envoi."
                  : "Aucun changement enregistré."}
              </p>
            )}
          </section>
        )}
        {busy && <p role="status">Vérification de la session et des réglages…</p>}
        {!done && !busy && (
          <>
            {blocked && <p role="status">Attends la fin du travail et des messages en attente.</p>}
            {!to?.available && <p role="alert">Cet agent est indisponible.</p>}
            {error && <p role="alert">{error}</p>}
            {switching && (
              <label className="check-line">
                <input
                  type="checkbox"
                  checked={consent === scope}
                  onChange={(e) => setConsent(e.target.checked ? scope : "")}
                />
                J’autorise la transmission de cet historique à {to?.name ?? proposal.route.agentId}.
              </label>
            )}
            <div className="detail-actions">
              <button type="button" className="b2 soft press" onClick={onClose}>
                Annuler
              </button>
              <button
                type="button"
                className="b2 ink press"
                disabled={!to?.available || blocked || (switching && consent !== scope)}
                onClick={() => void apply()}
              >
                {receipt || error ? "Reprendre la vérification" : "Appliquer et vérifier"}
              </button>
            </div>
          </>
        )}
        {done && (
          <button type="button" className="b2 ink press" onClick={onClose}>
            Revenir au fil
          </button>
        )}
      </div>
    </Sheet>
  );
}
