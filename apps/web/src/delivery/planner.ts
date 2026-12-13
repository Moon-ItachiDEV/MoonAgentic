import { deliveryText } from "../i18n/messages/delivery.ts";
import type {
  BranchGraph,
  BranchNode,
  ReleaseSummary,
  RepairCase,
} from "@moonagentic/protocol/delivery";
export interface Link {
  number: number;
  kind: "declared" | "stack";
  merged: boolean;
  unknown: boolean;
}
export function planMerges(graph: BranchGraph) {
  const sorted = [...graph.open].sort((a, b) => a.number - b.number);
  const index = new Map(sorted.map((node) => [node.number, node]));
  const merged = new Set(graph.merged);
  const links = new Map<number, Link[]>();
  const risks = new Map<number, Map<number, string[]>>();
  for (const node of sorted) {
    const edges: Link[] = [];
    for (const n of node.depends)
      edges.push({
        number: n,
        kind: "declared",
        merged: merged.has(n) && !index.has(n),
        unknown: !merged.has(n) && !index.has(n),
      });
    const files = new Set(node.files),
      shared = new Map<number, string[]>();
    for (const other of sorted) {
      if (other.number === node.number) continue;
      // A fork can have its own branch named main. It is not the base of this PR.
      if (!other.fork && node.base !== graph.main && node.base === other.branch)
        edges.push({ number: other.number, kind: "stack", unknown: false, merged: false });
      const overlap = other.files.filter((f) => files.has(f));
      if (overlap.length) shared.set(other.number, overlap);
    }
    links.set(node.number, edges);
    risks.set(node.number, shared);
  }
  const visiting: number[] = [],
    seen = new Set<number>(),
    cycles: number[][] = [],
    order: BranchNode[] = [];
  function visit(node: BranchNode) {
    const at = visiting.indexOf(node.number);
    if (at >= 0) {
      cycles.push([...visiting.slice(at), node.number]);
      return;
    }
    if (seen.has(node.number)) return;
    visiting.push(node.number);
    for (const edge of links.get(node.number) ?? []) {
      const parent = index.get(edge.number);
      if (parent) visit(parent);
    }
    visiting.pop();
    seen.add(node.number);
    order.push(node);
  }
  for (const node of sorted) visit(node);
  const suspend =
    cycles.length > 0 ||
    graph.partial ||
    index.size !== sorted.length ||
    sorted.some((p) => merged.has(p.number));
  return {
    cycles,
    links,
    risks,
    order: suspend ? sorted : order,
    suspend,
    next: suspend
      ? []
      : order.filter((p) => !p.blocked && links.get(p.number)?.every((e) => e.merged)),
  };
}
export function releaseState(doc: ReleaseSummary) {
  const gaps: string[] = [];
  if (!doc.merged || !doc.merge) gaps.push(deliveryText("noMerge"));
  if (!doc.tag.trim() || !doc.commit) gaps.push(deliveryText("unresolved"));
  else if (doc.merge !== doc.commit) gaps.push(deliveryText("mismatch"));
  if (doc.draft || !doc.published || !doc.page) gaps.push(deliveryText("unpublished"));
  if (doc.published && doc.merged && doc.published < doc.merged)
    gaps.push(deliveryText("chronology"));
  if (doc.preview) gaps.push(deliveryText("preview"));
  const platforms = (["windows", "mac"] as const).map((system) => ({
    label: system === "windows" ? "Windows" : "Mac",
    files: doc.assets.filter((a) => a.system === system && a.size > 0),
  }));
  for (const entry of platforms)
    if (!entry.files.length) gaps.push(deliveryText("installer", entry.label));
  if (doc.partial) gaps.push(deliveryText("partialReport"));
  if (
    !doc.checks.some((c) => c.status === "success") ||
    doc.checks.some(
      (c) =>
        !c.head ||
        c.head !== doc.commit ||
        (c.status !== "success" && (c.status !== "skipped" || c.obligation === "required")),
    )
  )
    gaps.push(deliveryText("invalidChecks"));
  return { platforms, gaps };
}

