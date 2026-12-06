// Issues and pull requests opened by MoonAgentic's agents through the internal bridge.
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { Item } from "@moonagentic/protocol";
import { describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import { toolsForBridgeMode } from "../src/coordinator-tools.ts";
import { setGithubAccount } from "../src/github-account.ts";
import { createHttpServer } from "../src/http.ts";
import {
  ARTIFACT_HINT,
  type Client,
  HIGHLIGHT_HINT,
  Hub,
  PLAN_HINT,
  PULL_REQUEST_HINT,
} from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { type ApiAnswer, type ApiCall, fakeGithubApi, signedInAccount } from "./fake-github-api.ts";
import { git, initGitRepo, lastTurnSaid, useCleanup } from "./helpers.ts";

vi.setConfig({ testTimeout: 60_000 });

const cleanup = useCleanup();
const SLOW = { timeout: 30_000, interval: 50 };
const ISSUE = "https://github.com/moon/demo/issues/12";
const PULL = "https://github.com/moon/demo/pull/7";

async function setup(
  options: {
    signedIn?: boolean;
    remote?: boolean;
    withBarePush?: boolean;
    answer?: (call: ApiCall, state: { prOpen: boolean }) => ApiAnswer;
  } = {},
) {
  const root = cleanup.dir("moonagentic-agent-gh-");
  const repo = path.join(root, "repo");
  const bare = path.join(root, "remote.git");
  initGitRepo(repo);
  if (options.remote !== false) {
    git(repo, "remote", "add", "origin", "https://github.com/moon/demo.git");
    if (options.withBarePush) {
      git(root, "init", "-q", "--bare", "-b", "main", bare);
      git(repo, "config", "remote.origin.pushurl", bare);
    }
  }

  const openIssues = [
    {
      number: 3,
      title: "Le planner gèle",
      html_url: "https://github.com/moon/demo/issues/3",
      labels: [],
    },
    {
      number: 4,
      title: "Une PR",
      html_url: "https://github.com/moon/demo/pull/4",
      pull_request: {},
    },
  ];
  const state = { prOpen: false };
  const api = await fakeGithubApi((call) => {
    if (options.answer) {
      const said = options.answer(call, state);
      if (call.method === "POST" && call.path === "/repos/moon/demo/pulls") {
        if (!(typeof said === "object" && said !== null && "status" in said)) state.prOpen = true;
      }
      return said;
    }
    if (call.method === "GET" && call.path.startsWith("/repos/moon/demo/issues?"))
      return openIssues;
    if (call.method === "POST" && call.path === "/repos/moon/demo/issues") {
      return { number: 12, title: call.body?.title, html_url: ISSUE, labels: call.body?.labels };
    }
    if (call.method === "GET" && call.path.startsWith("/repos/moon/demo/pulls")) {
      return state.prOpen ? [{ html_url: PULL }] : [];
    }
    if (call.method === "POST" && call.path === "/repos/moon/demo/pulls") {
      state.prOpen = true;
      return { html_url: PULL };
    }
    return { status: 404, body: { message: "Not Found" } };
  });
  if (options.signedIn !== false) setGithubAccount(signedInAccount(api.url, "gho_moon"));

  const store = new Store(":memory:");
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
    pullRequests: () => ({ find: async () => undefined, merge: async () => undefined }),
    homeDir: root,
  });
  const server = createHttpServer({ hub, token: "app-token" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.first(async () => {
    setGithubAccount(undefined);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await hub.close();
    store.close();
    await api.close();
  });

  const projectId = hub.createProject("demo", repo);
  const client: Client = { send: () => undefined };
  const thread = async (over: Partial<Parameters<Hub["createThread"]>[0]> = {}) => {
    const id = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "/consignes",
      ...over,
    });
    await hub.whenIdle(id);
    return id;
  };
  const say = async (threadId: string, text: string) => {
    await hub.handle(client, { type: "thread.send", threadId, text });
    await hub.whenIdle(threadId);
  };
  const lastReply = (threadId: string) => lastTurnSaid(store.listItems(threadId), "\n");
  const workspace = (threadId: string) => store.getThread(threadId)!.workspace!;
  const pushed = (threadId: string) => {
    try {
      return git(bare, "rev-parse", `refs/heads/${workspace(threadId).branch}`);
    } catch {
      return undefined;
    }
  };
  const waitAsk = async (threadId: string, prefix?: string) => {
    const waiting = () =>
      store
        .listItems(threadId)
        .findLast(
          (i) =>
            i.kind === "permission" &&
            i.outcome === null &&
            (!prefix || i.title.startsWith(prefix)),
        );
    await expect.poll(waiting, SLOW).toBeTruthy();
    return waiting() as Extract<Item, { kind: "permission" }>;
  };
  const posts = (suffix: string) =>
    api.calls.filter((c) => c.method === "POST" && c.path === `/repos/moon/demo/${suffix}`);

  return {
    hub,
    store,
    bare,
    client,
    projectId,
    thread,
    say,
    lastReply,
    workspace,
    pushed,
    waitAsk,
    posts,
  };
}

