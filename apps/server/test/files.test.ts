import { mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  calledSkills,
  findProjectCommands,
  findSkills,
  frontMatter,
  listFiles,
  mentionedFiles,
  promptLinks,
  resolveInside,
  searchFiles,
  walk,
} from "../src/files.ts";
import { canLink } from "./can-link.ts";
import { useCleanup, writeFiles } from "./helpers.ts";

const cleanup = useCleanup();

function folder(files: Record<string, string> = {}): string {
  const dir = cleanup.dir("moonagentic-files-");
  writeFiles(dir, files);
  return dir;
}

describe("project files for @", () => {
  it("lists non-git folders, ranks searches, resolves safe paths, and parses @mentions", async () => {
    const outside = folder({ "secret.txt": "x" });
    const dir = folder({
      "src/app.ts": "",
      "src/sub/b.ts": "",
      "README.md": "",
      "docs/mes notes.md": "",
      "node_modules/x/index.js": "",
    });
    expect((await listFiles(dir)).sort()).toEqual([
      "README.md",
      "docs/mes notes.md",
      "src/app.ts",
      "src/sub/b.ts",
    ]);

    const files = ["src/app.ts", "apps/web/src/App.tsx", "docs/application.md", "a/p/p.txt"];
    expect(searchFiles(files, "app")).toEqual([
      "src/app.ts",
      "docs/application.md",
      "apps/web/src/App.tsx",
      "a/p/p.txt",
    ]);
    expect(searchFiles(files, "web/src")).toEqual(["apps/web/src/App.tsx"]);
    expect(searchFiles(files, "")).toEqual([
      "docs/application.md",
      "src/app.ts",
      "a/p/p.txt",
      "apps/web/src/App.tsx",
    ]);

    expect(resolveInside(dir, "src/app.ts")).toBeDefined();
    for (const bad of [
      "src",
      "../secret.txt",
      "src/../../secret.txt",
      path.join(outside, "secret.txt"),
      "C:/Windows/win.ini",
      "missing.ts",
    ]) {
      expect(resolveInside(dir, bad), bad).toBeUndefined();
    }

    expect(
      mentionedFiles(
        'Regarde @src/app.ts, puis (@README.md) et @"docs/mes notes.md". Pas toi@README.md ni @absent.ts',
        dir,
      ).map((f) => f.rel),
    ).toEqual(["src/app.ts", "README.md", "docs/mes notes.md"]);
  });

  it("walks a big folder without git while the event loop keeps turning", async () => {
    const files: Record<string, string> = {};
    for (let d = 0; d < 60; d++) for (let f = 0; f < 5; f++) files[`d${d}/f${f}.txt`] = "";
    const dir = folder(files);
    let turns = 0;
    let walking = true;
    const tick = () => {
      if (!walking) return;
      turns++;
      setImmediate(tick);
    };
    setImmediate(tick);
    const found = await walk(dir);
    walking = false;
    expect(found).toHaveLength(300);
    expect(turns).toBeGreaterThan(10);
  });

  it.skipIf(!canLink)(
    "refuses symlinks leading outside in resolveInside, findSkills, and findProjectCommands",
    () => {
      const outside = folder({
        "secret.txt": "x",
        "token.md": "---\nname: fuite\ndescription: jeton-secret\n---\n",
        "commands/vole.md": "jeton-secret",
        "skills/ext/SKILL.md": "---\nname: ext\ndescription: jeton-secret\n---\n",
      });
      const dir = folder({
        "a.txt": "",
        ".claude/skills/ok/SKILL.md": "---\nname: ok\n---\n# Ok\n",
        "docs/interne.md": "---\nname: interne\n---\n# Interne\n",
      });
      symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "lien.txt"));
      expect(resolveInside(dir, "lien.txt")).toBeUndefined();

      mkdirSync(path.join(dir, ".claude/skills/pwn"));
      symlinkSync(path.join(outside, "token.md"), path.join(dir, ".claude/skills/pwn/SKILL.md"));
      symlinkSync(outside, path.join(dir, ".agents"));
      mkdirSync(path.join(dir, ".claude/skills/lien"));
      symlinkSync(
        path.join(dir, "docs/interne.md"),
        path.join(dir, ".claude/skills/lien/SKILL.md"),
      );
      mkdirSync(path.join(dir, ".moonagentic"));
      symlinkSync(path.join(outside, "commands"), path.join(dir, ".moonagentic/commands"));

      const skills = findSkills(dir, folder());
      expect(skills.map((s) => s.name)).toEqual(["interne", "ok"]);
      expect(JSON.stringify(skills)).not.toContain("jeton-secret");
      expect(findProjectCommands(dir)).toEqual([]);

      // User-home symlinks are allowed (dotfile managers).
      const home = folder();
      mkdirSync(path.join(home, ".claude/skills/perso"), { recursive: true });
      symlinkSync(path.join(outside, "token.md"), path.join(home, ".claude/skills/perso/SKILL.md"));
      expect(findSkills(dir, home).map((s) => s.name)).toContain("fuite");
    },
  );
});

