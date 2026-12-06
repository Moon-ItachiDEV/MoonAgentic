// A thread on a pull request opened elsewhere: works on that PR's branch, pushes to it, opens no second PR.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { PullRequestInfo } from "@moonagentic/protocol";
import { describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import { COORDINATOR_PATH } from "../src/coordinator-tools.ts";
import { catchUpBranch, takeOverBranch } from "../src/git.ts";
import { createHttpServer } from "../src/http.ts";
import { ARTIFACT_HINT, type Client, Hub, PLAN_HINT, takenPullRequestHint } from "../src/hub.ts";
import type { PullRequests } from "../src/pull-request.ts";
import { Store } from "../src/store.ts";
import {
  git,
  gitIdentity,
  initGitRepoWithRemote,
  lastTurnSaid,
  useCleanup,
  writeFiles,
} from "./helpers.ts";
import { removeTempDir } from "./temp-dir.ts";

vi.setConfig({ testTimeout: 60_000 });
const cleanup = useCleanup();
const SLOW = { timeout: 30_000, interval: 50 };
const BRANCH = "claude/corrige-export";
const URL = "https://github.com/moon/demo/pull/243";
const j = path.join;
const rev = (d: string, r = "HEAD") => git(d, "rev-parse", r);
const rej = (p: Promise<unknown>, e?: string | RegExp) =>
  e ? expect(p).rejects.toThrow(e) : expect(p).rejects.toThrow();

const deferred = () => {
  let resolve!: () => void;
  return { promise: new Promise<void>((r) => (resolve = r)), resolve };
};
const commitFiles = (dir: string, files: Record<string, string>, msg: string, push?: string) => {
  writeFiles(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", msg);
  if (push) git(dir, "push", "-q", "origin", push);
};

// Cache repo + bare remote + other(BRANCH) once per worker (0 git spawns per setup).
let prTemplate: { root: string; bare: string; head: string } | undefined;
function getPrTemplate() {
  if (prTemplate) return prTemplate;
  const root = mkdtempSync(j(os.tmpdir(), "moonagentic-tpl-take-pr-"));
  process.once("exit", () => {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      /* best-effort temp cleanup */
    }
  });
  const { remote: bare } = initGitRepoWithRemote(root);
  const other = j(root, "other");
  git(root, "clone", "-q", bare, other);
  gitIdentity(other);
  git(other, "checkout", "-q", "-b", BRANCH);
  commitFiles(other, { "export.txt": "v1\n" }, "Premier jet", BRANCH);
  return (prTemplate = { root, bare, head: rev(other) });
}

function rewriteOrigin(dir: string, fromBare: string, toBare: string) {
  const cfgPath = j(dir, ".git", "config");
  const esc = (p: string) => p.replaceAll("\\", "/");
  writeFileSync(
    cfgPath,
    readFileSync(cfgPath, "utf8")
      .replaceAll(fromBare, toBare)
      .replaceAll(esc(fromBare), esc(toBare)),
  );
}

function setup() {
  const tpl = getPrTemplate();
  const root = cleanup.dir("moonagentic-take-pr-");
  const repo = j(root, "repo");
  const bare = j(root, "remote.git");
  const other = j(root, "other");
  cpSync(j(tpl.root, "repo"), repo, { recursive: true });
  cpSync(tpl.bare, bare, { recursive: true });
  cpSync(j(tpl.root, "other"), other, { recursive: true });
  rewriteOrigin(repo, tpl.bare, bare);
  rewriteOrigin(other, tpl.bare, bare);

  const github = {
    pr: {
      repo: "moon/demo",
      number: 243,
      url: URL,
      title: "Corrige l'export",
      state: "open",
      head: tpl.head,
      base: "main",
      branch: BRANCH,
      conflicts: false,
      blocked: false,
      checks: [],
    } as PullRequestInfo,
    asked: [] as string[],
    find: undefined as
      ((r: string, ref: string) => Promise<PullRequestInfo | undefined>) | undefined,
  };
  const pullRequests: PullRequests = {
    find: async (r, ref) => {
      github.asked.push(`${r} ${ref}`);
      if (github.find) return github.find(r, ref);
      return ref === "243" || ref === BRANCH ? github.pr : undefined;
    },
    merge: async () => undefined,
  };
  const store = new Store(":memory:");
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: j(root, "worktrees"),
    prWatchMs: 0,
    pullRequests: () => pullRequests,
    resolveGithubRemote: async () => "moon/demo",
    homeDir: root,
  });
  cleanup.first(async () => {
    await hub.close();
    store.close();
  });
  const projectId = hub.createProject("demo", repo);
  const client: Client = { send: () => undefined };
  const say = async (threadId: string, text: string) => {
    await hub.handle(client, { type: "thread.send", threadId, text });
    await hub.whenIdle(threadId);
  };
  const lastReply = (id: string) => lastTurnSaid(store.listItems(id), "\n");
  const createOnPr = (pr: PullRequestInfo, over: Record<string, unknown> = {}) =>
    hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "/consignes",
      pullRequest: pr,
      ...over,
    } as Parameters<Hub["createThread"]>[0]);
  const onPr = async (ref = "#243") => {
    const id = createOnPr(await hub.pullRequestToTakeOver(projectId, ref));
    await hub.whenIdle(id);
    return id;
  };
  const serve = async () => {
    const server = createHttpServer({ hub, token: "app-token" });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanup.first(async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const th = (id: string) => store.getThread(id)!;
  const ws = (id: string) => th(id).workspace!;
  return {
    root,
    hub,
    store,
    repo,
    bare,
    other,
    github,
    projectId,
    client,
    say,
    lastReply,
    createOnPr,
    onPr,
    serve,
    th,
    ws,
  };
}

describe("a thread on a pull request opened elsewhere", () => {
  it("works on its branch, tracks by PR number (M3), pushes to it, blocks merged pushes (M4) and tags (M6)", async () => {
    const { hub, repo, bare, other, github, onPr, serve, th, ws, say, lastReply } = setup();
    await serve();
    git(repo, "tag", BRANCH, "main"); // M6: tag with same name as branch
    const id = await onPr(URL);
    const w = ws(id);
    expect(w).toMatchObject({
      branch: BRANCH,
      baseBranch: "main",
      pullRequest: 243,
      prUrl: URL,
      prOpened: true,
    });
    expect(git(w.path, "branch", "--show-current")).toBe(BRANCH);
    expect(rev(w.path)).toBe(rev(other));
    expect(w.base).toBe(rev(repo, "main"));
    expect(th(id).pr).toMatchObject({ number: 243, url: URL });
    expect(lastReply(id)).toBe(
      `${ARTIFACT_HINT}\n\n${PLAN_HINT}\n\n${takenPullRequestHint(243, URL, BRANCH)}`,
    );
    expect(github.asked).toEqual(["moon/demo 243"]);

    // M3: follows PR by number, not branch.
    github.asked.length = 0;
    await hub.pullRequest(id);
    expect(github.asked).toEqual(["moon/demo 243"]);

    // Agent /pr commits & pushes directly to PR branch without opening a second PR.
    writeFileSync(j(w.path, "export.txt"), "v2\n");
    await say(id, "/pr Corrige le format");
    const said = JSON.parse(lastReply(id)) as Record<string, string>;
    expect(said).toMatchObject({ branch: BRANCH, pushed: true, pull_request: URL });
    expect(said.next).toContain("PR #243");
    expect(rev(bare, `refs/heads/${BRANCH}`)).toBe(said.commit);
    expect(rev(bare, `refs/heads/${BRANCH}~1`)).toBe(rev(other));
    expect(git(bare, "log", "-1", "--format=%s", `refs/heads/${BRANCH}`)).toBe("Corrige le format");
    expect(
      git(bare, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n"),
    ).toEqual([BRANCH, "main"].sort());

    // M4: refuses push once merged; allows push when open and refreshes PR immediately.
    writeFileSync(j(w.path, "export.txt"), "v3\n");
    const before = rev(bare, `refs/heads/${BRANCH}`);
    github.pr = { ...github.pr, state: "merged" };
    await rej(hub.ship(id, "Trop tard", false), "La PR #243 est fusionnée : rien n'est poussé.");
    expect(rev(bare, `refs/heads/${BRANCH}`)).toBe(before);

    github.pr = { ...github.pr, state: "open" };
    github.asked.length = 0;
    expect((await hub.ship(id, "Encore", true)).prOpened).toBe(false);
    expect(git(bare, "log", "-1", "--format=%s", `refs/heads/${BRANCH}`)).toBe("Encore");
    expect(ws(id)).toMatchObject({ prUrl: URL, prOpened: true });
    await expect.poll(() => github.asked.length, SLOW).toBeGreaterThanOrEqual(2);
  });

  it("catches up to remote pushes on clean tree, skips dirty tree, and honours may() cancel (C2)", async () => {
    const { hub, client, repo, other, onPr, ws, say } = setup();
    const id = await onPr(BRANCH);
    const tree = ws(id).path;

    commitFiles(other, { "export.txt": "v1\nde l'autre\n" }, "Suite", BRANCH);
    await say(id, "/consignes");
    expect(rev(tree)).toBe(rev(other));

    // C2: may() flipping false right before merge --ff-only leaves HEAD untouched after fetch.
    const before = rev(tree);
    commitFiles(other, { "export.txt": "v1\nde l'autre\nencore\n" }, "Encore", BRANCH);
    let checks = 0;
    const opts = { branch: BRANCH, base: "main", repoDir: repo, may: () => ++checks < 5 };
    expect(await catchUpBranch(tree, opts)).toBeUndefined();
    expect(rev(tree)).toBe(before);
    expect(rev(tree, `refs/remotes/origin/${BRANCH}`)).toBe(rev(other));

    // Dirty tree is left untouched on next turn.
    writeFileSync(j(tree, "mien.txt"), "a\n");
    await say(id, "/consignes");
    expect([rev(tree), git(tree, "status", "--porcelain")]).toEqual([before, "?? mien.txt"]);
    rmSync(j(tree, "mien.txt"));

    // Cancelling immediately as a turn begins catching up leaves HEAD untouched.
    await hub.handle(client, { type: "thread.send", threadId: id, text: "/consignes" });
    await hub.cancel(id);
    await hub.whenIdle(id);
    await hub.close();
    expect(rev(tree)).toBe(before);
  });

  it("keeps local commits ahead, handles checked-out branch, prunable worktrees, diverged/failed fetch (C3)", async () => {
    const a = setup();
    git(a.repo, "fetch", "-q", "origin", `${BRANCH}:${BRANCH}`);
    git(a.repo, "checkout", "-q", BRANCH);
    commitFiles(a.repo, { "local.txt": "a\n" }, "Pas encore poussé");
    const mine = rev(a.repo);
    git(a.repo, "checkout", "-q", "main");
    const aId = await a.onPr();
    expect(rev(a.ws(aId).path)).toBe(mine);
    expect(rev(a.ws(aId).path, "HEAD~1")).toBe(rev(a.other));

    const b = setup();
    git(b.repo, "fetch", "-q", "origin", `${BRANCH}:${BRANCH}`);
    git(b.repo, "checkout", "-q", BRANCH);
    expect(b.th(await b.onPr()).error).toContain(
      `La branche ${BRANCH} de la PR #243 est déjà ouverte dans une autre copie de travail`,
    );
    expect(git(b.repo, "branch", "--show-current")).toBe(BRANCH);

    // C3.1: Prunable stale worktree on BRANCH does not block takeover.
    const p = setup();
    git(p.repo, "fetch", "-q", "origin", `${BRANCH}:${BRANCH}`);
    const staleWt = j(p.root, "stale-wt");
    git(p.repo, "worktree", "add", "-q", staleWt, BRANCH);
    removeTempDir(staleWt);
    const pId = await p.onPr();
    expect(p.th(pId).error).toBeUndefined();
    expect(git(p.ws(pId).path, "branch", "--show-current")).toBe(BRANCH);

    // C3.2: Diverged local branch vs GitHub PR refused cleanly.
    const d = setup();
    git(d.repo, "fetch", "-q", "origin", `${BRANCH}:${BRANCH}`);
    git(d.repo, "checkout", "-q", BRANCH);
    commitFiles(d.repo, { "local-diverge.txt": "local\n" }, "Commit local divergent");
    git(d.repo, "checkout", "-q", "main");
    commitFiles(d.other, { "remote-diverge.txt": "remote\n" }, "Commit distant divergent", BRANCH);
    d.github.pr = { ...d.github.pr, head: rev(d.other) };
    expect(d.th(await d.onPr()).error).toContain(
      `La branche locale ${BRANCH} a divergé de la PR #243`,
    );

    // C3.3: Failed fetch with stale local branch fails clearly.
    const f = setup();
    git(f.repo, "fetch", "-q", "origin", `${BRANCH}:${BRANCH}`);
    commitFiles(f.other, { "newer.txt": "newer\n" }, "Plus récent sur GitHub", BRANCH);
    f.github.pr = { ...f.github.pr, head: rev(f.other) };
    git(f.repo, "remote", "set-url", "origin", j(f.root, "missing-remote.git"));
    expect(f.th(await f.onPr()).error).toContain(
      `Je n'ai pas pu récupérer la branche ${BRANCH} de la PR #243`,
    );
  });

  it("rejects invalid/cross-repo/default/fork/merged/out-of-project PRs (C1, C4, L3) and opens via thread.create", async () => {
    const { hub, repo, github, projectId, createOnPr, th } = setup();
    const take = (ref: string, pid = projectId) => hub.pullRequestToTakeOver(pid, ref);
    await rej(
      take("243", hub.discussionsProject()),
      "Une discussion hors projet ne peut pas reprendre une PR",
    );
    const bads = [
      "--web",
      "--jq=.",
      "-5",
      "-R",
      "0",
      "#0",
      "feat..bad",
      "http://github.com/other/repo/pull/243",
      "https://evil.example/moon/demo/pull/243",
    ];
    for (const bad of bads) await rej(take(bad));
    const foreign = [
      ["https://github.com/x/y/pull/243", "x/y"],
      ["https://www.github.com/other/repo/pull/243", "other/repo"],
      ["https://GITHUB.COM/other/repo/PULL/243", "other/repo"],
    ] as const;
    for (const [url, r] of foreign)
      await rej(take(url), `Cette PR est dans ${r}, mais ce projet est moon/demo.`);
    expect(github.asked).toEqual([]);

    await rej(take("#7"), "Aucune PR #7 dans moon/demo.");
    github.pr = { ...github.pr, url: "https://github.com/other/repo/pull/243" };
    await rej(take("243"), "Cette PR est dans other/repo, mais ce projet est moon/demo.");
    github.pr = { ...github.pr, url: URL, fork: true };
    await rej(take("243"), "vient d'un fork");
    const { fork: _f, ...fromHere } = github.pr;
    github.pr = { ...fromHere, state: "merged" };
    await rej(take("243"), "La PR #243 est déjà fusionnée");

    // C4: default branch, custom origin/HEAD default branch, and branch === base.
    github.pr = { ...fromHere, state: "open", branch: "main", base: "production" };
    await rej(take("243"), "branche par défaut");
    await rej(
      takeOverBranch(repo, { branch: "main", base: "production", number: 243 }),
      "branche par défaut",
    );
    git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
    github.pr = { ...fromHere, state: "open", branch: "develop", base: "production" };
    await rej(take("243"), "branche par défaut");
    github.pr = { ...fromHere, state: "open", branch: BRANCH, base: BRANCH };
    await rej(take("243"), "même branche source et cible");

    // Open via thread.create message and reject duplicate active thread.
    github.pr = { ...fromHere, state: "open", branch: BRANCH, base: "main" };
    const sent: { type: string; id?: string }[] = [];
    await hub.handle(
      { send: (m) => void sent.push(m as (typeof sent)[number]) },
      {
        type: "thread.create",
        requestId: "r1",
        projectId,
        agentId: "demo",
        permissionMode: "full",
        isolated: true,
        pullRequest: "#243",
        text: "/consignes",
      },
    );
    const first = sent.find((m) => m.type === "created")!.id!;
    expect(th(first).workspace).toMatchObject({ branch: BRANCH, pullRequest: 243 });
    await hub.whenIdle(first);
    const again = await take("243");
    expect(() => createOnPr(again, { text: "Encore" })).toThrow(
      `Le fil « ${th(first).title} » travaille déjà sur la branche de la PR #243`,
    );
    expect(hub.threadOnPullRequest(projectId, BRANCH)?.id).toBe(first);
  });

  it("blocks /lock and shutdown TOCTOU, deduplicates monorepo subdirs, and hides locked titles (C5)", async () => {
    const sent: unknown[] = [];
    const client: Client = { send: (m) => void sent.push(m) };
    const createMsg = (projectId: string, requestId: string) => ({
      type: "thread.create" as const,
      requestId,
      projectId,
      agentId: "demo",
      permissionMode: "full" as const,
      isolated: true,
      pullRequest: "#243",
      text: "Bonjour",
    });

    const l = setup();
    const lockGate = deferred();
    l.github.find = async () => (await lockGate.promise, l.github.pr);
    const pLock = l.hub.handle(client, createMsg(l.projectId, "lock-race"));
    await expect.poll(() => l.github.asked.length, SLOW).toBe(1);
    l.hub.locks.setPin("123456");
    l.hub.locks.lock(l.projectId);
    lockGate.resolve();
    await rej(pLock, "Ce projet est verrouillé");
    expect([l.store.listThreads().length, sent]).toEqual([0, []]);

    const c = setup();
    const closeGate = deferred();
    c.github.find = async () => (await closeGate.promise, c.github.pr);
    const pClose = c.hub.handle(client, createMsg(c.projectId, "close-race"));
    await expect.poll(() => c.github.asked.length, SLOW).toBe(1);
    const closing = c.hub.close();
    closeGate.resolve();
    await rej(pClose, "MoonAgentic s'arrête.");
    await closing;
    expect(c.store.listThreads()).toHaveLength(0);

    const m = setup();
    const [appA, appB] = [j(m.repo, "apps", "a"), j(m.repo, "apps", "b")];
    mkdirSync(appA, { recursive: true });
    mkdirSync(appB, { recursive: true });
    const [pA, pB] = [m.hub.createProject("app-a", appA), m.hub.createProject("app-b", appB)];
    const secretTitle = "Confidentiel Acquisition Phoenix";
    const pr = await m.hub.pullRequestToTakeOver(pA, "243");
    const tA = m.createOnPr(pr, { projectId: pA, title: secretTitle });
    await m.hub.whenIdle(tA);
    expect(m.hub.threadOnPullRequest(pB, BRANCH)?.id).toBe(tA);
    expect(() => m.createOnPr(pr, { projectId: pB, text: "Doublon" })).toThrow(secretTitle);
    m.hub.locks.setPin("123456");
    m.hub.locks.lock(pA);
    let caught = "";
    try {
      m.createOnPr(pr, { projectId: pB, text: "Doublon verrouillé" });
    } catch (e) {
      caught = e instanceof Error ? e.message : String(e);
    }
    expect(caught).toContain("projet verrouillé");
    expect(caught).not.toContain(secretTitle);
  });

  it("syncs non-local base branches (including single-branch clones, M1) and guards unarchive races (M2, M3)", async () => {
    for (const singleBranch of [false, true]) {
      const { hub, repo, other, github, onPr, ws } = setup();
      if (singleBranch)
        git(repo, "config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main");
      git(other, "push", "-q", "origin", "main:refs/heads/release/v2");
      git(other, "checkout", "-q", "-b", "release/v2", "origin/main");
      commitFiles(other, { "release.txt": "v1\n" }, "Release 1", "release/v2");
      github.pr = { ...github.pr, base: "release/v2" };
      expect(git(repo, "branch", "--list", "release/v2")).toBe("");
      const id = await onPr();
      if (singleBranch) commitFiles(other, { "release.txt": "v2\n" }, "Release 2", "release/v2");
      expect(await hub.forecast(id)).toMatchObject({
        target: "origin/release/v2",
        behind: singleBranch ? 2 : 1,
        conflicts: [],
      });
      await hub.syncWithBase(id);
      expect(git(ws(id).path, "log", "-1", "--format=%s", "HEAD^2")).toBe(
        singleBranch ? "Release 2" : "Release 1",
      );
    }

    // M2 + concurrent unarchive + mid-unarchive createThread + M3 originated branch held takeover.
    const { hub, projectId, createOnPr, onPr, th } = setup();
    const first = await onPr();
    await hub.setArchived(first, true);
    const second = await onPr();
    await rej(
      hub.setArchived(first, false),
      `Le fil « ${th(second).title} » travaille déjà sur la branche de la PR #243`,
    );
    expect([th(first).archived, hub.threadOnPullRequest(projectId, BRANCH)?.id]).toEqual([
      true,
      second,
    ]);

    await hub.setArchived(second, true);
    const [r1, r2] = await Promise.allSettled([
      hub.setArchived(first, false),
      hub.setArchived(second, false),
    ]);
    expect([r1.status, r2.status]).toEqual(["fulfilled", "rejected"]);
    if (r2.status === "rejected")
      expect(String(r2.reason)).toContain("travaille déjà sur la branche de la PR #243");
    expect([th(first).archived, th(second).archived]).toEqual([undefined, true]);

    await hub.setArchived(first, true);
    const pr = await hub.pullRequestToTakeOver(projectId, "243");
    const restoring = hub.setArchived(first, false);
    expect(() => createOnPr(pr, { text: "Conflit" })).toThrow(
      "travaille déjà sur la branche de la PR #243",
    );
    await restoring;
    expect(th(first).archived).toBeUndefined();

    const originated = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "/consignes",
    });
    await hub.whenIdle(originated);
    const origBranch = th(originated).workspace!.branch;
    await hub.setArchived(originated, true);
    const takeoverHeld = createOnPr(
      { ...pr, number: 500, url: "https://github.com/moon/demo/pull/500", branch: origBranch },
      { text: "Reprise en file", held: true },
    );
    expect(th(takeoverHeld).held).toBeTruthy();
    await rej(hub.setArchived(originated, false), "travaille déjà sur la branche de la PR #500");
    expect(th(originated).archived).toBe(true);
  });
});

