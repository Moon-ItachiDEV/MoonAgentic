import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MAX_SETUP_FILE } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { findProjectCommands, findSkills, frontMatter } from "../src/files.ts";
import {
  linkClaude,
  readSetup,
  removeCommand,
  removeSkill,
  saveCommand,
  saveRules,
  saveSkill,
  withFrontMatter,
  yamlValue,
} from "../src/project-setup.ts";
import { canLink } from "./can-link.ts";
import { initGitRepo, useCleanup, writeFiles } from "./helpers.ts";

const cleanup = useCleanup();

function folder(files: Record<string, string> = {}): string {
  const dir = cleanup.dir("moonagentic-setup-");
  writeFiles(dir, files);
  return dir;
}

const read = (dir: string, rel: string) => readFileSync(path.join(dir, rel), "utf8");

describe("the project's instructions", () => {
  it("does not overwrite a shared rule changed after the review", () => {
    const dir = folder({ "AGENTS.md": "règle revue" });
    saveRules(dir, "édition ailleurs");
    expect(() => saveRules(dir, "nouveau", "règle revue")).toThrow("a changé");
    expect(read(dir, "AGENTS.md")).toBe("édition ailleurs");
  });
  it("writes AGENTS.md, guards oversized files, and links CLAUDE.md", async () => {
    const dir = folder();
    expect((await readSetup(dir, false)).rules).toEqual({ text: "", exists: false });
    expect(() => linkClaude(dir)).toThrow(/AGENTS.md/);

    saveRules(dir, "## Projet\n- TypeScript strict.\n");
    expect(read(dir, "AGENTS.md")).toBe("## Projet\n- TypeScript strict.\n");
    expect(await readSetup(dir, false)).toMatchObject({
      rules: { text: "## Projet\n- TypeScript strict.\n", exists: true },
      claude: "missing",
    });

    linkClaude(dir);
    expect(read(dir, "CLAUDE.md")).toBe("@AGENTS.md\n");
    expect((await readSetup(dir, false)).claude).toBe("imports");

    const other = folder({ "AGENTS.md": "Règles", "CLAUDE.md": "# Mes notes\n" });
    expect((await readSetup(other, false)).claude).toBe("separate");
    linkClaude(other);
    expect(read(other, "CLAUDE.md")).toBe("@AGENTS.md\n\n# Mes notes\n");
    linkClaude(other);
    expect(read(other, "CLAUDE.md")).toBe("@AGENTS.md\n\n# Mes notes\n");

    const big = folder({ "AGENTS.md": "x".repeat(MAX_SETUP_FILE + 1) });
    expect((await readSetup(big, false)).rules).toEqual({ text: "", exists: true, tooBig: true });
    expect(() => saveRules(big, "")).toThrow(/trop gros/);
    expect(read(big, "AGENTS.md")).toHaveLength(MAX_SETUP_FILE + 1);
  });

  it.skipIf(!canLink)(
    "handles internal symlinks safely and refuses links escaping the project",
    async () => {
      const linked = folder({ "AGENTS.md": "Règles" });
      symlinkSync("AGENTS.md", path.join(linked, "CLAUDE.md"));
      expect((await readSetup(linked, false)).claude).toBe("imports");

      const inside = folder({ "docs/AGENTS.md": "ancien" });
      symlinkSync("docs/AGENTS.md", path.join(inside, "AGENTS.md"));
      saveRules(inside, "nouveau");
      expect(read(inside, "docs/AGENTS.md")).toBe("nouveau");

      const outside = folder({ "secret.md": "clé" });
      const dir = folder();
      symlinkSync(path.join(outside, "secret.md"), path.join(dir, "AGENTS.md"));
      expect(() => saveRules(dir, "écrasé")).toThrow(/hors du projet/);
      expect(read(outside, "secret.md")).toBe("clé");

      symlinkSync(outside, path.join(dir, ".moonagentic"));
      expect(() =>
        saveCommand(dir, { name: "deploy", description: "", template: "Déploie" }),
      ).toThrow(/hors du projet/);
      expect(existsSync(path.join(outside, "commands"))).toBe(false);
    },
  );
});

