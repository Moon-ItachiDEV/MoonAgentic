import { reviewText, reviewCount } from "../i18n/messages/review.ts";
import { tr } from "../i18n/text.ts";
import {
  reviewAtWork,
  type AgentInfo,
  type PrJudge,
  type PrReview,
  type PrReviewer,
  type ReviewPoint,
  type ReviewSeverity,
  type Thread,
} from "@moonagentic/protocol";
import { useState } from "react";
import { ReviewProof } from "./ReviewProof.tsx";
import { connection, newId } from "../connection.ts";
import { modelNameOf } from "../model-label.ts";
import { useTick } from "../use-tick.ts";
import { Glyph, I } from "../v2/I.tsx";
import { Masc } from "../v2/Masc.tsx";
import type { FrostMoonState } from "./FrostMoon.tsx";
import { SHAPES } from "../review-shapes.ts";
import { clock } from "../duration.ts";
import "../v2/verif.css";

export { SHAPES };

const SEVERITY: Record<ReviewSeverity, string> = {
  get critical() {
    return reviewText("critical");
  },
  get major() {
    return reviewText("major");
  },
  get minor() {
    return reviewText("minor");
  },
};

/** The review's state in a few words, from what its reviewers are really doing. */
export function reviewHeadline(review: PrReview): string {
  const done = review.reviewers.filter((r) => r.status === "done").length;
  const n = review.reviewers.length;
  switch (review.phase) {
    case "preparing":
      return reviewText("fetchingPr");
    case "reviewing":
      return reviewText("reviewing", done, n);
    case "debating": {
      const weighed = review.reviewers.filter((r) => r.debate && r.debate !== "running").length;
      const all = review.reviewers.filter((r) => r.debate).length;
      return reviewText("comparingViews", weighed, all);
    }
    case "judging":
      return reviewText("judgeDeciding");
    case "done":
      return done === n ? reviewText("reviewedAll") + n : reviewText("reviewed", done, n);
    case "failed":
      return tr("reviewFailed");
    case "stopped":
      return reviewText("reviewStopped");
  }
}

export function reviewerState(
  r: PrReviewer,
  thread: Thread | undefined,
  review: PrReview,
): { text: string; tone: string } {
  if (r.debate === "running") {
    if (thread?.status === "waiting") return { text: tr("needsYou"), tone: "warn" };
    if (thread?.inLine) return { text: reviewText("waitingSlot"), tone: "muted" };
    return { text: reviewText("compares"), tone: "work" };
  }
  if (r.debate === "failed") return { text: reviewText("comparisonFailed"), tone: "err" };
  switch (r.status) {
    case "waiting":
      // A review that failed or was stopped before them never starts them.
      return reviewAtWork(review)
        ? { text: reviewText("starting"), tone: "work" }
        : { text: reviewText("notStarted"), tone: "muted" };
    case "running":
      if (thread?.status === "waiting") return { text: tr("needsYou"), tone: "warn" };
      if (thread?.inLine) return { text: reviewText("waitingSlot"), tone: "muted" };
      return { text: reviewText("reviews"), tone: "work" };
    case "done":
      return {
        text: r.findings?.length
          ? reviewCount("findings", r.findings.length, r.findings.length)
          : reviewText("nothingFound"),
        tone: "ok",
      };
    case "failed":
      return { text: tr("failure"), tone: "err" };
    case "stopped":
      return { text: tr("stopped"), tone: "muted" };
  }
}

function judgeState(
  judge: PrJudge,
  review: PrReview,
  thread: Thread | undefined,
): { text: string; tone: string } {
  switch (judge.status) {
    case undefined:
      return reviewAtWork(review)
        ? { text: reviewText("decidesIfDisagreementRemains"), tone: "muted" }
        : { text: reviewText("noDisagreementDecide"), tone: "muted" };
    case "running":
      if (thread?.status === "waiting") return { text: tr("needsYou"), tone: "warn" };
      if (thread?.inLine) return { text: reviewText("waitingSlot"), tone: "muted" };
      return { text: reviewText("decides"), tone: "work" };
    case "done": {
      const n = judge.rulings?.length ?? 0;
      return {
        text: reviewCount("pointsDecided", n, n),
        tone: "ok",
      };
    }
    case "failed":
      return { text: tr("failure"), tone: "err" };
    case "stopped":
      return { text: tr("stopped"), tone: "muted" };
  }
}

