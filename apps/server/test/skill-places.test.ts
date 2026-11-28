import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findSkills, promptLinks } from "../src/files.ts";
import { readSetup } from "../src/project-setup.ts";
import { checkoutsOf, parseLenient, ScanBudget } from "../src/skill-places.ts";
import { canLink } from "./can-link.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A folder holding these files, with their parent folders made on the way. */
function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-places-"));
  cleanups.push(() =>
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  );
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

const skill = (name: string, extra = "") =>
  `---\nname: ${name}\ndescription: ${name} fait des choses\n${extra}---\n# ${name}\n`;
const json = (value: unknown) => JSON.stringify(value);
const names = (dir: string, home: string, env: NodeJS.ProcessEnv = {}) =>
  findSkills(dir, home, env).map((s) => s.name);

describe("what the front matter says of who calls a skill", () => {
  it("reads user-invocable and disable-model-invocation, quoted or not", () => {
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
  });

  it("puts a skill the agent would not load from a link in the message itself", () => {
    const dir = folder({ "SKILL.md": skill("manuel", "disable-model-invocation: true\n") });
    const target = { abs: path.join(dir, "SKILL.md"), name: "$manuel", inline: true };
    const [text] = promptLinks([target], false);
    expect(text?.type).toBe("text");
    const body = text?.type === "text" ? text.text : "";
    expect(body).toContain('<skill name="manuel">');
    expect(body).toContain("# manuel");
    // Its front matter stays out.
    expect(body).not.toContain("disable-model-invocation");
    // An agent that takes embedded files gets the file itself, as before.
    expect(promptLinks([target], true)[0]?.type).toBe("resource");
    // Any other skill is still a link for such an agent.
    expect(promptLinks([{ ...target, inline: false }], false)[0]?.type).toBe("resource_link");
  });
});

