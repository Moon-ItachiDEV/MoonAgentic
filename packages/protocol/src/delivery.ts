export { deliveryQueries } from "./delivery-queries.ts";

type Metadata = { repo: string; at: number };
export interface ControlLine {
  name: string;
  provider?: string;
  status: "unknown" | "waiting" | "success" | "failure" | "skipped";
  obligation: "unknown" | "required" | "optional";
  head?: string;
  attempt?: number;
  run?: number;
  at?: number;
  url?: string;
}
export interface ControlReport extends Metadata {
  view: "checks";
  number: number;
  url: string;
  title: string;
  head: string;
  branch: string;
  base: string;
  checks: ControlLine[];
  partial: boolean;
  rules: boolean;
}
export interface BranchNode {
  number: number;
  url: string;
  title: string;
  head: string;
  branch: string;
  base: string;
  files: string[];
  omitted: number;
  depends: number[];
  fork: boolean;
  blocked?: string;
}
export interface BranchGraph extends Metadata {
  view: "map";
  open: BranchNode[];
  merged: number[];
  partial: boolean;
  main?: string;
}
export interface ReleaseSummary extends Metadata {
  view: "release";
  includes?: string;
  number: number;
  url: string;
  title: string;
  head: string;
  merge?: string;
  merged?: number;
  tag: string;
  commit?: string;
  page?: string;
  published?: number;
  draft: boolean;
  preview: boolean;
  body: string;
  checks: ControlLine[];
  partial: boolean;
  assets: {
    name: string;
    url: string;
    size: number;
    digest?: string;
    system?: "windows" | "mac";
  }[];
}
export interface RepairCase extends Metadata {
  view: "issue";
  number: number;
  url: string;
  title: string;
  body: string;
  closed?: number;
  partial: boolean;
  changes: {
    number?: number;
    url: string;
    title?: string;
    head?: string;
    base?: string;
    changedAt?: number;
    merge?: string;
    at?: number;
  }[];
}
export type DeliveryRecord = ControlReport | BranchGraph | ReleaseSummary | RepairCase;

// These same bounded fields are read in the desktop server and offline in the browser.
// Never return unrecognised keys from a local import.
type Field<T> = (value: unknown) => T;
const invalid = (): never => {
  throw new Error("Champ GitHub invalide.");
};
function record(v: unknown) {
  if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  return invalid();
}
function fields<T extends Record<string, Field<unknown>>>(read: T) {
  const keys = Object.keys(read);
  return (value: unknown) => {
    const raw = record(value);
    return Object.fromEntries(keys.map((k) => [k, read[k]!(raw[k])])) as {
      [K in keyof T]: ReturnType<T[K]>;
    };
  };
}
function list<T>(read: Field<T>, limit: number) {
  return (v: unknown): T[] => (Array.isArray(v) && v.length <= limit ? v.map(read) : invalid());
}
function maybe<T>(read: Field<T>) {
  return (v: unknown) => (v == null ? undefined : read(v));
}
const flag = (v: unknown) => (typeof v === "boolean" ? v : invalid());
const count = (v: unknown) =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : invalid();
const id = (v: unknown) => count(v) || invalid();
const oid = (v: unknown) =>
  typeof v === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(v) ? v : invalid();
const label = (v: unknown) => (typeof v === "string" && v.length <= 512 ? v : invalid());
const body = (v: unknown) => (typeof v === "string" && v.length <= 200000 ? v : invalid());
const when = (v: unknown) =>
  typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : undefined;
const maybeWeb = (v: unknown) =>
  typeof v === "string" &&
  v.length <= 2048 &&
  /^https:\/\/[a-z\d][a-z\d.-]*(?::\d+)?(?:\/[^\s\\]*)?$/i.test(v)
    ? v
    : undefined;
