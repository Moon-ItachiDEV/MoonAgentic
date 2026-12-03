import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Item, ServerMessage } from "@moonagentic/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import {
  branchName,
  branchNameFree,
  ensureWorktree,
  githubRepo,
  isGitRepo,
  isGitRepoAsync,
  matchesCheckpoint,
  parseDiff,
  prTitle,
  removeWorktree,
  restoreCheckpoint,
  reviewChanges,
  saveCheckpoint,
} from "../src/git.ts";
import { Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { canLink } from "./can-link.ts";
import { removeTempDir } from "./temp-dir.ts";

// Each test here runs git a dozen times and an agent's turn or two. On a Windows runner shared
// with another test file, one of them took 15.6 s (CI, 2026-11-27): the usual 15 s is too short.
vi.setConfig({ testTimeout: 40_000 });

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** Everything the agent said in the thread's last turn. */
const lastTurnSaid = (items: Item[]) =>
  items
    .slice(items.findLastIndex((i) => i.kind === "user"))
    .flatMap((i) => (i.kind === "agent" ? [i.text] : []))
    .join(" ");

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim();

/** A repository with one commit on main, pushed to a local bare remote. */
function repository() {
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-git-"));
  const repo = path.join(root, "repo");
  const remote = path.join(root, "remote.git");
  mkdirSync(repo);
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "commit.gpgsign", "false");
  writeFileSync(path.join(repo, "README.md"), "# Demo\nune ligne\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "-u", "origin", "main");
  const store = new Store(path.join(root, "state.sqlite"));
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
  });
  cleanups.push(async () => {
    await hub.close();
    store.close();
    // A test cut by its time limit may leave a git still holding a file (EPERM on Windows).
    removeTempDir(root);
  });
  return { root, repo, remote, store, hub, projectId: hub.createProject("demo", repo) };
}

