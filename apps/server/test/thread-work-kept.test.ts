// Worktree safety when git fails, collides, aliases paths, hits damaged DB rows, archives, or restores.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import { ensureWorktree, rejectFile, reviewChanges, saveCheckpoint } from "../src/git.ts";
import { Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { sweepWorktrees } from "../src/worktree-sweep.ts";
import { git, initGitRepo, readNormalized, useCleanup, writeFiles } from "./helpers.ts";

const rigged = vi.hoisted(() => ({
  failing: undefined as { match: string; how: "error" | "no answer"; done: boolean } | undefined,
  spawnFail: false,
  idStart: undefined as string | undefined,
  gitCalls: undefined as string[][] | undefined,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const execFile = (...call: unknown[]) => {
    const [file, args] = call;
    const failing = rigged.failing;
    const done = call.at(-1);
    if (file === "git" && Array.isArray(args)) rigged.gitCalls?.push(args.map(String));
    if (
      file === "git" &&
      Array.isArray(args) &&
      typeof done === "function" &&
      failing &&
      !failing.done &&
      args.join(" ").includes(failing.match)
    ) {
      failing.done = true;
      const err = Object.assign(
        new Error("Command failed"),
        failing.how === "error" ? { code: 128 } : { killed: true, signal: "SIGTERM", code: null },
      );
      queueMicrotask(() =>
        done(err, "", failing.how === "error" ? "fatal: panne passagère\n" : ""),
      );
      return undefined;
    }
    return (actual.execFile as (...call: unknown[]) => unknown)(...call);
  };
  const spawn = (...call: unknown[]) => {
    if (call[0] === "git" && rigged.spawnFail) {
      rigged.spawnFail = false;
      return (actual.spawn as (...a: unknown[]) => unknown)(
        "moonagentic-missing-git-bin",
        ...call.slice(1),
      );
    }
    return (actual.spawn as (...a: unknown[]) => unknown)(...call);
  };
  return { ...actual, default: { ...actual, execFile, spawn }, execFile, spawn };
});

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  const randomUUID = () => {
    const id = actual.randomUUID();
    return rigged.idStart ? `${rigged.idStart}${id.slice(8)}` : id;
  };
  return { ...actual, default: { ...actual, randomUUID }, randomUUID };
});

const cleanup = useCleanup();
afterEach(() => {
  rigged.failing = rigged.idStart = rigged.gitCalls = undefined;
  rigged.spawnFail = false;
});

const j = path.join;
const ex = (...p: string[]) => existsSync(j(...p));
const rej = (p: Promise<unknown>, e?: string | RegExp) =>
  e ? expect(p).rejects.toThrow(e) : expect(p).rejects.toThrow();
const failOnce = (match: string, how: "error" | "no answer" = "error") =>
  (rigged.failing = { match, how, done: false });
const read = (...p: string[]) => {
  const f = j(...p);
  return existsSync(f) ? readNormalized(f) : undefined;
};
const BASE_FILES = {
  "README.md": "# Demo\nune ligne\n",
  ".gitignore": ".env.local\n*.log\nnode_modules/\n",
};
const WORK = { readme: "# Demo\ntravail pas encore commité\n", notes: "fichier nouveau\n" };
const leaveWork = (dir: string) =>
  writeFiles(dir, { "README.md": WORK.readme, "notes.txt": WORK.notes });
const workIn = (dir: string) => ({ readme: read(dir, "README.md"), notes: read(dir, "notes.txt") });
const refs = (repo: string, under: string) =>
  git(repo, "for-each-ref", "--format=%(refname)", under).split("\n").filter(Boolean);

function repository() {
  const root = cleanup.dir("moonagentic-kept-");
  const repo = j(root, "repo");
  initGitRepo(repo, BASE_FILES);
  return { root, repo, base: git(repo, "rev-parse", "HEAD") };
}