describe("GitHub bridge tool exposure by mode", () => {
  it.each([
    ["open_issue", { thread: true, coordinator: true, readonly: false, discussion: false }],
    ["list_issues", { thread: true, coordinator: true, readonly: true, discussion: false }],
    ["open_pull_request", { thread: true, coordinator: false, readonly: false, discussion: false }],
  ] as const)("exposes %s only in allowed bridge modes", (toolName, expected) => {
    for (const [mode, allowed] of Object.entries(expected) as [
      Parameters<typeof toolsForBridgeMode>[0],
      boolean,
    ][]) {
      expect(
        toolsForBridgeMode(mode).some((t) => t.name === toolName),
        `${toolName}:${mode}`,
      ).toBe(allowed);
    }
  });
});

describe("issues opened by MoonAgentic's agents", () => {
  it("lists open issues, opens one with the app's GitHub sign-in, and deduplicates existing titles", async () => {
    const { thread, say, lastReply, posts } = await setup();
    const threadId = await thread({ title: "Veille du soir" });
    await say(threadId, "/issues");
    expect(JSON.parse(lastReply(threadId))).toEqual({
      repo: "moon/demo",
      open_issues: [
        { number: 3, title: "Le planner gèle", url: "https://github.com/moon/demo/issues/3" },
      ],
    });

    await say(threadId, "/issue Fuite du jeton dans le journal");
    expect(JSON.parse(lastReply(threadId))).toMatchObject({
      number: 12,
      issue: ISSUE,
      opened: true,
    });
    expect(posts("issues")).toHaveLength(1);
    expect(posts("issues")[0]).toMatchObject({
      auth: "Bearer gho_moon",
      body: {
        title: "Fuite du jeton dans le journal",
        body: "Trouvé par l'agent de démonstration.\n\n---\n_Ouverte par MoonAgentic depuis le fil « Veille du soir »._",
        labels: ["critique"],
      },
    });

    await say(threadId, "/issue le planner GÈLE");
    expect(JSON.parse(lastReply(threadId))).toMatchObject({ number: 3, opened: false });
    expect(posts("issues")).toHaveLength(1);
  });

  it("asks the user first outside full access", async () => {
    const { hub, client, thread, lastReply, waitAsk, posts } = await setup();
    const threadId = await thread({ permissionMode: "supervised", title: "Veille du soir" });
    await hub.handle(client, { type: "thread.send", threadId, text: "/issue Tests rouges" });
    const first = await waitAsk(threadId);
    expect(first.title).toBe("Ouvrir l'issue « Tests rouges » sur moon/demo");
    hub.respondToPermission(threadId, first.id, "reject");
    await hub.whenIdle(threadId);
    expect(lastReply(threadId)).toContain("refusé");
    expect(posts("issues")).toHaveLength(0);

    await hub.handle(client, { type: "thread.send", threadId, text: "/issue Tests rouges" });
    hub.respondToPermission(threadId, (await waitAsk(threadId)).id, "allow");
    await hub.whenIdle(threadId);
    expect(JSON.parse(lastReply(threadId))).toMatchObject({ issue: ISSUE, opened: true });
    expect(posts("issues")).toHaveLength(1);
  });

  it("says what is missing when not signed in or when the project has no GitHub remote", async () => {
    const out = await setup({ signedIn: false });
    const t1 = await out.thread();
    await out.say(t1, "/issue Tests rouges");
    expect(out.lastReply(t1)).toContain("Connexions › GitHub");

    const local = await setup({ remote: false });
    const t2 = await local.thread();
    await local.say(t2, "/issues");
    expect(local.lastReply(t2)).toContain("pas relié à un dépôt GitHub");
  });
});

