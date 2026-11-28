// A thread on a pull request opened elsewhere (by another app, or by hand): it works on that
// pull request's own branch, its commits go to it, and no second pull request is opened.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { PullRequestInfo } from "@moonagentic/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import { COORDINATOR_PATH } from "../src/coordinator-tools.ts";
import { catchUpBranch, takeOverBranch } from "../src/git.ts";
import { createHttpServer } from "../src/http.ts";
import { ARTIFACT_HINT, type Client, Hub, PLAN_HINT, takenPullRequestHint } from "../src/hub.ts";
import type { PullRequests } from "../src/pull-request.ts";
import { Store } from "../src/store.ts";
import { removeTempDir } from "./temp-dir.ts";

// Each test runs git a dozen times and several turns of an agent: slow on a Windows runner.
vi.setConfig({ testTimeout: 60_000 });

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const SLOW = { timeout: 30_000, interval: 50 };
const BRANCH = "claude/corrige-export";
const URL = "https://github.com/moon/demo/pull/243";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim();

function identity(dir: string) {
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "commit.gpgsign", "false");
}

/**
 * The project's repository and its remote (a folder standing for GitHub), someone else's
 * clone that opened pull request #243 from its branch, and a stand-in GitHub that knows it.
 */
async function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-take-pr-"));
  const repo = path.join(root, "repo");
  const bare = path.join(root, "remote.git");
  const other = path.join(root, "other");
  mkdirSync(repo);
  git(root, "init", "-q", "--bare", "-b", "main", bare);
  git(repo, "init", "-q", "-b", "main");
  identity(repo);
  writeFileSync(path.join(repo, "README.md"), "# Demo\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "remote", "add", "origin", bare);
  git(repo, "push", "-q", "origin", "main");

  // Somebody else's work, pushed from another clone, the pull request opened from it.
  git(root, "clone", "-q", bare, other);
  identity(other);
  git(other, "checkout", "-q", "-b", BRANCH);
  writeFileSync(path.join(other, "export.txt"), "v1\n");
  git(other, "add", "-A");
  git(other, "commit", "-q", "-m", "Premier jet");
  git(other, "push", "-q", "origin", BRANCH);

  const github = {
    pr: {
      repo: "moon/demo",
      number: 243,
      url: URL,
      title: "Corrige l'export",
      state: "open",
      head: git(other, "rev-parse", "HEAD"),
      base: "main",
      branch: BRANCH,
      conflicts: false,
      blocked: false,
      checks: [],
    } as PullRequestInfo,
    asked: [] as string[],
    find: undefined as
      ((repoName: string, ref: string) => Promise<PullRequestInfo | undefined>) | undefined,
  };
  const pullRequests: PullRequests = {
    find: async (repoName, ref) => {
      github.asked.push(`${repoName} ${ref}`);
      if (github.find) return github.find(repoName, ref);
      return ref === "243" || ref === BRANCH ? github.pr : undefined;
    },
    merge: async () => undefined,
  };
  const store = new Store(path.join(root, "state.sqlite"));
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
    pullRequests: () => pullRequests,
    // The remote is a folder here; it reads as GitHub's repository.
    resolveGithubRemote: async () => "moon/demo",
    homeDir: root,
  });
  const tokens: string[] = [];
  const call = hub.coordinatorCall.bind(hub);
  hub.coordinatorCall = (token, tool, args) => {
    tokens.push(token);
    return call(token, tool, args);
  };
  const server = createHttpServer({ hub, token: "app-token" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await hub.close();
    store.close();
    removeTempDir(root);
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const projectId = hub.createProject("demo", repo);
  const client: Client = { send: () => undefined };
  const say = async (threadId: string, text: string) => {
    await hub.handle(client, { type: "thread.send", threadId, text });
    await hub.whenIdle(threadId);
  };
  const lastReply = (threadId: string) => {
    const items = store.listItems(threadId);
    return items
      .slice(items.findLastIndex((i) => i.kind === "user") + 1)
      .flatMap((i) => (i.kind === "agent" ? [i.text] : []))
      .join("\n");
  };
  /** A thread on pull request #243, its agent started. */
  const onPr = async (ref = "#243") => {
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "/consignes",
      pullRequest: await hub.pullRequestToTakeOver(projectId, ref),
    });
    await hub.whenIdle(threadId);
    return threadId;
  };
  const workspace = (threadId: string) => store.getThread(threadId)!.workspace!;
  const post = (token: string, body: unknown) =>
    fetch(`${origin}${COORDINATOR_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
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
    onPr,
    workspace,
    tokens,
    post,
  };
}

describe("a thread on a pull request opened elsewhere", () => {
  it("works on its branch, from its last commit, its changes counted from its base", async () => {
    const { store, repo, other, github, onPr, workspace, lastReply } = await setup();
    const threadId = await onPr();
    const ws = workspace(threadId);
    expect(ws).toMatchObject({
      branch: BRANCH,
      baseBranch: "main",
      pullRequest: 243,
      prUrl: URL,
      prOpened: true,
    });
    expect(git(ws.path, "branch", "--show-current")).toBe(BRANCH);
    expect(git(ws.path, "rev-parse", "HEAD")).toBe(git(other, "rev-parse", "HEAD"));
    expect(ws.base).toBe(git(repo, "rev-parse", "main"));
    // Its pull request shows on the thread from the start.
    expect(store.getThread(threadId)!.pr).toMatchObject({ number: 243, url: URL });
    // The agent is told its work goes to that pull request, not to a new one.
    expect(lastReply(threadId)).toBe(
      `${ARTIFACT_HINT}\n\n${PLAN_HINT}\n\n${takenPullRequestHint(243, URL, BRANCH)}`,
    );
    expect(github.asked).toEqual(["moon/demo 243"]);
  });

  it("pushes its commits to that pull request's branch and opens none", async () => {
    const { hub, bare, other, onPr, workspace, say, lastReply } = await setup();
    const threadId = await onPr(URL);
    const tree = workspace(threadId).path;
    writeFileSync(path.join(tree, "export.txt"), "v2\n");

    await say(threadId, "/pr Corrige le format");
    const said = JSON.parse(lastReply(threadId)) as Record<string, string>;
    expect(said).toMatchObject({ branch: BRANCH, pushed: true, pull_request: URL });
    expect(said.next).toContain("PR #243");
    // On GitHub, the new commit sits on top of the pull request's.
    expect(git(bare, "rev-parse", BRANCH)).toBe(said.commit);
    expect(git(bare, "rev-parse", `${BRANCH}~1`)).toBe(git(other, "rev-parse", "HEAD"));
    expect(git(bare, "log", "-1", "--format=%s", BRANCH)).toBe("Corrige le format");
    // No branch of its own was sent anywhere.
    expect(
      git(bare, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n"),
    ).toEqual([BRANCH, "main"].sort());

    // « Commit et PR » in the Code panel too: a push to it, never a second one.
    writeFileSync(path.join(tree, "export.txt"), "v3\n");
    const shipped = await hub.ship(threadId, "Encore", true);
    expect(shipped.prOpened).toBe(false);
    expect(git(bare, "log", "-1", "--format=%s", BRANCH)).toBe("Encore");
    expect(workspace(threadId)).toMatchObject({ prUrl: URL, prOpened: true });
  });

  it("starts each turn from what others pushed meanwhile, never over its own changes", async () => {
    const { other, onPr, workspace, say } = await setup();
    const threadId = await onPr(BRANCH);
    const tree = workspace(threadId).path;

    // Someone pushes to the pull request: the next turn starts from it.
    writeFileSync(path.join(other, "export.txt"), "v1\nde l'autre\n");
    git(other, "commit", "-q", "-am", "Suite");
    git(other, "push", "-q", "origin", BRANCH);
    await say(threadId, "/consignes");
    expect(git(tree, "rev-parse", "HEAD")).toBe(git(other, "rev-parse", "HEAD"));

    // With changes of its own not yet committed, its folder is left as it is.
    writeFileSync(path.join(tree, "mien.txt"), "a\n");
    const before = git(tree, "rev-parse", "HEAD");
    writeFileSync(path.join(other, "export.txt"), "v1\nde l'autre\nencore\n");
    git(other, "commit", "-q", "-am", "Encore");
    git(other, "push", "-q", "origin", BRANCH);
    await say(threadId, "/consignes");
    expect(git(tree, "rev-parse", "HEAD")).toBe(before);
    expect(git(tree, "status", "--porcelain")).toBe("?? mien.txt");
  });

  it("keeps a local branch's own commits rather than moving it back", async () => {
    const { repo, other, onPr, workspace } = await setup();
    // The user had the branch here already, with a commit GitHub does not have.
    git(repo, "fetch", "-q", "origin", `${BRANCH}:${BRANCH}`);
    git(repo, "checkout", "-q", BRANCH);
    writeFileSync(path.join(repo, "local.txt"), "a\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "Pas encore poussé");
    const mine = git(repo, "rev-parse", "HEAD");
    git(repo, "checkout", "-q", "main");

    const threadId = await onPr();
    expect(git(workspace(threadId).path, "rev-parse", "HEAD")).toBe(mine);
    expect(git(workspace(threadId).path, "rev-parse", "HEAD~1")).toBe(
      git(other, "rev-parse", "HEAD"),
    );
  });

  it("says why when its branch is open in the project's folder", async () => {
    const { store, repo, onPr } = await setup();
    git(repo, "fetch", "-q", "origin", `${BRANCH}:${BRANCH}`);
    git(repo, "checkout", "-q", BRANCH);
    const threadId = await onPr();
    expect(store.getThread(threadId)!.error).toContain(
      `La branche ${BRANCH} de la PR #243 est déjà ouverte dans une autre copie de travail`,
    );
    // Nothing of the user's was moved.
    expect(git(repo, "branch", "--show-current")).toBe(BRANCH);
  });

  it("is refused on a pull request it cannot push to, or that a thread already works on", async () => {
    const { hub, store, github, projectId, onPr } = await setup();
    await expect(
      hub.pullRequestToTakeOver(projectId, "https://github.com/x/y/pull/243"),
    ).rejects.toThrow("Cette PR est dans x/y, mais ce projet est moon/demo.");
    await expect(hub.pullRequestToTakeOver(projectId, "#7")).rejects.toThrow(
      "Aucune PR #7 dans moon/demo.",
    );
    github.pr = { ...github.pr, fork: true };
    await expect(hub.pullRequestToTakeOver(projectId, "243")).rejects.toThrow("vient d'un fork");
    const { fork: _fork, ...fromHere } = github.pr;
    github.pr = { ...fromHere, state: "merged" };
    await expect(hub.pullRequestToTakeOver(projectId, "243")).rejects.toThrow(
      "La PR #243 est déjà fusionnée",
    );
    github.pr = { ...github.pr, state: "open" };

    const first = await onPr();
    const again = await hub.pullRequestToTakeOver(projectId, "243");
    expect(() =>
      hub.createThread({
        projectId,
        agentId: "demo",
        permissionMode: "full",
        isolated: true,
        text: "Encore",
        pullRequest: again,
      }),
    ).toThrow(
      `Le fil « ${store.getThread(first)!.title} » travaille déjà sur la branche de la PR #243`,
    );
    expect(hub.threadOnPullRequest(projectId, BRANCH)?.id).toBe(first);
  });

  it("is opened from the app with the pull request typed", async () => {
    const { hub, store, projectId } = await setup();
    const sent: { type: string; id?: string; requestId?: string }[] = [];
    const client: Client = { send: (m) => void sent.push(m as (typeof sent)[number]) };
    await hub.handle(client, {
      type: "thread.create",
      requestId: "r1",
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      pullRequest: "#243",
      text: "/consignes",
    });
    const created = sent.find((m) => m.type === "created")!;
    expect(store.getThread(created.id!)!.workspace).toMatchObject({
      branch: BRANCH,
      pullRequest: 243,
    });
    await hub.whenIdle(created.id!);
  });
});

