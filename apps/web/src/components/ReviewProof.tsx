import {
  reviewBlocks,
  reviewDisputed,
  reviewRoles,
  type PrReview,
  type ClientMessage,
  type AgentChoice,
} from "@moonagentic/protocol";
import { useState } from "react";
import { connection, newId } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";

const describe = (choice: AgentChoice) =>
  [choice.agentId, choice.model || "modèle inconnu"].join(" · ");
type Decision = Extract<ClientMessage, { type: "thread.reviewProof" }>["choice"];
export function ReviewProof({
  threadId,
  review,
  onClose,
  onOpen,
}: {
  threadId: string;
  review: PrReview;
  onClose: () => void;
  onOpen: (threadId: string) => void;
}) {
  const roles = reviewRoles(review),
    points = review.points ?? [];
  const [selected, select] = useState(new Set<number>());
  const [editing, setEditing] = useState<number>();
  const [reason, setReason] = useState(""),
    [test, setTest] = useState(""),
    [log, setLog] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const version = review.proofVersion ?? review.endedAt ?? review.startedAt;
  const [started, setStarted] = useState(version);
  const stale = started !== version;
  const [saved, setSaved] = useState<number>();
  const act = async (choice: Decision) => {
    if (!review.head || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await connection.ask({
        type: "thread.reviewProof",
        requestId: newId(),
        threadId,
        head: review.head,
        version: started,
        choice,
      });
      if (choice.kind === "replay") {
        onClose();
        onOpen(result.threadId);
      } else {
        setEditing(undefined);
        setSaved(choice.point);
        select(new Set());
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur de relecture.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      tall
      onClose={onClose}
      title="Avis et preuves"
      sub={review.repo + " · #" + review.number}
    >
      <div className="detail-page">
        <code>{review.head || "Révision en attente"}</code>
        {review.replay && (
          <p>
            Relecture ciblée · {review.replay.points.length} points de {review.replay.head}
          </p>
        )}
        <article className="detail-card">
          <h3>Rôles et modèles</h3>
          {roles.map((slot) => (
            <section key={slot.role}>
              <h4>
                {slot.role} · {describe(slot.requested)}
              </h4>
              {slot.served && (
                <p>
                  {slot.changed ? "Remplacement" : "Avis remis"} · {describe(slot.served)}
                </p>
              )}
              {slot.debated && <small>Débat · {describe(slot.debated)}</small>}
              {slot.shared.length > 0 && <p>Modèle commun avec {slot.shared.join(", ")}</p>}
              <small>
                {slot.revision && slot.revision === review.head
                  ? "Révision contrôlée à la remise"
                  : "Révision non attestée"}
              </small>
            </section>
          ))}
          <small>
            Des modèles distincts peuvent partager les mêmes biais. Les réponses se comparent après
            la remise des avis.
          </small>
        </article>
        {review.phase !== "done" ? (
          <p>Les preuves seront disponibles à la fin de la revue.</p>
        ) : (
          <>
            <p>
              Un point critique devient bloquant sur GitHub après justification humaine et
              publication de la revue. Les motifs et les journaux restent dans MoonAgentic.
            </p>
            {points.map((p, i) => {
              const evidence = p.evidence?.head === review.head ? p.evidence : undefined;
              const disputed = reviewDisputed(p);
              const decision = (value: "keep" | "dismiss"): Decision => ({
                kind: "record",
                point: i,
                decision: value,
                reason: reason.trim(),
                ...(test.trim() ? { test: test.trim() } : {}),
                ...(log.trim() ? { log: log.trim() } : {}),
              });
              return (
                <article className="detail-card" key={i}>
                  <h4>
                    {i + 1} · {p.title}
                  </h4>
                  <code>
                    {p.file ?? "Emplacement inconnu"}
                    {p.line ? " · " + p.line : ""}
                  </code>
                  {disputed && (
                    <label className="check-line">
                      <input
                        type="checkbox"
                        checked={selected.has(i)}
                        disabled={busy}
                        onChange={(e) => {
                          const pick = new Set(selected);
                          if (e.target.checked) pick.add(i);
                          else pick.delete(i);
                          select(pick);
                          setStarted(version);
                        }}
                      />
                      Désaccord à rejouer
                    </label>
                  )}
                  {p.notes.map((n, k) => (
                    <p key={k}>
                      {roles[n.by]?.role} · {n.detail || n.title}
                    </p>
                  ))}
                  {p.votes?.map((v, k) => (
                    <p key={k}>
                      {roles[v.by]?.role} ·{" "}
                      {v.verdict === "agree"
                        ? "accord"
                        : v.verdict === "disagree"
                          ? "désaccord"
                          : "retrait"}{" "}
                      · {v.reason || "sans motif"}
                    </p>
                  ))}
                  {p.ruling && (
                    <p>
                      Arbitre · {p.ruling.real ? "retenu" : "écarté"} ·{" "}
                      {p.ruling.reason || "sans motif"}
                    </p>
                  )}
                  {evidence ? (
                    <>
                      <b>
                        {reviewBlocks(review, p)
                          ? "Critique justifiée · bloquant"
                          : evidence.decision === "keep"
                            ? "Retenu après examen"
                            : "Écarté après examen"}
                      </b>
                      <p>{evidence.reason}</p>
                      {evidence.test && <p>Test déclaré · {evidence.test}</p>}
                      {evidence.log && (
                        <a
                          href={evidence.log}
                          className="detail-link"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Journal fourni
                        </a>
                      )}
                    </>
                  ) : (
                    <small>Preuve manquante · avis consultatif</small>
                  )}
                  {saved === i && <p role="status">Décision enregistrée</p>}
                  {editing === i ? (
                    <>
                      <label>
                        Justification humaine
                        <textarea
                          maxLength={2000}
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                        />
                      </label>
                      <small>
                        Au moins 12 caractères. Décris le résultat observé sur ce commit ou la
                        raison du rejet.
                      </small>
                      <label>
                        Test reproduit, si disponible
                        <input
                          value={test}
                          maxLength={512}
                          onChange={(e) => setTest(e.target.value)}
                        />
                      </label>
                      <label>
                        Journal HTTPS du test
                        <input
                          type="url"
                          maxLength={2048}
                          value={log}
                          onChange={(e) => setLog(e.target.value)}
                        />
                      </label>
                      {stale && <p role="alert">La revue a changé. Rouvre la justification.</p>}
                      <div className="detail-actions">
                        {(["keep", "dismiss"] as const).map((value) => (
                          <button
                            key={value}
                            className="b2 ink press"
                            disabled={
                              busy || stale || reason.trim().length < 12 || !!(log && !test.trim())
                            }
                            onClick={() => act(decision(value))}
                          >
                            {value === "keep"
                              ? p.severity === "critical"
                                ? "Retenir comme bloquant"
                                : "Retenir ce point"
                              : "Écarter ce point"}
                          </button>
                        ))}
                        <button
                          className="b2 soft press"
                          disabled={busy}
                          onClick={() => setEditing(undefined)}
                        >
                          Annuler
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      className="b2 soft press"
                      disabled={busy}
                      onClick={() => {
                        setEditing(i);
                        setSaved(undefined);
                        setError("");
                        setStarted(version);
                        setReason(evidence?.reason ?? "");
                        setTest(evidence?.test ?? "");
                        setLog(evidence?.log ?? "");
                      }}
                    >
                      Justifier le point {i + 1}
                    </button>
                  )}
                </article>
              );
            })}
            {points.some(reviewDisputed) && (
              <>
                <p>
                  Une nouvelle revue supervisée portera sur les seuls désaccords cochés, si le
                  commit de la PR a changé. Aucune publication automatique.
                </p>
                <button
                  className="b2 ink press"
                  disabled={!selected.size || busy || stale || editing !== undefined}
                  onClick={() => act({ kind: "replay", points: [...selected] })}
                >
                  Rejouer les désaccords ({selected.size})
                </button>
              </>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Sheet>
  );
}
