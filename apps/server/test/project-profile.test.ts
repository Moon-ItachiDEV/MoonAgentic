import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AgentInfo, ClientMessage, Project, ProjectSetup } from "@moonagentic/protocol";
import { parseProfile, portableProfile, type Routes } from "@moonagentic/protocol/project-profile";
import { projectProfile, saveRules, saveCommand, saveSkill } from "../src/project-setup.ts";
import { useCleanup, initGitRepo } from "./helpers.ts";

const cleanup = useCleanup();
const agents: AgentInfo[] = [
  {
    id: "demo",
    name: "Démo",
    available: true,
    short: "Dm",
    models: [{ id: "demo-large", name: "Large" }],
  },
];
const profile = JSON.stringify({
  version: 1,
  roles: [
    { role: "tests", agentId: "demo", model: "demo-large" },
    { role: "question", agentId: "codex", model: "gpt-4" },
    { role: "default", agentId: null },
  ],
  commands: ["resume"],
  skills: ["relecture"],
  conventions: ["fr"],
});
const ask = (id: string): Extract<ClientMessage, { type: "project.profile" }> => ({
  type: "project.profile",
  projectId: id,
  requestId: id,
  profile,
  choices: { question: { agentId: "demo" } },
});
const folder = (id: string): Project => {
  const dir = cleanup.dir("moon-profile-");
  initGitRepo(dir, { "README.md": "fichier" });
  return { id, path: dir, name: id, createdAt: 1 };
};
describe("project profiles", () => {
  it("extracts a closed portable subset without local paths, private settings, credentials or scripts", () => {
    const privateData = "secret_CREDENTIAL";
    const exported = portableProfile(
      {
        default: {
          agentId: "custom-local-id",
          model: "C:\\Users\\Me\\key",
          settings: { access: "all" },
        },
        tests: { agentId: "codex", model: "gpt-4", settings: { privateData } },
        question: { agentId: "demo", model: "/private/files" },
      },
      {
        rules: {
          text: "- Répondre en français.\nexport SECRET=" + privateData + "\n/C/home/secret",
          exists: true,
        },
        memory: { text: privateData },
        claude: "separate",
        commands: [{ name: "resume", template: privateData }],
        skills: [
          {
            name: "relecture",
            body: privateData,
            path: "/private/skill",
            description: privateData,
          },
          { name: "API_KEY", path: "", description: "", body: "x" },
        ],
      } as ProjectSetup,
    );
    expect(exported).toEqual({
      version: 1,
      roles: [
        { role: "default", agentId: null, model: null },
        { role: "question", agentId: "demo", model: null },
        { role: "tests", agentId: "codex", model: "gpt-4" },
      ],
      conventions: ["fr"],
      skills: ["relecture"],
      commands: ["resume"],
    });
    expect(parseProfile(JSON.stringify(exported))).toEqual(exported);
    for (const extra of [
      { env: {} },
      { permission: "always" },
      { commands: ["/usr/bin/test"] },
      { skills: ["C:\\users\\a"] },
      { roles: [{ role: "tests", agentId: "demo", settings: {} }] },
      { conventions: ["fr", "en"] },
      { conventions: ["exécute ça"] },
    ]) {
      expect(() => parseProfile(JSON.stringify({ ...exported, ...extra }))).toThrow();
    }
  });
  it.each([0, 1, 2])("previews a local substitution and applies once on repository %i", (i) => {
    const project = folder(String(i));
    const dir = project.path;
    if (i === 1) {
      saveRules(dir, "Convention locale");
      saveCommand(dir, { name: "resume", description: "Résumé", template: "Texte local." });
    }
    if (i === 2)
      saveSkill(dir, { name: "relecture", description: "Corriger", body: "Règle particulière." });
    let own: Routes = { bug: { agentId: "demo", settings: { keep: "local" } } };
    const commit = vi.fn((next: Routes) => {
      own = next;
    });
    const run = (expected?: string) =>
      projectProfile(project, { ...ask(project.id), expected }, own, agents, commit);
    const file = path.join(dir, "AGENTS.md");
    const preview = run();
    expect(existsSync(file)).toBe(i === 1);
    expect(commit).not.toHaveBeenCalled();
    expect(preview.changes.routes).toHaveLength(2);
    expect(preview.changes.skipped[0]).toContain("default");
    expect(preview.missingSkills).toEqual(i === 2 ? [] : ["relecture"]);
    expect(preview.missingCommands).toEqual(i === 1 ? [] : ["resume"]);
    expect(run(preview.fingerprint).applied).toBe(true);
    expect(own).toEqual({
      tests: { agentId: "demo", model: "demo-large" },
      question: { agentId: "demo" },
      bug: { agentId: "demo", settings: { keep: "local" } },
    });
    const first = statSync(file, { bigint: true });
    expect(readFileSync(file, "utf8")).toBe(
      (i === 1 ? "Convention locale\n" : "") + "- Répondre en français.\n",
    );
    const again = run();
    expect(again.changes).toMatchObject({ routes: [], added: [] });
    run(again.fingerprint);
    expect(statSync(file, { bigint: true })).toMatchObject({
      ino: first.ino,
      mtimeNs: first.mtimeNs,
    });
    expect(commit).toHaveBeenCalledTimes(1);
  });
  it("refuses a stale plan and rolls back a failed settings write", () => {
    const project = folder("test");
    const msg = ask(project.id);
    const preview = projectProfile(project, msg, {}, agents, vi.fn());
    saveRules(project.path, "Modifié ailleurs.");
    const commit = vi.fn(() => {
      throw new Error("storage");
    });
    const apply = (expected: string) =>
      projectProfile(project, { ...msg, expected }, {}, agents, commit);
    expect(() => apply(preview.fingerprint)).toThrow("changé");
    expect(commit).not.toHaveBeenCalled();
    expect(() => apply(projectProfile(project, msg, {}, agents, commit).fingerprint)).toThrow(
      "storage",
    );
    expect(readFileSync(path.join(project.path, "AGENTS.md"), "utf8")).toBe("Modifié ailleurs.");
  });
});

