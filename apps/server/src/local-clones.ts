import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { LocalClone } from "@moonagentic/protocol";
import { parseGithubRepo } from "./github.ts";

/** Folders never worth looking into for a project: system, caches, dependencies. */
const SKIP = new Set([
  "node_modules",
  "AppData",
  "Library",
  "Applications",
  "Application Data",
  "OneDrive",
  "Pictures",
  "Music",
  "Videos",
  "Movies",
  "snap",
  "go",
  "venv",
  ".venv",
]);
/**
 * Hidden folders, heavy ones, and OneDrive's (« OneDrive - Société » too): reading there can
 * make Windows download files the user left in the cloud.
 */
function skipped(name: string): boolean {
  return name.startsWith(".") || SKIP.has(name) || /^OneDrive\b/i.test(name);
}

/** Enough to cover a home folder two levels down without walking a whole disk. */
const MAX_FOLDERS = 4000;

/** The `origin` remote written in a repository's `.git/config`, read without running git. */
export function originUrl(config: string): string | undefined {
  let inOrigin = false;
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inOrigin = /^\[remote\s+"origin"\]$/.test(line);
      continue;
    }
    const match = inOrigin && /^url\s*=\s*(.+)$/.exec(line);
    if (match) return match[1]!.trim();
  }
  return undefined;
}

async function isDir(dir: string): Promise<boolean> {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

/** The clone in `dir`, when `dir` holds a repository of its own (not a worktree). */
async function cloneAt(dir: string): Promise<LocalClone | undefined> {
  if (!(await isDir(path.join(dir, ".git")))) return undefined;
  let config = "";
  try {
    config = await readFile(path.join(dir, ".git", "config"), "utf8");
  } catch {
    // a repository being made: its folder is still worth showing
  }
  const url = originUrl(config);
  const repo = url ? parseGithubRepo(url) : undefined;
  return {
    path: dir,
    name: path.basename(dir),
    ...(repo ? { repo: `${repo.owner}/${repo.name}` } : {}),
  };
}

const key = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);

/**
 * The git folders found in and just under each root (two levels for the first), and the
 * projects' own folders, each once. Hidden folders and the usual heavy ones are skipped, and
 * the walk stops after a few thousand folders, so it stays quick on a big disk.
 */
/** Concurrent filesystem probes while scanning for local git clones. */
const SCAN_CONCURRENCY = 16;

export async function findClones(
  roots: { dir: string; depth: number }[],
  projects: { id: string; path: string }[],
): Promise<LocalClone[]> {
  const found = new Map<string, LocalClone>();
  const projectClones = await Promise.all(
    projects.map(async (p) => ({ p, clone: await cloneAt(p.path) })),
  );
  for (const { p, clone } of projectClones) {
    found.set(key(path.resolve(p.path)), {
      ...(clone ?? { path: p.path, name: path.basename(p.path) }),
      projectId: p.id,
    });
  }
  const visitedPaths = new Set<string>(found.keys());
  const queue: { dir: string; depth: number }[] = [];
  const seenRoots = new Set<string>();
  const rootEntries = await Promise.all(
    roots.map(async (root) => {
      const k = key(path.resolve(root.dir));
      if (seenRoots.has(k)) return [];
      seenRoots.add(k);
      if (!(await isDir(root.dir))) return [];
      try {
        const entries = await readdir(root.dir, { withFileTypes: true });
        return entries
          .filter((entry) => entry.isDirectory() && !skipped(entry.name))
          .map((entry) => ({ dir: path.join(root.dir, entry.name), depth: root.depth - 1 }));
      } catch {
        return [];
      }
    }),
  );
  for (const batch of rootEntries) queue.push(...batch);

  let visited = 0;
  let head = 0;
  let active = 0;
  await new Promise<void>((resolve) => {
    const pump = () => {
      while (active < SCAN_CONCURRENCY && head < queue.length && visited < MAX_FOLDERS) {
        const item = queue[head++]!;
        const k = key(path.resolve(item.dir));
        if (visitedPaths.has(k)) continue;
        visitedPaths.add(k);
        visited += 1;
        active += 1;
        void (async () => {
          try {
            const clone = await cloneAt(item.dir);
            if (clone) {
              found.set(k, clone);
              return; // a repository's own folders are its business
            }
            if (item.depth <= 0) return;
            const entries = await readdir(item.dir, { withFileTypes: true }).catch(() => []);
            for (const entry of entries) {
              if (entry.isDirectory() && !skipped(entry.name)) {
                queue.push({ dir: path.join(item.dir, entry.name), depth: item.depth - 1 });
              }
            }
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
  return [...found.values()];
}

/**
 * Where a new project goes: next to the last project added, or a `Projets` folder in the
 * home folder for the very first one.
 */
export function defaultParent(
  projects: { path: string; createdAt: number }[],
  home: string,
): string {
  const last = [...projects].sort((a, b) => b.createdAt - a.createdAt)[0];
  if (last) {
    const parent = path.dirname(path.resolve(last.path));
    // A project right in the home folder, or at a drive's root, says nothing of where to put more.
    if (parent !== path.resolve(last.path) && parent !== path.resolve(home)) return parent;
  }
  return path.join(home, "Projets");
}

/**
 * Where people usually keep their clones, besides the home folder itself: GitHub Desktop's and
 * Visual Studio's folders on Windows, and the usual names elsewhere.
 */
export function usualRoots(home: string): { dir: string; depth: number }[] {
  return [
    { dir: path.join(home, "Documents", "GitHub"), depth: 1 },
    { dir: path.join(home, "source", "repos"), depth: 1 },
    { dir: home, depth: 2 },
  ];
}