describe("a coordinator", () => {
  it("opens a thread on a pull request, and gives back the one already on it", async () => {
    const { hub, store, projectId, tokens, post, say } = await setup();
    const coordinatorId = hub.openCoordinator(projectId, "demo");
    await say(coordinatorId, "/fils");
    // A turn kept under way: its tools that change something only work meanwhile.
    const client: Client = { send: () => undefined };
    await hub.handle(client, { type: "thread.send", threadId: coordinatorId, text: "Regarde" });
    await expect.poll(() => store.getThread(coordinatorId)!.status, SLOW).toBe("waiting");
    cleanups.unshift(async () => {
      await hub.cancel(coordinatorId);
      await hub.whenIdle(coordinatorId);
    });
    const open = async (args: Record<string, unknown>) =>
      (await (await post(tokens[0]!, { tool: "open_thread", args })).json()) as {
        result?: { opened: { id: string }; already_open?: boolean };
        error?: string;
      };
    const first = await open({
      task_key: "pr-243",
      title: "Corriger la PR 243",
      brief: "Corrige les remarques de la PR.",
      pull_request: 243,
    });
    const id = first.result!.opened.id;
    expect(store.getThread(id)!.workspace).toMatchObject({ branch: BRANCH, pullRequest: 243 });
    // Asked again under another name, the thread on that pull request is given back.
    const again = await open({
      task_key: "autre-nom",
      title: "Encore la PR 243",
      brief: "Autre chose.",
      pull_request: "#243",
    });
    expect(again.result).toMatchObject({ already_open: true, opened: { id } });
    expect(store.listThreads().filter((t) => t.workspace?.branch === BRANCH)).toHaveLength(1);
    // A pull request that cannot be taken over says why.
    expect((await open({ task_key: "x", title: "X", brief: "X.", pull_request: "#7" })).error).toBe(
      "Aucune PR #7 dans moon/demo.",
    );
  });

  it("rejects invalid numeric pull_request values and guards async TOCTOU across pullRequestToTakeOver (C1, C6)", async () => {
    const { hub, store, github, projectId, tokens, post, say } = await setup();
    const coordinatorId = hub.openCoordinator(projectId, "demo");
    await say(coordinatorId, "/fils");
    const client: Client = { send: () => undefined };
    await hub.handle(client, { type: "thread.send", threadId: coordinatorId, text: "Regarde" });
    await expect.poll(() => store.getThread(coordinatorId)!.status, SLOW).toBe("waiting");
    cleanups.unshift(async () => {
      await hub.cancel(coordinatorId);
      await hub.whenIdle(coordinatorId);
    });
    const open = async (args: Record<string, unknown>) =>
      (await (await post(tokens[0]!, { tool: "open_thread", args })).json()) as {
        result?: { opened: { id: string }; already_open?: boolean };
        error?: string;
      };

    // C1: negative, zero, float, or oversized PR numbers are rejected before asking GitHub.
    for (const bad of [-5, 0, 1.5, 1_000_000_000]) {
      const res = await open({
        task_key: `bad-${bad}`,
        title: "Mauvais",
        brief: "Test.",
        pull_request: bad,
      });
      expect(res.error).toContain("pull_request");
    }
    expect(github.asked).toEqual([]);

    // C6: two concurrent open_thread calls with the same task_key deduplicate after the await.
    let releaseDup!: () => void;
    const dupGate = new Promise<void>((resolve) => {
      releaseDup = resolve;
    });
    github.find = async (_repo, ref) => {
      await dupGate;
      return ref === "243" ? github.pr : undefined;
    };
    const p1 = open({
      task_key: "same-key",
      title: "Premier",
      brief: "Premier.",
      pull_request: 243,
    });
    const p2 = open({
      task_key: "same-key",
      title: "Second",
      brief: "Second.",
      pull_request: 243,
    });
    await expect.poll(() => github.asked.length, SLOW).toBe(2);
    releaseDup();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.error).toBeUndefined();
    expect(r2.error).toBeUndefined();
    expect(r1.result!.opened.id).toBe(r2.result!.opened.id);
    expect([r1.result!.already_open, r2.result!.already_open].filter(Boolean)).toHaveLength(1);

    // C6: concurrent open_thread calls across distinct PRs cannot exceed MAX_OPENED_PER_TURN (4).
    let releaseCap!: () => void;
    const capGate = new Promise<void>((resolve) => {
      releaseCap = resolve;
    });
    github.find = async (_repo, ref) => {
      await capGate;
      const n = Number(ref);
      return {
        ...github.pr,
        number: n,
        url: `https://github.com/moon/demo/pull/${n}`,
        branch: `feat/pr-${n}`,
      };
    };
    const burst = [244, 245, 246, 247, 248].map((n) =>
      open({
        task_key: `pr-${n}`,
        title: `PR ${n}`,
        brief: `Travaille sur ${n}.`,
        pull_request: n,
      }),
    );
    await expect.poll(() => github.asked.length, SLOW).toBe(7);
    releaseCap();
    const burstRes = await Promise.all(burst);
    const created = burstRes.filter((r) => r.result?.opened && !r.result.already_open);
    const rejected = burstRes.filter((r) => r.error?.includes("Tu as déjà ouvert 4 fils"));
    // 1 thread already opened above + 3 from this burst = 4 total (MAX_OPENED_PER_TURN).
    expect(created).toHaveLength(3);
    expect(rejected).toHaveLength(2);

    // C6: cancelling the coordinator while pullRequestToTakeOver is pending blocks thread creation.
    let releaseCancel!: () => void;
    const cancelGate = new Promise<void>((resolve) => {
      releaseCancel = resolve;
    });
    github.find = async () => {
      await cancelGate;
      return {
        ...github.pr,
        number: 249,
        url: "https://github.com/moon/demo/pull/249",
        branch: "feat/pr-249",
      };
    };
    // Start a fresh turn so the per-turn cap is reset to 0.
    await hub.cancel(coordinatorId);
    await hub.whenIdle(coordinatorId);
    await hub.handle(client, { type: "thread.send", threadId: coordinatorId, text: "Tour 2" });
    await expect.poll(() => store.getThread(coordinatorId)!.status, SLOW).toBe("waiting");
    const beforeCount = store.listThreads().length;
    const pending = open({
      task_key: "pr-249",
      title: "PR 249",
      brief: "Ne doit pas s'ouvrir.",
      pull_request: 249,
    });
    await expect.poll(() => github.asked.length, SLOW).toBe(8);
    await hub.cancel(coordinatorId);
    await hub.whenIdle(coordinatorId);
    // Another turn started meanwhile (the user's, or a wake by its threads) is not the one
    // the call was made in: it does not let it through either.
    await hub.handle(client, { type: "thread.send", threadId: coordinatorId, text: "Tour 3" });
    await expect.poll(() => store.getThread(coordinatorId)!.status, SLOW).toBe("waiting");
    releaseCancel();
    const cancelledRes = await pending;
    expect(cancelledRes.error).toContain("pendant qu'il répond");
    expect(store.listThreads()).toHaveLength(beforeCount);
  });
});

