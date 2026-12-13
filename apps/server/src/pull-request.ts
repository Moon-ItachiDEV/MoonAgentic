import { execFile } from "node:child_process";
import type { PullRequestCheck, PullRequestInfo, PullRequestRemark } from "@moonagentic/protocol";
import { type GithubAccount, GithubQueryError, githubAccount } from "./github-account.ts";
import { findGh } from "./github.ts";

const NO_PROMPT = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GH_PROMPT_DISABLED: "1" };
const ASK_TIMEOUT_MS = 30_000;
const MERGE_TIMEOUT_MS = 2 * 60_000;

const FIELDS =
  "number,url,title,state,isDraft,mergeable,mergeStateStatus,headRefOid,baseRefName,statusCheckRollup,author,createdAt,additions,deletions,changedFiles";
const LIST_FIELDS = `headRefName,isCrossRepository,${FIELDS}`;
const LIST_LIMIT = "100";

/**
 * Where pull requests are read and merged: MoonAgentic's own GitHub sign-in, through GitHub's
 * API, or else the user's own `gh`.
 */
export interface PullRequests {
  /** Internal transport for the fixed, read-only delivery queries. */
  containsCommit?(repo: string, base: string, head: string): Promise<boolean>;
  readQuery?(query: string, variables: Record<string, string | number>): Promise<unknown>;
  /** The pull request `ref` names in `repo`: its number, or its branch. None: undefined. */
  find(repo: string, ref: string): Promise<PullRequestInfo | undefined>;
  /** Open pull requests in `repo`, keyed by head branch name, to batch polling per repository. */
  listOpen?(repo: string): Promise<Map<string, PullRequestInfo>>;
  /** Merges it if its last commit is still `head`, the way the repository allows. */
  merge(repo: string, number: number, head: string): Promise<void>;
  /**
   * Its review remarks: conversations, the resolved ones marked `settled`, and reviews with
   * words of their own.
   */
  remarks?(repo: string, number: number): Promise<PullRequestRemark[]>;
  /** Resolves a conversation of a pull request, by GitHub's id for it. */
  resolveRemark?(threadId: string): Promise<void>;
  /** Sets a commit status on GitHub (e.g. `MoonAgentic Review`), visible in the PR checks list. */
  setCommitStatus?(
    repo: string,
    sha: string,
    input: {
      context: string;
      state: "pending" | "success" | "failure" | "error";
      description: string;
    },
  ): Promise<void>;
  /** Creates or updates a single comment on a PR matched by an HTML marker. */
  upsertComment?(
    repo: string,
    number: number,
    marker: string,
    body: string,
  ): Promise<{ id: number; url?: string }>;
}

/** Runs `gh` with these arguments (and optional stdin) and resolves with what it printed. */
export type GhRun = (args: string[], timeout: number, stdin?: string) => Promise<string>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");

function checkOf(raw: unknown): (PullRequestCheck & { key: string; at: string }) | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.__typename === "StatusContext") {
    const name = text(raw.context);
    if (!name) return undefined;
    const state = text(raw.state);
    const url = text(raw.targetUrl);
    return {
      key: `status/${name}`,
      // A commit status has no start: it is dated by when it was posted.
      at: text(raw.startedAt) || text(raw.createdAt),
      name,
      state:
        state === "SUCCESS"
          ? "passed"
          : state === "PENDING" || state === "EXPECTED"
            ? "pending"
            : "failed",
      ...(url ? { url } : {}),
    };
  }
  const name = text(raw.name);
  if (!name) return undefined;
  const conclusion = text(raw.conclusion);
  const url = text(raw.detailsUrl);
  return {
    key: `${text(raw.workflowName)}/${name}`,
    at: text(raw.startedAt),
    name,
    state:
      text(raw.status) !== "COMPLETED"
        ? "pending"
        : conclusion === "SUCCESS"
          ? "passed"
          : conclusion === "NEUTRAL" || conclusion === "SKIPPED"
            ? "skipped"
            : "failed",
    ...(url ? { url } : {}),
  };
}

