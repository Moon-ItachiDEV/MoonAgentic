// What the review can do to a thread's branch beyond reading it: drop one file's changes,
// say where the branch stands against the one it started from, and merge that one in.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { Hub } from "../src/hub.ts";
import { syncWithBranch } from "../src/git.ts";
import { Store } from "../src/store.ts";
import { removeTempDir } from "./temp-dir.ts";

const cleanups: (() => void | Promise<void>)[] = [];
// Closing the database waits up to 10 s for the copy of its log under way (checkpoints.ts), as
// long as a hook has by default: on a Windows runner held up, the cleanup was cut there.
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
}, 30_000);

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim();

/** A file's text, whatever line endings git on Windows gave it on checkout. */
const read = (file: string) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");

const identity = (dir: string) => {
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "commit.gpgsign", "false");
};

/** A thread with its own branch on a repository pushed to a local bare remote. */
async function threadOnBranch() {
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-revue-"));
  const repo = path.join(root, "repo");
  const remote = path.join(root, "remote.git");
  mkdirSync(repo);
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(repo, "init", "-q", "-b", "main");
  identity(repo);
  writeFileSync(path.join(repo, "README.md"), "# Demo\nune ligne\n");
  writeFileSync(path.join(repo, "notes.md"), "notes\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "-u", "origin", "main");
  const store = new Store(path.join(root, "state.sqlite"));
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
  });
  let storeOpen = true;
  const closeStore = () => {
    if (storeOpen) store.close();
    storeOpen = false;
  };
  cleanups.push(async () => {
    await hub.close();
    closeStore();
    removeTempDir(root);
  });
  const projectId = hub.createProject("demo", repo);
  const threadId = hub.createThread({
    projectId,
    agentId: "demo",
    permissionMode: "full",
    isolated: true,
    text: "Corrige le README",
  });
  await hub.whenIdle(threadId);
  const workspace = () => store.getThread(threadId)!.workspace!;
  return { root, repo, remote, hub, threadId, workspace, dir: workspace().path, closeStore };
}

