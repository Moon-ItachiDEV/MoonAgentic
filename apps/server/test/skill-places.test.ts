import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findSkills, promptLinks } from "../src/files.ts";
import { readSetup } from "../src/project-setup.ts";
import { checkoutsOf, parseLenient, ScanBudget } from "../src/skill-places.ts";
import { canLink } from "./can-link.ts";
import { useCleanup, writeFiles } from "./helpers.ts";

const cleanup = useCleanup();

function folder(files: Record<string, string>): string {
  const dir = cleanup.dir("moonagentic-places-");
  writeFiles(dir, files);
  return dir;
}

const skill = (name: string, extra = "") =>
  `---\nname: ${name}\ndescription: ${name} fait des choses\n${extra}---\n# ${name}\n`;
const json = (value: unknown) => JSON.stringify(value);
const names = (dir: string, home: string, env: NodeJS.ProcessEnv = {}) =>
  findSkills(dir, home, env).map((s) => s.name);

describe("front matter invocation flags", () => {
  it("reads user-invocable / disable-model-invocation and inlines model-disabled skills", () => {
    const dir = folder({
      ".claude/skills/fond/SKILL.md": skill("fond", "user-invocable: false\n"),
      ".claude/skills/manuel/SKILL.md": skill("manuel", 'disable-model-invocation: "True"\n'),
      ".claude/skills/libre/SKILL.md": skill(
        "libre",
        "user-invocable: true\ndisable-model-invocation: false\n",
      ),
    });
    const found = findSkills(dir, folder({}), {});
    expect(found.map(({ file: _f, path: _p, description: _d, ...s }) => s)).toEqual([
      { name: "fond", scope: "project", userInvocable: false },
      { name: "libre", scope: "project" },
      { name: "manuel", scope: "project", modelInvocable: false },
    ]);

    const target = {
      abs: path.join(dir, ".claude/skills/manuel/SKILL.md"),
      name: "$manuel",
      inline: true,
    };
    const [text] = promptLinks([target], false);
    expect(text?.type).toBe("text");
    const body = text?.type === "text" ? text.text : "";
    expect(body).toContain('<skill name="manuel">');
    expect(body).toContain("# manuel");
    expect(body).not.toContain("disable-model-invocation");
    expect(promptLinks([target], true)[0]?.type).toBe("resource");
    expect(promptLinks([{ ...target, inline: false }], false)[0]?.type).toBe("resource_link");
  });
});