export type Change = RepairCase["changes"][number];
export interface Evidence {
  sha: string;
  url: string;
  when: string;
}
export interface RepairEvidence {
  repro: string;
  test: string;
  before: Evidence;
  after: Evidence;
}
/** datetime-local values are wall times. Reject dates that JS silently normalises
 * (e.g. 31 February or a skipped local hour) and entries dated in the future. */
function journalTime(when: string) {
  const parts =
    /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)?$/.exec(when);
  const ts = Date.parse(when);
  if (!parts || !Number.isFinite(ts) || ts > Date.now()) return NaN;
  const wall = new Date(when.slice(0, 16) + "Z");
  if (!Number.isFinite(wall.getTime()) || !wall.toISOString().startsWith(when.slice(0, 16)))
    return NaN;
  const local = new Date(ts);
  if (
    !parts[7] &&
    (local.getHours() !== Number(parts[4]) || local.getMinutes() !== Number(parts[5]))
  )
    return NaN;
  return ts;
}
function journalUrl(url: string) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username || u.password) return;
    u.hash = "";
    return u.href;
  } catch {
    return;
  }
}
function checked(e: Evidence, sha?: string) {
  return !!sha && e.sha.trim().toLowerCase() === sha.toLowerCase() && !!journalUrl(e.url);
}
/** Evidence is provided by the person reviewing the issue. Never infer a pass from
 * a PR's aggregate CI status, the date an issue was closed, or a reference alone. */
export function assemble(
  issue: RepairCase,
  change: Change | undefined,
  proof: RepairEvidence,
  release?: ReleaseSummary,
) {
  const gaps: string[] = [],
    lines = [`#${issue.number} · ${issue.title}`, issue.url];
  if (!change || !issue.changes.includes(change)) change = undefined;
  if (!change?.base || !proof.repro.trim()) gaps.push(deliveryText("repro"));
  else lines.push(deliveryText("reproOn") + change.base + " · " + proof.repro.trim());
  const start = change?.changedAt;
  const before = journalTime(proof.before.when),
    after = journalTime(proof.after.when);
  const evidence = (title: string, e: Evidence) =>
    lines.push(
      `${title} · ${proof.test.trim()} · ${e.sha.trim()} · ${new Date(e.when).toISOString()} · ${e.url}`,
    );
  if (proof.test.trim() && checked(proof.before, change?.base) && start && before < start)
    evidence(deliveryText("redTitle"), proof.before);
  else gaps.push(deliveryText("noRed"));
  if (change?.head && start) lines.push(deliveryText("changeLine", change.head, change.url));
  else gaps.push(deliveryText("missingChange"));
  if (change?.merge && change.at) lines.push(deliveryText("mergeLine") + change.merge);
  else if (change?.number) gaps.push(deliveryText("mergeConfirmed"));
  const onHead = checked(proof.after, change?.head) && start && after >= start;
  const onMerge =
    checked(proof.after, change?.merge) &&
    change?.at &&
    after >= change.at &&
    (!start || change.at >= start);
  if (
    proof.test.trim() &&
    (onHead || onMerge) &&
    proof.after.sha.trim().toLowerCase() !== change?.base?.toLowerCase() &&
    journalUrl(proof.before.url) !== journalUrl(proof.after.url)
  )
    evidence(deliveryText("greenTitle"), proof.after);
  else gaps.push(deliveryText("noGreen"));
  if (
    release &&
    release.repo.toLowerCase() === issue.repo.toLowerCase() &&
    change?.merge &&
    (release.includes === change.merge || release.commit === change.merge) &&
    release.published &&
    change.at &&
    release.published >= change.at &&
    !releaseState(release).gaps.length
  )
    lines.push(deliveryText("deliveryLine", release.tag, release.commit, release.page));
  else gaps.push(deliveryText("verified"));
  if (issue.partial) gaps.push(deliveryText("history"));
  if (gaps.length) lines.push(deliveryText("fillIn") + gaps.join(" / "));
  return { gaps, summary: lines.join("\n\n") };
}
