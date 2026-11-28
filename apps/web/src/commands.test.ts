import type { AgentInfo, Skill } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import {
  atMessageStart,
  composerCommands,
  fillTemplate,
  matchCommands,
  mention,
  messageTokens,
  planModes,
  removeTrigger,
  replaceTrigger,
  resolveSubmission,
  triggerAt,
  userSkills,
} from "./commands.ts";

const agent: AgentInfo = {
  id: "claude",
  name: "Claude Code",
  short: "CC",
  available: true,
  settings: [
    {
      id: "mode",
      kind: "mode",
      current: "default",
      choices: [
        { id: "default", name: "Par défaut" },
        { id: "plan", name: "Plan Mode" },
      ],
    },
  ],
  commands: [{ name: "compact", description: "ancienne liste" }],
};

const list = (inThread = true) =>
  composerCommands({
    agent,
    agentCommands: [
      { name: "init", description: "Crée CLAUDE.md" },
      { name: "plan", description: "Le plan de l'agent" },
      { name: "explique", description: "Explique", hint: "fichier" },
      { name: "deploy", description: "Celle de l'agent" },
    ],
    projectCommands: [{ name: "deploy", description: "Déploie", template: "Déploie $ARGUMENTS" }],
    inThread,
  });

describe("composer commands", () => {
  it("lets MoonAgentic's actions win, then the project's, then the agent's, then ready-made ones", () => {
    const commands = list();
    const byName = (name: string) => commands.find((c) => c.name === name);
    expect(byName("plan")).toMatchObject({ source: "app", hides: ["Claude Code"] });
    expect(byName("deploy")).toMatchObject({ source: "project", hides: ["Claude Code"] });
    expect(byName("init")).toMatchObject({ source: "agent", hides: ["MoonAgentic"] });
    expect(byName("review")).toMatchObject({ source: "template" });
    expect(byName("explique")).toMatchObject({ by: "Claude Code", hint: "fichier" });
    // The thread's own list replaces the one remembered for the agent.
    expect(byName("compact")).toBeUndefined();
    expect(commands.filter((c) => c.name === "deploy")).toHaveLength(1);
  });

  it("offers thread actions only in a thread, and plan only to agents that have it", () => {
    expect(list(false).some((c) => c.name === "epingler")).toBe(false);
    expect(list(true).some((c) => c.name === "epingler")).toBe(true);
    const noPlan = composerCommands({
      agent: { ...agent, settings: [] },
      agentCommands: undefined,
      projectCommands: [],
      inThread: false,
    });
    expect(noPlan.some((c) => c.name === "plan")).toBe(false);
    // /lock locks the project, from its page as from one of its threads.
    expect(resolveSubmission("/lock", noPlan)).toEqual({
      kind: "action",
      action: "lock",
      rest: "",
    });
    expect(noPlan.some((c) => c.name === "compact")).toBe(true);
    expect(planModes(agent.settings)).toMatchObject({ plan: "plan", normal: "default" });
    const perModel = composerCommands({
      agent: {
        ...agent,
        settings: [],
        modelSettings: { "with-plan": agent.settings!, "no-plan": [] },
      },
      model: "with-plan",
      agentCommands: undefined,
      projectCommands: [],
      inThread: false,
    });
    expect(perModel.some((c) => c.name === "plan")).toBe(true);
  });

  it("matches the start of a name before its middle", () => {
    expect(matchCommands(list(), "ex").map((c) => c.name)).toEqual([
      "exporter",
      "explique",
      "connexions",
    ]);
    expect(matchCommands(list(), "pin").map((c) => c.name)).toEqual(["epingler"]);
  });

  it("turns what is sent into an action, a ready-made message, or the text as typed", () => {
    const commands = list();
    expect(resolveSubmission("/plan corrige le bug", commands)).toEqual({
      kind: "action",
      action: "plan",
      rest: "corrige le bug",
    });
    expect(resolveSubmission("/deploy main", commands)).toEqual({
      kind: "send",
      text: "Déploie main",
    });
    expect(resolveSubmission("/test", commands).kind).toBe("send");
    expect(resolveSubmission("/init", commands)).toEqual({ kind: "send", text: "/init" });
    expect(resolveSubmission("/inconnue x", commands)).toEqual({
      kind: "send",
      text: "/inconnue x",
    });
    expect(fillTemplate("Relis.", "src/app.ts")).toBe("Relis.\n\nsrc/app.ts");
  });
});

