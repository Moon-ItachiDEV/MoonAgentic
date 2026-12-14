// Skills installed for the agents: found in the folders each agent reads, installed from a
// GitHub repository (MoonAgentic clones it and copies the skills itself), or by a command
// the user typed and saw before it ran. One skill is one folder holding a `SKILL.md`, copied
// into the folder of each agent it is given to, in the home folder (every project) or in a
// project's folder.
import { createHash } from "node:crypto";
import { readContract, skillExamples, type SkillTrial } from "@moonagentic/protocol/skill-contract";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type FoundSkill,
  type InstalledSkill,
  MAX_SETUP_FILE,
  SKILL_AGENTS,
  type SkillAgent,
  type SkillCommandPlan,
  type SkillLatest,
  type SkillRunEnd,
  type SkillSource,
  SKILL_REF,
  SKILL_USAGES,
  type SkillRunInfo,
  type SkillRunStart,
  type SkillUsage,
} from "@moonagentic/protocol";
import { frontMatter, hermesSkillsDir } from "./files.ts";
import { shallowClone } from "./github.ts";
import { agentEnv } from "./session.ts";
import { plainLabel } from "./labels.ts";
import { checkSkillCommand, PUBLIC_REGISTRY } from "./skill-command.ts";
import { killTree } from "./spawn.ts";

/** A refusal worth showing as it is. */
export class SkillError extends Error {}

export type SkillScope = "user" | "project";

/** A skill's folder name, the same on every system. */
const NAME = /^[A-Za-z0-9][\w.-]{0,99}$/;

/**
 * The folders each agent reads skills from, relative to the base (the home folder, or the
 * project's), absolute for Hermes. MoonAgentic installs into the first one.
 */
export function agentRoots(
  scope: SkillScope,
  agent: SkillAgent,
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
): string[] {
  switch (agent) {
    case "claude":
      return [".claude/skills"];
    case "codex":
      return [".agents/skills", ".codex/skills"];
    case "antigravity":
      return scope === "project"
        ? [".agent/skills", ".gemini/skills"]
        : [".gemini/antigravity-cli/skills", ".gemini/skills", ".gemini/config/skills"];
    case "hermes":
      // Hermes reads its own folder only: it has no skills of a project.
      return scope === "user" ? [hermesSkillsDir(env, home)] : [];
  }
}

