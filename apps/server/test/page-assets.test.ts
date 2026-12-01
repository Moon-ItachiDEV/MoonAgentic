// Audit of 2026-11-30 (implicit invariants), FICHIERS-14 and FICHIERS-15: what a published
// page keeps beside it is read in a folder that may hold secrets, and settings of its own.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pageAssets } from "../src/page-assets.ts";
import { canLink } from "./can-link.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim();

/** A repository with these files committed, in a folder of its own. */
function folder(files: Record<string, string>) {
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-page-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "folder");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "commit.gpgsign", "false");
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(dir, file), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return { root, dir };
}

describe("what a published page keeps beside it", () => {
  it.skipIf(!canLink)("keeps no file git ignores, even through a link to it", async () => {
    const { dir } = folder({
      ".gitignore": ".env\n",
      "page.html": '<script src="config.js"></script><link rel="stylesheet" href="style.css">',
      "style.css": "p { color: red }\n",
    });
    writeFileSync(path.join(dir, ".env"), "API_KEY=sk-live\n");
    // As a cloned repository may carry it, or as an agent makes it: `ln -s .env config.js`.
    symlinkSync(".env", path.join(dir, "config.js"));
    const assets = await pageAssets(path.join(dir, "page.html"), dir);
    expect(assets.map((a) => a.rel)).toEqual(["style.css"]);
  });

  it("keeps no gitignored file whose name holds accents, directly or through a link", async () => {
    const { dir } = folder({
      ".gitignore": "clés.js\n",
      "page.html":
        '<script src="clés.js"></script><script src="alias.js"></script><link rel="stylesheet" href="style.css">',
      "style.css": "p { color: red }\n",
    });
    writeFileSync(path.join(dir, "clés.js"), "export const secret = 'sk-live';\n");
    if (canLink) symlinkSync("clés.js", path.join(dir, "alias.js"));
    const assets = await pageAssets(path.join(dir, "page.html"), dir);
    expect(assets.map((a) => a.rel)).toEqual(["style.css"]);
  });

  // Its command is a shell script, which Git for Windows runs another way.
  it.skipIf(process.platform === "win32")(
    "runs no command the folder's own git settings name",
    async () => {
      const { root, dir } = folder({ "page.html": '<img src="a.png">', "a.png": "x" });
      const marker = path.join(root, "hook-ran");
      const hook = path.join(root, "hook.sh");
      writeFileSync(hook, `#!/bin/sh\necho ran >> "${marker}"\n`);
      chmodSync(hook, 0o755);
      // As the folder comes: its settings name the command, and its index was written with it.
      git(dir, "config", "core.fsmonitor", hook);
      git(dir, "status");
      expect(existsSync(marker)).toBe(true);
      rmSync(marker);
      const assets = await pageAssets(path.join(dir, "page.html"), dir);
      expect(assets.map((a) => a.rel)).toEqual(["a.png"]);
      expect(existsSync(marker)).toBe(false);
    },
  );
});
