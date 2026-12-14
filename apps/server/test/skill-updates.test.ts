import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { InstalledSkill, ServerMessage } from "@moonagentic/protocol";
import { replaySkill } from "@moonagentic/protocol/skill-contract";
import { compareSkill, installFromRepo } from "../src/skills.ts";
import { describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { remoteCommit } from "../src/github.ts";
import { Hub } from "../src/hub.ts";
import { checkUpdate, revisionOf, sameFiles, type SkillRecord } from "../src/skills.ts";
import { Store } from "../src/store.ts";
import { git, gitIdentity, TestClient, useCleanup, writeFiles } from "./helpers.ts";

const cleanup = useCleanup();
const folder = () => cleanup.dir("moonagentic-updates-");
const skillMd = (name: string, text: string) =>
  `---\nname: ${name}\ndescription: ${text}\n---\n# ${name}\n${text}\n`;

function repo(files: Record<string, string>) {
  const dir = folder();
  git(dir, "init", "-q", "-b", "main");
  gitIdentity(dir);
  const write = (more: Record<string, string>) => {
    writeFiles(dir, more);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "x");
    return git(dir, "rev-parse", "HEAD");
  };
  return { dir, write, first: write(files) };
}

describe("skill commit tracking and update checks", () => {
  it("reads remote refs/tags, tracks per-folder tree hashes, and backfills legacy installs", async () => {
    const r = repo({
      "skills/pdf/SKILL.md": skillMd("pdf", "v1"),
      "skills/pdf/ref.md": "r",
      "README.md": "a",
    });
    git(r.dir, "tag", "-a", "v1", "-m", "v1");
    const before = await revisionOf(r.dir, "skills/pdf");
    const second = r.write({ "README.md": "b" });
    const after = await revisionOf(r.dir, "skills/pdf");
    expect(after?.commit).not.toBe(before?.commit);
    expect(after?.tree).toBe(before?.tree);
    expect((await revisionOf(r.dir, ""))?.tree).toMatch(/^[0-9a-f]{40}/);
    expect(await revisionOf(folder(), "x")).toBeUndefined();

    const url = pathToFileURL(r.dir).href;
    expect(await remoteCommit(url)).toBe(second);
    expect(await remoteCommit(url, "main")).toBe(second);
    expect(await remoteCommit(url, "v1")).toBe(r.first);
    expect(await remoteCommit(url, "absente")).toBeUndefined();

    const installed = path.join(folder(), "pdf");
    cpSync(path.join(r.dir, "skills/pdf"), installed, { recursive: true });
    const record: SkillRecord = {
      name: "pdf",
      source: { kind: "github", repo: "a/b", path: "skills/pdf" },
      installedAt: 1,
    };
    const from = {
      remoteCommit: async () => git(r.dir, "rev-parse", "HEAD"),
      freshClone: async () => r.dir,
    };
    const same = await checkUpdate(record, from, installed, 5);
    expect(same.latest).toEqual({ commit: second, changed: false, checkedAt: 5 });
    expect(same.source).toMatchObject({ commit: second, tree: expect.any(String) });
    writeFileSync(path.join(installed, "ref.md"), "changé ici");
    expect(sameFiles(installed, path.join(r.dir, "skills/pdf"))).toBe(false);
    expect((await checkUpdate(record, from, installed, 6)).latest?.changed).toBe(true);
  });

  it("installs, checks updates per skill folder, updates, and ignores concurrently removed skills", async () => {
    const r = repo({
      "skills/pdf/SKILL.md": skillMd("pdf", "v1"),
      "skills/docx/SKILL.md": skillMd("docx", "Word"),
    });
    const dir = folder();
    mkdirSync(path.join(dir, ".home"));
    const store = new Store(":memory:");
    let clones = 0;
    let meanwhile: (() => Promise<unknown>) | undefined;
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
      skillsEnv: {},
      cloneSkills: async (_url, dest) => {
        clones += 1;
        mkdirSync(path.dirname(dest), { recursive: true });
        execFileSync("git", ["clone", "-q", "--", r.dir, dest]);
      },
      skillsRemoteCommit: async () => {
        await meanwhile?.();
        return git(r.dir, "rev-parse", "HEAD");
      },
    });
    cleanup.first(async () => {
      await hub.close();
      store.close();
    });
    const client = new TestClient();
    hub.connect(client);
    const ask = async (message: Record<string, unknown>): Promise<InstalledSkill[]> => {
      const requestId = `r${client.messages.length}-${Math.random()}`;
      await hub.handle(client, { ...message, requestId } as never);
      const reply = client.messages.find(
        (m) => "requestId" in m && m.requestId === requestId,
      ) as ServerMessage;
      if (reply.type !== "skills") throw new Error(JSON.stringify(reply));
      return reply.skills;
    };
    const pdf = (skills: InstalledSkill[]) => skills.find((s) => s.name === "pdf");

    const installed = await ask({
      type: "skills.install",
      repo: "a/b",
      paths: ["skills/pdf", "skills/docx"],
      agents: ["claude"],
    });
    expect(pdf(installed)?.source).toMatchObject({
      kind: "github",
      commit: r.first,
      tree: expect.stringMatching(/^[0-9a-f]{40}/),
    });

    clones = 0;
    expect(pdf(await ask({ type: "skills.checkUpdates" }))?.latest).toMatchObject({
      commit: r.first,
      changed: false,
    });
    expect(clones).toBe(0);

    const docx = r.write({ "skills/docx/SKILL.md": skillMd("docx", "Word v2") });
    let after = await ask({ type: "skills.checkUpdates" });
    expect(pdf(after)?.latest).toMatchObject({ commit: docx, changed: false });
    expect(after.find((s) => s.name === "docx")?.latest?.changed).toBe(true);
    expect(clones).toBe(1);

    const v2 = r.write({ "skills/pdf/SKILL.md": skillMd("pdf", "v2") });
    after = await ask({ type: "skills.checkUpdates", name: "pdf" });
    expect(pdf(after)?.latest).toMatchObject({ commit: v2, changed: true });

    const preview = async () => {
      const requestId = "preview" + client.messages.length;
      await hub.handle(client, { type: "skills.previewUpdate", name: "pdf", requestId });
      const answer = client.messages.find((m) => "requestId" in m && m.requestId === requestId);
      if (answer?.type !== "skillComparison") throw new Error(JSON.stringify(answer));
      return answer;
    };
    const original = await preview();
    expect(original.commit).toBe(v2);
    expect(pdf(await ask({ type: "skills.list" }))?.description).toBe("v1");
    const v2b = r.write({ "skills/pdf/help.md": "un autre fichier" });
    await expect(
      ask({ type: "skills.update", name: "pdf", expected: original.fingerprint }),
    ).rejects.toThrow("modifiée");
    expect(pdf(await ask({ type: "skills.list" }))?.description).toBe("v1");
    const checked = await preview();
    expect(checked.fingerprint).not.toBe(original.fingerprint);
    const updated = pdf(
      await ask({ type: "skills.update", name: "pdf", expected: checked.fingerprint }),
    );
    expect(updated).toMatchObject({ source: { commit: v2b }, description: "v2" });
    expect(updated?.latest).toBeUndefined();

    meanwhile = async () => {
      meanwhile = undefined;
      await ask({ type: "skills.remove", name: "pdf" });
    };
    r.write({ "skills/pdf/SKILL.md": skillMd("pdf", "v3") });
    after = await ask({ type: "skills.checkUpdates" });
    expect(pdf(after)).toBeUndefined();
    expect(after.find((s) => s.name === "docx")?.latest?.changed).toBe(true);
  });
});