async function worktreeWithWork() {
  const made = repository();
  const dir = j(made.root, "worktrees", "abcd1234");
  await ensureWorktree(made.repo, dir, "moon/fil-abcd12", made.base);
  leaveWork(dir);
  return { ...made, dir };
}

function server(worktrees = "worktrees", before?: (root: string) => void) {
  const made = repository();
  before?.(made.root);
  const store = new Store(":memory:");
  const hubs: Hub[] = [];
  const open = (dir = worktrees) => {
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: j(made.root, dir),
      prWatchMs: 0,
    });
    hubs.push(hub);
    return hub;
  };
  cleanup.first(async () => {
    for (const h of hubs) await h.close();
    store.close();
  });
  const hub = open();
  const projectId = hub.createProject("demo", made.repo);
  const thread = async (text = "Un", on = hub) => {
    const id = on.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text,
    });
    await on.whenIdle(id);
    return { id, ...store.getThread(id)!.workspace! };
  };
  const send = async (id: string, text: string, on = hub) => {
    on.send(id, text);
    await on.whenIdle(id);
  };
  return { ...made, store, hub, open, thread, send, projectId };
}

describe("a thread's folder when git fails", () => {
  it("preserves work across transient errors, timeouts, empty .git, forgotten/plain dirs, and rejectFile", async () => {
    const { root, repo, base, dir } = await worktreeWithWork();
    const f1 = failOnce("rev-parse --show-toplevel");
    await ensureWorktree(repo, dir, "moon/fil-abcd12", base);
    expect([f1.done, workIn(dir)]).toEqual([true, WORK]);

    failOnce("rev-parse --show-toplevel", "no answer");
    await rej(
      ensureWorktree(repo, dir, "moon/fil-abcd12", base),
      /n'a pas répondu à temps\. Rien n'a été effacé/,
    );
    expect(workIn(dir)).toEqual(WORK);
    await ensureWorktree(repo, dir, "moon/fil-abcd12", base);
    expect(workIn(dir)).toEqual(WORK);

    truncateSync(j(dir, ".git"));
    await ensureWorktree(repo, dir, "moon/fil-abcd12", base);
    expect(workIn(dir)).toEqual(WORK);
    expect(git(dir, "status", "--porcelain")).toContain("notes.txt");
    rigged.spawnFail = true;
    await rej(reviewChanges(dir, base), /ENOENT/);

    // Empty directory is replaced; non-empty plain directory is refused.
    const empty = j(root, "worktrees", "vide0000");
    mkdirSync(empty, { recursive: true });
    await ensureWorktree(repo, empty, "moon/vide", base);
    expect(read(empty, "README.md")).toBe("# Demo\nune ligne\n");
    const plain = j(root, "worktrees", "reste000");
    writeFiles(plain, { "seul.txt": "ce qui reste\n" });
    await rej(ensureWorktree(repo, plain, "moon/reste", base), "Rien n'a été effacé");
    expect(read(plain, "seul.txt")).toBe("ce qui reste\n");

    // rejectFile keeps files on bad base, recovers from transient cat-file failure, and deletes untracked.
    await rej(rejectFile(dir, "0".repeat(40), "README.md"));
    expect(workIn(dir)).toEqual(WORK);
    const f2 = failOnce("cat-file -e");
    expect(await rejectFile(dir, base, "README.md")).toBeUndefined();
    expect([f2.done, read(dir, "README.md")]).toEqual([true, "# Demo\nune ligne\n"]);
    await rejectFile(dir, base, "notes.txt");
    expect(ex(dir, "notes.txt")).toBe(false);

    // Forgotten worktree refuses until moved aside.
    leaveWork(dir);
    rmSync(j(repo, ".git", "worktrees", "abcd1234"), { recursive: true, force: true });
    const refused = ensureWorktree(repo, dir, "moon/fil-abcd12", base);
    await rej(refused, "Rien n'a été effacé");
    await rej(refused, dir);
    expect(workIn(dir)).toEqual(WORK);
    const aside = j(root, "mis-de-côté");
    renameSync(dir, aside);
    await ensureWorktree(repo, dir, "moon/fil-abcd12", base);
    expect(workIn(dir)).toEqual({ readme: "# Demo\nune ligne\n", notes: undefined });
    expect(workIn(aside)).toEqual(WORK);
  });

  it("reports forgotten worktrees on agent start and survives transient git errors", async () => {
    const { repo, store, hub, thread, send } = server();
    const { id, path: dir } = await thread();
    leaveWork(dir);
    await hub.switchAgent(id, "demo-2");
    const failed = failOnce("rev-parse --show-toplevel");
    await send(id, "Deux");
    expect([failed.done, store.getThread(id)?.status, workIn(dir)]).toEqual([true, "idle", WORK]);

    await hub.switchAgent(id, "demo");
    rmSync(j(repo, ".git", "worktrees", path.basename(dir)), { recursive: true, force: true });
    await send(id, "Trois");
    expect(store.getThread(id)).toMatchObject({
      status: "error",
      error: expect.stringContaining("Rien n'a été effacé"),
    });
    expect(workIn(dir)).toEqual(WORK);
  });
});