const VERDICT: Record<string, string> = {
  agree: "d'accord",
  get disagree() {
    return reviewText("disagree");
  },
  get withdraw() {
    return reviewText("withdrawsFinding");
  },
};

/** Points that still stand: neither taken back by who found them nor rejected by the judge. */
const stands = (p: ReviewPoint) => p.outcome !== "withdrawn" && p.outcome !== "rejected";

const where = (p: Pick<ReviewPoint, "file" | "line">) =>
  p.file ? `${p.file}${p.line ? `:${p.line}` : ""}` : undefined;

/** The synthesis as a message for the thread that owns the pull request, to have it fixed. */
export function fixMessage(review: PrReview, name: (i: number) => string): string {
  const lines = [
    reviewText("hereSummaryReviewPrAgents", review.number, review.reviewers.length),
    "",
  ];
  for (const p of (review.points ?? []).filter(stands)) {
    const at = where(p);
    lines.push(
      reviewText(
        "seen",
        SEVERITY[p.severity],
        at ? ` ${at}` : "",
        p.title,
        p.by.map(name).join(", "),
      ),
    );
    for (const note of p.notes)
      if (note.detail) lines.push(`  - ${tr("labelled", name(note.by), note.detail)}`);
    if (p.ruling?.reason) lines.push(reviewText("judgeSays", p.ruling.reason));
  }
  return lines.join("\n");
}

/** The line's look and its mascot's eyes, from a reviewer's or the judge's real state. */
const rowLook = (tone: string, found: boolean): { state: string; face: FrostMoonState } =>
  tone === "work"
    ? { state: "run", face: "lit" }
    : tone === "warn"
      ? { state: "run", face: "attend" }
      : tone === "ok"
        ? // Red eyes once it found something to correct.
          { state: "ok", face: found ? "erreur" : "termine" }
        : tone === "err"
          ? { state: "stop", face: "erreur" }
          : { state: "idle", face: "file" };

/** The small four-square mark of a severity: red critical, amber major, blue minor. */
const SQ: Record<ReviewSeverity, string> = { critical: "c", major: "w", minor: "i" };
function Sev({ s, off }: { s: ReviewSeverity; off?: boolean }) {
  return (
    <span className={`vq ${off ? "z" : SQ[s]}`} aria-hidden>
      <b />
      <b />
      <b />
      <b />
    </span>
  );
}

