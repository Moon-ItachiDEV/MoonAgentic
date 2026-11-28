import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Item } from "@moonagentic/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import { toolsForBridgeMode } from "../src/coordinator-tools.ts";
import { setGithubAccount } from "../src/github-account.ts";
import { createHttpServer } from "../src/http.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { fakeGithubApi, signedInAccount } from "./fake-github-api.ts";
import { removeTempDir } from "./temp-dir.ts";

vi.setConfig({ testTimeout: 60_000 });

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const SLOW = { timeout: 30_000, interval: 50 };
const ISSUE = "https://github.com/moon/demo/issues/12";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim();

/** A project whose remote is GitHub's, and a stand-in GitHub that MoonAgentic is signed in to. */
async function setup(options: { signedIn?: boolean; remote?: boolean } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-agent-issue-"));
  const repo = path.join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "commit.gpgsign", "false");
  writeFileSync(path.join(repo, "README.md"), "# Demo\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  if (options.remote !== false)
    git(repo, "remote", "add", "origin", "https://github.com/moon/demo.git");

  const open = [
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
  const api = await fakeGithubApi((call) =>
    call.method === "GET" && call.path.startsWith("/repos/moon/demo/issues?")
      ? open
      : call.method === "POST" && call.path === "/repos/moon/demo/issues"
        ? { number: 12, title: call.body?.title, html_url: ISSUE, labels: call.body?.labels }
        : { status: 404, body: { message: "Not Found" } },
  );
  if (options.signedIn !== false) setGithubAccount(signedInAccount(api.url, "gho_moon"));

  const store = new Store(path.join(root, "state.sqlite"));
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
    pullRequests: () => ({ find: async () => undefined, merge: async () => undefined }),
    homeDir: root,
  });
  const server = createHttpServer({ hub, token: "app-token" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    setGithubAccount(undefined);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await hub.close();
    store.close();
    await api.close();
    removeTempDir(root);
  });
  const projectId = hub.createProject("demo", repo);
  const client: Client = { send: () => undefined };
  const thread = async (over: Partial<Parameters<Hub["createThread"]>[0]> = {}) => {
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "/consignes",
      title: "Veille du soir",
      ...over,
    });
    await hub.whenIdle(threadId);
    return threadId;
  };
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
  const created = () =>
    api.calls.filter((c) => c.method === "POST" && c.path === "/repos/moon/demo/issues");
  return { hub, store, client, thread, say, lastReply, created };
}

describe("issues opened by MoonAgentic's agents", () => {
  it("are offered to threads that work and to the coordinator; reading them to every thread", () => {
    const has = (mode: Parameters<typeof toolsForBridgeMode>[0], name: string) =>
      toolsForBridgeMode(mode).some((t) => t.name === name);
    expect(has("thread", "open_issue")).toBe(true);
    expect(has("coordinator", "open_issue")).toBe(true);
    expect(has("readonly", "open_issue")).toBe(false);
    expect(has("discussion", "open_issue")).toBe(false);
    expect(has("readonly", "list_issues")).toBe(true);
    expect(has("discussion", "list_issues")).toBe(false);
  });

  it("lists the open issues and opens one with the app's GitHub sign-in", async () => {
    const { thread, say, lastReply, created } = await setup();
    const threadId = await thread();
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
    expect(created()).toHaveLength(1);
    expect(created()[0]).toMatchObject({
      auth: "Bearer gho_moon",
      body: {
        title: "Fuite du jeton dans le journal",
        body: "Trouvé par l'agent de démonstration.\n\n---\n_Ouverte par MoonAgentic depuis le fil « Veille du soir »._",
        labels: ["critique"],
      },
    });

    // The same problem found again the next day: the open issue comes back, none is added.
    await say(threadId, "/issue le planner GÈLE");
    expect(JSON.parse(lastReply(threadId))).toMatchObject({ number: 3, opened: false });
    expect(created()).toHaveLength(1);
  });

  it("asks the user first outside full access", async () => {
    const { hub, store, client, thread, lastReply, created } = await setup();
    const threadId = await thread({ permissionMode: "supervised" });
    const ask = async () => {
      const waiting = () =>
        store.listItems(threadId).findLast((i) => i.kind === "permission" && i.outcome === null);
      await expect.poll(waiting, SLOW).toBeTruthy();
      return waiting() as Extract<Item, { kind: "permission" }>;
    };
    await hub.handle(client, { type: "thread.send", threadId, text: "/issue Tests rouges" });
    const first = await ask();
    expect(first.title).toBe("Ouvrir l'issue « Tests rouges » sur moon/demo");
    hub.respondToPermission(threadId, first.id, "reject");
    await hub.whenIdle(threadId);
    expect(lastReply(threadId)).toContain("refusé");
    expect(created()).toHaveLength(0);

    await hub.handle(client, { type: "thread.send", threadId, text: "/issue Tests rouges" });
    hub.respondToPermission(threadId, (await ask()).id, "allow");
    await hub.whenIdle(threadId);
    expect(JSON.parse(lastReply(threadId))).toMatchObject({ issue: ISSUE, opened: true });
    expect(created()).toHaveLength(1);
  });

  it("says what is missing when the app is not signed in, or the project is not on GitHub", async () => {
    const out = await setup({ signedIn: false });
    const threadId = await out.thread();
    await out.say(threadId, "/issue Tests rouges");
    expect(out.lastReply(threadId)).toContain("Connexions › GitHub");

    const local = await setup({ remote: false });
    const other = await local.thread();
    await local.say(other, "/issues");
    expect(local.lastReply(other)).toContain("pas relié à un dépôt GitHub");
  });
});