describe("a folder for each thread and damaged DB rows", () => {
  it("disambiguates colliding id prefixes, deleted branches, legacy workspaces, moon branch, and shared paths", async () => {
    const { repo, base, store, hub, open, thread, send } = server();

    // Existing `moon` branch -> uses moonagentic/ prefix without moving `moon`.
    git(repo, "branch", "moon");
    const m = await thread("Corrige le README");
    expect([ex(m.path), m.branch.startsWith("moonagentic/")]).toEqual([true, true]);
    expect(git(m.path, "branch", "--show-current")).toBe(m.branch);
    expect(git(repo, "rev-parse", "moon")).toBe(git(repo, "rev-parse", "main"));
    await hub.deleteThread(m.id);
    git(repo, "branch", "-D", "moon");

    // Colliding 8-char prefixes get distinct folders/branches; deleting b keeps a.
    rigged.idStart = "deadbeef";
    const a = await thread("Même tâche");
    leaveWork(a.path);
    const b = await thread("Même tâche");
    expect([a.id.slice(0, 8), b.id.slice(0, 8)]).toEqual(["deadbeef", "deadbeef"]);
    expect(b.path).not.toBe(a.path);
    expect(b.branch).not.toBe(a.branch);
    expect(git(b.path, "branch", "--show-current")).toBe(b.branch);
    expect((await hub.review(b.id)).files).toEqual([]);
    await hub.deleteThread(b.id);
    expect([ex(b.path), workIn(a.path), store.getThread(a.id)?.workspace?.path]).toEqual([
      false,
      WORK,
      a.path,
    ]);

    // Deleting a thread with commits keeps its branch; a new thread with same prefix starts clean on a new branch.
    writeFileSync(j(a.path, "fait.txt"), "premier fil\n");
    git(a.path, "add", "-A");
    git(a.path, "commit", "-q", "-m", "premier");
    await hub.deleteThread(a.id);
    expect(git(repo, "branch", "--list", a.branch)).not.toBe("");
    const c = await thread("Même tâche");
    rigged.idStart = undefined;
    expect(c.branch).not.toBe(a.branch);
    expect(git(c.path, "branch", "--show-current")).toBe(c.branch);
    expect([ex(c.path, "fait.txt"), git(c.path, "rev-parse", "HEAD")]).toEqual([false, base]);
    expect((await hub.review(c.id)).files).toEqual([]);

    // Corrupted duplicate workspace path leaves owner untouched.
    const d = await thread("Second");
    leaveWork(c.path);
    const { path: _own, ...rest } = store.getThread(d.id)!.workspace!;
    store.updateThread(d.id, { workspace: { ...rest, path: c.path } });
    await hub.switchAgent(d.id, "demo-2");
    await send(d.id, "Deux");
    expect(store.getThread(d.id)).toMatchObject({
      status: "error",
      error: expect.stringContaining("« Même tâche »"),
    });
    await hub.setArchived(d.id, true);
    expect(workIn(c.path)).toEqual(WORK);
    await hub.deleteThread(d.id);
    expect(workIn(c.path)).toEqual(WORK);
    await send(c.id, "Deux");
    expect(store.getThread(c.id)?.status).toBe("idle");

    // Legacy workspace missing `base` with deleted folder recovers its branch & commits.
    writeFileSync(j(c.path, "propre.txt"), "son propre travail\n");
    git(c.path, "add", "-A");
    git(c.path, "commit", "-q", "-m", "travail du fil");
    await hub.close();
    git(repo, "worktree", "remove", "--force", c.path);
    const { base: _none, ...before } = store.getThread(c.id)!.workspace!;
    store.updateThread(c.id, { workspace: before });
    const again = open();
    await send(c.id, "Trois", again);
    expect([store.getThread(c.id)?.workspace?.branch, read(c.path, "propre.txt")]).toEqual([
      c.branch,
      "son propre travail\n",
    ]);
  });

  it("keeps folders across symlinked dataDir and damaged extra/workspace DB columns", async () => {
    const { root, store, hub, open, thread } = server(j("lien", "worktrees"), (r) => {
      mkdirSync(j(r, "réel"));
      symlinkSync(j(r, "réel"), j(r, "lien"), "junction");
    });
    const { id, path: dir } = await thread();
    leaveWork(dir);
    await hub.close();

    const real = j(root, "réel", "worktrees");
    const again = open(j("réel", "worktrees"));
    const held = () =>
      (again as unknown as { heldWorktrees(): string[] | undefined }).heldWorktrees();
    expect(held()).toEqual([path.basename(dir)]);
    const longAgo = new Date(Date.now() - 3 * 60 * 60_000);
    utimesSync(dir, longAgo, longAgo);
    expect([await sweepWorktrees(real, held), workIn(dir)]).toEqual([[], WORK]);
    await again.setArchived(id, true);
    expect(ex(dir)).toBe(false);
    await again.setArchived(id, false);
    expect([workIn(dir), store.getThread(id)?.workspace?.path]).toEqual([WORK, dir]);

    // Damaged extra, then damaged workspace column: sweep must not delete anything.
    utimesSync(dir, longAgo, longAgo);
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      store.db.prepare("UPDATE threads SET extra = ? WHERE id = ?").run("{abîmé", id);
      expect(store.listThreads().map((t) => t.id)).not.toContain(id);
      expect([await sweepWorktrees(real, held), workIn(dir)]).toEqual([[], WORK]);
      store.db.prepare("UPDATE threads SET workspace = ? WHERE id = ?").run("{abîmé", id);
      expect([await sweepWorktrees(real, held), workIn(dir)]).toEqual([[], WORK]);
    } finally {
      said.mockRestore();
    }
  });
});