const web = (v: unknown) => maybeWeb(v) ?? invalid();
const sha = fields({ oid });
const named = { number: id, url: web, title: label };
const pull = { ...named, headRefOid: oid, state: label, mergedAt: when, mergeCommit: maybe(sha) };
const job = fields({
  __typename: label,
  name: maybe(label),
  context: maybe(label),
  state: maybe(label),
  url: maybeWeb,
  detailsUrl: maybeWeb,
  targetUrl: maybeWeb,
  status: maybe(label),
  conclusion: maybe(label),
  startedAt: when,
  completedAt: when,
  createdAt: when,
  isRequired: maybe(flag),
  commit: maybe(sha),
  checkSuite: maybe(
    fields({
      app: maybe(fields({ slug: maybe(label) })),
      commit: maybe(sha),
      workflowRun: maybe(
        fields({
          databaseId: maybe(id),
          runAttempt: maybe(id),
          url: maybeWeb,
          workflow: maybe(fields({ name: label })),
        }),
      ),
    }),
  ),
});
function connection<T>(member: Field<T>, limit: number) {
  return fields({ nodes: list(member, limit), totalCount: count });
}
const commit = fields({
  oid,
  statusCheckRollup: maybe(fields({ state: maybe(label), contexts: connection(job, 100) })),
});
const snapshot = fields({
  ...pull,
  headRefName: label,
  baseRefName: label,
  baseRef: maybe(
    fields({
      branchProtectionRule: maybe(fields({ requiredStatusCheckContexts: maybe(list(label, 500)) })),
    }),
  ),
  commits: fields({ nodes: list(fields({ commit }), 1) }),
});
const branch = fields({
  ...named,
  headRefName: label,
  headRefOid: oid,
  baseRefName: label,
  isDraft: flag,
  isCrossRepository: flag,
  body,
  mergeable: label,
  mergeStateStatus: label,
  files: connection(
    fields({ path: (v: unknown) => (typeof v === "string" && v.length <= 4096 ? v : invalid()) }),
    100,
  ),
  commits: fields({
    nodes: list(
      fields({ commit: fields({ oid, statusCheckRollup: maybe(fields({ state: label })) }) }),
      1,
    ),
  }),
});
const map = fields({
  defaultBranchRef: maybe(fields({ name: label })),
  pullRequests: connection(branch, 50),
  recent: fields({ nodes: list(fields({ number: id }), 60) }),
});
const change = fields({
  ...pull,
  baseRefOid: oid,
  commits: maybe(
    fields({ nodes: list(fields({ commit: fields({ oid, committedDate: when }) }), 1) }),
  ),
  repository: fields({ nameWithOwner: label }),
});
const closingCommit = fields({ oid, url: web, committedDate: when });
function linked(v: unknown) {
  if (v == null) return;
  const c = record(v);
  if ("number" in c) return change(c);
  if ("oid" in c) return closingCommit(c);
  if (Object.keys(c).length) invalid();
}
const issue = fields({
  ...named,
  body,
  state: label,
  closedAt: when,
  timelineItems: connection(fields({ source: linked, closer: linked }), 50),
});
const release = fields({
  pullRequest: fields(pull),
  ref: maybe(
    fields({
      name: label,
      target: (v: unknown) => ("target" in record(v) ? fields({ target: commit })(v) : commit(v)),
    }),
  ),
  release: maybe(
    fields({
      tagName: label,
      url: web,
      isDraft: flag,
      isPrerelease: flag,
      publishedAt: when,
      description: maybe(body),
      releaseAssets: connection(
        fields({ name: label, size: count, digest: maybe(label), downloadUrl: web }),
        100,
      ),
    }),
  ),
});

