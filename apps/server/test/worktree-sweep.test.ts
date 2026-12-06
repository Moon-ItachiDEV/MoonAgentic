import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { samePath, worktreeRepo } from "../src/git.ts";
import { orphanRef, sweepWorktrees } from "../src/worktree-sweep.ts";
import { git, initGitRepo, useCleanup, writeFiles } from "./helpers.ts";

const cleanup = useCleanup();

function setup() {
  const root = cleanup.dir("moonagentic-sweep-");
  const repo = path.join(root, "projet");
  initGitRepo(repo);
  const worktrees = path.join(root, "data", "worktrees");
  mkdirSync(worktrees, { recursive: true });
  const add = (name: string) => {
    const dest = path.join(worktrees, name);
    git(repo, "worktree", "add", "-q", "-b", `fil-${name}`, dest);
    return dest;
  };
  return { root, repo, worktrees, add };
}

describe("worktree sweep", () => {
  it("sweeps orphan worktrees while saving orphan refs, keeps fresh/held/nested repos, and cleans .removing-*", async () => {
    const { repo, worktrees, add } = setup();
    const orphan = add("aaaa1111");
    writeFileSync(path.join(orphan, "pas-commité.txt"), "travail en cours\n");
    const held = add("bbbb2222");

    // Recent worktree is untouched (< 1h), while stale .removing-* is removed immediately.
    writeFiles(worktrees, {
      ".removing-old11111-deadbeef/node_modules/a.js": "1\n",
      ".removing-cur22222-cafebabe/a.js": "2\n",
    });
    expect(await sweepWorktrees(worktrees, () => [".removing-cur22222-cafebabe"])).toEqual([
      ".removing-old11111-deadbeef",
    ]);
    expect(existsSync(path.join(worktrees, ".removing-old11111-deadbeef"))).toBe(false);
    expect(existsSync(path.join(worktrees, ".removing-cur22222-cafebabe"))).toBe(true);
    expect(existsSync(orphan)).toBe(true);
    expect(git(repo, "for-each-ref", "refs/moonagentic/orphans/")).toBe("");

    // Standalone repo inside worktrees and plain subdirs inside a repo are never treated as worktrees.
    const own = path.join(worktrees, "1234abcd");
    initGitRepo(own, { "notes.txt": "à moi\n" });
    const plain = path.join(repo, "data", "worktrees", "ffff6666");
    mkdirSync(plain, { recursive: true });
    expect(await worktreeRepo(own)).toBeUndefined();
    expect(await worktreeRepo(plain)).toBeUndefined();
    const found = await worktreeRepo(held);
    expect(found).toBe(path.resolve(found!));
    expect(samePath(found!, repo)).toBe(true);

    // After min-age: removes orphan worktree (saving uncommitted files to orphanRef) and half-made dir,
    // re-checking held IDs between entries.
    const halfMade = path.join(worktrees, "dddd4444");
    mkdirSync(path.join(halfMade, "src"), { recursive: true });
    writeFileSync(path.join(worktrees, "note.txt"), "ignorer\n");
    const nestedErr = add("cccc3333");
    initGitRepo(path.join(nestedErr, "sub"), { "x.txt": "x\n" });
    add("eeee5555");
    const now = Date.now() + 2 * 60 * 60_000;
    let asked = 0;
    const removed = await sweepWorktrees(
      worktrees,
      () => {
        asked++;
        const base = ["bbbb2222", ".removing-cur22222-cafebabe"];
        return asked > 1 ? [...base, "eeee5555"] : base;
      },
      now,
    );
    expect(removed.sort()).toEqual(["aaaa1111", "dddd4444"]);
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(halfMade)).toBe(false);
    expect(existsSync(nestedErr)).toBe(true);
    expect(existsSync(path.join(worktrees, "note.txt"))).toBe(true);
    expect(existsSync(held)).toBe(true);
    expect(existsSync(path.join(worktrees, "eeee5555"))).toBe(true);
    expect(existsSync(path.join(own, "notes.txt"))).toBe(true);
    expect(git(repo, "worktree", "list")).not.toContain("aaaa1111");
    const tree = git(repo, "rev-parse", orphanRef("aaaa1111", now));
    expect(git(repo, "show", `${tree}:pas-commité.txt`)).toBe("travail en cours");
    expect(git(repo, "branch", "--list", "fil-aaaa1111")).toContain("fil-aaaa1111");
  });
});
