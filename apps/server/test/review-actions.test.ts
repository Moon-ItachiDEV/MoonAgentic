import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { syncWithBranch } from "../src/git.ts";
import { Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import {
  git,
  gitIdentity,
  initGitRepo,
  initGitRepoWithRemote,
  readNormalized,
  useCleanup,
  writeFiles,
} from "./helpers.ts";

const cleanup = useCleanup(30_000);
const commitFiles = (cwd: string, files: Record<string, string>, msg: string) => {
  writeFiles(cwd, files);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", msg);
};

async function threadOnBranch() {
  const root = cleanup.dir("moonagentic-revue-");
  const { repo, remote } = initGitRepoWithRemote(root, {
    "README.md": "# Demo\nune ligne\n",
    "notes.md": "notes\n",
  });
  const store = new Store(":memory:");
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
  });
  let storeOpen = true;
  const closeStore = () => {
    if (storeOpen) store.close();
    storeOpen = false;
  };
  cleanup.first(async () => {
    await hub.close();
    closeStore();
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
  const paths = async () => (await hub.review(threadId)).files.map((f) => f.path).sort();
  return { root, repo, remote, hub, threadId, workspace, dir: workspace().path, paths, closeStore };
}

describe("review actions: rejectFile, forecast, and syncWithBase", { timeout: 40_000 }, () => {
  it("drops uncommitted/committed/tabbed files, guards paths, and ships alongside a file named HEAD", async () => {
    const { hub, threadId, dir, root, remote, workspace, paths } = await threadOnBranch();
    const head = git(dir, "rev-parse", "HEAD");

    writeFiles(dir, { "README.md": "# Demo\nautre chose\n", "nouveau.txt": "a\n" });
    git(dir, "mv", "notes.md", "carnet.md");
    expect(await paths()).toEqual(["README.md", "carnet.md", "nouveau.txt"]);
    await hub.rejectFile(threadId, "README.md");
    await hub.rejectFile(threadId, "nouveau.txt");
    await hub.rejectFile(threadId, "carnet.md", "notes.md");
    expect([
      readNormalized(path.join(dir, "README.md")),
      existsSync(path.join(dir, "nouveau.txt")),
      existsSync(path.join(dir, "notes.md")),
      existsSync(path.join(dir, "carnet.md")),
      await paths(),
      git(dir, "status", "--porcelain"),
      git(dir, "rev-parse", "HEAD"),
    ]).toEqual(["# Demo\nune ligne\n", false, true, false, [], "", head]);

    if (process.platform !== "win32") {
      writeFiles(dir, { "tab\tnom.txt": "a\n", tab: "autre\n" });
      expect(await paths()).toEqual(["tab", "tab\tnom.txt"]);
      await hub.rejectFile(threadId, "tab\tnom.txt");
      expect([
        existsSync(path.join(dir, "tab\tnom.txt")),
        existsSync(path.join(dir, "tab")),
      ]).toEqual([false, true]);
      await hub.rejectFile(threadId, "tab");
    }

    // Committed changes dropped via revert commits; uncommitted notes.md preserved and shipped cleanly.
    commitFiles(
      dir,
      { "README.md": "# Demo\ncommité\n", "bad.ts": "export const bad = 1;\n" },
      "change",
    );
    writeFileSync(path.join(dir, "notes.md"), "notes\nen cours\n");
    expect(await paths()).toEqual(["README.md", "bad.ts", "notes.md"]);
    await hub.rejectFile(threadId, "README.md");
    await hub.rejectFile(threadId, "bad.ts");
    expect([
      readNormalized(path.join(dir, "README.md")),
      existsSync(path.join(dir, "bad.ts")),
      git(dir, "log", "-2", "--format=%s"),
      git(dir, "status", "--porcelain"),
      await paths(),
    ]).toEqual([
      "# Demo\nune ligne\n",
      false,
      "Annule les changements de bad.ts\nAnnule les changements de README.md",
      "M notes.md",
      ["notes.md"],
    ]);

    // Ship picked file even when a file literally named HEAD exists; rejectFile blocks outside/missing paths.
    writeFileSync(path.join(dir, "HEAD"), "ref: refs/heads/main\n");
    await hub.ship(threadId, "Notes", false, ["notes.md"]);
    const branch = workspace().branch;
    expect([
      git(dir, "show", "--name-only", "--format=", "HEAD", "--"),
      git(dir, "status", "--porcelain"),
      git(remote, "ls-tree", "-r", "--name-only", branch).split("\n").sort(),
      git(remote, "show", `${branch}:README.md`),
    ]).toEqual(["notes.md", "?? HEAD", ["README.md", "notes.md"], "# Demo\nune ligne"]);

    writeFileSync(path.join(root, "dehors.txt"), "garde-moi\n");
    await expect(hub.rejectFile(threadId, "../dehors.txt")).rejects.toThrow(/plus de changement/);
    await expect(hub.rejectFile(threadId, "absent.md")).rejects.toThrow(/plus de changement/);
    expect(existsSync(path.join(root, "dehors.txt"))).toBe(true);
  });

  // These repositories are independent. Each includes its own worktree, demo
  // session and Git processes, which can be expensive to start on Windows.
  it("forecasts and syncs with local main and handles a close mid-forecast", async () => {
    const a = await threadOnBranch();
    writeFileSync(path.join(a.dir, "README.md"), "# Demo\nle travail du fil\n");
    expect(await a.hub.forecast(a.threadId)).toEqual({ target: "main", behind: 0, conflicts: [] });
    commitFiles(a.repo, { "notes.md": "notes\nde main\n" }, "main avance");
    expect(await a.hub.forecast(a.threadId)).toEqual({ target: "main", behind: 1, conflicts: [] });
    expect(git(a.dir, "status", "--porcelain")).toBe("M README.md");
    const before = a.workspace().base;
    await a.hub.syncWithBase(a.threadId);
    expect(a.workspace().base).toBe(git(a.repo, "rev-parse", "main"));
    expect(a.workspace().base).not.toBe(before);
    expect([
      readNormalized(path.join(a.dir, "notes.md")),
      readNormalized(path.join(a.dir, "README.md")),
      await a.paths(),
    ]).toEqual(["notes\nde main\n", "# Demo\nle travail du fil\n", ["README.md"]]);
    expect(await a.hub.forecast(a.threadId)).toMatchObject({ behind: 0 });

    // Forecast finishing after hub & store close resolves without writing.
    commitFiles(a.repo, { "notes.md": "notes\nencore\n" }, "main 2");
    const asked = a.hub.forecast(a.threadId);
    await a.hub.close();
    a.closeStore();
    await expect(asked).resolves.toMatchObject({ behind: 1 });
  });

  it("forecasts and syncs when remote origin/main advances ahead of the local branch", async () => {
    const r = await threadOnBranch();
    const other = path.join(r.root, "autre");
    git(r.root, "clone", "-q", r.remote, other);
    gitIdentity(other);
    commitFiles(other, { "notes.md": "notes\nfusionnées ailleurs\n" }, "fusion sur le remote");
    git(other, "push", "-q", "origin", "main");
    expect(await r.hub.forecast(r.threadId)).toEqual({
      target: "origin/main",
      behind: 1,
      conflicts: [],
    });
    await r.hub.syncWithBase(r.threadId);
    expect([readNormalized(path.join(r.dir, "notes.md")), r.workspace().base]).toEqual([
      "notes\nfusionnées ailleurs\n",
      git(r.dir, "rev-parse", "origin/main"),
    ]);
  });

  it("forecasts conflicting edits and rolls back before a manual merge, including accented paths", async () => {
    const c = await threadOnBranch();
    writeFiles(c.dir, {
      "README.md": "# Demo\ncôté fil\n",
      "résumé.md": "côté fil\n",
      "notes.md": "notes\nen cours\n",
    });
    commitFiles(
      c.repo,
      {
        "README.md": "# Demo\ncôté main\n",
        "résumé.md": "côté main\n",
        "notes.md": "notes\nde main\n",
      },
      "main avance",
    );
    expect(await c.hub.forecast(c.threadId)).toEqual({
      target: "main",
      behind: 1,
      conflicts: ["README.md", "notes.md", "résumé.md"],
    });
    const head = git(c.dir, "rev-parse", "HEAD");
    await expect(c.hub.syncWithBase(c.threadId)).rejects.toThrow(/bloquerait sur 3 fichiers/);
    expect([
      git(c.dir, "rev-parse", "HEAD"),
      readNormalized(path.join(c.dir, "README.md")),
    ]).toEqual([head, "# Demo\ncôté fil\n"]);

    // Direct syncWithBranch rolls back cleanly when uncommitted edits clash.
    await c.hub.rejectFile(c.threadId, "README.md");
    await c.hub.rejectFile(c.threadId, "résumé.md");
    await expect(syncWithBranch(c.dir, "main", "Fusion de main")).rejects.toThrow(
      /travail non commité sur notes\.md : rien n'a changé/,
    );
    expect([
      git(c.dir, "rev-parse", "HEAD"),
      readNormalized(path.join(c.dir, "notes.md")),
      git(c.dir, "stash", "list"),
      git(c.dir, "ls-files", "-u"),
    ]).toEqual([head, "notes\nen cours\n", "", ""]);

    // Manual merge resolves conflicts and advances base so main's changes disappear from review.
    await c.hub.rejectFile(c.threadId, "notes.md");
    commitFiles(c.dir, { "README.md": "# Demo\ncôté fil\n" }, "travail du fil");
    const prevBase = c.workspace().base;
    expect(() => git(c.dir, "merge", "-q", "main")).toThrow();
    commitFiles(c.dir, { "README.md": "# Demo\ncôté fil et main\n" }, "Fusion de main");
    expect(await c.hub.forecast(c.threadId)).toEqual({ target: "main", behind: 0, conflicts: [] });
    expect(c.workspace().base).toBe(git(c.repo, "rev-parse", "main"));
    expect(c.workspace().base).not.toBe(prevBase);
    expect(await c.paths()).toEqual(["README.md"]);
  });

  it("forecasts and syncs remote and local commits on a dash-prefixed base", async () => {
    const dRoot = cleanup.dir("moonagentic-tiret-");
    const origin = path.join(dRoot, "origin");
    initGitRepo(origin);
    git(origin, "update-ref", "refs/heads/--all", "HEAD");
    git(origin, "symbolic-ref", "HEAD", "refs/heads/--all");
    const dRepo = path.join(dRoot, "repo");
    git(dRoot, "clone", "-q", origin, dRepo);
    gitIdentity(dRepo);
    expect(git(dRepo, "branch", "--show-current")).toBe("--all");
    const dStore = new Store(":memory:");
    const dHub = new Hub(dStore, new Agents({ demo: true }), {
      worktreesDir: path.join(dRoot, "worktrees"),
      prWatchMs: 0,
    });
    cleanup.first(async () => {
      await dHub.close();
      dStore.close();
    });
    const dId = dHub.createThread({
      projectId: dHub.createProject("demo", dRepo),
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Corrige",
    });
    await dHub.whenIdle(dId);
    const dDir = dStore.getThread(dId)!.workspace!.path;
    commitFiles(origin, { "distant.txt": "distant\n" }, "distant");
    git(dRepo, "fetch", "-q", "origin");
    expect(await dHub.forecast(dId)).toMatchObject({ behind: 1, conflicts: [] });
    await dHub.syncWithBase(dId);
    expect([
      readNormalized(path.join(dDir, "distant.txt")),
      (await dHub.forecast(dId)).behind,
    ]).toEqual(["distant\n", 0]);
    commitFiles(dRepo, { "plus.txt": "plus\n" }, "plus");
    expect(await dHub.forecast(dId)).toMatchObject({ behind: 1, conflicts: [] });
    await dHub.syncWithBase(dId);
    expect([
      readNormalized(path.join(dDir, "plus.txt")),
      (await dHub.forecast(dId)).behind,
    ]).toEqual(["plus\n", 0]);
  });
});
