import { execFile, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { readdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ReviewFile } from "@moonagentic/protocol";
import { findOnPath } from "./agents.ts";
import { GIT_QUIET, gitQuietEnv } from "./git-own.ts";
import { type GithubAccount, githubAccount } from "./github-account.ts";
import { githubGitAuth } from "./github.ts";

const MAX_PATCH_LINES = 2000;
/** The review lists at most this many files; the rest are only counted. */
export const MAX_REVIEW_FILES = 1000;
/** Past this many diff lines in all, the next files are listed without their diff. */
const MAX_REVIEW_LINES = 20_000;

/** No one can answer a password prompt from here, so git and gh fail instead of waiting. */
const NO_PROMPT = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GH_PROMPT_DISABLED: "1" };

/** A push or a call to GitHub that hangs on the network gives up, so its thread is freed. */
const NETWORK_TIMEOUT_MS = 5 * 60_000;
/**
 * A local git command waiting on a lock, a full disk or a stuck file system gives up too:
 * a thread or a review waiting on it would otherwise wait for good. Generous, as a first
 * `git add -A` in a big repository can take a while.
 */
export const LOCAL_TIMEOUT_MS = 2 * 60_000;

/** What a git command that was given up on is said to have done. */
const NO_ANSWER = "git n'a pas répondu à temps.";

/** Git calls slower than this are reported to performance diagnostics (subcommand only). */
const SLOW_GIT_MS = 3_000;
let slowGitListener: ((subcommand: string, ms: number) => void) | undefined;

/** Registers a listener notified when a git command takes longer than SLOW_GIT_MS. */
export function setSlowGitListener(
  listener: ((subcommand: string, ms: number) => void) | undefined,
): void {
  slowGitListener = listener;
}

function gitSubcommand(args: string[]): string {
  for (const arg of args) {
    if (!arg.startsWith("-")) return arg.slice(0, 32);
  }
  return "git";
}

export function git(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
  timeout = LOCAL_TIMEOUT_MS,
): Promise<string> {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...GIT_QUIET, ...args],
      {
        cwd,
        env: { ...process.env, ...NO_PROMPT, ...env },
        maxBuffer: 256 * 1024 * 1024,
        timeout,
        // No console window flashes up on Windows at each git command.
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const elapsed = Date.now() - startedAt;
        if (elapsed >= SLOW_GIT_MS) slowGitListener?.(gitSubcommand(args), elapsed);
        if (error?.killed && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
          reject(new Error(NO_ANSWER, { cause: error }));
        else if (error) reject(new Error(stderr.trim() || error.message, { cause: error }));
        else resolve(stdout);
      },
    );
  });
}

/** Grace period after SIGTERM before SIGKILL and forced settlement in `gitStream`. */
const STREAM_KILL_MS = 2_000;

/**
 * Runs git and hands `take` what it writes as it comes, a piece at a time: an output of
 * hundreds of megabytes is never held whole, and the server answers between two pieces.
 */
function gitStream(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv | undefined,
  take: (text: string) => void,
  timeout = LOCAL_TIMEOUT_MS,
): Promise<void> {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...GIT_QUIET, ...args], {
      cwd,
      env: { ...process.env, ...NO_PROMPT, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let failed: Error | undefined;
    let stderr = "";
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      const elapsed = Date.now() - startedAt;
      if (elapsed >= SLOW_GIT_MS) slowGitListener?.(gitSubcommand(args), elapsed);
      if (error) reject(error);
      else resolve();
    };
    const abort = (error: Error) => {
      failed ??= error;
      child.kill();
      if (killTimer) return;
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // already gone
        }
        child.stdout.destroy();
        child.stderr.destroy();
        settle(failed);
      }, STREAM_KILL_MS);
      killTimer.unref();
    };
    const timer = setTimeout(() => abort(new Error(NO_ANSWER)), timeout);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text: string) => {
      if (failed) return;
      try {
        take(text);
      } catch (error) {
        abort(error instanceof Error ? error : new Error(String(error)));
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (text: string) => {
      if (stderr.length < 64_000) stderr += text;
    });
    child.on("error", (error) => settle(failed ?? error));
    child.on("close", (code, signal) => {
      if (failed) settle(failed);
      else if (code !== 0) {
        const why = code !== null ? `code ${code}` : `signal ${signal ?? "inconnu"}`;
        settle(new Error(stderr.trim() || `git a échoué (${why}).`));
      } else settle();
    });
  });
}

/**
 * Hands `take` the bytes of each blob as git stores them, in order, read by one
 * `git cat-file --batch`: a blob is held once, whole, and never copied piece by piece.
 */
function readBlobs(
  cwd: string,
  blobs: string[],
  take: (n: number, bytes: Buffer) => void,
  timeout = LOCAL_TIMEOUT_MS,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...GIT_QUIET, "cat-file", "--batch"], {
      cwd,
      env: { ...process.env, ...NO_PROMPT },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let failed: Error | undefined;
    let settled = false;
    let stderr = "";
    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const fail = (error: Error) => {
      failed ??= error;
      child.kill();
    };
    const timer = setTimeout(() => fail(new Error(NO_ANSWER)), timeout);
    /** What came and is not read yet, and how many bytes it makes. */
    let parts: Buffer[] = [];
    let have = 0;
    /** The size of the blob being read, once its header line is; undefined before. */
    let size: number | undefined;
    let n = 0;
    /** What came, in one piece: copied only when it came in several. */
    const joined = () => (parts.length === 1 ? parts[0]! : Buffer.concat(parts, have));
    const keepFrom = (all: Buffer, at: number) => {
      const rest = all.subarray(at);
      parts = rest.length ? [rest] : [];
      have = rest.length;
    };
    child.stdout.on("data", (chunk: Buffer) => {
      if (failed) return;
      parts.push(chunk);
      have += chunk.length;
      try {
        for (;;) {
          if (size === undefined) {
            const all = joined();
            const end = all.indexOf(10);
            if (end < 0) return keepFrom(all, 0);
            // `<hash> blob <size>`, or `<hash> missing`.
            const head = all.subarray(0, end).toString("utf8").split(" ");
            if (head[1] !== "blob" || !/^\d+$/.test(head[2] ?? "")) {
              throw new Error(`git cat-file : ${head.join(" ")}`);
            }
            size = Number(head[2]);
            keepFrom(all, end + 1);
          }
          // The blob, then the newline that ends it.
          if (have < size + 1) return;
          const all = joined();
          take(n++, all.subarray(0, size));
          keepFrom(all, size + 1);
          size = undefined;
        }
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (text: string) => {
      if (stderr.length < 64_000) stderr += text;
    });
    // Gone before reading all it was asked: the error says why, from `close`.
    child.stdin.on("error", () => {});
    child.stdin.end(blobs.map((blob) => `${blob}\n`).join(""));
    child.on("error", (error) => settle(failed ?? error));
    child.on("close", (code) => {
      if (failed) settle(failed);
      else if (code !== 0) settle(new Error(stderr.trim() || `git cat-file a échoué (${code}).`));
      else if (n !== blobs.length) settle(new Error("git cat-file n'a pas tout lu."));
      else settle();
    });
  });
}

/**
 * Quick filesystem pre-check: walks up from `dir` looking for a `.git` entry. When `GIT_DIR` is
 * not forced in the environment, a folder with no `.git` ancestor cannot be inside a git work tree,
 * saving a `git` subprocess spawn for non-git projects (such as Discussions).
 */
