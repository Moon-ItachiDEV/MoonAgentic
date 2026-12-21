import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import type { ServerMessage } from "@moonagentic/protocol";
import { describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import * as G from "../src/git.ts";
import { Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { canLink } from "./can-link.ts";
import * as H from "./helpers.ts";

vi.setConfig({ testTimeout: 40_000 });
const cleanup = H.useCleanup();
const j = path.join;
const ex = (...p: string[]) => fs.existsSync(j(...p));
const rd = (...p: string[]) => fs.readFileSync(j(...p), "utf8");
const wr = (p: string, data: string | Buffer) => fs.writeFileSync(p, data);
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b);
const has = (a: unknown, b: object) => expect(a).toMatchObject(b);
const rej = (p: Promise<unknown>, e?: string | RegExp) =>
  e ? expect(p).rejects.toThrow(e) : expect(p).rejects.toThrow();

function repository() {
  const root = cleanup.dir("moonagentic-git-");
  const { repo, remote } = H.initGitRepoWithRemote(root, { "README.md": "# Demo\nune ligne\n" });
  const store = new Store(":memory:");
  const hubOpts = { worktreesDir: j(root, "worktrees"), prWatchMs: 0 };
  const hub = new Hub(store, new Agents({ demo: true }), hubOpts);
  cleanup.first(async () => (await hub.close(), store.close()));
  const projectId = hub.createProject("demo", repo);
  const open = async (text = "Un", over: Record<string, unknown> = {}) => {
    const id = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text,
      ...over,
    } as Parameters<Hub["createThread"]>[0]);
    await hub.whenIdle(id);
    return id;
  };
  const restart = async () => {
    await hub.close();
    const next = new Hub(store, new Agents({ demo: true }), hubOpts);
    cleanup.first(() => next.close());
    return next;
  };
  const ws = (id: string) => store.getThread(id)!.workspace!;
  const userTexts = (id: string) =>
    store.listItems(id).flatMap((i) => (i.kind === "user" ? [i.text] : []));
  return { root, repo, remote, store, hub, projectId, open, restart, ws, userTexts };
}

