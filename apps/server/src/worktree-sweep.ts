// Folders left in the worktrees folder that no thread holds any more: a review cut short by a
// stop, a thread whose deletion was interrupted. Nothing in the app reaches them, yet each
// is a whole copy of its project, so they would fill the disk of a server left on for months.
import { existsSync, readFileSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { git, REMOVING_PREFIX, removeWorktree, saveCheckpoint, worktreeRepo } from "./git.ts";

/**
 * A folder this recent is left alone: a thread may be making it right now, before it is
 * written down as the thread's.
 */
export const SWEEP_MIN_AGE_MS = 60 * 60_000;

/** The ref an orphan folder's files are kept under before it goes, in its repository. */
export const orphanRef = (name: string, now: number) => `refs/moonagentic/orphans/${name}-${now}`;

/** How long an orphan folder's files stay kept in its repository, once it went. */
export const ORPHAN_KEEP_MS = 30 * 24 * 60 * 60_000;

/**
 * Drops the refs that kept orphan folders' files in the repository for longer than `keep`:
 * each holds a whole copy of the folder's files, its ignored ones too. Gives those dropped.
 */
export async function dropOldOrphans(
  repo: string,
  now = Date.now(),
  keep = ORPHAN_KEEP_MS,
): Promise<string[]> {
  const refs = (
    await git(repo, ["for-each-ref", "--format=%(refname)", "refs/moonagentic/orphans/"])
  )
    .split("\n")
    .filter(Boolean);
  const dropped: string[] = [];
  for (const ref of refs) {
    const at = Number(/-(\d+)$/.exec(ref)?.[1]);
    if (!Number.isFinite(at) || now - at < keep) continue;
    await git(repo, ["update-ref", "-d", ref]);
    dropped.push(ref);
  }
  return dropped;
}

/** True when the folder's `.git` file points at a repository still on disk. */
function repositoryLeft(folder: string): boolean {
  try {
    const gitdir = /^gitdir:\s*(.+)$/m.exec(readFileSync(path.join(folder, ".git"), "utf8"))?.[1];
    return !!gitdir && existsSync(path.resolve(folder, gitdir.trim()));
  } catch {
    // No `.git` file at all, or a `.git` folder: a folder made by hand, not by git worktree.
    return existsSync(path.join(folder, ".git"));
  }
}

/** How a name compares on this system: Windows does not tell `A` from `a`. */
const key = (name: string) => (process.platform === "win32" ? name.toLowerCase() : name);

/**
 * Removes the folders of `dir` that `held` does not give (names of the folders threads hold,
 * asked again for each folder; undefined when that cannot be told, and then none goes) and
 * that have not changed for `minAge`. A worktree's files, uncommitted ones included, are kept
 * first in its repository under `orphanRef`, so nothing is lost; one that cannot be kept
 * stays where it is. Gives the names removed.
 */
export async function sweepWorktrees(
  dir: string,
  held: () => Iterable<string> | undefined,
  now = Date.now(),
  minAge = SWEEP_MIN_AGE_MS,
): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const names = held();
    // Undefined: which folders threads hold cannot be told now, so none is free.
    if (!names || [...names].some((name) => key(name) === key(entry.name))) continue;
    const folder = path.join(dir, entry.name);
    try {
      // Leftover sibling folder from an interrupted deferred deletion (already archived or
      // deleted): remove directly without waiting `minAge` or saving an orphan checkpoint.
      if (entry.name.startsWith(REMOVING_PREFIX)) {
        await rm(folder, { recursive: true, force: true, maxRetries: 3 });
        removed.push(entry.name);
        continue;
      }
      if (now - (await stat(folder)).mtimeMs < minAge) continue;
      const repo = await worktreeRepo(folder);
      if (repo) {
        await saveCheckpoint(folder, orphanRef(entry.name, now), true);
        await removeWorktree(repo, folder);
      } else if (repositoryLeft(folder)) {
        // Its repository is there but git did not answer for it: it is kept for next time.
        continue;
      } else {
        // No repository holds it (a folder cut short while being made, or a project
        // deleted from disk): there is nothing git could keep.
        // Without blocking: an old project's copy can hold a whole node_modules.
        await rm(folder, { recursive: true, force: true, maxRetries: 3 });
      }
      removed.push(entry.name);
    } catch (error) {
      console.error(`Copie de travail orpheline laissée en place : ${folder}`, error);
    }
  }
  return removed;
}
