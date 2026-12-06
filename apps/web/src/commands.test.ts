import type { Skill } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as C from "./commands.ts";
import { makeAgent } from "./test-helpers.ts";

const agent = makeAgent({
  id: "claude",
  name: "Claude Code",
  short: "CC",
  commands: [{ name: "compact", description: "ancienne liste" }],
});
const cmdsOf = (
  agentCommands?: { name: string; description: string; hint?: string }[],
  projectCommands: { name: string; description: string; template: string }[] = [],
  skills?: Skill[],
) => C.composerCommands({ agent, agentCommands, projectCommands, ...(skills ? { skills } : {}) });

describe("composer commands, triggers, mentions, and skills", () => {
  it("prioritizes app > project > agent commands, matches prefixes first, and resolves submissions", () => {
    const cmds = cmdsOf(
      [
        { name: "init", description: "Crée CLAUDE.md" },
        { name: "log", description: "Le journal de l'agent" },
        { name: "explique", description: "Explique", hint: "fichier" },
        { name: "deploy", description: "Celle de l'agent" },
      ],
      [{ name: "deploy", description: "Déploie", template: "Déploie $ARGUMENTS" }],
    );
    const by = (name: string) => cmds.find((c) => c.name === name);
    expect(by("log")).toMatchObject({ source: "app", hides: ["Claude Code"] });
    expect(by("deploy")).toMatchObject({
      source: "project",
      hides: ["Claude Code"],
      hint: "arguments",
    });
    expect(by("init")).toMatchObject({ source: "agent" });
    expect(by("init")?.hides).toBeUndefined();
    expect(by("compact")).toBeUndefined();
    expect(cmds.filter((c) => c.name === "deploy")).toHaveLength(1);
    expect(by("explique")).toMatchObject({ by: "Claude Code", hint: "fichier" });

    const own = cmdsOf(undefined);
    expect(own.filter((c) => c.source === "app").map((c) => c.name)).toEqual([
      "revue",
      "lock",
      "log",
    ]);
    expect(C.resolveSubmission("/lock", own)).toEqual({ kind: "action", action: "lock", rest: "" });
    expect(own.some((c) => c.name === "compact")).toBe(true);
    for (const gone of ["plan", "goal", "modeles", "epingler", "chercher", "reglages", "test"]) {
      expect(own.some((c) => c.name === gone)).toBe(false);
    }

    const withPlan = cmdsOf([{ name: "plan", description: "Le mode plan de l'agent" }]);
    expect(withPlan.find((c) => c.name === "plan")).toMatchObject({ source: "agent" });
    expect(C.resolveSubmission("/plan", withPlan)).toEqual({ kind: "send", text: "/plan" });
    expect(C.resolveSubmission("/plan", cmdsOf([]))).toEqual({ kind: "send", text: "/plan" });

    expect(C.matchCommands(cmds, "lo").map((c) => c.name)).toEqual(["lock", "log", "deploy"]);
    expect(C.matchCommands(cmds, "pl").map((c) => c.name)).toEqual(["deploy", "explique"]);

    const subs: [string, unknown][] = [
      ["/revue 12", { kind: "action", action: "review", rest: "12" }],
      ["/deploy main", { kind: "send", text: "Déploie main" }],
      ["/init", { kind: "send", text: "/init" }],
      ["/inconnue x", { kind: "send", text: "/inconnue x" }],
    ];
    for (const [input, exp] of subs) expect(C.resolveSubmission(input, cmds)).toEqual(exp);
    expect(C.fillTemplate("Relis.", "src/app.ts")).toBe("Relis.\n\nsrc/app.ts");
  });

  it("handles triggers, replacements, mentions, tokenization, and / skills", () => {
    const triggers: [string, number, unknown][] = [
      ["/pl", 3, { kind: "/", query: "pl", start: 0, end: 3 }],
      ["lis /pl", 7, { kind: "/", query: "pl", start: 4, end: 7 }],
      ["donne ton avis sur le projet /", 30, { kind: "/", query: "", start: 29, end: 30 }],
      ["ligne\n/re", 9, { kind: "/", query: "re", start: 6, end: 9 }],
      ["et/ou", 3, null],
      ["lis @src/a", 10, { kind: "@", query: "src/a", start: 4, end: 10 }],
      ["fais $rev puis", 9, { kind: "$", query: "rev", start: 5, end: 9 }],
      ["fais $revue puis", 9, { kind: "$", query: "rev", start: 5, end: 11 }],
      ["a@b", 3, null],
      ["/usr/bin", 8, null],
    ];
    for (const [text, caret, exp] of triggers) expect(C.triggerAt(text, caret)).toEqual(exp);

    const mid = "donne ton avis /re puis corrige";
    const t = C.triggerAt(mid, 18)!;
    expect(
      C.replaceTrigger("lis @ap puis", C.triggerAt("lis @ap puis", 7)!, "@src/app.ts"),
    ).toEqual({
      text: "lis @src/app.ts puis",
      caret: 16,
    });
    expect(C.atMessageStart(mid, t)).toBe(false);
    expect(C.atMessageStart("  /re", C.triggerAt("  /re", 5)!)).toBe(true);
    expect(C.replaceTrigger(mid, t, "/review")).toEqual({
      text: "donne ton avis /review puis corrige",
      caret: 23,
    });
    expect(C.removeTrigger(mid, t)).toEqual({ text: "donne ton avis puis corrige", caret: 15 });
    expect(C.removeTrigger("corrige ça /eq", C.triggerAt("corrige ça /eq", 14)!)).toEqual({
      text: "corrige ça ",
      caret: 11,
    });

    expect(C.messageTokens("Lis @src/app.ts, avec $revue. Coût : $5")).toEqual([
      { text: "Lis " },
      { text: "@src/app.ts", kind: "file" },
      { text: ", avec " },
      { text: "$revue", kind: "skill" },
      { text: ". Coût : $5" },
    ]);
    expect(C.mention("src/app.ts")).toBe("@src/app.ts");
    expect(C.mention("docs/mes notes.md")).toBe('@"docs/mes notes.md"');
    expect(C.messageTokens('Lis @"docs/mes notes.md". Merci')).toEqual([
      { text: "Lis " },
      { text: '@"docs/mes notes.md"', kind: "file" },
      { text: ". Merci" },
    ]);

    const skills: Skill[] = [
      { name: "revue-ui", description: "Relit l'interface", scope: "project", path: "a" },
      { name: "fond", description: "Contexte", scope: "user", path: "b", userInvocable: false },
      { name: "manuel", description: "Déploie", scope: "user", path: "c", modelInvocable: false },
      { name: "docs:pdf", description: "PDF", scope: "user", path: "d", plugin: "docs" },
      { name: "compact", description: "même nom", scope: "user", path: "e" },
      { name: "review", description: "Ma revue", scope: "project", path: "f" },
    ];
    const all = cmdsOf([{ name: "compact", description: "Résume" }], [], skills);
    const of = (name: string) => all.find((c) => c.name === name);
    expect(of("revue-ui")).toMatchObject({ source: "skill", by: "Skill", skill: "revue-ui" });
    expect(of("docs:pdf")).toMatchObject({ by: "Skill · docs", skill: "docs:pdf" });
    expect(of("manuel")?.skill).toBe("manuel");
    expect(of("fond")).toBeUndefined();
    expect(of("compact")?.hides).toBeUndefined();
    expect(C.userSkills(skills).map((s) => s.name)).not.toContain("fond");
    expect(of("compact")).toMatchObject({ source: "agent" });
    expect(of("review")).toMatchObject({ source: "skill" });
    expect(C.resolveSubmission("/revue-ui la page Réglages", all)).toEqual({
      kind: "send",
      text: "$revue-ui la page Réglages",
    });
    expect(C.resolveSubmission("/docs:pdf", all)).toEqual({ kind: "send", text: "$docs:pdf" });
    expect(C.matchCommands(all, "pd").map((c) => c.name)).toEqual(["docs:pdf"]);
  });
});
