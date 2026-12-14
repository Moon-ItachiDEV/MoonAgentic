// Pure formatting and reviewer-team selection for local MoonAgentic PR reviews published to GitHub.
import {
  MOONAGENTIC_REVIEW_MARKER,
  reviewBlocks,
  reviewRoles,
  REVIEW_JUDGE,
  REVIEW_SLOTS,
  slotReviewer,
  type AgentChoice,
  type AgentInfo,
  type CoordinatorSettings,
  type Favorites,
  type PrReview,
  type ReviewPoint,
  type ReviewSeverity,
} from "@moonagentic/protocol";
import { isOrchestrator, isOrchestratorModel } from "@moonagentic/protocol";
import { MAKER } from "./pr-review.ts";

/** Hard cap so comments fit comfortably inside GitHub limits and Windows `gh` argv limits. */
const MAX_COMMENT_CHARS = 11_500;

const SEVERITY_LABEL: Record<ReviewSeverity, string> = {
  critical: "Critique",
  major: "Majeur",
  minor: "Mineur",
};

const SEVERITY_ICON: Record<ReviewSeverity, string> = {
  critical: "🔴",
  major: "🟠",
  minor: "🔵",
};

const stands = (p: ReviewPoint) => p.outcome !== "withdrawn" && p.outcome !== "rejected";

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

const reviewerLabel = (review: PrReview, index: number): string => {
  const r = review.reviewers[index]?.served ?? review.reviewers[index];
  if (!r) return `#${index + 1}`;
  const maker = MAKER[r.agentId] ?? r.agentId;
  return r.model ? `${maker} (${r.model})` : maker;
};

/**
 * Computes the GitHub commit status (`MoonAgentic Review`) for a completed PR review:
 * - `failure` only on a critical finding justified by a person on the reviewed commit;
 * - `success` otherwise, summarizing remaining major/minor points or clean verdict.
 */
export function githubReviewStatus(review: PrReview): {
  state: "success" | "failure";
  description: string;
} {
  const standing = (review.points ?? []).filter(stands);
  const critical = standing.filter((p) => p.severity === "critical").length;
  const major = standing.filter((p) => p.severity === "major").length;
  const minor = standing.filter((p) => p.severity === "minor").length;
  const proven = standing.filter((p) => reviewBlocks(review, p)).length;
  if (critical > 0 && !proven)
    return {
      state: "success",
      description: `MoonAgentic · ${plural(critical, "critique à vérifier", "critiques à vérifier")} · avis consultatif, aucune preuve bloquante`,
    };
  if (proven > 0) {
    const extra = major > 0 ? `, ${plural(major, "majeur", "majeurs")}` : "";
    return {
      state: "failure",
      description: `MoonAgentic : ${plural(proven, "critique", "critiques")}${extra} (voir commentaire)`,
    };
  }
  if (major > 0) {
    const extra = minor > 0 ? `, ${plural(minor, "mineur", "mineurs")}` : "";
    return {
      state: "success",
      description: `MoonAgentic : 0 critique, ${plural(major, "majeur", "majeurs")}${extra}`,
    };
  }
  if (minor > 0) {
    return {
      state: "success",
      description: `MoonAgentic : ${plural(minor, "mineur", "mineurs")}, rien de bloquant`,
    };
  }
  return {
    state: "success",
    description: "MoonAgentic : aucun problème relevé",
  };
}

const escapeInline = (text: string) => text.replace(/[\r\n]+/g, " ").trim();

const formatLocation = (p: Pick<ReviewPoint, "file" | "line">) =>
  p.file ? `\`${escapeInline(p.file).replace(/`/g, "'")}${p.line ? `:${p.line}` : ""}\`` : "";

const formatPoint = (review: PrReview, p: ReviewPoint): string => {
  const loc = formatLocation(p);
  const by = p.by.map((i) => reviewerLabel(review, i)).join(", ");
  const header = `- ${SEVERITY_ICON[p.severity]} **${SEVERITY_LABEL[p.severity]}**${loc ? ` · ${loc}` : ""} — ${escapeInline(p.title)}`;
  const lines = [header];
  if (p.evidence?.head && p.evidence.head === review.head)
    lines.push(
      `  - Décision humaine · ${p.evidence.decision === "keep" ? "retenu" : "écarté"}${p.evidence.test ? " avec référence de test" : ""}`,
    );
  else if (p.severity === "critical") lines.push("  - À reproduire · avis consultatif");
  const details = p.notes
    .map((n) =>
      n.detail?.trim() ? `  - *${reviewerLabel(review, n.by)}* : ${escapeInline(n.detail)}` : "",
    )
    .filter(Boolean);
  // Keep at most 2 concise reviewer notes per point so the PR comment stays scannable.
  lines.push(...details.slice(0, 2));
  if (p.ruling?.reason?.trim()) {
    lines.push(`  - *Arbitre* : ${escapeInline(p.ruling.reason)}`);
  } else if (by && !details.length) {
    lines.push(`  - *Vu par* : ${by}`);
  }
  return lines.join("\n");
};

/**
 * Formats a clean, updatable Markdown summary comment for GitHub prefixed with
 * {@link MOONAGENTIC_REVIEW_MARKER}, capped to stay safe across REST and `gh` CLI.
 */
