import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  prReady,
  threadGroup,
  threadPullRequest,
  type PullRequestInfo,
} from "@moonagentic/protocol";
import { describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import { openPullRequestWith } from "../src/git.ts";
import {
  Hub,
  type HubOptions,
  leadOf,
  resultLead,
  summaryOf,
  textFlushDelayMs,
} from "../src/hub.ts";
import * as PR from "../src/pull-request.ts";
import { Store } from "../src/store.ts";
import { fakeGithubApi, graphqlPull, signedInAccount } from "./fake-github-api.ts";
import { git, initGitRepo, TestClient, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const HEAD = "a".repeat(40);
const REPO = "moon/demo";
const URL42 = "https://github.com/moon/demo/pull/42";
const BASE = {
  number: 42,
  url: URL42,
  title: "Ajoute le suivi",
  state: "OPEN",
  isDraft: false,
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  headRefOid: HEAD,
  baseRefName: "main",
  statusCheckRollup: [] as unknown[],
};
const view = (over: Record<string, unknown> = {}) => JSON.stringify({ ...BASE, ...over });
const cr = (name: string, status: string, conclusion: string, startedAt = "") => ({
  __typename: "CheckRun",
  name,
  workflowName: "CI",
  status,
  conclusion,
  startedAt,
  detailsUrl: `https://github.com/moon/demo/actions/runs/1/job/${name.length}`,
});
const OPEN = PR.parsePullRequest(view(), REPO)!;
const prNum = (n: number, over: Partial<PullRequestInfo> = {}): PullRequestInfo => ({
  ...OPEN,
  number: n,
  url: `https://github.com/moon/demo/pull/${n}`,
  ...over,
});
const ci = (state: "passed" | "failed" | "pending") => [{ name: "ci", state }];
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b);
const has = (a: unknown, b: object) => expect(a).toMatchObject(b);
const rej = (p: Promise<unknown>, e: string | RegExp) => expect(p).rejects.toThrow(e);
const settle = (dir: string) => {
  git(dir, "add", "-A");
  if (git(dir, "status", "--porcelain")) git(dir, "commit", "-q", "-m", "travail");
  return git(dir, "rev-parse", "HEAD");
};

describe("reading a pull request from gh", () => {
  it("parses state, metadata, checks (deduped by latest run), and URLs", () => {
    const of = (over: Record<string, unknown> = {}) => PR.parsePullRequest(view(over), REPO);
    eq(of(), {
      repo: REPO,
      number: 42,
      url: URL42,
      title: "Ajoute le suivi",
      state: "open",
      head: HEAD,
      base: "main",
      conflicts: false,
      blocked: false,
      checks: [],
    });
    eq(of({ isDraft: true })?.state, "draft");
    eq(of({ state: "MERGED", isDraft: true })?.state, "merged");
    eq(of({ state: "CLOSED" })?.state, "closed");
    eq(of({ mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" })?.conflicts, true);
    eq(of({ mergeable: "UNKNOWN" })?.conflicts, null);
    eq(of({ mergeStateStatus: "BLOCKED" })?.blocked, true);
    const meta = of({
      author: { login: "moon" },
      createdAt: "2026-11-25T23:50:00Z",
      additions: 2456,
      deletions: 380,
      changedFiles: 35,
    });
    const ts = Date.parse("2026-11-25T23:50:00Z");
    has(meta, { author: "moon", createdAt: ts, additions: 2456, deletions: 380, files: 35 });
    eq(PR.parsePullRequest("pas du JSON", REPO), undefined);
    eq(PR.parsePullRequest("{}", REPO), undefined);
    const ch = of({
      statusCheckRollup: [
        cr("Lint", "COMPLETED", "SUCCESS"),
        cr("Tests", "COMPLETED", "FAILURE", "2026-11-22T10:00:00Z"),
        cr("Tests", "IN_PROGRESS", "", "2026-11-22T11:00:00Z"),
        cr("Windows", "COMPLETED", "CANCELLED"),
        cr("Docs", "COMPLETED", "SKIPPED"),
        { __typename: "StatusContext", context: "deploy", state: "PENDING", targetUrl: "" },
        { __typename: "StatusContext", context: "license", state: "ERROR" },
        { __typename: "CheckRun" },
      ],
    });
    const gotChecks = ch?.checks.map((c) => [c.name, c.state]);
    eq(gotChecks, [
      ["Lint", "passed"],
      ["Tests", "pending"],
      ["Windows", "failed"],
      ["Docs", "skipped"],
      ["deploy", "pending"],
      ["license", "failed"],
    ]);
    eq(ch?.checks[0]?.url, "https://github.com/moon/demo/actions/runs/1/job/4");
    expect(ch?.checks[4]).not.toHaveProperty("url");
    const sc = (state: string, createdAt: string) => ({
      __typename: "StatusContext",
      context: "deploy",
      state,
      createdAt,
    });
    const dup = of({
      statusCheckRollup: [
        sc("SUCCESS", "2026-11-22T11:00:00Z"),
        sc("FAILURE", "2026-11-22T10:00:00Z"),
      ],
    });
    eq(dup?.checks, [{ name: "deploy", state: "passed" }]);
    const validUrls: [string, string, number][] = [
      ["https://github.com/Moon-ItachiDEV/MoonAgentic/pull/43", "Moon-ItachiDEV/MoonAgentic", 43],
      ["https://www.github.com/moon/demo/pull/43", REPO, 43],
      ["https://GITHUB.COM/Moon/Demo/PULL/43/files#diff", "Moon/Demo", 43],
      ["https://github.com/moon/demo/pull/7/files#diff", REPO, 7],
    ];
    for (const [u, repo, number] of validUrls) eq(PR.parsePullRequestUrl(u), { repo, number });
    const badUrls = [
      "https://github.com/moon/demo/issues/7",
      "https://github.com/moon/demo/pull/abc",
      "https://github.com/moon/demo/pull/0",
      "https://github.com/moon/../pull/7",
      "https://evil.example/github.com/moon/demo/pull/7",
      "https://github.com.evil.example/moon/demo/pull/7",
      "http://github.com/moon/demo/pull/7",
      "https://github.com/--repo/x/pull/7",
    ];
    for (const bad of badUrls) eq(PR.parsePullRequestUrl(bad), undefined);
  });

  it("invokes gh safely, picks allowed merge strategy, and filters fork PRs in listOpen", async () => {
    const calls: string[][] = [];
    const gh = PR.ghPullRequests(async (args) => (calls.push(args), view()));
    await gh.find(REPO, "--web");
    eq(calls[0]!.slice(0, 4), ["pr", "view", "--repo", REPO]);
    eq(calls[0]!.slice(-2), ["--", "--web"]);
    const fail = (msg: string) => PR.ghPullRequests(async () => Promise.reject(new Error(msg)));
    const nf = await fail('no pull requests found for branch "moon/x"\nusage…').find(
      REPO,
      "moon/x",
    );
    eq(nf, undefined);
    const authErr = fail("To get started with GitHub CLI, please run:  gh auth login\nplus");
    await rej(authErr.find(REPO, "moon/x"), /^To get started.*login$/);
    const mc: string[][] = [];
    const allow =
      (a: Record<string, boolean>): PR.GhRun =>
      async (args) => (mc.push(args), args[0] === "repo" ? JSON.stringify(a) : "");
    await PR.ghPullRequests(allow({ mergeCommitAllowed: true })).merge(REPO, 42, HEAD);
    eq(mc.at(-1), ["pr", "merge", "42", "--repo", REPO, "--merge", "--match-head-commit", HEAD]);
    await PR.ghPullRequests(allow({ mergeCommitAllowed: false, squashMergeAllowed: true })).merge(
      REPO,
      42,
      HEAD,
    );
    expect(mc.at(-1)).toContain("--squash");
    await PR.ghPullRequests(allow({ mergeCommitAllowed: false, squashMergeAllowed: false })).merge(
      REPO,
      42,
      HEAD,
    );
    expect(mc.at(-1)).toContain("--rebase");
    expect(mc.flat()).not.toContain("--delete-branch");
    const row = (number: number, headRefName: string, extra = {}) => ({
      ...BASE,
      number,
      headRefName,
      ...extra,
    });
    const rawList = [
      row(10, "feat/a", { isCrossRepository: true }),
      row(11, "feat/a", { isCrossRepository: false }),
      row(12, "feat/b", { isDraft: true }),
      row(13, "feat/c", { isCrossRepository: true }),
    ];
    const list = PR.parsePullRequestList(JSON.stringify(rawList), REPO);
    eq(
      [list.get("feat/a")?.number, list.get("feat/b")?.state, list.has("feat/c")],
      [11, "draft", false],
    );
    const lc: string[][] = [];
    const lister = PR.ghPullRequests(
      async (a) => (lc.push(a), JSON.stringify([row(12, "feat/b")])),
    );
    eq((await lister.listOpen!(REPO)).get("feat/b")?.number, 12);
    eq(lc[0], expect.arrayContaining(["list", "--state", "open"]));
  });

  it("summarizes replies, strips tables/lists/labels, and scales flush delay", () => {
    const md = "## Fait\n\nLe **bouton** marche, voir [la PR](https://x.y/1).\n```ts\ncode\n```";
    eq(summaryOf(md), "Fait Le bouton marche, voir la PR.");
    expect(summaryOf("a".repeat(400))).toHaveLength(160);
    // The highlighter's marks are left out, the words they mark are kept.
    eq(
      summaryOf("La PR est ==+prête à fusionner==, mais ==!!le jeton saute==."),
      "La PR est prête à fusionner, mais le jeton saute.",
    );
    eq(summaryOf("Si a == b == c"), "Si a == b == c");
    eq(summaryOf("==un mot== et `x==y` et ==deux=="), "un mot et x==y et deux");
    eq(
      summaryOf("Voir https://example.com/?a=MQ==&b=Mg== et numpy==1.26 / pandas==2.1."),
      "Voir https://example.com/?a=MQ==&b=Mg== et numpy==1.26 / pandas==2.1.",
    );
    eq(summaryOf("===titre=="), "===titre==");
    const rev =
      "## Résultat\n\nLa PR 155 n'est pas prête. Deux secrets passent encore. Le reste est bon.\n\n```moon-revue\n{}\n```";
    eq(leadOf(rev, 2, 400), "La PR 155 n'est pas prête. Deux secrets passent encore.");
    eq(leadOf("Fait : v0.1.10 publiée. Rien d'autre.", 1), "Fait : v0.1.10 publiée.");
    const tbl =
      "Les 9 problèmes sont confirmés. Plusieurs sont moins graves que prévu.\n\n| | Problème | Gravité |\n|---|---|---|\n| 1 | /lock contourné | Critique |";
    eq(
      leadOf(tbl, 3, 400),
      "Les 9 problèmes sont confirmés. Plusieurs sont moins graves que prévu.",
    );
    eq(leadOf("Tout est vert.\n| a | b |\n|---|---|\n| 1 | 2 |", 2, 400), "Tout est vert.");
    const lbl = "**Fait**\n\nLa PR 247 est verte.\n\n**À regarder**\n- Les captures.";
    eq(leadOf(lbl, 2, 400), "La PR 247 est verte.");
    eq(leadOf("- La PR 249 est ouverte.\n- Sa CI tourne.", 2, 400), "La PR 249 est ouverte.");
    const onlyTbl = "| Problème | Gravité |\n|---|---|\n| /lock | Critique |";
    eq(leadOf(onlyTbl, 2, 400), "");
    eq(resultLead(onlyTbl), "Terminé : tout est dans le rapport.");
    eq(resultLead("```ts\ncode\n```"), "Terminé : tout est dans le rapport.");
    eq(resultLead("La PR est verte."), "La PR est verte.");
    eq(resultLead("  "), "");
    eq([0, 2_000, 4_096, 16_384].map(textFlushDelayMs), [250, 250, 500, 1_000]);
  });
});

function prEnv(
  opts: {
    origin?: string | null;
    pullRequests?: PR.PullRequests;
    hubOptions?: Partial<HubOptions>;
  } = {},
) {
  const root = cleanup.dir("moonagentic-pr-");
  const repo = path.join(root, "repo");
  initGitRepo(repo);
  const origin = opts.origin === undefined ? "https://github.com/moon/demo.git" : opts.origin;
  if (origin) git(repo, "remote", "add", "origin", origin);
  const github = {
    pr: undefined as PullRequestInfo | undefined,
    asked: [] as string[],
    merged: [] as string[],
  };
  const pullRequests: PR.PullRequests = opts.pullRequests ?? {
    find: async (r, ref) => (github.asked.push(`${r} ${ref}`), github.pr),
    merge: async (r, n, head) => {
      github.merged.push(`${r} #${n} ${head}`);
      if (github.pr) github.pr = { ...github.pr, state: "merged" };
    },
  };
  const store = new Store(":memory:");
  const hubOpts: HubOptions = {
    worktreesDir: path.join(root, "worktrees"),
    pullRequests: () => pullRequests,
    prWatchMs: 0,
    ...opts.hubOptions,
  };
  const hub = new Hub(store, new Agents({ demo: true }), hubOpts);
  cleanup.first(async () => (await hub.close(), store.close()));
  const projectId = hub.createProject("demo", repo);
  const client = new TestClient();
  const th = (id: string) => store.getThread(id)!;
  const reply = () => client.messages.findLast((m) => m.type === "pullRequest");
  const send = (msg: Parameters<Hub["handle"]>[1]) => hub.handle(client, msg);
  const openThread = async (
    text = "Ajoute le suivi",
    extra: Record<string, unknown> = {},
    on = hub,
  ) => {
    const id = on.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text,
      ...extra,
    } as Parameters<Hub["createThread"]>[0]);
    await on.whenIdle(id);
    const ws = th(id).workspace!;
    return { id, branch: ws.branch, dir: ws.path, head: git(ws.path, "rev-parse", "HEAD") };
  };
  const restarted = async () => {
    await hub.close();
    const next = new Hub(store, new Agents({ demo: true }), hubOpts);
    cleanup.first(() => next.close());
    await next.recovered;
    return next;
  };
  return { hub, store, repo, projectId, github, client, th, reply, send, openThread, restarted };
}

async function threadOnGithub(origin = "https://github.com/moon/demo.git") {
  const env = prEnv({ origin });
  const t = await env.openThread();
  return { ...env, threadId: t.id, branch: t.branch, dir: t.dir };
}

describe("Hub pull request queries, merges, and auto-resolve", () => {
  it("looks up branch/URL PRs, keeps single-line summary, and skips non-GitHub remotes", async () => {
    const { th, github, threadId, branch, send, reply } = await threadOnGithub();
    expect(th(threadId).summary).toBeTruthy();
    expect(th(threadId).summary).not.toContain("\n");
    await send({ type: "workspace.pr", requestId: "r1", threadId });
    eq(github.asked, [`${REPO} ${branch}`]);
    eq(reply(), { type: "pullRequest", requestId: "r1" });
    github.pr = OPEN;
    await send({ type: "workspace.pr", requestId: "r2", threadId });
    eq(reply(), { type: "pullRequest", requestId: "r2", pr: OPEN });
    github.asked.length = 0;
    await send({ type: "github.pr", requestId: "u1", url: "https://github.com/other/repo/pull/7" });
    eq(github.asked, ["other/repo 7"]);
    has(reply(), { requestId: "u1", pr: { state: "open" } });
    await send({ type: "github.pr", requestId: "u2", url: "https://example.com/" });
    has(reply(), { requestId: "u2", error: expect.stringContaining("adresse") });
    const gl = await threadOnGithub("https://gitlab.com/moon/demo.git");
    gl.github.pr = OPEN;
    eq(await gl.hub.pullRequest(gl.threadId), undefined);
    eq(gl.github.asked, []);
  });

  it("merges only when PR number, head, conflict state, and draft state still match", async () => {
    const { hub, github, threadId, send, reply } = await threadOnGithub();
    github.pr = OPEN;
    await rej(hub.mergePullRequest(threadId, 41, HEAD), "n'est plus celle");
    await rej(hub.mergePullRequest(threadId, 42, "b".repeat(40)), "nouveaux commits");
    github.pr = { ...OPEN, conflicts: true };
    await rej(hub.mergePullRequest(threadId, 42, HEAD), "conflits");
    for (const change of [
      { checks: ci("failed") },
      { checks: ci("pending") },
      { conflicts: null },
      { blocked: true },
    ]) {
      github.pr = { ...OPEN, ...change };
      await rej(hub.mergePullRequest(threadId, 42, HEAD), "fusion");
    }
    github.pr = { ...OPEN, state: "draft" };
    await rej(hub.mergePullRequest(threadId, 42, HEAD), "brouillon");
    eq(github.merged, []);
    const m = (requestId: string, optIn = false) =>
      send({
        type: "workspace.mergePr",
        requestId,
        threadId,
        number: 42,
        head: HEAD,
        ...(optIn ? { allowUntested: true as const } : {}),
      });
    await m("m0");
    has(reply(), { requestId: "m0", error: expect.stringContaining("brouillon") });
    github.pr = OPEN;
    await m("lost-tests");
    has(reply(), { requestId: "lost-tests", error: expect.stringContaining("fusion") });
    eq(github.merged, []);
    github.pr = { ...OPEN, checks: ci("failed") };
    await m("still-red", true);
    has(reply(), { requestId: "still-red", error: expect.stringContaining("fusion") });
    eq(github.merged, []);
    github.pr = OPEN;
    await m("m1", true);
    eq(github.merged, [`${REPO} #42 ${HEAD}`]);
    eq(reply(), { type: "pullRequest", requestId: "m1", pr: { ...OPEN, state: "merged" } });
    await rej(hub.mergePullRequest(threadId, 42, HEAD), "plus ouverte");
  });

  it("tracks PR checks/stats on the thread and stops watching once closed", async () => {
    const { hub, th, github, threadId } = await threadOnGithub();
    await hub.watchPullRequests();
    eq(github.asked, []);
    github.pr = OPEN;
    await hub.pullRequest(threadId);
    const prState = threadPullRequest(OPEN);
    eq(th(threadId).pr, {
      url: OPEN.url,
      number: 42,
      state: "open",
      checks: prState.checks,
      checkedHead: HEAD,
    });
    eq(threadGroup(th(threadId)), prState.checks === "pending" ? "running" : "waiting");
    github.pr = { ...OPEN, checks: ci("failed"), additions: 120, deletions: 8 };
    await hub.watchPullRequests();
    expect(github.asked).toHaveLength(2);
    has(th(threadId).pr, { checks: "failed", additions: 120, deletions: 8 });
    eq(threadGroup(th(threadId)), "waiting");
    github.pr = { ...OPEN, state: "closed" };
    await hub.watchPullRequests();
    await hub.watchPullRequests();
    expect(github.asked).toHaveLength(3);
    eq(threadGroup(th(threadId)), "idle");
  });

  it("auto-resolves merged threads, respects deleteMerged, and cleans branches on manual archive", async () => {
    for (const keep of [false, true]) {
      const { hub, th, repo, projectId, github, send, threadId, branch, dir } =
        await threadOnGithub();
      if (keep) {
        await send({ type: "project.setDeleteMerged", projectId, on: false });
        eq(hub.snapshot().projects.find((p) => p.id === projectId)?.deleteMerged, false);
      }
      writeFileSync(path.join(dir, "fait.md"), "fait\n");
      const head = settle(dir);
      github.pr = { ...OPEN, head };
      await hub.pullRequest(threadId);
      eq(th(threadId).archived, undefined);
      github.pr = { ...OPEN, head, state: "merged" };
      await hub.watchPullRequests();
      has(th(threadId), { archived: true, pr: { state: "merged" } });
      eq(threadGroup(th(threadId)), "resolved");
      eq(existsSync(dir), false);
      eq(git(repo, "branch", "--list", branch).includes(branch), keep);
    }
    const m = await threadOnGithub();
    writeFileSync(path.join(m.dir, "fait.md"), "fait\n");
    const head = settle(m.dir);
    m.github.pr = { ...OPEN, head };
    await m.hub.pullRequest(m.threadId);
    const busy = (m.hub as unknown as { busy: Map<string, string> }).busy;
    busy.set(m.threadId, "travail");
    m.github.pr = { ...OPEN, head, state: "merged" };
    await m.hub.watchPullRequests();
    busy.delete(m.threadId);
    eq(m.th(m.threadId).archived, undefined);
    await m.send({ type: "thread.setArchived", threadId: m.threadId, archived: true });
    eq(m.th(m.threadId).archived, true);
    eq(git(m.repo, "branch", "--list", m.branch).includes(m.branch), false);
  });

  it("keeps merged threads with local edits/commits or unseen PRs, but resolves prOpened merges", async () => {
    for (const commitAfter of [false, true]) {
      const { hub, th, github, threadId, dir } = await threadOnGithub();
      const head = settle(dir);
      github.pr = { ...OPEN, head };
      await hub.pullRequest(threadId);
      writeFileSync(path.join(dir, "suite.md"), "après\n");
      if (commitAfter) settle(dir);
      github.pr = { ...OPEN, head, state: "merged" };
      await hub.watchPullRequests();
      eq(th(threadId).pr!.state, "merged");
      eq(th(threadId).archived, undefined);
      eq(existsSync(path.join(dir, "suite.md")), true);
    }
    const op = await threadOnGithub();
    const h1 = settle(op.dir);
    op.store.updateThread(op.threadId, {
      workspace: { ...op.th(op.threadId).workspace!, prUrl: OPEN.url, prOpened: true },
    });
    op.github.pr = { ...OPEN, head: h1, state: "merged" };
    await op.hub.watchPullRequests();
    eq(op.th(op.threadId).archived, true);
    const un = await threadOnGithub();
    un.github.pr = { ...OPEN, head: settle(un.dir), state: "merged" };
    await un.hub.pullRequest(un.threadId);
    eq(un.th(un.threadId).pr!.state, "merged");
    eq(un.th(un.threadId).archived, undefined);
  });

  it("notifies coordinator once >=2 PRs turn green, surviving restarts without duplicates", async () => {
    const green = (n: number) => prNum(n, { checks: ci("passed") });
    const env = await threadOnGithub();
    const coord = env.threadId;
    const first = (await env.openThread("Ajoute le suivi", { openedBy: coord })).id;
    const second = (await env.openThread("Corrige le menu", { openedBy: coord })).id;
    const told = () =>
      env.store.listItems(coord).filter((i) => i.kind === "agent" && i.id.startsWith("green:"));
    env.github.pr = green(1);
    await env.hub.pullRequest(first);
    eq(told(), []);
    const next = await env.restarted();
    for (const change of [
      { state: "draft" as const },
      { blocked: true },
      { conflicts: null },
      { checks: [] },
    ]) {
      env.github.pr = { ...green(2), ...change };
      await next.pullRequest(second);
      eq(told(), []);
    }
    env.github.pr = green(2);
    await next.pullRequest(second);
    expect(told()).toHaveLength(1);
    const text = (told()[0] as { text: string }).text;
    expect(text).toContain("Les 2 PR sont vertes");
    expect(text).toContain(`](fil:${first})`);
    expect(text).toContain("https://github.com/moon/demo/pull/2");
    await next.pullRequest(second);
    env.github.pr = green(1);
    await next.pullRequest(first);
    expect(told()).toHaveLength(1);
    const last = await env.restarted();
    env.github.pr = { ...green(2), title: "Autre", blocked: true };
    await last.pullRequest(second);
    env.github.pr = { ...green(1), blocked: true };
    await last.pullRequest(first);
    expect(told()).toHaveLength(1);
  });
});

describe("batched PR polling, remote cache, and idle cadence", () => {
  it("batches listOpen per repo, falls back to find on merge, and keeps merges seen in flight", async () => {
    let remoteCalls = 0;
    const listedRepos: string[] = [];
    const foundRefs: string[] = [];
    const openMap = new Map<string, PullRequestInfo>();
    const allMap = new Map<string, PullRequestInfo>();
    let listed: (() => void) | undefined;
    let held: Promise<void> | undefined;
    const { hub, store, th, openThread } = prEnv({
      pullRequests: {
        find: async (_r, ref) => (foundRefs.push(ref), allMap.get(ref)),
        listOpen: async (r) => {
          listedRepos.push(r);
          const snap = new Map(openMap);
          listed?.();
          await held;
          return snap;
        },
        merge: async () => undefined,
      },
      hubOptions: { resolveGithubRemote: async () => (++remoteCalls, REPO), prIdleWatchMs: 60_000 },
    });
    const ts = [await openThread("PR 1"), await openThread("PR 2"), await openThread("PR 3")];
    const prs = ts.map((t, i) => prNum(i + 1, { head: t.head, checks: ci("passed") }));
    for (let i = 0; i < 3; i++) {
      allMap.set(ts[i]!.branch, prs[i]!);
      openMap.set(ts[i]!.branch, prs[i]!);
      await hub.pullRequest(ts[i]!.id);
    }
    eq(remoteCalls, 1);
    const watchedIds = () =>
      store
        .listWatchedPrThreads()
        .map((t) => t.id)
        .sort();
    eq(watchedIds(), ts.map((t) => t.id).sort());
    foundRefs.length = listedRepos.length = 0;
    openMap.set(ts[0]!.branch, { ...prs[0]!, checks: ci("failed") });
    await hub.watchPullRequests();
    eq([listedRepos, foundRefs, remoteCalls], [[REPO], [], 1]);
    eq(th(ts[0]!.id).pr!.checks, "failed");
    let release = () => {};
    held = new Promise<void>((r) => (release = r));
    const asked = new Promise<void>((r) => (listed = r));
    const round = hub.watchPullRequests();
    await asked;
    openMap.delete(ts[1]!.branch);
    allMap.set(ts[1]!.branch, { ...prs[1]!, state: "merged" });
    await hub.pullRequest(ts[1]!.id);
    has(th(ts[1]!.id), { archived: true, pr: { state: "merged" } });
    release();
    await round;
    eq(th(ts[1]!.id).pr!.state, "merged");
    eq(th(ts[0]!.id).pr!.state, "open");
    held = listed = undefined;
    openMap.delete(ts[0]!.branch);
    allMap.set(ts[0]!.branch, { ...prs[0]!, state: "merged" });
    listedRepos.length = foundRefs.length = 0;
    await hub.watchPullRequests();
    eq(listedRepos, [REPO]);
    eq(foundRefs, [ts[0]!.branch]);
    has(th(ts[0]!.id), { archived: true, pr: { state: "merged" } });
    eq(watchedIds(), [ts[2]!.id]);
  });

  it("refreshes remotes on git change, slows quiet PRs when idle, and filters watched rows", async () => {
    const asked: string[] = [];
    const noRem = prEnv({
      origin: null,
      pullRequests: { find: async (r) => (asked.push(r), undefined), merge: async () => undefined },
    });
    const t0 = await noRem.openThread("Sans GitHub");
    await noRem.hub.pullRequest(t0.id);
    eq(asked, []);
    git(noRem.repo, "remote", "add", "origin", "https://github.com/moon/demo.git");
    await noRem.hub.pullRequest(t0.id);
    git(noRem.repo, "remote", "set-url", "origin", "https://github.com/other/place.git");
    await noRem.hub.pullRequest(t0.id);
    eq(asked, [REPO, "other/place"]);
    const foundRefs: string[] = [];
    const byBranch = new Map<string, PullRequestInfo>();
    const { hub, openThread } = prEnv({
      pullRequests: {
        find: async (_r, ref) => (foundRefs.push(ref), byBranch.get(ref)),
        merge: async () => undefined,
      },
      hubOptions: { resolveGithubRemote: async () => REPO, prIdleWatchMs: 60_000 },
    });
    const [quiet, pending] = [await openThread("PR calme"), await openThread("PR CI")];
    byBranch.set(quiet.branch, prNum(10, { checks: ci("passed") }));
    byBranch.set(pending.branch, prNum(11, { checks: ci("pending") }));
    await hub.pullRequest(quiet.id);
    await hub.pullRequest(pending.id);
    foundRefs.length = 0;
    await hub.watchPullRequests({ scheduled: true });
    eq(foundRefs.sort(), [pending.branch, quiet.branch].sort());
    foundRefs.length = 0;
    await hub.watchPullRequests({ scheduled: true });
    eq(foundRefs, [pending.branch]);
    foundRefs.length = 0;
    const disconnect = hub.connect({ send: () => undefined });
    await hub.watchPullRequests({ scheduled: true });
    eq(foundRefs.sort(), [pending.branch, quiet.branch].sort());
    disconnect();
    // listWatchedPrThreads filtering + corrupt JSON tolerance.
    const store = new Store(":memory:");
    cleanup.first(() => store.close());
    const now = Date.now();
    store.addProject({ id: "p1", name: "p", path: "/tmp/p", createdAt: now });
    const ws = (b: string, prOpened?: boolean) => ({
      path: `/tmp/p/${b}`,
      branch: b,
      base: "abc123",
      ...(prOpened ? { prOpened: true } : {}),
    });
    const tp = (n: number, state: PullRequestInfo["state"] = "open") =>
      threadPullRequest(prNum(n, { state }));
    const rows: [string, Partial<Parameters<Store["addThread"]>[0]>][] = [
      ["t-open", { workspace: ws("b-open"), pr: tp(1, "open") }],
      ["t-draft", { workspace: ws("b-draft"), pr: tp(2, "draft") }],
      ["t-opened", { workspace: ws("b-opened", true) }],
      ["t-merged", { workspace: ws("b-merged", true), pr: tp(3, "merged") }],
      ["t-closed", { workspace: ws("b-closed"), pr: tp(4, "closed") }],
      ["t-archived", { workspace: ws("b-arch"), pr: tp(5, "open"), archived: true }],
      ["t-no-ws", { pr: tp(6, "open") }],
      ["t-plain", { workspace: ws("b-plain") }],
    ];
    for (const [id, extra] of rows) {
      store.addThread({
        id,
        projectId: "p1",
        title: id,
        agentId: "demo",
        status: "idle",
        permissionMode: "full",
        createdAt: now,
        updatedAt: now,
        ...extra,
      });
    }
    const raw = store.db.prepare(
      `INSERT INTO threads (id, project_id, title, agent_id, status, permission_mode, created_at, updated_at, workspace, extra)
       VALUES (?, 'p1', ?, 'demo', 'idle', 'full', ?, ?, ?, ?)`,
    );
    raw.run("t-corrupt-extra", "c1", now, now, JSON.stringify(ws("b-c1", true)), "{broken");
    raw.run("t-corrupt-ws", "c2", now, now, "{broken", '{"pr":{"state":"open"}}');
    eq(
      store
        .listWatchedPrThreads()
        .map((t) => t.id)
        .sort(),
      ["t-draft", "t-open", "t-opened"],
    );
  });
});

describe("pull requests through MoonAgentic's own GitHub sign-in", () => {
  const gqlPr = (pullRequest: unknown) => ({ data: { repository: { pullRequest } } });
  const gqlList = (nodes: unknown[]) => ({ data: { repository: { pullRequests: { nodes } } } });
  const runNode = (conclusion: string, startedAt: string, run: number) => ({
    __typename: "CheckRun",
    name: "test",
    status: "COMPLETED",
    conclusion,
    startedAt,
    detailsUrl: `https://github.com/moon/demo/actions/runs/${run}/job/1`,
    checkSuite: { workflowRun: { workflow: { name: "CI" } } },
  });
  const ctxNodes = [
    runNode("FAILURE", "2026-11-27T10:00:00Z", 1),
    runNode("SUCCESS", "2026-11-27T11:00:00Z", 2),
    {
      __typename: "StatusContext",
      context: "deploy",
      state: "PENDING",
      targetUrl: "https://example.com/deploy",
      createdAt: "2026-11-27T11:00:00Z",
    },
  ];
  const commits = {
    nodes: [
      {
        commit: {
          oid: HEAD,
          statusCheckRollup: { contexts: { totalCount: ctxNodes.length, nodes: ctxNodes } },
        },
      },
    ],
  };
  async function api(answer: Parameters<typeof fakeGithubApi>[0]) {
    const fake = await fakeGithubApi(answer);
    cleanup.add(fake.close);
    return { ...fake, github: PR.apiPullRequests(signedInAccount(fake.url, "gho_moon")) };
  }

  it("does not use a result from a missing, mismatched or truncated commit to validate the head", async () => {
    const ctx = { totalCount: 1, nodes: [ctxNodes[0]] };
    for (const [oid, contexts] of [
      [undefined, ctx],
      ["b".repeat(40), ctx],
      [HEAD, { ...ctx, totalCount: 2 }],
    ] as const) {
      const { github } = await api(() =>
        gqlPr(
          graphqlPull({
            commits: { nodes: [{ commit: { oid, statusCheckRollup: { contexts } } }] },
          }),
        ),
      );
      const info = (await github.find(REPO, "42"))!;
      expect(info.blocked).toBe(true);
      if (oid !== HEAD) eq(info.checks, []);
      expect(prReady(threadPullRequest(info))).toBe(false);
    }
  });

  it("queries PRs by number/branch, lists open PRs, and distinguishes missing PR vs repo", async () => {
    const byNum = await api(() => gqlPr(graphqlPull({ commits })));
    eq(await byNum.github.find(REPO, "42"), {
      repo: REPO,
      number: 42,
      url: URL42,
      title: "Donne la réponse",
      state: "open",
      head: HEAD,
      base: "main",
      branch: "feature",
      conflicts: false,
      blocked: false,
      checks: [
        { name: "test", state: "passed", url: "https://github.com/moon/demo/actions/runs/2/job/1" },
        { name: "deploy", state: "pending", url: "https://example.com/deploy" },
      ],
      author: "moon",
      createdAt: Date.parse("2026-11-27T10:00:00Z"),
      additions: 3,
      deletions: 1,
      files: 1,
    });
    expect(byNum.calls).toHaveLength(1);
    has(byNum.calls[0], { path: "/graphql", auth: "Bearer gho_moon" });
    let missing = "Could not resolve to a PullRequest with the number of 999.";
    const nf = await api(() => ({
      ...gqlPr(null),
      errors: [{ type: "NOT_FOUND", message: missing }],
    }));
    eq(await nf.github.find(REPO, "999"), undefined);
    missing = "Could not resolve to a Repository with the name 'moon/secret'.";
    await rej(nf.github.find("moon/secret", "1"), "Could not resolve to a Repository");
    const byBranch = await api(() =>
      gqlList([
        graphqlPull({ number: 50, isCrossRepository: true }),
        graphqlPull({ number: 45, state: "MERGED" }),
        graphqlPull({ number: 44 }),
        graphqlPull({ number: 40, state: "CLOSED" }),
      ]),
    );
    eq((await byBranch.github.find(REPO, "feature"))?.number, 44);
    eq(byBranch.calls[0]?.variables, { owner: "moon", name: "demo", branch: "feature" });
    const listed = await api(() =>
      gqlList([
        graphqlPull({ number: 44, headRefName: "a" }),
        graphqlPull({ number: 45, headRefName: "b", isDraft: true }),
        graphqlPull({ number: 46, headRefName: "a", isCrossRepository: true }),
      ]),
    );
    const open = await listed.github.listOpen!(REPO);
    eq(
      [...open].map(([b, p]) => [b, p.number, p.state]),
      [
        ["a", 44, "open"],
        ["b", 45, "draft"],
      ],
    );
    expect(listed.calls).toHaveLength(1);
  });

  it("merges with head match, reads/resolves remarks, prefers account over gh, and opens PRs", async () => {
    const okMerge = await api((c) =>
      c.query?.includes("mergeCommitAllowed")
        ? {
            data: {
              repository: {
                mergeCommitAllowed: false,
                squashMergeAllowed: true,
                rebaseMergeAllowed: true,
                pullRequest: { id: "PR_node" },
              },
            },
          }
        : { data: { mergePullRequest: { pullRequest: { state: "MERGED" } } } },
    );
    const sha = "b".repeat(40);
    await okMerge.github.merge(REPO, 42, sha);
    expect(okMerge.calls[1]?.query).toContain("mergePullRequest");
    eq(okMerge.calls[1]?.variables, { id: "PR_node", head: sha, method: "SQUASH" });
    const badMerge = await api((c) =>
      c.query?.includes("mergeCommitAllowed")
        ? gqlPr({ id: "PR_node" })
        : { errors: [{ type: "UNPROCESSABLE", message: "Head branch was modified." }] },
    );
    await rej(badMerge.github.merge(REPO, 42, sha), "Head branch was modified.");
    const threadNode = {
      id: "T1",
      isResolved: false,
      path: "a.ts",
      line: 3,
      comments: { nodes: [{ author: { login: "neon" }, body: "Ça casse ici.", url: "" }] },
    };
    const rem = await api((c) =>
      c.query?.includes("resolveReviewThread")
        ? { data: { resolveReviewThread: { thread: { isResolved: true } } } }
        : gqlPr({ reviewThreads: { nodes: [threadNode] }, reviews: { nodes: [] } }),
    );
    eq(await rem.github.remarks!(REPO, 42), [
      { id: "T1", kind: "thread", author: "neon", path: "a.ts", line: 3, body: "Ça casse ici." },
    ]);
    await rem.github.resolveRemark!("T1");
    eq(rem.calls[1]?.variables, { id: "T1" });
    let open: unknown[] = [];
    const rest = await fakeGithubApi((c) =>
      c.method === "GET"
        ? open
        : c.body?.base === "nope"
          ? {
              status: 422,
              body: {
                message: "Validation Failed",
                errors: [{ message: "base nope does not exist" }],
              },
            }
          : { html_url: "https://github.com/moon/demo/pull/43" },
    );
    cleanup.add(rest.close);
    const acc = signedInAccount(rest.url);
    const gh = vi.fn(() => "/usr/bin/gh");
    await PR.localPullRequests({ account: () => acc, gh });
    expect(gh).not.toHaveBeenCalled();
    const openPr = (base: string) =>
      openPullRequestWith(acc, REPO, "feat/x", base, "Titre", "Corps");
    eq(await openPr("main"), { url: "https://github.com/moon/demo/pull/43" });
    eq(rest.calls[0]?.path, "/repos/moon/demo/pulls?state=open&head=moon%3Afeat%2Fx");
    const wantPost = {
      method: "POST",
      path: "/repos/moon/demo/pulls",
      body: { title: "Titre", head: "feat/x", base: "main", body: "Corps" },
    };
    has(rest.calls[1], wantPost);
    eq(await openPr("nope"), {
      error: "GitHub a répondu 422 : Validation Failed ; base nope does not exist.",
    });
    open = [{ html_url: "https://github.com/moon/demo/pull/41" }];
    eq(await openPr("main"), { url: "https://github.com/moon/demo/pull/41" });
    await acc.logout();
    eq(await PR.localPullRequests({ account: () => acc, gh: () => undefined }), undefined);
    expect(await PR.localPullRequests({ account: () => acc, gh })).toBeDefined();
  });
});
