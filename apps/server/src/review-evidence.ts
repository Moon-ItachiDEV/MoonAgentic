import {
  type PrReview,
  type ClientMessage,
  type Thread,
  reviewDisputed,
} from "@moonagentic/protocol";
export type ReviewAction = Extract<ClientMessage, { type: "thread.reviewProof" }>;
export function reviewForDisplay(thread: Thread): Thread {
  const review = thread.prReview;
  if (!review || review.phase !== "reviewing") return thread;
  // Keep individual responses for recovery. The review card receives progress only.
  const reviewers = review.reviewers.map(({ findings: _findings, verdicts: _verdicts, ...r }) => r);
  return { ...thread, prReview: { ...review, reviewers, points: [] } };
}
export function reviewVersion(review: PrReview) {
  return review.proofVersion ?? review.endedAt ?? review.startedAt;
}
export function checkReview(
  review: PrReview | undefined,
  message: ReviewAction,
): asserts review is PrReview & { head: string } {
  if (
    !review?.head ||
    review.phase !== "done" ||
    review.head !== message.head ||
    reviewVersion(review) !== message.version
  )
    throw new Error("La revue a changé. Relis les avis avant de valider.");
}
export function withEvidence(review: PrReview, message: ReviewAction, at = Date.now()): PrReview {
  checkReview(review, message);
  const input = message.choice;
  if (input.kind !== "record") throw new Error("Justification manquante.");
  const point = review.points?.[input.point];
  if (!point || input.reason.trim().length < 12)
    throw new Error("Précise le motif de ta décision.");
  if (input.log) {
    const u = new URL(input.log);
    if (u.protocol !== "https:" || u.username || u.password || !input.test?.trim())
      throw new Error("Indique le test et un journal HTTPS sans identifiants.");
  }
  const evidence = {
    head: message.head,
    decision: input.decision,
    reason: input.reason.trim(),
    at,
    ...(input.test?.trim() ? { test: input.test.trim() } : {}),
    ...(input.log ? { log: input.log } : {}),
  };
  // A human choice survives reload, but never a changed point list or a fresh review.
  const { published: _published, ...kept } = review;
  return {
    ...kept,
    proofVersion: Math.max(at, reviewVersion(review) + 1),
    points: review.points!.with(input.point, {
      ...point,
      evidence,
      outcome: input.decision === "keep" ? "confirmed" : "rejected",
    }),
  };
}
export function replaySelection(review: PrReview, message: ReviewAction) {
  checkReview(review, message);
  const input = message.choice;
  if (input.kind !== "replay" || !input.points.length)
    throw new Error("Sélectionne les désaccords à rejouer.");
  const points = [...new Set(input.points)].map((index) => {
    const p = review.points?.[index];
    if (!p || !reviewDisputed(p))
      throw new Error("Seuls les points contestés peuvent être rejoués.");
    return {
      title: p.title,
      ...(p.file ? { file: p.file } : {}),
      ...(p.line ? { line: p.line } : {}),
    };
  });
  return { head: review.head, points };
}
