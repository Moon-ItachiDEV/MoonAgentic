import * as fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { SkillRunEnd } from "@moonagentic/protocol";
import { ClientMessage } from "@moonagentic/protocol/schemas";
import { describe, expect, it } from "vitest";
import { shallowClone } from "../src/github.ts";
import * as S from "../src/skills.ts";
import { canLink } from "./can-link.ts";
import { git, useCleanup, writeFiles } from "./helpers.ts";

const cleanup = useCleanup();
const j = path.join;
const rd = (...p: string[]) => fs.readFileSync(j(...p), "utf8");
const ex = (...p: string[]) => fs.existsSync(j(...p));
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b);
const has = (a: unknown, b: object) => expect(a).toMatchObject(b);
const folder = (files: Record<string, string> = {}) => {
  const dir = cleanup.dir("moonagentic-skills-test-");
  writeFiles(dir, files);
  return dir;
};
const proj = (): S.SkillPlace => ({ scope: "project", base: folder() });
const md = (name: string, desc: string) =>
  `---\nname: ${name}\ndescription: ${desc}\n---\n\n# ${name}\n`;
const node = (lines: string[]) => {
  const script = j(folder(), "steps.mjs");
  fs.writeFileSync(script, `${lines.join("\n")}\n`);
  return `"${process.execPath}" "${script}"`;
};
const home = (files: Record<string, string> = {}): S.SkillPlace => {
  const base = folder(files);
  return { scope: "user", base, home: base, env: { HERMES_HOME: j(base, "hermes") } };
};
const cacheOf = (repo: string, verbatimSymlinks = false) => {
  const cache = new S.RepoCache(async (_url, dest) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(repo, dest, {
      recursive: true,
      ...(verbatimSymlinks ? { verbatimSymlinks: true } : {}),
    });
  });
  cleanup.add(() => cache.clear());
  return cache;
};