describe("thread workspaces", () => {
  it("gives a thread its own branch, reviews its changes, then commits and pushes them", async () => {
    const { repo, remote, store, hub, projectId } = repository();
    // A diff tool from the user's own config must not replace the unified diff.
    git(repo, "config", "diff.external", "echo external");
    expect(hub.snapshot().projects[0]?.git).toBe(true);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Corrige le README",
    });
    await hub.whenIdle(threadId);

    const workspace = store.getThread(threadId)?.workspace;
    expect(workspace?.branch).toMatch(/^moon\/corrige-le-readme-/);
    expect(workspace?.baseBranch).toBe("main");
    expect(git(workspace!.path, "branch", "--show-current")).toBe(workspace?.branch);

    // What an agent would do in its worktree, while the project folder stays untouched.
    writeFileSync(path.join(workspace!.path, "README.md"), "# Demo\nune autre ligne\n");
    writeFileSync(path.join(workspace!.path, "nouveau.txt"), "a\nb\n");
    expect((await hub.review(threadId)).files).toMatchObject([
      { path: "README.md", status: "modified", added: 1, removed: 1 },
      {
        path: "nouveau.txt",
        status: "added",
        added: 2,
        removed: 0,
        patch: "@@ -0,0 +1,2 @@\n+a\n+b",
      },
    ]);
    expect(git(repo, "status", "--porcelain")).toBe("");
    // Reviewing a new file stores nothing in git: only a commit does.
    const blob = git(workspace!.path, "hash-object", "nouveau.txt");
    expect(() => git(workspace!.path, "cat-file", "-e", blob)).toThrow();

    const shipped = await hub.ship(threadId, "Corrige le README", true);
    expect(shipped.commit).toMatch(/^[0-9a-f]{40}$/);
    // A remote that is not on GitHub gets the push but no pull request link.
    expect(shipped).toMatchObject({ prOpened: false });
    expect(shipped.url).toBeUndefined();
    expect(git(remote, "log", "-1", "--format=%s", workspace!.branch)).toBe("Corrige le README");
  });

  it("ships one branch at a time, never during a turn, and only from the thread's branch", async () => {
    const { hub, store, projectId } = repository();
    let asked = () => {};
    const waiting = new Promise<void>((resolve) => (asked = resolve));
    const client = {
      messages: [] as ServerMessage[],
      send(m: ServerMessage) {
        this.messages.push(m);
        if (m.type === "thread" && m.thread.status === "waiting") asked();
      },
    };
    hub.connect(client);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      isolated: true,
      text: "Un",
    });
    // The demo agent waits for this answer, so its turn is still running.
    await waiting;
    await expect(hub.ship(threadId, "x", false)).rejects.toThrow("Attends la fin");
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);

    const workspace = store.getThread(threadId)!.workspace!;
    writeFileSync(path.join(workspace.path, "a.txt"), "a\n");
    const first = hub.ship(threadId, "Ajoute a", false);
    expect(() => hub.send(threadId, "Deux")).toThrow("envoi de la branche");
    await expect(hub.ship(threadId, "x", false)).rejects.toThrow("envoi de la branche");
    await first;

    git(workspace.path, "checkout", "-q", "-b", "autre");
    await expect(hub.ship(threadId, "x", false)).rejects.toThrow("plus sur la branche");

    // A review that cannot be read still answers the panel waiting for it. Windows keeps
    // a folder that a live process works in, so the agent stops first.
    await hub.close();
    rmSync(workspace.path, { recursive: true, force: true });
    await hub.handle(client, { type: "workspace.review", threadId });
    expect(client.messages.at(-1)).toMatchObject({
      type: "review",
      files: [],
      error: expect.any(String),
    });
  });

  it("goes back to the files before a message, and the agent starts over from what is left", async () => {
    const { hub, store, projectId } = repository();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const before = hub.attachments.add(png, "avant.png");
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Un",
      attachments: [before.id],
    });
    await hub.whenIdle(threadId);
    const dir = store.getThread(threadId)!.workspace!.path;
    writeFileSync(path.join(dir, "README.md"), "# Demo\npremier tour\n");
    writeFileSync(path.join(dir, ".gitignore"), "cache/\n");
    mkdirSync(path.join(dir, "cache"));
    writeFileSync(path.join(dir, "cache", "garde.txt"), "ignoré\n");
    const after = hub.attachments.add(png, "après.png");
    hub.send(threadId, "Deux", undefined, undefined, undefined, undefined, [after.id]);
    await hub.whenIdle(threadId);
    expect(hub.attachments.find(threadId, after.id)).toBeDefined();
    const second = store.listItems(threadId).filter((i) => i.kind === "user")[1]!;
    expect(second).toMatchObject({
      text: "Deux",
      checkpoint: expect.stringMatching(/^[0-9a-f]{40}$/),
    });

    // What the second turn did, which going back must undo.
    writeFileSync(path.join(dir, "README.md"), "# Demo\nsecond tour\n");
    mkdirSync(path.join(dir, "src", "neuf"), { recursive: true });
    writeFileSync(path.join(dir, "src", "neuf", "a.ts"), "export {};\n");
    // Without its rule, the ignored file would pass for one the turn made.
    rmSync(path.join(dir, ".gitignore"));
    // Handed to another agent since: going back goes back to the agent of that time too.
    await hub.switchAgent(threadId, "demo-2");
    await hub.restore(threadId, second.id);
    // The image of the message taken out goes with it; an earlier message keeps its own.
    expect(hub.attachments.find(threadId, after.id)).toBeUndefined();
    expect(hub.attachments.find(threadId, before.id)).toBeDefined();
    expect(store.getThread(threadId)?.agentId).toBe("demo");
    expect(store.listItems(threadId).some((i) => i.kind === "handoff")).toBe(false);

    // Git writes restored files with the line endings its config asks for (CRLF on Windows).
    expect(readFileSync(path.join(dir, "README.md"), "utf8").replaceAll("\r\n", "\n")).toBe(
      "# Demo\npremier tour\n",
    );
    expect(existsSync(path.join(dir, ".gitignore"))).toBe(true);
    expect(existsSync(path.join(dir, "src"))).toBe(false);
    expect(readFileSync(path.join(dir, "cache", "garde.txt"), "utf8")).toBe("ignoré\n");
    expect(
      store
        .listItems(threadId)
        .filter((i) => i.kind === "user")
        .map((i) => i.text),
    ).toEqual(["Un"]);
    expect(store.getSessionId(threadId)).toBeNull();
    expect(git(dir, "for-each-ref", "--format=%(refname)", "refs/moonagentic")).not.toContain(
      second.id.replace("user:", ""),
    );

    hub.send(threadId, "Trois");
    await hub.whenIdle(threadId);
    expect(lastTurnSaid(store.listItems(threadId))).toContain(
      "J'ai reçu l'historique, qui commence par « Un [image jointe : ",
    );
  });

  it("goes back to before a message a screen sent, named by its id", async () => {
    const { hub, store, projectId } = repository();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Un",
    });
    await hub.whenIdle(threadId);
    const dir = store.getThread(threadId)!.workspace!.path;
    writeFileSync(path.join(dir, "README.md"), "# Demo\npremier tour\n");
    // As the page sends every message: with an id, kept to send again until the server answers.
    const phone = { send: () => undefined, deviceId: "2f1c9a4e-8d3b-4c6a-9f0e-1a2b3c4d5e6f" };
    await hub.handle(phone, { type: "thread.send", threadId, text: "Deux", sendId: "m1_x-Y" });
    await hub.whenIdle(threadId);
    const second = store.listItems(threadId).filter((i) => i.kind === "user")[1]!;
    expect(second).toMatchObject({
      text: "Deux",
      checkpoint: expect.stringMatching(/^[0-9a-f]{40}$/),
    });
    writeFileSync(path.join(dir, "README.md"), "# Demo\nsecond tour\n");
    await hub.restore(threadId, second.id);
    expect(readFileSync(path.join(dir, "README.md"), "utf8").replaceAll("\r\n", "\n")).toBe(
      "# Demo\npremier tour\n",
    );
  });

  it("leaves nothing of a turn behind: neither files its own ignore rules hid, nor staged ones", async () => {
    const { repo } = repository();
    const tree = await saveCheckpoint(repo, "refs/moonagentic/test/1");
    writeFileSync(path.join(repo, ".gitignore"), "gen.txt\n");
    writeFileSync(path.join(repo, "gen.txt"), "produit\n");
    writeFileSync(path.join(repo, "indexe.txt"), "ajouté\n");
    git(repo, "add", "indexe.txt");
    writeFileSync(path.join(repo, "README.md"), "# Demo\nchangé puis indexé\n");
    git(repo, "add", "README.md");

    await restoreCheckpoint(repo, tree);
    expect(git(repo, "status", "--porcelain", "--ignored")).toBe("");
    expect(existsSync(path.join(repo, "gen.txt"))).toBe(false);

    // The same for a file removed with git itself.
    git(repo, "rm", "-q", "README.md");
    await restoreCheckpoint(repo, tree);
    expect(git(repo, "status", "--porcelain", "--ignored")).toBe("");
    expect(existsSync(path.join(repo, "README.md"))).toBe(true);
  });

  it("works in the project folder when asked, or when the folder is not in git", async () => {
    const { root, hub, store, projectId } = repository();
    const direct = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    const plain = path.join(root, "plain");
    mkdirSync(plain);
    const plainProject = hub.createProject("plain", plain);
    const notGit = hub.createThread({
      projectId: plainProject,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Deux",
    });
    await hub.whenIdle(direct);
    await hub.whenIdle(notGit);

    expect(store.getThread(direct)?.workspace).toBeUndefined();
    expect(store.getThread(notGit)?.workspace).toBeUndefined();
    // A repository without a commit has nothing for a branch to start from.
    const empty = path.join(root, "empty");
    mkdirSync(empty);
    git(empty, "init", "-q");
    hub.createProject("empty", empty);
    expect(hub.snapshot().projects.find((p) => p.name === "empty")?.git).toBeUndefined();
    await expect(hub.ship(direct, "x", false)).rejects.toThrow("sans branche");
    // Nor a way back to an earlier message.
    const first = store.listItems(direct)[0]!;
    await expect(hub.restore(direct, first.id)).rejects.toThrow("pas de point de retour");
    expect(existsSync(path.join(root, "worktrees"))).toBe(false);
  });
});