/** Where things are, for one scope: the base folder, plus what tests change. */
export interface SkillPlace {
  scope: SkillScope;
  /** The home folder, or the project's folder. */
  base: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

const rootPath = (place: SkillPlace, root: string) =>
  path.isAbsolute(root) ? root : path.join(place.base, root);

/** Whether `inner` is `outer` or inside it. */
const within = (outer: string, inner: string) => {
  const rel = path.relative(outer, inner);
  return !rel || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

interface Copy {
  agent: SkillAgent;
  /** The folder as listed, maybe a link. */
  dir: string;
  /** Relative to the base, absolute for Hermes. */
  shown: string;
}
interface Found {
  name: string;
  description: string;
  copies: Copy[];
}

const MAX_SCAN = 500;

/** The skill a folder holds, with its `SKILL.md` read; undefined when it holds none. */
function readSkillDir(
  dir: string,
  /** A folder the `SKILL.md` must stay in, its links followed (a repository read). */
  inside?: string,
): { name?: string; description: string } | undefined {
  const file = path.join(dir, "SKILL.md");
  try {
    if (inside) {
      const real = safeReal(file);
      if (!real || !within(inside, real)) return undefined;
    }
    if (statSync(file).size > MAX_SETUP_FILE) return undefined;
    const { fields, body } = frontMatter(readFileSync(file, "utf8"));
    const first = (body.split(/\r?\n/).find((l) => l.trim()) ?? "").replace(/^#+\s*/, "").trim();
    const name = fields.name?.trim();
    return {
      ...(name && NAME.test(name) ? { name } : {}),
      description: (fields.description || first).slice(0, 300),
    };
  } catch {
    return undefined;
  }
}

/**
 * The skills of one scope, by name, with the agents whose folder holds a copy. A project's
 * folders may hold links: those leading out of the project are left out.
 */
export function scanSkills(place: SkillPlace): Found[] {
  const byName = new Map<string, Found>();
  const projectRoot = place.scope === "project" ? safeReal(place.base) : undefined;
  for (const agent of SKILL_AGENTS) {
    for (const root of agentRoots(place.scope, agent, place.env, place.home)) {
      const abs = rootPath(place, root);
      let entries;
      try {
        entries = readdirSync(abs, { withFileTypes: true }).slice(0, MAX_SCAN);
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.name.startsWith(".") || !NAME.test(entry.name)) continue;
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const dir = path.join(abs, entry.name);
        if (projectRoot) {
          const real = safeReal(dir);
          if (!real || !within(projectRoot, real)) continue;
        }
        const skill = readSkillDir(dir);
        if (!skill) continue;
        const key = entry.name.toLowerCase();
        const found = byName.get(key) ?? { name: entry.name, description: "", copies: [] };
        if (!found.description) found.description = skill.description;
        const shown = path.isAbsolute(root) ? dir : `${root}/${entry.name}`;
        found.copies.push({ agent, dir, shown });
        byName.set(key, found);
      }
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function safeReal(p: string): string | undefined {
  try {
    return realpathSync(p);
  } catch {
    return undefined;
  }
}

/** How many files a folder holds, links not followed, up to a limit. */
function countFiles(dir: string, limit = 2000): number {
  let count = 0;
  const walk = (d: string, depth: number) => {
    if (depth > 8 || count >= limit) return;
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === ".git") continue;
      if (e.isDirectory()) walk(path.join(d, e.name), depth + 1);
      else count += 1;
      if (count >= limit) return;
    }
  };
  walk(dir, 0);
  return count;
}

/** What MoonAgentic knows of the skills it installed: where they came from, and when. */
export interface SkillRecord {
  name: string;
  projectId?: string;
  /** Left out for a skill MoonAgentic did not install, filed under a usage all the same. */
  source?: SkillSource;
  installedAt?: number;
  /** Chosen in its window. */
  usage?: SkillUsage;
  /** What GitHub held when MoonAgentic last looked. */
  latest?: SkillLatest;
}

/** The records, kept in one JSON file of MoonAgentic's data folder (in memory without one). */
export class SkillRecords {
  private records: SkillRecord[] = [];
  private readonly file: string | undefined;
  constructor(file?: string) {
    this.file = file;
    if (!file) return;
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (Array.isArray(parsed)) {
        this.records = (parsed as SkillRecord[]).map(({ usage, ...r }) =>
          usage && SKILL_USAGES.includes(usage) ? { ...r, usage } : r,
        );
      }
    } catch {
      // none yet
    }
  }
  private key = (name: string, projectId?: string) => `${projectId ?? ""}\0${name.toLowerCase()}`;
  all(): SkillRecord[] {
    return [...this.records];
  }
  get(name: string, projectId?: string): SkillRecord | undefined {
    const k = this.key(name, projectId);
    return this.records.find((r) => this.key(r.name, r.projectId) === k);
  }
  set(record: SkillRecord): void {
    this.drop(record.name, record.projectId);
    this.records.push(record);
    this.save();
  }
  drop(name: string, projectId?: string): void {
    const k = this.key(name, projectId);
    const before = this.records.length;
    this.records = this.records.filter((r) => this.key(r.name, r.projectId) !== k);
    if (this.records.length !== before) this.save();
  }
  private save(): void {
    if (!this.file) return;
    const temp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(this.records, null, 1));
    renameSync(temp, this.file);
  }
}

/** The installed skills of one scope, as the page shows them. */
export function listSkills(
  place: SkillPlace,
  records: SkillRecords,
  projectId?: string,
): InstalledSkill[] {
  return scanSkills(place).map((s) => {
    const record = records.get(s.name, projectId);
    return {
      name: s.name,
      description: s.description,
      ...(projectId ? { projectId } : {}),
      agents: SKILL_AGENTS.filter((a) => s.copies.some((c) => c.agent === a)),
      paths: s.copies.map((c) => c.shown),
      files: countFiles(s.copies[0]!.dir),
      ...(record?.source ? { source: record.source } : {}),
      ...(record?.installedAt ? { installedAt: record.installedAt } : {}),
      usage: record?.usage ?? guessUsage(s.name, s.description),
      ...(record?.latest ? { latest: record.latest } : {}),
    };
  });
}

/** Words that tell what a skill is for, in its name or its description. */
const USAGE_WORDS: [SkillUsage, RegExp][] = [
  [
    "docs",
    /\b(pdf|docx?|xlsx?|pptx?|word|excel|powerpoint|spreadsheets?|tableurs?|documents?|slides?)\b/g,
  ],
  ["memory", /\b(memory|m[ée]moire|remember|souvenirs?|context|contexte|notes?|journal)\b/g],
  [
    "front",
    /\b(front-?end|ui|ux|interfaces?|design|css|html|react|vue|svelte|tailwind|components?|composants?|animations?|layouts?|typography|accessibilit\w*)\b/g,
  ],
  [
    "back",
    /\b(back-?end|api|apis|rest|graphql|database|databases|sql|postgres(ql)?|mysql|sqlite|prisma|orm|migrations?|auth|endpoints?)\b/g,
  ],
  [
    "server",
    /\b(servers?|serveurs?|deploy(ment)?|d[ée]ploie(ment)?|docker|kubernetes|k8s|devops|ci|cd|infra(structure)?|nginx|cloud|hosting|release|versions?|monitoring|logs?)\b/g,
  ],
];

/** What a skill is for, from the words of its name and description: the most found wins. */
export function guessUsage(name: string, description: string): SkillUsage {
  const text = `${name.replace(/[-_]/g, " ")} ${description}`.toLowerCase();
  let best: SkillUsage = "other";
  let most = 0;
  for (const [usage, words] of USAGE_WORDS) {
    const found = text.match(words)?.length ?? 0;
    if (found > most) {
      best = usage;
      most = found;
    }
  }
  return best;
}

/** Removes one copy: a link is removed itself, never what it points at. */
function removeCopy(dir: string): void {
  if (lstatSync(dir).isSymbolicLink()) unlinkSync(dir);
  else rmSync(dir, { recursive: true, force: true });
}

/**
 * Copies a skill's folder, without what git keeps, into `dest`, which must not exist yet.
 * A link in it is followed only while it stays in the skill's folder: one leading out of it
 * (a repository's link to `~/.ssh`…) stops the copy, and nothing is left of it.
 */
function copySkill(from: string, dest: string): void {
  const top = safeReal(from);
  if (!top) throw new SkillError(`La skill ${path.basename(from)} n'est plus là.`);
  mkdirSync(path.dirname(dest), { recursive: true });
  try {
    cpSync(top, dest, {
      recursive: true,
      dereference: true,
      errorOnExist: true,
      force: false,
      filter: (src) => {
        if (path.basename(src) === ".git") return false;
        if (!lstatSync(src).isSymbolicLink()) return true;
        const real = safeReal(src);
        if (real && within(top, real)) return true;
        throw new SkillError(
          `La skill ${path.basename(from)} contient un lien qui sort de son dossier (${path.relative(top, src)}) : elle n'est pas copiée.`,
        );
      },
    });
  } catch (error) {
    rmSync(dest, { recursive: true, force: true });
    throw error;
  }
}

/** Where a new copy for this agent goes. */
function installDir(place: SkillPlace, agent: SkillAgent, name: string): string {
  const root = agentRoots(place.scope, agent, place.env, place.home)[0];
  if (!root) throw new SkillError("Hermes ne lit que ses propres skills, pas celles d'un projet.");
  return path.join(rootPath(place, root), name);
}

const usable = (place: SkillPlace, agents: readonly SkillAgent[]) =>
  agents.filter((a) => agentRoots(place.scope, a, place.env, place.home).length > 0);

function findOne(place: SkillPlace, name: string): Found {
  const found = scanSkills(place).find((s) => s.name.toLowerCase() === name.toLowerCase());
  if (!found) throw new SkillError(`La skill ${name} n'est plus là.`);
  return found;
}

/** Only parsed public declarations cross the wire. The old examples are the oracle:
 * changes to a candidate's own examples must not hide a regression. */
export function compareSkill(
  place: SkillPlace,
  name: string,
  dir: string,
  at: string,
  commit: string,
) {
  const current = findOne(place, name);
  if (at && !safeRepoSubpath(at)) throw new SkillError("Dossier de skill non reconnu.");
  function read(root: string, folder: string, file: string) {
    const base = safeReal(root);
    const local = safeReal(folder);
    const real = safeReal(path.join(folder, file));
    if (!base || !local || !within(base, local) || !real || !within(local, real)) return;
    const stat = statSync(real);
    if (!stat.isFile() || stat.size > MAX_SETUP_FILE) return;
    return readFileSync(real, "utf8");
  }
  const copies = current.copies.map((copy) => {
    const installed = read(place.base, copy.dir, "SKILL.md");
    const sidecar = read(place.base, copy.dir, "exemple.json");
    return { agent: copy.agent, installed, sidecar };
  });
  const first = copies[0];
  const candidate = read(dir, path.join(dir, at), "SKILL.md");
  if (!first?.installed || !candidate)
    throw new SkillError("Contrat illisible ou en dehors du dossier autorisé.");
  if (copies.some((c) => c.installed !== first.installed || c.sidecar !== first.sidecar)) {
    throw new SkillError(
      "Les agents ont des copies différentes de cette skill. Compare leurs instructions avant la mise à jour.",
    );
  }
  const trial: SkillTrial = {
    installed: readContract(first.installed),
    candidate: readContract(candidate),
    ...skillExamples(first.installed, first.sidecar),
  };
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([name, at, commit, copies, candidate]))
    .digest("hex");
  return { trial, fingerprint };
}