/** How long ago, in a few characters: « à l'instant », « 12 s », « 4 min ». */
export const ago = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 3) return tr("justNow");
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h`;
};

/** A reviewer's progress through the plan it gave, when it gave one. */
export function planProgress(
  thread: Thread | undefined,
): { done: number; total: number; now?: string } | undefined {
  const entries = thread?.plan?.entries;
  if (!entries?.length) return undefined;
  const now = entries.find((e) => e.status === "in_progress")?.content;
  return {
    done: entries.filter((e) => e.status === "completed").length,
    total: entries.length,
    ...(now ? { now } : {}),
  };
}

/**
 * The points the card lists, and those taken back that it folds below them: the latest four
 * while reading, the ones weighed after. With a reviewer picked, its own alone, the ones
 * taken back too: a finding counted on its line is always to be found.
 */
export function shownPoints(
  review: PrReview,
  only: number | null,
  came: (p: ReviewPoint) => number,
): { listed: ReviewPoint[]; gone: ReviewPoint[] } {
  const points = review.points ?? [];
  const mine = (p: ReviewPoint) => only === null || p.by.includes(only);
  if (review.phase === "preparing" || review.phase === "reviewing") {
    const latest = [...points].sort((a, b) => came(b) - came(a)).filter(mine);
    return { listed: only === null ? latest.slice(0, 4) : latest, gone: [] };
  }
  if (review.phase !== "done") return { listed: points.filter(mine), gone: [] };
  return {
    listed: points.filter((p) => stands(p) && mine(p)),
    gone: points.filter((p) => !stands(p) && mine(p)),
  };
}

/** What the reviewers said of a point in the confrontation, in a few words. */
export function pointStanding(point: ReviewPoint, reviewers: number, judge?: string): string {
  if (point.evidence)
    return point.evidence.decision === "keep"
      ? reviewText("keptAfterExamination")
      : reviewText("ruledOutAfterExamination");
  if (point.ruling)
    return judge
      ? reviewText("decided", judge)
      : reviewText("decided2", point.ruling.real ? reviewText("real") : reviewText("ruledOut"));
  if (point.outcome === "withdrawn") return reviewText("withdrawnAuthor");
  if (point.outcome === "rejected") return reviewText("ruledOut2");
  const votes = (point.votes ?? []).filter((v) => !point.by.includes(v.by));
  const against = votes.filter((v) => v.verdict === "disagree").length;
  const pro = point.by.length + votes.filter((v) => v.verdict === "agree").length;
  if (against) return reviewText("against", pro, against);
  if (point.outcome) return reviewText("of", pro, reviewers);
  return reviewText("seen2", point.by.length);
}

function PointRow({
  point,
  name,
  open,
  side,
  live,
  onToggle,
  onHover,
}: {
  point: ReviewPoint;
  name: (i: number) => string;
  open: boolean;
  /** What sits at the end of the line: its age while reading, then what was made of it. */
  side: string;
  live?: boolean;
  onToggle: () => void;
  onHover: (by: number[] | null) => void;
}) {
  const at = where(point);
  const notes = point.notes.filter((n) => n.detail || n.title !== point.title);
  // A finder agreeing with its own point says nothing new.
  const votes = (point.votes ?? []).filter(
    (v) => !point.by.includes(v.by) || v.verdict !== "agree" || v.severity,
  );
  const off = !stands(point);
  const said = notes.length > 0 || votes.length > 0 || !!point.ruling?.reason || point.divergent;
  const dis = side.includes("contre");
  return (
    <div className="vfi">
      <button
        type="button"
        className={`vff${open ? " on" : ""}${off ? " off" : ""}${dis ? " dis" : ""}`}
        aria-expanded={said ? open : undefined}
        aria-label={reviewText(
          "seen3",
          SEVERITY[point.severity],
          point.title,
          point.by.map(name).join(", "),
        )}
        onClick={() => said && onToggle()}
        onMouseEnter={() => onHover(point.by)}
        onMouseLeave={() => onHover(null)}
      >
        <Sev s={point.severity} off={off} />
        <span className="t">{point.title}</span>
        <span className="m">
          <span>{point.by.map(name).join(", ")}</span>
          {at && (
            <>
              <i>·</i>
              <span className="mono">{at}</span>
            </>
          )}
        </span>
        <span className="vfa">{live ? <span className="shimmer">{side}</span> : side}</span>
        {open && (
          <span className="vfw">
            {point.divergent && (
              <span className="wl">
                {reviewText(
                  "severityDebated",
                  point.notes
                    .map((n) => `${name(n.by)} ${SEVERITY[n.severity].toLowerCase()}`)
                    .join(" · "),
                )}
              </span>
            )}
            {notes.map((n) => (
              <span key={n.by} className="wl">
                <b>{name(n.by)}</b>
                {n.title !== point.title && ` · ${n.title}`}
                {n.detail && ` : ${n.detail}`}
              </span>
            ))}
            {votes.map((v) => (
              <span key={`v${v.by}`} className="wl">
                <b>
                  {name(v.by)}, {VERDICT[v.verdict]}
                  {v.severity && ` (${SEVERITY[v.severity].toLowerCase()})`}
                </b>
                {v.reason && ` : ${v.reason}`}
              </span>
            ))}
            {point.ruling?.reason && (
              <span className="wl">
                <b>{reviewText("judge")}</b> : {point.ruling.reason}
              </span>
            )}
          </span>
        )}
      </button>
    </div>
  );
}

/** Critical and major findings, as the two counts at the end of a line or in the header. */
function Counts({ list }: { list: { severity: ReviewSeverity }[] | undefined }) {
  if (!list) return <span className="vfks" aria-hidden />;
  const c = list.filter((f) => f.severity === "critical").length;
  const m = list.filter((f) => f.severity === "major").length;
  return (
    <span className="vfks">
      <span className={`vfk${c ? "" : " z"}`} aria-label={reviewCount("criticals", c, c)}>
        <Sev s="critical" off={!c} />
        {c}
      </span>
      <span className={`vfk${m ? "" : " z"}`} aria-label={reviewCount("majors", m, m)}>
        <Sev s="major" off={!m} />
        {m}
      </span>
    </span>
  );
}

/** The header's totals, from the points found so far. */
function Totals({ points }: { points: ReviewPoint[] }) {
  const c = points.filter((p) => p.severity === "critical").length;
  const m = points.filter((p) => p.severity === "major").length;
  return (
    <span className="vftot">
      <span className={`c${c ? "" : " z"}`}>
        <i />
        {reviewCount("criticals", c, c)}
      </span>
      <span className={`w${m ? "" : " z"}`}>
        <i />
        {reviewCount("majors", m, m)}
      </span>
    </span>
  );
}

const TITLE: Record<PrReview["phase"], string> = {
  get preparing() {
    return reviewText("checking");
  },
  get reviewing() {
    return reviewText("checking");
  },
  get debating() {
    return reviewText("comparison");
  },
  get judging() {
    return reviewText("ruling");
  },
  done: "Verdict",
  get failed() {
    return tr("reviewFailed");
  },
  get stopped() {
    return reviewText("reviewStopped");
  },
};

/**
 * « /revue » on its own thread, as a verification panel: each reviewer by its model with its
 * real progress (the plan it keeps), what it found once done, and the points as they come;
 * then the confrontation and the verdict in the same card. Touch a reviewer to see only its
 * points.
 */
export function ReviewCard({
  thread,
  review,
  threads,
  agents,
  onOpenThread,
}: {
  thread: Thread;
  review: PrReview;
  threads: Thread[];
  agents: AgentInfo[];
  onOpenThread: (id: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [openPoint, setOpenPoint] = useState<number | null>(null);
  const [showOff, setShowOff] = useState(false);
  const [only, setOnly] = useState<number | null>(null);
  const [hover, setHover] = useState<number[] | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [proof, setProof] = useState(false);
  const modelName = (r: { agentId: string; model?: string | undefined }) => {
    const agent = agents.find((a) => a.id === r.agentId);
    return modelNameOf(agent?.models, r.model) ?? tr("defaultModel");
  };
  const agentName = (id: string) => agents.find((a) => a.id === id)?.name ?? id;
  // A reviewer goes by the model that reads: that is what the user picked.
  const name = (i: number) => {
    const r = review.reviewers[i];
    return r ? modelName(r) : "";
  };
  const atWork = reviewAtWork(review);
  // The present moves on, once a second, only while the review runs.
  const now = useTick(1000, atWork);
  const points = review.points ?? [];
  const standing = points.filter(stands);
  const gone = points.filter((p) => !stands(p));
  const judge = review.judge;
  const judgeThread = judge?.threadId ? threads.find((t) => t.id === judge.threadId) : undefined;
  const anyDone = review.reviewers.some((r) => r.status === "done");
  const reading = review.phase === "preparing" || review.phase === "reviewing";
  // The thread whose branch is this pull request, to have the points fixed there.
  const owner = threads.find(
    (t) =>
      t.id !== thread.id &&
      t.projectId === thread.projectId &&
      !t.archived &&
      t.pr?.number === review.number &&
      (!review.repo || t.pr.url.includes(`/${review.repo}/pull/`)),
  );
  const act = (work: Promise<unknown>) => {
    setError(null);
    work.catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  const confirmed = standing.filter((p) => p.outcome === "confirmed" && !p.ruling).length;
  const ruled = points.filter((p) => p.ruling).length;
  const debated = review.phase !== "debating" && points.some((p) => p.outcome);
  const fixable = !atWork && standing.length > 0 && !!owner;
  const canPublish = review.phase === "done" && !!review.repo && !!review.head;
  const published =
    !!review.published && !review.published.error && review.published.commit === review.head;
  // Failed before any reviewer started: the pull request could not be read, say.
  const restartable = review.phase === "failed" && !thread.workspace;
  const own = (r: PrReviewer) =>
    r.threadId ? threads.find((t) => t.id === r.threadId) : undefined;
  const plans = review.reviewers.map((r) => planProgress(own(r)));
  const doneCount = review.reviewers.filter((r) => r.status === "done").length;
  // When each point came: the first of its finders done.
  const came = (p: ReviewPoint) =>
    Math.min(...p.by.map((i) => review.reviewers[i]?.doneAt ?? review.startedAt));
  const elapsed = clock((review.endedAt ?? now) - review.startedAt);
  const withPlan = plans.filter((p): p is NonNullable<typeof p> => !!p);
  const sub = reading
    ? withPlan.length === review.reviewers.length && withPlan.length
      ? reviewText(
          "steps",
          withPlan.reduce((a, p) => a + p.done, 0),
          withPlan.reduce((a, p) => a + p.total, 0),
        )
      : reviewCount("relecteurs", review.reviewers.length, doneCount, review.reviewers.length)
    : review.phase === "debating"
      ? reviewText(
          "opinions",
          review.reviewers.filter((r) => r.debate && r.debate !== "running").length,
          review.reviewers.filter((r) => r.debate).length,
        )
      : review.phase === "done" && anyDone
        ? reviewCount("points", standing.length, standing.length)
        : "";
  const judgeName = judge ? modelName(judge) : undefined;
  // The points listed: the latest while reading, the ones weighed after; a reviewer's alone
  // when one is picked.
  const { listed, gone: goneListed } = shownPoints(review, only, came);
  const lit = (i: number) => hover?.includes(i);

  return (
    <div className="vfwrap">
      <section
        className={`vfc${only !== null ? " vfx" : ""}`}
        aria-label={reviewText("reviewPr", review.number)}
      >
        <div className="vfhd">
          <span className={`vfic${review.phase === "done" ? " ok" : ""}`}>
            {atWork ? <Glyph /> : review.phase === "done" ? <I n="check" s={15} /> : null}
          </span>
          <b>{TITLE[review.phase]}</b>
          <span className="vfsub" role="timer">
            {review.phase === "preparing" ? (
              <span className="shimmer">{reviewText("fetchingPr2")}</span>
            ) : (
              [sub, elapsed].filter(Boolean).join(" · ")
            )}
          </span>
          <Totals points={review.phase === "done" ? standing : points} />
          <span className="vfpr">
            <span className="mono">#{review.number}</span>
            {review.title && <span className="t">{review.title}</span>}
          </span>
        </div>
        <div className="search-tools">
          <button className="press" onClick={() => setProof(true)}>
            {reviewText("opinionsEvidence")}
          </button>
          {review.head && <small className="mono">{review.head.slice(0, 10)}</small>}
        </div>
        {proof && (
          <ReviewProof
            threadId={thread.id}
            review={review}
            onClose={() => setProof(false)}
            onOpen={onOpenThread}
          />
        )}
        {review.error && <p className="pcw t-err vfer">{review.error}</p>}

        <div className="vfrs">
          {review.reviewers.map((r, i) => {
            const t = own(r);
            const state =
              reading && r.status === "done"
                ? { text: reviewText("opinionSubmittedContentsHidden"), tone: "" as const }
                : reviewerState(r, t, review);
            const look = rowLook(state.tone, !!r.findings?.some((f) => f.severity !== "minor"));
            const plan = plans[i];
            const failed = (r.status === "failed" || r.status === "stopped") && !!t;
            const running = state.tone === "work";
            // What it does now: the step of its plan under way, else its state.
            const doing =
              reading && r.status === "running" && plan?.now
                ? plan.now
                : r.debate === "running" && state.tone === "work"
                  ? reviewText("givingOpinion", reviewCount("points", points.length, points.length))
                  : r.debate === "done"
                    ? reviewCount("opinionsGiven", r.verdicts?.length ?? 0, r.verdicts?.length ?? 0)
                    : state.text;
            const full = r.status === "done" && !(r.debate === "running");
            const width = full ? 1 : plan ? plan.done / plan.total : 0;
            return (
              <div
                key={i}
                className={`vfr ${look.state}${only === i ? " on" : ""}${lit(i) ? " hv" : ""}`}
              >
                <button
                  type="button"
                  className="vfrb"
                  aria-pressed={only === i}
                  aria-label={reviewText(
                    "showOnlyPoints",
                    modelName(r),
                    agentName(r.agentId),
                    doing,
                  )}
                  onClick={() => setOnly(only === i ? null : i)}
                >
                  <span className="vfm">
                    <Masc job="rev" state={look.face} phase={SHAPES[i % SHAPES.length]!} />
                  </span>
                  <span className="tx">
                    <span className="nm">
                      {modelName(r)}
                      <small>{agentName(r.agentId)}</small>
                    </span>
                    <span className={`ds${state.tone === "err" ? " mer" : ""}`}>
                      {running ? <span className="shimmer">{doing}</span> : doing}
                      {r.error && ` · ${r.error}`}
                    </span>
                  </span>
                  <span className={`vfb${running && !plan && !full ? " ind" : ""}`} aria-hidden>
                    <i style={{ width: `${width * 100}%` }} />
                  </span>
                  <span className="vfn">
                    {plan ? `${full ? plan.total : plan.done}/${plan.total}` : ""}
                  </span>
                  <Counts list={r.findings} />
                </button>
                {failed && (
                  <button
                    type="button"
                    className="vfbtn sm press"
                    aria-label={reviewText("runAgain", modelName(r))}
                    onClick={() =>
                      act(
                        connection.request({
                          type: "review.retry",
                          requestId: newId(),
                          threadId: thread.id,
                          index: i,
                        }),
                      )
                    }
                  >
                    {tr("restart")}
                  </button>
                )}
                {/* Its thread stays at hand when it failed: what happened is there. */}
                {t && !reading && (
                  <button
                    type="button"
                    className="vfo press"
                    aria-label={reviewText("openThread", modelName(r))}
                    title={reviewText("openThread2")}
                    onClick={() => onOpenThread(t.id)}
                  >
                    <I n="ext" s={14} />
                  </button>
                )}
              </div>
            );
          })}
          {judge &&
            !reading &&
            (() => {
              const state = judgeState(judge, review, judgeThread);
              const look = rowLook(state.tone, false);
              const running = state.tone === "work";
              const full = judge.status === "done";
              return (
                <div className={`vfr ${look.state}`}>
                  <span className="vfrb">
                    <span className="vfm">
                      <Masc job="arb" state={look.face} />
                    </span>
                    <span className="tx">
                      <span className="nm">
                        {modelName(judge)}
                        <small>{reviewText("judge")}</small>
                      </span>
                      <span className={`ds${state.tone === "err" ? " mer" : ""}`}>
                        {running ? <span className="shimmer">{state.text}</span> : state.text}
                        {judge.error && ` · ${judge.error}`}
                      </span>
                    </span>
                    <span className={`vfb${running ? " ind" : ""}`} aria-hidden>
                      <i style={{ width: full ? "100%" : "0%" }} />
                    </span>
                    <span className="vfn" />
                    <span className="vfks" aria-hidden />
                  </span>
                  {judgeThread && (
                    <button
                      type="button"
                      className="vfo press"
                      aria-label={reviewText("openJudgesThread")}
                      title={reviewText("openThread2")}
                      onClick={() => onOpenThread(judgeThread.id)}
                    >
                      <I n="ext" s={14} />
                    </button>
                  )}
                </div>
              );
            })()}
        </div>

        {review.phase === "done" && anyDone && points.length > 0 && (
          <div className="rv2s">
            {debated ? (
              <>
                <span>
                  <b>{confirmed}</b> {reviewCount("confirmedWord", confirmed)}
                </span>
                {ruled > 0 && (
                  <span>
                    <b>{ruled}</b> {reviewCount("decidedWord", ruled)}
                  </span>
                )}
                <span>
                  <b>{gone.length}</b> {reviewCount("withdrawnWord", gone.length)}
                </span>
              </>
            ) : (
              <>
                <span>
                  <b>{points.filter((p) => p.by.length > 1).length}</b>
                  {reviewText("seenSeveral")}
                </span>
                <span>
                  <b>{points.filter((p) => p.by.length === 1).length}</b>
                  {reviewText("seenOnlyOne")}
                </span>
              </>
            )}
          </div>
        )}

        {(anyDone || reading) && (
          <div className="vfls">
            <div className="vflb">
              <span className="lb">
                {reading
                  ? reviewText("opinionsHiddenWhileReading")
                  : review.phase === "done"
                    ? reviewText("pointsKept")
                    : reviewText("pointsUnderDebate")}
              </span>
              {only !== null && (
                <button
                  type="button"
                  className="vfchip press"
                  aria-label={reviewText("showAllPoints")}
                  onClick={() => setOnly(null)}
                >
                  {name(only)}
                  <I n="x" s={11} />
                </button>
              )}
            </div>
            <div className="vfl">
              {listed.length === 0 && (
                <div className="vfe">
                  {reading
                    ? reviewText("waitingOtherOpinions")
                    : goneListed.length
                      ? reviewText("nothingKept")
                      : anyDone && only === null
                        ? reviewText("noProblemFound")
                        : review.reviewers[only ?? -1]?.status === "done"
                          ? reviewText("nothingFound")
                          : reviewText("nothingYet")}
                </div>
              )}
              {listed.map((p) => {
                const index = points.indexOf(p);
                const live = review.phase === "debating" && !p.outcome && !p.votes?.length;
                return (
                  <PointRow
                    key={index}
                    point={p}
                    name={name}
                    open={openPoint === index}
                    side={
                      reading
                        ? ago(now - came(p))
                        : live
                          ? reviewText("opinionProgress")
                          : pointStanding(p, doneCount, judgeName)
                    }
                    live={live}
                    onToggle={() => setOpenPoint(openPoint === index ? null : index)}
                    onHover={setHover}
                  />
                );
              })}
              {goneListed.length > 0 && (
                <button
                  type="button"
                  className="rv2w"
                  aria-expanded={showOff}
                  onClick={() => setShowOff(!showOff)}
                >
                  <I n={showOff ? "down" : "right"} s={13} />
                  {goneListed.length} {reviewCount("withdrawnWord", goneListed.length)}
                </button>
              )}
              {showOff &&
                goneListed.map((p) => {
                  const index = points.indexOf(p);
                  return (
                    <PointRow
                      key={index}
                      point={p}
                      name={name}
                      open={openPoint === index}
                      side={pointStanding(p, doneCount, judgeName)}
                      onToggle={() => setOpenPoint(openPoint === index ? null : index)}
                      onHover={setHover}
                    />
                  );
                })}
            </div>
          </div>
        )}

        {(error || review.published?.error) && (
          <p className="pcw t-err vfer">
            {error ?? reviewText("githubPublication", review.published?.error)}
          </p>
        )}
        {!atWork && !restartable && (review.url || canPublish || fixable) && (
          <div className="rv2a">
            {review.url && (
              <a className="vfbtn press" href={review.url} target="_blank" rel="noreferrer">
                {tr("seePr")}
              </a>
            )}
            {canPublish &&
              (published ? (
                review.published?.commentUrl ? (
                  <a
                    className="vfbtn press"
                    href={review.published.commentUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <I n="check" s={14} />
                    {reviewText("publishedGithub")}
                  </a>
                ) : (
                  <span className="vfbtn">
                    <I n="check" s={14} />
                    {reviewText("publishedGithub")}
                  </span>
                )
              ) : (
                <button
                  type="button"
                  className="vfbtn press"
                  disabled={publishing}
                  onClick={() => {
                    setPublishing(true);
                    act(
                      connection
                        .request({
                          type: "review.publish",
                          requestId: newId(),
                          threadId: thread.id,
                        })
                        .finally(() => setPublishing(false)),
                    );
                  }}
                >
                  {publishing
                    ? reviewText("publishing")
                    : review.published?.error
                      ? reviewText("tryAgainGithub")
                      : reviewText("publishGithub")}
                </button>
              ))}
            {fixable && owner && (
              <button
                type="button"
                className="rv2go press"
                disabled={sent}
                aria-label={reviewText("haveFixed", owner.title)}
                onClick={() =>
                  act(
                    connection
                      .request({
                        type: "thread.queue",
                        requestId: newId(),
                        threadId: owner.id,
                        text: fixMessage(review, name),
                      })
                      .then(() => {
                        setSent(true);
                        onOpenThread(owner.id);
                      }),
                  )
                }
              >
                {sent ? (
                  <>
                    <I n="check" s={14} />
                    {reviewText("sent")}
                  </>
                ) : (
                  reviewText("haveFixed2")
                )}
              </button>
            )}
          </div>
        )}
      </section>
      {atWork ? (
        <div className="vfact">
          <button
            type="button"
            className="vfbtn press"
            onClick={() => connection.send({ type: "review.stop", threadId: thread.id })}
          >
            <I n="stop" s={14} />
            {reviewText("stopReview")}
          </button>
        </div>
      ) : (
        restartable && (
          <div className="vfact">
            <button
              type="button"
              className="rv2go press"
              onClick={() =>
                act(
                  connection.request({
                    type: "review.restart",
                    requestId: newId(),
                    threadId: thread.id,
                  }),
                )
              }
            >
              {reviewText("runReviewAgain")}
            </button>
          </div>
        )
      )}
    </div>
  );
}