function parsePullRequestRecord(raw: unknown, repo: string): PullRequestInfo | undefined {
  if (!isRecord(raw) || typeof raw.number !== "number" || !text(raw.url)) return undefined;
  const latest = new Map<string, PullRequestCheck & { key: string; at: string }>();
  for (const one of Array.isArray(raw.statusCheckRollup) ? raw.statusCheckRollup : []) {
    const check = checkOf(one);
    if (!check) continue;
    const seen = latest.get(check.key);
    if (!seen || check.at >= seen.at) latest.set(check.key, check);
  }
  const state = text(raw.state);
  return {
    repo,
    number: raw.number,
    url: text(raw.url),
    title: text(raw.title),
    state:
      state === "MERGED"
        ? "merged"
        : state === "CLOSED"
          ? "closed"
          : raw.isDraft === true
            ? "draft"
            : "open",
    head: text(raw.headRefOid),
    base: text(raw.baseRefName),
    ...(text(raw.headRefName) ? { branch: text(raw.headRefName) } : {}),
    ...(raw.isCrossRepository === true ? { fork: true } : {}),
    conflicts:
      raw.mergeable === "CONFLICTING" ? true : raw.mergeable === "MERGEABLE" ? false : null,
    blocked: raw.mergeStateStatus === "BLOCKED",
    checks: [...latest.values()].map(({ key: _key, at: _at, ...check }) => check),
    ...(isRecord(raw.author) && text(raw.author.login) ? { author: text(raw.author.login) } : {}),
    ...(text(raw.createdAt) && !Number.isNaN(Date.parse(text(raw.createdAt)))
      ? { createdAt: Date.parse(text(raw.createdAt)) }
      : {}),
    ...(typeof raw.additions === "number" ? { additions: raw.additions } : {}),
    ...(typeof raw.deletions === "number" ? { deletions: raw.deletions } : {}),
    ...(typeof raw.changedFiles === "number" ? { files: raw.changedFiles } : {}),
  };
}

/** Reads what `gh pr view --json` printed. A check run again counts once, as its last run. */
export function parsePullRequest(json: string, repo: string): PullRequestInfo | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return undefined;
  }
  return parsePullRequestRecord(raw, repo);
}

/**
 * Reads what `gh pr list --json` printed, keyed by head branch name. Only pull requests from
 * the repository's own branches: one from a fork's branch of the same name is not the thread's,
 * and `gh pr view <branch>` does not find it either.
 */
export function parsePullRequestList(json: string, repo: string): Map<string, PullRequestInfo> {
  const byBranch = new Map<string, PullRequestInfo>();
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return byBranch;
  }
  if (!Array.isArray(raw)) return byBranch;
  for (const entry of raw) {
    if (!isRecord(entry) || entry.isCrossRepository === true) continue;
    const branch = text(entry.headRefName);
    if (!branch) continue;
    const pr = parsePullRequestRecord(entry, repo);
    if (!pr) continue;
    const prev = byBranch.get(branch);
    if (!prev || pr.number > prev.number) byBranch.set(branch, pr);
  }
  return byBranch;
}

/** At most this much of one remark: a pasted log says what it needs in far less. */
export const REMARK_MAX = 4000;
const MAX_REPLIES = 20;