function hasDotGitAncestor(dir: string): boolean {
  let current = path.resolve(dir);
  for (;;) {
    if (existsSync(path.join(current, ".git"))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/**
 * True when the folder sits inside a git work tree with at least one commit, which a
 * thread's branch starts from (and git is installed).
 */
export function isGitRepo(dir: string): boolean {
  if (!process.env.GIT_DIR && !hasDotGitAncestor(dir)) return false;
  try {
    const out = execFileSync(
      "git",
      [...GIT_QUIET, "rev-parse", "--is-inside-work-tree", "--verify", "--quiet", "HEAD"],
      { cwd: dir, stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, windowsHide: true },
    );
    return out.toString().startsWith("true");
  } catch {
    return false;
  }
}

/** Async counterpart of {@link isGitRepo} used to warm project git state without blocking startup. */
export async function isGitRepoAsync(dir: string): Promise<boolean> {
  if (!process.env.GIT_DIR && !hasDotGitAncestor(dir)) return false;
  try {
    const out = await git(
      dir,
      ["rev-parse", "--is-inside-work-tree", "--verify", "--quiet", "HEAD"],
      undefined,
      10_000,
    );
    return out.startsWith("true");
  } catch {
    return false;
  }
}

/**
 * Where threads' branches go: `moon/`, or `moonagentic/` in a repository whose own branch
 * named `moon` leaves no room for `moon/…` (git keeps each branch as a file named by it).
 */
export const BRANCH_PREFIXES = ["moon", "moonagentic"] as const;

/** A branch name a person can read: `moon/<title words>-<short id>`. */
export function branchName(
  title: string,
  id: string,
  idLength = 6,
  prefix: (typeof BRANCH_PREFIXES)[number] = "moon",
): string {
  const slug = title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return `${prefix}/${slug ? `${slug}-` : ""}${id.slice(0, idLength)}`;
}

/** The repository's branch names, in lower case, to tell which new names it can take. */
export async function takenBranchNames(dir: string): Promise<Set<string>> {
  const out = await git(dir, ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/"]);
  return new Set(
    out
      .split(/\r?\n/)
      .filter(Boolean)
      .map((name) => name.toLowerCase()),
  );
}

/**
 * Whether a branch of that name can be made among `taken`: none has it, and none is in its
 * way. Git keeps a branch as a file named by it: `moon/x` cannot be made beside a branch
 * `moon`, nor `moon` beside `moon/x`; on Windows and macOS two names differing by case only
 * are one file.
 */
export function branchNameFree(taken: Set<string>, name: string): boolean {
  const lower = name.toLowerCase();
  if (taken.has(lower)) return false;
  const parts = lower.split("/");
  for (let i = 1; i < parts.length; i++) if (taken.has(parts.slice(0, i).join("/"))) return false;
  for (const other of taken) if (other.startsWith(`${lower}/`)) return false;
  return true;
}

/**
 * Where a thread's branch starts: the repository's current commit and branch, and where the
 * project folder sits in the repository when it is not its root.
 */
export async function worktreeStart(
  projectDir: string,
): Promise<{ base: string; baseBranch?: string; subdir?: string }> {
  const [base = "", head = "", rawPrefix = ""] = (
    await git(projectDir, ["rev-parse", "HEAD", "--abbrev-ref", "HEAD", "--show-prefix"])
  ).split(/\r?\n/);
  const subdir = rawPrefix.trim().replace(/\/$/, "");
  const cleanHead = head.trim();
  return {
    base: base.trim(),
    ...(cleanHead && cleanHead !== "HEAD" ? { baseBranch: cleanHead } : {}),
    ...(subdir ? { subdir } : {}),
  };
}

export const branchExists = (dir: string, branch: string): Promise<boolean> =>
  git(dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );

/**
 * Why `dir` is not known to be the top of a git work tree, or undefined when it is one. Git
 * failing is a reason like another: it says nothing of the folder, least of all that it is
 * to be made again.
 */
async function notWorktreeRoot(dir: string): Promise<string | undefined> {
  try {
    const top = (await git(dir, ["rev-parse", "--show-toplevel"])).trim();
    return samePath(top, dir) ? undefined : `git le range dans ${top}`;
  } catch (error) {
    return (error instanceof Error ? error.message : String(error)).split("\n")[0]!;
  }
}

/** Whether something is at `dir` that removing it would lose: anything but an empty folder. */
function holdsFiles(dir: string): boolean {
  try {
    return readdirSync(dir).length > 0;
  } catch (error) {
    // A file by that name, a folder that cannot be read: it is there, and not ours to judge.
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/**
 * Whether two paths name the same folder. Windows may give a folder by its short 8.3 name
 * (`C:\Users\RUNNER~1\…`, as the temp folder often is) where git gives the long one: only
 * the system's own `realpath` turns one into the other, and Windows paths ignore case.
 */
export function samePath(a: string, b: string): boolean {
  const [x, y] = [realpathSync.native(a), realpathSync.native(b)];
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/**
 * Canonical filesystem path, resolving symlinks through the deepest existing ancestor when
 * the target path does not exist yet (e.g. a destination about to be cloned).
 */
export function canonicalPath(target: string): string {
  const resolved = path.resolve(target);
  const tail: string[] = [];
  let probe = resolved;
  for (;;) {
    try {
      const real = realpathSync.native(probe);
      const joined = tail.length ? path.join(real, ...tail.reverse()) : real;
      return process.platform === "win32" ? joined.toLowerCase() : joined;
    } catch {
      const parent = path.dirname(probe);
      if (parent === probe) {
        return process.platform === "win32" ? resolved.toLowerCase() : resolved;
      }
      tail.push(path.basename(probe));
      probe = parent;
    }
  }
}

/** True when `child` is the same path as `parent` or sits inside it. */
export function isSameOrInside(child: string, parent: string): boolean {
  const rel = path.relative(canonicalPath(parent), canonicalPath(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** True when two paths are equal or one contains the other (after resolving symlinks). */
export function pathsOverlap(a: string, b: string): boolean {
  return isSameOrInside(a, b) || isSameOrInside(b, a);
}

/** Canonical path of the shared git repository (`.git` common dir) for `dir`, if any. */
export function gitCommonDir(dir: string): string | undefined {
  try {
    const out = execFileSync("git", [...GIT_QUIET, "rev-parse", "--git-common-dir"], {
      cwd: dir,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
      windowsHide: true,
    })
      .toString()
      .trim();
    return out ? canonicalPath(path.resolve(dir, out)) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Canonical `.git` common dir of `dir` only when `dir` itself is the root of its own git
 * work tree (`--show-toplevel` equals `dir`). Folders that merely sit inside a git-tracked
 * parent (such as a versioned home directory) return `undefined`.
 */
export function gitRootCommonDir(dir: string): string | undefined {
  try {
    const lines = execFileSync(
      "git",
      [...GIT_QUIET, "rev-parse", "--show-toplevel", "--git-common-dir"],
      {
        cwd: dir,
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5_000,
        windowsHide: true,
      },
    )
      .toString()
      .trim()
      .split(/\r?\n/);
    const [top, common] = lines;
    if (!top || !common) return undefined;
    if (canonicalPath(top) !== canonicalPath(dir)) return undefined;
    return canonicalPath(path.resolve(dir, common));
  } catch {
    return undefined;
  }
}

/** The worktree change running on each repository, so the next one waits for it. */
const worktreeQueues = new Map<string, Promise<unknown>>();

/**
 * Runs worktree changes on one repository one at a time: coders starting together would
 * otherwise have git prune and add worktrees at once, under the same `.git/worktrees`.
 */
function oneAtATime<T>(repoDir: string, work: () => Promise<T>): Promise<T> {
  const key = path.resolve(repoDir);
  const run = (worktreeQueues.get(key) ?? Promise.resolve()).then(work, work);
  const tail = run.catch(() => undefined);
  worktreeQueues.set(key, tail);
  void tail.then(() => {
    if (worktreeQueues.get(key) === tail) worktreeQueues.delete(key);
  });
  return run;
}

/**
 * Makes sure the thread's worktree is there, on its branch. Safe to run again after a stop
 * at any point: a branch that exists is reused with its commits rather than started over
 * from `base`. A folder that holds files is never made again: it is the worktree, or the
 * call fails and leaves it as it is.
 */
export async function ensureWorktree(
  repoDir: string,
  worktree: string,
  branch: string,
  base: string,
): Promise<void> {
  return oneAtATime(repoDir, () => makeWorktree(repoDir, worktree, branch, base));
}

async function makeWorktree(
  repoDir: string,
  worktree: string,
  branch: string,
  base: string,
): Promise<void> {
  if (holdsFiles(worktree)) {
    // Its files may be all there is of a thread's work not yet committed, and a checkpoint
    // of them needs the same git that just failed: nothing here removes them.
    let why = await notWorktreeRoot(worktree);
    if (why && why !== NO_ANSWER) {
      // What a power cut leaves of git's own notes on the folder (an empty `.git` file) is
      // written again, no file of the thread is touched; then git is asked once more, which
      // is also what a failure that does not last needs.
      await git(repoDir, ["worktree", "repair"]).catch(() => undefined);
      why = await notWorktreeRoot(worktree);
    }
    if (!why) return;
    throw new Error(
      `Le dossier de ce fil (${worktree}) contient des fichiers, mais git ne le reconnaît pas comme sa copie de travail : ${why.replace(/[.\s]+$/, "")}. Rien n'a été effacé. Réessaie ; si l'erreur revient, déplace ce dossier ailleurs pour que le fil reparte de sa branche.`,
    );
  }
  // What git remembers of a folder that is gone, or was never finished, is dropped first.
  await git(repoDir, ["worktree", "prune"]);
  // Only an empty folder is left to remove: `git worktree add` makes its own.
  if (existsSync(worktree)) rmdirSync(worktree);
  if (await branchExists(repoDir, branch)) {
    await git(repoDir, ["worktree", "add", worktree, branch]);
  } else {
    await git(repoDir, ["worktree", "add", "-b", branch, worktree, base]);
  }
}

/**
 * The commit a branch made before MoonAgentic remembered it started from, for a thread whose
 * worktree was made but not recorded: where it leaves the repository's current branch.
 */
export async function forkPoint(repoDir: string, branch: string): Promise<string> {
  return (await git(repoDir, ["merge-base", branch, "HEAD"])).trim();
}

/**
 * The repository a folder is a worktree of, or undefined when it is none: no `.git` of its
 * own, or a repository git no longer finds. A folder inside another repository is not taken
 * for a worktree of it.
 */
export async function worktreeRepo(worktree: string): Promise<string | undefined> {
  // A worktree git made has a `.git` file pointing at its repository; a `.git` folder is a
  // repository of its own, which is nobody's worktree.
  try {
    if (!statSync(path.join(worktree, ".git")).isFile()) return undefined;
  } catch {
    return undefined;
  }
  try {
    const [top, common] = (
      await git(worktree, [
        "rev-parse",
        "--path-format=absolute",
        "--show-toplevel",
        "--git-common-dir",
      ])
    )
      .trim()
      .split(/\r?\n/);
    if (!top || !common || !samePath(top, worktree)) return undefined;
    // Git gives `C:/…` on Windows: the system's own separators, as every other path here.
    const repo = path.resolve(path.basename(common) === ".git" ? path.dirname(common) : common);
    return samePath(repo, worktree) ? undefined : repo;
  } catch {
    return undefined;
  }
}

/** Prefix of temporary sibling folders renamed aside before background deletion. */
export const REMOVING_PREFIX = ".removing-";

/**
 * Grace window to let small deletions settle or permission errors surface synchronously before
 * deferring a heavy `rm` (e.g. `node_modules`) to the background. On Windows `rename` itself
 * rejects locked folders upfront; on POSIX `rename` succeeds even with read-only subdirectories,
 * so we give `rm` a wider window to surface `EACCES` reliably even under heavy CI load.
 */
const DEFER_DELETE_GRACE_MS = process.platform === "win32" ? 50 : 300;

export interface RemoveWorktreeOptions {
  /**
   * When provided, once the worktree has been atomically renamed out of the way and pruned
   * from git, a large background `rm` (e.g. `node_modules`) is handed to this callback so the
   * caller can return immediately while tracking completion for shutdown / sweep safety.
   */
  deferDelete?: (trashName: string, done: Promise<void>) => void;
}

/** Removes the worktree's folder; its branch and commits stay in the repository. */
export function removeWorktree(
  repoDir: string,
  worktree: string,
  options?: RemoveWorktreeOptions,
): Promise<void> {
  return oneAtATime(repoDir, () => dropWorktree(repoDir, worktree, options));
}

function removeError(worktree: string, error: unknown): Error {
  return new Error(
    `Impossible de supprimer la copie de travail ${worktree} : ${error instanceof Error ? error.message : String(error)}. Ferme ce qui l'utilise puis réessaie.`,
  );
}

async function dropWorktree(
  repoDir: string,
  worktree: string,
  options?: RemoveWorktreeOptions,
): Promise<void> {
  if (!existsSync(worktree)) {
    await git(repoDir, ["worktree", "prune"]).catch(() => undefined);
    return;
  }
  const trashName = `${REMOVING_PREFIX}${path.basename(worktree)}-${randomUUID().slice(0, 8)}`;
  const trashPath = path.join(path.dirname(worktree), trashName);
  // Register before `rename()` so a concurrent worktree sweep never mistakes this active
  // `.removing-*` folder for an orphan during the prune/grace window.
  let releaseDeferred: (() => void) | undefined;
  let handedOff = false;
  if (options?.deferDelete) {
    const registered = new Promise<void>((resolve) => {
      releaseDeferred = resolve;
    });
    options.deferDelete(trashName, registered);
  }
  try {
    let renamed = false;
    try {
      await rename(worktree, trashPath);
      renamed = true;
    } catch (error) {
      if (!existsSync(worktree)) {
        await git(repoDir, ["worktree", "prune"]).catch(() => undefined);
        return;
      }
      const code = (error as NodeJS.ErrnoException | null)?.code;
      // On Windows, EPERM/EBUSY on directory rename means a process holds a handle inside it:
      // fail immediately without half-deleting files in place.
      if (process.platform === "win32" && (code === "EPERM" || code === "EBUSY")) {
        throw removeError(worktree, error);
      }
    }
    if (!renamed) {
      // Fallback when rename is unavailable (e.g. unwritable parent directory or cross-device):
      // remove in place and prune git metadata.
      await git(repoDir, ["worktree", "remove", "--force", worktree]).catch(() => undefined);
      if (existsSync(worktree)) {
        try {
          await rm(worktree, { recursive: true, force: true, maxRetries: 3 });
        } catch (error) {
          throw removeError(worktree, error);
        }
      }
      await git(repoDir, ["worktree", "prune"]).catch(() => undefined);
      return;
    }

    // Folder is already atomically moved aside: prune git worktree metadata and delete files
    // concurrently instead of letting `git worktree remove` walk 50 000+ node_modules files.
    const startedAt = Date.now();
    const pruneDone = git(repoDir, ["worktree", "prune"]).catch(() => undefined);
    let rmSettled = false;
    let rmError: unknown;
    const rmDone = rm(trashPath, { recursive: true, force: true, maxRetries: 3 }).then(
      () => {
        rmSettled = true;
      },
      (error) => {
        rmSettled = true;
        rmError = error;
      },
    );

    await pruneDone;
    if (!options?.deferDelete) {
      await rmDone;
      if (rmError !== undefined) {
        await rename(trashPath, worktree).catch(() => undefined);
        throw removeError(worktree, rmError);
      }
      return;
    }

    if (!rmSettled) {
      const remaining = Math.max(0, DEFER_DELETE_GRACE_MS - (Date.now() - startedAt));
      if (remaining > 0) {
        let timer: ReturnType<typeof setTimeout>;
        await Promise.race([
          rmDone,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, remaining);
            timer.unref?.();
          }),
        ]);
        clearTimeout(timer!);
      }
    }

    if (rmSettled) {
      if (rmError !== undefined) {
        // Surface permission / lock failures cleanly (leaving any partial remainder back at
        // `worktree` so the caller's checkpoint recovery sees it as incomplete).
        await rename(trashPath, worktree).catch(() => undefined);
        throw removeError(worktree, rmError);
      }
      return;
    }

    handedOff = true;
    void rmDone
      .then(() => {
        if (rmError !== undefined) {
          console.error(`Suppression différée incomplète de ${trashPath} :`, rmError);
        }
      })
      .finally(() => releaseDeferred?.());
  } finally {
    if (!handedOff) releaseDeferred?.();
  }
}

/** Deletes every ref under `prefix`, such as a thread's checkpoints. */
export async function dropRefs(dir: string, prefix: string): Promise<void> {
  const refs = (await git(dir, ["for-each-ref", "--format=%(refname)", prefix]))
    .split("\n")
    .filter(Boolean);
  for (const ref of refs) await git(dir, ["update-ref", "-d", ref]);
}

/** Said of a folder that is not a repository's top, its own `.git` gone. */
const NOT_ITS_OWN =
  "Ce dossier n'est plus une copie de travail git à lui (son .git manque) : rien n'y a été fait.";

/**
 * Takes a throwaway folder away. On Windows a file just closed can stay locked for a while
 * (antivirus, indexer): git has already answered, so the folder is tried again, then left to
 * the system's temporary files rather than losing that answer.
 */
async function dropScratch(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }).catch(
    () => undefined,
  );
}

/**
 * Runs `work` with a throwaway copy of the folder's index, so its staging area is left alone.
 * Only in a folder at the top of its repository, as a thread's worktree is.
 */
async function withScratchIndex<T>(
  dir: string,
  work: (env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "moonagentic-index-"));
  try {
    const index = path.join(scratch, "index");
    const [top = "", own = ""] = (
      await git(dir, ["rev-parse", "--show-toplevel", "--git-path", "index"])
    ).split(/\r?\n/);
    // A folder that lost its own `.git` (a removal cut short) is no repository: git would take
    // the one around it, the user's own checkout, and act on it.
    if (!top.trim() || canonicalPath(top.trim()) !== canonicalPath(dir)) {
      throw new Error(NOT_ITS_OWN);
    }
    const real = path.resolve(dir, own.trim());
    if (existsSync(real)) {
      copyFileSync(real, index);
      // With the index's own times: git re-reads a file changed in the second the index was
      // written by its age against the index's. A copy made later would take a file rewritten
      // in that second, at the same size, for unchanged.
      const { atime, mtime } = statSync(real);
      utimesSync(index, atime, mtime);
    }
    return await work({ GIT_INDEX_FILE: index });
  } finally {
    await dropScratch(scratch);
  }
}

/** Runs `work` with a file listing `paths`, which git reads with `--pathspec-from-file`. */
async function withPathspecFile<T>(paths: string[], work: (file: string) => Promise<T>) {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "moonagentic-paths-"));
  try {
    const file = path.join(scratch, "paths");
    writeFileSync(file, paths.join("\0"));
    return await work(file);
  } finally {
    await dropScratch(scratch);
  }
}

const pathspecArgs = (file: string) => [`--pathspec-from-file=${file}`, "--pathspec-file-nul"];

/**
 * Everything that changed since `base`, committed or not, new files included. New files
 * are only announced to a scratch index, so opening the review stores nothing in git.
 */
export function reviewChanges(
  dir: string,
  base: string,
  identify = false,
): Promise<{ files: ReviewFile[]; omitted?: number; revision?: string }> {
  return withScratchIndex(dir, async (env) => {
    const untracked = (await git(dir, ["ls-files", "-z", "--others", "--exclude-standard"], env))
      .split("\0")
      .filter(Boolean);
    if (untracked.length) {
      await withPathspecFile(untracked, (file) =>
        git(dir, ["--literal-pathspecs", "add", "--intent-to-add", ...pathspecArgs(file)], env),
      );
    }
    // Never stamp an uncommitted patch with the checks of HEAD. If clean, pin
    // both reads to that commit, even if another process edits the tree meanwhile.
    let revision: string | undefined;
    if (identify && !untracked.length) {
      const head = (await git(dir, ["rev-parse", "--verify", "HEAD"], env).catch(() => "")).trim();
      if (
        head &&
        (await git(
          dir,
          ["diff", "--quiet", "--no-ext-diff", "--no-textconv", head, "--"],
          env,
        ).then(
          () => true,
          () => false,
        ))
      )
        revision = head;
    }
    const compare = revision ? [base, revision, "--"] : [base];
    const numstat = await git(
      dir,
      ["diff", "--numstat", "-z", "-M", "--submodule=short", ...compare],
      env,
    );
    // An external diff tool from the user's config would replace the unified diff, and a
    // text converter named by the repository would be run on each file shown. Read as it
    // comes: a file of 300 MB made more than git's output may hold.
    const patch = new PatchReader(MAX_REVIEW_LINES, MAX_REVIEW_CHARS, MAX_REVIEW_FILES);
    await gitStream(
      dir,
      [
        // Each empty line of context keeps its leading space: the page counts lines by it.
        "-c",
        "diff.suppressBlankEmpty=false",
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "-M",
        "--submodule=short",
        ...compare,
      ],
      env,
      (text) => patch.take(text),
    );
    patch.end();
    const { files, total } = filesOf(numstat, patch.sections, MAX_REVIEW_FILES);
    const omitted = total - files.length;
    return { files, ...(omitted > 0 ? { omitted } : {}), ...(revision ? { revision } : {}) };
  });
}

/** An ignored file heavier than this is not kept with a folder about to go. */
const MAX_KEPT_IGNORED_BYTES = 50 * 1024 * 1024;
/**
 * All the ignored files kept with one folder weigh this at most, the lightest first: keys and
 * local settings are small, and each copy stays in the repository's objects.
 */
export const MAX_KEPT_IGNORED_TOTAL = 100 * 1024 * 1024;

/** Concurrent `readdir` calls while scanning ignored folders for nested git repositories. */
const NESTED_REPO_SCAN_CONCURRENCY = 32;

/**
 * The files an ignore rule names one by one (`.env.local`, `*.log`): local settings, keys,
 * what no command makes again. Also returns the collapsed ignored directories (`node_modules/`,
 * `dist/`, `lib/`) so nested git repository checks can scan only those directories without
 * asking git to enumerate every file inside `node_modules`.
 */
async function ignoredEntries(
  dir: string,
  env: NodeJS.ProcessEnv,
): Promise<{ files: string[]; dirs: string[] }> {
  const listed = await git(
    dir,
    ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"],
    env,
  );
  const rawDirs: string[] = [];
  const files: { entry: string; size: number }[] = [];
  for (const entry of listed.split("\0")) {
    if (!entry) continue;
    if (entry.endsWith("/")) {
      rawDirs.push(entry);
      continue;
    }
    try {
      const found = lstatSync(path.join(dir, entry));
      if ((found.isFile() || found.isSymbolicLink()) && found.size <= MAX_KEPT_IGNORED_BYTES) {
        files.push({ entry, size: found.size });
      }
    } catch {
      // gone since listing
    }
  }
  // The same files always give the same choice: a checkpoint is compared with the folder.
  files.sort((a, b) => a.size - b.size || (a.entry < b.entry ? -1 : a.entry > b.entry ? 1 : 0));
  const kept: string[] = [];
  let total = 0;
  for (const { entry, size } of files) {
    if (total + size > MAX_KEPT_IGNORED_TOTAL) break;
    total += size;
    kept.push(entry);
  }
  // Deduplicate nested ignored prefixes (`vendor/` already covers `vendor/lib/`).
  rawDirs.sort();
  const dirs: string[] = [];
  let prev = "";
  for (const d of rawDirs) {
    if (prev && d.startsWith(prev)) continue;
    dirs.push(d);
    prev = d;
  }
  return { files: kept, dirs };
}

/**
 * Walks collapsed ignored directories looking for nested `.git` entries (files or directories).
 * Skips symlinks and junctions (`dirent.isDirectory()` is false for them) and stops descending
 * into a folder once a nested `.git` is found.
 */
async function findNestedRepositories(dir: string, ignoredDirs: string[]): Promise<string[]> {
  if (!ignoredDirs.length) return [];
  const queue = ignoredDirs.map((d) => d.slice(0, -1));
  const found: string[] = [];
  let head = 0;
  let active = 0;
  await new Promise<void>((resolve) => {
    const pump = () => {
      while (active < NESTED_REPO_SCAN_CONCURRENCY && head < queue.length) {
        const rel = queue[head++]!;
        active += 1;
        void (async () => {
          try {
            const entries = await readdir(path.join(dir, rel), { withFileTypes: true });
            if (entries.some((e) => e.name === ".git")) {
              found.push(rel);
              return;
            }
            for (const entry of entries) {
              if (entry.isDirectory()) queue.push(`${rel}/${entry.name}`);
            }
          } catch {
            // unreadable or vanished
          } finally {
            active -= 1;
            pump();
          }
        })();
      }
      if (active === 0) resolve();
    };
    pump();
  });
  found.sort();
  return found;
}

/**
 * Takes off, in the scratch index `env` names, the flags that keep `git add` from looking at
 * a file there (`skip-worktree`, `assume-unchanged`): what they hide is the folder's too, its
 * deletion included. A file sparse checkout leaves out is not there, and keeps `skip-worktree`.
 */
async function unhide(dir: string, env: NodeJS.ProcessEnv): Promise<void> {
  const skipped: string[] = [];
  const assumed: string[] = [];
  for (const line of (await git(dir, ["ls-files", "-v", "-z"], env)).split("\0")) {
    const tag = line[0];
    const file = line.slice(2);
    if (!file || !tag) continue;
    // A lowercase tag is `assume-unchanged`; `S` (or `s`) is `skip-worktree`.
    if (tag !== tag.toUpperCase()) assumed.push(file);
    if (tag.toUpperCase() === "S" && onDisk(path.join(dir, file))) skipped.push(file);
  }
  // One flag per command: given both, `update-index` takes off the first only.
  for (const part of chunks(skipped)) {
    await git(dir, ["update-index", "--no-skip-worktree", "--", ...part], env);
  }
  for (const part of chunks(assumed)) {
    await git(dir, ["update-index", "--no-assume-unchanged", "--", ...part], env);
  }
}

/** Whether something is at `file`, a link to nothing included. */
function onDisk(file: string): boolean {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

/** Paths given to one git command at a time, short enough for any command line (Windows). */
function chunks(paths: string[], most = 8_000): string[][] {
  const out: string[][] = [];
  let part: string[] = [];
  let length = 0;
  for (const file of paths) {
    if (part.length && length + file.length + 1 > most) {
      out.push(part);
      part = [];
      length = 0;
    }
    part.push(file);
    length += file.length + 1;
  }
  if (part.length) out.push(part);
  return out;
}

/**
 * A line ending git would change on the way in stops no `git add` (`core.safecrlf=true`):
 * the files new to the branch are kept as their bytes are anyway, see `keepNewFilesAsTheyAre`.
 */
const NO_EOL_CHECK = ["-c", "core.safecrlf=false"];

/**
 * The regular files of the index `env` names that the branch's last commit does not hold:
 * made since, staged or not. Before a first commit, all of them.
 */
async function newFiles(
  dir: string,
  env: NodeJS.ProcessEnv,
  headTree?: Promise<string>,
): Promise<{ mode: string; blob: string; file: string }[]> {
  const head = headTree
    ? await headTree
    : (await git(dir, ["rev-parse", "-q", "--verify", "HEAD^{tree}"]).catch(() => ""))
        .trim()
        .split(/\r?\n/)[0];
  const found: { mode: string; blob: string; file: string }[] = [];
  if (!head) {
    for (const line of (await git(dir, ["ls-files", "--stage", "-z"], env)).split("\0")) {
      const entry = /^(100644|100755) ([0-9a-f]+) 0\t(.+)$/s.exec(line);
      if (entry) found.push({ mode: entry[1]!, blob: entry[2]!, file: entry[3]! });
    }
    return found;
  }
  // `:<old mode> <new mode> <old hash> <new hash> A`, then the path.
  const fields = (
    await git(dir, ["diff-index", "--cached", "-z", "--no-renames", "--diff-filter=A", head], env)
  ).split("\0");
  for (let n = 0; n + 1 < fields.length; n += 2) {
    const entry = /^:\d+ (100644|100755) [0-9a-f]+ ([0-9a-f]+) A$/.exec(fields[n]!);
    if (entry) found.push({ mode: entry[1]!, blob: entry[2]!, file: fields[n + 1]! });
  }
  return found;
}

/**
 * Files new to the branch are kept, in the index `env` names, as their bytes are: nothing git
 * converts on the way in (`core.autocrlf`, which Git for Windows sets, or a `text`, `eol` or
 * `filter` rule of the repository) changes them, so they come back as they were.
 */
async function keepNewFilesAsTheyAre(
  dir: string,
  env: NodeJS.ProcessEnv,
  fresh: { mode: string; blob: string; file: string }[],
): Promise<void> {
  if (!fresh.length) return;
  const raw: string[] = [];
  for (const part of chunks(fresh.map((f) => f.file))) {
    const hashed = await git(dir, ["hash-object", "-w", "--no-filters", "--", ...part], env);
    raw.push(...hashed.split(/\r?\n/).filter(Boolean));
  }
  if (raw.length !== fresh.length) throw new Error("git hash-object n'a pas tout lu.");
  const changed = fresh.flatMap((f, n) =>
    raw[n] !== f.blob ? [`${f.mode},${raw[n]},${f.file}`] : [],
  );
  for (const part of chunks(changed)) {
    await git(dir, ["update-index", ...part.flatMap((entry) => ["--cacheinfo", entry])], env);
  }
}

/**
 * Writes again, as their bytes were kept, the files new to the branch that `git read-tree -u`
 * converted as it wrote them out, with the index `env` names.
 */
async function writeNewFilesAsTheyAre(
  dir: string,
  env: NodeJS.ProcessEnv,
  only?: ReadonlySet<string>,
): Promise<void> {
  const fresh = (await newFiles(dir, env)).filter((f) => !only || only.has(f.file));
  if (!fresh.length) return;
  await readBlobs(
    dir,
    fresh.map((f) => f.blob),
    (n, bytes) => {
      const target = path.join(dir, fresh[n]!.file);
      let found;
      try {
        found = lstatSync(target);
      } catch {
        return;
      }
      if (!found.isFile()) return;
      if (found.size === bytes.length && readFileSync(target).equals(bytes)) return;
      writeFileSync(target, bytes);
    },
  );
}

/**
 * Writes the folder's files, ignored ones aside, as a git tree, with the index `env` names.
 * `beforeRemoval` adds the files ignored one by one; `checkRepos` also refuses nested git
 * repositories before returning so nothing is lost when the folder goes.
 */
async function filesTree(
  dir: string,
  env: NodeJS.ProcessEnv,
  beforeRemoval: boolean,
  checkRepos = false,
): Promise<string> {
  const headTree = git(dir, ["rev-parse", "-q", "--verify", "HEAD^{tree}"]).then(
    (out) => out.trim().split(/\r?\n/)[0] ?? "",
    () => "",
  );
  await unhide(dir, env);
  await git(dir, [...NO_EOL_CHECK, "add", "-A"], env);
  const ignored = beforeRemoval ? await ignoredEntries(dir, env) : undefined;
  // Walk ignored directories (e.g. node_modules) in parallel with the remaining git commands.
  const nestedIgnored =
    checkRepos && ignored?.dirs.length
      ? findNestedRepositories(dir, ignored.dirs)
      : Promise.resolve<string[]>([]);
  if (ignored?.files.length) {
    await withPathspecFile(ignored.files, (file) =>
      git(
        dir,
        [...NO_EOL_CHECK, "--literal-pathspecs", "add", "--force", ...pathspecArgs(file)],
        env,
      ),
    );
  }
  const [fresh, links] = await Promise.all([
    newFiles(dir, env, headTree),
    checkRepos ? stagedGitlinks(dir, env) : Promise.resolve<{ commit: string; file: string }[]>([]),
  ]);
  const lostLinks = checkRepos ? unkeptSubmodules(dir, links) : Promise.resolve<string[]>([]);
  await keepNewFilesAsTheyAre(dir, env, fresh);
  const [tree, lostFromLinks, lostFromIgnored] = await Promise.all([
    git(dir, ["write-tree"], env).then((out) => out.trim()),
    lostLinks,
    nestedIgnored,
  ]);
  if (checkRepos) {
    const lost = [...lostFromLinks, ...lostFromIgnored];
    if (lost.length) {
      throw new Error(
        `Ce dossier contient un autre dépôt git (${lost.join(", ")}) : ses fichiers et son historique ne peuvent pas être gardés avec le fil. Déplace-le hors du dossier ou supprime-le, puis réessaie. Rien n'a été effacé.`,
      );
    }
  }
  return tree;
}

/**
 * Saves the folder's files, ignored ones aside, as a git tree kept alive by `ref`, which
 * no branch or commit shows. Returns the tree's hash. `beforeRemoval` is for a folder about
 * to go: the files ignored one by one are saved too, as the folder was their only place.
 */
export function saveCheckpoint(dir: string, ref: string, beforeRemoval = false): Promise<string> {
  return withScratchIndex(dir, async (env) => {
    const tree = await filesTree(dir, env, beforeRemoval, beforeRemoval);
    await git(dir, ["update-ref", ref, tree]);
    return tree;
  });
}

/** Staged gitlink entries (`160000`) in the scratch index. */
async function stagedGitlinks(
  dir: string,
  env: NodeJS.ProcessEnv,
): Promise<{ commit: string; file: string }[]> {
  return (await git(dir, ["ls-files", "--stage", "-z"], env)).split("\0").flatMap((line) => {
    const link = /^160000 ([0-9a-f]+) \d\t(.+)$/s.exec(line);
    return link ? [{ commit: link[1]!, file: link[2]! }] : [];
  });
}

/**
 * Gitlinks that are NOT declared, untouched submodules whose commit exists on a remote:
 * another git repository inside the worktree whose commits would go with the folder.
 */
async function unkeptSubmodules(
  dir: string,
  links: { commit: string; file: string }[],
): Promise<string[]> {
  if (!links.length) return [];
  const declared = await declaredSubmodules(dir);
  const lost: string[] = [];
  for (const link of links) {
    const inside = path.join(dir, link.file);
    // A submodule never checked out holds nothing of its own.
    if (!existsSync(path.join(inside, ".git"))) continue;
    const recorded = declared.has(link.file)
      ? await git(dir, ["--literal-pathspecs", "ls-tree", "-z", "HEAD", "--", link.file]).catch(
          () => "",
        )
      : "";
    const untouched =
      recorded.startsWith(`160000 commit ${link.commit}\t`) &&
      (await git(inside, ["status", "--porcelain", "--untracked-files=all"]).then(
        (changes) => changes.trim() === "",
        () => false,
      )) &&
      // Its commit is somewhere else than in the folder: on a remote it was fetched from.
      (await git(inside, [
        "for-each-ref",
        "--count=1",
        "--format=%(refname)",
        "--contains",
        link.commit,
        "refs/remotes/",
      ]).then(
        (on) => on.trim() !== "",
        () => false,
      ));
    if (!untouched) lost.push(link.file);
  }
  return lost;
}

/** The paths the branch's own `.gitmodules` declares as submodules: none without one. */
async function declaredSubmodules(dir: string): Promise<Set<string>> {
  const listed = await git(dir, [
    "config",
    "--blob",
    "HEAD:.gitmodules",
    "-z",
    "--get-regexp",
    "^submodule\\..*\\.path$",
  ]).catch(() => "");
  // `-z`: each entry is its key, a new line, then its value.
  return new Set(
    listed
      .split("\0")
      .map((entry) => entry.slice(entry.indexOf("\n") + 1))
      .filter(Boolean),
  );
}

/** A restore preview never stages a file in the user's index. Refuse an
 * unresolved index, whose three stages could not be saved in a single tree. */
export async function workingTrees(dir: string) {
  return withScratchIndex(dir, async (env) => {
    const index = (await git(dir, ["write-tree"], env)).trim();
    const work = await filesTree(dir, env, false);
    return { work, index };
  });
}

// A clean filter, text attributes or core.autocrlf can make different bytes produce
// exactly the same Git tree. Pin the actual bytes of regular files in the preview.
export async function workingBytes(
  dir: string,
  paths: string[],
  write = false,
): Promise<[string, string][]> {
  const versions: [string, string][] = [];
  for (const part of chunks(paths)) {
    for (const file of part) {
      if (!safeRelative(file)) throw new Error("Chemin de récupération invalide.");
      let here = dir;
      for (const token of file.split("/")) {
        here = path.join(here, token);
        const info = lstatSync(here, { throwIfNoEntry: false });
        if (!info || (here === path.join(dir, file) ? !info.isFile() : !info.isDirectory()))
          throw new Error("Les fichiers ont changé. Actualise l’aperçu.");
      }
    }
    const hashes = (
      await git(dir, ["hash-object", ...(write ? ["-w"] : []), "--no-filters", "--", ...part])
    )
      .trim()
      .split(/\r?\n/);
    if (
      hashes.length !== part.length ||
      !hashes.every((h) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(h))
    )
      throw new Error("La lecture des fichiers est incomplète.");
    part.forEach((file, n) => versions.push([file, hashes[n]!]));
  }
  return versions;
}
async function checkBytes(dir: string, expected: [string, string][], write = false) {
  const actual = await workingBytes(
    dir,
    expected.map(([file]) => file),
    write,
  );
  if (actual.some(([, hash], i) => hash !== expected[i]![1]))
    throw new Error("Les fichiers ont changé. Actualise l’aperçu.");
}

/** An extra tree of unfiltered blobs for the paths at risk. The normal tree
 * still supplies the file modes, symlinks, deletions and checkout semantics. */
export async function keepWorkingBytes(dir: string, ref: string, bytes: [string, string][]) {
  if (!bytes.length) return undefined;
  await checkBytes(dir, bytes, true);
  return withScratchIndex(dir, async (env) => {
    await git(dir, ["read-tree", "--empty"], env);
    for (const part of chunks(bytes.map(([file, hash]) => `100644,${hash},${file}`))) {
      await git(
        dir,
        ["update-index", "--add", ...part.flatMap((item) => ["--cacheinfo", item])],
        env,
      );
    }
    const tree = (await git(dir, ["write-tree"], env)).trim();
    await git(dir, ["update-ref", ref, tree, ""]);
    return tree;
  });
}

async function restoreWorkingBytes(dir: string, files: [string, string][]) {
  const actual = await workingBytes(
    dir,
    files.map(([file]) => file),
  );
  const changed = files.filter(([, hash], n) => actual[n]![1] !== hash);
  if (!changed.length) return;
  await readBlobs(
    dir,
    changed.map(([, hash]) => hash),
    (i, bytes) => {
      const target = path.join(dir, changed[i]![0]);
      const info = lstatSync(target);
      if (!info.isFile()) throw new Error("Le chemin de récupération a changé.");
      // Replace a regular file, never follow or write through an existing link.
      const temp = path.join(path.dirname(target), ".moon-recover-" + randomUUID());
      try {
        writeFileSync(temp, bytes, { flag: "wx", mode: info.mode });
        renameSync(temp, target);
      } finally {
        rmSync(temp, { force: true });
      }
    },
  );
}

/** Change exactly the listed paths. The index used for the working copy
 * knows about untracked files too. The user's staging stays separate. */
export async function restoreSelectedPaths(
  dir: string,
  snapshot: {
    work: string;
    index: string;
    target: string;
    nextIndex: string;
    bytes?: [string, string][];
    exact?: [string, string][];
  },
  workPaths: string[],
  indexPaths: string[],
  replay = false,
) {
  const stale = () => new Error("Les fichiers ont changé. Actualise l’aperçu.");
  if (
    ![snapshot.work, snapshot.index, snapshot.target, snapshot.nextIndex].every((hash) =>
      /^[a-f0-9]{40,64}$/.test(hash),
    ) ||
    ![...workPaths, ...indexPaths].every((f) => safeRelative(f) && f !== "." && !f.endsWith("/"))
  )
    throw stale();
  const restore = (files: string[], source: string, flags: string[], env?: NodeJS.ProcessEnv) =>
    withPathspecFile(files, (list) =>
      git(
        dir,
        ["--literal-pathspecs", "restore", ...flags, "--source=" + source, ...pathspecArgs(list)],
        env,
      ),
    );
  await withScratchIndex(dir, async (env) => {
    if (!replay) {
      if (
        (await git(dir, ["write-tree"], env)).trim() !== snapshot.index ||
        (await filesTree(dir, env, false)) !== snapshot.work
      )
        throw stale();
      if (indexPaths.length && (await git(dir, ["write-tree"])).trim() !== snapshot.index)
        throw stale();
      if (snapshot.bytes) await checkBytes(dir, snapshot.bytes);
    }
    let activeIndex = indexPaths;
    if (activeIndex.length) {
      const nextFiles = new Set(
        (await git(dir, ["ls-tree", "-r", "-z", "--name-only", snapshot.nextIndex]))
          .split("\0")
          .filter(Boolean),
      );
      if (replay) {
        const realFiles = new Set((await git(dir, ["ls-files", "-z"])).split("\0").filter(Boolean));
        activeIndex = activeIndex.filter((p) => realFiles.has(p) || nextFiles.has(p));
      }
      const removals = activeIndex.filter((p) => !nextFiles.has(p));
      const updates = activeIndex.filter((p) => nextFiles.has(p));
      if (removals.length) await restore(removals, snapshot.nextIndex, ["--staged"]);
      if (updates.length) await restore(updates, snapshot.nextIndex, ["--staged"]);
    }
    let activeWork = workPaths;
    if (activeWork.length) {
      const targetFiles = new Set(
        (await git(dir, ["ls-tree", "-r", "-z", "--name-only", snapshot.target]))
          .split("\0")
          .filter(Boolean),
      );
      if (replay) {
        await filesTree(dir, env, false);
        const scratchFiles = new Set(
          (await git(dir, ["ls-files", "-z"], env)).split("\0").filter(Boolean),
        );
        activeWork = activeWork.filter((p) => scratchFiles.has(p) || targetFiles.has(p));
      }
      const removals = activeWork.filter((p) => !targetFiles.has(p));
      const updates = activeWork.filter((p) => targetFiles.has(p));
      if (removals.length)
        await restore(removals, snapshot.target, ["--worktree", "--staged"], env);
      if (updates.length) await restore(updates, snapshot.target, ["--worktree", "--staged"], env);
      const selected = new Set(activeWork);
      await writeNewFilesAsTheyAre(dir, env, selected);
      if (snapshot.exact)
        await restoreWorkingBytes(
          dir,
          snapshot.exact.filter(([file]) => selected.has(file)),
        );
    }
  });
}

/** Whether the folder's files are still, one for one, those `saveCheckpoint` gave as `tree`. */
export function matchesCheckpoint(
  dir: string,
  tree: string,
  beforeRemoval = false,
): Promise<boolean> {
  return withScratchIndex(dir, async (env) => (await filesTree(dir, env, beforeRemoval)) === tree);
}

/**
 * Puts the folder's files back as a checkpoint saved them: changed files are rewritten and
 * files made since are removed. Ignored files, the branch and its commits stay as they are;
 * the ignored files a checkpoint holds (one saved before its folder went) come back with it.
 */
export async function restoreCheckpoint(dir: string, tree: string): Promise<void> {
  // The ignore rules go back first, so a file they ignored then is not taken for a new one.
  const rules = (await git(dir, ["ls-tree", "-r", "-z", "--name-only", tree]))
    .split("\0")
    .filter((f) => f === ".gitignore" || f.endsWith("/.gitignore"));
  await withScratchIndex(dir, async (env) => {
    if (rules.length) {
      await git(dir, ["read-tree", tree], env);
      await git(dir, ["checkout-index", "-f", "--", ...rules], env);
    }
    // Rules written since go away too, or the files they hide would be left behind.
    const current = await git(
      dir,
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ALL_GITIGNORES],
      env,
    );
    for (const file of current.split("\0")) {
      if (file && !rules.includes(file)) rmSync(path.join(dir, file), { force: true });
    }
  });
  await withScratchIndex(dir, async (env) => {
    await unhide(dir, env);
    await git(dir, [...NO_EOL_CHECK, "add", "-A"], env);
    await git(dir, ["read-tree", "--reset", "-u", tree], env);
    // What git converted as it wrote the files new to the branch, kept as their bytes were,
    // is written again as it was.
    await writeNewFilesAsTheyAre(dir, env);
  });
  // The folder's own staging area goes back to the last commit: what the undone turns had
  // staged would otherwise be in the agent's next commit. No file is touched by this.
  await git(dir, ["reset", "--quiet", "--mixed"]);
}

const ALL_GITIGNORES = ":(glob)**/.gitignore";

export async function dropCheckpoints(dir: string, refs: string[]): Promise<void> {
  for (const ref of refs) await git(dir, ["update-ref", "-d", ref]);
}

/** One file's section of a patch: its header lines, then the start of its hunks. */
interface PatchPart {
  head: string[];
  /** Its first hunk lines, bounded by line and character budgets. */
  body: string[];
  /** How many hunk lines it has in all. */
  lines: number;
  /** True when any line was clipped or dropped by a line/character budget. */
  cut: boolean;
}

/** Past this, a patch line is cut: a minified file may be one line of megabytes. */
const MAX_PATCH_LINE_CHARS = 100_000;
/** Most characters kept for a single file's patch, so wide lines cannot blow up memory. */
const MAX_PATCH_CHARS = 2 * 1024 * 1024;
/** Most characters kept across a whole review, preventing JSON.stringify stalls or OOM. */
const MAX_REVIEW_CHARS = 8 * 1024 * 1024;
/** Header lines kept for one file's section; a header has a handful. */
const MAX_HEAD_LINES = 50;

/** Drops a trailing UTF-16 high surrogate left behind when a line was cut mid-character. */
function trimLoneSurrogate(text: string): string {
  if (!text.length) return text;
  const code = text.charCodeAt(text.length - 1);
  return code >= 0xd800 && code <= 0xdbff ? text.slice(0, -1) : text;
}

/**
 * Reads a patch as git writes it, a piece at a time: each file's header and the start of
 * its hunks are kept, the rest only counted. A patch of hundreds of megabytes is never held
 * whole, nor gone through in one go. Past `budget` lines or `maxChars` kept in all, the
 * next files' hunks are only counted; files past `maxFiles` are ignored without allocation.
 */
class PatchReader {
  readonly sections: PatchPart[][] = [];
  private rest = "";
  private lineCut = false;
  private kept = 0;
  private keptChars = 0;
  private inBody = false;
  private currentFile: PatchPart[] | undefined;
  private fileKeptLines = 0;
  private fileKeptChars = 0;
  private fileStopped = false;

  private readonly budget: number;
  private readonly maxChars: number;
  private readonly maxFiles: number;

  constructor(budget = Infinity, maxChars = Infinity, maxFiles = Infinity) {
    this.budget = budget;
    this.maxChars = maxChars;
    this.maxFiles = maxFiles;
  }

  take(text: string): void {
    let from = 0;
    for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", from)) {
      const space = MAX_PATCH_LINE_CHARS - this.rest.length;
      const sliceLen = end - from;
      const cut = this.lineCut || sliceLen > space;
      const line =
        space > 0 ? this.rest + text.slice(from, from + Math.min(sliceLen, space)) : this.rest;
      this.rest = "";
      this.lineCut = false;
      this.line(cut ? trimLoneSurrogate(line) : line, cut);
      from = end + 1;
    }
    const rem = text.length - from;
    if (rem > 0) {
      const space = MAX_PATCH_LINE_CHARS - this.rest.length;
      if (rem > space) this.lineCut = true;
      if (space > 0) this.rest += text.slice(from, from + Math.min(rem, space));
    }
  }

  end(): void {
    if (this.rest || this.lineCut) {
      this.line(this.lineCut ? trimLoneSurrogate(this.rest) : this.rest, this.lineCut);
    }
    this.rest = "";
    this.lineCut = false;
  }

  private line(line: string, cut: boolean): void {
    if (line.startsWith("diff --git ")) {
      const part: PatchPart = { head: [line], body: [], lines: 0, cut: false };
      // A file whose type changed (file replaced by a symlink) comes as two sections under
      // the same header, a deletion then a creation, sharing one file's budget.
      const last = this.sections.at(-1);
      const first = last?.[0];
      if (last?.length === 1 && first && first.head[0] === line && isDeletion(first)) {
        last.push(part);
        this.currentFile = last;
      } else if (this.sections.length < this.maxFiles) {
        this.currentFile = [part];
        this.sections.push(this.currentFile);
        this.fileKeptLines = 0;
        this.fileKeptChars = 0;
        this.fileStopped = false;
      } else {
        this.currentFile = undefined;
      }
      this.inBody = false;
      return;
    }
    const part = this.currentFile?.at(-1);
    if (!part) return;
    if (!this.inBody && !line.startsWith("@@")) {
      if (part.head.length < MAX_HEAD_LINES) part.head.push(line);
      return;
    }
    this.inBody = true;
    part.lines += 1;
    const addedChars = line.length + (this.fileKeptLines ? 1 : 0);
    const withinFile =
      this.fileKeptLines < MAX_PATCH_LINES && this.fileKeptChars + addedChars <= MAX_PATCH_CHARS;
    const withinTotal =
      this.fileKeptLines > 0
        ? this.keptChars + addedChars <= this.maxChars
        : this.kept < this.budget && this.keptChars + line.length <= this.maxChars;
    if (!this.fileStopped && withinFile && withinTotal) {
      part.body.push(line);
      if (cut) part.cut = true;
      this.fileKeptLines += 1;
      this.fileKeptChars += addedChars;
      this.kept += 1;
      this.keptChars += addedChars;
    } else {
      this.fileStopped = true;
      part.cut = true;
    }
  }
}

/** Pairs `git diff --numstat -z` counts with each file's section of the patch. */
export function parseDiff(numstat: string, patch: string): ReviewFile[] {
  const reader = new PatchReader();
  reader.take(patch);
  reader.end();
  return filesOf(numstat, reader.sections).files;
}

function filesOf(
  numstat: string,
  sections: PatchPart[][],
  maxFiles = Infinity,
): { files: ReviewFile[]; total: number } {
  const counts: {
    path: string;
    from?: string;
    added: number | null;
    removed: number | null;
  }[] = [];
  const fields = numstat.split("\0");
  for (let i = 0; i < fields.length - 1;) {
    // « added<TAB>removed<TAB>path »: the path may hold a TAB of its own.
    const [, added = "-", removed = "-", file = ""] =
      /^([^\t]*)\t([^\t]*)\t([\s\S]*)$/.exec(fields[i] ?? "") ?? [];
    i += 1;
    // A rename lists an empty path followed by the old and the new path.
    const from = file ? undefined : (fields[i] ?? "");
    const name = file || (fields[(i += 2) - 1] ?? "");
    counts.push({
      path: name,
      ...(from ? { from } : {}),
      added: added === "-" ? null : Number(added),
      removed: removed === "-" ? null : Number(removed),
    });
  }
  const files = counts.slice(0, maxFiles).map((count, i) => {
    const parts = sections[i] ?? [];
    const head = (parts[0]?.head ?? []).join("\n");
    const status: ReviewFile["status"] =
      parts.length > 1
        ? "modified"
        : /^new file mode/m.test(head)
          ? "added"
          : /^deleted file mode/m.test(head)
            ? "deleted"
            : /^rename from /m.test(head)
              ? "renamed"
              : "modified";
    // Each part's hunks, without the header lines before them.
    const body = parts.flatMap((part) => part.body);
    const lines = parts.reduce((sum, part) => sum + part.lines, 0);
    const truncated =
      lines > Math.min(body.length, MAX_PATCH_LINES) || parts.some((part) => part.cut);
    return {
      path: count.path,
      ...(count.from ? { from: count.from } : {}),
      status,
      added: count.added,
      removed: count.removed,
      patch: body.slice(0, MAX_PATCH_LINES).join("\n"),
      ...(truncated ? { truncated: true } : {}),
    };
  });
  return { files, total: counts.length };
}

/** True for a diff section whose header block says the file was deleted. */
const isDeletion = (part: PatchPart) => part.head.some((l) => l.startsWith("deleted file mode"));

/** owner/name of a GitHub remote, from its https or ssh URL. */
export function githubRepo(remoteUrl: string): string | undefined {
  const match = remoteUrl
    .trim()
    .match(
      /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/i,
    );
  if (!match) return undefined;
  const [, owner, name] = match as unknown as [string, string, string];
  if (name === "." || name === "..") return undefined;
  return `${owner}/${name}`;
}

/** How git says it knows no one to sign a commit with. */
const NO_IDENTITY =
  /identity unknown|unable to auto-detect email address|empty ident name|no (?:email|name) was given/i;

/** What the user is told then, in place of git's own advice to run commands. */
export const WHO_SIGNS =
  "Git ne sait pas qui signe les commits sur cet ordinateur. Connecte MoonAgentic à GitHub (Connexions › GitHub) pour qu'ils portent ton compte, ou règle user.name et user.email dans git.";

/** Git's refusal for want of an author, said in the user's words; anything else as it is. */
const whoSigns = (message: string): string => (NO_IDENTITY.test(message) ? WHO_SIGNS : message);

/**
 * Who signs a commit made here when git knows no one: a computer where `user.name` and
 * `user.email` were never set, and where git cannot make an address up, refuses every commit
 * (« Author identity unknown »). The account MoonAgentic is signed in to GitHub with then
 * signs it, for this one command, through its environment: no git setting is written, and
 * what the user did set (a name without an address, say) is kept. Empty when git has what it
 * needs, or when MoonAgentic is not signed in.
 */
export async function commitIdentity(
  dir: string,
  account: Pick<GithubAccount, "identity"> | undefined = githubAccount(),
): Promise<Record<string, string>> {
  // Asked of git itself, which reads its settings, its environment and the computer's name.
  const known = async (role: "AUTHOR" | "COMMITTER") =>
    (await gitCode(dir, ["var", `GIT_${role}_IDENT`])).code === 0;
  const [author, committer] = await Promise.all([known("AUTHOR"), known("COMMITTER")]);
  if (author && committer) return {};
  const own = await account?.identity().catch(() => undefined);
  if (!own) return {};
  const set = async (key: string) => (await gitCode(dir, ["config", "--get", key])).stdout.trim();
  const [name, email] = await Promise.all([set("user.name"), set("user.email")]);
  const as = { name: name || own.name, email: email || own.email };
  return {
    ...(author ? {} : { GIT_AUTHOR_NAME: as.name, GIT_AUTHOR_EMAIL: as.email }),
    ...(committer ? {} : { GIT_COMMITTER_NAME: as.name, GIT_COMMITTER_EMAIL: as.email }),
  };
}

/** A git command that makes a commit: signed as `commitIdentity` says when git knows no one. */
async function gitSigned(dir: string, args: string[]): Promise<string> {
  try {
    return await git(dir, args, await commitIdentity(dir));
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    if (NO_IDENTITY.test(said)) throw new Error(WHO_SIGNS, { cause: error });
    throw error;
  }
}

/**
 * Whether the folder holds nothing past `commit`: no changed or new file, and its last
 * commit is that one. Then removing it loses nothing that is not on GitHub already.
 */
export async function nothingPast(dir: string, commit: string): Promise<boolean> {
  try {
    if ((await git(dir, ["status", "--porcelain"])).trim()) return false;
    return (await git(dir, ["rev-parse", "HEAD"])).trim() === commit;
  } catch {
    return false;
  }
}

/** `owner/name` of the GitHub repository this folder pushes to, when it has one. */
export async function githubRemote(dir: string): Promise<string | undefined> {
  try {
    const remotes = (await git(dir, ["remote"])).split("\n").filter(Boolean);
    const remote = remotes.includes("origin") ? "origin" : remotes[0];
    return remote ? githubRepo(await git(dir, ["remote", "get-url", remote])) : undefined;
  } catch {
    return undefined;
  }
}

export interface ShipResult {
  commit?: string;
  /** The pull request, or the page to open one when it could not be created here. */
  url?: string;
  /** True when `url` is an open pull request rather than the page to open one. */
  prOpened: boolean;
  /** Why `gh` could not open the pull request, when it was asked to and failed. */
  prError?: string;
}

/** A pull request title GitHub takes: one line, not too long. */
export function prTitle(text: string, max = 100): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/**
 * Commits what changed (only `files` when given, as the review names them), pushes the
 * branch, and opens a pull request when asked.
 */
/**
 * Why the work tree cannot be committed as it is: a merge, rebase, cherry-pick or revert left
 * half done, or files still in conflict. `git add -A` would mark them resolved, conflict
 * markers and all.
 */
export async function unfinishedWork(
  dir: string,
  action = "avant d'envoyer",
): Promise<string | undefined> {
  const conflicted = (await git(dir, ["ls-files", "-u", "-z"]))
    .split("\0")
    .filter(Boolean)
    .map((line) => line.slice(line.indexOf("\t") + 1));
  if (conflicted.length) {
    const names = [...new Set(conflicted)];
    return (
      `Des fichiers sont encore en conflit (${names.slice(0, 3).join(", ")}` +
      `${names.length > 3 ? "…" : ""}) : résous-les et termine la fusion ${action}.`
    );
  }
  for (const [ref, what] of [
    ["MERGE_HEAD", "Une fusion n'est pas terminée"],
    ["REBASE_HEAD", "Un rebase n'est pas terminé"],
    ["rebase-merge", "Un rebase n'est pas terminé"],
    ["rebase-apply", "Un rebase n'est pas terminé"],
    ["CHERRY_PICK_HEAD", "Un cherry-pick n'est pas terminé"],
    ["REVERT_HEAD", "Un revert n'est pas terminé"],
  ] as const) {
    const at = (await git(dir, ["rev-parse", "--git-path", ref])).trim();
    if (existsSync(path.resolve(dir, at))) {
      return `${what} dans la copie de travail : mène l'opération à son terme ou annule-la ${action}.`;
    }
  }
  return undefined;
}

export async function ship(
  dir: string,
  options: {
    branch: string;
    base?: string;
    baseBranch?: string;
    message: string;
    pr: boolean;
    title: string;
    /** The pull request's description. */
    body?: string;
    files?: string[];
  },
): Promise<ShipResult> {
  const current = (await git(dir, ["branch", "--show-current"])).trim();
  if (current !== options.branch) {
    throw new Error(
      `La copie de travail n'est plus sur la branche ${options.branch}` +
        (current ? ` mais sur ${current}.` : " (HEAD détachée).") +
        " Reviens sur la branche du fil avant d'envoyer.",
    );
  }
  const unfinished = await unfinishedWork(dir);
  if (unfinished) throw new Error(unfinished);
  let commit: string | undefined;
  if (options.files) {
    commit = await commitOnly(
      dir,
      options.files,
      options.message,
      options.base,
      options.baseBranch,
    );
  } else if ((await git(dir, ["status", "--porcelain"])).trim()) {
    await git(dir, ["add", "-A"]);
    await gitSigned(dir, ["commit", "-q", "-m", options.message]);
    commit = (await git(dir, ["rev-parse", "HEAD"])).trim();
  }
  const remotes = (await git(dir, ["remote"])).split("\n").filter(Boolean);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  if (!remote) throw new Error("Ce dépôt n'a pas de remote où pousser la branche.");
  // With MoonAgentic's own GitHub sign-in, or else the user's `gh` after git's own helpers.
  const auth = await githubGitAuth();
  await git(
    dir,
    // Named in full: a tag of the same name would make git refuse the push as ambiguous.
    [
      ...auth.args,
      "push",
      "-u",
      remote,
      `refs/heads/${options.branch}:refs/heads/${options.branch}`,
    ],
    auth.env,
    NETWORK_TIMEOUT_MS,
  );
  const repo = githubRepo(await git(dir, ["remote", "get-url", remote]));
  const result: ShipResult = { ...(commit ? { commit } : {}), prOpened: false };
  if (!options.pr || !repo) return result;

  const base = options.baseBranch ?? "main";
  const compare = `https://github.com/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(options.branch)}?expand=1`;
  const title = prTitle(options.title);
  const body = options.body ?? "Ouverte depuis MoonAgentic.";
  // MoonAgentic's own GitHub sign-in first, which needs nothing installed; else the user's `gh`.
  const own = githubAccount();
  const gh = findOnPath("gh");
  let opened: { url?: string; error?: string };
  if (own && (await own.currentToken())) {
    opened = await openPullRequestWith(own, repo, options.branch, base, title, body);
  } else if (gh && !/\.(cmd|bat)$/i.test(gh)) {
    // A `.cmd` could only run through cmd.exe, which would read the thread's title as a script.
    opened = await openPullRequest(gh, dir, repo, options.branch, base, title, body);
  } else {
    return { ...result, url: compare };
  }
  if (opened.url) return { ...result, url: opened.url, prOpened: true };
  return { ...result, url: compare, ...(opened.error ? { prError: opened.error } : {}) };
}

/**
 * True when at least one of `files` was already changed (e.g. deleted and committed) on this
 * branch compared to its base.
 */
async function hasBranchChangesFor(
  dir: string,
  files: string[],
  base?: string,
  baseBranch?: string,
): Promise<boolean> {
  if (!files.length) return false;
  const candidates = [
    base,
    baseBranch,
    baseBranch ? `origin/${baseBranch}` : undefined,
    ...(base || baseBranch ? [] : ["main", "master"]),
  ].filter((ref): ref is string => !!ref);
  for (const ref of candidates) {
    const check = await gitCode(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (check.code !== 0) continue;
    const diff = await gitCode(dir, [
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      `${ref}...HEAD`,
      "--",
    ]);
    if (diff.code !== 0) continue;
    const changed = new Set(diff.stdout.split("\0").filter(Boolean));
    return files.some((f) => changed.has(f));
  }
  return false;
}

/**
 * Commits only these files, as they are in the folder, and nothing else that was staged.
 * Returns the new commit, or undefined when none of them has changes left to commit.
 */
async function commitOnly(
  dir: string,
  files: string[],
  message: string,
  base?: string,
  baseBranch?: string,
): Promise<string | undefined> {
  // A path the folder never had would make git fail on the whole list.
  const known = new Set(
    (await git(dir, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]))
      .split("\0")
      .filter(Boolean),
  );
  const deleted = new Set(
    (await git(dir, ["ls-files", "-z", "--deleted"])).split("\0").filter(Boolean),
  );
  const head = new Set(
    (await git(dir, ["ls-tree", "-r", "-z", "--name-only", "HEAD"])).split("\0").filter(Boolean),
  );
  const unique = [...new Set(files)];
  const paths = unique.filter((f) => known.has(f) || deleted.has(f) || head.has(f));
  if (!paths.length) {
    // A deletion already committed on this branch is neither on disk nor in HEAD anymore:
    // treat it like an already-committed modification so push / PR can proceed.
    if (await hasBranchChangesFor(dir, unique, base, baseBranch)) return undefined;
    throw new Error("Aucun des fichiers choisis n'a de modification.");
  }
  // Paths present only in HEAD (e.g. the old path of `git mv` or a `git rm` deletion) are already
  // staged as deleted in the index and would make `git add -A` exit 128 ("did not match any files").
  const addPaths = paths.filter((f) => known.has(f) || deleted.has(f));
  if (addPaths.length) {
    await withPathspecFile(addPaths, async (addList) => {
      await git(dir, ["--literal-pathspecs", "add", "-A", ...pathspecArgs(addList)]);
    });
  }
  return withPathspecFile(paths, async (list) => {
    // Only these paths go in, whatever else the agent had staged.
    const staged = (
      await git(dir, ["diff", "--cached", "--name-only", "-z", "--no-renames", "HEAD", "--"])
    )
      .split("\0")
      .filter((f) => paths.includes(f));
    if (!staged.length) return undefined;
    await gitSigned(dir, [
      "--literal-pathspecs",
      "commit",
      "-q",
      "-m",
      message,
      "--only",
      ...pathspecArgs(list),
    ]);
    return (await git(dir, ["rev-parse", "HEAD"])).trim();
  });
}

/**
 * Opens the pull request with MoonAgentic's own GitHub sign-in, through GitHub's API, or finds
 * the one already open from this branch.
 */
export async function openPullRequestWith(
  account: Pick<GithubAccount, "rest">,
  repo: string,
  branch: string,
  base: string,
  title: string,
  body: string,
): Promise<{ url?: string; error?: string }> {
  const owner = repo.split("/")[0] ?? "";
  const urlOf = (pull: unknown) =>
    typeof pull === "object" &&
    pull !== null &&
    typeof (pull as { html_url?: unknown }).html_url === "string"
      ? (pull as { html_url: string }).html_url
      : undefined;
  try {
    const open = await account.rest(
      "GET",
      `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`,
    );
    const url = Array.isArray(open) ? urlOf(open[0]) : undefined;
    if (url) return { url };
  } catch {
    // asked again below: GitHub says why if it refuses to open one
  }
  try {
    const url = urlOf(
      await account.rest("POST", `/repos/${repo}/pulls`, { title, head: branch, base, body }),
    );
    return url ? { url } : { error: "GitHub n'a pas donné l'adresse de la pull request." };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** Opens the pull request with the user's own `gh` sign-in, or finds the one already open. */
async function openPullRequest(
  gh: string,
  dir: string,
  repo: string,
  branch: string,
  base: string,
  title: string,
  body: string,
): Promise<{ url?: string; error?: string }> {
  const run = (args: string[]) =>
    new Promise<string>((resolve, reject) => {
      execFile(
        gh,
        args,
        {
          cwd: dir,
          env: { ...process.env, ...NO_PROMPT, ...gitQuietEnv(), ...githubAccount()?.ghEnv() },
          timeout: NETWORK_TIMEOUT_MS,
          windowsHide: true,
        },
        (error, stdout, stderr) =>
          error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout),
      );
    });
  const lastUrl = (out: string) => out.match(/https:\/\/\S+/g)?.at(-1);
  try {
    // `gh pr view` also finds a branch's closed or merged pull requests.
    const existing = await run([
      "pr",
      "view",
      branch,
      "--repo",
      repo,
      "--json",
      "url,state",
      "-q",
      'select(.state == "OPEN") | .url',
    ]);
    const url = lastUrl(existing);
    if (url) return { url };
  } catch {
    // no pull request yet
  }
  try {
    const out = await run([
      "pr",
      "create",
      "--repo",
      repo,
      "--head",
      branch,
      "--base",
      base,
      "--title",
      title,
      "--body",
      body,
    ]);
    const url = lastUrl(out);
    return url ? { url } : { error: "gh n'a pas donné l'adresse de la pull request." };
  } catch (error) {
    // gh missing a sign-in or access: the page that opens one is given instead, with why.
    const why = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return { error: why || "gh n'a pas pu ouvrir la pull request." };
  }
}

/** The branch checked out in the folder; empty on a detached HEAD. */
/**
 * A branch as git reads it among revisions: by its full ref when its name starts with a dash,
 * which git would take for an option (`--all`, a remote's default branch).
 */
export const branchRevision = (branch: string) =>
  branch.startsWith("-") ? `refs/heads/${branch}` : branch;

export async function currentBranch(dir: string): Promise<string> {
  return (await git(dir, ["branch", "--show-current"])).trim();
}

/** Runs git and gives its exit code with what it wrote, for commands whose failure says something. */
function gitCode(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      "git",
      [...GIT_QUIET, ...args],
      {
        cwd,
        env: { ...process.env, ...NO_PROMPT, ...env },
        maxBuffer: 64 * 1024 * 1024,
        timeout: LOCAL_TIMEOUT_MS,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

/** A path as git shows it in a review: inside the folder, with no way out of it. */
const safeRelative = (file: string): boolean =>
  !!file &&
  !file.includes("\0") &&
  !path.isAbsolute(file) &&
  !/^[a-zA-Z]:/.test(file) &&
  !file.split(/[\\/]/).some((part) => part === ".." || part === ".git");

/**
 * Whether `base` holds something at this path. A `cat-file -e` ends the same way when the
 * answer is no and when git fails, so its no is asked again of a command that tells the two
 * apart: a failure is heard, and never taken for a file to remove.
 */
async function inTree(dir: string, base: string, file: string): Promise<boolean> {
  if ((await gitCode(dir, ["cat-file", "-e", `${base}:${file}`])).code === 0) return true;
  const listed = await git(dir, [
    "--literal-pathspecs",
    "ls-tree",
    "-z",
    "--name-only",
    base,
    "--",
    file,
  ]);
  return listed !== "";
}

/**
 * Puts one file of a review back as it was at `base`, the start of the branch: a changed or
 * removed file comes back, a new one goes. For a rename, `from` comes back and the new name
 * goes. Committed changes too: their undoing is committed then, on these paths alone, so the
 * branch pushed next no longer carries them. Returns that commit, if one was needed.
 */
export async function rejectFile(dir: string, base: string, file: string, from?: string) {
  const paths = from ? [file, from] : [file];
  if (!paths.every(safeRelative)) throw new Error("Ce chemin n'est pas dans la copie de travail.");
  for (const p of paths) {
    if (await inTree(dir, base, p)) {
      await git(dir, ["--literal-pathspecs", "checkout", base, "--", p]);
    } else {
      await git(dir, [
        "--literal-pathspecs",
        "rm",
        "-q",
        "-f",
        "--cached",
        "--ignore-unmatch",
        "--",
        p,
      ]);
      rmSync(path.join(dir, p), { force: true });
    }
  }
  // What differs from the branch's last commit now was committed: it is undone in a commit.
  const committed = (
    await git(dir, [
      "--literal-pathspecs",
      "diff",
      "--cached",
      "--name-only",
      "-z",
      "--no-renames",
      "HEAD",
      "--",
      ...paths,
    ])
  )
    .split("\0")
    .filter(Boolean);
  if (!committed.length) return undefined;
  return withPathspecFile(committed, async (list) => {
    await gitSigned(dir, [
      "--literal-pathspecs",
      "commit",
      "-q",
      "-m",
      `Annule les changements de ${file}`,
      "--only",
      ...pathspecArgs(list),
    ]);
    return (await git(dir, ["rev-parse", "HEAD"])).trim();
  });
}

/**
 * Where the branch starts now that `target` is merged in, whoever merged it (the agent, by
 * hand): the last commit both share, when it comes after `base`. Otherwise `base` stays.
 */
export async function mergedBase(dir: string, base: string, target: string): Promise<string> {
  const shared = await gitCode(dir, ["merge-base", "HEAD", target]);
  const next = shared.stdout.trim();
  if (shared.code !== 0 || !next || next === base) return base;
  const after = await gitCode(dir, ["merge-base", "--is-ancestor", base, next]);
  return after.code === 0 ? next : base;
}

/** Who a commit made only to look ahead is from: no one's name lands in the repository. */
const PREVIEW_AUTHOR = {
  GIT_AUTHOR_NAME: "MoonAgentic",
  GIT_AUTHOR_EMAIL: "moonagentic@localhost",
  GIT_COMMITTER_NAME: "MoonAgentic",
  GIT_COMMITTER_EMAIL: "moonagentic@localhost",
};

export interface MergeForecast {
  /** The branch it is compared with. */
  target: string;
  /** Commits on `target` the folder's branch does not have yet. */
  behind: number;
  /** Files that would conflict if `target` were merged in now, work not committed included. */
  conflicts: string[];
}

/**
 * What merging `target` into the folder's branch would do now, without doing it: how far
 * behind it is, and which files would conflict. The folder's uncommitted work counts, as a
 * commit no branch shows; nothing in the folder or its index changes.
 */
export async function mergeForecast(dir: string, target: string): Promise<MergeForecast> {
  const known = await gitCode(dir, ["rev-parse", "-q", "--verify", `${target}^{commit}`]);
  if (known.code !== 0) throw new Error(`La branche ${target} n'existe pas dans ce dépôt.`);
  const behind = Number((await git(dir, ["rev-list", "--count", `HEAD..${target}`])).trim()) || 0;
  if (!behind) return { target, behind: 0, conflicts: [] };
  const work = await withScratchIndex(dir, async (env) => {
    await git(dir, ["add", "-A"], env);
    const tree = (await git(dir, ["write-tree"], env)).trim();
    return (
      await git(dir, ["commit-tree", tree, "-p", "HEAD", "-m", "Aperçu de fusion"], {
        ...env,
        ...PREVIEW_AUTHOR,
      })
    ).trim();
  });
  const merged = await gitCode(dir, [
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    // Paths as they are, accents included, rather than quoted with octal escapes.
    "-z",
    target,
    work,
  ]);
  if (merged.code !== 0 && merged.code !== 1) {
    throw new Error(
      /unknown option|usage:/i.test(merged.stderr)
        ? "Prévoir une fusion demande git 2.38 ou plus récent."
        : merged.stderr.trim() || "git n'a pas pu prévoir la fusion.",
    );
  }
  // The merged tree first, then each file in conflict.
  const conflicts = merged.code === 1 ? merged.stdout.split("\0").slice(1).filter(Boolean) : [];
  return { target, behind, conflicts: [...new Set(conflicts)] };
}

/**
 * Merges `target` into the folder's branch, work not committed kept aside and put back
 * after. Only when the forecast says it merges cleanly; a merge that stops anyway is
 * undone, so the folder is never left half merged. Returns the new start of the branch.
 */
export async function syncWithBranch(dir: string, target: string, message: string) {
  const unfinished = await unfinishedWork(dir, "avant de synchroniser");
  if (unfinished) throw new Error(unfinished);
  // The merge is a commit, and so is the work it keeps aside: both need someone to sign them.
  const merged = await gitCode(
    dir,
    ["merge", "--no-ff", "--no-edit", "--autostash", "-m", message, target],
    await commitIdentity(dir),
  );
  if (merged.code !== 0) {
    const mergeHead = await gitCode(dir, ["rev-parse", "--git-path", "MERGE_HEAD"]);
    if (mergeHead.code === 0 && existsSync(path.resolve(dir, mergeHead.stdout.trim()))) {
      await gitCode(dir, ["merge", "--abort"]);
    }
    throw new Error(
      whoSigns(merged.stderr.trim()) || "La fusion n'a pas abouti : rien n'a changé.",
    );
  }
  // The merge went through, but putting the work not committed back on top of it may not:
  // git still says 0, leaves the files in conflict and keeps the work in its stash. All is
  // put back as it was before, work included, rather than left half done.
  const unmerged = await unmergedFiles(dir);
  if (unmerged.length) {
    await git(dir, ["reset", "-q", "--hard", "ORIG_HEAD", "--"]);
    const top = (await git(dir, ["stash", "list", "-1", "--format=%gs"])).trim();
    if (top === "autostash") await git(dir, ["stash", "pop", "-q", "--index"]);
    throw new Error(
      `Fusionner ${target} entrerait en conflit avec le travail non commité sur ` +
        `${unmerged.slice(0, 5).join(", ")}${unmerged.length > 5 ? "…" : ""} : rien n'a changé. ` +
        "Commite ce travail d'abord, ou demande à l'agent de faire la fusion.",
    );
  }
  return (await git(dir, ["merge-base", "HEAD", target])).trim();
}

/** The files git has in conflict in the folder, paths as they are. */
async function unmergedFiles(dir: string): Promise<string[]> {
  const entries = (await git(dir, ["ls-files", "-u", "-z"])).split("\0").filter(Boolean);
  // Each entry is « mode object stage<TAB>path », once for each side of the conflict.
  return [...new Set(entries.map((entry) => entry.slice(entry.indexOf("\t") + 1)))];
}

/** How long asking the remote for its branch may take, before the last known copy is used. */
const FETCH_TIMEOUT_MS = 30_000;
/**
 * How long a new thread or a turn waits on the remote before it goes on with the folder's own
 * copy: GitHub slow or the computer offline must not hold the user's message.
 */
export const START_FETCH_TIMEOUT_MS = 8_000;
/** A remote asked less than this long ago is not asked again: the panel asks often. */
const FETCH_EVERY_MS = 60_000;
const fetchedAt = new Map<string, number>();
/** The fetch under way for each remote branch: one asked meanwhile waits for it. */
const fetching = new Map<string, Promise<unknown>>();

/**
 * The branch to compare a thread's branch with: `baseBranch` itself, or its copy on the
 * remote when that one is ahead (a pull request merged on GitHub), asked for again first.
 * When the remote cannot be reached, its last known copy is used.
 */
export async function syncTarget(
  dir: string,
  baseBranch: string,
  fetchTimeout = FETCH_TIMEOUT_MS,
): Promise<string> {
  // A remote may name its default branch with a dash first (`git clone` takes it as it is):
  // named so, git would read it as an option. Such a branch is given to git by its full ref,
  // and its remote copy found from its own ref, as `<branch>@{upstream}` cannot be.
  const local = branchRevision(baseBranch);
  let remoteRef = "";
  if (baseBranch.startsWith("-")) {
    const refs = await gitCode(dir, [
      "for-each-ref",
      "--format=%(refname) %(upstream:short)",
      `refs/heads/${baseBranch}`,
    ]);
    for (const line of refs.stdout.split(/\r?\n/)) {
      const [ref = "", upstream = ""] = line.split(" ");
      if (ref === `refs/heads/${baseBranch}`) remoteRef = upstream.trim();
    }
  } else {
    const upstream = await gitCode(dir, [
      "rev-parse",
      "--abbrev-ref",
      "--symbolic-full-name",
      `${baseBranch}@{upstream}`,
    ]);
    remoteRef = upstream.code === 0 ? upstream.stdout.trim() : "";
  }
  // A base that has no branch here, as a pull request taken over may target (release/v2):
  // the main remote's copy of it.
  const hasLocal =
    (await gitCode(dir, ["rev-parse", "-q", "--verify", `refs/heads/${baseBranch}^{commit}`]))
      .code === 0;
  if (!remoteRef && !hasLocal && safeBranch(baseBranch)) {
    const remote = await mainRemote(dir).catch(() => undefined);
    if (remote) remoteRef = `${remote}/${baseBranch}`;
  }
  const slash = remoteRef.indexOf("/");
  if (slash <= 0) return local;
  const remote = remoteRef.slice(0, slash);
  const remoteBranch = remoteRef.slice(slash + 1);
  const key = `${dir}\0${remoteRef}`;
  const last = fetchedAt.get(key) ?? 0;
  if (!fetching.has(key) && Date.now() - last > FETCH_EVERY_MS) {
    fetchedAt.set(key, Date.now());
    const run = (async () => {
      // Explicit refspec updates `refs/remotes/<remote>/<branch>` even on single-branch clones
      // whose `remote.<remote>.fetch` only maps the default branch.
      if (safeBranch(remoteBranch)) {
        await fetchBranches(dir, remote, [remoteBranch], fetchTimeout);
      } else {
        const auth = await githubGitAuth().catch(() => ({ args: [] as string[], env: {} }));
        await git(
          dir,
          [...auth.args, "fetch", "-q", "--no-tags", "--", remote, remoteBranch],
          auth.env,
          fetchTimeout,
        ).catch(() => undefined);
      }
    })().finally(() => fetching.delete(key));
    fetching.set(key, run);
  }
  // A fetch started by another thread a moment ago is waited for, within this one's own time.
  const under = fetching.get(key);
  if (under) {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      under,
      new Promise((resolve) => {
        timer = setTimeout(resolve, fetchTimeout);
      }),
    ]);
    clearTimeout(timer);
  }
  if ((await gitCode(dir, ["rev-parse", "-q", "--verify", `${remoteRef}^{commit}`])).code !== 0) {
    return local;
  }
  if (!hasLocal) return remoteRef;
  // The remote's copy when it is ahead, unless the local branch has commits it does not.
  const [localHead, remoteHead] = await Promise.all(
    [local, remoteRef].map(async (ref) => (await gitCode(dir, ["rev-parse", ref])).stdout.trim()),
  );
  if (localHead === remoteHead) return local;
  const ahead = await gitCode(dir, ["merge-base", "--is-ancestor", local, remoteRef]);
  return ahead.code === 0 ? remoteRef : local;
}

/**
 * Where a new thread's branch starts: the folder's branch, or its copy on the remote when
 * that one is ahead (pull requests merged on GitHub since the folder was last pulled), so a
 * thread never starts from an old copy. The remote is given a few seconds, then the folder's
 * own copy is used. When `moveFolder` says so, the folder itself is brought up to it as well,
 * the way `git pull --ff-only` would, but only when that is all it does; see
 * {@link fastForward}. It is asked last, once the remote answered, just before git moves it.
 */
export async function freshStart(
  projectDir: string,
  moveFolder: boolean | (() => boolean),
  fetchTimeoutMs = START_FETCH_TIMEOUT_MS,
): Promise<{ base: string; baseBranch?: string; subdir?: string }> {
  const start = await worktreeStart(projectDir);
  if (!start.baseBranch) return start;
  const target = await syncTarget(projectDir, start.baseBranch, fetchTimeoutMs);
  if (target === start.baseBranch) return start;
  const ahead = (
    await gitCode(projectDir, ["rev-parse", "-q", "--verify", `${target}^{commit}`])
  ).stdout.trim();
  if (!ahead) return start;
  const may = typeof moveFolder === "function" ? moveFolder : () => moveFolder;
  await fastForward(projectDir, start.baseBranch, target, start.base, ahead, may);
  return { ...start, base: ahead };
}

/**
 * Whether the folder's `branch` is the remote's default branch, `remoteRef` (« origin/main »)
 * being its copy under the same name: the one the remote's `HEAD` names, or `main` or `master`
 * when the clone never learned it. A branch of another name that follows it is not.
 */
async function isDefaultBranch(dir: string, branch: string, remoteRef: string): Promise<boolean> {
  const remote = remoteRef.slice(0, remoteRef.indexOf("/"));
  if (remoteRef !== `${remote}/${branch}`) return false;
  const named = await gitCode(dir, [
    "symbolic-ref",
    "-q",
    "--short",
    `refs/remotes/${remote}/HEAD`,
  ]);
  const head = named.code === 0 ? named.stdout.trim() : "";
  return head ? head === remoteRef : [`${remote}/main`, `${remote}/master`].includes(remoteRef);
}

/**
 * Moves the folder's branch forward to `to`, its copy `remoteRef` on the remote, when that is
 * the remote's default branch, the folder is still on `branch` at `from`, nothing in it is
 * the user's (no changed file, no file git does not track), and `may` still allows it. Run with the worktree changes, so
 * no `git worktree add` runs at the same time. Never fails: a folder it cannot move is simply
 * left where it was.
 */
function fastForward(
  dir: string,
  branch: string,
  remoteRef: string,
  from: string,
  to: string,
  may: () => boolean,
): Promise<void> {
  return oneAtATime(dir, async () => {
    if (!(await isDefaultBranch(dir, branch, remoteRef))) return;
    const [on, at, changed] = await Promise.all([
      gitCode(dir, ["branch", "--show-current"]),
      gitCode(dir, ["rev-parse", "HEAD"]),
      gitCode(dir, ["status", "--porcelain"]),
    ]);
    if (on.code || at.code || changed.code) return;
    if (on.stdout.trim() !== branch || at.stdout.trim() !== from || changed.stdout.trim()) return;
    // Asked again now: the user may have turned it off, or an agent started in the folder.
    if (!may()) return;
    await gitCode(dir, ["merge", "--ff-only", "-q", to]);
  });
}

/**
 * The repository's own `moon/*` branches, and `moonagentic/*` where a branch `moon` made
 * threads use that: name, commit, and when that commit was made.
 */
export async function moonBranchRefs(
  dir: string,
): Promise<{ name: string; commit: string; at: number }[]> {
  const out = await git(dir, [
    "for-each-ref",
    "--format=%(refname)%00%(objectname)%00%(committerdate:unix)",
    ...BRANCH_PREFIXES.map((prefix) => `refs/heads/${prefix}/`),
  ]);
  return out
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [ref = "", commit = "", at = "0"] = line.split("\0");
      return { name: ref.slice("refs/heads/".length), commit, at: Number(at) * 1000 };
    });
}

/** The branches checked out in one of the repository's worktrees, which git will not delete. */
export async function checkedOutBranches(dir: string): Promise<Set<string>> {
  const out = await git(dir, ["worktree", "list", "--porcelain"]);
  const prefix = "branch refs/heads/";
  return new Set(
    out
      .split(/\r?\n/)
      .filter((line) => line.startsWith(prefix))
      .map((line) => line.slice(prefix.length)),
  );
}

/**
 * Whether everything `branch` brings is already in `target`: merged into it, or squashed or
 * picked onto it, so that merging it again would change nothing.
 */
export async function mergedInto(dir: string, branch: string, target: string): Promise<boolean> {
  if ((await gitCode(dir, ["merge-base", "--is-ancestor", branch, target])).code === 0) return true;
  const merge = await gitCode(dir, ["merge-tree", "--write-tree", "--no-messages", target, branch]);
  if (merge.code !== 0) return false;
  const tree = await gitCode(dir, ["rev-parse", `${target}^{tree}`]);
  return tree.code === 0 && merge.stdout.split("\n")[0]?.trim() === tree.stdout.trim();
}

/** How many commits `branch` has that `target` has not. */
export async function commitsAhead(dir: string, branch: string, target: string): Promise<number> {
  const out = await gitCode(dir, ["rev-list", "--count", `${target}..${branch}`]);
  return out.code === 0 ? Number(out.stdout.trim()) || 0 : 0;
}

/**
 * Deletes a local branch, merged or not in git's own eyes: the caller checked it is. Waits
 * for the worktree changes on the repository, so a thread coming back from the archive at
 * that moment either finds its branch, or makes it again from where it started.
 */
export function deleteBranch(dir: string, branch: string): Promise<void> {
  return oneAtATime(dir, async () => {
    await git(dir, ["branch", "-D", "--", branch]);
  });
}

/**
 * The files that changed in the folder since `base`, committed or not, new ones included and
 * ignored ones left out; those deleted are not listed. Paths relative to the folder's root.
 */
export async function changedPaths(dir: string, base: string): Promise<string[]> {
  const [changed, added] = await Promise.all([
    git(dir, ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=ACMRT", base, "--"]),
    git(dir, ["ls-files", "-z", "--others", "--exclude-standard"]),
  ]);
  return [...new Set([...changed.split("\0"), ...added.split("\0")].filter(Boolean))];
}

/** A bounded, project-relative observation. Include deleted files and both sides of
 * renames. No fetch, external diff, checkout, or index refresh. */
export async function observePaths(dir: string, base: string, limit = 120) {
  const changes = new Set<string>();
  let omitted = 0;
  const read = async (args: string[]) => {
    let tail = "";
    await gitStream(dir, args, { GIT_OPTIONAL_LOCKS: "0" }, (text) => {
      const names = (tail + text).split("\0");
      tail = names.pop()!;
      for (const name of names) {
        if (!name || changes.has(name)) continue;
        if (changes.size >= limit || name.length > 400) omitted++;
        else changes.add(name);
      }
    });
    if (tail) omitted++;
  };
  await read([
    "diff",
    "--relative",
    "--name-only",
    "--no-renames",
    "--no-ext-diff",
    "-z",
    base,
    "--",
    ".",
  ]);
  await read(["ls-files", "-z", "--others", "--exclude-standard", "--", "."]);
  return { changes: [...changes].sort(), omitted };
}

/** A branch name GitHub gave, kept only when git could read it as nothing else. */
export const safeBranch = (name: string) =>
  /^[A-Za-z0-9._/-]{1,200}$/.test(name) && !name.startsWith("-") && !name.includes("..")
    ? name
    : undefined;

/**
 * Brings a pull request's commits into the repository, under refs no branch list shows, and
 * says where its changes start: the merge base of its last commit with its base branch.
 * Its base is fetched each time, its last commit only when it is not here yet.
 */
export async function fetchPullRequest(
  dir: string,
  number: number,
  head: string,
  base: string,
): Promise<{ head: string; mergeBase: string }> {
  if (!/^[0-9a-f]{40,64}$/i.test(head)) throw new Error("GitHub n'a pas donné le dernier commit.");
  const branch = safeBranch(base);
  const remotes = (await git(dir, ["remote"])).split("\n").filter(Boolean);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  const ref = `refs/moonagentic/review/${number}`;
  const has = async (what: string) =>
    (await gitCode(dir, ["rev-parse", "-q", "--verify", `${what}^{commit}`])).code === 0;
  // The base is always fetched, as it moves on GitHub: an old one here would show changes
  // that are not the pull request's. The head is fetched only when its commit is not here.
  const wanted = [
    ...((await has(head)) ? [] : [`+refs/pull/${number}/head:${ref}/head`]),
    ...(branch ? [`+refs/heads/${branch}:${ref}/base`] : []),
  ];
  if (remote && wanted.length) {
    const auth = await githubGitAuth().catch(() => ({ args: [] as string[], env: {} }));
    await git(
      dir,
      [...auth.args, "fetch", "-q", "--no-tags", remote, ...wanted],
      auth.env,
      NETWORK_TIMEOUT_MS,
    ).catch(() => undefined);
  }
  if (!(await has(head))) {
    throw new Error(
      `Je n'ai pas pu récupérer le code de la PR #${number} : vérifie l'accès au dépôt sur GitHub.`,
    );
  }
  const candidates = [
    `${ref}/base`,
    ...(branch && remote ? [`refs/remotes/${remote}/${branch}`] : []),
    ...(branch ? [`refs/heads/${branch}`] : []),
  ];
  for (const candidate of candidates) {
    if (!(await has(candidate))) continue;
    const found = await gitCode(dir, ["merge-base", candidate, head]);
    if (found.code === 0 && found.stdout.trim()) return { head, mergeBase: found.stdout.trim() };
  }
  throw new Error(`Je ne trouve pas la branche ${branch ?? "de base"} de la PR #${number}.`);
}

/** The remote a repository fetches from and pushes to: `origin`, else its only one. */
async function mainRemote(dir: string): Promise<string | undefined> {
  const remotes = (await git(dir, ["remote"]))
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter(Boolean);
  return remotes.includes("origin") ? "origin" : remotes[0];
}

/** Brings these branches of the remote under `refs/remotes/<remote>/`; says whether it could. */
async function fetchBranches(
  dir: string,
  remote: string,
  branches: string[],
  timeout: number,
): Promise<boolean> {
  const auth = await githubGitAuth().catch(() => ({ args: [] as string[], env: {} }));
  return git(
    dir,
    [
      ...auth.args,
      "fetch",
      "-q",
      "--no-tags",
      remote,
      ...branches.map((b) => `+refs/heads/${b}:refs/remotes/${remote}/${b}`),
    ],
    auth.env,
    timeout,
  ).then(
    () => true,
    () => false,
  );
}

/** Where `branch` leaves `base`, from the remote's copy of `base` or else the local one. */
async function startOnBase(
  dir: string,
  remote: string | undefined,
  base: string | undefined,
  branch: string,
): Promise<string | undefined> {
  const candidates = [
    ...(base && remote ? [`refs/remotes/${remote}/${base}`] : []),
    ...(base ? [`refs/heads/${base}`] : []),
  ];
  for (const candidate of candidates) {
    const found = await gitCode(dir, ["merge-base", candidate, branch]);
    if (found.code === 0 && found.stdout.trim()) return found.stdout.trim();
  }
  return undefined;
}

/**
 * Whether `branch` is the repository's default branch on its main remote (or `main`/`master`
 * when the remote's `HEAD` is unknown): a thread must never take it over to push to it directly.
 */
export async function isRepoDefaultBranch(dir: string, branch: string): Promise<boolean> {
  const remote = await mainRemote(dir).catch(() => undefined);
  if (!remote) return branch === "main" || branch === "master";
  return isDefaultBranch(dir, branch, `${remote}/${branch}`);
}

/**
 * Readies `branch`, the branch of pull request #`number` that someone else opened, for a thread
 * to work on: brought from the remote, its local branch made at the pull request's last commit
 * or moved up to it when behind. A local branch with commits of its own is never moved back:
 * they are someone's work, while a diverged local branch is refused clearly. Says where the
 * pull request's changes start, from its base branch.
 */
export async function takeOverBranch(
  dir: string,
  options: { branch: string; base: string; number: number; head?: string | undefined },
): Promise<{ base: string }> {
  const { number } = options;
  const branch = safeBranch(options.branch);
  if (!branch) {
    throw new Error(
      `La branche « ${options.branch} » de la PR #${number} a un nom que MoonAgentic ne prend pas.`,
    );
  }
  const base = safeBranch(options.base);
  if (base && branch === base) {
    throw new Error(
      `La PR #${number} a la même branche source et cible (${branch}) : impossible de la reprendre.`,
    );
  }
  const remote = await mainRemote(dir);
  if (!remote) throw new Error("Ce dépôt n'a pas de remote d'où prendre la branche de la PR.");
  if (await isDefaultBranch(dir, branch, `${remote}/${branch}`)) {
    throw new Error(
      `La PR #${number} part de la branche par défaut (${branch}) : MoonAgentic ne pousse pas directement dessus.`,
    );
  }
  const head = options.head && /^[0-9a-f]{40,64}$/i.test(options.head) ? options.head : undefined;
  const toFetch = [...new Set([branch, ...(base ? [base] : [])])];
  const fetched = await fetchBranches(dir, remote, toFetch, NETWORK_TIMEOUT_MS);
  const tracking = `refs/remotes/${remote}/${branch}`;
  const commitOf = async (ref: string) => {
    const found = await gitCode(dir, ["rev-parse", "-q", "--verify", `${ref}^{commit}`]);
    return found.code === 0 ? found.stdout.trim() : undefined;
  };
  await oneAtATime(dir, async () => {
    // Prune deleted worktrees first so stale entries never permanently block taking over the PR.
    await git(dir, ["worktree", "prune"]).catch(() => undefined);
    const [tip, local] = await Promise.all([commitOf(tracking), commitOf(`refs/heads/${branch}`)]);
    if (!fetched) {
      // Without a successful fetch, only proceed when the exact commit GitHub reported is already
      // present locally (or an ancestor of unpushed local commits) so stale history is never used.
      const hasHead =
        !!head &&
        (tip === head ||
          local === head ||
          (!!local &&
            (await gitCode(dir, ["merge-base", "--is-ancestor", head, local])).code === 0));
      if (!hasHead) {
        throw new Error(
          `Je n'ai pas pu récupérer la branche ${branch} de la PR #${number} : vérifie l'accès au dépôt sur GitHub.`,
        );
      }
    }
    if (!tip && !local) {
      throw new Error(
        `Je n'ai pas pu récupérer la branche ${branch} de la PR #${number} : vérifie l'accès au dépôt sur GitHub.`,
      );
    }
    if ((await checkedOutBranches(dir)).has(branch)) {
      throw new Error(
        `La branche ${branch} de la PR #${number} est déjà ouverte dans une autre copie de travail de ce dépôt (le dossier du projet, peut-être) : change de branche là-bas, puis réessaie.`,
      );
    }
    // Only trust `tip` as the PR's current commit when the fetch succeeded or it matches `head`.
    const remoteTip = fetched ? tip : head && tip === head ? tip : undefined;
    if (!local) {
      await git(dir, ["branch", "--no-track", "--", branch, remoteTip!]);
    } else if (remoteTip && remoteTip !== local) {
      if ((await gitCode(dir, ["merge-base", "--is-ancestor", local, remoteTip])).code === 0) {
        // Only forward, and only from where it was just seen.
        await git(dir, ["update-ref", `refs/heads/${branch}`, remoteTip, local]);
      } else if (
        (await gitCode(dir, ["merge-base", "--is-ancestor", remoteTip, local])).code !== 0
      ) {
        // Diverged local branch vs GitHub PR (rebase, force-push, or competing commits): refuse
        // rather than silently starting from stale commits that cannot be pushed.
        throw new Error(
          `La branche locale ${branch} a divergé de la PR #${number} sur GitHub : réconcilie-la ou supprime ta copie locale avant de reprendre la PR.`,
        );
      }
      // Otherwise remoteTip is an ancestor of local: keep the local branch's unpushed commits.
    }
    // A plain `git pull` or `git push` the agent runs itself goes to the same branch.
    if (tip) {
      await gitCode(dir, ["branch", `--set-upstream-to=${remote}/${branch}`, "--", branch]);
    }
  });
  const start = await startOnBase(dir, remote, base, `refs/heads/${branch}`);
  if (!start) {
    throw new Error(`Je ne trouve pas la branche ${base ?? "de base"} de la PR #${number}.`);
  }
  return { base: start };
}

/**
 * Brings a thread's folder up to its pull request's branch on the remote, when others pushed
 * to it meanwhile: only forward, only when the folder is on that branch with nothing left
 * uncommitted, and only while `may` still allows it inside the repository lock. Says where the
 * pull request's changes start now, or undefined when nothing moved. Never fails: a folder it
 * cannot bring up is left as it is.
 */
export async function catchUpBranch(
  dir: string,
  options: {
    branch: string;
    base?: string | undefined;
    /** Repository folder to serialize branch/worktree mutations with; defaults to `dir`. */
    repoDir?: string | undefined;
    /** Re-checked inside the repository lock right before moving HEAD. */
    may?: (() => boolean) | undefined;
  },
): Promise<string | undefined> {
  try {
    const may = options.may ?? (() => true);
    if (!may()) return undefined;
    const branch = safeBranch(options.branch);
    const remote = await mainRemote(dir);
    if (!branch || !remote || !may()) return undefined;
    const base = options.base ? safeBranch(options.base) : undefined;
    const toFetch = [...new Set([branch, ...(base ? [base] : [])])];
    const fetched = await fetchBranches(dir, remote, toFetch, START_FETCH_TIMEOUT_MS);
    if (!fetched || !may()) return undefined;
    const tracking = `refs/remotes/${remote}/${branch}`;
    return await oneAtATime(options.repoDir ?? dir, async () => {
      if (!may()) return undefined;
      const [on, head, tip, changed] = await Promise.all([
        gitCode(dir, ["branch", "--show-current"]),
        gitCode(dir, ["rev-parse", "HEAD"]),
        gitCode(dir, ["rev-parse", "-q", "--verify", `${tracking}^{commit}`]),
        gitCode(dir, ["status", "--porcelain"]),
      ]);
      if (on.code || head.code || tip.code || changed.code) return undefined;
      if (on.stdout.trim() !== branch || changed.stdout.trim()) return undefined;
      if (head.stdout.trim() === tip.stdout.trim()) return undefined;
      const behind = await gitCode(dir, ["merge-base", "--is-ancestor", "HEAD", tracking]);
      if (behind.code !== 0) return undefined;
      // Re-checked right before moving HEAD so a cancelled turn or shutdown never mutates it.
      if (!may()) return undefined;
      const moved = await gitCode(dir, ["merge", "--ff-only", "-q", tracking]);
      if (moved.code !== 0) return undefined;
      return await startOnBase(dir, remote, base, "HEAD");
    });
  } catch {
    return undefined;
  }
}