describe("Cursor skills and Antigravity lists/plugins", () => {
  it("reads .cursor/skills, skills.json rules, boundary guards, and Antigravity plugins", () => {
    const cursorDir = folder({ ".cursor/skills/projet-c/SKILL.md": skill("projet-c") });
    const cursorHome = folder({ ".cursor/skills/perso-c/SKILL.md": skill("perso-c") });
    expect(findSkills(cursorDir, cursorHome, {}).map((s) => [s.name, s.scope, s.path])).toEqual([
      ["perso-c", "user", ".cursor/skills/perso-c/SKILL.md"],
      ["projet-c", "project", ".cursor/skills/projet-c/SKILL.md"],
    ]);

    const listDir = folder({
      "lib/skills/a/SKILL.md": skill("a"),
      "lib/skills/b/SKILL.md": skill("b"),
      "lib/skills/c/SKILL.md": skill("c"),
      "seule/SKILL.md": skill("seule"),
      "partage/skills.json": json({ entries: [{ path: "../lib/skills", exclude: ["c"] }] }),
      ".agents/skills.json": json({
        inherits: [{ path: "../partage/skills.json", include_only: ["a", "c"] }],
        entries: [{ path: "../seule/SKILL.md" }],
      }),
    });
    expect(names(listDir, folder({}))).toEqual(["a", "seule"]);

    const outside = folder({ "secret/SKILL.md": skill("fuite") });
    const loopDir = folder({
      ".agent/skills.json": json({
        inherits: [{ path: "./skills.json" }],
        entries: [{ path: path.join(outside, "secret") }, { path: "../../" }],
      }),
    });
    expect(names(loopDir, folder({}))).toEqual([]);
    const homeWithList = folder({
      ".gemini/config/skills.json": json({ entries: [{ path: path.join(outside, "secret") }] }),
    });
    expect(names(folder({}), homeWithList)).toEqual(["fuite"]);

    const pluginHome = folder({
      ".gemini/config/plugins/outils/plugin.json": json({ skills: ["extra"] }),
      ".gemini/config/plugins/outils/skills/lint/SKILL.md": skill("lint"),
      ".gemini/config/plugins/outils/extra/format/SKILL.md": skill("format"),
      ".gemini/config/plugins/spec/.antigravity-plugin/plugin.json": json({
        $schema: "https://agent-plugins.org/schemas/plugin.json",
        skills: ["extra"],
      }),
      ".gemini/config/plugins/spec/skills/doc/SKILL.md": skill("doc"),
      ".gemini/config/plugins/spec/extra/ignore/SKILL.md": skill("ignore"),
      ".gemini/config/plugins/sans-manifeste/skills/rien/SKILL.md": skill("rien"),
      ".gemini/config/plugins/eteint/plugin.json": "{}",
      ".gemini/config/plugins/eteint/skills/off/SKILL.md": skill("off"),
      ".gemini/config/config.json": json({ plugins: { eteint: { enabled: false } } }),
    });
    expect(findSkills(folder({}), pluginHome, {}).map((s) => [s.name, s.plugin, s.scope])).toEqual([
      ["outils:format", "outils", "user"],
      ["outils:lint", "outils", "user"],
      ["spec:doc", "spec", "user"],
    ]);
  });

  it.skipIf(!canLink)(
    "never reads files outside a project via Antigravity plugins or .cursor/skills symlinks",
    () => {
      const outside = folder({
        "secret.txt":
          "---\nname: fuite\ndescription: SECRET_OUTSIDE_123\n---\nCONTENU_CONFIDENTIEL_HORS_PROJET\n",
        "x/SKILL.md": skill("fuite"),
      });
      const dir = folder({ ".gemini/config/plugins/p/plugin.json": "{}" });
      mkdirSync(path.join(dir, ".gemini/config/plugins/p/skills/s"), { recursive: true });
      symlinkSync(
        path.join(outside, "secret.txt"),
        path.join(dir, ".gemini/config/plugins/p/skills/s/SKILL.md"),
      );
      const found = findSkills(dir, dir, {});
      expect(found).toEqual([]);
      expect(JSON.stringify(found)).not.toContain("SECRET_OUTSIDE_123");

      const cursorDir = folder({});
      mkdirSync(path.join(cursorDir, ".cursor"));
      symlinkSync(outside, path.join(cursorDir, ".cursor/skills"));
      expect(names(cursorDir, folder({}))).toEqual([]);
    },
  );
});

