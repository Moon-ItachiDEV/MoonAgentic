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
  };
  const pullRequests: PullRequests = {
    find: async (repoName, ref) => {
      github.asked.push(`${repoName} ${ref}`);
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
});