describe("a coordinator", () => {
  async function withCoordinator() {
    const env = setup();
    const tokens: string[] = [];
    const origCall = env.hub.coordinatorCall.bind(env.hub);
    env.hub.coordinatorCall = (tok, tool, args) => (tokens.push(tok), origCall(tok, tool, args));
    const origin = await env.serve();
    const coordinatorId = env.hub.openCoordinator(env.projectId, "demo");
    await env.say(coordinatorId, "/fils");
    await env.hub.handle(env.client, {
      type: "thread.send",
      threadId: coordinatorId,
      text: "Regarde",
    });
    await expect.poll(() => env.th(coordinatorId).status, SLOW).toBe("waiting");
    cleanup.first(async () => {
      await env.hub.cancel(coordinatorId);
      await env.hub.whenIdle(coordinatorId);
    });
    const open = async (task_key: string, pull_request: unknown, title = task_key) =>
      (await (
        await fetch(`${origin}${COORDINATOR_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${tokens[0]!}` },
          body: JSON.stringify({
            tool: "open_thread",
            args: { task_key, title, brief: "Test.", pull_request },
          }),
        })
      ).json()) as { result?: { opened: { id: string }; already_open?: boolean }; error?: string };
    return { ...env, coordinatorId, open };
  }

  it("opens/deduplicates PR threads, validates numbers (C1), and guards async TOCTOU/caps/cancel (C6)", async () => {
    const { hub, store, github, client, coordinatorId, open, th } = await withCoordinator();

    // C1: invalid numeric pull_request values rejected before asking GitHub.
    for (const bad of [-5, 0, 1.5, 1_000_000_000]) {
      expect((await open(`bad-${bad}`, bad)).error).toContain("pull_request");
    }
    expect(github.asked).toEqual([]);
    expect((await open("x", "#7")).error).toBe("Aucune PR #7 dans moon/demo.");

    // C6: concurrent open_thread calls with same task_key deduplicate after await.
    const dupGate = deferred();
    github.find = async (_r, ref) => (await dupGate.promise, ref === "243" ? github.pr : undefined);
    const [p1, p2] = [open("same-key", 243, "Premier"), open("same-key", 243, "Second")];
    await expect.poll(() => github.asked.length, SLOW).toBe(3);
    dupGate.resolve();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect([r1.error, r2.error]).toEqual([undefined, undefined]);
    expect(r1.result!.opened.id).toBe(r2.result!.opened.id);
    expect([r1.result!.already_open, r2.result!.already_open].filter(Boolean)).toHaveLength(1);
    expect(th(r1.result!.opened.id).workspace).toMatchObject({ branch: BRANCH, pullRequest: 243 });

    // Re-asking under another task_key returns the same thread.
    github.find = undefined;
    expect((await open("autre-nom", "#243")).result).toMatchObject({
      already_open: true,
      opened: { id: r1.result!.opened.id },
    });
    expect(store.listThreads().filter((t) => t.workspace?.branch === BRANCH)).toHaveLength(1);

    // C6: concurrent distinct PRs respect MAX_OPENED_PER_TURN (4).
    const capGate = deferred();
    github.find = async (_r, ref) => {
      await capGate.promise;
      const n = Number(ref);
      return {
        ...github.pr,
        number: n,
        url: `https://github.com/moon/demo/pull/${n}`,
        branch: `feat/pr-${n}`,
      };
    };
    const burst = [244, 245, 246, 247, 248].map((n) => open(`pr-${n}`, n));
    await expect.poll(() => github.asked.length, SLOW).toBe(9);
    capGate.resolve();
    const burstRes = await Promise.all(burst);
    expect(burstRes.filter((r) => r.result?.opened && !r.result.already_open)).toHaveLength(3);
    expect(burstRes.filter((r) => r.error?.includes("Tu as déjà ouvert 4 fils"))).toHaveLength(2);

    // C6: cancelling/starting another turn while pullRequestToTakeOver is pending blocks creation.
    const cancelGate = deferred();
    github.find = async () => (
      await cancelGate.promise,
      {
        ...github.pr,
        number: 249,
        url: "https://github.com/moon/demo/pull/249",
        branch: "feat/pr-249",
      }
    );
    const nextTurn = async (text: string) => {
      await hub.cancel(coordinatorId);
      await hub.whenIdle(coordinatorId);
      await hub.handle(client, { type: "thread.send", threadId: coordinatorId, text });
      await expect.poll(() => th(coordinatorId).status, SLOW).toBe("waiting");
    };
    await nextTurn("Tour 2");
    const beforeCount = store.listThreads().length;
    const pending = open("pr-249", 249);
    await expect.poll(() => github.asked.length, SLOW).toBe(10);
    await nextTurn("Tour 3");
    cancelGate.resolve();
    expect((await pending).error).toContain("pendant qu'il répond");
    expect(store.listThreads()).toHaveLength(beforeCount);
  });
});