describe("the project's commands and skills", () => {
  it("adds, renames, preserves front matter, and removes project commands", () => {
    const dir = folder();
    saveCommand(dir, {
      name: "deploy",
      description: "Déployer : en préproduction",
      template: "Déploie $ARGUMENTS",
    });
    expect(findProjectCommands(dir)).toEqual([
      {
        name: "deploy",
        description: "Déployer : en préproduction",
        template: "Déploie $ARGUMENTS",
      },
    ]);
    expect(() => saveCommand(dir, { name: "deploy", description: "", template: "Autre" })).toThrow(
      /existe déjà/,
    );

    saveCommand(dir, { name: "ship", previous: "deploy", description: "", template: "Livre" });
    expect(findProjectCommands(dir)).toEqual([
      { name: "ship", description: "Livre", template: "Livre" },
    ]);
    expect(existsSync(path.join(dir, ".moonagentic/commands/deploy.md"))).toBe(false);
    removeCommand(dir, "ship");
    expect(findProjectCommands(dir)).toEqual([]);
    expect(() => removeCommand(dir, "ship")).toThrow(/n'existe plus/);

    const existing = folder({
      ".moonagentic/commands/Review.md": "---\nmodel: x\ndescription: Ancienne\n---\nRelis\n",
    });
    saveCommand(existing, {
      name: "review",
      previous: "review",
      description: "Nouvelle",
      template: "Relis tout",
    });
    expect(read(existing, ".moonagentic/commands/Review.md")).toBe(
      "---\nmodel: x\ndescription: Nouvelle\n---\n\nRelis tout\n",
    );
  });

  it("creates, edits, removes, and validates project skills across Claude and Codex paths", async () => {
    const dir = folder({ "notes.md": "x" });
    const rel = saveSkill(dir, {
      name: "tests-vitest",
      description: "Écrire des tests: avec Vitest",
      body: "# Tests\n\nLance `pnpm test`.",
    });
    expect(rel).toBe(".claude/skills/tests-vitest/SKILL.md");
    expect(read(dir, ".agents/skills/tests-vitest/SKILL.md")).toBe(read(dir, rel));
    expect(findSkills(dir, dir)[0]).toMatchObject({
      name: "tests-vitest",
      description: "Écrire des tests: avec Vitest",
      scope: "project",
      path: rel,
    });
    expect((await readSetup(dir, false)).skills).toEqual([
      {
        name: "tests-vitest",
        description: "Écrire des tests: avec Vitest",
        scope: "project",
        path: rel,
        body: "# Tests\n\nLance `pnpm test`.",
      },
    ]);
    expect(() => saveSkill(dir, { name: "tests-vitest", description: "x", body: "" })).toThrow(
      /existe déjà/,
    );

    saveSkill(dir, { path: rel, name: "tests-vitest", description: "Tests", body: "Nouveau" });
    expect(read(dir, rel)).toBe("---\nname: tests-vitest\ndescription: Tests\n---\n\nNouveau\n");
    expect(read(dir, ".agents/skills/tests-vitest/SKILL.md")).toBe(read(dir, rel));
    removeSkill(dir, rel);
    expect(existsSync(path.join(dir, ".agents/skills/tests-vitest"))).toBe(false);
    expect(existsSync(path.join(dir, ".claude/skills/tests-vitest"))).toBe(false);

    // Rejects non-skill paths and invalid folder names.
    expect(() =>
      saveSkill(dir, { path: "notes.md", name: "notes", description: "x", body: "écrasé" }),
    ).toThrow(/n'existe plus/);
    expect(() => removeSkill(dir, "notes.md")).toThrow(/n'existe plus/);
    expect(read(dir, "notes.md")).toBe("x");
    expect(() => saveSkill(dir, { name: "A..", description: "x", body: "" })).toThrow(/minuscules/);

    // Preserves extra frontmatter fields, sibling files, and names containing ':'.
    const extra = folder({
      ".claude/skills/revue/SKILL.md": "---\nname: revue\nallowed-tools: Read\n---\nRelis\n",
      ".claude/skills/revue/script.sh": "echo",
      ".claude/skills/review/SKILL.md": "---\nname: design:review\ndescription: x\n---\nA\n",
    });
    saveSkill(extra, {
      path: ".claude/skills/revue/SKILL.md",
      name: "revue",
      description: "Relire un diff",
      body: "Relis le diff",
    });
    expect(read(extra, ".claude/skills/revue/SKILL.md")).toBe(
      "---\nname: revue\nallowed-tools: Read\ndescription: Relire un diff\n---\n\nRelis le diff\n",
    );
    removeSkill(extra, ".claude/skills/revue/SKILL.md");
    expect(existsSync(path.join(extra, ".claude/skills/revue/SKILL.md"))).toBe(false);
    expect(read(extra, ".claude/skills/revue/script.sh")).toBe("echo");

    saveSkill(extra, {
      path: ".claude/skills/review/SKILL.md",
      name: "design:review",
      description: "Relire le design",
      body: "B",
    });
    expect(findSkills(extra, extra)[0]).toMatchObject({
      name: "design:review",
      description: "Relire le design",
    });
  });
});

describe("front matter and git status", () => {
  it("quotes YAML scalars, preserves prototype keys, and replaces multi-line folded values", () => {
    expect(yamlValue("Relire un diff")).toBe("Relire un diff");
    for (const value of [
      'Déployer : en "préprod"',
      "- liste",
      "#titre",
      "a: b",
      "fin ",
      "true",
      "No",
      "null",
      "~",
      "123",
      "1.5",
      "0x1F",
      "on",
    ]) {
      expect(yamlValue(value), value).toBe(JSON.stringify(value));
      expect(
        frontMatter(withFrontMatter("", { description: value }, "Corps")).fields.description,
      ).toBe(value);
    }
    expect(withFrontMatter("---\nconstructor: x\n---\nA", { description: "d" }, "B")).toBe(
      "---\nconstructor: x\ndescription: d\n---\n\nB\n",
    );
    const source =
      "---\nname: revue\ndescription: >\n  Relire un diff\n  du plus grave au moins grave\nallowed-tools: Read\n---\nCorps\n";
    expect(frontMatter(source).fields).toMatchObject({
      description: "Relire un diff du plus grave au moins grave",
      "allowed-tools": "Read",
    });
    expect(withFrontMatter(source, { description: "Relire" }, "Corps")).toBe(
      "---\nname: revue\ndescription: Relire\nallowed-tools: Read\n---\n\nCorps\n",
    );
  });

  it("lists uncommitted setup files relative to a nested project directory", async () => {
    const repo = cleanup.dir("moonagentic-setup-git-");
    initGitRepo(repo, { "app/README.md": "x" });
    const dir = path.join(repo, "app");
    saveRules(dir, "Règles");
    saveCommand(dir, { name: "deploy", description: "", template: "Déploie" });
    writeFileSync(path.join(dir, "autre.txt"), "pas un réglage");
    expect((await readSetup(dir, true)).uncommitted).toEqual([
      ".moonagentic/commands/deploy.md",
      "AGENTS.md",
    ]);
  });
});