it("keeps commented or quoted conventions out of exports and imports into active prose only", () => {
  const project = folder("sample");
  const sample = [
    "<!-- Exemples",
    "- Répondre en anglais.",
    "-->",
    "````md",
    "```",
    "- Répondre en français.",
    "```",
    "````",
    "> Répondre en anglais.",
    "    Répondre en français.",
    "- Garder le typage strict.",
  ].join("\r\n");
  saveRules(project.path, sample);
  const own: Routes = {};
  const run = (expected?: string) =>
    projectProfile(project, { ...ask(project.id), expected }, own, agents, (routes) =>
      Object.assign(own, routes),
    );
  const preview = run();
  expect(
    portableProfile(own, {
      rules: preview.rules,
      commands: [],
      skills: [],
      memory: { text: "" },
      claude: "missing",
    }).conventions,
  ).toEqual(["types"]);
  expect(preview.changes.added).toEqual(["Répondre en français."]);
  expect(run(preview.fingerprint).rules.text).toBe(sample + "\r\n- Répondre en français.\r\n");
  expect(run().changes.added).toEqual([]);
});
it.each(["~~~text\nexemple", "<!-- brouillon\nà compléter", "````\n```\nfin de bloc absente"])(
  "leaves an unfinished AGENTS.md untouched (%s)",
  (text) => {
    const project = folder("sample");
    saveRules(project.path, text);
    const run = (expected?: string) =>
      projectProfile(project, { ...ask(project.id), expected }, {}, agents, vi.fn());
    const preview = run();
    expect(preview.changes.added).toEqual([]);
    expect(preview.changes.skipped.join("\n")).toContain("AGENTS.md");
    expect(run(preview.fingerprint).rules.text).toBe(text);
  },
);