/** Review conversations and reviews of one pull request, in one GraphQL request. */
const REMARKS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100) {
        nodes { id isResolved path line comments(first: ${MAX_REPLIES}) { nodes { author { login } body url } } }
      }
      reviews(last: 50) { nodes { id state body url author { login } } }
    }
  }
}`;

/** A link kept only when it leads to github.com: the page shows it, the agent may read it. */
const githubLink = (url: string) => (/^https:\/\/github\.com\/[^\s]*$/.test(url) ? url : "");

const cut = (body: string) =>
  body.length > REMARK_MAX ? `${body.slice(0, REMARK_MAX - 1)}…` : body;
const login = (author: unknown) => (isRecord(author) ? text(author.login) : "") || "inconnu";
const nodes = (value: unknown): unknown[] =>
  isRecord(value) && Array.isArray(value.nodes) ? value.nodes : [];

/**
 * Reads what `gh api graphql` printed for {@link REMARKS_QUERY}: the conversations (resolved ones marked settled),
 * oldest first, then the reviews that ask for changes or comment with words of their own.
 */
export function parseRemarks(json: string): PullRequestRemark[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  return remarksOf(raw);
}

/** The remarks in GitHub's answer to {@link REMARKS_QUERY}, as {@link parseRemarks} reads them. */
function remarksOf(raw: unknown): PullRequestRemark[] {
  const pull =
    isRecord(raw) && isRecord(raw.data) && isRecord(raw.data.repository)
      ? raw.data.repository.pullRequest
      : undefined;
  if (!isRecord(pull)) return [];
  const remarks: PullRequestRemark[] = [];
  for (const thread of nodes(pull.reviewThreads)) {
    if (!isRecord(thread) || !text(thread.id)) continue;
    const comments = nodes(thread.comments).filter(isRecord);
    const first = comments[0];
    if (!first || !text(first.body).trim()) continue;
    const replies = comments
      .slice(1)
      .filter((c) => text(c.body).trim())
      .map((c) => `@${login(c.author)} : ${text(c.body).trim()}`);
    const path = text(thread.path);
    const line = typeof thread.line === "number" ? thread.line : undefined;
    const url = githubLink(text(first.url));
    remarks.push({
      id: text(thread.id),
      kind: "thread",
      author: login(first.author),
      ...(path ? { path } : {}),
      ...(line ? { line } : {}),
      body: cut([text(first.body).trim(), ...replies].join("\n\n")),
      ...(url ? { url } : {}),
      ...(thread.isResolved === true ? { settled: true as const } : {}),
    });
  }
  for (const review of nodes(pull.reviews)) {
    if (!isRecord(review) || !text(review.id) || !text(review.body).trim()) continue;
    const state = text(review.state);
    if (state !== "CHANGES_REQUESTED" && state !== "COMMENTED") continue;
    const url = githubLink(text(review.url));
    remarks.push({
      id: text(review.id),
      kind: "review",
      author: login(review.author),
      ...(state === "CHANGES_REQUESTED" ? { changes: true as const } : {}),
      body: cut(text(review.body).trim()),
      ...(url ? { url } : {}),
    });
  }
  return remarks;
}

/** `owner/name` and number of a pull request's address on github.com, and nothing else. */
export function parsePullRequestUrl(url: string): { repo: string; number: number } | undefined {
  const match =
    /^https:\/\/(?:www\.)?github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100})\/pull\/([1-9]\d{0,8})(?:[/?#].*)?$/i.exec(
      url.trim(),
    );
  if (!match) return undefined;
  const repo = match[1]!;
  const [, name] = repo.split("/");
  if (name === "." || name === "..") return undefined;
  return { repo, number: Number(match[2]) };
}

/** The first line of what `gh` said went wrong, which is the one written for people. */
const ghError = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";

function comparison(repo: string, base: string, head: string) {
  if (
    !/^[a-z0-9_-][a-z0-9_.-]*\/[a-z0-9_.-]+$/i.test(repo) ||
    repo.endsWith("/..") ||
    repo.endsWith("/.") ||
    ![base, head].every((id) => /^[a-f0-9]{40,64}$/.test(id))
  )
    throw new Error("Comparaison GitHub invalide.");
  return `/repos/${repo}/compare/${base}...${head}?per_page=1`;
}
function contains(raw: unknown, base: string) {
  return (
    isRecord(raw) &&
    isRecord(raw.base_commit) &&
    raw.base_commit.sha === base &&
    isRecord(raw.merge_base_commit) &&
    raw.merge_base_commit.sha === base &&
    (raw.status === "identical" || raw.status === "ahead") &&
    raw.behind_by === 0
  );
}

/** Pull requests through the user's own `gh` sign-in. */
export function ghPullRequests(run: GhRun): PullRequests {
  return {
    async containsCommit(repo, base, head) {
      return contains(
        JSON.parse(await run(["api", comparison(repo, base, head)], ASK_TIMEOUT_MS)),
        base,
      );
    },
    async readQuery(query, variables) {
      const out = await run(
        ["api", "graphql", "--input", "-"],
        ASK_TIMEOUT_MS,
        JSON.stringify({ query, variables }),
      );
      return JSON.parse(out);
    },
    async find(repo, ref) {
      let out: string;
      try {
        // Its branch too, for a thread that takes it over. `--` ends flag parsing so a ref
        // starting with `-` can never be read as a `gh` CLI flag.
        out = await run(
          ["pr", "view", "--repo", repo, "--json", LIST_FIELDS, "--", ref],
          ASK_TIMEOUT_MS,
        );
      } catch (error) {
        if (/no pull requests found/i.test(ghError(error))) return undefined;
        throw new Error(ghError(error), { cause: error });
      }
      return parsePullRequest(out, repo);
    },
    async listOpen(repo) {
      let out: string;
      try {
        out = await run(
          [
            "pr",
            "list",
            "--repo",
            repo,
            "--state",
            "open",
            "--limit",
            LIST_LIMIT,
            "--json",
            LIST_FIELDS,
          ],
          ASK_TIMEOUT_MS,
        );
      } catch (error) {
        throw new Error(ghError(error), { cause: error });
      }
      return parsePullRequestList(out, repo);
    },
    async remarks(repo, number) {
      const [owner, name] = repo.split("/");
      let out: string;
      try {
        out = await run(
          [
            "api",
            "graphql",
            "-f",
            `query=${REMARKS_QUERY}`,
            "-f",
            `owner=${owner}`,
            "-f",
            `name=${name}`,
            "-F",
            `number=${number}`,
          ],
          ASK_TIMEOUT_MS,
        );
      } catch (error) {
        throw new Error(ghError(error), { cause: error });
      }
      return parseRemarks(out);
    },
    async resolveRemark(threadId) {
      try {
        await run(
          [
            "api",
            "graphql",
            "-f",
            "query=mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }",
            "-f",
            `id=${threadId}`,
          ],
          ASK_TIMEOUT_MS,
        );
      } catch (error) {
        throw new Error(ghError(error), { cause: error });
      }
    },
    async merge(repo, number, head) {
      let allowed: Record<string, unknown> = {};
      try {
        const raw: unknown = JSON.parse(
          await run(
            [
              "repo",
              "view",
              repo,
              "--json",
              "mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed",
            ],
            ASK_TIMEOUT_MS,
          ),
        );
        if (isRecord(raw)) allowed = raw;
      } catch {
        // not told: a merge commit is tried, and GitHub says no if the repository forbids it
      }
      const method =
        allowed.mergeCommitAllowed === false
          ? allowed.squashMergeAllowed === false
            ? "--rebase"
            : "--squash"
          : "--merge";
      try {
        // The branch is left alone: the thread still works on it.
        await run(
          ["pr", "merge", String(number), "--repo", repo, method, "--match-head-commit", head],
          MERGE_TIMEOUT_MS,
        );
      } catch (error) {
        throw new Error(ghError(error), { cause: error });
      }
    },
    async setCommitStatus(repo, sha, input) {
      const { owner, name } = ownerAndName(repo);
      if (!owner || !name || !/^[0-9a-f]{40,64}$/i.test(sha)) {
        throw new Error("Dépôt ou commit invalide pour le statut GitHub.");
      }
      const description = input.description.replace(/\s+/g, " ").trim().slice(0, 140);
      try {
        await run(
          [
            "api",
            "--method",
            "POST",
            `repos/${owner}/${name}/statuses/${sha}`,
            "-f",
            `state=${input.state}`,
            "-f",
            `context=${input.context}`,
            "-f",
            `description=${description}`,
          ],
          ASK_TIMEOUT_MS,
        );
      } catch (error) {
        throw new Error(ghError(error), { cause: error });
      }
    },
    async upsertComment(repo, number, marker, body) {
      const { owner, name } = ownerAndName(repo);
      if (!owner || !name || !Number.isInteger(number) || number <= 0) {
        throw new Error("Pull request invalide pour publier le commentaire.");
      }
      let existingId: number | undefined;
      for (let page = 1; page <= MAX_COMMENT_PAGES; page += 1) {
        let raw: unknown;
        try {
          raw = JSON.parse(
            await run(
              ["api", `repos/${owner}/${name}/issues/${number}/comments?per_page=100&page=${page}`],
              ASK_TIMEOUT_MS,
            ),
          );
        } catch (error) {
          throw new Error(ghError(error), { cause: error });
        }
        const list = Array.isArray(raw) ? raw : [];
        const match = findMarkedComment(list, marker);
        if (match !== undefined) existingId = match;
        if (list.length < 100) break;
      }
      const post = async () =>
        JSON.parse(
          await run(
            [
              "api",
              "--method",
              "POST",
              `repos/${owner}/${name}/issues/${number}/comments`,
              "--input",
              "-",
            ],
            ASK_TIMEOUT_MS,
            JSON.stringify({ body }),
          ),
        );
      let out: unknown;
      let usedId = existingId;
      if (existingId !== undefined) {
        try {
          out = JSON.parse(
            await run(
              [
                "api",
                "--method",
                "PATCH",
                `repos/${owner}/${name}/issues/comments/${existingId}`,
                "--input",
                "-",
              ],
              ASK_TIMEOUT_MS,
              JSON.stringify({ body }),
            ),
          );
        } catch (error) {
          if (!isPatchFallbackError(error)) throw new Error(ghError(error), { cause: error });
          usedId = undefined;
          try {
            out = await post();
          } catch (postError) {
            throw new Error(ghError(postError), { cause: postError });
          }
        }
      } else {
        try {
          out = await post();
        } catch (error) {
          throw new Error(ghError(error), { cause: error });
        }
      }
      return parseCommentResult(out, usedId);
    },
  };
}

const MAX_COMMENT_PAGES = 5;

/**
 * True when patching an existing marked comment failed because it is gone or belongs to another
 * author, so posting a new comment is worth trying (if the token itself lacks write access, the
 * subsequent POST still surfaces the 403 error).
 */
function isPatchFallbackError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /\b(403|404)\b|not found|forbidden/i.test(msg);
}

function findMarkedComment(list: unknown[], marker: string): number | undefined {
  let found: number | undefined;
  for (const item of list) {
    // Only match comments that start with the marker so human replies quoting our review are ignored.
    if (
      isRecord(item) &&
      typeof item.id === "number" &&
      text(item.body).trimStart().startsWith(marker)
    ) {
      found = item.id;
    }
  }
  return found;
}

function parseCommentResult(raw: unknown, fallbackId?: number): { id: number; url?: string } {
  const id = isRecord(raw) && typeof raw.id === "number" ? raw.id : (fallbackId ?? 0);
  const url = isRecord(raw) ? githubLink(text(raw.html_url)) : "";
  return { id, ...(url ? { url } : {}) };
}

/** What one pull request is asked for, shaped as `gh` gives it once flattened. */
const PR_FIELDS = `fragment pr on PullRequest {
  number url title state isDraft mergeable mergeStateStatus headRefOid baseRefName
  headRefName isCrossRepository createdAt additions deletions changedFiles
  author { login }
  commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100) { totalCount nodes {
    __typename
    ... on CheckRun { name status conclusion detailsUrl startedAt
      checkSuite { workflowRun { workflow { name } } } }
    ... on StatusContext { context state targetUrl createdAt }
  } } } } } }
}`;

const PR_BY_NUMBER = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ...pr } }
}
${PR_FIELDS}`;

