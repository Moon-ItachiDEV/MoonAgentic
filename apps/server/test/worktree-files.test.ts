// The review's « Fichiers » tab: what of a thread's folder it lists and lets the page read.
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Workspace } from "@moonagentic/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { MAX_READ_BYTES, readWorktreeFile, worktreeFiles } from "../src/workspace.ts";
import { canLink } from "./can-link.ts";
import { initGitRepo } from "./helpers.ts";

describe("the files of a thread's folder", { timeout: 40_000 }, () => {
  let root: string;
  let store: Store;
  let hub: Hub;
  let workspace: Workspace;
  let dir: string;

  beforeAll(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-fichiers-"));
    const repo = path.join(root, "repo");
    initGitRepo(repo, {
      "README.md": "# Demo\n",
      "src/app.ts": "export const a = 1;\n",
      ".gitignore": "secret.txt\n",
    });
    store = new Store(":memory:");
    hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(root, "worktrees"),
    });
    const threadId = hub.createThread({
      projectId: hub.createProject("demo", repo),
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Corrige le README",
    });
    await hub.whenIdle(threadId);
    workspace = store.getThread(threadId)!.workspace!;
    dir = workspace.path;
  });

  afterAll(async () => {
    await hub?.close();
    store?.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("lists tracked/new files, omits ignored or removed ones, reports binary/huge sizes, and blocks outside reads", async () => {
    writeFileSync(path.join(root, "dehors.txt"), "hors du dossier\n");
    writeFileSync(path.join(dir, "src/new.ts"), "export const b = 2;\n");
    writeFileSync(path.join(dir, "secret.txt"), "API_KEY=sk-live\n");
    writeFileSync(path.join(dir, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    writeFileSync(path.join(dir, "big.log"), "x".repeat(MAX_READ_BYTES + 1));

    const { files, capped } = await worktreeFiles(workspace);
    expect([...files].sort()).toEqual([
      ".gitignore",
      "README.md",
      "big.log",
      "logo.png",
      "src/app.ts",
      "src/new.ts",
    ]);
    expect(capped).toBe(false);
    expect(await readWorktreeFile(workspace, "src/new.ts")).toEqual({
      text: "export const b = 2;\n",
    });
    expect(await readWorktreeFile(workspace, "logo.png")).toEqual({ binary: true, size: 7 });
    expect(await readWorktreeFile(workspace, "big.log")).toEqual({ size: MAX_READ_BYTES + 1 });

    for (const file of [
      "../dehors.txt",
      "secret.txt",
      ".git/config",
      path.join(root, "dehors.txt"),
    ]) {
      await expect(readWorktreeFile(workspace, file), file).rejects.toThrow(/pas dans la copie/);
    }

    rmSync(path.join(dir, "src/app.ts"));
    expect((await worktreeFiles(workspace)).files).not.toContain("src/app.ts");
    await expect(readWorktreeFile(workspace, "src/app.ts")).rejects.toThrow(/pas dans la copie/);
  });

  it.skipIf(!canLink)(
    "allows in-worktree listed symlinks and blocks ignored or escaping symlinks",
    async () => {
      symlinkSync("secret.txt", path.join(dir, "config.js"));
      symlinkSync("README.md", path.join(dir, "LISEZMOI.md"));
      symlinkSync(path.join(root, "dehors.txt"), path.join(dir, "lien.txt"));
      const { files } = await worktreeFiles(workspace);
      expect(files).toEqual(expect.arrayContaining(["config.js", "LISEZMOI.md", "lien.txt"]));
      await expect(readWorktreeFile(workspace, "config.js")).rejects.toThrow(/pas dans la copie/);
      await expect(readWorktreeFile(workspace, "lien.txt")).rejects.toThrow(/pas dans la copie/);
      expect(await readWorktreeFile(workspace, "LISEZMOI.md")).toEqual({
        text: readFileSync(path.join(dir, "README.md"), "utf8"),
      });
    },
  );

  it("rejects instead of listing ignored files when git metadata is broken", async () => {
    rmSync(path.join(dir, ".git"), { force: true });
    writeFileSync(path.join(dir, ".git"), "gitdir: /nulle/part\n");
    await expect(worktreeFiles(workspace)).rejects.toThrow();
    await expect(readWorktreeFile(workspace, "secret.txt")).rejects.toThrow();
  });
});