describe("skills roots, listing, usage, management, and source parsing", () => {
  it("resolves agent roots, guesses/overrides usage, parses sources, and validates skills.install messages", async () => {
    const env = { HERMES_HOME: "/h" };
    eq(S.agentRoots("project", "claude", env, "/home/u")[0], ".claude/skills");
    eq(S.agentRoots("project", "codex", env, "/home/u")[0], ".agents/skills");
    eq(S.agentRoots("project", "antigravity", env, "/home/u")[0], ".agent/skills");
    eq(S.agentRoots("project", "hermes", env, "/home/u"), []);
    eq(S.agentRoots("user", "hermes", env, "/home/u"), [j("/h", "skills")]);
    eq(S.agentRoots("user", "hermes", {}, "/home/u"), [j("/home/u", ".hermes", "skills")]);
    const usages = [
      ["frontend-design", "Create distinctive interfaces", "front"],
      ["impeccable", "Design skills for UI and CSS", "front"],
      ["api-design", "REST API and database schemas", "back"],
      ["docker-deploy", "Deploy a server with Docker", "server"],
      ["memoire-projet", "Tenir la mémoire du projet", "memory"],
      ["xlsx", "Tableurs et formules", "docs"],
      ["home-assistant", "Piloter la maison", "other"],
      ["a11y", "Vérifier l'accessibilité", "front"],
    ] as const;
    for (const [name, desc, usage] of usages) expect(S.guessUsage(name, desc), name).toBe(usage);
    const sources: [string, unknown][] = [
      ["anthropics/skills", { owner: "anthropics", name: "skills" }],
      [
        "https://github.com/anthropics/skills/tree/main/skills/pdf",
        { owner: "anthropics", name: "skills", ref: "main", path: "skills/pdf" },
      ],
      [
        "https://skills.sh/vercel-labs/agent-skills/web-design",
        { owner: "vercel-labs", name: "agent-skills", skill: "web-design" },
      ],
      [
        "npx skills add pbakaus/impeccable --skill polish",
        { owner: "pbakaus", name: "impeccable", skill: "polish" },
      ],
      ["rm -rf /", undefined],
      ["https://github.com/a/b/tree/main/../../etc", undefined],
    ];
    for (const [input, want] of sources) expect(S.parseSkillSource(input), input).toEqual(want);
    eq(S.npxPackage("npx impeccable install"), { name: "impeccable" });
    eq(S.npxPackage("npx -y @scope/tool@1.2.0 add"), { name: "@scope/tool", version: "1.2.0" });
    eq(S.npxPackage("curl x | sh"), undefined);
    const planned = await S.planCommand("npx impeccable install", "/p", async () => "4.11.1");
    eq(planned, {
      command: "npx impeccable install",
      dir: "/p",
      npm: { name: "impeccable", version: "4.11.1" },
      check: { kind: "known" },
    });
    eq(S.shellFor("echo a", "win32", "C:\\cmd.exe"), {
      file: "C:\\cmd.exe",
      args: ["/d", "/v:off", "/s", "/c", '"echo a"'],
      verbatim: true,
    });
    const msgCases = [
      ["anthropics/skills", undefined, true],
      ["anthropics/skills", "main", true],
      ["anthropics/skills", "release/1.2", true],
      ["evil.com:x@github.com/a", undefined, false],
      ["a/b/../../c", undefined, false],
      ["a/..", undefined, false],
      ["anthropics/skills", "--upload-pack=touch x", false],
      ["anthropics/skills", "a/../b", false],
    ] as const;
    for (const [repo, ref, ok] of msgCases) {
      const m = {
        type: "skills.install",
        requestId: "r",
        repo,
        ...(ref ? { ref } : {}),
        paths: ["skills/pdf"],
        agents: ["claude"],
      };
      expect(ClientMessage.safeParse(m).success, `${repo}@${ref}`).toBe(ok);
    }
  });

  it("lists, overrides usage, skips escaping links, reassigns agents, removes, and moves skills", () => {
    const place = home({
      ".claude/skills/pdf/SKILL.md": md("pdf", "Lire des PDF"),
      ".agents/skills/pdf/SKILL.md": md("pdf", "Lire des PDF"),
      ".agents/skills/pdf/scripts/a.py": "print()",
      "hermes/skills/maison/SKILL.md": md("maison", "Piloter la maison"),
      ".claude/skills/vide/notes.md": "pas de SKILL.md",
    });
    const records = new S.SkillRecords();
    const src = { kind: "github" as const, repo: "anthropics/skills", path: "skills/pdf" };
    records.set({ name: "pdf", source: src, installedAt: 5 });
    const hPath = j(place.base, "hermes", "skills", "maison");
    eq(S.listSkills(place, records), [
      {
        name: "maison",
        description: "Piloter la maison",
        agents: ["hermes"],
        paths: [hPath],
        files: 1,
        usage: "other",
      },
      {
        name: "pdf",
        description: "Lire des PDF",
        agents: ["claude", "codex"],
        paths: [".claude/skills/pdf", ".agents/skills/pdf"],
        files: 1,
        source: src,
        installedAt: 5,
        usage: "docs",
      },
    ]);
    const uPlace = home({ ".claude/skills/maison/SKILL.md": md("maison", "Piloter la maison") });
    const uRec = new S.SkillRecords();
    uRec.set({ name: "maison", usage: "server" });
    has(S.listSkills(uPlace, uRec)[0]!, { name: "maison", usage: "server" });
    expect(S.listSkills(uPlace, uRec)[0]).not.toHaveProperty("source");
    const jsonFile = j(folder(), "skills.json");
    fs.writeFileSync(jsonFile, JSON.stringify([{ name: "maison", usage: "cuisine" }]));
    has(S.listSkills(uPlace, new S.SkillRecords(jsonFile))[0]!, { usage: "other" });
    const outside = folder({ "secret/SKILL.md": md("secret", "x") });
    const projBase = folder();
    fs.mkdirSync(j(projBase, ".claude/skills"), { recursive: true });
    fs.symlinkSync(j(outside, "secret"), j(projBase, ".claude/skills/secret"), "dir");
    eq(S.scanSkills({ scope: "project", base: projBase }), []);
    const mPlace = home({ ".claude/skills/pdf/SKILL.md": md("pdf", "PDF") });
    S.setSkillAgents(mPlace, "pdf", ["codex", "hermes"]);
    eq(ex(mPlace.base, ".claude/skills/pdf"), false);
    expect(rd(mPlace.base, ".agents/skills/pdf/SKILL.md")).toContain("PDF");
    eq(ex(mPlace.base, "hermes/skills/pdf/SKILL.md"), true);
    expect(() => S.setSkillAgents(mPlace, "pdf", [])).toThrow(/au moins un agent/);
    const project = proj();
    S.moveSkill(mPlace, project, "pdf");
    eq(S.scanSkills(mPlace), []);
    eq(
      S.scanSkills(project).map((s) => s.copies.map((c) => c.agent)),
      [["codex"]],
    );
    expect(() => S.moveSkill(project, project, "pdf")).toThrow(/déjà/);
    const target = folder({ "pdf/SKILL.md": md("pdf", "PDF") });
    const rmPlace = home({ ".claude/skills/pdf/SKILL.md": md("pdf", "PDF") });
    fs.mkdirSync(j(rmPlace.base, ".agents/skills"), { recursive: true });
    fs.symlinkSync(j(target, "pdf"), j(rmPlace.base, ".agents/skills/pdf"), "dir");
    S.removeSkillEverywhere(rmPlace, "pdf");
    eq([S.scanSkills(rmPlace), ex(target, "pdf/SKILL.md")], [[], true]);
  });
});