describe("the word being typed", () => {
  it("finds a command, a mention or a skill at the start of any word", () => {
    expect(triggerAt("/pl", 3)).toEqual({ kind: "/", query: "pl", start: 0, end: 3 });
    expect(triggerAt("lis /pl", 7)).toEqual({ kind: "/", query: "pl", start: 4, end: 7 });
    expect(triggerAt("donne ton avis sur le projet /", 30)).toEqual({
      kind: "/",
      query: "",
      start: 29,
      end: 30,
    });
    expect(triggerAt("ligne\n/re", 9)).toMatchObject({ kind: "/", start: 6 });
    expect(triggerAt("et/ou", 3)).toBeNull();
    expect(triggerAt("lis @src/a", 10)).toEqual({ kind: "@", query: "src/a", start: 4, end: 10 });
    expect(triggerAt("fais $rev puis", 9)).toEqual({ kind: "$", query: "rev", start: 5, end: 9 });
    expect(triggerAt("fais $revue puis", 9)).toMatchObject({ query: "rev", end: 11 });
    expect(triggerAt("a@b", 3)).toBeNull();
    expect(triggerAt("/usr/bin", 8)).toBeNull();
  });

  it("puts the picked value in place of the word", () => {
    const trigger = triggerAt("lis @ap puis", 7)!;
    expect(replaceTrigger("lis @ap puis", trigger, "@src/app.ts")).toEqual({
      text: "lis @src/app.ts puis",
      caret: 16,
    });
  });

  it("puts a command picked mid-message in place, or takes its word out", () => {
    const text = "donne ton avis /re puis corrige";
    const trigger = triggerAt(text, 18)!;
    expect(atMessageStart(text, trigger)).toBe(false);
    expect(atMessageStart("  /re", triggerAt("  /re", 5)!)).toBe(true);
    expect(replaceTrigger(text, trigger, "/review")).toEqual({
      text: "donne ton avis /review puis corrige",
      caret: 23,
    });
    expect(removeTrigger(text, trigger)).toEqual({
      text: "donne ton avis puis corrige",
      caret: 15,
    });
    const end = triggerAt("corrige ça /eq", 14)!;
    expect(removeTrigger("corrige ça /eq", end)).toEqual({ text: "corrige ça ", caret: 11 });
  });

  it("marks files and skills in a sent message", () => {
    expect(messageTokens("Lis @src/app.ts, avec $revue. Coût : $5")).toEqual([
      { text: "Lis " },
      { text: "@src/app.ts", kind: "file" },
      { text: ", avec " },
      { text: "$revue", kind: "skill" },
      { text: ". Coût : $5" },
    ]);
  });

  it("writes a path with spaces between quotes, and reads it back whole", () => {
    expect(mention("src/app.ts")).toBe("@src/app.ts");
    expect(mention("docs/mes notes.md")).toBe('@"docs/mes notes.md"');
    expect(messageTokens('Lis @"docs/mes notes.md". Merci')).toEqual([
      { text: "Lis " },
      { text: '@"docs/mes notes.md"', kind: "file" },
      { text: ". Merci" },
    ]);
  });

  it("shows that a project command takes arguments", () => {
    expect(list().find((c) => c.name === "deploy")).toMatchObject({
      source: "project",
      hint: "arguments",
    });
  });
});

describe("skills in the / menu", () => {
  const skills: Skill[] = [
    { name: "revue-ui", description: "Relit l'interface", scope: "project", path: "a" },
    { name: "fond", description: "Contexte", scope: "user", path: "b", userInvocable: false },
    { name: "manuel", description: "Déploie", scope: "user", path: "c", modelInvocable: false },
    { name: "docs:pdf", description: "PDF", scope: "user", path: "d", plugin: "docs" },
    // Claude Code lists its skills as its own commands too.
    { name: "compact", description: "même nom", scope: "user", path: "e" },
    { name: "review", description: "Ma revue", scope: "project", path: "f" },
  ];
  const withSkills = () =>
    composerCommands({
      agent,
      agentCommands: [{ name: "compact", description: "Résume" }],
      projectCommands: [],
      skills,
      inThread: true,
    });

  it("lists the skills the user may call, after the agent's commands", () => {
    const all = withSkills();
    const of = (name: string) => all.find((c) => c.name === name);
    expect(of("revue-ui")).toMatchObject({ source: "skill", by: "Skill", skill: "revue-ui" });
    expect(of("docs:pdf")).toMatchObject({ by: "Skill · docs", skill: "docs:pdf" });
    expect(of("manuel")?.skill).toBe("manuel");
    // Only the agent calls it.
    expect(of("fond")).toBeUndefined();
    expect(userSkills(skills).map((s) => s.name)).not.toContain("fond");
    // The agent runs its own: the same skill, nothing said to be hidden.
    expect(of("compact")).toMatchObject({ source: "agent" });
    expect(of("compact")?.hides).toBeUndefined();
    // A skill beats a ready-made message of the same name.
    expect(of("review")).toMatchObject({ source: "skill", hides: ["MoonAgentic"] });
  });

  it("sends a skill picked as /name as a $name call", () => {
    const all = withSkills();
    expect(resolveSubmission("/revue-ui la page Réglages", all)).toEqual({
      kind: "send",
      text: "$revue-ui la page Réglages",
    });
    expect(resolveSubmission("/docs:pdf", all)).toEqual({ kind: "send", text: "$docs:pdf" });
    expect(matchCommands(all, "pd").map((c) => c.name)).toEqual(["docs:pdf"]);
  });
});
