// « Nettoyer les branches »: which `moon/*` branches can go, and that only those do.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ServerMessage } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { type BranchOwner, deleteMergedBranches, projectBranches } from "../src/branches.ts";
import { Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { git, gitIdentity, initGitRepo, TestClient, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

function newRepo(dir: string) {
  initGitRepo(dir);
  return dir;
}

/** A branch off main with one commit writing `file`. */
function branchWith(repo: string, branch: string, file: string) {
  git(repo, "checkout", "-q", "-b", branch, "main");
  writeFileSync(path.join(repo, file), `${branch}\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", `work on ${branch}`);
  git(repo, "checkout", "-q", "main");
}

const branchList = (repo: string) =>
  git(repo, "branch", "--format=%(refname:short)").split("\n").filter(Boolean).sort();

describe("the moon/* branches of a project", { timeout: 40_000 }, () => {
  it("tells merged, squashed, unmerged and used branches apart", async () => {
    const root = cleanup.dir("moonagentic-branches-");
    const repo = newRepo(path.join(root, "repo"));
    branchWith(repo, "moon/merged-aaaaaa", "a.txt");
    git(repo, "merge", "-q", "--no-ff", "-m", "merge a", "moon/merged-aaaaaa");
    branchWith(repo, "moon/squashed-bbbbbb", "b.txt");
    git(repo, "merge", "-q", "--squash", "moon/squashed-bbbbbb");
    git(repo, "commit", "-q", "-m", "squash b");
    branchWith(repo, "moon/open-cccccc", "c.txt");
    branchWith(repo, "moon/worktree-dddddd", "d.txt");
    git(repo, "merge", "-q", "--no-ff", "-m", "merge d", "moon/worktree-dddddd");
    git(repo, "worktree", "add", "-q", path.join(root, "wt"), "moon/worktree-dddddd");
    git(repo, "branch", "moon/live-eeeeee");
    git(repo, "branch", "moon/archived-ffffff");
    branchWith(repo, "feature", "f.txt");
    const owners: BranchOwner[] = [
      { id: "t-live", title: "Fil vivant", branch: "moon/live-eeeeee" },
      { id: "t-arch", title: "Fil rangé", branch: "moon/archived-ffffff", archived: true },
    ];

    const { targets, branches } = await projectBranches(repo, owners);
    expect(targets).toEqual(["main"]);
    expect(Object.fromEntries(branches.map((b) => [b.name, b.state]))).toEqual({
      "moon/merged-aaaaaa": "merged",
      "moon/squashed-bbbbbb": "merged",
      "moon/open-cccccc": "unmerged",
      "moon/worktree-dddddd": "inUse",
      "moon/live-eeeeee": "inUse",
      "moon/archived-ffffff": "merged",
    });
    expect(branches.find((b) => b.name === "moon/open-cccccc")?.ahead).toBe(1);
    expect(branches.find((b) => b.name === "moon/archived-ffffff")?.thread).toEqual({
      id: "t-arch",
      title: "Fil rangé",
      archived: true,
    });
    expect(branches.map((b) => b.state)).toEqual([
      "merged",
      "merged",
      "merged",
      "unmerged",
      "inUse",
      "inUse",
    ]);
  });

  it("handles moonagentic/* fallback, re-checks before deleting, and honors mergedHeads", async () => {
    // Repo with an existing `moon` branch falls back to `moonagentic/*`.
    const r1 = newRepo(path.join(cleanup.dir("moonagentic-branches-"), "repo"));
    git(r1, "branch", "moon");
    branchWith(r1, "moonagentic/fait-aaaaaa", "a.txt");
    git(r1, "merge", "-q", "--no-ff", "-m", "merge a", "moonagentic/fait-aaaaaa");
    expect((await projectBranches(r1, [])).branches.map((b) => [b.name, b.state])).toEqual([
      ["moonagentic/fait-aaaaaa", "merged"],
    ]);
    expect((await deleteMergedBranches(r1, [], ["moonagentic/fait-aaaaaa"])).deleted).toEqual([
      "moonagentic/fait-aaaaaa",
    ]);
    expect(branchList(r1)).toEqual(["main", "moon"]);

    // Deletes only branches still merged and unused at confirmation time.
    const root = cleanup.dir("moonagentic-branches-");
    const repo = newRepo(path.join(root, "repo"));
    branchWith(repo, "moon/merged-aaaaaa", "a.txt");
    git(repo, "merge", "-q", "--no-ff", "-m", "merge a", "moon/merged-aaaaaa");
    branchWith(repo, "moon/later-bbbbbb", "b.txt");
    git(repo, "merge", "-q", "--no-ff", "-m", "merge b", "moon/later-bbbbbb");
    git(repo, "branch", "moon/live-cccccc");
    git(repo, "worktree", "add", "-q", "-b", "moon/wt-eeeeee", path.join(root, "wt"));
    git(repo, "checkout", "-q", "moon/later-bbbbbb");
    writeFileSync(path.join(repo, "b2.txt"), "encore\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "more on b");
    git(repo, "checkout", "-q", "main");
    const owners: BranchOwner[] = [{ id: "t", title: "Fil", branch: "moon/live-cccccc" }];
    const result = await deleteMergedBranches(repo, owners, [
      "moon/merged-aaaaaa",
      "moon/later-bbbbbb",
      "moon/live-cccccc",
      "moon/nope-dddddd",
      "moon/wt-eeeeee",
      "main",
    ]);
    expect(result.deleted).toEqual(["moon/merged-aaaaaa"]);
    expect(Object.fromEntries(result.kept.map((k) => [k.name, k.reason]))).toEqual({
      "moon/later-bbbbbb": expect.stringMatching(/pas fusionné/),
      "moon/live-cccccc": expect.stringMatching(/fil travaille/),
      "moon/nope-dddddd": expect.stringMatching(/n'existe plus/),
      "moon/wt-eeeeee": expect.stringMatching(/dossier de travail/),
      main: expect.stringMatching(/n'existe plus/),
    });
    expect(branchList(repo)).toEqual([
      "main",
      "moon/later-bbbbbb",
      "moon/live-cccccc",
      "moon/wt-eeeeee",
    ]);

    // Deletes a branch matching mergedHeads without touching unrelated or moved-ahead branches.
    const r3 = newRepo(path.join(cleanup.dir("moonagentic-branches-"), "repo"));
    git(r3, "branch", "moon/unrelated-111111");
    git(r3, "checkout", "-q", "-b", "moon/merged-gh-222222");
    writeFileSync(path.join(r3, "gh.txt"), "squash merged\n");
    git(r3, "add", "-A");
    git(r3, "commit", "-q", "-m", "gh work");
    const mergedSha = git(r3, "rev-parse", "HEAD");
    git(r3, "checkout", "-q", "-b", "moon/moved-gh-333333");
    writeFileSync(path.join(r3, "more.txt"), "extra commit\n");
    git(r3, "add", "-A");
    git(r3, "commit", "-q", "-m", "after merge");
    git(r3, "checkout", "-q", "main");
    const gh = await deleteMergedBranches(
      r3,
      [],
      ["moon/merged-gh-222222", "moon/moved-gh-333333"],
      { "moon/merged-gh-222222": mergedSha, "moon/moved-gh-333333": mergedSha },
    );
    expect(gh.deleted).toEqual(["moon/merged-gh-222222"]);
    expect(gh.kept).toEqual([
      { name: "moon/moved-gh-333333", reason: "Elle a du travail qui n'est pas fusionné." },
    ]);
    expect(branchList(r3)).toContain("moon/unrelated-111111");
    expect(branchList(r3)).not.toContain("moon/merged-gh-222222");
  });

  it("counts a branch merged on the remote as merged while local main is behind", async () => {
    const root = cleanup.dir("moonagentic-branches-");
    const origin = newRepo(path.join(root, "origin"));
    git(root, "clone", "-q", origin, "repo");
    const repo = path.join(root, "repo");
    gitIdentity(repo);
    branchWith(repo, "moon/pr-aaaaaa", "a.txt");
    git(repo, "push", "-q", "origin", "moon/pr-aaaaaa");
    git(origin, "merge", "-q", "--no-ff", "-m", "Merge pull request #1", "moon/pr-aaaaaa");

    const { targets, branches } = await projectBranches(repo, []);
    expect(targets).toEqual(["main", "origin/main"]);
    expect(branches).toMatchObject([{ name: "moon/pr-aaaaaa", state: "merged", ahead: 0 }]);
  });
});

describe("cleaning a project's branches from the page", { timeout: 40_000 }, () => {
  it("keeps live branches, restores archived threads after branch deletion, and rejects non-git projects", async () => {
    const root = cleanup.dir("moonagentic-branches-");
    const repo = newRepo(path.join(root, "repo"));
    const store = new Store(":memory:");
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(root, "worktrees"),
    });
    cleanup.first(async () => {
      await hub.close();
      store.close();
    });
    const projectId = hub.createProject("demo", repo);
    const plainId = hub.createProject("plain", root);
    const client = new TestClient();
    await expect(
      hub.handle(client, { type: "project.branches", requestId: "r0", projectId: plainId }),
    ).rejects.toThrow(/pas un dépôt git/);

    const start = (text: string) =>
      hub.createThread({
        projectId,
        agentId: "demo",
        permissionMode: "full",
        isolated: true,
        text,
      });
    const archivedId = start("Premier");
    const liveId = start("Second");
    await Promise.all([hub.whenIdle(archivedId), hub.whenIdle(liveId)]);
    const archived = store.getThread(archivedId)!.workspace!;
    const live = store.getThread(liveId)!.workspace!;
    writeFileSync(path.join(archived.path, "brouillon.txt"), "pas commité\n");
    await hub.setArchived(archivedId, true);

    await hub.handle(client, { type: "project.branches", requestId: "r1", projectId });
    const listed = client.last("projectBranches") as Extract<
      ServerMessage,
      { type: "projectBranches" }
    >;
    expect(listed).toMatchObject({ requestId: "r1", targets: ["main"] });
    const byName = Object.fromEntries(listed.branches.map((b) => [b.name, b]));
    expect(byName[archived.branch]).toMatchObject({
      state: "merged",
      thread: { id: archivedId, archived: true },
    });
    expect(byName[live.branch]).toMatchObject({ state: "inUse", thread: { id: liveId } });

    await hub.handle(client, {
      type: "project.deleteBranches",
      requestId: "r2",
      projectId,
      branches: [archived.branch, live.branch],
    });
    expect(client.last("branchesDeleted")).toMatchObject({
      requestId: "r2",
      deleted: [archived.branch],
      kept: [{ name: live.branch }],
    });
    expect(branchList(repo)).not.toContain(archived.branch);

    await hub.setArchived(archivedId, false);
    expect(branchList(repo)).toContain(archived.branch);
    expect(existsSync(archived.path)).toBe(true);
    expect(readFileSync(path.join(archived.path, "brouillon.txt"), "utf8")).toMatch(/pas commité/);
  });
});