describe("choosing what to ship", () => {
  it("commits only the files picked in the review, renames and deletions included", async () => {
    const { remote, store, hub, projectId } = repository();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Range les fichiers",
    });
    await hub.whenIdle(threadId);
    const dir = store.getThread(threadId)!.workspace!.path;
    writeFileSync(path.join(dir, "a.txt"), "a\n");
    writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
    writeFileSync(path.join(dir, "brouillon.txt"), "x\n");
    git(dir, "add", "brouillon.txt");
    renameSync(path.join(dir, "README.md"), path.join(dir, "LISEZMOI.md"));

    const { files } = await hub.review(threadId);
    const renamed = files.find((f) => f.status === "renamed");
    expect(renamed).toMatchObject({ path: "LISEZMOI.md", from: "README.md" });
    await hub.ship(threadId, "Range", false, ["a.txt", "LISEZMOI.md", "README.md"]);

    const branch = store.getThread(threadId)!.workspace!.branch;
    const shipped = git(remote, "ls-tree", "-r", "--name-only", branch).split("\n");
    expect(shipped.sort()).toEqual(["LISEZMOI.md", "a.txt"]);
    // What was left out stays in the folder, as it was.
    expect(git(dir, "status", "--porcelain").split("\n").sort()).toEqual([
      "?? .env",
      "A  brouillon.txt",
    ]);
    await expect(hub.ship(threadId, "x", false, ["inconnu.txt"])).rejects.toThrow(
      "Aucun des fichiers",
    );
  });

  it.skipIf(!canLink)(
    "keeps a file replaced by a symbolic link in step with the files after it",
    async () => {
      const { store, hub, projectId, repo } = repository();
      writeFileSync(path.join(repo, "z.txt"), "z\n");
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", "z");
      const threadId = hub.createThread({
        projectId,
        agentId: "demo",
        permissionMode: "full",
        isolated: true,
        text: "Lien",
      });
      await hub.whenIdle(threadId);
      const dir = store.getThread(threadId)!.workspace!.path;
      unlinkSync(path.join(dir, "README.md"));
      symlinkSync("z.txt", path.join(dir, "README.md"));
      writeFileSync(path.join(dir, "z.txt"), "z\nzz\n");
      const { files } = await hub.review(threadId);
      expect(files.map((f) => [f.path, f.status])).toEqual([
        ["README.md", "modified"],
        ["z.txt", "modified"],
      ]);
      expect(files[1]?.patch).toContain("+zz");
    },
  );
});

