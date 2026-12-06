// « Artefacts »: what of the threads' own branches is listed, and what an address serves.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import {
  ARTIFACT_LINK_TTL_MS,
  ArtifactLinks,
  artifactKind,
  artifactUrl,
  findArtifacts,
} from "../src/artifacts.ts";
import { createHttpServer } from "../src/http.ts";
import { Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { canLink } from "./can-link.ts";
import { git, initGitRepo, TestClient, useCleanup, writeFiles } from "./helpers.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const BASE_REPO = {
  "README.md": "# Demo\n",
  "docs/ancien.html": "<p>avant</p>\n",
  "docs/style.css": "p { color: red }\n",
  ".gitignore": "dist/\n.env\n",
};

/** Files an agent might leave: a page, an image, a PDF, and some that are not artifacts. */
function makeFiles(dir: string) {
  writeFiles(dir, {
    "docs/maquette.html": '<link rel="stylesheet" href="style.css">',
    "docs/ancien.html": "<p>après</p>\n",
    "rapport.pdf": "%PDF-1.4\n",
    "notes.md": "# notes\n",
    "dist/bundle.html": "<p>ignoré</p>",
    ".env": "SECRET=1\n",
  });
  writeFileSync(path.join(dir, "capture.png"), PNG);
}

describe("artifacts", { timeout: 40_000 }, () => {
  const cleanup = useCleanup();
  let root: string;
  let hub: Hub;
  let store: Store;
  let projectId: string;
  let threadId: string;
  let dir: string;

  beforeAll(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-artefacts-"));
    const repo = path.join(root, "repo");
    initGitRepo(repo, BASE_REPO);
    store = new Store(":memory:");
    hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(root, "worktrees"),
    });
    projectId = hub.createProject("demo", repo);
    threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Fais une page",
    });
    await hub.whenIdle(threadId);
    dir = store.getThread(threadId)!.workspace!.path;
    makeFiles(dir);
    // One committed in the branch counts as much as one not committed yet.
    git(dir, "add", "rapport.pdf");
    git(dir, "commit", "-q", "-m", "rapport");
  });

  afterAll(async () => {
    await hub?.close();
    store?.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("knows its kinds by extension", () => {
    for (const [file, kind] of [
      ["a/b.HTML", "html"],
      ["x.svg", "image"],
      ["x.webp", "image"],
      ["doc.pdf", "pdf"],
      ["notes.md", undefined],
      ["Makefile", undefined],
    ] as const) {
      expect(artifactKind(file), file).toBe(kind);
    }
  });

  it("lists pages, images and PDFs changed in a thread's branch, filters by project, and hides locked or archived work", async () => {
    const { artifacts, capped } = await findArtifacts(store.listThreads());
    expect(capped).toBe(false);
    expect(artifacts.map((a) => a.path).sort()).toEqual([
      "capture.png",
      "docs/ancien.html",
      "docs/maquette.html",
      "rapport.pdf",
    ]);
    const png = artifacts.find((a) => a.path === "capture.png")!;
    expect(png).toMatchObject({ threadId, projectId, kind: "image", size: PNG.length });
    expect(png.threadTitle).toBeTruthy();
    expect(artifacts.find((a) => a.path === "rapport.pdf")?.kind).toBe("pdf");

    // Project scoping: only inspects folders of the requested project.
    const raw = new TestClient();
    await hub.handle(raw, { type: "artifacts.list", requestId: "p1", projectId });
    expect(raw.last("artifacts").artifacts.length).toBeGreaterThan(0);
    await hub.handle(raw, { type: "artifacts.list", requestId: "p2", projectId: "autre" });
    expect(raw.last("artifacts")).toMatchObject({ artifacts: [] });

    // Locked project: hidden from both links (even previously issued) and listing.
    const { ticket } = hub.artifactLinks.issue(threadId);
    expect(await hub.artifactLinks.resolve(ticket, "docs/maquette.html")).toBeDefined();
    hub.locks.setPin("123456");
    hub.locks.lock(projectId);
    try {
      expect(await hub.artifactLinks.resolve(ticket, "docs/maquette.html")).toBeUndefined();
      await hub.handle(raw, { type: "artifacts.list", requestId: "a1" });
      expect(raw.last("artifacts")).toMatchObject({ artifacts: [] });
    } finally {
      hub.locks.unlock(projectId, "123456");
    }
    expect(await hub.artifactLinks.resolve(ticket, "docs/maquette.html")).toBeDefined();
    await hub.handle(raw, { type: "artifacts.list", requestId: "a2" });
    expect(raw.last("artifacts").artifacts.length).toBeGreaterThan(0);

    // Removed files and archived threads are omitted.
    rmSync(path.join(dir, "capture.png"));
    try {
      expect((await findArtifacts(store.listThreads())).artifacts.map((a) => a.path)).not.toContain(
        "capture.png",
      );
      await hub.handle(raw, { type: "thread.setArchived", threadId, archived: true });
      expect((await findArtifacts(store.listThreads())).artifacts).toEqual([]);
    } finally {
      await hub.handle(raw, { type: "thread.setArchived", threadId, archived: false });
      makeFiles(dir);
    }
  });

  it.skipIf(!canLink)(
    "leaves out symlinks to folders, outside paths, or git-ignored files and never serves them",
    async () => {
      const outside = path.join(root, "dehors.html");
      writeFileSync(outside, "<p>dehors</p>");
      const links = [
        [path.join(dir, "docs"), path.join(dir, "dossier.html")],
        [outside, path.join(dir, "lien.html")],
        [".env", path.join(dir, "config.js")],
        [".env", path.join(dir, "fuite.html")],
      ] as const;
      for (const [target, link] of links) symlinkSync(target, link);
      try {
        const listed = (await findArtifacts(store.listThreads())).artifacts.map((a) => a.path);
        expect(listed).not.toContain("dossier.html");
        expect(listed).not.toContain("lien.html");
        const { ticket } = hub.artifactLinks.issue(threadId);
        for (const blocked of ["dossier.html", "fuite.html", "config.js"]) {
          expect(await hub.artifactLinks.resolve(ticket, blocked), blocked).toBeUndefined();
        }
      } finally {
        for (const [, link] of links) rmSync(link, { force: true });
      }
    },
  );

  it("gives an address for a listed file only, revokes per device, and expires after TTL", async () => {
    const client = new TestClient();
    await hub.handle(client, {
      type: "artifacts.open",
      requestId: "r1",
      threadId,
      path: "docs/maquette.html",
    });
    expect(client.last("artifactLink")).toMatchObject({
      requestId: "r1",
      url: expect.stringMatching(/^\/api\/artifacts\/[\w-]{43}\/docs\/maquette\.html$/),
    });
    for (const file of [".env", "dist/bundle.html", "../dehors.html", "absent.html"]) {
      await expect(
        hub.handle(client, { type: "artifacts.open", requestId: "r2", threadId, path: file }),
      ).rejects.toThrow(/plus dans la copie/);
    }

    let now = 1_000;
    const gone = new ArtifactLinks(
      () => undefined,
      () => now,
    );
    expect(await gone.resolve(gone.issue(threadId).ticket, "docs/maquette.html")).toBeUndefined();

    const real = new ArtifactLinks(
      (id) => store.getThread(id)?.workspace,
      () => now,
    );
    writeFiles(dir, { "donnees.json": "{}", "lisez.txt": "x" });
    const reader = real.issue(threadId);
    expect(await real.resolve(reader.ticket, "donnees.json")).toBeUndefined();
    expect(await real.resolve(reader.ticket, "lisez.txt")).toBeUndefined();
    expect(await real.resolve(reader.ticket, "docs/maquette.html")).toBeDefined();
    writeFileSync(path.join(dir, "docs/tout-neuf.png"), PNG);
    expect(await real.resolve(reader.ticket, "docs/tout-neuf.png")).toMatchObject({
      type: "image/png",
    });

    const phone = real.issue(threadId, "telephone");
    const computer = real.issue(threadId);
    real.forget((deviceId) => deviceId === "telephone");
    expect(await real.resolve(phone.ticket, "docs/maquette.html")).toBeUndefined();
    expect(await real.resolve(computer.ticket, "docs/maquette.html")).toBeDefined();

    const issued = real.issue(threadId);
    // Same thread and device with more than half TTL left reuses the same ticket.
    expect(real.issue(threadId)).toEqual(issued);
    expect(real.issue(threadId, "autre-appareil").ticket).not.toBe(issued.ticket);
    const pub = real.issuePublished(threadId, {
      entry: path.join(dir, "docs/maquette.html"),
      name: "maquette.html",
    });
    expect(
      real.issuePublished(threadId, {
        entry: path.join(dir, "docs/maquette.html"),
        name: "maquette.html",
      }),
    ).toEqual(pub);
    expect(
      real.issuePublished(threadId, {
        entry: path.join(dir, "docs/ancien.html"),
        name: "ancien.html",
      }).ticket,
    ).not.toBe(pub.ticket);
    expect(await real.resolve(issued.ticket, "docs/maquette.html")).toMatchObject({
      type: "text/html; charset=utf-8",
    });
    expect(await real.resolve(issued.ticket, "docs/style.css")).toMatchObject({
      type: "text/css; charset=utf-8",
    });
    expect(await real.resolve(issued.ticket, "notes.md")).toBeUndefined();
    expect(await real.resolve(issued.ticket, ".env")).toBeUndefined();
    expect(await real.resolve("autre", "docs/maquette.html")).toBeUndefined();
    // Past half TTL, a fresh ticket is issued.
    now += ARTIFACT_LINK_TTL_MS / 2;
    expect(real.issue(threadId).ticket).not.toBe(issued.ticket);
    expect(
      real.issuePublished(threadId, {
        entry: path.join(dir, "docs/maquette.html"),
        name: "maquette.html",
      }).ticket,
    ).not.toBe(pub.ticket);
    now += ARTIFACT_LINK_TTL_MS / 2;
    expect(await real.resolve(issued.ticket, "docs/maquette.html")).toBeUndefined();
  });

  it("serves an artifact inside the app's frame only, as a sandbox of its own", async () => {
    const webDir = path.join(root, "web");
    mkdirSync(webDir, { recursive: true });
    writeFileSync(path.join(webDir, "index.html"), "<title>MoonAgentic</title>");
    const server = createHttpServer({ hub, token: "jeton", webDir });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanup.first(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const { ticket } = hub.artifactLinks.issue(threadId);

    const page = await fetch(origin + artifactUrl(ticket, "docs/maquette.html"));
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const csp = page.headers.get("content-security-policy") ?? "";
    expect(csp).toMatch(/^sandbox allow-scripts; default-src 'none'/);
    for (const forbidden of ["allow-same-origin", "allow-top-navigation", "allow-popups"]) {
      expect(csp).not.toContain(forbidden);
    }
    for (const required of ["connect-src 'none'", "form-action 'none'", "frame-ancestors 'self'"]) {
      expect(csp).toContain(required);
    }
    expect(csp).toMatch(/script-src 'self' 'unsafe-inline'[^;]* https:\/\/cdn\.tailwindcss\.com/);
    expect(csp).toMatch(/font-src [^;]*https:\/\/fonts\.gstatic\.com/);

    store.setSetting("artifactLibraries", false);
    const closed = (await fetch(origin + artifactUrl(ticket, "docs/maquette.html"))).headers.get(
      "content-security-policy",
    );
    expect(closed).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:;");
    expect(closed).not.toContain("https://");
    store.setSetting("artifactLibraries", true);

    expect(page.headers.get("x-frame-options")).toBeNull();
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(await page.text()).toContain("style.css");

    expect((await fetch(origin + artifactUrl(ticket, "docs/style.css"))).status).toBe(200);
    const png = await fetch(origin + artifactUrl(ticket, "capture.png"));
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await png.arrayBuffer())).toEqual(PNG);
    const pdf = await fetch(origin + artifactUrl(ticket, "rapport.pdf"));
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'self'",
    );
    const head = await fetch(origin + artifactUrl(ticket, "capture.png"), { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(PNG.length));

    for (const asked of [
      artifactUrl(ticket, ".env"),
      artifactUrl(ticket, "dist/bundle.html"),
      artifactUrl(ticket, "notes.md"),
      `/api/artifacts/${ticket}/..%2F..%2Fstate.sqlite`,
      `/api/artifacts/${ticket}/docs%2Fmaquette.html`,
      `/api/artifacts/${ticket}/%E0%A4%A`,
      `/api/artifacts/${ticket}/`,
      artifactUrl("faux", "docs/maquette.html"),
    ]) {
      expect((await fetch(origin + asked)).status, asked).toBe(404);
    }
    expect(
      (await fetch(origin + artifactUrl(ticket, "capture.png"), { method: "POST" })).status,
    ).toBe(405);
    expect((await fetch(`${origin}/`)).headers.get("x-frame-options")).toBe("DENY");
  });
});
