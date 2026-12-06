// A new thread starts from what GitHub has of the project's branch, not from the copy the
// project's folder was last pulled at; the folder itself catches up when nothing is lost.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import { freshStart } from "../src/git.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { git, gitIdentity, initGitRepoWithRemote, readNormalized, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

/** A project's folder pushed to a bare remote, then a pull request merged on the remote. */
function mergedElsewhere() {
  const root = cleanup.dir("moonagentic-fresh-");
  const { repo, remote } = initGitRepoWithRemote(root, {
    "README.md": "# Demo\n",
    "notes.md": "notes\n",
  });
  const old = git(repo, "rev-parse", "HEAD");
  const other = path.join(root, "autre");
  git(root, "clone", "-q", remote, other);
  gitIdentity(other);
  writeFileSync(path.join(other, "fusion.md"), "fusionnée sur GitHub\n");
  git(other, "add", "-A");
  git(other, "commit", "-q", "-m", "Merge pull request #1");
  git(other, "push", "-q", "origin", "main");
  return { root, repo, other, old, merged: git(other, "rev-parse", "HEAD") };
}

/** Configures a hanging `uploadpack` that records its PID so cleanup terminates it immediately. */
function setHangingRemote(root: string, repo: string) {
  const pidFile = path.join(root, "uploadpack.pid");
  const script = path.join(root, "hang.mjs");
  writeFileSync(
    script,
    `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setInterval(() => {}, 60_000);
`,
  );
  const cmd = `"${process.execPath.replaceAll("\\", "/")}" "${script.replaceAll("\\", "/")}"`;
  git(repo, "config", "remote.origin.uploadpack", cmd);
  cleanup.first(() => {
    if (!existsSync(pidFile)) return;
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    if (Number.isFinite(pid) && pid > 0) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already exited
      }
    }
  });
  return pidFile;
}

function hubOn(root: string, repo: string) {
  const store = new Store(":memory:");
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
  });
  cleanup.first(async () => {
    await hub.close();
    store.close();
  });
  return { hub, store, projectId: hub.createProject("demo", repo) };
}

const client: Client = { send: () => undefined };