describe("git helpers", () => {
  it("makes and removes worktrees of one repository one at a time, all of them kept", async () => {
    const { root, repo } = repository();
    const base = git(repo, "rev-parse", "HEAD");
    const dirs = [0, 1, 2, 3].map((i) => path.join(root, "worktrees", `w${i}`));
    await Promise.all(dirs.map((dir, i) => ensureWorktree(repo, dir, `piece-${i}`, base)));
    for (const dir of dirs) expect(existsSync(path.join(dir, "README.md"))).toBe(true);
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(5);
    // A removal running beside new worktrees takes none of them with it.
    const more = [4, 5].map((i) => path.join(root, "worktrees", `w${i}`));
    await Promise.all([
      removeWorktree(repo, dirs[0]!),
      ...more.map((dir, i) => ensureWorktree(repo, dir, `piece-${i + 4}`, base)),
    ]);
    expect(existsSync(dirs[0]!)).toBe(false);
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(6);
  });

  it("leaves a worktree it already made as it is, merge under way included", async () => {
    // On Windows the temp folder is often given by its short name (RUNNER~1), and git by
    // the long one: the worktree must still be recognised, not made again from scratch.
    const { root, repo } = repository();
    const base = git(repo, "rev-parse", "HEAD");
    const dir = path.join(root, "worktrees", "kept");
    await ensureWorktree(repo, dir, "kept", base);
    writeFileSync(path.join(dir, "brouillon.txt"), "pas encore commité\n");
    // A merge under way, as git leaves it (newer git refuses update-ref on MERGE_HEAD).
    writeFileSync(
      path.resolve(dir, git(dir, "rev-parse", "--git-path", "MERGE_HEAD")),
      `${base}\n`,
    );
    await ensureWorktree(repo, dir, "kept", base);
    expect(existsSync(path.join(dir, "brouillon.txt"))).toBe(true);
    expect(git(dir, "rev-parse", "MERGE_HEAD")).toBe(base);
  });

  it("reads GitHub remotes in their https and ssh forms only", () => {
    for (const url of [
      "https://github.com/moon/app.git",
      "https://github.com/moon/app",
      "https://x-access-token:abc@github.com/moon/app.git",
      "git@github.com:moon/app.git",
      "ssh://git@github.com/moon/app.git",
    ])
      expect(githubRepo(url)).toBe("moon/app");
    expect(githubRepo("https://gitlab.com/moon/app.git")).toBeUndefined();
    expect(githubRepo("/tmp/remote.git")).toBeUndefined();
    for (const bad of [
      "https://github.com/-evil/app.git",
      "https://github.com/moon/..",
      "https://github.com/moon/.",
      "https://github.com/moon/...git",
      "https://github.com/moon/app?x=1",
      "https://github.com/a b/c d",
    ])
      expect(githubRepo(bad)).toBeUndefined();
  });

  it("makes a one-line pull request title GitHub takes, from a long task over several lines", () => {
    expect(prTitle("Corrige  le bug\n\net ajoute un test")).toBe(
      "Corrige le bug et ajoute un test",
    );
    const long = prTitle("mot ".repeat(100));
    expect(long).toHaveLength(100);
    expect(long.endsWith("…")).toBe(true);
  });

  it("names branches after the thread, readable and safe for git", () => {
    expect(branchName("Corrige l'écran « Réglages » !", "abcdef123")).toBe(
      "moon/corrige-l-ecran-reglages-abcdef",
    );
    expect(branchName("???", "abcdef123")).toBe("moon/abcdef");
    expect(branchName("Corrige", "abcdef123", 6, "moonagentic")).toBe("moonagentic/corrige-abcdef");
  });

  it("tells which branch names git can make beside the repository's own", () => {
    const taken = new Set(["main", "moon", "feature/login", "Moon-Old".toLowerCase()]);
    expect(branchNameFree(taken, "moon/corrige-abcdef")).toBe(false);
    expect(branchNameFree(taken, "feature")).toBe(false);
    expect(branchNameFree(taken, "MAIN")).toBe(false);
    expect(branchNameFree(taken, "moon-old")).toBe(false);
    expect(branchNameFree(taken, "moonagentic/corrige-abcdef")).toBe(true);
    expect(branchNameFree(taken, "feature-2/login")).toBe(true);
  });

  it("pairs renames and binary files with their counts", () => {
    const numstat = "1\t1\t\0old.txt\0new.txt\0-\t-\timg.png\0";
    const patch = [
      "diff --git a/old.txt b/new.txt",
      "similarity index 80%",
      "rename from old.txt",
      "rename to new.txt",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "diff --git a/img.png b/img.png",
      "new file mode 100644",
      "Binary files /dev/null and b/img.png differ",
      "",
    ].join("\n");
    expect(parseDiff(numstat, patch)).toEqual([
      {
        path: "new.txt",
        from: "old.txt",
        status: "renamed",
        added: 1,
        removed: 1,
        patch: "@@ -1 +1 @@\n-a\n+b",
      },
      { path: "img.png", status: "added", added: null, removed: null, patch: "" },
    ]);
  });
});