/** Gives a skill to these agents only: copies it into the folders it lacks, out of the others. */
export function setSkillAgents(place: SkillPlace, name: string, wanted: SkillAgent[]): void {
  const want = new Set(usable(place, wanted));
  if (want.size === 0) throw new SkillError("Garde au moins un agent.");
  const found = findOne(place, name);
  const source = found.copies[0]!.dir;
  for (const agent of want) {
    if (found.copies.some((c) => c.agent === agent)) continue;
    const dest = installDir(place, agent, found.name);
    if (existsSync(dest)) continue;
    copySkill(source, dest);
  }
  for (const copy of found.copies) {
    if (!want.has(copy.agent)) removeCopy(copy.dir);
  }
}

/** Removes a skill from every agent's folder. */
export function removeSkillEverywhere(place: SkillPlace, name: string): void {
  for (const copy of findOne(place, name).copies) removeCopy(copy.dir);
}

/** Moves a skill to another scope, for the same agents (Hermes stays out of a project). */
export function moveSkill(from: SkillPlace, to: SkillPlace, name: string): void {
  const found = findOne(from, name);
  if (scanSkills(to).some((s) => s.name.toLowerCase() === found.name.toLowerCase())) {
    throw new SkillError(`Une skill ${found.name} y est déjà.`);
  }
  const agents = usable(to, [...new Set(found.copies.map((c) => c.agent))]);
  const target = agents.length > 0 ? agents : (["claude", "codex"] as SkillAgent[]);
  for (const agent of target) copySkill(found.copies[0]!.dir, installDir(to, agent, found.name));
  for (const copy of found.copies) removeCopy(copy.dir);
}

