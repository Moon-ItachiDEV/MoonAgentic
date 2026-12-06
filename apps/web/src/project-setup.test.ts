import { MAX_SETUP_FILE, type ProjectSkill } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as PS from "./project-setup.ts";

const skill = (name: string, path: string): ProjectSkill => ({
  name,
  description: "",
  path,
  body: "",
});

describe("project settings checks", () => {
  it("validates command/skill names, byte size, formatting, claudeAction, and setupSkillOf", () => {
    const cmds = [{ name: "deploy", description: "", template: "x" }];
    expect(PS.commandProblem("", cmds, undefined)).toMatch(/nom/);
    expect(PS.commandProblem("Deploy", cmds, undefined)).toMatch(/minuscules/);
    expect(PS.commandProblem("deploy", cmds, undefined)).toMatch(/existe déjà/);
    expect(PS.commandProblem("deploy", cmds, "deploy")).toBeUndefined();
    expect(PS.commandProblem("ship", cmds, "deploy")).toBeUndefined();

    const found = skill("Revue.Code", ".claude/skills/revue/SKILL.md");
    const other = skill("tests", ".agents/skills/tests/SKILL.md");
    expect(PS.skillProblem("revue.code", [found], undefined)).toMatch(/minuscules/);
    expect(PS.skillProblem("design:review", [found], undefined)).toMatch(/minuscules/);
    expect(PS.skillProblem("TESTS", [found, other], found)).toMatch(/existe déjà/);
    expect(PS.skillProblem("revue-code", [found], undefined)).toBeUndefined();
    expect(PS.skillProblem("Revue.Code", [found], found)).toBeUndefined();
    expect(PS.skillProblem("design:review", [found], found)).toBeUndefined();

    expect(PS.fits("é".repeat(MAX_SETUP_FILE / 2))).toBe(true);
    expect(PS.fits("é".repeat(MAX_SETUP_FILE / 2 + 1))).toBe(false);
    expect(PS.oneLine("a\nb\r\nc")).toBe("a b c");
    expect(PS.claudeAction("missing")).toMatch(/Crée CLAUDE.md/);
    expect(PS.claudeAction("separate")).toMatch(/en tête/);
    expect(PS.claudeAction("imports")).toBeUndefined();

    const listed = {
      name: "pdf",
      description: "",
      projectId: "p",
      agents: ["claude" as const, "codex" as const],
      paths: [".claude/skills/pdf", ".agents/skills/pdf"],
      files: 1,
      usage: "docs" as const,
    };
    const own = skill("pdf-tools", ".claude/skills/pdf/SKILL.md");
    expect(PS.setupSkillOf(listed, "p", [own])).toBe(own);
    expect(PS.setupSkillOf({ ...listed, projectId: undefined }, "p", [own])).toBeUndefined();
    expect(PS.setupSkillOf(listed, "p", [])).toBeUndefined();
  });
});
