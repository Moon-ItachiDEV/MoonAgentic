import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { InstalledSkill, ServerMessage } from "@moonagentic/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { remoteCommit } from "../src/github.ts";
import { type Client, Hub } from "../src/hub.ts";
import { checkUpdate, revisionOf, sameFiles, type SkillRecord } from "../src/skills.ts";
import { Store } from "../src/store.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  // Last made, first undone: the server and its database close before their folder goes
  // (Windows refuses to remove a folder whose database is still open).
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function folder(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-updates-"));
  cleanups.push(() =>
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  );
  return dir;
}

/** A git repository holding these files, committed. */
function repo(files: Record<string, string>) {
  const dir = folder();
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: dir,
    })
      .toString()
      .trim();
  git("init", "-q", "-b", "main");
  const write = (more: Record<string, string>) => {
    for (const [rel, text] of Object.entries(more)) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    }
    git("add", "-A");
    git("commit", "-qm", "x");
    return git("rev-parse", "HEAD");
  };
  const first = write(files);
  return { dir, git, write, first };
}

const skillMd = (name: string, text: string) =>
  `---\nname: ${name}\ndescription: ${text}\n---\n# ${name}\n${text}\n`;

describe("the commit a skill came from", () => {
  it("reads a branch's, a tag's and the default branch's commit without cloning", async () => {
    const r = repo({ "a.txt": "1" });
    r.git("tag", "-a", "v1", "-m", "v1");
    const second = r.write({ "a.txt": "2" });
    const url = pathToFileURL(r.dir).href;
    expect(await remoteCommit(url)).toBe(second);
    expect(await remoteCommit(url, "main")).toBe(second);
    // An annotated tag: its commit, not the tag object.
    expect(await remoteCommit(url, "v1")).toBe(r.first);
    expect(await remoteCommit(url, "absente")).toBeUndefined();
  });

  it("tells a folder's tree, the same across commits that leave it alone", async () => {
    const r = repo({ "skills/pdf/SKILL.md": skillMd("pdf", "v1"), "README.md": "a" });
    const before = await revisionOf(r.dir, "skills/pdf");
    r.write({ "README.md": "b" });
    const after = await revisionOf(r.dir, "skills/pdf");
    expect(after?.commit).not.toBe(before?.commit);
    expect(after?.tree).toBe(before?.tree);
    expect((await revisionOf(r.dir, ""))?.tree).toMatch(/^[0-9a-f]{40}/);
    expect(await revisionOf(folder(), "x")).toBeUndefined();
  });

  it("compares a skill installed before commits were kept, file by file, once", async () => {
    const r = repo({ "skills/pdf/SKILL.md": skillMd("pdf", "v1"), "skills/pdf/ref.md": "r" });
    const installed = path.join(folder(), "pdf");
    cpSync(path.join(r.dir, "skills/pdf"), installed, { recursive: true });
    const record: SkillRecord = {
      name: "pdf",
      source: { kind: "github", repo: "a/b", path: "skills/pdf" },
      installedAt: 1,
    };
    const from = {
      remoteCommit: async () => r.git("rev-parse", "HEAD"),
      freshClone: async () => r.dir,
    };
    const same = await checkUpdate(record, from, installed, 5);
    expect(same.latest).toEqual({ commit: r.first, changed: false, checkedAt: 5 });
    // It now knows the commit and the tree it was installed from.
    expect(same.source).toMatchObject({ commit: r.first, tree: expect.any(String) });
    writeFileSync(path.join(installed, "ref.md"), "changé ici");
    expect(sameFiles(installed, path.join(r.dir, "skills/pdf"))).toBe(false);
    expect((await checkUpdate(record, from, installed, 6)).latest?.changed).toBe(true);
  });
});

class TestClient implements Client {
  openThreadIds?: Set<string>;
  readonly messages: ServerMessage[] = [];
  send(message: ServerMessage): void {
    this.messages.push(message);
  }
}

describe("skills.checkUpdates", () => {
  it("records the commit at install, finds an update only when the skill's folder changed", async () => {
    const r = repo({
      "skills/pdf/SKILL.md": skillMd("pdf", "v1"),
      "skills/docx/SKILL.md": skillMd("docx", "Word"),
    });
    const dir = folder();
    mkdirSync(path.join(dir, ".home"));
    const store = new Store(path.join(dir, "state.sqlite"));
    let clones = 0;
    let meanwhile: (() => Promise<unknown>) | undefined;
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
      skillsEnv: {},
      // GitHub is this local repository.
      cloneSkills: async (_url, dest) => {
        clones += 1;
        mkdirSync(path.dirname(dest), { recursive: true });
        execFileSync("git", ["clone", "-q", "--", r.dir, dest]);
      },
      skillsRemoteCommit: async () => {
        await meanwhile?.();
        return r.git("rev-parse", "HEAD");
      },
    });
    cleanups.push(async () => {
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

    // Nothing moved: no clone.
    clones = 0;
    expect(pdf(await ask({ type: "skills.checkUpdates" }))?.latest).toMatchObject({
      commit: r.first,
      changed: false,
    });
    expect(clones).toBe(0);

    // Another skill of the repository changed: this one has nothing new.
    const docx = r.write({ "skills/docx/SKILL.md": skillMd("docx", "Word v2") });
    let after = await ask({ type: "skills.checkUpdates" });
    expect(pdf(after)?.latest).toMatchObject({ commit: docx, changed: false });
    expect(after.find((s) => s.name === "docx")?.latest?.changed).toBe(true);
    expect(clones).toBe(1);

    // Its own folder changed.
    const v2 = r.write({ "skills/pdf/SKILL.md": skillMd("pdf", "v2") });
    after = await ask({ type: "skills.checkUpdates", name: "pdf" });
    expect(pdf(after)?.latest).toMatchObject({ commit: v2, changed: true });

    // Updated: the new commit is the one installed, nothing left to take.
    const updated = pdf(await ask({ type: "skills.update", name: "pdf" }));
    expect(updated?.source).toMatchObject({ commit: v2 });
    expect(updated?.latest).toBeUndefined();
    expect(updated?.description).toBe("v2");

    // Removed while GitHub was asked: the check writes nothing back for it.
    meanwhile = async () => {
      meanwhile = undefined;
      await ask({ type: "skills.remove", name: "pdf" });
    };
    r.write({ "skills/pdf/SKILL.md": skillMd("pdf", "v3") });
    after = await ask({ type: "skills.checkUpdates" });
    expect(pdf(after)).toBeUndefined();
    const docxNow = after.find((s) => s.name === "docx");
    expect(docxNow?.latest?.changed).toBe(true);
  });
});