describe("archiving, deleting and recovering thread workspaces", () => {
  const isolatedThread = async (hub: Hub, projectId: string, text = "Un") => {
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text,
    });
    await hub.whenIdle(threadId);
    return threadId;
  };

  it("removes on start the worktrees no thread holds, and keeps those that one does", async () => {
    const { root, hub, store, repo, projectId } = repository();
    const threadId = await isolatedThread(hub, projectId);
    const held = store.getThread(threadId)!.workspace!.path;
    // A review cut short by a stop leaves a folder no thread ever recorded.
    const orphan = path.join(root, "worktrees", "0rphan00");
    git(repo, "worktree", "add", "-q", "-b", "revue-coupee", orphan);
    const longAgo = new Date(Date.now() - 3 * 60 * 60_000);
    for (const dir of [orphan, held]) utimesSync(dir, longAgo, longAgo);
    await hub.close();

    const again = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(root, "worktrees"),
    });
    cleanups.unshift(() => again.close());
    await vi.waitFor(() => expect(existsSync(orphan)).toBe(false), { timeout: 20_000 });
    expect(existsSync(held)).toBe(true);
    // When git could not remove it, the folder goes first and git forgets it a moment after.
    await vi.waitFor(() => expect(git(repo, "worktree", "list")).not.toContain("0rphan00"), {
      timeout: 10_000,
    });
  }, 40_000);

  it("archives a thread with its uncommitted files, and brings them back", async () => {
    const { hub, store, repo, projectId } = repository();
    const threadId = await isolatedThread(hub, projectId);
    const { path: dir, branch } = store.getThread(threadId)!.workspace!;
    writeFileSync(path.join(dir, "brouillon.txt"), "pas encore commité\n");

    await hub.setArchived(threadId, true);
    expect(store.getThread(threadId)).toMatchObject({ archived: true, status: "idle" });
    expect(existsSync(dir)).toBe(false);
    // The branch stays, with nothing of the thread lost.
    expect(git(repo, "branch", "--list", branch)).toContain(branch);
    expect(() => hub.send(threadId, "Deux")).toThrow("résolu");

    await hub.setArchived(threadId, false);
    expect(store.getThread(threadId)?.archived).toBeUndefined();
    // Git writes files back with the line endings its config asks for (CRLF on Windows).
    expect(readFileSync(path.join(dir, "brouillon.txt"), "utf8").replaceAll("\r\n", "\n")).toBe(
      "pas encore commité\n",
    );
    expect(store.getThread(threadId)?.workspace?.archivedTree).toBeUndefined();
    hub.send(threadId, "Deux");
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)?.status).toBe("idle");
  });

  it("deletes a thread and its worktree, and keeps its branch", async () => {
    const { hub, store, repo, projectId } = repository();
    const threadId = await isolatedThread(hub, projectId);
    hub.send(threadId, "Deux");
    await hub.whenIdle(threadId);
    const { path: dir, branch } = store.getThread(threadId)!.workspace!;
    expect(git(repo, "for-each-ref", "refs/moonagentic")).not.toBe("");

    await hub.deleteThread(threadId);
    expect(store.getThread(threadId)).toBeUndefined();
    expect(store.listItems(threadId)).toEqual([]);
    expect(existsSync(dir)).toBe(false);
    expect(git(repo, "for-each-ref", "refs/moonagentic")).toBe("");
    expect(git(repo, "worktree", "list")).not.toContain(dir);
    expect(git(repo, "branch", "--list", branch)).toContain(branch);
  });

  it("removes a project with its threads, and leaves its folder alone", async () => {
    const { hub, store, repo, projectId } = repository();
    const threadId = await isolatedThread(hub, projectId);
    await hub.removeProject(projectId);
    expect(store.getProject(projectId)).toBeUndefined();
    expect(store.getThread(threadId)).toBeUndefined();
    expect(readFileSync(path.join(repo, "README.md"), "utf8")).toContain("# Demo");
    expect(hub.snapshot().projects).toEqual([]);
  });

  it("works in the project's folder inside the worktree when the project is a subfolder", async () => {
    const { hub, store, repo } = repository();
    mkdirSync(path.join(repo, "apps", "web"), { recursive: true });
    writeFileSync(path.join(repo, "apps", "web", "page.ts"), "export {};\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "web");
    const projectId = hub.createProject("web", path.join(repo, "apps", "web"));
    const threadId = await isolatedThread(hub, projectId);
    const workspace = store.getThread(threadId)!.workspace!;
    expect(workspace.subdir).toBe("apps/web");
    // The thread's files are those of its folder, as the agent sees them.
    const client = { send: (m: ServerMessage) => replies.push(m) };
    const replies: ServerMessage[] = [];
    await hub.handle(client, {
      type: "files.search",
      requestId: "f1",
      projectId,
      threadId,
      query: "page",
    });
    expect(replies.at(-1)).toMatchObject({ type: "files", files: ["page.ts"] });
  });

  it("finishes a worktree that a stop left unrecorded, or that went missing", async () => {
    const { hub, store, repo, root, projectId } = repository();
    const threadId = await isolatedThread(hub, projectId);
    const workspace = store.getThread(threadId)!.workspace!;
    writeFileSync(path.join(workspace.path, "commité.txt"), "garde\n");
    git(workspace.path, "add", "-A");
    git(workspace.path, "commit", "-q", "-m", "travail");

    // Made by git, never recorded: as if the server stopped right after creating it.
    const { base: _base, ...unrecorded } = workspace;
    store.updateThread(threadId, { workspace: unrecorded });
    // And its folder deleted by hand since, once the agent no longer holds it (Windows).
    await hub.close();
    rmSync(workspace.path, { recursive: true, force: true });
    const restarted = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(root, "worktrees"),
    });
    cleanups.unshift(() => restarted.close());

    restarted.send(threadId, "Deux");
    await restarted.whenIdle(threadId);
    const recovered = store.getThread(threadId)!.workspace!;
    expect(recovered.base).toBe(git(repo, "rev-parse", "main"));
    expect(
      readFileSync(path.join(recovered.path, "commité.txt"), "utf8").replaceAll("\r\n", "\n"),
    ).toBe("garde\n");
    expect((await restarted.review(threadId)).files.map((f) => f.path)).toEqual(["commité.txt"]);
  });

  it("finishes a step back that a stop cut in half", async () => {
    const { hub, store, root, projectId } = repository();
    const threadId = await isolatedThread(hub, projectId);
    const dir = store.getThread(threadId)!.workspace!.path;
    hub.send(threadId, "Deux");
    await hub.whenIdle(threadId);
    const second = store.listItems(threadId).filter((i) => i.kind === "user")[1]!;
    if (second.kind !== "user" || !second.checkpoint) throw new Error("no checkpoint");
    writeFileSync(path.join(dir, "après.txt"), "à défaire\n");

    // Written down, then the server stops before doing anything.
    store.setSetting("pendingRestores", {
      [threadId]: { itemId: second.id, tree: second.checkpoint },
    });
    await hub.close();
    const restarted = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(root, "worktrees"),
    });
    cleanups.unshift(() => restarted.close());
    await restarted.recovered;
    expect(existsSync(path.join(dir, "après.txt"))).toBe(false);
    expect(
      store
        .listItems(threadId)
        .filter((i) => i.kind === "user")
        .map((i) => i.text),
    ).toEqual(["Un"]);
    expect(store.getSetting("pendingRestores", {})).toEqual({});
  });

  it("forgets a step back that failed, so a restart never replays it", async () => {
    const { hub, store, root, projectId } = repository();
    const threadId = await isolatedThread(hub, projectId);
    hub.send(threadId, "Deux");
    await hub.whenIdle(threadId);
    const second = store.listItems(threadId).filter((i) => i.kind === "user")[1]!;
    if (second.kind !== "user") throw new Error("no user item");
    // A point of return git no longer has: going back to it fails.
    store.putItem(threadId, { ...second, checkpoint: "0".repeat(40) });

    await expect(hub.restore(threadId, second.id)).rejects.toThrow();
    expect(store.getSetting("pendingRestores", {})).toEqual({});
    hub.send(threadId, "Trois");
    await hub.whenIdle(threadId);
    await hub.close();
    const restarted = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(root, "worktrees"),
    });
    cleanups.unshift(() => restarted.close());
    await restarted.recovered;
    expect(
      store
        .listItems(threadId)
        .filter((i) => i.kind === "user")
        .map((i) => i.text),
    ).toEqual(["Un", "Deux", "Trois"]);
  });

  it("changes nothing on an archived thread, and keeps it archived if it cannot come back", async () => {
    const { hub, store, repo, projectId } = repository();
    const threadId = await isolatedThread(hub, projectId);
    const first = store.listItems(threadId).find((i) => i.kind === "user")!;
    await hub.setArchived(threadId, true);

    await expect(hub.review(threadId)).rejects.toThrow("résolu");
    await expect(hub.ship(threadId, "msg", false)).rejects.toThrow("résolu");
    await expect(hub.restore(threadId, first.id)).rejects.toThrow("résolu");
    await expect(hub.setModel(threadId, "x")).rejects.toThrow("résolu");
    await expect(hub.setSetting(threadId, "mode", "x")).rejects.toThrow("résolu");
    await expect(hub.switchAgent(threadId, "other")).rejects.toThrow("résolu");

    // The project's folder has moved: the worktree cannot be made again.
    renameSync(repo, `${repo}-ailleurs`);
    await expect(hub.setArchived(threadId, false)).rejects.toThrow();
    expect(store.getThread(threadId)).toMatchObject({ archived: true });
    expect(store.getThread(threadId)?.workspace?.archivedTree).toBeDefined();

    renameSync(`${repo}-ailleurs`, repo);
    await hub.setArchived(threadId, false);
    expect(store.getThread(threadId)?.archived).toBeUndefined();
  });

  it("removes a project's worktrees even when its folder is gone", async () => {
    const { hub, store, repo, projectId } = repository();
    const threadId = await isolatedThread(hub, projectId);
    const dir = store.getThread(threadId)!.workspace!.path;
    rmSync(repo, { recursive: true, force: true });

    await hub.removeProject(projectId);
    expect(existsSync(dir)).toBe(false);
    expect(store.getProject(projectId)).toBeUndefined();
  });

  it("takes no new thread or message in a project while it is being removed", async () => {
    const { hub, store, projectId } = repository();
    const threadId = await isolatedThread(hub, projectId);
    const other = await isolatedThread(hub, projectId, "Autre");
    const removing = hub.removeProject(projectId);
    expect(() =>
      hub.createThread({ projectId, agentId: "demo", permissionMode: "full", text: "Non" }),
    ).toThrow("Projet introuvable");
    expect(() => hub.send(other, "Non")).toThrow();
    await removing;
    expect(store.getThread(threadId)).toBeUndefined();
    expect(store.getThread(other)).toBeUndefined();
  });
});

