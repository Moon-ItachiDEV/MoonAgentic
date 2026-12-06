// What the composer can point at in a thread's folder: files for `@`, skills for `$`,
// and the project's own `/` commands. Every path a client names is checked to stay inside
// the folder, symbolic links included.
import { execFile } from "node:child_process";
import { type Dirent, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MAX_SETUP_FILE, type ProjectCommand, type Skill } from "@moonagentic/protocol";
import { GIT_QUIET } from "./git-own.ts";
import {
  antigravityList,
  antigravityPlugins,
  claudePlugins,
  ScanBudget,
  type SkillFolder,
  skillsUnder,
  within,
} from "./skill-places.ts";

/** Beyond this many files, the listing stops: `@` then finds only what it saw. */
export const MAX_FILES = 20_000;
const LISTING_TTL_MS = 10_000;
/** Folders a walk skips when the folder is not a git repository. */
const SKIPPED = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  "dist",
  "build",
  "target",
  ".next",
  ".cache",
]);
const MAX_DEPTH = 12;

/** How many folders' listings are kept at most: each can hold thousands of paths. */
export const LISTINGS_KEPT = 16;

/**
 * Folder listings kept a few seconds, for a few folders: the screens of one thread ask for
 * the same one again and again, while a server on for weeks sees hundreds of folders.
 */
export class Listings {
  private readonly kept = new Map<
    string,
    { at: number; files: Promise<string[]>; timer: NodeJS.Timeout }
  >();

  private readonly ttl: number;

  constructor(ttl: number) {
    this.ttl = ttl;
  }

  /** The folder's listing, younger than `maxAge` if one was made, or `list`'s. */
  get(dir: string, maxAge: number, list: () => Promise<string[]>): Promise<string[]> {
    const cached = this.kept.get(dir);
    if (cached && Date.now() - cached.at < maxAge) return cached.files;
    this.drop(dir);
    const files = list();
    const timer = setTimeout(() => this.drop(dir, files), this.ttl);
    timer.unref();
    this.kept.set(dir, { at: Date.now(), files, timer });
    // The oldest goes first.
    for (const old of this.kept.keys()) {
      if (this.kept.size <= LISTINGS_KEPT) break;
      this.drop(old);
    }
    files.catch(() => this.drop(dir, files));
    return files;
  }

  /** How many listings are kept now. */
  get size(): number {
    return this.kept.size;
  }

  /** Forgets the folder's listing: `files` only, when given, not one made since. */
  private drop(dir: string, files?: Promise<string[]>): void {
    const cached = this.kept.get(dir);
    if (!cached || (files && cached.files !== files)) return;
    clearTimeout(cached.timer);
    this.kept.delete(dir);
  }
}

export const listings = new Listings(LISTING_TTL_MS);

/** The folder's files, relative and with `/` separators, ignored ones left out. */
export function listFiles(dir: string): Promise<string[]> {
  return listings.get(dir, LISTING_TTL_MS, () => gitFiles(dir).catch(() => walk(dir)));
}

/** Runs `git ls-files` with these options, and gives the paths it lists. */
function lsFiles(dir: string, options: string[]): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...GIT_QUIET, "ls-files", "-z", ...options],
      // A listing that hangs falls back to walking the folder; no console window on Windows.
      { cwd: dir, maxBuffer: 64 * 1024 * 1024, timeout: 30_000, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout.split("\0").filter(Boolean))),
    );
  });
}

/**
 * The files git sees in the folder, ignored ones left out: tracked ones still on disk (one
 * removed but not yet committed is gone), and new ones. Fails rather than guess when git does.
 */
export async function gitFiles(dir: string): Promise<string[]> {
  const [files, deleted] = await Promise.all([
    lsFiles(dir, ["--cached", "--others", "--exclude-standard", "--deduplicate"]),
    lsFiles(dir, ["--deleted"]),
  ]);
  const gone = new Set(deleted);
  return files.filter((f) => !gone.has(f)).slice(0, MAX_FILES);
}

/**
 * Walks a folder that is not a git repository. Each folder is read without blocking, so a
 * large one (a home folder, a disk of photos) never stops the server answering meanwhile.
 */
