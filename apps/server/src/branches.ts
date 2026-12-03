// « Nettoyer les branches »: the `moon/*` branches MoonAgentic made for threads pile up in the
// project's repository once their work is merged. This lists them, and deletes the merged
// ones the user picked, each looked at again just before it goes.
import type { MoonBranch } from "@moonagentic/protocol";
import {
  branchRevision,
  checkedOutBranches,
  commitsAhead,
  currentBranch,
  deleteBranch,
  mergedInto,
  moonBranchRefs,
  syncTarget,
} from "./git.ts";

/** A thread that has a branch of its own, as the listing needs it. */
export interface BranchOwner {
  id: string;
  title: string;
  archived?: boolean;
  locked?: boolean;
  branch: string;
}

/** How many branches are looked at together: each one costs a few git commands. */
const AT_ONCE = 8;

export async function eachAtMost<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>) {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * What the branches are compared with: the branch the project's folder is on, and its copy on
 * the remote when that one is ahead (a pull request merged on GitHub).
 */
async function targetsOf(dir: string): Promise<string[]> {
  const branch = await currentBranch(dir);
  if (!branch) return ["HEAD"];
  return [...new Set([branchRevision(branch), await syncTarget(dir, branch)])];
}

const ORDER: Record<MoonBranch["state"], number> = { merged: 0, unmerged: 1, inUse: 2 };

/**
 * Every `moon/*` branch of the repository, merged ones first. A branch is in use while a
 * worktree has it, or a thread not in the archive works on it: it would come back without
 * its commits otherwise. An archived thread's files come back from its archive.
 */
export async function projectBranches(
  dir: string,
  owners: BranchOwner[],
): Promise<{ targets: string[]; branches: MoonBranch[] }> {
  const [targets, refs, checkedOut] = await Promise.all([
    targetsOf(dir),
    moonBranchRefs(dir),
    checkedOutBranches(dir),
  ]);
  const lockedBranches = new Set(owners.filter((o) => o.locked).map((o) => o.branch));
  const visibleRefs = refs.filter((ref) => !lockedBranches.has(ref.name));
  const branches = await eachAtMost(visibleRefs, AT_ONCE, async (ref): Promise<MoonBranch> => {
    const owner = owners.find((o) => o.branch === ref.name);
    const thread = owner && {
      id: owner.id,
      title: owner.title,
      ...(owner.archived ? { archived: true } : {}),
    };
    const base = { name: ref.name, at: ref.at, ...(thread ? { thread } : {}) };
    let merged = false;
    for (const target of targets) {
      if (await mergedInto(dir, ref.name, target)) {
        merged = true;
        break;
      }
    }
    const ahead = merged ? 0 : await commitsAhead(dir, ref.name, targets.at(-1)!);
    const inUse = checkedOut.has(ref.name) || (!!owner && !owner.archived);
    return { ...base, state: inUse ? "inUse" : merged ? "merged" : "unmerged", ahead };
  });
  branches.sort((a, b) => ORDER[a.state] - ORDER[b.state] || b.at - a.at);
  return { targets, branches };
}

/**
 * Deletes the branches named, each only when still merged and unused: the page's list may be
 * minutes old, and a name it sends is never trusted alone. Inspects only the requested branches
 * and skips remote sync / merge-base checks when `mergedHeads` already matches the branch commit.
 */
export async function deleteMergedBranches(
  dir: string,
  owners: BranchOwner[],
  names: string[],
  /**
   * The last commit of each branch whose pull request GitHub merged: a branch still on it is
   * merged even when the project's folder has not fetched that merge yet.
   */
  mergedHeads: Record<string, string> = {},
): Promise<{ deleted: string[]; kept: { name: string; reason: string }[] }> {
  const uniqueNames = [...new Set(names)];
  if (!uniqueNames.length) return { deleted: [], kept: [] };
  const [refs, checkedOut] = await Promise.all([moonBranchRefs(dir), checkedOutBranches(dir)]);
  const lockedBranches = new Set(owners.filter((o) => o.locked).map((o) => o.branch));
  const refByName = new Map(refs.map((r) => [r.name, r]));
  const ownerByBranch = new Map<string, BranchOwner>();
  for (const owner of owners) {
    const existing = ownerByBranch.get(owner.branch);
    // Prefer a live (unarchived) owner when multiple threads reference the same branch name.
    if (!existing || (existing.archived && !owner.archived)) {
      ownerByBranch.set(owner.branch, owner);
    }
  }

  const deleted: string[] = [];
  const kept: { name: string; reason: string }[] = [];
  const toCheckMerge: string[] = [];
  const readyToDelete: string[] = [];

  for (const name of uniqueNames) {
    const ref = refByName.get(name);
    if (!ref || lockedBranches.has(name)) {
      kept.push({ name, reason: "Cette branche n'existe plus." });
      continue;
    }
    const owner = ownerByBranch.get(name);
    const inUse = checkedOut.has(name) || (!!owner && !owner.archived);
    if (inUse) {
      kept.push({
        name,
        reason:
          owner && !owner.archived
            ? "Un fil travaille encore dessus."
            : "Elle est ouverte dans un dossier de travail.",
      });
      continue;
    }
    if (mergedHeads[name] && ref.commit === mergedHeads[name]) {
      readyToDelete.push(name);
    } else {
      toCheckMerge.push(name);
    }
  }

  if (toCheckMerge.length) {
    const targets = await targetsOf(dir);
    const checked = await eachAtMost(toCheckMerge, AT_ONCE, async (name) => {
      for (const target of targets) {
        if (await mergedInto(dir, name, target)) return { name, merged: true };
      }
      return { name, merged: false };
    });
    for (const item of checked) {
      if (item.merged) readyToDelete.push(item.name);
      else kept.push({ name: item.name, reason: "Elle a du travail qui n'est pas fusionné." });
    }
  }

  for (const name of readyToDelete) {
    try {
      await deleteBranch(dir, name);
      deleted.push(name);
    } catch (error) {
      kept.push({ name, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { deleted, kept };
}