describe("pull requests opened by the thread's own agent", () => {
  it("tells isolated threads how to open a PR once, and omits the hint without an own branch", async () => {
    const { hub, thread, lastReply, say } = await setup({ withBarePush: true });
    const own = await thread();
    expect(lastReply(own)).toBe(
      `${ARTIFACT_HINT}\n\n${PLAN_HINT}\n\n${PULL_REQUEST_HINT}\n\n${HIGHLIGHT_HINT}`,
    );
    await say(own, "/consignes");
    expect(lastReply(own)).toBe("Aucune consigne.");
    expect(lastReply(await thread({ isolated: false }))).toBe(
      `${ARTIFACT_HINT}\n\n${PLAN_HINT}\n\n${HIGHLIGHT_HINT}`,
    );
    expect(lastReply(await thread({ projectId: hub.discussionsProject(), isolated: false }))).toBe(
      `${ARTIFACT_HINT}\n\n${HIGHLIGHT_HINT}`,
    );
  });

  it("commits, pushes and opens a PR with MoonAgentic's GitHub sign-in, then pushes follow-up commits", async () => {
    const { hub, store, bare, thread, say, lastReply, workspace, pushed, posts } = await setup({
      withBarePush: true,
    });
    const threadId = await thread();
    const { path: tree, branch } = workspace(threadId);
    writeFileSync(path.join(tree, "README.md"), "# Demo\nune ligne de plus\n");
    writeFileSync(path.join(tree, "nouveau.txt"), "a\n");
    expect(pushed(threadId)).toBeUndefined();

    await say(threadId, "/pr Corrige le README");
    const said = JSON.parse(lastReply(threadId)) as Record<string, string>;
    expect(said).toMatchObject({ branch, pushed: true, pull_request: PULL });
    expect(said.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(pushed(threadId)).toBe(said.commit);
    expect(git(bare, "log", "-1", "--format=%s", branch)).toBe("Corrige le README");
    expect(git(bare, "show", "--format=", "--name-only", branch).split("\n").sort()).toEqual([
      "README.md",
      "nouveau.txt",
    ]);
    expect(git(tree, "status", "--porcelain")).toBe("");
    expect(posts("pulls")).toHaveLength(1);
    expect(posts("pulls")[0]).toMatchObject({
      auth: "Bearer gho_moon",
      body: {
        title: "Corrige le README",
        head: branch,
        base: "main",
        body: "Ouverte par l'agent de démonstration.",
      },
    });
    expect(store.getThread(threadId)?.workspace).toMatchObject({ prUrl: PULL, prOpened: true });
    expect(store.getThread(threadId)?.status).toBe("idle");

    writeFileSync(path.join(tree, "nouveau.txt"), "a\nb\n");
    await say(threadId, "/pr Ajoute une ligne");
    const again = JSON.parse(lastReply(threadId)) as Record<string, string>;
    expect(again).toMatchObject({ pushed: true, pull_request: PULL });
    expect(pushed(threadId)).toBe(again.commit);
    expect(git(bare, "log", "-1", "--format=%s", branch)).toBe("Ajoute une ligne");
    expect(posts("pulls")).toHaveLength(1);
    await expect(hub.ship(threadId, "x", false)).resolves.toMatchObject({ prOpened: false });
  });

  it("asks the user first outside full access, and cancels cleanly if stopped", async () => {
    const { hub, client, thread, lastReply, workspace, pushed, waitAsk, posts } = await setup({
      withBarePush: true,
    });
    const threadId = await thread({ permissionMode: "supervised" });
    const { path: tree, branch } = workspace(threadId);
    writeFileSync(path.join(tree, "nouveau.txt"), "a\n");

    await hub.handle(client, { type: "thread.send", threadId, text: "/pr Ajoute un fichier" });
    const first = await waitAsk(threadId, "Pousser la branche");
    expect(first.title).toBe(
      `Pousser la branche ${branch} et ouvrir la pull request « Ajoute un fichier »`,
    );
    expect(pushed(threadId)).toBeUndefined();
    hub.respondToPermission(threadId, first.id, "reject");
    await hub.whenIdle(threadId);
    expect(lastReply(threadId)).toContain("refusé");
    expect(pushed(threadId)).toBeUndefined();
    expect(git(tree, "status", "--porcelain")).toBe("?? nouveau.txt");
    expect(posts("pulls")).toHaveLength(0);

    await hub.handle(client, { type: "thread.send", threadId, text: "/pr Ajoute un fichier" });
    hub.respondToPermission(threadId, (await waitAsk(threadId, "Pousser la branche")).id, "allow");
    await hub.whenIdle(threadId);
    expect(JSON.parse(lastReply(threadId))).toMatchObject({ pushed: true, pull_request: PULL });
    expect(pushed(threadId)).toBe(git(tree, "rev-parse", "HEAD"));
    expect(posts("pulls")).toHaveLength(1);

    writeFileSync(path.join(tree, "nouveau.txt"), "a\nb\n");
    const before = pushed(threadId);
    await hub.handle(client, { type: "thread.send", threadId, text: "/pr Encore" });
    expect((await waitAsk(threadId, "Pousser la branche")).title).toBe(
      `Pousser la branche ${branch} sur sa pull request`,
    );
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);
    expect(pushed(threadId)).toBe(before);
  });

  it("reports GitHub PR refusal details and refuses threads without an own branch", async () => {
    const { thread, say, lastReply, workspace, pushed, store, bare, posts } = await setup({
      withBarePush: true,
      answer: (call) =>
        call.method === "GET"
          ? []
          : {
              status: 422,
              body: {
                message: "Validation Failed",
                errors: [{ message: "base main is protected" }],
              },
            },
    });
    const threadId = await thread();
    const { path: tree, branch } = workspace(threadId);
    writeFileSync(path.join(tree, "nouveau.txt"), "a\n");
    await say(threadId, "/pr Ajoute un fichier");
    const said = JSON.parse(lastReply(threadId)) as Record<string, string>;
    expect(pushed(threadId)).toBe(said.commit);
    expect(said.pull_request).toBeUndefined();
    expect(said.open_here).toBe(
      `https://github.com/moon/demo/compare/main...${encodeURIComponent(branch)}?expand=1`,
    );
    expect(said.next).toContain("GitHub a refusé d'ouvrir la pull request");
    expect(said.next).toContain("base main is protected");
    expect(store.getThread(threadId)?.workspace).toMatchObject({ prOpened: false });

    const direct = await thread({ isolated: false });
    await say(direct, "/pr Depuis le dossier du projet");
    expect(lastReply(direct)).toContain("sans branche à lui");
    const reviewer = await thread({ parentId: threadId });
    await say(reviewer, "/pr Ma relecture");
    expect(lastReply(reviewer)).toContain("tu n'as pas de pull request à ouvrir");
    expect(posts("pulls")).toHaveLength(1);
    expect(git(bare, "branch", "--list")).toContain(branch);
  });
});
