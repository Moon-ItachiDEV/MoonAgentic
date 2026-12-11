// Where agents find skills beyond their plain skills folders: the plugins Claude Code and
// Antigravity load, Antigravity's `skills.json` lists, Cursor's folder. All of it is read
// within one budget of folder entries and bytes, so a huge plugins cache or a list pointing
// at the whole disk cannot hold the server up: past the budget, what is left is not read.
import { type Dirent, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

/** How much one search for skills may read. */
export class ScanBudget {
  entries: number;
  bytes: number;
  constructor(entries = 10_000, bytes = 8 * 1024 * 1024) {
    this.entries = entries;
    this.bytes = bytes;
  }

  /** A folder's entries, sorted by name, as many as the budget still holds. */
  list(dir: string): Dirent[] {
    if (this.entries <= 0) return [];
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const kept = entries.slice(0, this.entries);
    this.entries -= kept.length;
    return kept.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  /** A file's text, when it is a file no bigger than `max` and the budget still holds it. */
  read(file: string, max: number): string | undefined {
    if (this.bytes <= 0) return undefined;
    try {
      const info = statSync(file);
      if (!info.isFile() || info.size > max || info.size > this.bytes) return undefined;
      this.bytes -= info.size;
      return readFileSync(file, "utf8");
    } catch {
      return undefined;
    }
  }

  /** A JSON file's value, or undefined when it is missing, too big or not JSON. */
  json(file: string, max = MAX_JSON): unknown {
    const text = this.read(file, max);
    return text === undefined ? undefined : parseLenient(text);
  }
}

const MAX_JSON = 1024 * 1024;

/** JSON as agents' settings files hold it: maybe with a BOM, comments, trailing commas. */
export function parseLenient(text: string): unknown {
  const source = text.replace(/^﻿/, "");
  try {
    return JSON.parse(source);
  } catch {
    // Comments and trailing commas, outside of strings.
    const stripped = source
      .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str: string) => str ?? "")
      .replace(/("(?:[^"\\]|\\.)*")|,(\s*[}\]])/g, (_m, str: string, end: string) => str ?? end);
    try {
      return JSON.parse(stripped);
    } catch {
      return undefined;
    }
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] =>
  typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((s) => typeof s === "string") : [];

/** A folder holding a `SKILL.md`, as found. */
export interface SkillFolder {
  /** The folder holding the `SKILL.md`. */
  dir: string;
  scope: "project" | "user";
  /** The plugin it comes with: its skills are called `plugin:skill`. */
  plugin?: string;
  /** A folder the `SKILL.md` must stay inside, links followed (a project's own). */
  inside?: string;
}

const real = (p: string): string | undefined => {
  try {
    return realpathSync(p);
  } catch {
    return undefined;
  }
};

/** Whether `inner` is `outer` or inside it. */
export const within = (outer: string, inner: string): boolean => {
  const rel = path.relative(outer, inner);
  return !rel || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

const hasSkill = (dir: string): boolean => {
  try {
    return statSync(path.join(dir, "SKILL.md")).isFile();
  } catch {
    return false;
  }
};

/** The skill folders a folder of skills holds, one level down. */
export function skillsUnder(
  root: string,
  budget: ScanBudget,
  base: Omit<SkillFolder, "dir">,
  keep: (name: string) => boolean = () => true,
): SkillFolder[] {
  const out: SkillFolder[] = [];
  for (const entry of budget.list(root)) {
    if (entry.name.startsWith(".") || !keep(entry.name)) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    out.push({ ...base, dir: path.join(root, entry.name) });
  }
  return out;
}

/** A folder named as holding skills: one skill when it has its own `SKILL.md`, else those under it. */
function skillsAt(
  dir: string,
  budget: ScanBudget,
  base: Omit<SkillFolder, "dir">,
  keep: (name: string) => boolean = () => true,
): SkillFolder[] {
  if (hasSkill(dir)) return keep(path.basename(dir)) ? [{ ...base, dir }] : [];
  return skillsUnder(dir, budget, base, keep);
}

// ---------- Antigravity: skills.json lists and plugins ----------

interface ListFilter {
  /** Each list a name must be in (`include_only` of a list and of those inheriting it). */
  only: string[][];
  exclude: string[];
}

const narrow = (filter: ListFilter, entry: Record<string, unknown>): ListFilter => {
  const only = strings(entry.include_only);
  return {
    only: only.length ? [...filter.only, only] : filter.only,
    exclude: [...filter.exclude, ...strings(entry.exclude)],
  };
};
const passes = (filter: ListFilter) => (name: string) =>
  filter.only.every((group) => group.includes(name)) && !filter.exclude.includes(name);

/**
 * The skills an Antigravity `skills.json` lists: its `entries` (a skill's folder, its
 * `SKILL.md`, or a folder of skills), after those of the lists it `inherits`, narrowed by
 * `include_only` and `exclude`. A project's list leads nowhere outside the project.
 */
export function antigravityList(
  file: string,
  scope: SkillFolder["scope"],
  budget: ScanBudget,
  inside?: string,
  filter: ListFilter = { only: [], exclude: [] },
  seen: ReadonlySet<string> = new Set(),
  depth = 0,
): SkillFolder[] {
  if (depth > 10) return [];
  const abs = path.resolve(file);
  if (seen.has(abs) || !allowed(abs, inside)) return [];
  const list = budget.json(abs);
  if (!isRecord(list)) return [];
  const next = new Set([...seen, abs]);
  const baseDir = path.dirname(abs);
  // Paths are the file's own: Antigravity expands no `~`.
  const at = (p: string) => path.resolve(baseDir, p);
  const out: SkillFolder[] = [];
  for (const entry of Array.isArray(list.inherits) ? list.inherits : []) {
    if (!isRecord(entry) || typeof entry.path !== "string") continue;
    out.push(
      ...antigravityList(
        at(entry.path),
        scope,
        budget,
        inside,
        narrow(filter, entry),
        next,
        depth + 1,
      ),
    );
  }
  for (const entry of Array.isArray(list.entries) ? list.entries : []) {
    if (!isRecord(entry) || typeof entry.path !== "string") continue;
    let target = at(entry.path);
    if (!allowed(target, inside)) continue;
    const keep = passes(narrow(filter, entry));
    if (path.basename(target) === "SKILL.md") target = path.dirname(target);
    out.push(...skillsAt(target, budget, { scope, ...(inside ? { inside } : {}) }, keep));
  }
  return out;
}

/** Whether a path, links followed, stays in `inside` (always true without one). */
function allowed(p: string, inside?: string): boolean {
  if (!inside) return true;
  const root = real(inside);
  const target = real(p);
  return !!root && !!target && within(root, target);
}

const ANTIGRAVITY_MANIFESTS = [
  [".antigravity-plugin", "plugin.json"],
  [".gemini-plugin", "plugin.json"],
  ["plugin.json"],
];
/** Antigravity leaves out a manifest's `skills` when it follows the Agent Plugins spec. */
const AGENT_PLUGINS_SPEC = "https://agent-plugins.org/schemas/";

/**
 * The skills of Antigravity's plugins, in `~/.gemini/config/plugins/<plugin>`: its `skills`
 * folder and those its manifest names. A plugin without a manifest, or turned off in
 * `config.json`, gives none.
 */
export function antigravityPlugins(home: string, budget: ScanBudget): SkillFolder[] {
  const config = path.join(home, ".gemini", "config");
  const plugins = budget.list(path.join(config, "plugins"));
  if (plugins.length === 0) return [];
  const settings = budget.json(path.join(config, "config.json"));
  const off = new Set(
    Object.entries(isRecord(settings) && isRecord(settings.plugins) ? settings.plugins : {})
      .filter(([, v]) => isRecord(v) && v.enabled === false)
      .map(([name]) => name),
  );
  const out: SkillFolder[] = [];
  for (const entry of plugins) {
    if (off.has(entry.name) || entry.name.startsWith(".")) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const dir = path.join(config, "plugins", entry.name);
    const manifestFile = ANTIGRAVITY_MANIFESTS.map((p) => path.join(dir, ...p)).find((f) => {
      try {
        return statSync(f).isFile();
      } catch {
        return false;
      }
    });
    if (!manifestFile) continue;
    const manifest = budget.json(manifestFile);
    if (!isRecord(manifest)) continue;
    const base = { scope: "user" as const, plugin: entry.name };
    out.push(...skillsAt(path.join(dir, "skills"), budget, base));
    const spec =
      typeof manifest.$schema === "string" && manifest.$schema.startsWith(AGENT_PLUGINS_SPEC);
    if (spec) continue;
    for (const p of strings(manifest.skills)) {
      const target = path.resolve(dir, p);
      if (within(dir, target)) out.push(...skillsAt(target, budget, base));
    }
  }
  return out;
}

// ---------- Claude Code: installed and synced plugins ----------

/** Claude Code's folder: `CLAUDE_CONFIG_DIR`, else `~/.claude`. */
export const claudeDir = (home: string, env: NodeJS.ProcessEnv): string =>
  env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, ".claude");

/**
 * The folder a thread's worktree was made from: Claude Code's project plugins belong to the
 * project's own folder, which a worktree's `.git` file names.
 */
export function checkoutsOf(dir: string): Set<string> {
  const out = new Set<string>();
  const own = real(dir);
  if (own) out.add(own);
  try {
    const git = readFileSync(path.join(dir, ".git"), "utf8");
    const gitdir = /^gitdir:\s*(.+?)\s*$/m.exec(git)?.[1];
    const meta = gitdir && path.resolve(dir, gitdir);
    const main = meta && /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(meta)?.[1];
    const mainReal = main && real(main);
    if (!meta || !mainReal || !own) return out;
    // A real git worktree has a back-pointer `<main>/.git/worktrees/<name>/gitdir` naming `<dir>/.git`.
    const backRaw = readFileSync(path.join(meta, "gitdir"), "utf8").trim();
    const backDir = backRaw && real(path.dirname(path.resolve(meta, backRaw)));
    if (backDir === own) out.add(mainReal);
  } catch {
    // a plain folder, the project's own checkout, or a forged .git file without a matching worktree
  }
  return out;
}

/** The skill folders of a Claude Code plugin: `skills/`, those its manifest names, else its root. */
function claudePluginSkills(
  installPath: string,
  manifest: Record<string, unknown> | undefined,
  base: Omit<SkillFolder, "dir">,
  budget: ScanBudget,
): SkillFolder[] {
  const out: SkillFolder[] = [];
  const skillsDir = path.join(installPath, "skills");
  let hasDir = false;
  try {
    hasDir = statSync(skillsDir).isDirectory();
  } catch {
    // none
  }
  if (hasDir) out.push(...skillsAt(skillsDir, budget, base));
  const declared = strings(manifest?.skills);
  if (!hasDir && declared.length === 0 && hasSkill(installPath))
    out.push({ ...base, dir: installPath });
  for (const p of declared) {
    const target = path.resolve(installPath, p);
    if (within(installPath, target) && target !== installPath)
      out.push(...skillsAt(target, budget, base));
  }
  return out;
}

/** Claude Code's `<org>_<account>` folder of plugins synced from claude.ai, when there is one. */
function syncedBucket(synced: string, home: string, env: NodeJS.ProcessEnv, budget: ScanBudget) {
  const markers = budget
    .list(synced)
    .filter((e) => e.name.startsWith(".bucket-"))
    .map((e) => e.name.slice(".bucket-".length));
  if (markers.length <= 1) return markers[0];
  // Several accounts signed in at some point: the current one is in `.claude.json`.
  const file = env.CLAUDE_CONFIG_DIR?.trim()
    ? path.join(env.CLAUDE_CONFIG_DIR.trim(), ".claude.json")
    : path.join(home, ".claude.json");
  const account = new ScanBudget(10, 16 * 1024 * 1024).json(file, 16 * 1024 * 1024);
  const oauth = isRecord(account) && isRecord(account.oauthAccount) ? account.oauthAccount : {};
  const org = env.CLAUDE_CODE_ORGANIZATION_UUID ?? oauth.organizationUuid;
  const id = oauth.accountUuid;
  const bucket = typeof org === "string" && typeof id === "string" ? `${org}_${id}` : undefined;
  return bucket && markers.includes(bucket) ? bucket : undefined;
}

/** Claude Code's folder name for a synced plugin: reserved characters as `_`, no trailing dot. */
const syncedFolder = (name: string) => name.replace(/[<>:"|?*\\/]/g, "_").replace(/[. ]+$/, "");

/**
 * The skills of the plugins Claude Code loads: those installed (`installed_plugins.json`)
 * and turned on in its settings (`enabledPlugins`, the project's winning), then those synced
 * from the claude.ai account, unless a plugin of the same name or the settings say not.
 */
export function claudePlugins(
  dir: string,
  home: string,
  env: NodeJS.ProcessEnv,
  budget: ScanBudget,
): SkillFolder[] {
  const config = claudeDir(home, env);
  const enabled = new Map<string, boolean>();
  let syncedOff = false;
  const settingsFiles = [path.join(config, "settings.json")];
  if (path.resolve(dir) !== path.resolve(home)) {
    settingsFiles.push(
      path.join(dir, ".claude", "settings.json"),
      path.join(dir, ".claude", "settings.local.json"),
    );
  }
  for (const file of settingsFiles) {
    const settings = budget.json(file);
    if (!isRecord(settings)) continue;
    if (isRecord(settings.enabledPlugins)) {
      for (const [key, on] of Object.entries(settings.enabledPlugins)) {
        if (typeof on === "boolean") enabled.set(key, on);
        // A list of versions, or other values, means it is on.
        else if (on) enabled.set(key, true);
      }
    }
    if (settings.syncClaudeAiPlugins === false) syncedOff = true;
  }

  const cache = env.CLAUDE_CODE_PLUGIN_CACHE_DIR?.trim();
  const pluginsDir = cache
    ? path.resolve(dir, cache.replace(/^~(?=$|[\\/])/, home))
    : path.join(config, "plugins");
  const installed = budget.json(path.join(pluginsDir, "installed_plugins.json"));
  const plugins = isRecord(installed) && isRecord(installed.plugins) ? installed.plugins : {};
  const checkouts = checkoutsOf(dir);
  const claimed = new Set<string>();
  const out: SkillFolder[] = [];
  for (const key of Object.keys(plugins).sort()) {
    if (enabled.get(key) !== true) continue;
    const value = plugins[key];
    const records = (Array.isArray(value) ? value : [value]).filter(isRecord);
    // The first install that applies here and is still on the disk.
    const install = records.find((r) => {
      if (typeof r.installPath !== "string") return false;
      const scope = r.scope ?? "user";
      if (scope !== "user" && scope !== "managed") {
        const at = typeof r.projectPath === "string" ? real(r.projectPath) : undefined;
        if (!at || !checkouts.has(at)) return false;
      }
      try {
        return statSync(path.resolve(dir, r.installPath)).isDirectory();
      } catch {
        return false;
      }
    });
    if (!install) continue;
    const installPath = path.resolve(dir, install.installPath as string);
    const manifest = budget.json(path.join(installPath, ".claude-plugin", "plugin.json"));
    const record = isRecord(manifest) ? manifest : undefined;
    const prefix =
      typeof record?.name === "string" && record.name.trim()
        ? record.name.trim()
        : key.slice(0, key.lastIndexOf("@") > 0 ? key.lastIndexOf("@") : key.length);
    claimed.add(prefix.toLowerCase());
    const scope =
      install.scope === "user" || install.scope === "managed" || !install.scope
        ? "user"
        : "project";
    out.push(...claudePluginSkills(installPath, record, { scope, plugin: prefix }, budget));
  }

  if (syncedOff) return out;
  const synced = path.join(config, "plugins", "synced");
  const bucket = syncedBucket(synced, home, env, budget);
  if (!bucket) return out;
  const bucketDir = path.join(synced, bucket);
  const list = budget.json(path.join(bucketDir, "manifest.json"));
  for (const row of isRecord(list) && Array.isArray(list.plugins) ? list.plugins : []) {
    if (!isRecord(row) || typeof row.name !== "string") continue;
    const folder = syncedFolder(row.name);
    if (!folder || folder.startsWith(".")) continue;
    const generation = typeof row.generation === "number" ? row.generation : 0;
    const pluginDir = path.join(
      bucketDir,
      Number.isInteger(generation) && generation >= 2 ? `${folder}~g${generation}` : folder,
    );
    const manifest = budget.json(path.join(pluginDir, ".claude-plugin", "plugin.json"));
    const record = isRecord(manifest) ? manifest : undefined;
    const prefix =
      typeof record?.name === "string" && record.name.trim() ? record.name.trim() : folder;
    const lower = prefix.toLowerCase();
    if (claimed.has(lower) || enabled.get(`${prefix}@synced`) === false) continue;
    claimed.add(lower);
    out.push(...claudePluginSkills(pluginDir, record, { scope: "user", plugin: prefix }, budget));
  }
  return out;
}