describe("Cursor's skills and Antigravity's lists", () => {
  it("reads .cursor/skills in the project and in the home folder", () => {
    const dir = folder({ ".cursor/skills/projet-c/SKILL.md": skill("projet-c") });
    const home = folder({ ".cursor/skills/perso-c/SKILL.md": skill("perso-c") });
    expect(findSkills(dir, home, {}).map((s) => [s.name, s.scope, s.path])).toEqual([
      ["perso-c", "user", ".cursor/skills/perso-c/SKILL.md"],
      ["projet-c", "project", ".cursor/skills/projet-c/SKILL.md"],
    ]);
  });

  it("follows skills.json entries, inherits, include_only and exclude", () => {
    const dir = folder({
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
    expect(names(dir, folder({}))).toEqual(["a", "seule"]);
  });

  it("reads no list or skill leading out of the project, and stops on a loop", () => {
    const outside = folder({ "secret/SKILL.md": skill("fuite") });
    const dir = folder({
      ".agent/skills.json": json({
        inherits: [{ path: "./skills.json" }],
        entries: [{ path: path.join(outside, "secret") }, { path: "../../" }],
      }),
    });
    expect(names(dir, folder({}))).toEqual([]);
    // In the home folder, the user's own list may point anywhere.
    const home = folder({
      ".gemini/config/skills.json": json({ entries: [{ path: path.join(outside, "secret") }] }),
    });
    expect(names(folder({}), home)).toEqual(["fuite"]);
  });

  it("reads Antigravity's plugins with a manifest, unless turned off", () => {
    const home = folder({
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
    const found = findSkills(folder({}), home, {});
    expect(found.map((s) => [s.name, s.plugin, s.scope])).toEqual([
      ["outils:format", "outils", "user"],
      ["outils:lint", "outils", "user"],
      ["spec:doc", "spec", "user"],
    ]);
  });

  it.skipIf(!canLink)(
    "never reads files outside a project via findSkills(dir, dir) and Antigravity plugins",
    () => {
      const outside = folder({
        "secret.txt":
          "---\nname: fuite\ndescription: SECRET_OUTSIDE_123\n---\nCONTENU_CONFIDENTIEL_HORS_PROJET\n",
      });
      const dir = folder({
        ".gemini/config/plugins/p/plugin.json": "{}",
      });
      mkdirSync(path.join(dir, ".gemini/config/plugins/p/skills/s"), { recursive: true });
      symlinkSync(
        path.join(outside, "secret.txt"),
        path.join(dir, ".gemini/config/plugins/p/skills/s/SKILL.md"),
      );
      const found = findSkills(dir, dir, {});
      expect(found).toEqual([]);
      expect(JSON.stringify(found)).not.toContain("SECRET_OUTSIDE_123");
    },
  );
});

describe("Claude Code's plugins", () => {
  /** A home folder with Claude Code plugins installed in its cache. */
  function claudeHome(settings: unknown, plugins: Record<string, unknown>, files = {}) {
    const home = folder({
      ".claude/settings.json": json(settings),
      ...files,
    });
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

  it("reads the skills of the plugins turned on, named plugin:skill", () => {
    const home = claudeHome(
      // Comments and a trailing comma, as hand-edited settings hold.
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
  });

  it("reads a project's plugin in that project and its worktrees only, the project's settings winning", () => {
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
    // Another project does not see them.
    expect(names(folder({}), home)).toEqual([]);
    // A thread's worktree of the project does, through its .git file (its settings are the
    // project's own, checked in).
    const worktree = folder({
      ".claude/settings.json": json({ enabledPlugins: { "outil@m": true } }),
    });
    const worktreeMeta = path.join(project, ".git", "worktrees", "fil-1");
    mkdirSync(worktreeMeta, { recursive: true });
    writeFileSync(path.join(worktreeMeta, "gitdir"), `${path.join(worktree, ".git")}\n`);
    writeFileSync(path.join(worktree, ".git"), `gitdir: ${worktreeMeta}\n`);
    expect(checkoutsOf(worktree).size).toBe(2);
    expect(names(worktree, home)).toEqual(["outil:a"]);
  });

  it("reads the plugins synced from claude.ai, after those installed", () => {
    const bucket = "org_compte";
    const home = claudeHome(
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
    expect(names(folder({}), home)).toEqual(["docs:pdf", "doublon:installe", "Rapports:hebdo"]);
    // Turned off in the settings: none of them.
    writeFileSync(
      path.join(home, ".claude/settings.json"),
      json({ enabledPlugins: { "doublon@m": true }, syncClaudeAiPlugins: false }),
    );
    expect(names(folder({}), home)).toEqual(["doublon:installe"]);
  });

  it("follows CLAUDE_CONFIG_DIR", () => {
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

  it("rejects forged .git pointers and follows a relative gitdir with a matching back-pointer", () => {
    const trustedRepo = folder({});
    const home = claudeHome(
      { enabledPlugins: { "priv@m": true } },
      { "priv@m": [{ scope: "project", projectPath: trustedRepo, installPath: "cache/priv" }] },
      { ".claude/plugins/cache/priv/skills/interne/SKILL.md": skill("interne") },
    );
    expect(names(trustedRepo, home)).toEqual(["priv:interne"]);

    // A forged .git file pointing at a non-existent worktree cannot inherit trustedRepo's plugins.
    const forged = folder({
      ".git": `gitdir: ${path.join(trustedRepo, ".git", "worktrees", "fake")}\n`,
    });
    expect(checkoutsOf(forged).size).toBe(1);
    expect(names(forged, home)).toEqual([]);

    // A real worktree using relative gitdir paths both ways does inherit trustedRepo's plugins.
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
    expect(names(relWorktree, home)).toEqual(["priv:interne"]);

    // Another folder pointing at the same real worktree metadata is rejected (back-pointer mismatch).
    const impostor = folder({ ".git": `gitdir: ${relMeta}\n` });
    expect(checkoutsOf(impostor).size).toBe(1);
    expect(names(impostor, home)).toEqual([]);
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
        const serialized = JSON.stringify(setup);
        expect(serialized).not.toContain("SECRET_OUTSIDE_123");
        expect(serialized).not.toContain("CONTENU_CONFIDENTIEL_HORS_PROJET");
      } finally {
        if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = prevConfigDir;
        if (prevCacheDir === undefined) delete process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR;
        else process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR = prevCacheDir;
      }
    },
  );
});

describe("the scan budget", () => {
  it("stops reading once its entries or bytes are spent", () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 30; i++)
      files[`.claude/skills/s${String(i).padStart(2, "0")}/SKILL.md`] = skill(`s${i}`);
    const dir = folder(files);
    expect(findSkills(dir, folder({}), {}, new ScanBudget(10, 1_000_000))).toHaveLength(10);
    const few = findSkills(dir, folder({}), {}, new ScanBudget(1000, 200));
    expect(few.length).toBeGreaterThan(0);
    expect(few.length).toBeLessThan(30);
  });

  it.skipIf(!canLink)("keeps a project's .cursor skills inside it", () => {
    const outside = folder({ "x/SKILL.md": skill("fuite") });
    const dir = folder({});
    mkdirSync(path.join(dir, ".cursor"));
    symlinkSync(outside, path.join(dir, ".cursor/skills"));
    expect(names(dir, folder({}))).toEqual([]);
  });

  it("reads settings with comments and trailing commas", () => {
    expect(parseLenient('﻿{ "a": "//pas un commentaire", /* b */ "c": [1, 2,], }')).toEqual({
      a: "//pas un commentaire",
      c: [1, 2],
    });
    expect(parseLenient("pas du json")).toBeUndefined();
  });
});