describe("resolving a thread and stepping back", () => {
  it("preserves single ignored files on archive, blocks nested git repos, allows submodules, and saves orphan ignored files", async () => {
    const { root, repo, base, hub, store, thread } = server();
    const { id, path: dir } = await thread();
    leaveWork(dir);
    writeFiles(dir, {
      ".env.local": "API_KEY=clé-du-propriétaire\n",
      "essai.log": "journal\n",
      "node_modules/paquet/index.js": "module.exports = 1;\n",
    });

    // Nested repo blocks archive without losing work; once removed, archive/unarchive preserves ignored files (not node_modules).
    const lib = j(dir, "vendor", "lib");
    initGitRepo(lib, { "lib.js": "dans un commit\n" });
    writeFileSync(j(lib, "patch.js"), "trois heures\n");
    await rej(hub.setArchived(id, true), /autre dépôt git \(vendor\/lib\)/);
    expect([read(lib, "patch.js"), workIn(dir), Boolean(store.getThread(id)?.archived)]).toEqual([
      "trois heures\n",
      WORK,
      false,
    ]);
    rmSync(lib, { recursive: true, force: true });

    await hub.setArchived(id, true);
    expect(ex(dir)).toBe(false);
    await hub.setArchived(id, false);
    expect(workIn(dir)).toEqual(WORK);
    expect([read(dir, ".env.local"), read(dir, "essai.log"), ex(dir, "node_modules")]).toEqual([
      "API_KEY=clé-du-propriétaire\n",
      "journal\n",
      false,
    ]);
    expect(
      git(dir, "status", "--porcelain")
        .split("\n")
        .map((l) => l.trim())
        .sort(),
    ).toEqual(["?? notes.txt", "M README.md"]);

    // Declared submodule archives cleanly.
    const subOrigin = j(root, "origine-lib");
    initGitRepo(subOrigin, { "lib.js": "publié\n" });
    const subThread = await thread("Submodule");
    git(
      subThread.path,
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      "-q",
      subOrigin,
      "lib",
    );
    git(subThread.path, "commit", "-q", "-m", "sous-module");
    await hub.setArchived(subThread.id, true);
    expect(ex(subThread.path)).toBe(false);

    // Orphan worktree sweep saves ignored files under refs/moonagentic/orphans/.
    const orphan = j(root, "worktrees", "0rphan00");
    await ensureWorktree(repo, orphan, "moon/coupé", base);
    writeFileSync(j(orphan, ".env.local"), "API_KEY=1\n");
    const swept = await sweepWorktrees(
      j(root, "worktrees"),
      () => [path.basename(dir)],
      Date.now() + 2 * 60 * 60_000,
    );
    expect(swept).toEqual(["0rphan00"]);
    const [kept] = refs(repo, "refs/moonagentic/orphans/");
    expect(git(repo, "show", `${kept}:.env.local`)).toBe("API_KEY=1");
  });

  it.each([
    [
      "in an ignored folder",
      (d: string) => writeFileSync(j(d, ".gitignore"), ".env.local\n*.log\nnode_modules/\nlib/\n"),
    ],
    [
      "committed as a bare link",
      (d: string) => {
        git(d, "add", "lib");
        git(d, "commit", "-q", "-m", "lien");
        expect(git(d, "ls-tree", "HEAD", "lib")).toMatch(/^160000 commit /);
      },
    ],
  ])("refuses to resolve a thread whose repository of its own is %s", async (_label, prepare) => {
    const { hub, thread, store } = server();
    const { id, path: dir } = await thread();
    initGitRepo(j(dir, "lib"), { "lib.js": "seulement ici\n" });
    prepare(dir);
    await rej(hub.setArchived(id, true), /autre dépôt git \(lib\)/);
    expect([read(dir, "lib", "lib.js"), Boolean(store.getThread(id)?.archived)]).toEqual([
      "seulement ici\n",
      false,
    ]);
  });

  it("saves undone files on restore, aborts if undo ref fails, and restores beforeMove threads", async () => {
    const { root, repo, store, hub, thread, send, projectId } = server();
    const { id, path: dir } = await thread();
    await send(id, "Deux");
    const second = store.listItems(id).filter((i) => i.kind === "user")[1]!;
    writeFiles(dir, { "notes-perso.md": "mes notes\n", ".env.local": "SECRET=1\n" });

    // If undo ref creation fails, restore aborts cleanly.
    failOnce("/undone-");
    await rej(hub.restore(id, second.id), "Retour en arrière annulé");
    expect(read(dir, "notes-perso.md")).toBe("mes notes\n");
    expect(store.listItems(id).filter((i) => i.kind === "user")).toHaveLength(2);
    expect(store.getSetting("pendingRestores", {})).toEqual({});

    // Succeeding restore saves untracked under /undone-, keeps ignored file, and cleans up on delete.
    await hub.restore(id, second.id);
    expect([ex(dir, "notes-perso.md"), read(dir, ".env.local")]).toEqual([false, "SECRET=1\n"]);
    const undone = refs(repo, `refs/moonagentic/${id}/`).filter((r) => r.includes("/undone-"));
    expect(undone).toHaveLength(1);
    expect(git(repo, "show", `${undone[0]}:notes-perso.md`)).toBe("mes notes");
    await hub.deleteThread(id);
    expect(refs(repo, "refs/moonagentic/")).toEqual([]);

    // Thread moved from Discussions restores to move point without dropping nonexistent ref.
    mkdirSync(j(root, "Discussions"));
    const disc = hub.createProject("Discussions", j(root, "Discussions"));
    const mid = hub.createThread({
      projectId: disc,
      agentId: "demo",
      permissionMode: "full",
      text: "Avant",
    });
    await hub.whenIdle(mid);
    await hub.moveThread(mid, projectId);
    const { path: mdir, base } = store.getThread(mid)!.workspace!;
    expect([base, workIn(mdir)]).toEqual([
      git(repo, "rev-parse", "HEAD"),
      { readme: "# Demo\nune ligne\n", notes: undefined },
    ]);
    const before = store.listItems(mid).find((i) => i.kind === "user")!;
    expect(before).toMatchObject({ beforeMove: true, checkpoint: expect.any(String) });
    expect(store.listItems(mid).at(-1)).toMatchObject({ kind: "moved", projectId, name: "demo" });
    await send(mid, "Après");
    leaveWork(mdir);
    rigged.gitCalls = [];
    await hub.restore(mid, before.id);
    const matched = rigged.gitCalls.filter((a) =>
      a.join(" ").includes(`/${before.id.replace(/^user:/, "")}`),
    );
    expect(matched).toEqual([]);
    expect(workIn(mdir)).toEqual({ readme: "# Demo\nune ligne\n", notes: undefined });
    expect(store.listItems(mid).map((i) => i.kind)).toEqual(["moved"]);
    expect(store.getThread(mid)).toMatchObject({ projectId, workspace: { path: mdir } });
    await send(mid, "Encore");
    expect(
      store
        .listItems(mid)
        .map((i) => i.kind)
        .slice(0, 2),
    ).toEqual(["moved", "user"]);
    await hub.deleteThread(mid);
    expect(refs(repo, "refs/moonagentic/")).toEqual([]);
  });

  it("recovers from partial worktree removal (cut short or held file)", async () => {
    const { repo, store, hub, thread, send } = server();
    const { id, path: dir } = await thread();
    leaveWork(dir);
    writeFileSync(j(dir, ".env.local"), "API_KEY=1\n");
    const archivedTree = await saveCheckpoint(dir, `refs/moonagentic/${id}/archive`, true);
    store.updateThread(id, { workspace: { ...store.getThread(id)!.workspace!, archivedTree } });
    await hub.switchAgent(id, "demo-2");
    rmSync(j(repo, ".git", "worktrees", path.basename(dir)), { recursive: true, force: true });
    unlinkSync(j(dir, ".git"));
    unlinkSync(j(dir, "notes.txt"));
    await send(id, "Deux");
    expect([
      store.getThread(id)?.status,
      workIn(dir),
      read(dir, ".env.local"),
      store.getThread(id)?.workspace?.archivedTree,
    ]).toEqual(["idle", WORK, "API_KEY=1\n", undefined]);

    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      const held = j(dir, "tenu");
      writeFiles(held, { "ouvert.txt": "tenu ouvert\n" });
      chmodSync(held, 0o555);
      cleanup.first(() => ex(held) && chmodSync(held, 0o755));
      await rej(hub.setArchived(id, true), "Impossible de supprimer");
      expect(store.getThread(id)?.archived).toBeUndefined();
      expect(store.getThread(id)?.workspace?.archivedTree).toBeDefined();
      chmodSync(held, 0o755);
      await send(id, "Trois");
      expect([
        store.getThread(id)?.status,
        workIn(dir),
        read(held, "ouvert.txt"),
        store.getThread(id)?.workspace?.archivedTree,
      ]).toEqual(["idle", WORK, "tenu ouvert\n", undefined]);
    }
  });
});