// Audit of 2026-11-30 (implicit invariants): what a checkpoint, a step back and the review
// read of a thread's folder is what git itself sees there, and nothing around it.
describe("what a checkpoint, a step back and the review read", () => {
  /** A fresh repository, and a thread's worktree of it. */
  async function worktree(files: Record<string, string> = { "README.md": "x\n", VERSION: "v1\n" }) {
    const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-git-"));
    cleanups.push(() => removeTempDir(root));
    const repo = path.join(root, "repo");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "commit.gpgsign", "false");
    // Files come back with the bytes written here, as on Linux. Git for Windows turns LF into
    // CRLF as it writes files out; that has its own test below.
    git(repo, "config", "core.autocrlf", "false");
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), text);
    }
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "init");
    const base = git(repo, "rev-parse", "HEAD");
    const dir = path.join(root, "worktrees", "abc");
    await ensureWorktree(repo, dir, "moon/a-abc", base);
    return { root, repo, dir, base };
  }

  /**
   * `git add VERSION && echo v3 > VERSION` in one go: staged as `staged`, then rewritten at
   * the same size in the second the index was written. Times are set rather than waited for.
   */
  function stageThenEdit(dir: string, file: string, staged: string, edited: string) {
    // Only the file's time and size tell git whether it changed, as within one second.
    git(dir, "config", "core.trustctime", "false");
    const then = new Date(Math.floor(Date.now() / 1000) * 1000 - 100_000);
    const target = path.join(dir, file);
    writeFileSync(target, staged);
    utimesSync(target, then, then);
    git(dir, "add", "--", file);
    writeFileSync(target, edited);
    utimesSync(target, then, then);
    const index = path.resolve(dir, git(dir, "rev-parse", "--git-path", "index"));
    utimesSync(index, then, then);
  }

  it("saves a file rewritten at the same size in the second it was staged", async () => {
    const { dir } = await worktree();
    stageThenEdit(dir, "VERSION", "v2\n", "v3\n");
    const tree = await saveCheckpoint(dir, "refs/moonagentic/t/x");
    expect(git(dir, "cat-file", "-p", `${tree}:VERSION`)).toBe("v3");
  });

  it("lists in the review a file put back then rewritten in that same second", async () => {
    const { dir, base } = await worktree();
    stageThenEdit(dir, "VERSION", "v1\n", "v9\n");
    const { files } = await reviewChanges(dir, base);
    expect(files.map((f) => f.path)).toEqual(["VERSION"]);
  });

  it("puts such a file back as its checkpoint saved it", async () => {
    const { dir } = await worktree();
    const before = await saveCheckpoint(dir, "refs/moonagentic/t/before");
    stageThenEdit(dir, "VERSION", "v1\n", "v9\n");
    await restoreCheckpoint(dir, before);
    expect(readFileSync(path.join(dir, "VERSION"), "utf8")).toBe("v1\n");
  });

  it("gives back the bytes of a new file where git converts line endings", async () => {
    // Review of PR #282: a rule of the repository converts too, whatever `core.autocrlf` says.
    const { repo, dir, base } = await worktree({
      "README.md": "x\n",
      ".gitattributes": "*.sh text eol=crlf\n",
    });
    // What the installer of Git for Windows sets for every repository of the computer.
    git(repo, "config", "core.autocrlf", "true");
    const script = "#!/bin/sh\necho hi\n";
    writeFileSync(path.join(dir, "run.sh"), script);
    // Archived, its folder removed, then brought back.
    const tree = await saveCheckpoint(dir, "refs/moonagentic/t/archive", true);
    await removeWorktree(repo, dir);
    await ensureWorktree(repo, dir, "moon/a-abc", base);
    await restoreCheckpoint(dir, tree);
    expect(readFileSync(path.join(dir, "run.sh"), "utf8")).toBe(script);
    expect(await matchesCheckpoint(dir, tree, true)).toBe(true);
  });

  // Review of PR #282: a new file already staged was saved as git stores it, its CRLF gone.
  it("gives back the bytes of a new file already staged", async () => {
    const { repo, dir } = await worktree();
    git(repo, "config", "core.autocrlf", "true");
    const text = Buffer.from("a\r\nb\r\n");
    writeFileSync(path.join(dir, "staged.txt"), text);
    git(dir, "add", "staged.txt");
    const tree = await saveCheckpoint(dir, "refs/moonagentic/t/before");
    rmSync(path.join(dir, "staged.txt"));
    await restoreCheckpoint(dir, tree);
    expect(readFileSync(path.join(dir, "staged.txt"))).toEqual(text);
  });

  it("gives back the bytes of many new files at once, big ones too", async () => {
    const { repo, dir } = await worktree();
    git(repo, "config", "core.autocrlf", "true");
    const files = new Map<string, Buffer>();
    for (let n = 0; n < 60; n++) {
      files.set(
        `notes/${n}.txt`,
        Buffer.from(n % 2 ? `ligne ${n}\r\nfin\r\n` : `ligne ${n}\nfin\n`),
      );
    }
    // Over many pieces of what git writes: lines of every length, LF only.
    files.set(
      "big.txt",
      Buffer.from(Array.from({ length: 30_000 }, (_, n) => "x".repeat(n % 37)).join("\n")),
    );
    files.set("image.bin", Buffer.from([0, 10, 13, 10, 255, 0, 13]));
    mkdirSync(path.join(dir, "notes"));
    for (const [file, bytes] of files) writeFileSync(path.join(dir, file), bytes);
    const tree = await saveCheckpoint(dir, "refs/moonagentic/t/before");
    rmSync(path.join(dir, "notes"), { recursive: true });
    rmSync(path.join(dir, "big.txt"));
    rmSync(path.join(dir, "image.bin"));
    await restoreCheckpoint(dir, tree);
    for (const [file, bytes] of files) expect(readFileSync(path.join(dir, file))).toEqual(bytes);
    expect(await matchesCheckpoint(dir, tree)).toBe(true);
  });

  // Review of PR #282: `core.autocrlf=false` left a `text` rule of the repository at work.
  it("gives back the bytes of a new file a rule of the repository would convert", async () => {
    const { dir } = await worktree({
      "README.md": "x\n",
      ".gitattributes": "attr.txt text eol=lf\n",
    });
    const text = Buffer.from("a\r\nb\r\n");
    writeFileSync(path.join(dir, "attr.txt"), text);
    const tree = await saveCheckpoint(dir, "refs/moonagentic/t/before");
    rmSync(path.join(dir, "attr.txt"));
    await restoreCheckpoint(dir, tree);
    expect(readFileSync(path.join(dir, "attr.txt"))).toEqual(text);
    expect(await matchesCheckpoint(dir, tree)).toBe(true);
  });

  it("keeps the edits of the files git is told not to look at", async () => {
    const { repo, dir, base } = await worktree({
      "README.md": "x\n",
      "config.local.json": "defaults\n",
      "generated.txt": "v1\n",
    });
    // The usual ways to keep local edits out of commits without an ignore rule.
    git(dir, "update-index", "--skip-worktree", "config.local.json");
    writeFileSync(path.join(dir, "config.local.json"), "my local settings\n");
    git(dir, "update-index", "--assume-unchanged", "generated.txt");
    writeFileSync(path.join(dir, "generated.txt"), "v2, by the agent\n");
    const tree = await saveCheckpoint(dir, "refs/moonagentic/t/archive", true);
    await removeWorktree(repo, dir);
    await ensureWorktree(repo, dir, "moon/a-abc", base);
    await restoreCheckpoint(dir, tree);
    expect(readFileSync(path.join(dir, "config.local.json"), "utf8")).toBe("my local settings\n");
    expect(readFileSync(path.join(dir, "generated.txt"), "utf8")).toBe("v2, by the agent\n");
  });

  // Review of PR #282: a file git was told not to look at, then deleted, came back.
  it("keeps the deletion of a file git is told not to look at", async () => {
    const { repo, dir, base } = await worktree({ "README.md": "x\n", "marked.txt": "v1\n" });
    git(dir, "update-index", "--assume-unchanged", "marked.txt");
    rmSync(path.join(dir, "marked.txt"));
    const tree = await saveCheckpoint(dir, "refs/moonagentic/t/archive", true);
    expect(git(dir, "ls-tree", "--name-only", tree).split("\n")).not.toContain("marked.txt");
    await removeWorktree(repo, dir);
    await ensureWorktree(repo, dir, "moon/a-abc", base);
    await restoreCheckpoint(dir, tree);
    expect(existsSync(path.join(dir, "marked.txt"))).toBe(false);
  });

  it("keeps a file a sparse checkout leaves out of the folder", async () => {
    const { dir } = await worktree({ "README.md": "x\n", "far/away.txt": "v1\n" });
    // What `git sparse-checkout` does to a file it leaves out: flagged, and not on disk.
    git(dir, "update-index", "--skip-worktree", "far/away.txt");
    rmSync(path.join(dir, "far"), { recursive: true });
    const tree = await saveCheckpoint(dir, "refs/moonagentic/t/before");
    expect(git(dir, "ls-tree", "-r", "--name-only", tree).split("\n")).toContain("far/away.txt");
  });

  it("does nothing in a folder that lost its own .git, whatever repository is around it", async () => {
    // A versioned home: one repository holds the project and MoonAgentic's data folder.
    const home = mkdtempSync(path.join(os.tmpdir(), "moonagentic-git-"));
    cleanups.push(() => removeTempDir(home));
    git(home, "init", "-q", "-b", "main");
    git(home, "config", "user.email", "test@example.com");
    git(home, "config", "user.name", "Test");
    git(home, "config", "commit.gpgsign", "false");
    writeFileSync(path.join(home, "tracked.txt"), "main\n");
    writeFileSync(path.join(home, ".gitignore"), "data/\n");
    git(home, "add", "-A");
    git(home, "commit", "-q", "-m", "home");
    const base = git(home, "rev-parse", "HEAD");
    const dir = path.join(home, "data", "worktrees", "abc");
    await ensureWorktree(home, dir, "moon/a-abc", base);
    writeFileSync(path.join(dir, "tracked.txt"), "by the thread\n");
    const tree = await saveCheckpoint(dir, "refs/moonagentic/t/before");
    // The user's own work, in their own checkout.
    writeFileSync(path.join(home, "tracked.txt"), "main, edited and not committed\n");
    writeFileSync(path.join(home, "notes.txt"), "the user's notes\n");
    // What an agent's `rm -rf .git` does, or a removal cut short.
    rmSync(path.join(dir, ".git"));
    const refused = "n'est plus une copie de travail git à lui";
    await expect(saveCheckpoint(dir, "refs/moonagentic/t/after")).rejects.toThrow(refused);
    await expect(reviewChanges(dir, base)).rejects.toThrow(refused);
    await expect(restoreCheckpoint(dir, tree)).rejects.toThrow(refused);
    // The user's own checkout is as it was.
    expect(readFileSync(path.join(home, "tracked.txt"), "utf8")).toBe(
      "main, edited and not committed\n",
    );
    expect(existsSync(path.join(home, "notes.txt"))).toBe(true);
    expect(git(home, "diff", "--cached", "--name-only")).toBe("");
  });

  it("keeps the space of an empty line of context, whatever git is set to", async () => {
    const { repo, dir, base } = await worktree({ "notes.md": "titre\n\nancien\n" });
    // A repository (or a user) whose git writes empty context lines bare.
    git(repo, "config", "diff.suppressBlankEmpty", "true");
    writeFileSync(path.join(dir, "notes.md"), "titre\n\nnouveau\n");
    const { files } = await reviewChanges(dir, base);
    expect(files[0]!.patch.split("\n").slice(1, 5)).toEqual([" titre", " ", "-ancien", "+nouveau"]);
  });

  it("detects nested git repositories deeply inside ignored directories and resolves async git repo checks", async () => {
    const { repo, dir } = await worktree({
      "README.md": "x\n",
      ".gitignore": "node_modules/\n",
    });
    const plain = mkdtempSync(path.join(os.tmpdir(), "moonagentic-plain-"));
    cleanups.push(() => removeTempDir(plain));
    expect(isGitRepo(repo)).toBe(true);
    expect(await isGitRepoAsync(repo)).toBe(true);
    expect(isGitRepo(plain)).toBe(false);
    expect(await isGitRepoAsync(plain)).toBe(false);

    const nested = path.join(dir, "node_modules", "scope", "cloned");
    mkdirSync(nested, { recursive: true });
    git(nested, "init", "-q", "-b", "main");
    writeFileSync(path.join(nested, "index.js"), "export default 1;\n");
    await expect(saveCheckpoint(dir, "refs/moonagentic/t/archive", true)).rejects.toThrow(
      /autre dépôt git \(node_modules\/scope\/cloned\)/,
    );
  });

  it("removes a worktree cleanly with deferDelete and prunes git metadata immediately", async () => {
    const { repo, dir } = await worktree();
    const deferred: Promise<void>[] = [];
    await removeWorktree(repo, dir, {
      deferDelete: (_trashName, done) => void deferred.push(done),
    });
    expect(existsSync(dir)).toBe(false);
    expect(git(repo, "worktree", "list")).not.toContain(path.basename(dir));
    await Promise.all(deferred);
  });
});