describe("thread workspaces and shipping", () => {
  it("isolates a branch, reviews changes without polluting git, and ships selected or all files", async () => {
    const { repo, remote, hub, open, ws } = repository();
    H.git(repo, "config", "diff.external", "echo external");
    eq(hub.snapshot().projects[0]?.git, true);
    const id = await open("Corrige le README");
    const w = ws(id);
    eq([w.baseBranch, H.git(w.path, "branch", "--show-current")], ["main", w.branch]);
    expect(w.branch).toMatch(/^moon\/corrige-le-readme-/);
    H.writeFiles(w.path, { "README.md": "# Demo\nune autre ligne\n", "nouveau.txt": "a\nb\n" });
    has((await hub.review(id)).files, [
      { path: "README.md", status: "modified", added: 1, removed: 1 },
      {
        path: "nouveau.txt",
        status: "added",
        added: 2,
        removed: 0,
        patch: "@@ -0,0 +1,2 @@\n+a\n+b",
      },
    ]);
    eq(H.git(repo, "status", "--porcelain"), "");
    const blob = H.git(w.path, "hash-object", "nouveau.txt");
    expect(() => H.git(w.path, "cat-file", "-e", blob)).toThrow();
    const shipped = await hub.ship(id, "Corrige le README", true);
    expect(shipped.commit).toMatch(/^[0-9a-f]{40}$/);
    eq([shipped.prOpened, shipped.url], [false, undefined]);
    eq(H.git(remote, "log", "-1", "--format=%s", w.branch), "Corrige le README");
    // Partial ship with rename, leaving ignored/staged files untouched.
    const id2 = await open("Range les fichiers");
    const dir2 = ws(id2).path;
    H.writeFiles(dir2, { "a.txt": "a\n", ".env": "SECRET=1\n", "brouillon.txt": "x\n" });
    H.git(dir2, "add", "brouillon.txt");
    fs.renameSync(j(dir2, "README.md"), j(dir2, "LISEZMOI.md"));
    const renamed = (await hub.review(id2)).files.find((f) => f.status === "renamed");
    has(renamed, { path: "LISEZMOI.md", from: "README.md" });
    await hub.ship(id2, "Range", false, ["a.txt", "LISEZMOI.md", "README.md"]);
    const br2 = ws(id2).branch;
    eq(H.git(remote, "ls-tree", "-r", "--name-only", br2).split("\n").sort(), [
      "LISEZMOI.md",
      "a.txt",
    ]);
    eq(H.git(dir2, "status", "--porcelain").split("\n").sort(), ["?? .env", "A  brouillon.txt"]);
    await rej(hub.ship(id2, "x", false, ["inconnu.txt"]), "Aucun des fichiers");
  });

  it("guards shipping during turns/concurrent ships/wrong branch and answers broken reviews", async () => {
    const { hub, projectId, ws } = repository();
    const client = new H.TestClient();
    hub.connect(client);
    const waiting = client.next((m) => m.type === "thread" && m.thread.status === "waiting");
    const id = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      isolated: true,
      text: "Un",
    });
    await waiting;
    await rej(hub.ship(id, "x", false), "Attends la fin");
    await hub.cancel(id);
    await hub.whenIdle(id);
    const w = ws(id);
    wr(j(w.path, "a.txt"), "a\n");
    const first = hub.ship(id, "Ajoute a", false);
    expect(() => hub.send(id, "Deux")).toThrow("envoi de la branche");
    await rej(hub.ship(id, "x", false), "envoi de la branche");
    await first;
    H.git(w.path, "checkout", "-q", "-b", "autre");
    await rej(hub.ship(id, "x", false), "plus sur la branche");
    await hub.close();
    fs.rmSync(w.path, { recursive: true, force: true });
    await hub.handle(client, { type: "workspace.review", threadId: id });
    has(client.messages.at(-1)!, { type: "review", files: [], error: expect.any(String) });
  });

  it("restores checkpoints (including sendId messages, attachments, agent switch, and staged/rm files)", async () => {
    const { repo, hub, store, open, ws, userTexts } = repository();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const before = hub.attachments.add(png, "avant.png");
    const id = await open("Un", { attachments: [before.id] });
    const dir = ws(id).path;
    H.writeFiles(dir, {
      "README.md": "# Demo\npremier tour\n",
      ".gitignore": "cache/\n",
      "cache/garde.txt": "ignoré\n",
    });
    const after = hub.attachments.add(png, "après.png");
    hub.send(id, "Deux", undefined, undefined, undefined, undefined, [after.id]);
    await hub.whenIdle(id);
    expect(hub.attachments.find(id, after.id)).toBeDefined();
    const second = store.listItems(id).filter((i) => i.kind === "user")[1]!;
    has(second, { text: "Deux", checkpoint: expect.stringMatching(/^[0-9a-f]{40}$/) });
    H.writeFiles(dir, { "README.md": "# Demo\nsecond tour\n", "src/neuf/a.ts": "export {};\n" });
    fs.rmSync(j(dir, ".gitignore"));
    await hub.switchAgent(id, "demo-2");
    await hub.restore(id, second.id);
    eq(hub.attachments.find(id, after.id), undefined);
    eq([store.getThread(id)?.agentId, store.getSessionId(id)], ["demo", null]);
    expect(hub.attachments.find(id, before.id)).toBeDefined();
    eq(
      store.listItems(id).some((i) => i.kind === "handoff"),
      false,
    );
    eq(H.readNormalized(j(dir, "README.md")), "# Demo\npremier tour\n");
    eq(
      [ex(dir, ".gitignore"), ex(dir, "src"), rd(dir, "cache", "garde.txt")],
      [true, false, "ignoré\n"],
    );
    eq(userTexts(id), ["Un"]);
    const refs = H.git(dir, "for-each-ref", "--format=%(refname)", "refs/moonagentic");
    expect(refs).not.toContain(second.id.replace("user:", ""));
    // Send via phone with sendId, then verify history + restore works by sendId.
    const phone = new H.TestClient("2f1c9a4e-8d3b-4c6a-9f0e-1a2b3c4d5e6f");
    await hub.handle(phone, { type: "thread.send", threadId: id, text: "Trois", sendId: "m1_x-Y" });
    await hub.whenIdle(id);
    expect(H.lastTurnSaid(store.listItems(id))).toContain(
      "J'ai reçu l'historique, qui commence par « Un [image jointe : ",
    );
    const third = store.listItems(id).filter((i) => i.kind === "user")[1]!;
    has(third, { text: "Trois", checkpoint: expect.stringMatching(/^[0-9a-f]{40}$/) });
    wr(j(dir, "README.md"), "# Demo\ntroisième tour\n");
    await hub.restore(id, third.id);
    eq(H.readNormalized(j(dir, "README.md")), "# Demo\npremier tour\n");
    // Raw checkpoint restore clears ignored/staged files and restores `git rm`d files.
    const tree = await G.saveCheckpoint(repo, "refs/moonagentic/test/1");
    H.writeFiles(repo, {
      ".gitignore": "gen.txt\n",
      "gen.txt": "produit\n",
      "indexe.txt": "ajouté\n",
      "README.md": "# Demo\nchangé\n",
    });
    H.git(repo, "add", "indexe.txt", "README.md");
    await G.restoreCheckpoint(repo, tree);
    eq([H.git(repo, "status", "--porcelain", "--ignored"), ex(repo, "gen.txt")], ["", false]);
    H.git(repo, "rm", "-q", "README.md");
    await G.restoreCheckpoint(repo, tree);
    eq([H.git(repo, "status", "--porcelain", "--ignored"), ex(repo, "README.md")], ["", true]);
  });

  it("handles non-isolated, non-git, empty-repo, subfolder, and symlinked-file projects", async () => {
    const { root, repo, hub, store, open, ws } = repository();
    const direct = await open("Un", { isolated: false });
    const plain = j(root, "plain");
    fs.mkdirSync(plain);
    const notGit = await open("Deux", { projectId: hub.createProject("plain", plain) });
    eq(
      [store.getThread(direct)?.workspace, store.getThread(notGit)?.workspace],
      [undefined, undefined],
    );
    const empty = j(root, "empty");
    fs.mkdirSync(empty);
    H.git(empty, "init", "-q");
    hub.createProject("empty", empty);
    eq(hub.snapshot().projects.find((p) => p.name === "empty")?.git, undefined);
    await rej(hub.ship(direct, "x", false), "sans branche");
    await rej(hub.restore(direct, store.listItems(direct)[0]!.id), "pas de point de retour");
    eq(ex(root, "worktrees"), false);
    H.writeFiles(repo, { "apps/web/page.ts": "export {};\n", "z.txt": "z\n" });
    H.git(repo, "add", "-A");
    H.git(repo, "commit", "-q", "-m", "web");
    const webId = hub.createProject("web", j(repo, "apps", "web"));
    const webThread = await open("Web", { projectId: webId });
    eq(ws(webThread).subdir, "apps/web");
    const replies: ServerMessage[] = [];
    const req = {
      type: "files.search" as const,
      requestId: "f1",
      projectId: webId,
      threadId: webThread,
      query: "page",
    };
    await hub.handle({ send: (m: ServerMessage) => replies.push(m) }, req);
    has(replies.at(-1)!, { type: "files", files: ["page.ts"] });
    if (canLink) {
      const linkThread = await open("Lien");
      const dir = ws(linkThread).path;
      fs.unlinkSync(j(dir, "README.md"));
      fs.symlinkSync("z.txt", j(dir, "README.md"));
      wr(j(dir, "z.txt"), "z\nzz\n");
      const { files } = await hub.review(linkThread);
      eq(
        files.map((f) => [f.path, f.status]),
        [
          ["README.md", "modified"],
          ["z.txt", "modified"],
        ],
      );
      expect(files[1]?.patch).toContain("+zz");
    }
  });
});