/**
 * Reads what the user typed for a repository: `owner/name`, a github.com address (with a
 * branch and a folder: `/tree/<ref>/<path>`), a skills.sh page (`skills.sh/owner/name/skill`)
 * or an `npx skills add owner/name [--skill name]` line.
 */
export function parseSkillSource(
  input: string,
): { owner: string; name: string; ref?: string; path?: string; skill?: string } | undefined {
  let text = input.trim();
  let skill: string | undefined;
  const add = /^(?:npx|pnpm dlx|bunx)\s+(?:-y\s+)?skills(?:@\S+)?\s+add\s+(\S+)(.*)$/i.exec(text);
  if (add) {
    text = add[1]!;
    skill = /(?:--skill|-s)\s+(\S+)/.exec(add[2] ?? "")?.[1];
  }
  const sh =
    /^(?:https?:\/\/)?(?:www\.)?skills\.sh\/([^/\s]+)\/([^/\s?#]+)(?:\/([^/\s?#]+))?/i.exec(text);
  if (sh) return valid({ owner: sh[1]!, name: sh[2]!, skill: sh[3] ?? skill });
  const tree =
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s?#]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/\s]+)(?:\/([^\s?#]*))?)?\/?(?:[?#].*)?$/i.exec(
      text,
    );
  if (tree) {
    const folder = tree[4]?.replace(/\/SKILL\.md$/i, "").replace(/\/+$/, "");
    return valid({
      owner: tree[1]!,
      name: tree[2]!,
      ...(tree[3] ? { ref: tree[3] } : {}),
      ...(folder ? { path: folder } : {}),
      ...(skill ? { skill } : {}),
    });
  }
  const short = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/.exec(text);
  if (short) return valid({ owner: short[1]!, name: short[2]!, ...(skill ? { skill } : {}) });
  return undefined;
}

/** True when a repo-relative subpath is clean and does not target `.git` or traverse upward. */
function safeRepoSubpath(rel: string): boolean {
  if (!rel) return true;
  return (
    !path.isAbsolute(rel) &&
    !rel.includes("\\") &&
    rel.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part !== ".git")
  );
}

function valid<T extends { owner: string; name: string; ref?: string; path?: string }>(
  r: T,
): T | undefined {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(r.owner)) return undefined;
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(r.name) || r.name === "." || r.name === "..")
    return undefined;
  if (r.ref !== undefined && !SKILL_REF.test(r.ref)) return undefined;
  if (r.path !== undefined && !safeRepoSubpath(r.path)) return undefined;
  return r;
}

/** Hidden top-level agent directories that repositories commonly store skills under. */
const HIDDEN_SKILL_DIRS = new Set([
  ".agent",
  ".agents",
  ".claude",
  ".codex",
  ".cursor",
  ".gemini",
  ".hermes",
  ".opencode",
]);

/**
 * The skills a cloned repository holds (under one of its folders when given), its root
 * included. A skill is named by its `SKILL.md`, else by its folder, else after the repository.
 */
export function skillsIn(dir: string, repoName: string, under = ""): FoundSkill[] {
  const out: FoundSkill[] = [];
  if (under && !safeRepoSubpath(under)) return out;
  const start = under ? path.join(dir, ...under.split("/")) : dir;
  const root = safeReal(dir);
  if (!root) return out;
  const walk = (d: string, rel: string, depth: number) => {
    if (out.length >= 200) return;
    const here = readSkillDir(d, root);
    if (here) {
      const folder = rel ? rel.split("/").at(-1)! : repoName;
      const name = here.name ?? (NAME.test(folder) ? folder : "skill");
      out.push({ name, description: here.description, path: rel });
      return;
    }
    if (depth >= 6) return;
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === "node_modules") continue;
      if (e.name.startsWith(".") && !HIDDEN_SKILL_DIRS.has(e.name)) continue;
      walk(path.join(d, e.name), rel ? `${rel}/${e.name}` : e.name, depth + 1);
    }
  };
  walk(start, under, 0);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Clones a repository once for a while: reading its skills, then installing them. */
export class RepoCache {
  private readonly clones = new Map<string, { dir: string; at: number }>();
  private readonly clone: (url: string, dest: string, ref?: string) => Promise<void>;
  private readonly keepMs: number;
  constructor(
    clone: (url: string, dest: string, ref?: string) => Promise<void> = shallowClone,
    keepMs = 10 * 60_000,
  ) {
    this.clone = clone;
    this.keepMs = keepMs;
  }

