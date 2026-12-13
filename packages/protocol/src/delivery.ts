import { z } from "zod";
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

const id = z.number().int().positive();
const oid = z.string().regex(/^[0-9a-f]{40,64}$/i);
const label = z.string().max(512);
const when = z
  .string()
  .nullish()
  .transform((s) => (s && Number.isFinite(Date.parse(s)) ? Date.parse(s) : undefined));
const web = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .regex(/^https:\/\/[a-z\d][a-z\d.-]*(?::\d+)?(?:\/[^\s\\]*)?$/i);
const maybeWeb = web.nullish().catch(undefined);
const sha = z.object({ oid });
const named = { number: id, url: web, title: label };
const pull = z.object({
  ...named,
  headRefOid: oid,
  state: label,
  mergedAt: when,
  mergeCommit: sha.nullish(),
});
const job = z.object({
  __typename: label,
  name: label.nullish(),
  context: label.nullish(),
  state: label.nullish(),
  url: maybeWeb,
  detailsUrl: maybeWeb,
  targetUrl: maybeWeb,
  status: label.nullish(),
  conclusion: label.nullish(),
  startedAt: when,
  completedAt: when,
  createdAt: when,
  isRequired: z.boolean().nullish(),
  commit: sha.nullish(),
  checkSuite: z
    .object({
      app: z.object({ slug: label.nullish() }).nullish(),
      commit: sha.nullish(),
      workflowRun: z
        .object({
          databaseId: id.nullish(),
          runAttempt: id.nullish(),
          url: maybeWeb,
          workflow: z.object({ name: label }).nullish(),
        })
        .nullish(),
    })
    .nullish(),
});
const count = z.number().int().nonnegative();
const rollup = z.object({
  state: label.nullish(),
  contexts: z.object({ nodes: z.array(job).max(100), totalCount: count }),
});
const commit = z.object({ oid, statusCheckRollup: rollup.nullish() });
const snapshot = pull.extend({
  headRefName: label,
  baseRefName: label,
  baseRef: z
    .object({
      branchProtectionRule: z
        .object({ requiredStatusCheckContexts: z.array(label).max(500).nullish() })
        .nullish(),
    })
    .nullish(),
  commits: z.object({ nodes: z.array(z.object({ commit })).max(1) }),
});
const branch = z.object({
  ...named,
  headRefName: label,
  headRefOid: oid,
  baseRefName: label,
  isDraft: z.boolean(),
  isCrossRepository: z.boolean(),
  body: z.string().max(200000),
  mergeable: label,
  mergeStateStatus: label,
  files: z.object({
    totalCount: count,
    nodes: z.array(z.object({ path: z.string().max(4096) })).max(100),
  }),
  commits: z.object({
    nodes: z
      .array(
        z.object({
          commit: sha.extend({ statusCheckRollup: z.object({ state: label }).nullish() }),
        }),
      )
      .max(1),
  }),
});
const map = z.object({
  defaultBranchRef: z.object({ name: label }).nullish(),
  pullRequests: z.object({ totalCount: count, nodes: z.array(branch).max(50) }),
  recent: z.object({ nodes: z.array(z.object({ number: id })).max(60) }),
});
const change = pull.extend({
  baseRefOid: oid,
  commits: z
    .object({ nodes: z.array(z.object({ commit: sha.extend({ committedDate: when }) })).max(1) })
    .optional(),
  repository: z.object({ nameWithOwner: label }),
});
const issue = z.object({
  ...named,
  body: z.string().max(200000),
  state: label,
  closedAt: when,
  timelineItems: z.object({
    totalCount: count,
    nodes: z
      .array(
        z.object({
          source: z.union([change, z.object({}).strict()]).nullish(),
          closer: z
            .union([change, sha.extend({ url: web, committedDate: when }), z.object({}).strict()])
            .nullish(),
        }),
      )
      .max(50),
  }),
});
const release = z.object({
  pullRequest: pull,
  ref: z.object({ name: label, target: z.union([commit, z.object({ target: commit })]) }).nullish(),
  release: z
    .object({
      tagName: label,
      url: web,
      isDraft: z.boolean(),
      isPrerelease: z.boolean(),
      publishedAt: when,
      description: z.string().max(200000).nullish(),
      releaseAssets: z.object({
        totalCount: count,
        nodes: z
          .array(z.object({ name: label, size: count, digest: label.nullish(), downloadUrl: web }))
          .max(100),
      }),
    })
    .nullish(),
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
function controls(head: string, source?: z.infer<typeof commit>, required: string[] = []) {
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
      if (prior.obligation === "required") line.obligation = "required";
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
  return { checks, partial: partial || !checks.length };
}
export function readDelivery(
  raw: unknown,
  view: DeliveryRecord["view"],
  at = Date.now(),
  expected?: { repo?: string; number?: number; tag?: string },
): DeliveryRecord {
  const outer = z
    .object({ data: z.unknown().optional(), errors: z.array(z.unknown()).optional() })
    .parse(raw);
  if (outer.errors?.length) throw new Error("Une partie de la réponse GitHub est inaccessible.");
  const { repository: r } = z
    .object({
      repository: z
        .object({ nameWithOwner: z.string().regex(/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i) })
        .passthrough(),
    })
    .parse(outer.data ?? raw);
  const repo = r.nameWithOwner;
  if (expected?.repo && repo.toLowerCase() !== expected.repo.toLowerCase())
    throw new Error("Dépôt différent.");
  const identity = (p: { number: number; title: string; url: string }) => {
    if (expected?.number && expected.number !== p.number) throw new Error("Numéro différent.");
    return { repo, at, number: p.number, title: p.title, url: p.url };
  };
  if (view === "checks") {
    const p = snapshot.parse(r.pullRequest);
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
    const source = map.parse(r);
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
    const i = issue.parse(r.issue);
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
  const doc = release.parse(r),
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
  let fence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const names = line.match(
      /^\s*(?:[-*]\s*)?(?:depends on|blocked by|dépend de|dépendances?)\s*:?\s*((?:#\d{1,9}[\s,]*)+)$/i,
    )?.[1];
    if (names) for (const m of names.matchAll(/#(\d+)/g)) ids.add(Number(m[1]));
  }
  return [...ids];
}