describe("pull request takeover security and race hardening (C1–C5)", () => {
  it("blocks CLI flag-like refs, arbitrary URLs, and cross-repo PR URLs (C1)", async () => {
    const { hub, github, projectId } = await setup();
    for (const bad of [
      "--web",
      "--jq=.",
      "-5",
      "-R",
      "0",
      "#0",
      "feat..bad",
      "http://github.com/other/repo/pull/243",
      "https://evil.example/moon/demo/pull/243",
    ]) {
      await expect(hub.pullRequestToTakeOver(projectId, bad)).rejects.toThrow();
    }
    await expect(
      hub.pullRequestToTakeOver(projectId, "https://www.github.com/other/repo/pull/243"),
    ).rejects.toThrow("Cette PR est dans other/repo, mais ce projet est moon/demo.");
    await expect(
      hub.pullRequestToTakeOver(projectId, "https://GITHUB.COM/other/repo/PULL/243"),
    ).rejects.toThrow("Cette PR est dans other/repo, mais ce projet est moon/demo.");
    // None of the invalid or cross-repo inputs ever reached github.find.
    expect(github.asked).toEqual([]);

    // Even if github.find returns a PR whose URL belongs to another repo, it is rejected.
    github.pr = { ...github.pr, url: "https://github.com/other/repo/pull/243" };
    await expect(hub.pullRequestToTakeOver(projectId, "243")).rejects.toThrow(
      "Cette PR est dans other/repo, mais ce projet est moon/demo.",
    );
  });

  it("refuses taking over the repository default branch or a PR with branch === base (C4)", async () => {
    const { hub, repo, github, projectId } = await setup();
    github.pr = { ...github.pr, branch: "main", base: "production" };
    await expect(hub.pullRequestToTakeOver(projectId, "243")).rejects.toThrow("branche par défaut");
    await expect(
      takeOverBranch(repo, { branch: "main", base: "production", number: 243 }),
    ).rejects.toThrow("branche par défaut");

    // Custom default branch declared via refs/remotes/origin/HEAD is also refused.
    git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
    github.pr = { ...github.pr, branch: "develop", base: "production" };
    await expect(hub.pullRequestToTakeOver(projectId, "243")).rejects.toThrow("branche par défaut");

    // Same head and base branch is refused even if not the default branch.
    github.pr = { ...github.pr, branch: BRANCH, base: BRANCH };
    await expect(hub.pullRequestToTakeOver(projectId, "243")).rejects.toThrow(
      "même branche source et cible",
    );
  });

  it("refuses failed fetch with stale local branch, refuses diverged local branch, and prunes stale worktrees (C3)", async () => {
    const { root, repo, onPr, store, workspace } = await setup();

    // 1. Prunable worktree on BRANCH must not permanently block taking over the PR.
    git(repo, "fetch", "-q", "origin", `${BRANCH}:${BRANCH}`);
    const staleWorktree = path.join(root, "stale-wt");
    git(repo, "worktree", "add", "-q", staleWorktree, BRANCH);
    removeTempDir(staleWorktree);
    const prunedThread = await onPr();
    expect(store.getThread(prunedThread)!.error).toBeUndefined();
    expect(git(workspace(prunedThread).path, "branch", "--show-current")).toBe(BRANCH);

    // 2. Diverged local branch vs GitHub PR is refused cleanly instead of checking out stale code.
    const d = await setup();
    git(d.repo, "fetch", "-q", "origin", `${BRANCH}:${BRANCH}`);
    git(d.repo, "checkout", "-q", BRANCH);
    writeFileSync(path.join(d.repo, "local-diverge.txt"), "local\n");
    git(d.repo, "add", "-A");
    git(d.repo, "commit", "-q", "-m", "Commit local divergent");
    git(d.repo, "checkout", "-q", "main");
    // Meanwhile someone pushed a different commit to the PR on GitHub.
    writeFileSync(path.join(d.other, "remote-diverge.txt"), "remote\n");
    git(d.other, "add", "-A");
    git(d.other, "commit", "-q", "-m", "Commit distant divergent");
    git(d.other, "push", "-q", "origin", BRANCH);
    d.github.pr = { ...d.github.pr, head: git(d.other, "rev-parse", "HEAD") };
    const divergedThread = await d.onPr();
    expect(d.store.getThread(divergedThread)!.error).toContain(
      `La branche locale ${BRANCH} a divergé de la PR #243`,
    );

    // 3. Failed fetch with an older stale local branch (missing PR head) fails clearly.
    const f = await setup();
    git(f.repo, "fetch", "-q", "origin", `${BRANCH}:${BRANCH}`);
    // Advance the PR on GitHub, then break the local remote URL so fetchBranches fails.
    writeFileSync(path.join(f.other, "newer.txt"), "newer\n");
    git(f.other, "add", "-A");
    git(f.other, "commit", "-q", "-m", "Plus récent sur GitHub");
    git(f.other, "push", "-q", "origin", BRANCH);
    f.github.pr = { ...f.github.pr, head: git(f.other, "rev-parse", "HEAD") };
    git(f.repo, "remote", "set-url", "origin", path.join(f.root, "missing-remote.git"));
    const staleThread = await f.onPr();
    expect(f.store.getThread(staleThread)!.error).toContain(
      `Je n'ai pas pu récupérer la branche ${BRANCH} de la PR #243`,
    );
  });

  it("does not mutate HEAD when catchUpBranch is cancelled via may() after fetch or on turn cancel/close (C2)", async () => {
    const { hub, client, repo, other, onPr, workspace } = await setup();
    const threadId = await onPr();
    const tree = workspace(threadId).path;
    const before = git(tree, "rev-parse", "HEAD");

    // Someone pushes a new commit on GitHub.
    writeFileSync(path.join(other, "export.txt"), "v2\n");
    git(other, "commit", "-q", "-am", "Nouveau commit distant");
    git(other, "push", "-q", "origin", BRANCH);

    // Flip `may()` to false right before `git merge --ff-only` (after fetch + git inspection).
    let checks = 0;
    const result = await catchUpBranch(tree, {
      branch: BRANCH,
      base: "main",
      repoDir: repo,
      may: () => ++checks < 5,
    });
    expect(result).toBeUndefined();
    expect(git(tree, "rev-parse", "HEAD")).toBe(before);
    // Remote ref was fetched, proving cancellation happened right before moving HEAD.
    expect(git(tree, "rev-parse", `refs/remotes/origin/${BRANCH}`)).toBe(
      git(other, "rev-parse", "HEAD"),
    );

    // Cancelling a turn immediately as it begins catching up leaves HEAD untouched.
    await hub.handle(client, { type: "thread.send", threadId, text: "/consignes" });
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);
    await hub.close();
    expect(git(tree, "rev-parse", "HEAD")).toBe(before);
  });

  it("blocks /lock and shutdown TOCTOU in thread.create, deduplicates monorepo subdirs, and hides locked thread titles (C5)", async () => {
    // 1. /lock TOCTOU during thread.create awaiting GitHub.
    const lockedCase = await setup();
    let releaseLock!: () => void;
    const lockGate = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    lockedCase.github.find = async () => {
      await lockGate;
      return lockedCase.github.pr;
    };
    const sent: unknown[] = [];
    const client: Client = { send: (m) => void sent.push(m) };
    const createDuringLock = lockedCase.hub.handle(client, {
      type: "thread.create",
      requestId: "lock-race",
      projectId: lockedCase.projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      pullRequest: "#243",
      text: "Bonjour",
    });
    await expect.poll(() => lockedCase.github.asked.length, SLOW).toBe(1);
    lockedCase.hub.locks.setPin("123456");
    lockedCase.hub.locks.lock(lockedCase.projectId);
    releaseLock();
    await expect(createDuringLock).rejects.toThrow("Ce projet est verrouillé");
    expect(lockedCase.store.listThreads()).toHaveLength(0);
    expect(sent).toEqual([]);

    // 2. Shutdown TOCTOU during thread.create awaiting GitHub.
    const closeCase = await setup();
    let releaseClose!: () => void;
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    closeCase.github.find = async () => {
      await closeGate;
      return closeCase.github.pr;
    };
    const createDuringClose = closeCase.hub.handle(client, {
      type: "thread.create",
      requestId: "close-race",
      projectId: closeCase.projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      pullRequest: "#243",
      text: "Bonjour",
    });
    await expect.poll(() => closeCase.github.asked.length, SLOW).toBe(1);
    const closing = closeCase.hub.close();
    releaseClose();
    await expect(createDuringClose).rejects.toThrow("MoonAgentic s'arrête.");
    await closing;
    expect(closeCase.store.listThreads()).toHaveLength(0);

    // 3. Monorepo sibling subdirectory deduplication and no title leak across /lock.
    const mono = await setup();
    const appA = path.join(mono.repo, "apps", "a");
    const appB = path.join(mono.repo, "apps", "b");
    mkdirSync(appA, { recursive: true });
    mkdirSync(appB, { recursive: true });
    const projectA = mono.hub.createProject("app-a", appA);
    const projectB = mono.hub.createProject("app-b", appB);
    const secretTitle = "Confidentiel Acquisition Phoenix";
    const pr = await mono.hub.pullRequestToTakeOver(projectA, "243");
    const threadA = mono.hub.createThread({
      projectId: projectA,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      title: secretTitle,
      text: "/consignes",
      pullRequest: pr,
    });
    await mono.hub.whenIdle(threadA);
    // Sibling monorepo subdir sees the thread already on BRANCH.
    expect(mono.hub.threadOnPullRequest(projectB, BRANCH)?.id).toBe(threadA);
    expect(() =>
      mono.hub.createThread({
        projectId: projectB,
        agentId: "demo",
        permissionMode: "full",
        isolated: true,
        text: "Doublon",
        pullRequest: pr,
      }),
    ).toThrow(secretTitle);
    // Once projectA is locked, projectB is still refused without leaking projectA's thread title.
    mono.hub.locks.setPin("123456");
    mono.hub.locks.lock(projectA);
    let caught = "";
    try {
      mono.hub.createThread({
        projectId: projectB,
        agentId: "demo",
        permissionMode: "full",
        isolated: true,
        text: "Doublon verrouillé",
        pullRequest: pr,
      });
    } catch (error) {
      caught = error instanceof Error ? error.message : String(error);
    }
    expect(caught).toContain("projet verrouillé");
    expect(caught).not.toContain(secretTitle);
  });
});