export function formatGithubReviewComment(review: PrReview): string {
  const points = review.points ?? [];
  const standing = points.filter(stands);
  const gone = points.filter((p) => !stands(p));
  const critical = standing.filter((p) => p.severity === "critical").length;
  const major = standing.filter((p) => p.severity === "major").length;
  const minor = standing.filter((p) => p.severity === "minor").length;

  const badge =
    critical > 0
      ? `🔴 **${plural(critical, "point critique", "points critiques")}**`
      : major > 0
        ? `🟠 **${plural(major, "point majeur", "points majeurs")}** (0 critique)`
        : minor > 0
          ? `🔵 **${plural(minor, "point mineur", "points mineurs")}** (rien de bloquant)`
          : "✅ **Aucun problème relevé**";

  const doneReviewers = review.reviewers
    .map((r, i) => (r.status === "done" ? reviewerLabel(review, i) : undefined))
    .filter((x): x is string => !!x);
  const meta: string[] = [];
  if (reviewRoles(review).some((slot) => slot.shared.length))
    meta.push("modèle commun à plusieurs rôles");
  if (review.replay) meta.push("relecture ciblée");
  if (review.head) meta.push(`commit \`${review.head.slice(0, 7)}\``);
  if (doneReviewers.length) meta.push(`relecteurs : ${doneReviewers.join(", ")}`);
  if (review.judge?.status === "done") {
    const jMaker = MAKER[review.judge.agentId] ?? review.judge.agentId;
    meta.push(`arbitre : ${review.judge.model ? `${jMaker} (${review.judge.model})` : jMaker}`);
  }

  const parts: string[] = [
    MOONAGENTIC_REVIEW_MARKER,
    `### MoonAgentic Review`,
    "",
    `${badge}${meta.length ? ` · ${meta.join(" · ")}` : ""}`,
  ];

  if (standing.length > 0) {
    parts.push("", "#### Points retenus", "");
    let used = parts.join("\n").length;
    let omitted = 0;
    for (let i = 0; i < standing.length; i += 1) {
      const block = formatPoint(review, standing[i]!);
      if (used + block.length + 1 > MAX_COMMENT_CHARS - 800) {
        omitted = standing.length - i;
        break;
      }
      parts.push(block);
      used += block.length + 1;
    }
    if (omitted > 0) {
      parts.push(
        "",
        `_… et ${plural(omitted, "autre point", "autres points")} visibles dans MoonAgentic._`,
      );
    }
  } else {
    parts.push("", "La synthèse multi-agents n'a relevé aucun point bloquant sur ce commit.");
  }

  if (gone.length > 0) {
    const goneLines = gone
      .slice(0, 12)
      .map((p) => {
        const loc = formatLocation(p);
        const why = p.outcome === "rejected" ? "écarté par l'arbitre" : "retiré";
        return `- ~~${escapeInline(p.title)}~~${loc ? ` (${loc})` : ""} — *${why}*`;
      })
      .join("\n");
    const extra = gone.length > 12 ? `\n- _… et ${gone.length - 12} autres_` : "";
    const detailsBlock = [
      "",
      `<details><summary>${plural(gone.length, "point écarté ou retiré", "points écartés ou retirés")}</summary>`,
      "",
      `${goneLines}${extra}`,
      "",
      "</details>",
    ].join("\n");
    if (parts.join("\n").length + detailsBlock.length < MAX_COMMENT_CHARS - 120) {
      parts.push(detailsBlock);
    }
  }

  parts.push("", "---", "_Revue locale générée par MoonAgentic._");
  return parts.join("\n");
}

/**
 * Picks the reviewer team and optional judge for automatic PR reviews, following the exact same
 * preference order as the manual `/revue` dialog: saved slots first, then default maker slots,
 * falling back to the first available non-orchestrator agent when none of the named slots exist.
 */
export function pickAutoReviewTeam(
  settings: Pick<CoordinatorSettings, "review" | "reviewJudge">,
  agents: AgentInfo[],
  favorites: Favorites,
): { reviewers: AgentChoice[]; judge?: AgentChoice } {
  // A refresh warning does not invalidate a previously usable catalogue.
  const usable = (agent: AgentInfo) =>
    agent.available && (!agent.modelsError || !!agent.models?.length);
  const isAvailable = (choice: AgentChoice | null | undefined): choice is AgentChoice =>
    !!choice && agents.some((a) => a.id === choice.agentId && usable(a));

  const saved = settings.review;
  const reviewers: AgentChoice[] = [];
  for (let i = 0; i < REVIEW_SLOTS.length; i += 1) {
    const kept = saved?.length === REVIEW_SLOTS.length ? saved[i] : undefined;
    if (kept === null) continue;
    if (isAvailable(kept)) {
      reviewers.push(kept);
      continue;
    }
    const fallback = slotReviewer(REVIEW_SLOTS[i]!, agents, favorites);
    if (fallback) reviewers.push(fallback);
  }
  if (!reviewers.length && saved?.length) {
    for (const kept of saved) {
      if (isAvailable(kept)) reviewers.push(kept);
    }
  }
  if (!reviewers.length) {
    // Fallback for environments without the three named vendors (e.g. demo/custom agents).
    const first = agents.find((a) => usable(a) && !isOrchestrator(a.id));
    if (first) {
      const model = first.models?.find((m) => !isOrchestratorModel(m))?.id ?? first.defaultModel;
      reviewers.push({ agentId: first.id, ...(model ? { model } : {}) });
    }
  }

  let judge: AgentChoice | undefined;
  if (reviewers.length > 1) {
    if (settings.reviewJudge === null) {
      judge = undefined;
    } else if (isAvailable(settings.reviewJudge)) {
      judge = settings.reviewJudge;
    } else {
      judge = slotReviewer(REVIEW_JUDGE, agents, favorites);
    }
  }
  return { reviewers, ...(judge ? { judge } : {}) };
}