const PR_BY_BRANCH = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(headRefName: $branch, first: 20, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { ...pr }
    }
  }
}
${PR_FIELDS}`;

const PR_OPEN = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: ${LIST_LIMIT}, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { ...pr }
    }
  }
}
${PR_FIELDS}`;

const MERGE_INFO = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
    pullRequest(number: $number) { id }
  }
}`;

const MERGE = `mutation($id: ID!, $head: GitObjectID!, $method: PullRequestMergeMethod!) {
  mergePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $method }) {
    pullRequest { state }
  }
}`;

const RESOLVE = `mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }`;

/**
 * A pull request as GraphQL gives it, in the shape `gh --json` prints: its last commit's
 * checks as `statusCheckRollup`, each run with its workflow's name.
 */
function flatten(node: unknown): unknown {
  if (!isRecord(node)) return node;
  const { commits, ...rest } = node;
  const commit = nodes(commits)[0];
  const revision = isRecord(commit) && isRecord(commit.commit) ? commit.commit : undefined;
  const source =
    revision && isRecord(revision.statusCheckRollup)
      ? revision.statusCheckRollup.contexts
      : undefined;
  const rollup =
    isRecord(commit) &&
    isRecord(commit.commit) &&
    (!commit.commit.oid || commit.commit.oid === rest.headRefOid) &&
    isRecord(commit.commit.statusCheckRollup)
      ? nodes(commit.commit.statusCheckRollup.contexts)
      : [];
  return {
    ...rest,
    ...((revision?.oid && revision.oid !== rest.headRefOid) ||
    (isRecord(source) && typeof source.totalCount === "number" && source.totalCount > rollup.length)
      ? { mergeStateStatus: "BLOCKED" }
      : {}),
    statusCheckRollup: rollup.map((check) => {
      if (!isRecord(check) || check.__typename !== "CheckRun") return check;
      const { checkSuite, ...run } = check;
      const workflow =
        isRecord(checkSuite) &&
        isRecord(checkSuite.workflowRun) &&
        isRecord(checkSuite.workflowRun.workflow)
          ? text(checkSuite.workflowRun.workflow.name)
          : "";
      return { ...run, workflowName: workflow };
    }),
  };
}

const ownerAndName = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, name };
};

const repositoryOf = (data: unknown) =>
  isRecord(data) && isRecord(data.repository) ? data.repository : undefined;

/** The one a branch names, the way `gh pr view <branch>` picks it: an open one, else the last. */
function pickForBranch(found: PullRequestInfo[]): PullRequestInfo | undefined {
  const last = (list: PullRequestInfo[]) =>
    list.reduce<PullRequestInfo | undefined>(
      (a, b) => (!a || b.number > a.number ? b : a),
      undefined,
    );
  return last(found.filter((p) => p.state === "open" || p.state === "draft")) ?? last(found);
}

/**
 * Pull requests through MoonAgentic's own GitHub sign-in, with GitHub's GraphQL API: what
 * `gh` would have printed, read the same way. Needs no program on the machine.
 */
export function apiPullRequests(
  account: Pick<GithubAccount, "graphql"> & Partial<Pick<GithubAccount, "rest">>,
): PullRequests {
  const rest = account.rest?.bind(account);
  return {
    async containsCommit(repo, base, head) {
      return !!rest && contains(await rest("GET", comparison(repo, base, head)), base);
    },
    readQuery: (query, vars) => account.graphql(query, vars),
    async find(repo, ref) {
      const { owner, name } = ownerAndName(repo);
      if (/^\d{1,9}$/.test(ref)) {
        let data: unknown;
        try {
          data = await account.graphql(PR_BY_NUMBER, { owner, name, number: Number(ref) });
        } catch (error) {
          // NOT_FOUND also means no such repository, or none this account may read: only a
          // missing pull request is « none ».
          const missing =
            error instanceof GithubQueryError &&
            error.type === "NOT_FOUND" &&
            /pull ?request/i.test(error.message);
          if (missing) return undefined;
          throw error;
        }
        const pull = repositoryOf(data)?.pullRequest;
        return pull ? parsePullRequestRecord(flatten(pull), repo) : undefined;
      }
      const data = await account.graphql(PR_BY_BRANCH, { owner, name, branch: ref });
      // One from a fork's branch of the same name is not the thread's.
      const found = nodes(repositoryOf(data)?.pullRequests)
        .filter((n) => isRecord(n) && n.isCrossRepository !== true)
        .map((n) => parsePullRequestRecord(flatten(n), repo))
        .filter((p): p is PullRequestInfo => !!p);
      return pickForBranch(found);
    },
    async listOpen(repo) {
      const data = await account.graphql(PR_OPEN, ownerAndName(repo));
      return parsePullRequestList(
        JSON.stringify(nodes(repositoryOf(data)?.pullRequests).map(flatten)),
        repo,
      );
    },
    async remarks(repo, number) {
      const data = await account.graphql(REMARKS_QUERY, { ...ownerAndName(repo), number });
      return remarksOf({ data });
    },
    async resolveRemark(threadId) {
      await account.graphql(RESOLVE, { id: threadId });
    },
    async merge(repo, number, head) {
      const info = repositoryOf(
        await account.graphql(MERGE_INFO, { ...ownerAndName(repo), number }),
      );
      const id = isRecord(info?.pullRequest) ? text(info.pullRequest.id) : "";
      if (!id) throw new Error(`La PR #${number} n'existe pas dans ${repo}.`);
      const method =
        info?.mergeCommitAllowed === false
          ? info.squashMergeAllowed === false
            ? "REBASE"
            : "SQUASH"
          : "MERGE";
      // The branch is left alone: the thread still works on it.
      await account.graphql(MERGE, { id, head, method });
    },
    ...(rest
      ? {
          async setCommitStatus(
            repo: string,
            sha: string,
            input: {
              context: string;
              state: "pending" | "success" | "failure" | "error";
              description: string;
            },
          ) {
            const { owner, name } = ownerAndName(repo);
            if (!owner || !name || !/^[0-9a-f]{40,64}$/i.test(sha)) {
              throw new Error("Dépôt ou commit invalide pour le statut GitHub.");
            }
            const description = input.description.replace(/\s+/g, " ").trim().slice(0, 140);
            await rest("POST", `/repos/${owner}/${name}/statuses/${sha}`, {
              state: input.state,
              context: input.context,
              description,
            });
          },
          async upsertComment(repo: string, number: number, marker: string, body: string) {
            const { owner, name } = ownerAndName(repo);
            if (!owner || !name || !Number.isInteger(number) || number <= 0) {
              throw new Error("Pull request invalide pour publier le commentaire.");
            }
            let existingId: number | undefined;
            for (let page = 1; page <= MAX_COMMENT_PAGES; page += 1) {
              const raw = await rest(
                "GET",
                `/repos/${owner}/${name}/issues/${number}/comments?per_page=100&page=${page}`,
              );
              const list = Array.isArray(raw) ? raw : [];
              const match = findMarkedComment(list, marker);
              if (match !== undefined) existingId = match;
              if (list.length < 100) break;
            }
            let out: unknown;
            let usedId = existingId;
            if (existingId !== undefined) {
              try {
                out = await rest("PATCH", `/repos/${owner}/${name}/issues/comments/${existingId}`, {
                  body,
                });
              } catch (error) {
                if (!isPatchFallbackError(error)) throw error;
                usedId = undefined;
                out = await rest("POST", `/repos/${owner}/${name}/issues/${number}/comments`, {
                  body,
                });
              }
            } else {
              out = await rest("POST", `/repos/${owner}/${name}/issues/${number}/comments`, {
                body,
              });
            }
            return parseCommentResult(out, usedId);
          },
        }
      : {}),
  };
}