describe("pull request takeover, after the review's medium points (M1–M6)", () => {
  it("compares and syncs with a base that has no branch here, from the remote's copy (M1)", async () => {
    const { hub, repo, other, github, onPr, workspace } = await setup();
    // The pull request targets release/v2, a branch only GitHub has.
    git(other, "push", "-q", "origin", `main:refs/heads/release/v2`);
    git(other, "checkout", "-q", "-b", "release/v2", "origin/main");
    writeFileSync(path.join(other, "release.txt"), "v2\n");
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", "Sur release");
    git(other, "push", "-q", "origin", "release/v2");
    github.pr = { ...github.pr, base: "release/v2" };
    expect(git(repo, "branch", "--list", "release/v2")).toBe("");

    const threadId = await onPr();
    const forecast = await hub.forecast(threadId);
    expect(forecast).toMatchObject({ target: "origin/release/v2", behind: 1, conflicts: [] });
    await hub.syncWithBase(threadId);
    expect(git(workspace(threadId).path, "log", "-1", "--format=%s", "HEAD^2")).toBe("Sur release");
  });

  it("refuses to bring back from the archive a thread whose pull request another took over (M2)", async () => {
    const { hub, store, projectId, onPr } = await setup();
    const first = await onPr();
    await hub.setArchived(first, true);
    const second = await onPr();
    await expect(hub.setArchived(first, false)).rejects.toThrow(
      `Le fil « ${store.getThread(second)!.title} » travaille déjà sur la branche de la PR #243`,
    );
    expect(store.getThread(first)!.archived).toBe(true);
    expect(hub.threadOnPullRequest(projectId, BRANCH)?.id).toBe(second);
  });

  it("follows its pull request by number, not another one of the same branch (M3)", async () => {
    const { github, onPr, hub } = await setup();
    const threadId = await onPr();
    github.asked.length = 0;
    await hub.pullRequest(threadId);
    expect(github.asked).toEqual(["moon/demo 243"]);
  });

  it("pushes nothing once its pull request is merged or closed (M4)", async () => {
    const { hub, bare, github, onPr, workspace } = await setup();
    const threadId = await onPr();
    const tree = workspace(threadId).path;
    writeFileSync(path.join(tree, "export.txt"), "v2\n");
    const before = git(bare, "rev-parse", BRANCH);
    github.pr = { ...github.pr, state: "merged" };
    await expect(hub.ship(threadId, "Trop tard", false)).rejects.toThrow(
      "La PR #243 est fusionnée : rien n'est poussé.",
    );
    expect(git(bare, "rev-parse", BRANCH)).toBe(before);
    // Still open, the push goes, and the pull request is read again at once.
    github.pr = { ...github.pr, state: "open" };
    github.asked.length = 0;
    await hub.ship(threadId, "À temps", false);
    expect(git(bare, "log", "-1", "--format=%s", BRANCH)).toBe("À temps");
    await expect.poll(() => github.asked.length, SLOW).toBeGreaterThanOrEqual(2);
  });

  it("pushes a branch that has a tag of the same name (M6)", async () => {
    const { hub, repo, bare, onPr, workspace } = await setup();
    git(repo, "tag", BRANCH, "main");
    const threadId = await onPr();
    writeFileSync(path.join(workspace(threadId).path, "export.txt"), "v2\n");
    await hub.ship(threadId, "Malgré le tag", false);
    expect(git(bare, "log", "-1", "--format=%s", `refs/heads/${BRANCH}`)).toBe("Malgré le tag");
  });

  it("is refused outside any project (L3)", async () => {
    const { hub } = await setup();
    await expect(hub.pullRequestToTakeOver(hub.discussionsProject(), "243")).rejects.toThrow(
      "Une discussion hors projet ne peut pas reprendre une PR",
    );
  });

  it("syncs a non-local PR base branch even on a single-branch clone", async () => {
    const { hub, repo, other, github, onPr, workspace } = await setup();
    // Simulate a `--single-branch` clone whose fetch refspec only tracks `main`.
    git(repo, "config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main");
    git(other, "push", "-q", "origin", "main:refs/heads/release/v2");
    git(other, "checkout", "-q", "-b", "release/v2", "origin/main");
    writeFileSync(path.join(other, "release.txt"), "v1\n");
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", "Release 1");
    git(other, "push", "-q", "origin", "release/v2");
    github.pr = { ...github.pr, base: "release/v2" };

    const threadId = await onPr();
    // Another commit lands on `release/v2` after takeover: `syncTarget` must update
    // `refs/remotes/origin/release/v2` explicitly despite the single-branch refspec.
    writeFileSync(path.join(other, "release.txt"), "v2\n");
    git(other, "commit", "-q", "-am", "Release 2");
    git(other, "push", "-q", "origin", "release/v2");

    const forecast = await hub.forecast(threadId);
    expect(forecast).toMatchObject({ target: "origin/release/v2", behind: 2, conflicts: [] });
    await hub.syncWithBase(threadId);
    expect(git(workspace(threadId).path, "log", "-1", "--format=%s", "HEAD^2")).toBe("Release 2");
  });

  it("prevents concurrent unarchive and createThread races on the same PR branch", async () => {
    const { hub, store, projectId, onPr } = await setup();
    const first = await onPr();
    await hub.setArchived(first, true);
    const second = await onPr();
    await hub.setArchived(second, true);

    // Concurrent unarchives of two archived threads on PR #243: only one succeeds.
    const [r1, r2] = await Promise.allSettled([
      hub.setArchived(first, false),
      hub.setArchived(second, false),
    ]);
    expect(r1.status).toBe("fulfilled");
    expect(r2.status).toBe("rejected");
    if (r2.status === "rejected") {
      expect(String(r2.reason)).toContain("travaille déjà sur la branche de la PR #243");
    }
    expect(store.getThread(first)!.archived).toBeUndefined();
    expect(store.getThread(second)!.archived).toBe(true);

    // Creating a new thread on PR #243 while an archived thread is mid-unarchive is also refused.
    await hub.setArchived(first, true);
    const pr = await hub.pullRequestToTakeOver(projectId, "243");
    const restoring = hub.setArchived(first, false);
    expect(() =>
      hub.createThread({
        projectId,
        agentId: "demo",
        permissionMode: "full",
        isolated: true,
        text: "Conflit",
        pullRequest: pr,
      }),
    ).toThrow("travaille déjà sur la branche de la PR #243");
    await restoring;
    expect(store.getThread(first)!.archived).toBeUndefined();

    // M3: An archived thread that originated a branch (no workspace.pullRequest) cannot unarchive
    // if another active thread (even held in queue) has taken over a PR on that same branch.
    const originated = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "/consignes",
    });
    await hub.whenIdle(originated);
    const origBranch = store.getThread(originated)!.workspace!.branch;
    await hub.setArchived(originated, true);
    const origPr: PullRequestInfo = {
      ...pr,
      number: 500,
      url: "https://github.com/moon/demo/pull/500",
      branch: origBranch,
    };
    const takeoverHeld = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Reprise en file",
      held: true,
      pullRequest: origPr,
    });
    expect(store.getThread(takeoverHeld)!.held).toBeTruthy();
    await expect(hub.setArchived(originated, false)).rejects.toThrow(
      "travaille déjà sur la branche de la PR #500",
    );
    expect(store.getThread(originated)!.archived).toBe(true);
  });
});