it("flags exactly three renamed outputs out of ten installed skills, without changing either working copy", () => {
  const place = { base: folder(), scope: "project" as const };
  const files: Record<string, string> = {};
  const names = Array.from({ length: 10 }, (_, i) => "test-" + (i + 1));
  for (const [i, name] of names.entries()) {
    files[name + "/SKILL.md"] = skillMd(name, "Répondre avec la clé resultat.");
    files[name + "/exemple.json"] = JSON.stringify({
      path: name,
      version: 1,
      input: { nombre: i + 1 },
      mock: { outil: "double", retour: 2 * i + 2 },
      expected: { resultat: 2 * i + 2 },
    });
  }
  const r = repo(files);
  installFromRepo(place, r.dir, "local", names, ["codex", "claude"]);
  const next: Record<string, string> = {};
  for (const [i, name] of names.entries()) {
    next[name + "/SKILL.md"] = skillMd(
      name,
      "Répondre avec la clé " + (i < 3 ? "total." : i < 5 ? "resultat !" : "resultat."),
    );
    next[name + "/exemple.json"] = "[]";
  }
  const commit = r.write(next);
  const results = names.map((name) => {
    const { trial } = compareSkill(place, name, r.dir, name, commit);
    return replaySkill(trial, trial.examples ?? [])[0];
  });
  expect(results.map((x) => x?.before.status)).toEqual(Array(10).fill("pass"));
  expect(results.map((x) => x?.after.status)).toEqual([
    ...Array(3).fill("fail"),
    ...Array(7).fill("pass"),
  ]);
  expect(results.filter((x) => x?.breaking)).toHaveLength(3);
  for (const name of names)
    for (const dir of [".agents", ".claude"]) {
      for (const file of ["SKILL.md", "exemple.json"]) {
        expect(readFileSync(path.join(place.base, dir, "skills", name, file), "utf8")).toBe(
          files[name + "/" + file],
        );
      }
    }
});