/** The user's `gh`, run with MoonAgentic's own GitHub account when it is signed in. */
function ghOnMachine(gh: string): PullRequests {
  return ghPullRequests(
    (args, timeout, stdin) =>
      new Promise((resolve, reject) => {
        const child = execFile(
          gh,
          args,
          {
            env: { ...process.env, ...NO_PROMPT, ...githubAccount()?.ghEnv() },
            timeout,
            maxBuffer: 16 * 1024 * 1024,
            windowsHide: true,
          },
          (error, stdout, stderr) => {
            if (error?.killed) reject(new Error("GitHub n'a pas répondu à temps."));
            else if (error) reject(new Error(stderr.trim() || error.message, { cause: error }));
            else resolve(stdout);
          },
        );
        if (stdin !== undefined) {
          child.stdin?.on("error", () => undefined);
          child.stdin?.end(stdin);
        }
      }),
  );
}

/**
 * What reads pull requests here: MoonAgentic's own GitHub sign-in when it has one, which needs
 * nothing installed, else the user's `gh` when it is installed; else nothing.
 */
export async function localPullRequests(
  options: {
    account?: () => GithubAccount | undefined;
    gh?: () => string | undefined;
  } = {},
): Promise<PullRequests | undefined> {
  const account = (options.account ?? githubAccount)();
  if (await account?.currentToken()) return apiPullRequests(account!);
  const gh = (options.gh ?? findGh)();
  return gh ? ghOnMachine(gh) : undefined;
}
