import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  cloneGithubRepo,
  cloneInto,
  expandHome,
  findGh,
  ghCredentialArgs,
  parseGithubRepo,
} from "../src/github.ts";
import { git, initGitRepo, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const tmp = () => cleanup.dir("moonagentic-gh-");

describe("GitHub repository helpers", () => {
  it("parses valid GitHub repo formats, rejects invalid inputs, and expands ~", () => {
    const want = { owner: "Moon-ItachiDEV", name: "MoonAgentic" };
    for (const input of [
      "Moon-ItachiDEV/MoonAgentic",
      "github.com/Moon-ItachiDEV/MoonAgentic",
      "https://github.com/Moon-ItachiDEV/MoonAgentic",
      "https://github.com/Moon-ItachiDEV/MoonAgentic.git",
      "https://github.com/Moon-ItachiDEV/MoonAgentic/",
      "https://github.com/Moon-ItachiDEV/MoonAgentic/tree/main/apps",
      "https://github.com/Moon-ItachiDEV/MoonAgentic/pull/28",
      "https://github.com/Moon-ItachiDEV/MoonAgentic/blob/main/apps/web/src/App.tsx#L12",
      "https://github.com/Moon-ItachiDEV/MoonAgentic/releases/tag/v1",
      "https://github.com/Moon-ItachiDEV/MoonAgentic?tab=readme",
      "git@github.com:Moon-ItachiDEV/MoonAgentic.git",
      "ssh://git@github.com/Moon-ItachiDEV/MoonAgentic.git",
      "  Moon-ItachiDEV/MoonAgentic  ",
    ]) {
      expect(parseGithubRepo(input), input).toEqual(want);
    }
    expect(parseGithubRepo("me/my.lib")).toEqual({ owner: "me", name: "my.lib" });

    for (const bad of [
      "",
      "MoonAgentic",
      "-uconfig/x",
      "--upload-pack=touch/x",
      "file:///etc/passwd",
      "ext::sh -c touch% /tmp/pwned",
      "/home/me/code/app",
      "C:\\code\\app",
      "../secret/repo",
      "https://gitlab.com/a/b",
      "https://github.com.evil.com/a/b",
      "https://evil.com/github.com/a/b",
      "a/..",
      "a/.",
      "a/b c",
      "a/b;rm -rf",
    ]) {
      expect(parseGithubRepo(bad), bad).toBeUndefined();
    }

    expect(expandHome("~/code", "/home/me")).toBe(path.resolve("/home/me/code"));
    expect(expandHome("~", "/home/me")).toBe(path.resolve("/home/me"));
    expect(expandHome("/srv/x", "/home/me")).toBe(path.resolve("/srv/x"));
  });

  it("clones into nested dirs, reuses matching clones, and rejects collisions or bad names", async () => {
    const dir = tmp();
    const src = path.join(dir, "src");
    initGitRepo(src);
    const dest = path.join(dir, "deep", "er", "copy");
    await cloneInto(src, dest);
    expect(existsSync(path.join(dest, "README.md"))).toBe(true);

    const busy = path.join(dir, "busy");
    mkdirSync(busy);
    writeFileSync(path.join(busy, "notes.txt"), "à moi");
    await expect(cloneInto(src, busy)).rejects.toThrow(/existe déjà/);
    await expect(cloneInto(path.join(dir, "missing"), path.join(dir, "x"))).rejects.toThrow(
      /Le clonage a échoué/,
    );

    await expect(cloneGithubRepo({ repo: "file:///etc", parent: dir })).rejects.toThrow(
      /dépôt GitHub/,
    );
    await expect(cloneGithubRepo({ repo: "a/b", parent: dir, name: "../escape" })).rejects.toThrow(
      /nom du dossier/,
    );

    const existing = path.join(dir, "MoonAgentic");
    initGitRepo(existing);
    git(existing, "remote", "add", "origin", "https://github.com/Moon-ItachiDEV/MoonAgentic.git");
    expect(
      await cloneGithubRepo({
        repo: "https://github.com/moon-itachidev/MoonAgentic",
        parent: dir,
      }),
    ).toEqual({ dest: existing, name: "MoonAgentic", existing: true });

    const other = path.join(dir, "app");
    initGitRepo(other);
    git(other, "remote", "add", "origin", "https://github.com/someone/else.git");
    await expect(cloneGithubRepo({ repo: "me/app", parent: dir })).rejects.toThrow(/existe déjà/);
  });

  it.skipIf(!findGh())("lends gh even when git has a helper of its own", () => {
    const args = ghCredentialArgs();
    expect(args[0]).toBe("-c");
    expect(args[1]).toMatch(
      /^credential\.https:\/\/github\.com\.helper=!'[^']+' auth git-credential$/,
    );
    expect(args[1]).not.toContain("\\");
  });
});
