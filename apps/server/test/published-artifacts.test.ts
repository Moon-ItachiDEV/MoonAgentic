import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { MAX_ARTIFACT_VERSIONS, type ServerMessage } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { createHttpServer } from "../src/http.ts";
import { ARTIFACT_HINT, type Client, HIGHLIGHT_HINT, Hub } from "../src/hub.ts";
import {
  fileSlug,
  MAX_ARTIFACTS_PER_THREAD,
  PublishedArtifacts,
} from "../src/published-artifacts.ts";
import { Store } from "../src/store.ts";
import { initGitRepo, lastTurnSaid, useCleanup, writeFiles } from "./helpers.ts";

const cleanup = useCleanup();
const htmlItem = (
  over: Partial<Parameters<PublishedArtifacts["publish"]>[0]> & { bytes: Buffer },
): Parameters<PublishedArtifacts["publish"]>[0] => ({
  threadId: "fil-1",
  title: "Maquette",
  kind: "html",
  ext: ".html",
  name: "maquette.html",
  ...over,
});

describe("PublishedArtifacts storage", () => {
  it("versions, prunes, guards kinds/ids/paths, enforces per-thread limits, and slugs titles", async () => {
    const dir = cleanup.dir("moonagentic-published-");
    const kept = new PublishedArtifacts(dir);
    const v1 = await kept.publish(htmlItem({ bytes: Buffer.from("<p>un</p>"), now: 1000 }));
    const id = v1.artifact.id;
    const v2 = await kept.publish(htmlItem({ id, bytes: Buffer.from("<p>deux</p>"), now: 2000 }));
    expect([v1.version.n, v2.version.n]).toEqual([1, 2]);
    const [f1, f2] = [await kept.versionFile("fil-1", id, 1), await kept.versionFile("fil-1", id)];
    expect([readFileSync(f1!.file, "utf8"), readFileSync(f2!.file, "utf8"), f2!.version.n]).toEqual(
      ["<p>un</p>", "<p>deux</p>", 2],
    );

    const img = {
      threadId: "fil-1",
      title: "x",
      kind: "image" as const,
      ext: ".png",
      name: "x.png",
      bytes: Buffer.from("png"),
    };
    await expect(kept.publish({ ...img, id })).rejects.toThrow("même type");
    await expect(kept.publish({ ...img, id: "inconnu" })).rejects.toThrow("n'existe pas");
    expect([
      await kept.versionFile("fil-2", id),
      await kept.versionFile("fil-1", "../fil-2"),
      await kept.list("../.."),
    ]).toEqual([undefined, undefined, []]);

    await Promise.all(
      Array.from({ length: MAX_ARTIFACT_VERSIONS }, (_, i) =>
        kept.publish(htmlItem({ id, bytes: Buffer.from(`<p>${i}</p>`) })),
      ),
    );
    const [only] = await kept.list("fil-1");
    expect([only!.versions.length, only!.versions[0]!.n, only!.versions.at(-1)!.n]).toEqual([
      MAX_ARTIFACT_VERSIONS,
      3,
      MAX_ARTIFACT_VERSIONS + 2,
    ]);
    expect((await kept.versionFile("fil-1", id, 1))?.version.n).toBe(MAX_ARTIFACT_VERSIONS + 2);
    expect(existsSync(path.join(dir, "fil-1", id, "1.html"))).toBe(false);

    await kept.forget("fil-1");
    expect([await kept.list("fil-1"), existsSync(path.join(dir, "fil-1"))]).toEqual([[], false]);

    // Per-thread limit under parallel publishes, plus accepting new version of existing artifact.
    const many = new PublishedArtifacts(cleanup.dir("moonagentic-published-many-"));
    const page = (i: number) =>
      htmlItem({ title: `Page ${i}`, name: `page-${i}.html`, bytes: Buffer.from(`<p>${i}</p>`) });
    for (let i = 0; i < MAX_ARTIFACTS_PER_THREAD - 3; i++) await many.publish(page(i));
    const res = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) => many.publish(page(1000 + i))),
    );
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect((await many.list("fil-1")).length).toBe(MAX_ARTIFACTS_PER_THREAD);
    expect(String(res.find((r) => r.status === "rejected")?.reason)).toContain(
      `déjà ${MAX_ARTIFACTS_PER_THREAD} artefacts`,
    );
    await expect(many.publish(page(9999))).rejects.toThrow("artifact_id");
    const [first] = await many.list("fil-1");
    await expect(
      many.publish(
        htmlItem({ id: first!.id, title: "n", name: "p.html", bytes: Buffer.from("<p>") }),
      ),
    ).resolves.toBeTruthy();

    expect([
      fileSlug("Maquette de l'accueil — v2"),
      fileSlug("¿¡!"),
      fileSlug("a".repeat(80)).length,
    ]).toEqual(["maquette-de-l-accueil-v2", "artefact", 60]);
  });
});

