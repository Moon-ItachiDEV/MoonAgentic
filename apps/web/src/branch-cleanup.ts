// How « Nettoyer les branches » words what it found and what it did.
import { projectText, projectCount } from "./i18n/messages/project.ts";
import { count } from "./i18n/text.ts";
import type { MoonBranch } from "@moonagentic/protocol";

export const branches = (n: number) => count("branches", n, n);
const commits = (n: number) => count("commits", n, n);

/** Why a branch that is listed cannot go, or what it was made for. */
export function branchNote(branch: MoonBranch): string {
  const thread = branch.thread
    ? projectText("titled", branch.thread.title) +
      (branch.thread.archived ? projectText("archived") : "")
    : undefined;
  if (branch.state === "inUse") {
    return thread ? projectText("threadWorking", thread) : projectText("openWorkingFolder");
  }
  if (branch.state === "unmerged") {
    const ahead = branch.ahead
      ? projectCount("notMerged", branch.ahead, commits(branch.ahead))
      : projectText("notMerged2");
    return thread ? projectText("thread", ahead, thread) : ahead;
  }
  return thread ? projectText("thread2", thread) : projectText("noThreadUses");
}

/** The line after a deletion: how many went, and how many stayed. */
export function deletedLine(deleted: number, kept: number): string {
  const gone = projectCount("branchesDeleted", deleted, deleted);
  if (!kept) return `${gone}.`;
  const stayed = projectCount("branchesKept", kept, kept);
  return deleted
    ? projectText("deletedAndKept", gone, stayed)
    : projectText("nothingDeleted", stayed);
}