  async get(repo: string, ref?: string): Promise<string> {
    this.sweep();
    const key = `${repo.toLowerCase()}@${ref ?? ""}`;
    const kept = this.clones.get(key);
    if (kept && existsSync(kept.dir)) return kept.dir;
    const parent = mkdtempSync(path.join(os.tmpdir(), "moonagentic-skills-"));
    const dir = path.join(parent, "repo");
    try {
      await this.clone(`https://github.com/${repo}.git`, dir, ref);
    } catch (error) {
      rmSync(parent, { recursive: true, force: true });
      throw error;
    }
    this.clones.set(key, { dir, at: Date.now() });
    return dir;
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, c] of this.clones) {
      if (now - c.at < this.keepMs) continue;
      rmSync(path.dirname(c.dir), { recursive: true, force: true });
      this.clones.delete(key);
    }
  }

  /**
   * A clone made now and kept by no one: for reading what GitHub holds today while installs
   * go on with theirs. Its caller removes the folder above it once done.
   */
  async fresh(repo: string, ref?: string): Promise<string> {
    const parent = mkdtempSync(path.join(os.tmpdir(), "moonagentic-skills-"));
    const dir = path.join(parent, "repo");
    try {
      await this.clone(`https://github.com/${repo}.git`, dir, ref);
    } catch (error) {
      rmSync(parent, { recursive: true, force: true });
      throw error;
    }
    return dir;
  }

  /** Drops the clone kept for a repository, so the next read clones it anew. */
  forget(repo: string, ref?: string): void {
    const key = `${repo.toLowerCase()}@${ref ?? ""}`;
    const kept = this.clones.get(key);
    if (kept) rmSync(path.dirname(kept.dir), { recursive: true, force: true });
    this.clones.delete(key);
  }

  clear(): void {
    for (const c of this.clones.values())
      rmSync(path.dirname(c.dir), { recursive: true, force: true });
    this.clones.clear();
  }
}

/** A path as the disk spells it (its case, its links), to compare two of them. */
function onDisk(file: string): string {
  try {
    return realpathSync.native(file);
  } catch {
    return path.resolve(file);
  }
}

/** Installs skills read from a cloned repository into these agents' folders. */
export function installFromRepo(
  place: SkillPlace,
  repoDir: string,
  repoName: string,
  paths: string[],
  agents: SkillAgent[],
  options: {
    replace?: boolean;
    /** The name it is installed under, whatever its `SKILL.md` now says (an update). */
    name?: string;
  } = {},
): string[] {
  const target = usable(place, agents);
  if (target.length === 0) throw new SkillError("Choisis au moins un agent.");
  const found = skillsIn(repoDir, repoName);
  const existing = new Map(scanSkills(place).map((s) => [s.name.toLowerCase(), s]));
  // All of them are checked before anything is written: they are installed together, or none.
  const asked = new Map<string, { name: string; from: string; already?: Found; dests: string[] }>();
  for (const rel of paths) {
    // Reject traversal or `.git` before probing a direct subpath outside the default walk.
    const skill =
      found.find((f) => f.path === rel) ??
      (rel && safeRepoSubpath(rel)
        ? skillsIn(repoDir, repoName, rel).find((f) => f.path === rel)
        : undefined);
    if (!skill) throw new SkillError(`Pas de skill dans ${rel || "la racine du dépôt"}.`);
    const name = options.name ?? skill.name;
    if (asked.has(name.toLowerCase())) {
      throw new SkillError(`Deux des skills choisies s'appellent ${name} : choisis-en une.`);
    }
    const already = existing.get(name.toLowerCase());
    if (already && !options.replace) throw new SkillError(`La skill ${name} est déjà installée.`);
    const agentsHere = already
      ? usable(place, [...new Set(already.copies.map((c) => c.agent))])
      : target;
    const dests = (agentsHere.length > 0 ? agentsHere : target).map((agent) =>
      installDir(place, agent, name),
    );
    // A folder of that name that is not the skill (no SKILL.md in it) is someone's: it is
    // neither written over nor taken for the skill.
    const ours = new Set(already?.copies.map((c) => onDisk(c.dir)));
    const held = dests.find((dest) => existsSync(dest) && !ours.has(onDisk(dest)));
    if (held) {
      throw new SkillError(
        `Un dossier ${path.basename(held)} est déjà là, sans être une skill : ${held}. Retire-le ou renomme-le d'abord.`,
      );
    }
    asked.set(name.toLowerCase(), {
      name,
      from: rel ? path.join(repoDir, ...rel.split("/")) : repoDir,
      ...(already ? { already } : {}),
      dests,
    });
  }
  // Every new copy is made beside where it goes first: the copies in place are replaced only
  // once all of them are there, so a failed copy leaves the skills as they were.
  const fresh = new Map<string, { tmp: string; dest: string }[]>();
  try {
    for (const [key, { from, dests }] of asked) {
      const copies: { tmp: string; dest: string }[] = [];
      fresh.set(key, copies);
      for (const dest of dests) {
        // Named with a dot first: no scan takes it for a skill while it is there.
        const tmp = path.join(
          path.dirname(dest),
          `.${path.basename(dest)}.new-${process.pid}-${Date.now()}`,
        );
        copies.push({ tmp, dest });
        copySkill(from, tmp);
      }
    }
    for (const [key, { already }] of asked) {
      if (already) for (const copy of already.copies) removeCopy(copy.dir);
      const copies = fresh.get(key)!;
      while (copies.length) {
        renameSync(copies[0]!.tmp, copies[0]!.dest);
        copies.shift();
      }
    }
  } finally {
    // What was not put in place is not left beside it.
    for (const copies of fresh.values()) {
      for (const f of copies) rmSync(f.tmp, { recursive: true, force: true });
    }
  }
  return [...asked.values()].map((a) => a.name);
}