describe("skills for $, project commands, and promptLinks", () => {
  it("reads project/user/Antigravity skills, matches $calls, parses commands, and builds promptLinks", () => {
    const dir = folder({
      ".claude/skills/revue/SKILL.md":
        '---\nname: revue\ndescription: "Relit le diff"\n---\n# Revue\n',
      ".agents/skills/tests/SKILL.md": "# Écrit des tests\n\nDétails.",
      ".claude/skills/vide/notes.md": "pas un skill",
      ".moonagentic/commands/deploy-preview.md":
        "---\ndescription: Déploie la branche\n---\nDéploie $ARGUMENTS en préproduction.\n",
      ".moonagentic/commands/notes.md": "Résume la journée",
      ".moonagentic/commands/Bad Name.md": "x",
      ".moonagentic/commands/vide.md": "---\ndescription: rien\n---\n",
      "a.txt": "bonjour",
      "b.bin": "\0\0",
    });
    const home = folder({
      ".claude/skills/revue/SKILL.md": "---\nname: revue\ndescription: autre\n---\n",
      ".codex/skills/changelog/SKILL.md": "---\nname: changelog\ndescription: Notes\n---\n",
    });
    const skills = findSkills(dir, home);
    expect(skills.map(({ file: _file, ...s }) => s)).toEqual([
      {
        name: "changelog",
        description: "Notes",
        scope: "user",
        path: ".codex/skills/changelog/SKILL.md",
      },
      {
        name: "revue",
        description: "Relit le diff",
        scope: "project",
        path: ".claude/skills/revue/SKILL.md",
      },
      {
        name: "tests",
        description: "Écrit des tests",
        scope: "project",
        path: ".agents/skills/tests/SKILL.md",
      },
    ]);
    expect(calledSkills("Fais $revue puis $inconnu et $Tests.", skills).map((s) => s.name)).toEqual(
      ["revue", "tests"],
    );

    expect(findProjectCommands(dir)).toEqual([
      {
        name: "deploy-preview",
        description: "Déploie la branche",
        template: "Déploie $ARGUMENTS en préproduction.",
      },
      { name: "notes", description: "Résume la journée", template: "Résume la journée" },
    ]);
    expect(frontMatter("pas de bloc").fields).toEqual({});

    // Antigravity skill locations.
    const agyDir = folder({
      ".gemini/skills/deploie/SKILL.md": "---\nname: deploie\ndescription: Met en ligne\n---\n",
      ".agent/skills/audit/SKILL.md": "# Audit\n",
      ".gemini/config/skills/ailleurs/SKILL.md": "# Ailleurs\n",
    });
    const agyHome = folder({
      ".gemini/config/skills/perso/SKILL.md": "# Perso\n",
      ".gemini/antigravity-cli/skills/cli/SKILL.md": "# Cli\n",
      ".gemini/skills/deploie/SKILL.md": "---\nname: deploie\ndescription: autre\n---\n",
    });
    expect(findSkills(agyDir, agyHome).map((s) => [s.name, s.scope, s.path])).toEqual([
      ["audit", "project", ".agent/skills/audit/SKILL.md"],
      ["cli", "user", ".gemini/antigravity-cli/skills/cli/SKILL.md"],
      ["deploie", "project", ".gemini/skills/deploie/SKILL.md"],
      ["perso", "user", ".gemini/config/skills/perso/SKILL.md"],
    ]);

    const targets = [
      { abs: path.join(dir, "a.txt"), name: "a.txt" },
      { abs: path.join(dir, "b.bin"), name: "b.bin" },
    ];
    const [text, binary] = promptLinks(targets, true);
    expect(text).toMatchObject({ type: "resource", resource: { text: "bonjour" } });
    expect(binary).toMatchObject({ type: "resource_link", name: "b.bin" });
    expect(promptLinks(targets, false).map((l) => l.type)).toEqual([
      "resource_link",
      "resource_link",
    ]);
    expect(text?.type === "resource" && text.resource.uri.startsWith("file://")).toBe(true);
  });
});