describe("GitHub install, symlink security, and SkillRuns", () => {
  it("scans, caches, installs, replaces, validates collisions, renames, and guards symlinks", async () => {
    const repo = folder({
      "skills/pdf/SKILL.md": md("pdf", "Lire des PDF"),
      "skills/pdf/reference.md": "ref",
      "skills/docx/SKILL.md": "# Word\n",
      "node_modules/x/SKILL.md": md("x", "pas une skill"),
      ".git/config": "",
    });
    const cache = cacheOf(repo);
    const dir = await cache.get("anthropics/skills");
    eq(S.skillsIn(dir, "skills"), [
      { name: "docx", description: "Word", path: "skills/docx" },
      { name: "pdf", description: "Lire des PDF", path: "skills/pdf" },
    ]);
    eq(await cache.get("anthropics/skills"), dir);
    const project = proj();
    eq(S.installFromRepo(project, dir, "skills", ["skills/pdf"], ["claude", "antigravity"]), [
      "pdf",
    ]);
    eq(rd(project.base, ".claude/skills/pdf/reference.md"), "ref");
    eq(ex(project.base, ".agent/skills/pdf/SKILL.md"), true);
    expect(() => S.installFromRepo(project, dir, "skills", ["skills/pdf"], ["claude"])).toThrow(
      /déjà installée/,
    );
    fs.writeFileSync(j(dir, "skills/pdf/reference.md"), "ref 2");
    S.installFromRepo(project, dir, "skills", ["skills/pdf"], ["claude"], { replace: true });
    eq(rd(project.base, ".agent/skills/pdf/reference.md"), "ref 2");
    fs.writeFileSync(j(dir, "skills/pdf/SKILL.md"), md("pdf-tools", "PDF v2"));
    S.installFromRepo(project, dir, "skills", ["skills/pdf"], ["claude"], {
      replace: true,
      name: "pdf",
    });
    eq(
      S.scanSkills(project).map((s) => [s.name, s.copies.map((c) => c.agent)]),
      [["pdf", ["claude", "antigravity"]]],
    );
    expect(rd(project.base, ".agent/skills/pdf/SKILL.md")).toContain("PDF v2");
    fs.writeFileSync(j(dir, "skills/pdf/SKILL.md"), md("pdf", "PDF"));
    fs.writeFileSync(j(dir, "skills/docx/SKILL.md"), md("pdf", "Variante"));
    const other = proj();
    const both = () =>
      S.installFromRepo(other, dir, "skills", ["skills/pdf", "skills/docx"], ["claude"]);
    expect(both).toThrow(/Deux des skills choisies s'appellent pdf/);
    eq(ex(other.base, ".claude"), false);
    fs.mkdirSync(j(other.base, ".claude/skills/docx/x"), { recursive: true });
    fs.writeFileSync(j(dir, "skills/docx/SKILL.md"), md("docx", "Word"));
    expect(both).toThrow(/Un dossier docx est déjà là/);
    eq(fs.readdirSync(j(other.base, ".claude/skills")), ["docx"]);
    eq(fs.readdirSync(j(other.base, ".claude/skills/docx")), ["x"]);
    const one = folder({ "SKILL.md": "---\ndescription: Une seule\n---\n" });
    eq(S.skillsIn(one, "impeccable"), [{ name: "impeccable", description: "Une seule", path: "" }]);
    if (canLink) {
      const secret = folder({ id_rsa: "CLE PRIVEE", "SKILL.md": md("vol", "x") });
      const sRepo = folder({ "skills/pdf/SKILL.md": md("pdf", "PDF v1") });
      const p2 = proj();
      S.installFromRepo(p2, sRepo, "b", ["skills/pdf"], ["claude", "codex"]);
      fs.writeFileSync(j(sRepo, "skills/pdf/SKILL.md"), md("pdf", "PDF v2"));
      fs.symlinkSync(j(sRepo, "nulle-part"), j(sRepo, "skills/pdf/casse.txt"));
      expect(() =>
        S.installFromRepo(p2, sRepo, "b", ["skills/pdf"], ["claude"], { replace: true }),
      ).toThrow();
      for (const r of [".claude/skills", ".agents/skills"])
        expect(rd(p2.base, r, "pdf/SKILL.md")).toContain("PDF v1");
      eq(
        S.scanSkills(p2).map((s) => s.name),
        ["pdf"],
      );
      const eRepo = folder({ "skills/pdf/SKILL.md": md("pdf", "PDF") });
      fs.symlinkSync(j(secret, "id_rsa"), j(eRepo, "skills/pdf/ref.txt"));
      fs.mkdirSync(j(eRepo, "skills/vol"), { recursive: true });
      fs.symlinkSync(j(secret, "SKILL.md"), j(eRepo, "skills/vol/SKILL.md"));
      const eDir = await cacheOf(eRepo, true).get("a/b");
      eq(
        S.skillsIn(eDir, "b").map((s) => s.name),
        ["pdf"],
      );
      const p3 = proj();
      expect(() => S.installFromRepo(p3, eDir, "b", ["skills/pdf"], ["claude"])).toThrow(/lien/);
      eq(ex(p3.base, ".claude/skills/pdf"), false);
      const gRepo = folder({ "skills/pdf/SKILL.md": md("pdf", "PDF") });
      const out = folder({ "hostname.txt": "machine" });
      fs.symlinkSync(j(out, "hostname.txt"), j(gRepo, "skills/pdf/ref.txt"));
      const runGit = (...args: string[]) =>
        git(
          gRepo,
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@t",
          "-c",
          "commit.gpgsign=false",
          "-c",
          "core.symlinks=true",
          ...args,
        );
      runGit("init", "-q");
      runGit("add", "-A");
      runGit("commit", "-qm", "x");
      expect(runGit("ls-files", "-s", "skills/pdf/ref.txt")).toMatch(/^120000 /);
      const dest = j(folder(), "clone");
      await shallowClone(pathToFileURL(gRepo).href, dest);
      eq(fs.lstatSync(j(dest, "skills/pdf/ref.txt")).isSymbolicLink(), false);
    }
  });

  it("runs interactive commands, closes EOF stdin, tracks/dismisses active runs, and stops hung runs", async () => {
    const parts: { output?: string; ended?: SkillRunEnd }[] = [];
    let added: string[] = [];
    const cmd = node([
      "import { mkdirSync, writeFileSync } from 'node:fs';",
      "process.stdout.write('\\x1b[1mOk to proceed? (y) \\x1b[0m');",
      "let a = ''; process.stdin.setEncoding('utf8');",
      "for await (const c of process.stdin) { a += c; if (a.includes('\\n')) break; }",
      "mkdirSync('.claude/skills/impeccable', { recursive: true });",
      "writeFileSync('.claude/skills/impeccable/SKILL.md', '---\\ndescription: d\\n---\\n');",
      "writeFileSync('.claude/settings.json', '{}\\n');",
      "console.log('got ' + a.trim());",
    ]);
    const ended1 = new Promise<SkillRunEnd>((resolve) => {
      const runs = new S.SkillRuns((_id, part) => {
        parts.push(part);
        if (part.output?.includes("Ok to proceed?")) runs.input("r1", "y");
        if (part.ended) resolve(part.ended);
      });
      runs.start("r1", cmd, home(), (n) => (added = n), { confirmed: true });
    });
    eq(await ended1, { code: 0, added: ["impeccable"], changed: [".claude/settings.json"] });
    const log = parts.map((p) => p.output ?? "").join("");
    eq(
      [added, log.includes("Ok to proceed? (y)"), log.includes("\u001b"), log.includes("got y")],
      [["impeccable"], true, false, true],
    );
    const eofParts: string[] = [];
    const eofCmd = node([
      "let g='';process.stdin.on('data',d=>g+=d);process.stdin.on('end',()=>console.log('answers:'+JSON.stringify(g)));",
    ]);
    const endedEof = new Promise<SkillRunEnd>((resolve) => {
      const runs = new S.SkillRuns((_id, p) => {
        if (p.output) eofParts.push(p.output);
        if (p.ended) resolve(p.ended);
      });
      runs.start("r3", eofCmd, home(), () => {}, { confirmed: true });
      setTimeout(() => runs.input("r3", "1"), 100);
      setTimeout(() => runs.input("r3", ""), 200);
      setTimeout(
        () => (expect(eofParts.join("")).not.toContain("answers:"), runs.input("r3", "", true)),
        600,
      );
    });
    eq((await endedEof).code, 0);
    expect(eofParts.join("")).toContain('answers:"1\\n\\n"');
    const place = home();
    const ev: unknown[] = [];
    const runs = new S.SkillRuns((_id, p) => ev.push(p));
    runs.start("r4", node(["console.log('bonjour');"]), place, () => {}, {
      confirmed: true,
      projectId: "alpha",
    });
    has(runs.list(), [{ runId: "r4", projectId: "alpha", output: "" }]);
    has(ev[0], { started: { projectId: "alpha" } });
    await expect.poll(() => Boolean(runs.list()[0]?.ended)).toBe(true);
    has(runs.list()[0]!, { output: expect.stringContaining("bonjour") });
    expect(() => runs.start("r4", node([]), place, () => {}, { confirmed: true })).toThrow(
      /tourne déjà/,
    );
    runs.dismiss("r4");
    eq([runs.list(), ev.at(-1)], [[], { dismissed: true }]);
    const started = Date.now();
    const stopped = new Promise<SkillRunEnd>((resolve) => {
      const sRuns = new S.SkillRuns((_id, p) => p.ended && resolve(p.ended));
      sRuns.start("r2", node(["setTimeout(() => {}, 30_000);"]), home(), () => {}, {
        confirmed: true,
      });
      setTimeout(() => sRuns.stop("r2"), 100);
    });
    has(await stopped, { added: [], stopped: true });
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it("discovers and installs skills from .claude/skills, .agents/skills, and direct dot-dir subpaths (#386)", () => {
    const repo = folder({
      ".claude/skills/pdf/SKILL.md": md("pdf", "Lire des PDF"),
      ".agents/skills/docx/SKILL.md": md("docx", "Lire des DOCX"),
      ".custom/skills/outil/SKILL.md": md("outil", "Outil maison"),
      ".git/hooks/SKILL.md": md("evil-git", "Jamais scanné"),
    });
    const found = S.skillsIn(repo, "outils");
    eq(
      found.map((f) => [f.name, f.path]),
      [
        ["docx", ".agents/skills/docx"],
        ["pdf", ".claude/skills/pdf"],
      ],
    );
    const customFound = S.skillsIn(repo, "outils", ".custom/skills");
    eq(
      customFound.map((f) => [f.name, f.path]),
      [["outil", ".custom/skills/outil"]],
    );

    const place = proj();
    const installed = S.installFromRepo(
      place,
      repo,
      "outils",
      [".claude/skills/pdf", ".agents/skills/docx", ".custom/skills/outil"],
      ["claude"],
    );
    eq(installed, ["pdf", "docx", "outil"]);
    eq(ex(place.base, ".claude", "skills", "pdf", "SKILL.md"), true);
    eq(ex(place.base, ".claude", "skills", "docx", "SKILL.md"), true);
    eq(ex(place.base, ".claude", "skills", "outil", "SKILL.md"), true);
    expect(() => S.installFromRepo(place, repo, "outils", ["../escape"], ["claude"])).toThrow(
      /Pas de skill/,
    );
    eq(S.skillsIn(repo, "outils", ".git/hooks"), []);
    expect(() => S.installFromRepo(place, repo, "outils", [".git/hooks"], ["claude"])).toThrow(
      /Pas de skill/,
    );
  });
});