export async function walk(dir: string): Promise<string[]> {
  const files: string[] = [];
  const visit = async (rel: string, depth: number) => {
    if (files.length >= MAX_FILES || depth > MAX_DEPTH) return;
    let entries: Dirent[];
    try {
      entries = await readdir(path.join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= MAX_FILES) return;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name)) await visit(child, depth + 1);
      } else if (entry.isFile()) {
        files.push(child);
      }
    }
  };
  await visit("", 0);
  return files;
}

/** Ranks files for what was typed after `@`: the file's own name first, then its path. */
export function searchFiles(files: string[], query: string, limit = 30): string[] {
  const q = query.trim().toLowerCase().replaceAll("\\", "/");
  if (!q) {
    // Nothing typed yet: the shallowest files, which are the project's main ones.
    return files
      .slice()
      .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
      .slice(0, limit);
  }
  const scored: { file: string; score: number }[] = [];
  for (const file of files) {
    const lower = file.toLowerCase();
    const base = lower.slice(lower.lastIndexOf("/") + 1);
    let score: number;
    if (base === q) score = 0;
    else if (base.startsWith(q)) score = 1;
    else if (base.includes(q)) score = 2;
    else if (lower.includes(q)) score = 3;
    else if (subsequence(q, lower)) score = 4;
    else continue;
    scored.push({ file, score: score * 10_000 + file.length });
  }
  scored.sort((a, b) => a.score - b.score || a.file.localeCompare(b.file));
  return scored.slice(0, limit).map((s) => s.file);
}

const subsequence = (needle: string, hay: string) => {
  let i = 0;
  for (const ch of hay) if (ch === needle[i]) i += 1;
  return i === needle.length;
};

/**
 * The absolute path of a file named relative to `dir`, or undefined when it is not a file
 * inside `dir`: no absolute path, no `..`, and no symbolic link leading outside.
 */