/**
 * The commit a clone holds, and the git tree of one of its folders (its root when empty):
 * two installs of the same folder share a tree, whatever commits came between them.
 * Undefined for a folder that is not a git clone.
 */
export function revisionOf(
  repoDir: string,
  at: string,
): Promise<{ commit: string; tree: string } | undefined> {
  const git = (spec: string) =>
    new Promise<string | undefined>((resolve) =>
      execFile(
        "git",
        ["rev-parse", "--verify", "--quiet", spec],
        { cwd: repoDir, windowsHide: true, timeout: 15_000 },
        (error, stdout) => resolve(error ? undefined : stdout.trim() || undefined),
      ),
    );
  return Promise.all([git("HEAD"), git(at ? `HEAD:${at}` : "HEAD^{tree}")]).then(
    ([commit, tree]) => (commit && tree ? { commit, tree } : undefined),
  );
}

/** Whether two folders hold the same files with the same bytes, git's own left out. */
export function sameFiles(a: string, b: string, limit = 2000): boolean {
  const list = (dir: string) => {
    const out = new Map<string, string>();
    const walk = (d: string, rel: string, depth: number) => {
      if (depth > 8 || out.size > limit) return;
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.name === ".git") continue;
        const abs = path.join(d, e.name);
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(abs, r, depth + 1);
        else out.set(r, abs);
      }
    };
    walk(dir, "", 0);
    return out;
  };
  try {
    const left = list(a);
    const right = list(b);
    if (left.size !== right.size || left.size > limit) return false;
    for (const [rel, abs] of left) {
      const other = right.get(rel);
      if (!other || !readFileSync(abs).equals(readFileSync(other))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** What checking a skill installed from GitHub needs: GitHub itself, as tests replace it. */
export interface UpdateSource {
  /** The commit the branch or tag points at now. */
  remoteCommit: (repo: string, ref?: string) => Promise<string | undefined>;
  /** A clone just made, not one kept from before. */
  freshClone: (repo: string, ref?: string) => Promise<string>;
}

/**
 * Looks on GitHub for a newer version of a skill installed from there. Without cloning when
 * its branch has not moved; else its folder's tree tells whether the skill itself changed.
 * A skill installed before commits were recorded is compared file by file once: the same,
 * it takes that commit as the one installed.
 */
export async function checkUpdate(
  record: SkillRecord,
  from: UpdateSource,
  /** Its folder as installed, for a record without a commit. */
  installed: string | undefined,
  now = Date.now(),
): Promise<SkillRecord> {
  const source = record.source;
  if (source?.kind !== "github") return record;
  const head = await from.remoteCommit(source.repo, source.ref);
  if (!head)
    throw new SkillError(`${source.repo} n'a plus de branche ${source.ref ?? "principale"}.`);
  if (head === source.commit) {
    return { ...record, latest: { commit: head, changed: false, checkedAt: now } };
  }
  if (head === record.latest?.commit) {
    return { ...record, latest: { ...record.latest, checkedAt: now } };
  }
  const dir = await from.freshClone(source.repo, source.ref);
  const rev = await revisionOf(dir, source.path);
  if (!rev)
    throw new SkillError(`La skill n'est plus dans ${source.repo} (${source.path || "racine"}).`);
  if (source.tree) {
    return {
      ...record,
      latest: { commit: rev.commit, changed: rev.tree !== source.tree, checkedAt: now },
    };
  }
  const folder = source.path ? path.join(dir, ...source.path.split("/")) : dir;
  if (installed && sameFiles(installed, folder)) {
    return {
      ...record,
      source: { ...source, commit: rev.commit, tree: rev.tree },
      latest: { commit: rev.commit, changed: false, checkedAt: now },
    };
  }
  return { ...record, latest: { commit: rev.commit, changed: true, checkedAt: now } };
}

/** Files agents read beside their skills, watched while a command runs, relative to the base. */
const WATCHED = [
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".claude.json",
  ".mcp.json",
  ".codex/config.toml",
  ".gemini/settings.json",
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
];

function stamp(file: string): string | undefined {
  try {
    const s = statSync(file);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return undefined;
  }
}

/** What a command could change, read before it runs and again after. */
function snapshot(place: SkillPlace): {
  skills: Set<string>;
  files: Map<string, string | undefined>;
} {
  return {
    skills: new Set(scanSkills(place).map((s) => s.name)),
    files: new Map(WATCHED.map((f) => [f, stamp(path.join(place.base, f))])),
  };
}

/** The package an `npx` line starts, when it starts one. */
export function npxPackage(command: string): { name: string; version?: string } | undefined {
  const m =
    /^\s*(?:npx|pnpm\s+dlx|bunx)\s+(?:(?:-y|--yes|-p\s+\S+|--package(?:=|\s+)\S+)\s+)*(@[\w.-]+\/[\w.-]+|[\w.-]+)(?:@([\w.^~<>=*-]+))?(?:\s|$)/.exec(
      command,
    );
  if (!m) return undefined;
  return { name: m[1]!, ...(m[2] ? { version: m[2] } : {}) };
}

/** Reads the version npm would start, for a package given without one. */
export async function npmLatest(name: string, timeoutMs = 5000): Promise<string | undefined> {
  try {
    const res = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2F")}/latest`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: "application/json" },
    });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { version?: unknown };
    return typeof body.version === "string" ? body.version : undefined;
  } catch {
    return undefined;
  }
}

/** What a command will run, before it runs. */
export async function planCommand(
  command: string,
  dir: string,
  latest: (name: string) => Promise<string | undefined> = npmLatest,
): Promise<SkillCommandPlan> {
  const check = checkSkillCommand(command);
  const pkg = check.kind === "refused" ? undefined : npxPackage(command);
  const npm = pkg && { name: pkg.name, version: pkg.version ?? (await latest(pkg.name)) };
  return { command, dir, ...(npm ? { npm: npm.version ? npm : { name: npm.name } } : {}), check };
}

// Colours, cursor moves and the like, which a terminal reads and a page does not.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
const MAX_LOG = 256 * 1024;
/** What is kept of a command's output for the settings opened again later. */
const KEPT_LOG = 64_000;
/** Ended commands kept until put away, the latest ones. */
const KEPT_ENDED = 5;
const RUN_TIMEOUT_MS = 15 * 60_000;

interface Run {
  child: ChildProcess;
  timer: ReturnType<typeof setTimeout>;
  /** « Arrêter » was pressed. */
  stopped?: boolean;
}

/**
 * Commands that install skills, one at a time per id: what they print is passed on as it
 * comes, a line can be typed in for a question, and they can be stopped.
 */
/** A part of a command's life, passed on to every device. */
export interface SkillRunPart {
  started?: SkillRunStart;
  output?: string;
  ended?: SkillRunEnd;
  dismissed?: boolean;
}

export class SkillRuns {
  private readonly runs = new Map<string, Run>();
  /** Running and ended commands, until put away: the settings show them again. */
  private readonly kept = new Map<string, SkillRunInfo>();

  private readonly emit: (runId: string, part: SkillRunPart) => void;
  private readonly shell: (command: string) => { file: string; args: string[]; verbatim?: boolean };
  constructor(
    emit: (runId: string, part: SkillRunPart) => void,
    shell: (command: string) => { file: string; args: string[]; verbatim?: boolean } = shellFor,
  ) {
    this.emit = (runId, part) => {
      this.keep(runId, part);
      emit(runId, part);
    };
    this.shell = shell;
  }

  private keep(runId: string, part: SkillRunPart): void {
    if (part.started) {
      this.kept.set(runId, { runId, ...part.started, output: "" });
      return;
    }
    const info = this.kept.get(runId);
    if (!info) return;
    if (part.output) info.output = (info.output + part.output).slice(-KEPT_LOG);
    if (part.ended) {
      info.ended = part.ended;
      const ended = [...this.kept.values()].filter((r) => r.ended);
      for (const old of ended.slice(0, Math.max(0, ended.length - KEPT_ENDED))) {
        this.kept.delete(old.runId);
      }
    }
  }

  /** The commands running and those ended not yet put away, oldest first. */
  list(): SkillRunInfo[] {
    return [...this.kept.values()].map((r) => ({ ...r }));
  }

  /** The project a kept command belongs to, if any (undefined for user-level runs). */
  projectIdOf(runId: string): string | undefined {
    return this.kept.get(runId)?.projectId;
  }

  /** Puts an ended command away; a running one stays. */
  dismiss(runId: string): void {
    const info = this.kept.get(runId);
    if (!info?.ended) return;
    this.emit(runId, { dismissed: true });
    this.kept.delete(runId);
  }

  /**
   * Starts the command in the place's folder; resolves once it started. A command that is not
   * a known installer needs `confirmed`, and one that is refused never starts: see
   * {@link checkSkillCommand}.
   */
  start(
    runId: string,
    command: string,
    place: SkillPlace,
    onAdded: (names: string[]) => void,
    options: { confirmed?: boolean; projectId?: string } = {},
  ): void {
    if (this.runs.has(runId) || this.kept.has(runId)) {
      throw new SkillError("Cette commande tourne déjà.");
    }
    const label = plainLabel(command);
    const check = checkSkillCommand(command);
    if (check.kind === "refused") {
      console.log(`Skills : « ${label} » refusée : ${check.reason}`);
      throw new SkillError(check.reason);
    }
    if (check.kind === "unknown" && !options.confirmed) {
      throw new SkillError(
        "Ce n'est pas un installateur connu : il faut confirmer avant de la lancer.",
      );
    }
    if (!existsSync(place.base)) throw new SkillError(`Le dossier ${place.base} n'existe plus.`);
    const before = snapshot(place);
    const { file, args, verbatim } = this.shell(command);
    console.log(
      `Skills : « ${label} » lancée dans ${place.base}` +
        (check.kind === "known"
          ? " (installateur connu)"
          : " (confirmée, pas un installateur connu)"),
    );
    const child = spawn(file, args, {
      cwd: place.base,
      env: runEnv(check.kind === "known"),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: verbatim,
      detached: process.platform !== "win32",
    });
    this.emit(runId, {
      started: {
        command,
        ...(options.projectId ? { projectId: options.projectId } : {}),
        startedAt: Date.now(),
      },
    });
    let size = 0;
    const out = (chunk: Buffer) => {
      if (size >= MAX_LOG) return;
      const text = chunk
        .toString("utf8")
        .replace(ANSI, "")
        .replace(/\r(?!\n)/g, "\n");
      size += text.length;
      if (text) this.emit(runId, { output: text });
    };
    child.stdout?.on("data", out);
    child.stderr?.on("data", out);
    child.stdin?.on("error", () => {});
    let error: string | undefined;
    child.on("error", (e) => {
      error = e.message;
    });
    const timer = setTimeout(() => {
      error = "Arrêtée au bout de 15 minutes.";
      void killTree(child, "SIGKILL");
    }, RUN_TIMEOUT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      const stopped = this.runs.get(runId)?.stopped === true;
      this.runs.delete(runId);
      const after = snapshot(place);
      const added = [...after.skills].filter((s) => !before.skills.has(s));
      const changed = WATCHED.filter((f) => before.files.get(f) !== after.files.get(f));
      if (added.length) onAdded(added);
      console.log(
        `Skills : « ${label} » ${stopped ? "arrêtée depuis l'app" : error ? `en échec (${error})` : `terminée, code ${code ?? "aucun"}`}` +
          ` · ${added.length ? `ajoutée${added.length > 1 ? "s" : ""} : ${added.join(", ")}` : "aucune skill ajoutée"}`,
      );
      this.emit(runId, {
        ended: {
          code,
          added,
          changed,
          ...(error ? { error } : {}),
          ...(stopped ? { stopped } : {}),
        },
      });
    });
    this.runs.set(runId, { child, timer });
  }

  /**
   * Answers the command. With `end`, its input is closed after the answer: a script that waits
   * for the end of its input before reading it (Impeccable does, outside a terminal) goes on,
   * and one asking more questions takes its defaults.
   */
  input(runId: string, text: string, end = false): void {
    const run = this.runs.get(runId);
    if (!run) throw new SkillError("La commande est déjà terminée.");
    // An empty answer is Enter on a question's default: sent, unless the input closes.
    if (text || !end) run.child.stdin?.write(`${text}\n`);
    if (end) {
      run.child.stdin?.end();
      console.log("Skills : entrée de la commande fermée, elle prend ses choix par défaut.");
    }
  }

  stop(runId: string): void {
    const run = this.runs.get(runId);
    if (!run) return;
    run.stopped = true;
    void killTree(run.child, "SIGTERM");
  }

  /** Stops every command; resolves once they are gone, their folders no longer held. */
  stopAll(): Promise<void> {
    const gone = [...this.runs.values()].map(
      ({ child }) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) resolve();
          else child.once("close", () => resolve());
        }),
    );
    for (const id of this.runs.keys()) this.stop(id);
    return Promise.all(gone).then(() => {});
  }
}