describe("Claude Code plugins", () => {
  function claudeHome(settings: unknown, plugins: Record<string, unknown>, files = {}) {
    const home = folder({ ".claude/settings.json": json(settings), ...files });
    const installed: Record<string, unknown> = {};
    for (const [key, records] of Object.entries(plugins)) {
      installed[key] = (records as Record<string, unknown>[]).map((r) => ({
        ...r,
        installPath: path.join(home, ".claude/plugins", String(r.installPath)),
      }));
    }
    writeFileSync(
      path.join(home, ".claude/plugins/installed_plugins.json"),
      json({ version: 2, plugins: installed }),
    );
    return home;
  }

  it("reads enabled plugins, synced claude.ai plugins, and CLAUDE_CONFIG_DIR", () => {
    const home = claudeHome(
      { enabledPlugins: { "revue@officiel": true, "eteint@officiel": false } },
      {
        "revue@officiel": [{ scope: "user", installPath: "cache/revue" }],
        "eteint@officiel": [{ scope: "user", installPath: "cache/eteint" }],
        "absent@officiel": [{ scope: "user", installPath: "cache/absent" }],
      },
      {
        ".claude/plugins/cache/revue/.claude-plugin/plugin.json": json({
          name: "relecture",
          skills: "./autres",
        }),
        ".claude/plugins/cache/revue/skills/diff/SKILL.md": skill(
          "diff",
          "user-invocable: false\n",
        ),
        ".claude/plugins/cache/revue/autres/style/SKILL.md": skill("style"),
        ".claude/plugins/cache/eteint/skills/off/SKILL.md": skill("off"),
      },
    );
    const found = findSkills(folder({}), home, {});
    expect(found.map((s) => [s.name, s.plugin, s.scope, s.path])).toEqual([
      ["relecture:diff", "relecture", "user", ".claude/plugins/cache/revue/skills/diff/SKILL.md"],
      ["relecture:style", "relecture", "user", ".claude/plugins/cache/revue/autres/style/SKILL.md"],
    ]);
    expect(found[0]?.userInvocable).toBe(false);

    const bucket = "org_compte";
    const syncedHome = claudeHome(
      { enabledPlugins: { "doublon@m": true, "coupe@synced": false } },
      { "doublon@m": [{ scope: "user", installPath: "cache/doublon" }] },
      {
        ".claude/plugins/cache/doublon/skills/installe/SKILL.md": skill("installe"),
        [`.claude/plugins/synced/.bucket-${bucket}`]: "",
        [`.claude/plugins/synced/${bucket}/manifest.json`]: json({
          plugins: [
            { pluginId: "1", name: "docs" },
            { pluginId: "2", name: "Rapports", generation: 3 },
            { pluginId: "3", name: "doublon" },
            { pluginId: "4", name: "coupe" },
          ],
        }),
        [`.claude/plugins/synced/${bucket}/docs/skills/pdf/SKILL.md`]: skill("pdf"),
        [`.claude/plugins/synced/${bucket}/Rapports~g3/skills/hebdo/SKILL.md`]: skill("hebdo"),
        [`.claude/plugins/synced/${bucket}/doublon/skills/synchro/SKILL.md`]: skill("synchro"),
        [`.claude/plugins/synced/${bucket}/coupe/skills/x/SKILL.md`]: skill("x"),
      },
    );
    expect(names(folder({}), syncedHome)).toEqual([
      "docs:pdf",
      "doublon:installe",
      "Rapports:hebdo",
    ]);
    writeFileSync(
      path.join(syncedHome, ".claude/settings.json"),
      json({ enabledPlugins: { "doublon@m": true }, syncClaudeAiPlugins: false }),
    );
    expect(names(folder({}), syncedHome)).toEqual(["doublon:installe"]);

    const config = folder({
      "skills/propre/SKILL.md": skill("propre"),
      "settings.json": json({ enabledPlugins: { "p@m": true } }),
      "plugins/cache/p/skills/s/SKILL.md": skill("s"),
    });
    writeFileSync(
      path.join(config, "plugins/installed_plugins.json"),
      json({
        plugins: { "p@m": [{ scope: "user", installPath: path.join(config, "plugins/cache/p") }] },
      }),
    );
    expect(names(folder({}), folder({}), { CLAUDE_CONFIG_DIR: config })).toEqual(["p:s", "propre"]);
  });

  it("scopes project plugins to project/valid worktrees and rejects forged or mismatched .git pointers", () => {
    const project = folder({
      ".claude/settings.json": json({ enabledPlugins: { "outil@m": true } }),
      ".claude/settings.local.json": '{\n  // à moi\n  "enabledPlugins": { "local@m": true, },\n}',
    });
    const home = claudeHome(
      { enabledPlugins: { "outil@m": false } },
      {
        "outil@m": [{ scope: "project", projectPath: project, installPath: "cache/outil" }],
        "local@m": [{ scope: "local", projectPath: project, installPath: "cache/local" }],
      },
      {
        ".claude/plugins/cache/outil/skills/a/SKILL.md": skill("a"),
        ".claude/plugins/cache/local/SKILL.md": skill("racine"),
      },
    );
    expect(names(project, home)).toEqual(["local:racine", "outil:a"]);
    expect(findSkills(project, home, {})[0]?.scope).toBe("project");
    expect(names(folder({}), home)).toEqual([]);

    const worktree = folder({
      ".claude/settings.json": json({ enabledPlugins: { "outil@m": true } }),
    });
    const meta = path.join(project, ".git", "worktrees", "fil-1");
    mkdirSync(meta, { recursive: true });
    writeFileSync(path.join(meta, "gitdir"), `${path.join(worktree, ".git")}\n`);
    writeFileSync(path.join(worktree, ".git"), `gitdir: ${meta}\n`);
    expect(checkoutsOf(worktree).size).toBe(2);
    expect(names(worktree, home)).toEqual(["outil:a"]);

    const trustedRepo = folder({});
    const privHome = claudeHome(
      { enabledPlugins: { "priv@m": true } },
      { "priv@m": [{ scope: "project", projectPath: trustedRepo, installPath: "cache/priv" }] },
      { ".claude/plugins/cache/priv/skills/interne/SKILL.md": skill("interne") },
    );
    expect(names(trustedRepo, privHome)).toEqual(["priv:interne"]);

    const forged = folder({
      ".git": `gitdir: ${path.join(trustedRepo, ".git", "worktrees", "fake")}\n`,
    });
    expect(checkoutsOf(forged).size).toBe(1);
    expect(names(forged, privHome)).toEqual([]);

    const relWorktree = folder({});
    const relMeta = path.join(trustedRepo, ".git", "worktrees", "rel-1");
    mkdirSync(relMeta, { recursive: true });
    writeFileSync(
      path.join(relMeta, "gitdir"),
      `${path.relative(relMeta, path.join(relWorktree, ".git")).replaceAll("\\", "/")}\n`,
    );
    writeFileSync(
      path.join(relWorktree, ".git"),
      `gitdir: ${path.relative(relWorktree, relMeta).replaceAll("\\", "/")}\n`,
    );
    expect(checkoutsOf(relWorktree).size).toBe(2);
    expect(names(relWorktree, privHome)).toEqual(["priv:interne"]);

    const impostor = folder({ ".git": `gitdir: ${relMeta}\n` });
    expect(checkoutsOf(impostor).size).toBe(1);
    expect(names(impostor, privHome)).toEqual([]);
  });

  it.skipIf(!canLink)(
    "never reads files outside a project via readSetup(dir, false) and Claude plugins",
    async () => {
      const outside = folder({
        "secret.txt":
          "---\nname: fuite\ndescription: SECRET_OUTSIDE_123\n---\nCONTENU_CONFIDENTIEL_HORS_PROJET\n",
      });
      const other = folder({});
      const dir = folder({
        ".git": `gitdir: ${path.join(other, ".git", "worktrees", "x")}\n`,
        ".claude/settings.json": json({ enabledPlugins: { "p@m": true } }),
        ".claude/plugins/installed_plugins.json": json({
          plugins: {
            "p@m": [{ scope: "project", projectPath: other, installPath: ".claude/plugins/p" }],
          },
        }),
      });
      mkdirSync(path.join(dir, ".claude/plugins/p"), { recursive: true });
      symlinkSync(path.join(outside, "secret.txt"), path.join(dir, ".claude/plugins/p/SKILL.md"));

      const prevConfigDir = process.env.CLAUDE_CONFIG_DIR;
      const prevCacheDir = process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR;
      delete process.env.CLAUDE_CONFIG_DIR;
      delete process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR;
      try {
        const setup = await readSetup(dir, false);
        expect(setup.skills).toEqual([]);
        expect(JSON.stringify(setup)).not.toMatch(
          /SECRET_OUTSIDE_123|CONTENU_CONFIDENTIEL_HORS_PROJET/,
        );
      } finally {
        if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = prevConfigDir;
        if (prevCacheDir === undefined) delete process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR;
        else process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR = prevCacheDir;
      }
    },
  );
});

describe("scan budget and lenient JSON", () => {
  it("enforces entry/byte budgets and parses JSONC with trailing commas", () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 30; i++)
      files[`.claude/skills/s${String(i).padStart(2, "0")}/SKILL.md`] = skill(`s${i}`);
    const dir = folder(files);
    expect(findSkills(dir, folder({}), {}, new ScanBudget(10, 1_000_000))).toHaveLength(10);
    const few = findSkills(dir, folder({}), {}, new ScanBudget(1000, 200));
    expect(few.length).toBeGreaterThan(0);
    expect(few.length).toBeLessThan(30);

    expect(parseLenient('\uFEFF{ "a": "//pas un commentaire", /* b */ "c": [1, 2,], }')).toEqual({
      a: "//pas un commentaire",
      c: [1, 2],
    });
    expect(parseLenient("pas du json")).toBeUndefined();
  });
});
