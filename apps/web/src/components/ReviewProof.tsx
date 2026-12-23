import { reviewText } from "../i18n/messages/review.ts";
import { tr } from "../i18n/text.ts";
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
  [choice.agentId, choice.model || reviewText("unknownModel")].join(" · ");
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
      setError(e instanceof Error ? e.message : reviewText("reviewError"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      tall
      onClose={onClose}
      title={reviewText("opinionsEvidence")}
      sub={review.repo + " · #" + review.number}
    >
      <div className="detail-page">
        <code>{review.head || reviewText("revisionPending")}</code>
        {review.replay && (
          <p>
            {reviewText("targetedReviewPoints", review.replay.points.length, review.replay.head)}
          </p>
        )}
        <article className="detail-card">
          <h3>{reviewText("rolesModels")}</h3>
          {roles.map((slot) => (
            <section key={slot.role}>
              <h4>
                {slot.role} · {describe(slot.requested)}
              </h4>
              {slot.served && (
                <p>
                  {slot.changed ? reviewText("replacement") : reviewText("opinionsSubmitted")} ·{" "}
                  {describe(slot.served)}
                </p>
              )}
              {slot.debated && <small>{reviewText("debate", describe(slot.debated))}</small>}
              {slot.shared.length > 0 && <p>{reviewText("sameModel", slot.shared.join(", "))}</p>}
              <small>
                {slot.revision && slot.revision === review.head
                  ? reviewText("revisionCheckedSubmission")
                  : reviewText("revisionNotAttested")}
              </small>
            </section>
          ))}
          <small>{reviewText("differentModelsCanShareSame")}</small>
        </article>
        {review.phase !== "done" ? (
          <p>{reviewText("evidenceWillAvailableEndReview")}</p>
        ) : (
          <>
            <p>{reviewText("criticalPointBecomesBlockingGithub")}</p>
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
                    {p.file ?? reviewText("unknownLocation")}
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
                      {reviewText("disagreementReplay")}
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
                        ? reviewText("agrees")
                        : v.verdict === "disagree"
                          ? reviewText("disagreement")
                          : reviewText("withdraws")}{" "}
                      · {v.reason || reviewText("noReasonGiven")}
                    </p>
                  ))}
                  {p.ruling && (
                    <p>
                      {reviewText(
                        "judge2",
                        p.ruling.real ? reviewText("kept") : reviewText("ruledOut"),
                        p.ruling.reason || reviewText("noReasonGiven"),
                      )}
                    </p>
                  )}
                  {evidence ? (
                    <>
                      <b>
                        {reviewBlocks(review, p)
                          ? reviewText("justifiedCriticismBlocking")
                          : evidence.decision === "keep"
                            ? reviewText("keptAfterExamination")
                            : reviewText("ruledOutAfterExamination")}
                      </b>
                      <p>{evidence.reason}</p>
                      {evidence.test && <p>{reviewText("declaredTest", evidence.test)}</p>}
                      {evidence.log && (
                        <a
                          href={evidence.log}
                          className="detail-link"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {reviewText("logProvided")}
                        </a>
                      )}
                    </>
                  ) : (
                    <small>{reviewText("missingEvidenceAdvisoryOpinion")}</small>
                  )}
                  {saved === i && <p role="status">{reviewText("decisionSaved")}</p>}
                  {editing === i ? (
                    <>
                      <label>
                        {reviewText("humanJustification")}
                        <textarea
                          maxLength={2000}
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                        />
                      </label>
                      <small>{reviewText("least12CharactersDescribeResult")}</small>
                      <label>
                        {reviewText("reproducedTestIfAvailable")}
                        <input
                          value={test}
                          maxLength={512}
                          onChange={(e) => setTest(e.target.value)}
                        />
                      </label>
                      <label>
                        {reviewText("httpsLogTest")}
                        <input
                          type="url"
                          maxLength={2048}
                          value={log}
                          onChange={(e) => setLog(e.target.value)}
                        />
                      </label>
                      {stale && (
                        <p role="alert">{reviewText("reviewHasChangedOpenJustification")}</p>
                      )}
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
                                ? reviewText("keepBlocking")
                                : reviewText("keepPoint")
                              : reviewText("ruleOutPoint")}
                          </button>
                        ))}
                        <button
                          className="b2 soft press"
                          disabled={busy}
                          onClick={() => setEditing(undefined)}
                        >
                          {tr("cancel")}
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
                      {reviewText("justifyPoint", i + 1)}
                    </button>
                  )}
                </article>
              );
            })}
            {points.some(reviewDisputed) && (
              <>
                <p>{reviewText("newSupervisedReviewWillCover")}</p>
                <button
                  className="b2 ink press"
                  disabled={!selected.size || busy || stale || editing !== undefined}
                  onClick={() => act({ kind: "replay", points: [...selected] })}
                >
                  {reviewText("replayDisagreements", selected.size)}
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