// Many git commands each: Windows runners are slow at them.
describe("dropping one file's changes", { timeout: 40_000 }, () => {
  it("puts a changed file back, removes a new one, and undoes a rename", async () => {
    const { hub, threadId, dir } = await threadOnBranch();
    const head = git(dir, "rev-parse", "HEAD");
    writeFileSync(path.join(dir, "README.md"), "# Demo\nautre chose\n");
    writeFileSync(path.join(dir, "nouveau.txt"), "a\n");
    git(dir, "mv", "notes.md", "carnet.md");
    const paths = async () => (await hub.review(threadId)).files.map((f) => f.path).sort();
    expect(await paths()).toEqual(["README.md", "carnet.md", "nouveau.txt"]);

    await hub.rejectFile(threadId, "README.md");
    expect(read(path.join(dir, "README.md"))).toBe("# Demo\nune ligne\n");
    await hub.rejectFile(threadId, "nouveau.txt");
    expect(existsSync(path.join(dir, "nouveau.txt"))).toBe(false);
    await hub.rejectFile(threadId, "carnet.md", "notes.md");
    expect(existsSync(path.join(dir, "notes.md"))).toBe(true);
    expect(existsSync(path.join(dir, "carnet.md"))).toBe(false);
    expect(await paths()).toEqual([]);
    expect(git(dir, "status", "--porcelain")).toBe("");
    // Nothing was committed, so nothing to undo in a commit.
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
  });

  it.skipIf(process.platform === "win32")(
    "lists and drops a file whose name holds a tab, under its own name",
    async () => {
      const { hub, threadId, dir } = await threadOnBranch();
      writeFileSync(path.join(dir, "tab\tnom.txt"), "a\n");
      writeFileSync(path.join(dir, "tab"), "un autre fichier\n");
      const paths = async () => (await hub.review(threadId)).files.map((f) => f.path).sort();
      expect(await paths()).toEqual(["tab", "tab\tnom.txt"]);
      await hub.rejectFile(threadId, "tab\tnom.txt");
      expect(existsSync(path.join(dir, "tab\tnom.txt"))).toBe(false);
      expect(existsSync(path.join(dir, "tab"))).toBe(true);
    },
  );

  it("sends the files picked when the folder holds a file named HEAD", async () => {
    const { hub, threadId, dir } = await threadOnBranch();
    // A fixture, a template of `.git`: a file git could take for the revision.
    writeFileSync(path.join(dir, "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(path.join(dir, "nouveau.txt"), "a\n");
    await hub.ship(threadId, "Seulement le nouveau", false, ["nouveau.txt"]);
    expect(git(dir, "show", "--name-only", "--format=", "HEAD", "--")).toBe("nouveau.txt");
    expect(git(dir, "status", "--porcelain")).toBe("?? HEAD");
  });

  it("drops committed changes too, in a commit, so the branch pushed next leaves them out", async () => {
    const { hub, threadId, dir, root, remote, workspace } = await threadOnBranch();
    writeFileSync(path.join(dir, "README.md"), "# Demo\ncommité\n");
    writeFileSync(path.join(dir, "bad.ts"), "export const bad = 1;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "change");
    // Work of the agent's not committed yet stays as it is, out of that commit.
    writeFileSync(path.join(dir, "notes.md"), "notes\nen cours\n");
    expect((await hub.review(threadId)).files.map((f) => f.path).sort()).toEqual([
      "README.md",
      "bad.ts",
      "notes.md",
    ]);
    await hub.rejectFile(threadId, "README.md");
    await hub.rejectFile(threadId, "bad.ts");
    expect(read(path.join(dir, "README.md"))).toBe("# Demo\nune ligne\n");
    expect(existsSync(path.join(dir, "bad.ts"))).toBe(false);
    expect(git(dir, "log", "-2", "--format=%s")).toBe(
      "Annule les changements de bad.ts\nAnnule les changements de README.md",
    );
    expect(git(dir, "status", "--porcelain")).toBe("M notes.md");
    expect((await hub.review(threadId)).files.map((f) => f.path)).toEqual(["notes.md"]);

    // Shipped with only what the review still lists: neither file reaches the remote.
    await hub.ship(threadId, "Notes", false, ["notes.md"]);
    const branch = workspace().branch;
    expect(git(remote, "ls-tree", "-r", "--name-only", branch).split("\n").sort()).toEqual([
      "README.md",
      "notes.md",
    ]);
    expect(git(remote, "show", `${branch}:README.md`)).toBe("# Demo\nune ligne");

    // Nothing outside the review, and never outside the folder.
    writeFileSync(path.join(root, "dehors.txt"), "garde-moi\n");
    await expect(hub.rejectFile(threadId, "../dehors.txt")).rejects.toThrow(/plus de changement/);
    await expect(hub.rejectFile(threadId, "absent.md")).rejects.toThrow(/plus de changement/);
    expect(existsSync(path.join(root, "dehors.txt"))).toBe(true);
  });
});

// Many git commands each: Windows runners are slow at them.
describe("keeping up with the branch it started from", { timeout: 40_000 }, () => {
  it("says it is up to date, then behind, and merges main in with the work kept", async () => {
    const { repo, hub, threadId, dir, workspace } = await threadOnBranch();
    writeFileSync(path.join(dir, "README.md"), "# Demo\nle travail du fil\n");
    expect(await hub.forecast(threadId)).toEqual({ target: "main", behind: 0, conflicts: [] });

    // main moves on locally, in another file.
    writeFileSync(path.join(repo, "notes.md"), "notes\nde main\n");
    git(repo, "commit", "-q", "-am", "main avance");
    expect(await hub.forecast(threadId)).toEqual({ target: "main", behind: 1, conflicts: [] });
    // Looking ahead changes nothing in the folder.
    expect(git(dir, "status", "--porcelain")).toBe("M README.md");

    const before = workspace().base;
    await hub.syncWithBase(threadId);
    expect(workspace().base).toBe(git(repo, "rev-parse", "main"));
    expect(workspace().base).not.toBe(before);
    expect(read(path.join(dir, "notes.md"))).toBe("notes\nde main\n");
    expect(read(path.join(dir, "README.md"))).toBe("# Demo\nle travail du fil\n");
    // The review shows the thread's own work only, not what came from main.
    expect((await hub.review(threadId)).files.map((f) => f.path)).toEqual(["README.md"]);
    expect(await hub.forecast(threadId)).toMatchObject({ behind: 0 });
  });

  it("compares with a branch whose name starts with a dash, as a remote may name it", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-tiret-"));
    cleanups.push(() => removeTempDir(root));
    const origin = path.join(root, "origin");
    mkdirSync(origin);
    git(origin, "init", "-q", "-b", "main");
    identity(origin);
    writeFileSync(path.join(origin, "README.md"), "# Demo\n");
    git(origin, "add", "-A");
    git(origin, "commit", "-q", "-m", "init");
    // A name git takes, that only `git branch` and `git checkout -b` refuse to make.
    git(origin, "update-ref", "refs/heads/--all", "HEAD");
    git(origin, "symbolic-ref", "HEAD", "refs/heads/--all");
    const repo = path.join(root, "repo");
    git(root, "clone", "-q", origin, repo);
    identity(repo);
    expect(git(repo, "branch", "--show-current")).toBe("--all");
    const store = new Store(path.join(root, "state.sqlite"));
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(root, "worktrees"),
    });
    cleanups.unshift(async () => {
      await hub.close();
      store.close();
    });
    const threadId = hub.createThread({
      projectId: hub.createProject("demo", repo),
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Corrige le README",
    });
    await hub.whenIdle(threadId);
    const dir = store.getThread(threadId)!.workspace!.path;
    // Review of PR #283: a commit made on the remote, fetched, was not seen, the branch read
    // by its local copy only.
    writeFileSync(path.join(origin, "distant.txt"), "distant\n");
    git(origin, "add", "-A");
    git(origin, "commit", "-q", "-m", "distant");
    git(repo, "fetch", "-q", "origin");
    expect(await hub.forecast(threadId)).toMatchObject({ behind: 1, conflicts: [] });
    await hub.syncWithBase(threadId);
    expect(read(path.join(dir, "distant.txt"))).toBe("distant\n");
    expect(await hub.forecast(threadId)).toMatchObject({ behind: 0 });
    // The user commits on their branch: the thread is one commit behind it.
    writeFileSync(path.join(repo, "plus.txt"), "plus\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "plus");
    expect(await hub.forecast(threadId)).toMatchObject({ behind: 1, conflicts: [] });
    await hub.syncWithBase(threadId);
    expect(read(path.join(dir, "plus.txt"))).toBe("plus\n");
    expect(await hub.forecast(threadId)).toMatchObject({ behind: 0 });
  });

  it("names the files that would conflict, and merges nothing then", async () => {
    const { repo, hub, threadId, dir } = await threadOnBranch();
    writeFileSync(path.join(dir, "README.md"), "# Demo\ncôté fil\n");
    writeFileSync(path.join(repo, "README.md"), "# Demo\ncôté main\n");
    git(repo, "commit", "-q", "-am", "main avance");
    expect(await hub.forecast(threadId)).toEqual({
      target: "main",
      behind: 1,
      conflicts: ["README.md"],
    });
    const head = git(dir, "rev-parse", "HEAD");
    await expect(hub.syncWithBase(threadId)).rejects.toThrow(/bloquerait sur 1 fichier/);
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(read(path.join(dir, "README.md"))).toBe("# Demo\ncôté fil\n");
  });

  it("starts the branch after main once the agent merged it itself, conflicts resolved", async () => {
    const { repo, hub, threadId, dir, workspace } = await threadOnBranch();
    writeFileSync(path.join(dir, "README.md"), "# Demo\ncôté fil\n");
    git(dir, "commit", "-q", "-am", "travail du fil");
    writeFileSync(path.join(repo, "README.md"), "# Demo\ncôté main\n");
    writeFileSync(path.join(repo, "notes.md"), "notes\nde main\n");
    git(repo, "commit", "-q", "-am", "main avance");
    expect(await hub.forecast(threadId)).toMatchObject({ behind: 1, conflicts: ["README.md"] });

    // What « Demander à l'agent » leads to: the agent merges main and resolves by hand.
    const before = workspace().base;
    expect(() => git(dir, "merge", "-q", "main")).toThrow();
    writeFileSync(path.join(dir, "README.md"), "# Demo\ncôté fil et main\n");
    git(dir, "commit", "-q", "-am", "Fusion de main");

    expect(await hub.forecast(threadId)).toEqual({ target: "main", behind: 0, conflicts: [] });
    expect(workspace().base).toBe(git(repo, "rev-parse", "main"));
    expect(workspace().base).not.toBe(before);
    // Only the thread's work shows, not notes.md that came from main.
    expect((await hub.review(threadId)).files.map((f) => f.path)).toEqual(["README.md"]);
  });

  it("names a file in conflict as it is, accents included", async () => {
    const { repo, hub, threadId, dir } = await threadOnBranch();
    writeFileSync(path.join(dir, "résumé.md"), "côté fil\n");
    writeFileSync(path.join(repo, "résumé.md"), "côté main\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "main avance");
    expect(await hub.forecast(threadId)).toMatchObject({ conflicts: ["résumé.md"] });
  });

  it("puts all back as it was when the work not committed clashes with the merge", async () => {
    const { repo, dir } = await threadOnBranch();
    // Called directly, without the forecast that would have said so first.
    writeFileSync(path.join(dir, "notes.md"), "notes\ntravail en cours\n");
    writeFileSync(path.join(repo, "notes.md"), "notes\nde main\n");
    git(repo, "commit", "-q", "-am", "main avance");
    const head = git(dir, "rev-parse", "HEAD");
    await expect(syncWithBranch(dir, "main", "Fusion de main")).rejects.toThrow(
      /travail non commité sur notes\.md : rien n'a changé/,
    );
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(read(path.join(dir, "notes.md"))).toBe("notes\ntravail en cours\n");
    expect(git(dir, "stash", "list")).toBe("");
    expect(git(dir, "ls-files", "-u")).toBe("");
  });

  it("answers a forecast that ends after the server closed, without writing", async () => {
    const { repo, hub, threadId, closeStore } = await threadOnBranch();
    writeFileSync(path.join(repo, "notes.md"), "notes\nde main\n");
    git(repo, "commit", "-q", "-am", "main avance");
    const asked = hub.forecast(threadId);
    // As the server stops: the hub, then its store.
    await hub.close();
    closeStore();
    await expect(asked).resolves.toMatchObject({ behind: 1 });
  });

  it("compares with the remote's main when a merge landed there first", async () => {
    const { root, remote, hub, threadId, dir, workspace } = await threadOnBranch();
    // A pull request merged on GitHub: the remote's main moves, the local one does not.
    const other = path.join(root, "autre");
    git(root, "clone", "-q", remote, other);
    identity(other);
    writeFileSync(path.join(other, "notes.md"), "notes\nfusionnées ailleurs\n");
    git(other, "commit", "-q", "-am", "fusion sur le remote");
    git(other, "push", "-q", "origin", "main");

    expect(await hub.forecast(threadId)).toEqual({
      target: "origin/main",
      behind: 1,
      conflicts: [],
    });
    await hub.syncWithBase(threadId);
    expect(read(path.join(dir, "notes.md"))).toBe("notes\nfusionnées ailleurs\n");
    expect(workspace().base).toBe(git(dir, "rev-parse", "origin/main"));
  });
});