describe("git helpers", () => {
  it("serializes worktree add/remove and preserves existing worktrees (including MERGE_HEAD)", async () => {
    const { root, repo } = repository();
    const base = H.git(repo, "rev-parse", "HEAD");
    const dirs = [0, 1, 2, 3].map((i) => j(root, "worktrees", `w${i}`));
    await Promise.all(dirs.map((dir, i) => G.ensureWorktree(repo, dir, `piece-${i}`, base)));
    for (const dir of dirs) eq(ex(dir, "README.md"), true);
    expect(H.git(repo, "worktree", "list").split("\n")).toHaveLength(5);
    const more = [4, 5].map((i) => j(root, "worktrees", `w${i}`));
    const addMore = more.map((dir, i) => G.ensureWorktree(repo, dir, `piece-${i + 4}`, base));
    await Promise.all([G.removeWorktree(repo, dirs[0]!), ...addMore]);
    eq([ex(dirs[0]!), H.git(repo, "worktree", "list").split("\n").length], [false, 6]);
    const kept = dirs[1]!;
    wr(j(kept, "brouillon.txt"), "pas encore commité\n");
    wr(path.resolve(kept, H.git(kept, "rev-parse", "--git-path", "MERGE_HEAD")), `${base}\n`);
    await G.ensureWorktree(repo, kept, "piece-1", base);
    eq([ex(kept, "brouillon.txt"), H.git(kept, "rev-parse", "MERGE_HEAD")], [true, base]);
  });

  it("parses GitHub remotes, PR titles, branch names, collisions, and diffs", () => {
    const okUrls = [
      "https://github.com/moon/app.git",
      "https://github.com/moon/app",
      "https://x-access-token:abc@github.com/moon/app.git",
      "git@github.com:moon/app.git",
      "ssh://git@github.com/moon/app.git",
    ];
    for (const url of okUrls) eq(G.githubRepo(url), "moon/app");
    const badUrls = [
      "https://gitlab.com/moon/app.git",
      "/tmp/remote.git",
      "https://github.com/-evil/app.git",
      "https://github.com/moon/..",
      "https://github.com/moon/.",
      "https://github.com/moon/...git",
      "https://github.com/moon/app?x=1",
      "https://github.com/a b/c d",
    ];
    for (const bad of badUrls) eq(G.githubRepo(bad), undefined);
    eq(G.prTitle("Corrige  le bug\n\net ajoute un test"), "Corrige le bug et ajoute un test");
    const long = G.prTitle("mot ".repeat(100));
    eq([long.length, long.endsWith("…")], [100, true]);
    eq(
      G.branchName("Corrige l'écran « Réglages » !", "abcdef123"),
      "moon/corrige-l-ecran-reglages-abcdef",
    );
    eq(G.branchName("???", "abcdef123"), "moon/abcdef");
    eq(G.branchName("Corrige", "abcdef123", 6, "moonagentic"), "moonagentic/corrige-abcdef");
    const taken = new Set(["main", "moon", "feature/login", "moon-old"]);
    const checks = [
      ["moon/corrige-abcdef", false],
      ["feature", false],
      ["MAIN", false],
      ["moon-old", false],
      ["moonagentic/corrige-abcdef", true],
      ["feature-2/login", true],
    ] as const;
    for (const [name, free] of checks) expect(G.branchNameFree(taken, name), name).toBe(free);
    const patch =
      "diff --git a/old.txt b/new.txt\nsimilarity index 80%\nrename from old.txt\nrename to new.txt\n" +
      "@@ -1 +1 @@\n-a\n+b\ndiff --git a/img.png b/img.png\nnew file mode 100644\nBinary files /dev/null and b/img.png differ\n";
    eq(G.parseDiff("1\t1\t\0old.txt\0new.txt\0-\t-\timg.png\0", patch), [
      {
        path: "new.txt",
        from: "old.txt",
        status: "renamed",
        added: 1,
        removed: 1,
        patch: "@@ -1 +1 @@\n-a\n+b",
      },
      { path: "img.png", status: "added", added: null, removed: null, patch: "" },
    ]);
  });
});

describe("archiving, deleting and recovering thread workspaces", () => {
  it("sweeps orphan worktrees on start while keeping held ones", async () => {
    const { root, repo, open, restart, ws } = repository();
    const held = ws(await open()).path;
    const orphan = j(root, "worktrees", "0rphan00");
    H.git(repo, "worktree", "add", "-q", "-b", "revue-coupee", orphan);
    const longAgo = new Date(Date.now() - 3 * 60 * 60_000);
    for (const dir of [orphan, held]) fs.utimesSync(dir, longAgo, longAgo);
    await restart();
    await vi.waitFor(() => eq(ex(orphan), false), { timeout: 20_000 });
    eq(ex(held), true);
    await vi.waitFor(() => expect(H.git(repo, "worktree", "list")).not.toContain("0rphan00"), {
      timeout: 10_000,
    });
  });

  it("archives/unarchives with uncommitted files, guards actions while archived, and deletes cleanly", async () => {
    const { hub, store, repo, open, ws } = repository();
    const id = await open();
    const { path: dir, branch } = ws(id);
    const first = store.listItems(id).find((i) => i.kind === "user")!;
    wr(j(dir, "brouillon.txt"), "pas encore commité\n");
    await hub.setArchived(id, true);
    has(store.getThread(id)!, { archived: true, status: "idle" });
    eq(ex(dir), false);
    expect(H.git(repo, "branch", "--list", branch)).toContain(branch);
    expect(() => hub.send(id, "Deux")).toThrow("résolu");
    const actions = [
      () => hub.review(id),
      () => hub.ship(id, "msg", false),
      () => hub.restore(id, first.id),
      () => hub.setModel(id, "x"),
      () => hub.setSetting(id, "mode", "x"),
      () => hub.switchAgent(id, "other"),
    ];
    for (const action of actions) await rej(action(), "résolu");
    fs.renameSync(repo, `${repo}-ailleurs`);
    await rej(hub.setArchived(id, false));
    has(store.getThread(id)!, { archived: true });
    expect(ws(id).archivedTree).toBeDefined();
    fs.renameSync(`${repo}-ailleurs`, repo);
    await hub.setArchived(id, false);
    eq([store.getThread(id)?.archived, ws(id).archivedTree], [undefined, undefined]);
    eq(H.readNormalized(j(dir, "brouillon.txt")), "pas encore commité\n");
    hub.send(id, "Deux");
    await hub.whenIdle(id);
    eq(store.getThread(id)?.status, "idle");
    expect(H.git(repo, "for-each-ref", "refs/moonagentic")).not.toBe("");
    await hub.deleteThread(id);
    eq([store.getThread(id), store.listItems(id), ex(dir)], [undefined, [], false]);
    eq(H.git(repo, "for-each-ref", "refs/moonagentic"), "");
    expect(H.git(repo, "worktree", "list")).not.toContain(dir);
    expect(H.git(repo, "branch", "--list", branch)).toContain(branch);
  });

  it("removes projects safely (concurrently, leaving repo intact, or with deleted repo)", async () => {
    const { hub, store, repo, projectId, open } = repository();
    const [t1, t2] = [await open(), await open("Autre")];
    const removing = hub.removeProject(projectId);
    const badOpen = () =>
      hub.createThread({ projectId, agentId: "demo", permissionMode: "full", text: "Non" });
    expect(badOpen).toThrow("Projet introuvable");
    expect(() => hub.send(t2, "Non")).toThrow();
    await removing;
    eq(
      [store.getProject(projectId), store.getThread(t1), store.getThread(t2)],
      [undefined, undefined, undefined],
    );
    expect(rd(repo, "README.md")).toContain("# Demo");
    eq(hub.snapshot().projects, []);
    const gone = repository();
    const gDir = gone.ws(await gone.open()).path;
    fs.rmSync(gone.repo, { recursive: true, force: true });
    await gone.hub.removeProject(gone.projectId);
    eq([ex(gDir), gone.store.getProject(gone.projectId)], [false, undefined]);
  });

  it("recovers unrecorded/missing worktrees and pending restores, and drops failed restores", async () => {
    const { store, repo, open, restart, ws } = repository();
    const id = await open();
    const w = ws(id);
    wr(j(w.path, "commité.txt"), "garde\n");
    H.git(w.path, "add", "-A");
    H.git(w.path, "commit", "-q", "-m", "travail");
    const { base: _b, ...unrecorded } = w;
    store.updateThread(id, { workspace: unrecorded });
    const restarted = await restart();
    fs.rmSync(w.path, { recursive: true, force: true });
    restarted.send(id, "Deux");
    await restarted.whenIdle(id);
    const recovered = ws(id);
    eq(recovered.base, H.git(repo, "rev-parse", "main"));
    eq(H.readNormalized(j(recovered.path, "commité.txt")), "garde\n");
    eq(
      (await restarted.review(id)).files.map((f) => f.path),
      ["commité.txt"],
    );
    const p = repository();
    const pid = await p.open();
    const pdir = p.ws(pid).path;
    p.hub.send(pid, "Deux");
    await p.hub.whenIdle(pid);
    const second = p.store.listItems(pid).filter((i) => i.kind === "user")[1]!;
    if (second.kind !== "user" || !second.checkpoint) throw new Error("no checkpoint");
    wr(j(pdir, "après.txt"), "à défaire\n");
    p.store.setSetting("pendingRestores", {
      [pid]: { itemId: second.id, tree: second.checkpoint },
    });
    const pNext = await p.restart();
    await pNext.recovered;
    eq(
      [ex(pdir, "après.txt"), p.userTexts(pid), p.store.getSetting("pendingRestores", {})],
      [false, ["Un"], {}],
    );
    pNext.send(pid, "Deux");
    await pNext.whenIdle(pid);
    const s2 = p.store.listItems(pid).filter((i) => i.kind === "user")[1]!;
    if (s2.kind !== "user") throw new Error("no user item");
    p.store.putItem(pid, { ...s2, checkpoint: "0".repeat(40) });
    await rej(pNext.restore(pid, s2.id));
    eq(p.store.getSetting("pendingRestores", {}), {});
    pNext.send(pid, "Trois");
    await pNext.whenIdle(pid);
    const pLast = await p.restart();
    await pLast.recovered;
    eq(p.userTexts(pid), ["Un", "Deux", "Trois"]);
  });
});