describe("where a new thread starts", { timeout: 40_000 }, () => {
  it.each([
    {
      label: "leaves a dirty folder untouched while starting from GitHub's copy",
      prepare: (repo: string) => writeFileSync(path.join(repo, "notes.md"), "notes\nen cours\n"),
      pull: true as boolean | (() => boolean),
      expectMerged: true,
      checkAfter: (repo: string) =>
        expect(readNormalized(path.join(repo, "notes.md"))).toBe("notes\nen cours\n"),
    },
    {
      label: "leaves a folder with an untracked file untouched",
      prepare: (repo: string) =>
        writeFileSync(path.join(repo, "brouillon.md"), "pas encore ajouté\n"),
      pull: true as boolean | (() => boolean),
      expectMerged: true,
    },
    {
      label: "does not move the folder when asked not to",
      prepare: () => undefined,
      pull: false as boolean | (() => boolean),
      expectMerged: true,
    },
    {
      label: "never moves another branch tracking origin/main",
      prepare: (repo: string) =>
        git(repo, "checkout", "-q", "-b", "ma-branche", "--track", "origin/main"),
      pull: true as boolean | (() => boolean),
      expectMerged: false,
      checkAfter: (repo: string) =>
        expect(git(repo, "branch", "--show-current")).toBe("ma-branche"),
    },
  ])("$label", async ({ prepare, pull, expectMerged, checkAfter }) => {
    const { repo, old, merged } = mergedElsewhere();
    prepare(repo);
    const res = await freshStart(repo, pull);
    if (expectMerged) expect(res).toMatchObject({ base: merged, baseBranch: "main" });
    expect(git(repo, "rev-parse", "HEAD")).toBe(old);
    checkAfter?.(repo);
  });

  it("handles local commits, remote-less branches, non-default tracked branches, predicate pull, and concurrency", async () => {
    // Concurrent freshStart calls return the same fresh base; predicate runs after fetch.
    const { repo, old, merged } = mergedElsewhere();
    let seen = "";
    const [a, b, c] = await Promise.all([
      freshStart(repo, false),
      freshStart(repo, false),
      freshStart(repo, () => {
        seen = git(repo, "rev-parse", "origin/main");
        return false;
      }),
    ]);
    expect([a.base, b.base, c.base, seen]).toEqual([merged, merged, merged, merged]);
    expect(git(repo, "rev-parse", "HEAD")).toBe(old);

    // Local commit ahead of remote: starts from local commit without moving HEAD.
    writeFileSync(path.join(repo, "local.md"), "à moi\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "local");
    const mine = git(repo, "rev-parse", "HEAD");
    expect(await freshStart(repo, true)).toMatchObject({ base: mine, baseBranch: "main" });
    expect(git(repo, "rev-parse", "HEAD")).toBe(mine);

    // Branch without remote: starts from local HEAD.
    git(repo, "checkout", "-q", "-b", "seule");
    expect(await freshStart(repo, true)).toEqual({ base: mine, baseBranch: "seule" });

    // Non-default tracked branch: starts from remote branch without moving local HEAD.
    const next = mergedElsewhere();
    git(next.repo, "checkout", "-q", "-b", "travail");
    git(next.repo, "push", "-q", "-u", "origin", "travail");
    const localHead = git(next.repo, "rev-parse", "HEAD");
    git(next.other, "fetch", "-q", "origin");
    git(next.other, "checkout", "-q", "-b", "travail", "origin/travail");
    writeFileSync(path.join(next.other, "travail.md"), "poussé ailleurs\n");
    git(next.other, "add", "-A");
    git(next.other, "commit", "-q", "-m", "ailleurs");
    git(next.other, "push", "-q", "origin", "travail");
    const ahead = git(next.other, "rev-parse", "HEAD");
    expect(await freshStart(next.repo, true)).toMatchObject({ base: ahead, baseBranch: "travail" });
    expect(git(next.repo, "rev-parse", "HEAD")).toBe(localHead);
  });

  it("fast-forwards the project folder for isolated and in-folder threads, unless autoPull is off or a turn works in it", async () => {
    // 1. Isolated thread pulls default branch & starts from merged base.
    const iso = mergedElsewhere();
    const h1 = hubOn(iso.root, iso.repo);
    const t1 = h1.hub.createThread({
      projectId: h1.projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Bonjour",
    });
    await h1.hub.whenIdle(t1);
    const ws = h1.store.getThread(t1)!.workspace!;
    expect(ws).toMatchObject({ base: iso.merged, baseBranch: "main" });
    expect(readNormalized(path.join(ws.path, "fusion.md"))).toBe("fusionnée sur GitHub\n");
    expect(git(iso.repo, "rev-parse", "HEAD")).toBe(iso.merged);
    expect(existsSync(path.join(iso.repo, "fusion.md"))).toBe(true);

    // 2. Non-isolated thread also pulls default branch before its turn.
    const direct = mergedElsewhere();
    const h2 = hubOn(direct.root, direct.repo);
    const t2 = h2.hub.createThread({
      projectId: h2.projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: false,
      text: "Bonjour",
    });
    await h2.hub.whenIdle(t2);
    expect(git(direct.repo, "rev-parse", "HEAD")).toBe(direct.merged);

    // 3. autoPull=false and active in-folder turns prevent pulling the folder, while isolated threads still start fresh.
    const busy = mergedElsewhere();
    const h3 = hubOn(busy.root, busy.repo);
    await h3.hub.handle(client, {
      type: "project.setAutoPull",
      projectId: h3.projectId,
      on: false,
    });
    expect(h3.hub.snapshot().projects.find((p) => p.id === h3.projectId)?.autoPull).toBe(false);
    const t3 = h3.hub.createThread({
      projectId: h3.projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Bonjour",
    });
    await h3.hub.whenIdle(t3);
    expect(h3.store.getThread(t3)!.workspace!.base).toBe(busy.merged);
    expect(git(busy.repo, "rev-parse", "HEAD")).toBe(busy.old);

    const inFolder = h3.hub.createThread({
      projectId: h3.projectId,
      agentId: "demo",
      permissionMode: "supervised",
      isolated: false,
      text: "Modifie le README",
    });
    await vi.waitFor(() => expect(h3.store.getThread(inFolder)?.status).toBe("waiting"), {
      timeout: 15_000,
    });
    await h3.hub.handle(client, { type: "project.setAutoPull", projectId: h3.projectId, on: true });
    expect(h3.hub.snapshot().projects.find((p) => p.id === h3.projectId)?.autoPull).toBeUndefined();
    const t4 = h3.hub.createThread({
      projectId: h3.projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Bonjour",
    });
    await h3.hub.whenIdle(t4);
    expect(h3.store.getThread(t4)!.workspace!.base).toBe(busy.merged);
    expect(git(busy.repo, "rev-parse", "HEAD")).toBe(busy.old);
    await h3.hub.cancel(inFolder);
  });

  it("times out a hanging remote and cancels an in-flight turn waiting on it immediately", async () => {
    const { root, repo, old } = mergedElsewhere();
    setHangingRemote(root, repo);
    const t0 = Date.now();
    expect(await freshStart(repo, true, 300)).toMatchObject({ base: old });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
    expect(Date.now() - t0).toBeLessThan(3_000);
    expect(git(repo, "rev-parse", "HEAD")).toBe(old);

    const hang = mergedElsewhere();
    const cancelPid = setHangingRemote(hang.root, hang.repo);
    const h = hubOn(hang.root, hang.repo);
    const t1 = Date.now();
    const tid = h.hub.createThread({
      projectId: h.projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: false,
      text: "Bonjour",
    });
    await expect.poll(() => existsSync(cancelPid), { timeout: 10_000, interval: 20 }).toBe(true);
    await h.hub.cancel(tid);
    await h.hub.whenIdle(tid);
    expect(Date.now() - t1).toBeLessThan(5_000);
    expect(h.store.getThread(tid)).toMatchObject({ status: "idle" });
  });
});