/**
 * What a command runs with. cmd.exe would first look in the folder it runs in for the program
 * (a project could hold its own `npx.cmd`): told not to. A known installer comes from the
 * public npm registry, not from one a project's `.npmrc` names.
 */
export function runEnv(known: boolean, source: NodeJS.ProcessEnv = agentEnv()): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (known && key.toLowerCase() === "npm_config_registry") continue;
    env[key] = value;
  }
  return {
    ...env,
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    npm_config_color: "false",
    NoDefaultCurrentDirectoryInExePath: "1",
    ...(known ? { npm_config_registry: PUBLIC_REGISTRY } : {}),
  };
}

/** The shell a typed line runs in: cmd.exe on Windows, sh elsewhere. */
export function shellFor(
  command: string,
  platform: NodeJS.Platform = process.platform,
  comspec = process.env.ComSpec ?? "cmd.exe",
): { file: string; args: string[]; verbatim?: boolean } {
  if (platform === "win32") {
    // With /s, cmd.exe drops the outer quotes and runs what is between them as typed.
    // /d: no AutoRun from the registry; /v:off: `!x!` is never expanded.
    return { file: comspec, args: ["/d", "/v:off", "/s", "/c", `"${command}"`], verbatim: true };
  }
  return { file: "/bin/sh", args: ["-c", command] };
}