async function setup() {
  const root = cleanup.dir("moonagentic-publish-");
  const store = new Store(":memory:");
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
    homeDir: root,
  });
  const server = createHttpServer({ hub, token: "app-token" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.first(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await hub.close();
    store.close();
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sent: ServerMessage[] = [];
  const client: Client = { send: (m) => void sent.push(m) };
  const reply = async <T extends ServerMessage["type"]>(
    msg: Parameters<Hub["handle"]>[1],
    type: T,
  ) => {
    sent.length = 0;
    await hub.handle(client, msg);
    return sent.find((m) => m.type === type) as Extract<ServerMessage, { type: T }>;
  };
  const say = async (threadId: string, text: string) => {
    await hub.handle(client, { type: "thread.send", threadId, text });
    await hub.whenIdle(threadId);
  };
  const openThread = async (projectId: string, text: string) => {
    const id = hub.createThread({ projectId, agentId: "demo", permissionMode: "full", text });
    await hub.whenIdle(id);
    return id;
  };
  const lastReply = (id: string) => lastTurnSaid(store.listItems(id), "\n");
  const openLink = (threadId: string, artifactId: string, file = "x", version?: number) =>
    reply(
      {
        type: "artifacts.open",
        requestId: "o",
        threadId,
        path: file,
        artifactId,
        ...(version ? { version } : {}),
      },
      "artifactLink",
    );
  const publishFile = async (projectId: string, file: string) => {
    const tid = await openThread(projectId, `/publie Artefact = ${file}`);
    const { artifact_id } = JSON.parse(lastReply(tid)) as { artifact_id: string };
    const link = await openLink(tid, artifact_id);
    const at = (name: string) => origin + link.url.replace(/[^/]+$/, name);
    return { tid, artifact_id, at, status: async (name: string) => (await fetch(at(name))).status };
  };
  return {
    root,
    store,
    hub,
    origin,
    client,
    reply,
    say,
    openThread,
    lastReply,
    openLink,
    publishFile,
  };
}

describe("publish_artifact via Hub and HTTP", () => {
  it("publishes versions from discussions, serves CSP/CORS, prunes old versions, toggles hints/libraries, and deletes", async () => {
    const { root, store, hub, origin, client, reply, say, openThread, lastReply, openLink } =
      await setup();
    const disc = hub.discussionsProject();

    // ARTIFACT_HINT and HIGHLIGHT_HINT given once + artifactLibraries toggle broadcast.
    const hintId = await openThread(disc, "/consignes");
    expect(lastReply(hintId)).toBe(`${ARTIFACT_HINT}\n\n${HIGHLIGHT_HINT}`);
    await say(hintId, "/consignes");
    expect([lastReply(hintId), hub.snapshot().artifactLibraries]).toEqual([
      "Aucune consigne.",
      true,
    ]);
    const told: ServerMessage[] = [];
    const unsub = hub.connect({ send: (m) => void told.push(m) });
    await hub.handle(client, { type: "artifacts.setLibraries", on: false });
    expect([hub.artifactLibraries(), hub.snapshot().artifactLibraries]).toEqual([false, false]);
    expect(told).toContainEqual({ type: "artifactLibraries", on: false });
    unsub();

    // Publish v1 & v2, list, open latest & v1, check CSP/CORS & 404 sibling.
    const tid = await openThread(disc, "/publie Maquette de l'accueil");
    const { artifact_id, version } = JSON.parse(lastReply(tid)) as {
      artifact_id: string;
      version: number;
    };
    expect(version).toBe(1);
    expect(store.listItems(tid).find((i) => i.kind === "artifact")).toMatchObject({
      kind: "artifact",
      artifactId: artifact_id,
      title: "Maquette de l'accueil",
      artifactKind: "html",
      version: 1,
    });
    expect(existsSync(path.join(root, "artifacts", tid, artifact_id))).toBe(true);

    await say(tid, `/publie Maquette de l'accueil # ${artifact_id}`);
    expect(JSON.parse(lastReply(tid))).toMatchObject({ version: 2 });
    const listed = await reply({ type: "artifacts.list", requestId: "l" }, "artifacts");
    expect(listed.artifacts).toMatchObject([
      {
        id: artifact_id,
        title: "Maquette de l'accueil",
        path: "maquette-de-l-accueil.html",
        kind: "html",
        versions: [{ n: 1 }, { n: 2 }],
      },
    ]);
    const of = async (projectId: string) =>
      (await reply({ type: "artifacts.list", requestId: "l", projectId }, "artifacts")).artifacts;
    expect([
      (await of(disc)).length,
      await of(hub.createProject("autre", cleanup.dir("moonagentic-autre-"))),
    ]).toEqual([1, []]);

    const latest = await openLink(tid, artifact_id, "maquette-de-l-accueil.html");
    expect([latest.version, latest.versions?.map((v) => v.n)]).toEqual([2, [1, 2]]);
    expect(latest.url).toMatch(/\/maquette-de-l-accueil\.html$/);
    const page = await fetch(origin + latest.url, { headers: { origin: "null" } });
    expect([page.status, page.headers.get("access-control-allow-origin")]).toEqual([200, "*"]);
    expect(page.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts;/);
    expect(await page.text()).toContain("Version suivante");
    const first = await fetch(
      origin + (await openLink(tid, artifact_id, "maquette-de-l-accueil.html", 1)).url,
    );
    expect(await first.text()).toContain("Première version");
    expect((await fetch(origin + latest.url.replace(/[^/]+$/, "autre.css"))).status).toBe(404);

    // Pruning past MAX_ARTIFACT_VERSIONS falls back to latest when asking for v1; deleteThread removes dir.
    for (let i = 0; i < MAX_ARTIFACT_VERSIONS - 1; i++)
      await say(tid, `/publie Maquette de l'accueil # ${artifact_id}`);
    const fellBack = await openLink(tid, artifact_id, "x", 1);
    expect([fellBack.version, fellBack.versions?.length]).toEqual([
      MAX_ARTIFACT_VERSIONS + 1,
      MAX_ARTIFACT_VERSIONS,
    ]);
    await hub.deleteThread(tid);
    expect(existsSync(path.join(root, "artifacts", tid))).toBe(false);
  }, 90_000);

  it("deletes one or several artifacts: a published one with its versions, a branch file only from the list", async () => {
    const { root, store, hub, reply, say, lastReply } = await setup();
    const repo = path.join(root, "depot-sup");
    initGitRepo(repo, { "README.md": "# Démo\n" });
    const projectId = hub.createProject("depot-sup", repo);
    const tid = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Fais des pages",
    });
    await hub.whenIdle(tid);
    const dir = store.getThread(tid)!.workspace!.path;
    writeFiles(dir, {
      "maquette.html": "<p>maquette</p>",
      "page.html": "<p>page</p>",
      "autre.html": "<p>autre</p>",
    });
    await say(tid, "/publie Maquette = maquette.html");
    const { artifact_id } = JSON.parse(lastReply(tid)) as { artifact_id: string };
    const list = async () =>
      (await reply({ type: "artifacts.list", requestId: "l" }, "artifacts")).artifacts.map(
        (a) => a.title ?? a.path,
      );
    expect((await list()).sort()).toEqual(["Maquette", "autre.html", "page.html"]);

    // Nothing goes while one of them is in a locked project.
    const silent: Client = { send: () => undefined };
    await hub.handle(silent, { type: "lock.setPin", requestId: "pin", pin: "123456" });
    await hub.handle(silent, { type: "lock.project", requestId: "k", projectId });
    const both = [
      { threadId: tid, path: "maquette.html", artifactId: artifact_id },
      { threadId: tid, path: "page.html" },
    ];
    await expect(
      hub.handle(silent, { type: "artifacts.delete", requestId: "d0", items: both }),
    ).rejects.toThrow("verrouillé");
    await hub.handle(silent, {
      type: "lock.unlock",
      requestId: "u",
      projectId,
      pin: "123456",
    });
    expect((await list()).sort()).toEqual(["Maquette", "autre.html", "page.html"]);

    // Several at once: the reply is the list left. A thread deleted since is passed over.
    const left = await reply(
      {
        type: "artifacts.delete",
        requestId: "d1",
        items: [...both, { threadId: "fil-parti", path: "x.html", artifactId: "parti" }],
      },
      "artifacts",
    );
    expect(left.artifacts.map((a) => a.path)).toEqual(["autre.html"]);
    expect(existsSync(path.join(root, "artifacts", tid, artifact_id))).toBe(false);
    // The agent's own files stay in its branch: the published one's source is not listed again.
    expect(readFileSync(path.join(dir, "page.html"), "utf8")).toBe("<p>page</p>");
    expect(existsSync(path.join(dir, "maquette.html"))).toBe(true);
    // Its card in the thread now says it is gone.
    await expect(
      hub.handle(silent, {
        type: "artifacts.open",
        requestId: "o",
        threadId: tid,
        path: "x",
        artifactId: artifact_id,
      }),
    ).rejects.toThrow("n'existe plus");

    // Written again by the agent, a branch file is a new artifact.
    const later = new Date(Date.now() + 60_000);
    writeFileSync(path.join(dir, "page.html"), "<p>page 2</p>");
    utimesSync(path.join(dir, "page.html"), later, later);
    expect((await list()).sort()).toEqual(["autre.html", "page.html"]);

    // Concurrent deletions of distinct branch files keep both hidden (no lost update).
    writeFiles(dir, { "concurrent-a.html": "<p>a</p>", "concurrent-b.html": "<p>b</p>" });
    expect((await list()).sort()).toEqual([
      "autre.html",
      "concurrent-a.html",
      "concurrent-b.html",
      "page.html",
    ]);
    await Promise.all([
      hub.handle(silent, {
        type: "artifacts.delete",
        requestId: "dc1",
        items: [{ threadId: tid, path: "concurrent-a.html" }],
      }),
      hub.handle(silent, {
        type: "artifacts.delete",
        requestId: "dc2",
        items: [{ threadId: tid, path: "concurrent-b.html" }],
      }),
    ]);
    expect((await list()).sort()).toEqual(["autre.html", "page.html"]);

    // One alone, then none left.
    await reply(
      { type: "artifacts.delete", requestId: "d2", items: [{ threadId: tid, path: "page.html" }] },
      "artifacts",
    );
    expect(await list()).toEqual(["autre.html"]);
  }, 60_000);

  it("publishes project files with frozen referenced assets only, blocks escapes/ignored/siblings, and respects /lock", async () => {
    const ctx = await setup();
    const { root, store, hub, origin, reply, say, openThread, lastReply, openLink, publishFile } =
      ctx;

    // 1. Plain project folder + sibling CSS/JS + traversal/outside refusal + /lock hiding.
    const proj = path.join(root, "projet");
    writeFiles(proj, {
      "maquettes/accueil.html":
        '<link rel="stylesheet" href="a.css"><script src="app.js"></script>',
      "maquettes/a.css": "body { color: red }",
      "maquettes/app.js": "console.log(1)",
      "maquettes/.env": "SECRET=1",
      "notes.md": "# notes",
    });
    const elsewhere = cleanup.dir("moonagentic-ailleurs-");
    writeFileSync(path.join(elsewhere, "page.html"), "<p>dehors</p>");
    const p1 = hub.createProject("projet", proj);
    const tid = await openThread(p1, "/publie Accueil = maquettes/accueil.html");
    const { artifact_id } = JSON.parse(lastReply(tid)) as { artifact_id: string };
    writeFileSync(path.join(proj, "maquettes/accueil.html"), "<p>changé</p>");
    const link = await openLink(tid, artifact_id);
    expect(link.url).toMatch(/\/accueil\.html$/);
    const at = (f: string) => origin + link.url.replace(/accueil\.html$/, f);
    expect(await (await fetch(at("accueil.html"))).text()).toContain("a.css");
    expect(await (await fetch(at("a.css"))).text()).toContain("color: red");
    expect((await fetch(at("app.js"))).headers.get("content-type")).toBe(
      "text/javascript; charset=utf-8",
    );
    for (const f of [".env", "notes.md", "..%2Fnotes.md", "%2E%2E/notes.md"]) {
      expect((await fetch(at(f))).status, f).toBe(404);
    }
    for (const bad of [path.join(elsewhere, "page.html"), "notes.md", "maquettes/absente.html"]) {
      await say(tid, `/publie Dehors = ${bad}`);
      expect(lastReply(tid), bad).toContain("ne peut pas être publié");
    }
    expect(store.listItems(tid).filter((i) => i.kind === "artifact")).toHaveLength(1);
    expect(
      (await reply({ type: "artifacts.list", requestId: "l" }, "artifacts")).artifacts.map(
        (a) => a.title,
      ),
    ).toEqual(["Accueil"]);

    const silent: Client = { send: () => undefined };
    await hub.handle(silent, { type: "lock.setPin", requestId: "pin", pin: "123456" });
    await hub.handle(silent, { type: "lock.project", requestId: "k", projectId: p1 });
    expect(
      (await reply({ type: "artifacts.list", requestId: "l" }, "artifacts")).artifacts,
    ).toEqual([]);
    expect((await fetch(at("accueil.html"))).status).toBe(404);
    await hub.handle(silent, { type: "lock.unlock", requestId: "u", projectId: p1, pin: "123456" });

    // 2. Image & shared agent folder serve no siblings.
    const imgDir = path.join(root, "images");
    writeFiles(imgDir, { "photo.png": "png", "autre.png": "png", "rapport.pdf": "%PDF" });
    const imgProj = hub.createProject("images", imgDir);
    const imgPub = await publishFile(imgProj, "photo.png");
    expect([
      await imgPub.status("photo.png"),
      await imgPub.status("autre.png"),
      await imgPub.status("rapport.pdf"),
    ]).toEqual([200, 404, 404]);

    const shared = path.join(root, ".codex", "generated_images");
    writeFiles(shared, {
      "page.html": '<img src="autre.png">',
      "autre.png": "png d'un autre projet",
    });
    const shPub = await publishFile(imgProj, path.join(shared, "page.html"));
    expect([await shPub.status("page.html"), await shPub.status("autre.png")]).toEqual([200, 404]);

    // 3. Git repo serves only referenced assets (CSS @import/url, ESM import), skips gitignored, stays frozen.
    const repo = path.join(root, "depot");
    initGitRepo(repo, {
      ".gitignore": "config.local.js\ndist/\n",
      "index.html":
        '<link rel="stylesheet" href="css/a.css"><script type="module" src="app.mjs"></script><script src="config.local.js"></script><img src="./img/logo.png"><img src="../dehors.png">',
      "css/a.css": "@import url('b.css'); body { background: url(\"../img/fond.png\") }",
      "css/b.css": "p { color: red }",
      "app.mjs": 'import { x } from "./lib.mjs"; import("./plus.mjs");',
      "lib.mjs": "export const x = 1;",
      "plus.mjs": "export default 2;",
      "img/logo.png": "png",
      "img/fond.png": "png",
      "autre.js": "pas nommé",
    });
    writeFiles(repo, { "config.local.js": "const SECRET = 1;", "dist/bundle.js": "ignoré" });
    writeFileSync(path.join(root, "dehors.png"), "png");
    const repoPub = await publishFile(hub.createProject("depot", repo), "index.html");
    const okFiles = [
      "index.html",
      "css/a.css",
      "css/b.css",
      "img/logo.png",
      "img/fond.png",
      "app.mjs",
      "lib.mjs",
      "plus.mjs",
    ];
    for (const ok of okFiles) expect(await repoPub.status(ok), ok).toBe(200);
    for (const no of ["config.local.js", "dist/bundle.js", "autre.js", "README.md", ".gitignore"]) {
      expect(await repoPub.status(no), no).toBe(404);
    }
    writeFileSync(path.join(repo, "css/b.css"), "p { color: blue }");
    rmSync(path.join(repo, "img/logo.png"));
    expect(await (await fetch(repoPub.at("css/b.css"))).text()).toBe("p { color: red }");
    expect(await repoPub.status("img/logo.png")).toBe(200);
  }, 60_000);
});
