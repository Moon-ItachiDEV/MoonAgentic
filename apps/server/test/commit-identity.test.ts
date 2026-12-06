import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import { commitIdentity, WHO_SIGNS } from "../src/git.ts";
import { setGithubAccount } from "../src/github-account.ts";
import { Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { fakeGithubApi, signedInAccount } from "./fake-github-api.ts";
import { git, useCleanup } from "./helpers.ts";

vi.setConfig({ testTimeout: 60_000 });

const cleanup = useCleanup();
afterEach(() => vi.unstubAllEnvs());

const AS_TEST = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
const signedBy = (dir: string, ref = "HEAD") =>
  git(dir, "log", "-1", "--format=%an <%ae> | %cn <%ce>", ref);
const MOON = "Moon Itachi <280071101+moon-itachi@users.noreply.github.com>";

let root: string;
let globalConfig: string;
beforeEach(() => {
  root = cleanup.dir("moonagentic-identity-");
  globalConfig = path.join(root, "gitconfig");
  writeFileSync(globalConfig, "");
  vi.stubEnv("GIT_CONFIG_GLOBAL", globalConfig);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  for (const name of [
    "GIT_AUTHOR_NAME",
    "GIT_AUTHOR_EMAIL",
    "GIT_COMMITTER_NAME",
    "GIT_COMMITTER_EMAIL",
    "EMAIL",
  ]) {
    vi.stubEnv(name, undefined);
  }
});

function repository(name = "repo") {
  const repo = path.join(root, name);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "config", "user.useConfigOnly", "true");
  writeFileSync(path.join(repo, "README.md"), "# Demo\n");
  git(repo, "add", "-A");
  git(repo, ...AS_TEST, "commit", "-q", "-m", "init");
  return repo;
}

async function signedIn(user: Record<string, unknown> = {}) {
  const api = await fakeGithubApi((call) =>
    call.path === "/user"
      ? { login: "moon-itachi", id: 280071101, name: "Moon Itachi", ...user }
      : { status: 404, body: { message: "Not Found" } },
  );
  cleanup.add(api.close);
  return { api, account: signedInAccount(api.url) };
}

describe("commitIdentity and « Commit et PR » without git identity", () => {
  it("falls back to GitHub profile/login when missing, fills partial git config, and skips GitHub when complete", async () => {
    const repo = repository();
    writeFileSync(path.join(repo, "a.txt"), "a\n");
    git(repo, "add", "-A");
    expect(() => git(repo, "commit", "-q", "-m", "x")).toThrow(/auto-detection is disabled/);

    const full = await signedIn();
    expect(await commitIdentity(repo, full.account)).toEqual({
      GIT_AUTHOR_NAME: "Moon Itachi",
      GIT_AUTHOR_EMAIL: "280071101+moon-itachi@users.noreply.github.com",
      GIT_COMMITTER_NAME: "Moon Itachi",
      GIT_COMMITTER_EMAIL: "280071101+moon-itachi@users.noreply.github.com",
    });
    expect(full.api.calls.map((c) => c.path)).toEqual(["/user"]);
    expect(await commitIdentity(repo, undefined)).toEqual({});
    expect(await commitIdentity(repo, signedInAccount(full.api.url, ""))).toEqual({});

    const noName = await signedIn({ name: null });
    expect(await commitIdentity(repo, noName.account)).toMatchObject({
      GIT_AUTHOR_NAME: "moon-itachi",
      GIT_AUTHOR_EMAIL: "280071101+moon-itachi@users.noreply.github.com",
    });

    git(repo, "config", "user.name", "Alex");
    expect(await commitIdentity(repo, noName.account)).toEqual({
      GIT_AUTHOR_NAME: "Alex",
      GIT_AUTHOR_EMAIL: "280071101+moon-itachi@users.noreply.github.com",
      GIT_COMMITTER_NAME: "Alex",
      GIT_COMMITTER_EMAIL: "280071101+moon-itachi@users.noreply.github.com",
    });

    git(repo, "config", "user.email", "alex@example.com");
    const unused = await signedIn();
    expect(await commitIdentity(repo, unused.account)).toEqual({});
    expect(unused.api.calls).toEqual([]);
  });

  it("refuses ship without sign-in, then commits, pushes, and syncs as GitHub without mutating git config", async () => {
    const repo = repository();
    const bare = path.join(root, "remote.git");
    git(root, "init", "-q", "--bare", "-b", "main", bare);
    git(repo, "remote", "add", "origin", bare);
    const store = new Store(":memory:");
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(root, "worktrees"),
      prWatchMs: 0,
      homeDir: root,
    });
    cleanup.first(async () => {
      setGithubAccount(undefined);
      await hub.close();
      store.close();
    });
    const threadId = hub.createThread({
      projectId: hub.createProject("demo", repo),
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Retouche de la feuille GitHub",
    });
    await hub.whenIdle(threadId);
    const { path: tree, branch } = store.getThread(threadId)!.workspace!;

    writeFileSync(path.join(tree, "a.txt"), "a\n");
    writeFileSync(path.join(tree, "b.txt"), "b\n");
    await expect(hub.ship(threadId, "Retouche", true)).rejects.toThrow(WHO_SIGNS);
    await expect(hub.ship(threadId, "Retouche", false, ["a.txt"])).rejects.toThrow(WHO_SIGNS);
    expect(() => git(bare, "rev-parse", branch)).toThrow();

    setGithubAccount((await signedIn()).account);
    const all = await hub.ship(threadId, "Retouche de la feuille GitHub", true);
    expect(all.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(signedBy(tree)).toBe(`${MOON} | ${MOON}`);
    expect(git(bare, "rev-parse", branch)).toBe(all.commit);

    writeFileSync(path.join(tree, "a.txt"), "a\na\n");
    const some = await hub.ship(threadId, "Seulement a", false, ["a.txt"]);
    expect(signedBy(bare, branch)).toBe(`${MOON} | ${MOON}`);
    expect(git(bare, "rev-parse", branch)).toBe(some.commit);

    writeFileSync(path.join(repo, "main.txt"), "main\n");
    git(repo, "add", "-A");
    git(repo, ...AS_TEST, "commit", "-q", "-m", "main avance");
    writeFileSync(path.join(tree, "b.txt"), "b\nb\n");
    await hub.syncWithBase(threadId);
    expect(git(tree, "log", "-1", "--format=%s")).toBe("Fusion de main");
    expect(signedBy(tree)).toBe(`${MOON} | ${MOON}`);
    expect(readFileSync(path.join(tree, "b.txt"), "utf8")).toBe("b\nb\n");
    expect(readFileSync(globalConfig, "utf8")).toBe("");
    expect(git(repo, "config", "--get-regexp", "^user\\.")).toBe("user.useconfigonly true");
  });
});
