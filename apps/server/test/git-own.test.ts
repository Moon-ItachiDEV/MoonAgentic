// A project's folder brings its own git settings (`core.fsmonitor`, `textconv`): the server
// reads the folder without running any of them.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listFiles } from "../src/files.ts";
import { git as serverGit, isGitRepo, reviewChanges, saveCheckpoint } from "../src/git.ts";
import { gitQuietEnv } from "../src/git-own.ts";
import { initGitRepo, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env) =>
  execFileSync("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }).toString();

function trapped() {
  const root = cleanup.dir("moonagentic-git-own-");
  const dir = path.join(root, "repo");
  const trap = (name: string) => {
    const script = path.join(root, `${name}.cjs`);
    const left = path.join(root, `${name}.ran`);
    writeFileSync(script, `require("node:fs").writeFileSync(${JSON.stringify(left)}, "");\n`);
    const command = [process.execPath, script].map((p) => `"${p.replaceAll("\\", "/")}"`).join(" ");
    return { command, ran: () => existsSync(left), reset: () => rmSync(left, { force: true }) };
  };
  const [fsmonitor, textconv] = [trap("fsmonitor"), trap("textconv")];
  initGitRepo(dir, { "notes.txt": "avant\n", ".gitattributes": "*.txt diff=piege\n" });
  const base = git(dir, ["rev-parse", "HEAD"]).trim();
  git(dir, ["config", "core.fsmonitor", fsmonitor.command]);
  git(dir, ["config", "diff.piege.textconv", textconv.command]);
  writeFileSync(path.join(dir, "notes.txt"), "après\n");
  writeFileSync(path.join(dir, "nouveau.txt"), "nouveau\n");
  return { dir, base, fsmonitor, textconv };
}

describe("a project's own git settings", () => {
  it("do not make the server run a command when it reads the folder", async () => {
    const { dir, base, fsmonitor, textconv } = trapped();
    git(dir, ["status", "--porcelain"]);
    expect(fsmonitor.ran()).toBe(true);
    git(dir, ["diff", "HEAD"]);
    expect(textconv.ran()).toBe(true);
    fsmonitor.reset();
    textconv.reset();

    expect(isGitRepo(dir)).toBe(true);
    expect((await listFiles(dir)).sort()).toEqual([".gitattributes", "notes.txt", "nouveau.txt"]);
    const { files } = await reviewChanges(dir, base);
    expect(files.map((f) => f.path).sort()).toEqual(["notes.txt", "nouveau.txt"]);
    expect(files.find((f) => f.path === "notes.txt")?.patch).toContain("+après");
    await saveCheckpoint(dir, "refs/moonagentic/test");
    await serverGit(dir, ["add", "-A"]);
    await serverGit(dir, ["commit", "-q", "-m", "suite"]);
    expect(readFileSync(path.join(dir, "notes.txt"), "utf8")).toBe("après\n");
    expect(fsmonitor.ran()).toBe(false);
    expect(textconv.ran()).toBe(false);
  });

  it("stay quiet for a program that runs git itself, such as gh", () => {
    const { dir, fsmonitor } = trapped();
    git(dir, ["status", "--porcelain"], { ...process.env, ...gitQuietEnv() });
    expect(fsmonitor.ran()).toBe(false);
    const env = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "A" };
    expect(gitQuietEnv(env)).toEqual({
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_1: "core.fsmonitor",
      GIT_CONFIG_VALUE_1: "false",
    });
    git(dir, ["status", "--porcelain"], { ...process.env, ...env, ...gitQuietEnv(env) });
    expect(fsmonitor.ran()).toBe(false);
  });
});