export function resolveInside(dir: string, rel: string): string | undefined {
  if (!rel || rel.includes("\0") || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) {
    return undefined;
  }
  if (rel.split(/[\\/]/).some((part) => part === "..")) return undefined;
  try {
    // The system's own answer, as `fs/promises` gives it: on Windows the JS one keeps a short
    // name (`RUNNER~1`) the other spells out, and the same file would not be the same path.
    const root = realpathSync.native(dir);
    const real = realpathSync.native(path.resolve(dir, rel));
    const inside = path.relative(root, real);
    if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) return undefined;
    return statSync(real).isFile() ? real : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `@path` written in a message: after a space or at the start, up to the next space, or
 * `@"path with spaces"` between quotes.
 */
const MENTION = /(?<=^|[\s(])@(?:"([^"\n]+)"|([^\s@]+))/g;
/** `$name` written in a message, in the same way. */
const SKILL_CALL = /(?<=^|[\s(])\$([A-Za-z0-9][\w.:-]*)/g;
const MAX_MENTIONS = 20;

/** The files a message mentions with `@`, as found in `dir`. */
export function mentionedFiles(text: string, dir: string): { rel: string; abs: string }[] {
  const found = new Map<string, string>();
  for (const match of text.matchAll(MENTION)) {
    if (found.size >= MAX_MENTIONS) break;
    const raw = match[1] ?? match[2] ?? "";
    // A sentence may end right after the path.
    for (const rel of [raw, raw.replace(/[.,;:!?)\]'"»]+$/, "")]) {
      const abs = rel && resolveInside(dir, rel);
      if (abs) {
        found.set(rel.replaceAll("\\", "/"), abs);
        break;
      }
    }
  }
  return [...found].map(([rel, abs]) => ({ rel, abs }));
}

/** The skills a message calls with `$`, among those offered. */
export function calledSkills<T extends { name: string }>(text: string, skills: T[]): T[] {
  // A sentence may end right after the name.
  const names = new Set(
    [...text.matchAll(SKILL_CALL)].map((m) => (m[1] ?? "").replace(/[.:-]+$/, "").toLowerCase()),
  );
  return skills.filter((s) => names.has(s.name.toLowerCase())).slice(0, MAX_MENTIONS);
}

/** Reads the `key: value` lines between the `---` fences at the top of a Markdown file. */
export function frontMatter(source: string): { fields: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  if (!match) return { fields: {}, body: source };
  const fields: Record<string, string> = {};
  const lines = (match[1] ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const field = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(lines[i]!);
    if (!field?.[1]) continue;
    let value = (field[2] ?? "").trim();
    // A value on the lines set in under its key (`description: >` or `|`): one line of text.
    if (/^[>|][-+]?$/.test(value)) {
      const parts: string[] = [];
      while (i + 1 < lines.length && (/^[ \t]/.test(lines[i + 1]!) || !lines[i + 1]!.trim())) {
        i += 1;
        if (lines[i]!.trim()) parts.push(lines[i]!.trim());
      }
      value = parts.join(" ");
    } else {
      value = unquote(value);
    }
    fields[field[1].toLowerCase()] = value;
  }
  return { fields, body: source.slice(match[0].length) };
}

/** A front matter value without its quotes; a double-quoted one may hold escapes. */
function unquote(value: string): string {
  if (/^".*"$/.test(value)) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === "string") return parsed;
    } catch {
      // read as it is below
    }
  }
  return value.replace(/^(["'])(.*)\1$/, "$2");
}

export interface SkillRecord extends Skill {
  /** Absolute path of its `SKILL.md`. */
  file: string;
}

/** Where agents keep skills inside a project; Antigravity's are `.gemini` and `.agent`. */
export const PROJECT_SKILL_ROOTS = [
  ".claude/skills",
  ".agents/skills",
  ".codex/skills",
  ".gemini/skills",
  ".agent/skills",
  ".cursor/skills",
];
/** Where they keep the user's own, in the home folder; Antigravity's are the `.gemini` ones. */
const USER_SKILL_ROOTS = [
  ".claude/skills",
  ".agents/skills",
  ".codex/skills",
  ".gemini/skills",
  ".gemini/config/skills",
  ".gemini/antigravity-cli/skills",
  ".cursor/skills",
];
/** Antigravity's lists of skills, in a project then in the home folder. */
const PROJECT_SKILL_LISTS = [".agents/skills.json", ".agent/skills.json"];
const USER_SKILL_LIST = ".gemini/config/skills.json";
const MAX_SKILL_FILE = MAX_SETUP_FILE;
const SKILL_NAME = /^[A-Za-z0-9][\w.:-]*$/;

/** Where Hermes keeps its own skills: `HERMES_HOME`, else `~/.hermes`. */
export function hermesSkillsDir(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const base = env.HERMES_HOME?.trim() || path.join(home, ".hermes");
  return path.join(base, "skills");
}

/** A front matter yes or no: `true` / `false`, quoted or not, in any case. */
const flag = (value: string | undefined): boolean | undefined => {
  const v = value?.trim().toLowerCase();
  return v === "true" ? true : v === "false" ? false : undefined;
};

/**
 * Skills found in the project and in the user's home folder, the project's winning on a
 * name: the agents' skills folders, Antigravity's `skills.json` lists, then the skills of
 * the plugins Claude Code and Antigravity load (called `plugin:skill`). One budget bounds
 * what is read.
 */
export function findSkills(
  dir: string,
  home: string,
  env: NodeJS.ProcessEnv = process.env,
  budget: ScanBudget = new ScanBudget(),
): SkillRecord[] {
  const byName = new Map<string, SkillRecord>();
  const homeAbs = path.resolve(home);
  const add = (folder: SkillFolder) => {
    const abs = path.join(folder.dir, "SKILL.md");
    // A cloned project may hold links to files outside it, such as a key or a token:
    // its skills must stay inside it. Links in the home folder are the user's own.
    const file = folder.inside
      ? resolveInside(folder.inside, path.relative(folder.inside, abs))
      : abs;
    if (!file) return;
    const source = budget.read(file, MAX_SKILL_FILE);
    if (source === undefined) return;
    const { fields, body } = frontMatter(source);
    const own = (fields.name || path.basename(folder.dir)).trim();
    const name = folder.plugin ? `${folder.plugin}:${own}` : own;
    if (!SKILL_NAME.test(name) || byName.has(name.toLowerCase())) return;
    const shownFrom = folder.inside ?? (within(homeAbs, path.resolve(abs)) ? homeAbs : undefined);
    const shown = shownFrom ? path.relative(shownFrom, abs).split(path.sep).join("/") : abs;
    byName.set(name.toLowerCase(), {
      name,
      description: fields.description || firstLine(body),
      scope: folder.scope,
      path: shown,
      file,
      ...(flag(fields["user-invocable"]) === false ? { userInvocable: false as const } : {}),
      ...(flag(fields["disable-model-invocation"]) === true
        ? { modelInvocable: false as const }
        : {}),
      ...(folder.plugin ? { plugin: folder.plugin } : {}),
    });
  };
  const project = { scope: "project" as const, inside: dir };
  for (const root of PROJECT_SKILL_ROOTS) {
    skillsUnder(path.join(dir, root), budget, project).forEach(add);
  }
  for (const list of PROJECT_SKILL_LISTS) {
    antigravityList(path.join(dir, list), "project", budget, dir).forEach(add);
  }
  if (homeAbs !== path.resolve(dir)) {
    const user = { scope: "user" as const };
    const claudeOwn = env.CLAUDE_CONFIG_DIR?.trim();
    const roots = [
      ...USER_SKILL_ROOTS.map((r) => path.join(home, r)),
      ...(claudeOwn ? [path.join(claudeOwn, "skills")] : []),
      hermesSkillsDir(env, home),
    ];
    for (const root of roots) skillsUnder(root, budget, user).forEach(add);
    antigravityList(path.join(home, USER_SKILL_LIST), "user", budget).forEach(add);
    claudePlugins(dir, home, env, budget).forEach(add);
    antigravityPlugins(home, budget).forEach(add);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const firstLine = (body: string) =>
  (body.split(/\r?\n/).find((l) => l.trim()) ?? "")
    .replace(/^#+\s*/, "")
    .trim()
    .slice(0, 200);

export const COMMANDS_DIR = ".moonagentic/commands";

/** The project's own commands: one Markdown file each, named after the command. */
export function findProjectCommands(dir: string): ProjectCommand[] {
  let entries;
  try {
    entries = readdirSync(path.join(dir, COMMANDS_DIR), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .flatMap((entry): ProjectCommand[] => {
      const name = entry.name.replace(/\.md$/i, "").toLowerCase();
      if (!entry.isFile() && !entry.isSymbolicLink()) return [];
      if (!entry.name.toLowerCase().endsWith(".md")) return [];
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) return [];
      // Read only when it stays inside the project, links included, and is not too big.
      const file = resolveInside(dir, `${COMMANDS_DIR}/${entry.name}`);
      if (!file) return [];
      try {
        if (statSync(file).size > MAX_SKILL_FILE) return [];
        const source = readFileSync(file, "utf8");
        const { fields, body } = frontMatter(source);
        const template = body.trim();
        if (!template) return [];
        return [{ name, description: fields.description || firstLine(template), template }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Content blocks sent along with a message, for the files and skills it points at. */
export type PromptLink =
  | { type: "resource_link"; uri: string; name: string; description?: string }
  | { type: "resource"; resource: { uri: string; text: string; mimeType?: string } }
  | { type: "text"; text: string };

const MAX_EMBED = 100 * 1024;

/**
 * What the agent receives for each file or skill: the file's text itself when the agent
 * accepts embedded context and the file is small text, a link to it otherwise.
 */
export function promptLinks(
  targets: {
    abs: string;
    name: string;
    description?: string;
    /**
     * Its text goes in the message itself when the agent takes no embedded file: a skill the
     * agent would not load on its own from a link (`disable-model-invocation`).
     */
    inline?: boolean;
  }[],
  embed: boolean,
): PromptLink[] {
  return targets.map(({ abs, name, description, inline }) => {
    const uri = pathToFileURL(abs).href;
    if (inline && !embed) {
      try {
        if (statSync(abs).size <= MAX_EMBED) {
          const buffer = readFileSync(abs);
          if (!buffer.includes(0)) {
            const text = frontMatter(buffer.toString("utf8")).body.trim();
            const bare = name.replace(/^\$/, "");
            return {
              type: "text",
              text: `L'utilisateur appelle la skill ${bare}. Suis ses instructions :\n\n<skill name="${bare}">\n${text}\n</skill>`,
            };
          }
        }
      } catch {
        // sent as a link below
      }
    }
    if (embed) {
      try {
        if (statSync(abs).size <= MAX_EMBED) {
          const buffer = readFileSync(abs);
          if (!buffer.includes(0)) {
            return { type: "resource", resource: { uri, text: buffer.toString("utf8") } };
          }
        }
      } catch {
        // sent as a link below
      }
    }
    return { type: "resource_link", uri, name, ...(description ? { description } : {}) };
  });
}