function status(raw: string | null | undefined): ControlLine["status"] {
  switch (raw) {
    case "SUCCESS":
      return "success";
    case "NEUTRAL":
    case "SKIPPED":
      return "skipped";
    case "FAILURE":
    case "ACTION_REQUIRED":
    case "CANCELLED":
    case "ERROR":
    case "STALE":
    case "STARTUP_FAILURE":
    case "TIMED_OUT":
      return "failure";
    case "IN_PROGRESS":
    case "QUEUED":
    case "REQUESTED":
    case "PENDING":
    case "WAITING":
    case "EXPECTED":
      return "waiting";
    default:
      return "unknown";
  }
}
function controls(head: string, source?: ReturnType<typeof commit>, required: string[] = []) {
  const contexts = source?.statusCheckRollup?.contexts;
  let partial = !contexts || contexts.totalCount !== contexts.nodes.length || source?.oid !== head;
  const lines = new Map<string, ControlLine>();
  for (const c of contexts?.nodes ?? []) {
    const run = c.checkSuite?.workflowRun;
    const name = c.name ?? c.context ?? "Contrôle inconnu";
    const provider = [c.checkSuite?.app?.slug, run?.workflow?.name].filter(Boolean).join(" · ");
    const key = JSON.stringify([c.__typename, provider, name]);
    const sha = c.checkSuite?.commit?.oid ?? c.commit?.oid;
    const stale = sha !== head || source?.oid !== head;
    const line: ControlLine = {
      name,
      provider,
      head: sha,
      run: run?.databaseId ?? undefined,
      attempt: run?.runAttempt ?? undefined,
      status: stale
        ? "unknown"
        : status(
            c.__typename === "CheckRun"
              ? c.status === "COMPLETED"
                ? c.conclusion
                : c.status
              : c.state,
          ),
      obligation:
        c.isRequired || required.includes(name)
          ? "required"
          : c.isRequired === false
            ? "optional"
            : "unknown",
      at: c.startedAt ?? c.createdAt ?? c.completedAt,
      url: c.detailsUrl ?? c.url ?? c.targetUrl ?? run?.url ?? undefined,
    };
    if (stale || line.status === "unknown") partial = true;
    const prior = lines.get(key);
    if (prior) {
      // A late response for the old SHA cannot win, even with a newer completion time.
      if (prior.head === head && sha !== head) continue;
      if (prior.head === sha) {
        const diff =
          prior.run && prior.run === line.run ? (line.attempt ?? 0) - (prior.attempt ?? 0) : 0;
        if (diff < 0 || (!diff && (prior.at ?? 0) > (line.at ?? 0))) continue;
        if (!diff && prior.at === line.at && prior.status !== line.status) line.status = "unknown";
      }
      if (prior.head === sha && prior.obligation === "required") line.obligation = "required";
    }
    lines.set(key, line);
  }
  const checks = [...lines.values()];
  for (const name of new Set(required)) {
    if (!checks.some((c) => c.name === name && c.head === head)) {
      checks.push({ name, obligation: "required", status: "unknown" });
      partial = true;
    }
  }
  // A contradictory rollup may know about a job absent from the returned page.
  const aggregate = source?.statusCheckRollup?.state;
  if (aggregate && aggregate !== "SUCCESS" && !checks.some((c) => c.status === status(aggregate)))
    partial = true;
  return {
    checks,
    partial: partial || !checks.length || checks.some((c) => c.status === "unknown"),
  };
}
export function readDelivery(
  raw: unknown,
  view: DeliveryRecord["view"],
  at = Date.now(),
  expected?: { repo?: string; number?: number; tag?: string },
): DeliveryRecord {
  const outer = record(raw);
  if (outer.errors != null && (!Array.isArray(outer.errors) || outer.errors.length))
    throw new Error("Une partie de la réponse GitHub est inaccessible.");
  const r = record(record(outer.data ?? raw).repository);
  const repo = label(r.nameWithOwner);
  if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(repo)) invalid();
  if (expected?.repo && repo.toLowerCase() !== expected.repo.toLowerCase())
    throw new Error("Dépôt différent.");
  const identity = (p: { number: number; title: string; url: string }) => {
    if (expected?.number && expected.number !== p.number) throw new Error("Numéro différent.");
    return { repo, at, number: p.number, title: p.title, url: p.url };
  };
  if (view === "checks") {
    const p = snapshot(r.pullRequest);
    const required = p.baseRef?.branchProtectionRule?.requiredStatusCheckContexts;
    return {
      view,
      ...identity(p),
      head: p.headRefOid,
      branch: p.headRefName,
      base: p.baseRefName,
      rules: !!required,
      ...controls(p.headRefOid, p.commits.nodes[0]?.commit, required ?? []),
    };
  }
  if (view === "map") {
    const source = map(r);
    const open = source.pullRequests.nodes.map((p): BranchNode => {
      const checked = p.commits.nodes[0]?.commit;
      const state = checked?.oid === p.headRefOid ? checked.statusCheckRollup?.state : undefined;
      return {
        number: p.number,
        title: p.title,
        url: p.url,
        head: p.headRefOid,
        branch: p.headRefName,
        base: p.baseRefName,
        fork: p.isCrossRepository,
        files: p.files.nodes.map((f) => f.path),
        omitted: Math.max(0, p.files.totalCount - p.files.nodes.length),
        depends: declaredDependencies(p.body),
        blocked: p.isDraft
          ? "Brouillon"
          : p.mergeable === "CONFLICTING"
            ? "Conflits"
            : p.mergeable !== "MERGEABLE"
              ? "Fusion à vérifier"
              : p.mergeStateStatus !== "CLEAN"
                ? "Conditions de fusion à vérifier"
                : state !== "SUCCESS"
                  ? "Contrôles en attente, absents ou en échec"
                  : undefined,
      };
    });
    return {
      view,
      at,
      repo,
      open,
      merged: source.recent.nodes.map((p) => p.number),
      main: source.defaultBranchRef?.name,
      partial: open.length !== source.pullRequests.totalCount,
    };
  }
  if (view === "issue") {
    const i = issue(r.issue);
    const changes = new Map<string, RepairCase["changes"][number]>();
    for (const node of i.timelineItems.nodes) {
      const c = node.closer ?? node.source;
      if (!c) continue;
      if ("number" in c && c.repository.nameWithOwner.toLowerCase() === repo.toLowerCase()) {
        changes.set(c.url, {
          number: c.number,
          url: c.url,
          title: c.title,
          head: c.headRefOid,
          base: c.baseRefOid,
          changedAt:
            c.commits?.nodes[0]?.commit.oid === c.headRefOid
              ? c.commits.nodes[0].commit.committedDate
              : undefined,
          merge: c.mergeCommit?.oid,
          at: c.mergedAt,
        });
      } else if ("oid" in c)
        changes.set(c.url, {
          url: c.url,
          head: c.oid,
          at: c.committedDate,
          changedAt: c.committedDate,
        });
    }
    return {
      view,
      ...identity(i),
      body: i.body,
      closed: i.state === "CLOSED" ? i.closedAt : undefined,
      partial: i.timelineItems.totalCount > i.timelineItems.nodes.length,
      changes: [...changes.values()],
    };
  }
  const doc = release(r),
    p = doc.pullRequest,
    a = doc.release;
  const target = doc.ref?.target;
  const c = target && ("target" in target ? target.target : target);
  const tag = doc.ref?.name ?? a?.tagName ?? expected?.tag ?? "";
  if ((expected?.tag && tag !== expected.tag) || (a && a.tagName !== tag))
    throw new Error("Tag différent.");
  const lines = controls(c?.oid ?? "", c);
  return {
    view,
    ...identity(p),
    head: p.headRefOid,
    merge: p.mergeCommit?.oid,
    merged: p.state === "MERGED" ? p.mergedAt : undefined,
    tag,
    commit: c?.oid,
    page: a?.url,
    published: a?.publishedAt,
    draft: !!a?.isDraft,
    preview: !!a?.isPrerelease,
    body: a?.description ?? "",
    checks: lines.checks,
    partial: lines.partial || !a || a.releaseAssets.totalCount !== a.releaseAssets.nodes.length,
    assets: (a?.releaseAssets.nodes ?? []).map((f) => ({
      name: f.name,
      size: f.size,
      url: f.downloadUrl,
      digest: f.digest ?? undefined,
      system:
        f.size > 0 && /\.exe$/i.test(f.name)
          ? "windows"
          : f.size > 0 && /\.dmg$/i.test(f.name)
            ? "mac"
            : undefined,
    })),
  };
}

// Only unambiguous declarations on their own line. No ordinary issue mentions.
export function declaredDependencies(body: string) {
  const ids = new Set<number>();
  let fence = "",
    comment = false;
  for (const line of body.split(/\r?\n/)) {
    if (fence) {
      // CommonMark: the closer must match both the character and the minimum length.
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (close && close.startsWith(fence)) fence = "";
      continue;
    }
    if (!comment) {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (open) {
        fence = open;
        continue;
      }
    }
    if (comment || line.includes("<!--")) {
      for (const mark of line.matchAll(/<!--|-->/g)) comment = mark[0] === "<!--";
      continue;
    }
    const names = line
      .match(
        /^ {0,3}(?:[-*]\s+)?(?:depends on|blocked by|dépend de|dépendances?)\s*:?\s*(#.*)$/i,
      )?.[1]
      ?.trim()
      .split(/[\s,]+/);
    if (names?.every((n) => /^#[1-9]\d{0,8}$/.test(n)))
      for (const n of names) ids.add(Number(n.slice(1)));
  }
  return [...ids];
}