describe("what a checkpoint, a step back and the review read", () => {
  async function worktree(files: Record<string, string> = { "README.md": "x\n", VERSION: "v1\n" }) {
    const root = cleanup.dir("moonagentic-git-");
    const repo = j(root, "repo");
    H.initGitRepo(repo, files);
    H.git(repo, "config", "core.autocrlf", "false");
    const base = H.git(repo, "rev-parse", "HEAD");
    const dir = j(root, "worktrees", "abc");
    await G.ensureWorktree(repo, dir, "moon/a-abc", base);
    return { root, repo, dir, base };
  }

  function stageThenEdit(dir: string, file: string, staged: string, edited: string) {
    H.git(dir, "config", "core.trustctime", "false");
    const then = new Date(Math.floor(Date.now() / 1000) * 1000 - 100_000);
    const target = j(dir, file);
    wr(target, staged);
    fs.utimesSync(target, then, then);
    H.git(dir, "add", "--", file);
    wr(target, edited);
    fs.utimesSync(target, then, then);
    fs.utimesSync(path.resolve(dir, H.git(dir, "rev-parse", "--git-path", "index")), then, then);
  }

  const archiveCycle = async (repo: string, dir: string, base: string, tree: string) => {
    await G.removeWorktree(repo, dir);
    await G.ensureWorktree(repo, dir, "moon/a-abc", base);
    await G.restoreCheckpoint(dir, tree);
  };

  it("handles racily-clean staged edits across save, review, and restore", async () => {
    const { dir, base } = await worktree();
    const before = await G.saveCheckpoint(dir, "refs/moonagentic/t/before");
    stageThenEdit(dir, "VERSION", "v2\n", "v3\n");
    const saved = await G.saveCheckpoint(dir, "refs/moonagentic/t/x");
    eq(H.git(dir, "cat-file", "-p", `${saved}:VERSION`), "v3");
    stageThenEdit(dir, "VERSION", "v1\n", "v9\n");
    eq(
      (await G.reviewChanges(dir, base)).files.map((f) => f.path),
      ["VERSION"],
    );
    await G.restoreCheckpoint(dir, before);
    eq(rd(dir, "VERSION"), "v1\n");
  });

  it("preserves exact bytes under core.autocrlf, .gitattributes, staged files, and bulk/binary writes", async () => {
    const a = await worktree({
      "README.md": "x\n",
      ".gitattributes": "*.sh text eol=crlf\nattr.txt text eol=lf\n",
    });
    H.git(a.repo, "config", "core.autocrlf", "true");
    const script = "#!/bin/sh\necho hi\n";
    const crlf = Buffer.from("a\r\nb\r\n");
    wr(j(a.dir, "run.sh"), script);
    wr(j(a.dir, "attr.txt"), crlf);
    wr(j(a.dir, "staged.txt"), crlf);
    H.git(a.dir, "add", "staged.txt");
    const tree = await G.saveCheckpoint(a.dir, "refs/moonagentic/t/archive", true);
    await archiveCycle(a.repo, a.dir, a.base, tree);
    eq(rd(a.dir, "run.sh"), script);
    eq(
      [fs.readFileSync(j(a.dir, "attr.txt")), fs.readFileSync(j(a.dir, "staged.txt"))],
      [crlf, crlf],
    );
    eq(await G.matchesCheckpoint(a.dir, tree, true), true);
    const b = await worktree();
    H.git(b.repo, "config", "core.autocrlf", "true");
    const files = new Map<string, Buffer>();
    for (let n = 0; n < 60; n++) {
      files.set(
        `notes/${n}.txt`,
        Buffer.from(n % 2 ? `ligne ${n}\r\nfin\r\n` : `ligne ${n}\nfin\n`),
      );
    }
    const big = Array.from({ length: 30_000 }, (_, n) => "x".repeat(n % 37)).join("\n");
    files.set("big.txt", Buffer.from(big));
    files.set("image.bin", Buffer.from([0, 10, 13, 10, 255, 0, 13]));
    fs.mkdirSync(j(b.dir, "notes"));
    for (const [file, bytes] of files) wr(j(b.dir, file), bytes);
    const t2 = await G.saveCheckpoint(b.dir, "refs/moonagentic/t/before");
    fs.rmSync(j(b.dir, "notes"), { recursive: true });
    fs.rmSync(j(b.dir, "big.txt"));
    fs.rmSync(j(b.dir, "image.bin"));
    await G.restoreCheckpoint(b.dir, t2);
    for (const [file, bytes] of files) eq(fs.readFileSync(j(b.dir, file)), bytes);
    eq(await G.matchesCheckpoint(b.dir, t2), true);
  });

  it("handles skip-worktree edits/sparse-checkout and assume-unchanged edits/deletions", async () => {
    const { repo, dir, base } = await worktree({
      "README.md": "x\n",
      "config.local.json": "defaults\n",
      "generated.txt": "v1\n",
      "marked.txt": "v1\n",
      "far/away.txt": "v1\n",
    });
    H.git(dir, "update-index", "--skip-worktree", "config.local.json", "far/away.txt");
    wr(j(dir, "config.local.json"), "my local settings\n");
    fs.rmSync(j(dir, "far"), { recursive: true });
    H.git(dir, "update-index", "--assume-unchanged", "generated.txt", "marked.txt");
    wr(j(dir, "generated.txt"), "v2, by the agent\n");
    fs.rmSync(j(dir, "marked.txt"));
    const tree = await G.saveCheckpoint(dir, "refs/moonagentic/t/archive", true);
    const listed = H.git(dir, "ls-tree", "-r", "--name-only", tree).split("\n");
    expect(listed).not.toContain("marked.txt");
    expect(listed).toContain("far/away.txt");
    await archiveCycle(repo, dir, base, tree);
    eq(rd(dir, "config.local.json"), "my local settings\n");
    eq([rd(dir, "generated.txt"), ex(dir, "marked.txt")], ["v2, by the agent\n", false]);
  });

  it("guards missing .git, empty diff context, nested ignored repos, isGitRepoAsync, and deferDelete", async () => {
    const home = cleanup.dir("moonagentic-git-");
    H.initGitRepo(home, { "tracked.txt": "main\n", ".gitignore": "data/\n" });
    const hBase = H.git(home, "rev-parse", "HEAD");
    const hDir = j(home, "data", "worktrees", "abc");
    await G.ensureWorktree(home, hDir, "moon/a-abc", hBase);
    wr(j(hDir, "tracked.txt"), "by the thread\n");
    const hTree = await G.saveCheckpoint(hDir, "refs/moonagentic/t/before");
    H.writeFiles(home, { "tracked.txt": "main, edited\n", "notes.txt": "user notes\n" });
    fs.rmSync(j(hDir, ".git"));
    const refused = "n'est plus une copie de travail git à lui";
    await rej(G.saveCheckpoint(hDir, "refs/moonagentic/t/after"), refused);
    await rej(G.reviewChanges(hDir, hBase), refused);
    await rej(G.restoreCheckpoint(hDir, hTree), refused);
    eq([rd(home, "tracked.txt"), ex(home, "notes.txt")], ["main, edited\n", true]);
    eq(H.git(home, "diff", "--cached", "--name-only"), "");
    const { repo, dir, base } = await worktree({
      "notes.md": "titre\n\nancien\n",
      ".gitignore": "node_modules/\n",
    });
    H.git(repo, "config", "diff.suppressBlankEmpty", "true");
    wr(j(dir, "notes.md"), "titre\n\nnouveau\n");
    const lines = (await G.reviewChanges(dir, base)).files[0]!.patch.split("\n").slice(1, 5);
    eq(lines, [" titre", " ", "-ancien", "+nouveau"]);
    const plain = cleanup.dir("moonagentic-plain-");
    eq([G.isGitRepo(repo), await G.isGitRepoAsync(repo)], [true, true]);
    eq([G.isGitRepo(plain), await G.isGitRepoAsync(plain)], [false, false]);
    const nested = j(dir, "node_modules", "scope", "cloned");
    fs.mkdirSync(nested, { recursive: true });
    H.git(nested, "init", "-q", "-b", "main");
    wr(j(nested, "index.js"), "export default 1;\n");
    const reNested = /autre dépôt git \(node_modules\/scope\/cloned\)/;
    await rej(G.saveCheckpoint(dir, "refs/moonagentic/t/archive", true), reNested);
    const deferred: Promise<void>[] = [];
    await G.removeWorktree(repo, dir, { deferDelete: (_name, done) => void deferred.push(done) });
    eq(ex(dir), false);
    expect(H.git(repo, "worktree", "list")).not.toContain(path.basename(dir));
    await Promise.all(deferred);

    await expect(G.reviewChanges(j(plain, "absent"), base)).rejects.toThrow();
    eq(await G.syncTarget(plain, "main"), "main");
  });

  it("guards syncWithBranch against unfinished merges (#364), supports git mv/rm & committed deletions in ship (#369, #385), handles ..secret paths (#395), and registers dropWorktree before rename (#396)", async () => {
    // #395: isSameOrInside accepts direct children whose names begin with '..'.
    const parent = cleanup.dir("moonagentic-dotdot-");
    const dotChild = j(parent, "..secret");
    fs.mkdirSync(dotChild, { recursive: true });
    wr(j(dotChild, "a.txt"), "inside\n");
    eq(G.isSameOrInside(dotChild, parent), true);
    eq(G.isSameOrInside(j(dotChild, "a.txt"), parent), true);
    eq(G.isSameOrInside(path.dirname(parent), parent), false);
    eq(G.isSameOrInside(j(path.dirname(parent), "..outside"), parent), false);

    // #364: syncWithBranch refuses to run when MERGE_HEAD already exists and keeps staged work intact.
    const syncRoot = cleanup.dir("moonagentic-sync-");
    const { repo: syncRepo } = H.initGitRepoWithRemote(syncRoot, {
      "shared.txt": "base\n",
      "staged.txt": "v1\n",
    });
    H.git(syncRepo, "checkout", "-q", "-b", "other");
    wr(j(syncRepo, "shared.txt"), "from-other\n");
    H.git(syncRepo, "commit", "-q", "-am", "other edit");
    H.git(syncRepo, "checkout", "-q", "main");
    wr(j(syncRepo, "shared.txt"), "from-main\n");
    H.git(syncRepo, "commit", "-q", "-am", "main edit");
    // Leave an unfinished merge (MERGE_HEAD present) plus a staged file.
    try {
      H.git(syncRepo, "merge", "--no-ff", "other");
    } catch {
      /* expected conflict */
    }
    wr(j(syncRepo, "staged.txt"), "kept-by-user\n");
    H.git(syncRepo, "add", "staged.txt");
    await rej(G.syncWithBranch(syncRepo, "other", "sync"), /fusion n'est pas terminée|conflit/i);
    // Pre-existing MERGE_HEAD and staged file must still be there (never aborted!).
    eq(ex(syncRepo, ".git", "MERGE_HEAD"), true);
    eq(rd(syncRepo, "staged.txt"), "kept-by-user\n");

    // #369 & #385: ship() with files handles `git mv`, `git rm`, and already-committed deletions.
    const shipRoot = cleanup.dir("moonagentic-ship-");
    const { repo: shipRepo, remote: shipRemote } = H.initGitRepoWithRemote(shipRoot, {
      "a.txt": "alpha\n",
      "b.txt": "beta\n",
      "d.txt": "delta\n",
      "vieux.txt": "old\n",
    });
    const baseSha = H.git(shipRepo, "rev-parse", "HEAD");
    const wt = j(shipRoot, "wt");
    await G.ensureWorktree(shipRepo, wt, "moon/ship-fix", baseSha);

    // 1. `git mv a.txt c.txt` while `b.txt` has unselected edits.
    H.git(wt, "mv", "a.txt", "c.txt");
    wr(j(wt, "b.txt"), "unselected-edit\n");
    const mvRes = await G.ship(wt, {
      branch: "moon/ship-fix",
      base: baseSha,
      baseBranch: "main",
      message: "rename a to c",
      pr: false,
      title: "Rename",
      files: ["a.txt", "c.txt"],
    });
    expect(mvRes.commit).toBeTruthy();
    eq(H.git(wt, "show", "--name-status", "--format=", "HEAD").trim(), "R100\ta.txt\tc.txt");
    eq(rd(wt, "b.txt"), "unselected-edit\n");
    eq(H.git(wt, "status", "--porcelain").trim(), "M b.txt");

    // 2. `git rm d.txt` while `b.txt` is staged (must not commit b.txt).
    H.git(wt, "add", "b.txt");
    H.git(wt, "rm", "-q", "d.txt");
    const rmRes = await G.ship(wt, {
      branch: "moon/ship-fix",
      base: baseSha,
      baseBranch: "main",
      message: "remove d",
      pr: false,
      title: "Remove d",
      files: ["d.txt"],
    });
    expect(rmRes.commit).toBeTruthy();
    eq(H.git(wt, "show", "--name-status", "--format=", "HEAD").trim(), "D\td.txt");
    eq(H.git(wt, "status", "--porcelain").trim(), "M  b.txt");
    H.git(wt, "checkout", "HEAD", "--", "b.txt");

    // 3. Already-committed deletion (`vieux.txt`): shipping with only `["vieux.txt"]` succeeds
    //    without creating a new commit and still pushes the branch.
    H.git(wt, "rm", "-q", "vieux.txt");
    H.git(wt, "commit", "-q", "-m", "delete vieux");
    const beforeHead = H.git(wt, "rev-parse", "HEAD");
    const delRes = await G.ship(wt, {
      branch: "moon/ship-fix",
      base: baseSha,
      baseBranch: "main",
      message: "push already deleted",
      pr: false,
      title: "Push deleted",
      files: ["vieux.txt"],
    });
    eq(delRes.commit, undefined);
    eq(H.git(shipRemote, "rev-parse", "refs/heads/moon/ship-fix"), beforeHead);

    // Truly nonexistent path still throws.
    await rej(
      G.ship(wt, {
        branch: "moon/ship-fix",
        base: baseSha,
        baseBranch: "main",
        message: "bogus",
        pr: false,
        title: "Bogus",
        files: ["jamais-existe.txt"],
      }),
      /Aucun des fichiers choisis/,
    );

    // #396: dropWorktree registers trashName via deferDelete BEFORE renaming the worktree.
    let existedWhenRegistered = false;
    let registeredName = "";
    const deferred: Promise<void>[] = [];
    await G.removeWorktree(shipRepo, wt, {
      deferDelete: (trashName, done) => {
        registeredName = trashName;
        existedWhenRegistered = ex(wt);
        deferred.push(done);
      },
    });
    eq(existedWhenRegistered, true);
    expect(registeredName.startsWith(".removing-")).toBe(true);
    await Promise.all(deferred);
    eq(ex(wt), false);
  });
});

describe("checkpoint previews and per-file recovery", () => {
  async function trackedLines(ending: "lf" | "crlf", prepare?: (repo: string) => void) {
    const { hub, open, ws, store, repo } = repository();
    H.git(repo, "config", "core.autocrlf", "false");
    H.git(repo, "config", "core.safecrlf", "false");
    wr(j(repo, ".gitattributes"), "*.md text eol=" + ending + "\n");
    H.git(repo, "add", ".gitattributes");
    prepare?.(repo);
    H.git(repo, "commit", "-m", "Define the checkout conversion");
    const id = await open();
    const dir = ws(id).path;
    const item = store.listItems(id).find((m) => m.kind === "user")!;
    const client = new H.TestClient();
    const preview = async (turn = true) => {
      await hub.handle(client, {
        type: "thread.restorePreview",
        threadId: id,
        requestId: "p",
        ...(turn ? { source: { kind: "turn" as const, itemId: item.id } } : {}),
      });
      const msg = client.messages.at(-1)!;
      if (msg.type !== "restorePreview") throw new Error(msg.type);
      return msg.preview;
    };
    const restore = (p: Awaited<ReturnType<typeof preview>>) =>
      hub.handle(client, {
        type: "thread.restoreFiles",
        threadId: id,
        requestId: "r",
        expected: p.expected!,
        source: p.source!,
        paths: ["README.md"],
      });
    return { preview, restore, dir, id, hub, client, item };
  }

  it("detects an edit made after the preview even when Git removes the only changed bytes", async () => {
    const { dir, preview, restore } = await trackedLines("lf");
    wr(j(dir, "README.md"), "local\n");
    const base = await preview();
    wr(j(dir, "README.md"), "local\r\n");
    await rej(restore(base), "changé");
    eq(rd(dir, "README.md"), "local\r\n");
    eq((await preview(false)).copies, []);
  });

  it("can recover just a line-ending change and refuses incomplete copies", async () => {
    const { dir, preview, restore, id } = await trackedLines("lf");
    const file = j(dir, "README.md");
    wr(file, "local\r\n");
    await restore(await preview());
    wr(file, "local\n");
    const copy = await preview(false);
    expect(copy.files.map((f) => f.path)).toEqual(["README.md"]);
    await restore(copy);
    eq(rd(file), "local\r\n");
    const next = await preview(false);
    H.git(dir, "update-ref", "-d", `refs/moonagentic/${id}/bytes-${next.copies[0]}`);
    await rej(restore(next), "incomplète");
    eq(rd(file), "local\r\n");
  });
  it.each(["lf", "crlf"] as const)(
    "recovers exact bytes of an already tracked file across Git eol=%s",
    async (ending) => {
      const { dir, preview, restore } = await trackedLines(ending);
      const file = j(dir, "README.md");
      wr(file, "index\n");
      H.git(dir, "add", "README.md");
      const index = H.git(dir, "write-tree");
      const local = "A\r\nB\nC\r\n";
      wr(file, local);
      await restore(await preview());
      expect(rd(file).replaceAll("\r\n", "\n")).toBe("# Demo\nune ligne\n");
      eq(H.git(dir, "write-tree"), index);
      const copy = await preview(false);
      await restore(copy);
      eq(rd(file), local);
      eq(H.git(dir, "write-tree"), index);
    },
  );

  for (let i = 0; i < (process.env.MOON_RESTORE_SWEEP ? 12 : 1); i++) {
    it(`keeps unselected bytes and staging intact, rechecks drift, restores renamed and binary files and recovers the index (#${i + 1})`, async () => {
      const { hub, open, ws, store, userTexts } = repository();
      const id = await open("Un");
      const dir = ws(id).path;
      const binary = Buffer.from([0, 5, 9, i, 13, 10, 9, 65, 255]);
      const keep = Buffer.from([0, i, 128, 255, 1, 13, 10]);
      wr(j(dir, "ancien nom.txt"), "exact\r\n");
      wr(j(dir, "image.bin"), binary);
      wr(j(dir, "index.txt"), "point de retour\n");
      hub.send(id, "Deux");
      await hub.whenIdle(id);
      const item = store
        .listItems(id)
        .filter((m) => m.kind === "user")
        .at(-1)!;
      const source = { kind: "turn", itemId: item.id } as const;
      const client = new H.TestClient();
      const preview = async (turn = true) => {
        await hub.handle(client, {
          type: "thread.restorePreview",
          threadId: id,
          requestId: "p",
          ...(turn ? { source } : {}),
        });
        const reply = client.messages.at(-1)!;
        if (reply.type !== "restorePreview") throw new Error(reply.type);
        return reply.preview;
      };
      const again = async (p: Awaited<ReturnType<typeof preview>>, paths: string[]) =>
        hub.handle(client, {
          type: "thread.restoreFiles",
          threadId: id,
          requestId: "s",
          expected: p.expected!,
          source: p.source!,
          paths,
        });
      const read = (name: string) => fs.readFileSync(j(dir, name));
      const index = () => H.git(dir, "write-tree");
      fs.renameSync(j(dir, "ancien nom.txt"), j(dir, "nouveau nom.txt"));
      wr(j(dir, "intact.bin"), keep);
      wr(j(dir, "image.bin"), Buffer.from([0, 255, 1, 2]));
      wr(j(dir, "index.txt"), "index\n");
      H.git(dir, "add", "index.txt");
      wr(j(dir, "index.txt"), "local\n");
      const before = await preview();
      expect(before.files.find((f) => f.path === "index.txt")).toMatchObject({
        local: true,
        inIndex: true,
      });
      expect(before.files.find((f) => f.path === "image.bin")?.binary).toBe(true);
      expect(before.files.find((f) => f.path === "ancien nom.txt")?.from).toBe("nouveau nom.txt");
      wr(j(dir, "tardif.txt"), "arrivé après l’aperçu\n");
      await rej(again(before, ["image.bin"]), "changé");
      const next = await preview();
      H.git(dir, "add", "tardif.txt");
      await rej(
        hub.handle(client, {
          type: "thread.restore",
          threadId: id,
          requestId: "stale",
          expected: next.expected!,
          itemId: item.id,
        }),
        "changé",
      );
      eq(userTexts(id), ["Un", "Deux"]);
      const staged = index();
      const paths = ["image.bin", "nouveau nom.txt", "ancien nom.txt", "index.txt"];
      await again(await preview(), paths);
      eq(read("image.bin"), binary);
      eq(read("intact.bin"), keep);
      eq(index(), staged);
      eq(read("ancien nom.txt").toString(), "exact\r\n");
      eq(ex(dir, "nouveau nom.txt"), false);
      eq(rd(dir, "index.txt"), "point de retour\n");
      eq(userTexts(id), ["Un", "Deux"]);
      const recovery = await preview(false);
      expect(recovery.source?.kind).toBe("copy");
      await again(recovery, paths);
      eq(read("intact.bin"), keep);
      eq(read("image.bin"), Buffer.from([0, 255, 1, 2]));
      eq(read("nouveau nom.txt").toString(), "exact\r\n");
      eq(rd(dir, "index.txt"), "local\n");
      eq(index(), staged);
      wr(j(dir, ".gitignore"), "carnet.secret\n");
      wr(j(dir, "carnet.secret"), "hors Git\n");
      const full = await preview();
      await hub.handle(client, {
        type: "thread.restore",
        threadId: id,
        requestId: "r",
        expected: full.expected!,
        itemId: item.id,
      });
      eq(userTexts(id), ["Un"]);
      eq(rd(dir, "carnet.secret"), "hors Git\n");
      const copy = await preview(false);
      expect(copy.files.map((f) => f.path)).not.toContain("carnet.secret");
      expect(copy.files.find((f) => f.path === "index.txt")?.nextIndex).toContain(":");
      await again(
        copy,
        copy.files.map((f) => f.path),
      );
      eq(rd(dir, "carnet.secret"), "hors Git\n");
      eq(index(), staged);
      eq(read("intact.bin"), keep);
      eq(rd(dir, "index.txt"), "local\n");
      eq(rd(dir, "tardif.txt"), "arrivé après l’aperçu\n");
      eq(userTexts(id), ["Un"]);
    });
  }

  it("goes back over more files than the preview lists, and says how many it leaves out", async () => {
    // Tracked files taken away, not new ones: each step would read them all again, which
    // takes Windows a while.
    const many = Array.from({ length: 1001 }, (_, i) => `many/${String(i).padStart(4, "0")}.txt`);
    const { dir, preview, id, hub, client, item } = await trackedLines("lf", (repo) => {
      const blob = H.git(repo, "rev-parse", "HEAD:README.md");
      const input = many.map((file) => `100644 ${blob}\t${file}\n`).join("");
      execFileSync("git", ["update-index", "--index-info"], { cwd: repo, input });
    });
    expect(ex(dir, many.at(-1)!)).toBe(true);
    fs.rmSync(j(dir, "many"), { recursive: true });
    wr(j(dir, "new.txt"), "new\n");
    const shown = await preview();
    expect([shown.files.length, shown.omitted]).toEqual([1000, 2]);
    await hub.handle(client, {
      type: "thread.restore",
      requestId: "all",
      threadId: id,
      itemId: item.id,
      expected: shown.expected!,
    });
    expect([many.filter((file) => ex(dir, file)).length, ex(dir, "new.txt")]).toEqual([
      1001,
      false,
    ]);
    // All of them are in the copy kept first, not only those the preview showed.
    const copy = await preview(false);
    expect([copy.files.length, copy.omitted]).toEqual([1000, 2]);
  });

  it("handles file/directory replacement, blocks ignored and empty untracked dirs, replays pending restores idempotently, and preserves ACP session on stale restore", async () => {
    const { hub, open, restart, ws, store } = repository();
    const id = await open("Un");
    const dir = ws(id).path;
    const client = new H.TestClient();
    const preview = async (itemId: string) => {
      await hub.handle(client, {
        type: "thread.restorePreview",
        threadId: id,
        requestId: "p",
        source: { kind: "turn", itemId },
      });
      const reply = client.messages.at(-1)!;
      if (reply.type !== "restorePreview") throw new Error(reply.type);
      return reply.preview;
    };
    const restoreFiles = (p: Awaited<ReturnType<typeof preview>>, paths: string[]) =>
      hub.handle(client, {
        type: "thread.restoreFiles",
        threadId: id,
        requestId: "rf",
        expected: p.expected!,
        source: p.source!,
        paths,
      });

    // 1. Tracked file <-> directory replacements both directions.
    wr(j(dir, "swap"), "plain file\n");
    fs.mkdirSync(j(dir, "dir"));
    wr(j(dir, "dir", "bar.ts"), "export const x = 1;\n");
    hub.send(id, "Deux");
    await hub.whenIdle(id);
    const turn2 = store
      .listItems(id)
      .filter((m) => m.kind === "user")
      .at(-1)!;
    // Replace file `swap` with tracked dir `swap/bar.ts`, and dir `dir` with file `dir`.
    fs.rmSync(j(dir, "swap"));
    fs.mkdirSync(j(dir, "swap"));
    wr(j(dir, "swap", "bar.ts"), "export const swapped = true;\n");
    fs.rmSync(j(dir, "dir"), { recursive: true });
    wr(j(dir, "dir"), "now a file\n");
    const pSwap = await preview(turn2.id);
    await rej(restoreFiles(pSwap, ["swap"]), /Sélectionne aussi les fichiers remplacés/);
    await restoreFiles(
      pSwap,
      pSwap.files.map((f) => f.path),
    );
    eq(rd(dir, "swap"), "plain file\n");
    eq(rd(dir, "dir", "bar.ts"), "export const x = 1;\n");

    // 2. Ignored file or empty untracked subdir inside a dir being replaced by a file must be refused.
    wr(j(dir, ".gitignore"), "ignored.tmp\n");
    fs.rmSync(j(dir, "swap"));
    fs.mkdirSync(j(dir, "swap"));
    wr(j(dir, "swap", "ignored.tmp"), "secret\n");
    await rej(preview(turn2.id), /ignoré|dossier/i);
    fs.rmSync(j(dir, "swap", "ignored.tmp"));
    fs.mkdirSync(j(dir, "swap", "empty"));
    await rej(preview(turn2.id), /ignoré|dossier/i);
    fs.rmSync(j(dir, "swap"), { recursive: true });
    wr(j(dir, "swap"), "plain file\n");
    fs.rmSync(j(dir, ".gitignore"));

    // 3. Stale restoreFiles and stale restore preserve saved ACP session ID and leave no phantom recovery copies.
    hub.send(id, "Trois");
    await hub.whenIdle(id);
    const copiesCount = async () => {
      await hub.handle(client, {
        type: "thread.restorePreview",
        threadId: id,
        requestId: "pc",
      });
      const reply = client.messages.at(-1)!;
      if (reply.type !== "restorePreview") throw new Error(reply.type);
      return reply.preview.copies.length;
    };
    const copiesBefore = await copiesCount();
    const savedSession = store.getSessionId(id);
    expect(savedSession).toBeTruthy();
    const pStale = await preview(turn2.id);
    wr(j(dir, "drift.txt"), "drift\n");
    await rej(restoreFiles(pStale, ["swap"]), "changé");
    eq(store.getSessionId(id), savedSession);
    eq(await copiesCount(), copiesBefore);
    const pStaleFull = await preview(turn2.id);
    wr(j(dir, "drift.txt"), "drift2\n");
    await rej(
      hub.handle(client, {
        type: "thread.restore",
        threadId: id,
        requestId: "rf2",
        expected: pStaleFull.expected!,
        itemId: turn2.id,
      }),
      "changé",
    );
    eq(store.getSessionId(id), savedSession);
    eq(await copiesCount(), copiesBefore);
    fs.rmSync(j(dir, "drift.txt"));

    // 4. Idempotent crash-recovery replay: restoreSelectedPaths already mutated disk (and deleted untracked extra.txt) before crash.
    wr(j(dir, "swap"), "modified before crash\n");
    wr(j(dir, "extra.txt"), "untracked before crash\n");
    const pReplay = await preview(turn2.id);
    if (turn2.kind !== "user" || !turn2.checkpoint) throw new Error("no checkpoint");
    const workRef = await G.saveCheckpoint(dir, `refs/moonagentic/${id}/replay-work`);
    const indexRef = H.git(dir, "write-tree");
    const checked = {
      work: workRef,
      index: indexRef,
      nextIndex: indexRef,
      workPaths: ["swap", "extra.txt"],
      indexPaths: [] as string[],
    };
    await G.restoreSelectedPaths(
      dir,
      { ...checked, target: turn2.checkpoint },
      checked.workPaths,
      checked.indexPaths,
      false,
    );
    eq([rd(dir, "swap"), ex(dir, "extra.txt")], ["plain file\n", false]);
    // Simulate crash before `applied: true` and timeline cut were persisted.
    store.setSetting("pendingRestores", {
      [id]: { itemId: turn2.id, tree: turn2.checkpoint, checked },
    });
    const nextHub = await restart();
    await nextHub.recovered;
    eq(
      [
        rd(dir, "swap"),
        ex(dir, "extra.txt"),
        store.getSetting("pendingRestores", {}),
        store.listItems(id).filter((i) => i.kind === "user").length,
      ],
      ["plain file\n", false, {}, 1],
    );
    expect(pReplay.expected).toBeTruthy();
  });
});

describe("independent variants", () => {
  for (let i = 0; i < (process.env.MOON_VARIANTS_SWEEP ? 12 : 1); i++) {
    it(`creates two unsent variants, isolates files at the third request, and deletes only one (#${i + 1})`, async () => {
      const { hub, open, ws, store, repo, root } = repository();
      const id = await open("Un");
      const dir = ws(id).path;
      const client = new H.TestClient();
      hub.send(id, "Deux");
      await hub.whenIdle(id);
      const bytes = Buffer.from([0x00, 0x04, 0xff, i]);
      wr(j(dir, "version.bin"), bytes);
      hub.send(id, "Trois");
      await hub.whenIdle(id);
      hub.send(id, "Quatre");
      await hub.whenIdle(id);
      const items = store.listItems(id);
      const source = items.filter((t) => t.kind === "user")[2]!;
      expect(source.checkpoint).toBeTruthy();
      const create = async (
        title: string,
        base: "blank" | "checkpoint" = "checkpoint",
        itemId = source.id,
      ) => {
        await hub.handle(client, {
          type: "thread.variant",
          threadId: id,
          itemId,
          requestId: title,
          title,
          base,
        });
        const result = client.messages.at(-1)!;
        if (result.type !== "created") throw new Error(result.type);
        const v = store.getThread(result.id)!;
        expect(v.variant).toEqual({ threadId: id, itemId: source.id, base });
        expect([
          v.permissionMode,
          v.status,
          store.getSessionId(v.id),
          store.listItems(v.id),
        ]).toEqual(["supervised", "idle", null, []]);
        return v;
      };
      wr(j(dir, "version.bin"), "version 4");
      H.git(dir, "add", "version.bin");
      wr(j(dir, "version.bin"), "état local");
      wr(j(repo, "intact"), "personnel");
      const index = H.git(dir, "write-tree");
      const a = await create("A");
      const b = await create("B");
      const cwdA = ws(a.id).path,
        cwdB = ws(b.id).path;
      eq(new Set([cwdA, cwdB, dir, repo]).size, 4);
      eq(fs.readFileSync(j(cwdA, "version.bin")), bytes);
      eq(fs.readFileSync(j(cwdB, "version.bin")), bytes);
      wr(j(cwdA, "version.bin"), "A");
      wr(j(cwdB, "version.bin"), "B");
      await hub.deleteThread(a.id);
      eq(store.getThread(a.id), undefined);
      eq(rd(cwdB, "version.bin"), "B");
      eq(store.listItems(id), items);
      eq(rd(dir, "version.bin"), "état local");
      eq(rd(repo, "intact"), "personnel");
      eq(index, H.git(dir, "write-tree"));
      await rej(create("missing", "checkpoint", "missing"), "départ");
      const blank = await create("C", "blank");
      const folder = j(root, "variantes", blank.id);
      eq(fs.readdirSync(folder), []);
      wr(j(folder, "intact"), "autre");
      await hub.deleteThread(blank.id);
      eq(ex(folder), false);
      eq(rd(repo, "intact"), "personnel");
    });
  }
});
