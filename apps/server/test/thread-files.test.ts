// The files an answer names: which are served, from which folders, and to whom.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { generatedFolders, madeImages, refPath, resolveThreadFile } from "../src/thread-files.ts";
import { canLink } from "./can-link.ts";
import { TestClient, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const tempDir = () => cleanup.dir("moonagentic-fichiers-");

describe("refPath and madeImages", () => {
  it("accepts local/file paths and rejects web, UNC, relative-drive, or NUL paths", () => {
    for (const [input, expected] of [
      ["images/plan.png", "images/plan.png"],
      ["./plan.png?v=2#haut", "./plan.png"],
      ["C:\\Users\\a\\pingouin.jpg", "C:\\Users\\a\\pingouin.jpg"],
      ["C:/Users/a/pingouin.jpg", "C:/Users/a/pingouin.jpg"],
      ["/home/a/pingouin.jpg", "/home/a/pingouin.jpg"],
    ] as const) {
      expect(refPath(input), input).toBe(expected);
    }
    expect(refPath("file:///C:/Users/a/mon%20image.png")).toMatch(
      /^C:[\\/]Users[\\/]a[\\/]mon image\.png$/,
    );
    for (const web of [
      "https://example.com/a.png",
      "data:image/png;base64,AAAA",
      "javascript:alert(1)",
      "//example.com/a.png",
      "\\\\serveur\\partage\\a.png",
      "/\\serveur\\partage\\a.png",
      "\\/serveur/partage/a.png",
      "\\\\?\\C:\\a.png",
      "\\\\.\\pipe\\a.png",
      "",
      "a\0b.png",
      "C:foo.png",
    ]) {
      expect(refPath(web), web).toBeUndefined();
    }
  });

  it("extracts generated image paths from tool content or rawOutput only", () => {
    const saved = "C:\\Users\\BreezyHomeCinéma\\.codex\\generated_images\\019a\\ig_1.png";
    const image = { type: "content", content: { type: "image", data: "AA", uri: saved } };
    const link = { type: "content", content: { type: "resource_link", name: saved, uri: saved } };
    expect(madeImages([image], { savedPath: saved })).toEqual([saved]);
    expect(madeImages([link], undefined)).toEqual([saved]);
    expect(madeImages(undefined, { savedPath: saved })).toEqual([saved]);
    expect(
      madeImages(
        [
          { type: "content", content: { type: "text", text: saved } },
          { type: "content", content: { type: "resource_link", uri: "C:\\a\\notes.md" } },
          { type: "content", content: { type: "image", data: "AA", uri: "https://x.test/a.png" } },
          { type: "diff", path: "a.png", newText: "" },
        ],
        { savedPath: null },
      ),
    ).toEqual([]);
  });
});

describe("resolveThreadFile", () => {
  it("serves allowed files inside roots, checks generatedFolders depth, and rejects escapes", async () => {
    expect(generatedFolders("/h")).toContain(path.join("/h", ".gemini", "antigravity", "brain"));
    const root = tempDir();
    const folder = path.join(root, "projet");
    const brain = path.join(root, "brain");
    mkdirSync(path.join(folder, "images"), { recursive: true });
    mkdirSync(path.join(brain, "conv-1", "artifacts", "images"), { recursive: true });
    mkdirSync(path.join(brain, "conv-1", "a", "b", "c"), { recursive: true });
    mkdirSync(path.join(brain, "conv-2"), { recursive: true });
    writeFileSync(path.join(folder, "images", "mon plan.png"), PNG);
    writeFileSync(path.join(folder, ".env"), "SECRET=1");
    writeFileSync(path.join(folder, "notes.md"), "# notes");
    const generated = path.join(brain, "conv-1", "pingouin_1795.jpg");
    writeFileSync(generated, PNG);
    writeFileSync(path.join(brain, "conv-2", "naruto_1795.jpg"), PNG);
    writeFileSync(path.join(brain, "conv-2", "notes.md"), "# notes");
    writeFileSync(path.join(brain, "conv-1", "artifacts", "images", "chat_1.png"), PNG);
    writeFileSync(path.join(brain, "conv-1", "a", "b", "c", "trop_loin.png"), PNG);
    writeFileSync(path.join(root, "dehors.png"), PNG);
    const roots = [folder, brain];

    expect(await resolveThreadFile("images/mon%20plan.png", folder, roots)).toMatchObject({
      name: "mon plan.png",
      type: "image/png",
      size: PNG.length,
    });
    expect(await resolveThreadFile(generated, folder, roots)).toMatchObject({ type: "image/jpeg" });
    expect(await resolveThreadFile(pathToFileURL(generated).href, folder, roots)).toMatchObject({
      name: "pingouin_1795.jpg",
    });
    for (const refused of [
      ".env",
      "notes.md",
      "../dehors.png",
      "images/../../dehors.png",
      path.join(root, "dehors.png"),
      pathToFileURL(path.join(root, "dehors.png")).href,
      "%5C%5Cevil.example%5Cshare%5Ca.png",
      "%5c%5cevil.example%5cshare%5ca.png",
      "/%5Cevil.example/share/a.png",
      "%5C/evil.example/share/a.png",
      "absent.png",
      "images",
    ]) {
      expect(await resolveThreadFile(refused, folder, roots), refused).toBeUndefined();
    }

    // Bare image lookup in generatedFolders (including nested artifacts and accented HOME).
    expect(await resolveThreadFile("naruto_1795.jpg", folder, [folder], [brain])).toMatchObject({
      name: "naruto_1795.jpg",
      type: "image/jpeg",
    });
    expect(await resolveThreadFile("naruto_1795.jpg", folder, [folder])).toBeUndefined();
    expect(await resolveThreadFile("chat_1.png", folder, [folder], [brain])).toMatchObject({
      name: "chat_1.png",
    });
    for (const refused of ["notes.md", "../../dehors.png", "absent.jpg", "trop_loin.png"]) {
      expect(await resolveThreadFile(refused, folder, [folder], [brain]), refused).toBeUndefined();
    }
    writeFileSync(path.join(folder, "naruto_1795.jpg"), Buffer.concat([PNG, PNG]));
    expect(await resolveThreadFile("naruto_1795.jpg", folder, [folder], [brain])).toMatchObject({
      size: PNG.length * 2,
    });

    const accented = path.join(tempDir(), "BreezyHomeCinéma");
    const disc = path.join(accented, "MoonAgentic", "Discussions");
    const conv = path.join(accented, ".gemini", "antigravity-cli", "brain", "1795544700000");
    mkdirSync(disc, { recursive: true });
    mkdirSync(conv, { recursive: true });
    mkdirSync(path.join(accented, ".gemini", "antigravity", "brain"), { recursive: true });
    const agyImg = "naruto_sasuke_mcdonalds_1795544736202.jpg";
    writeFileSync(path.join(conv, agyImg), PNG);
    expect(await resolveThreadFile(agyImg, disc, [disc], generatedFolders(accented))).toMatchObject(
      {
        name: agyImg,
        type: "image/jpeg",
      },
    );
  });

  it.skipIf(!canLink)(
    "follows symlinks before checking root boundaries and real file extensions",
    async () => {
      const root = tempDir();
      const folder = path.join(root, "projet");
      mkdirSync(folder);
      writeFileSync(path.join(root, "dehors.png"), PNG);
      writeFileSync(path.join(folder, "secret.txt"), "x");
      symlinkSync(path.join(root, "dehors.png"), path.join(folder, "lien.png"));
      symlinkSync(path.join(folder, "secret.txt"), path.join(folder, "deguise.png"));
      expect(await resolveThreadFile("lien.png", folder, [folder])).toBeUndefined();
      expect(await resolveThreadFile("deguise.png", folder, [folder])).toBeUndefined();
    },
  );
});

describe("file.open", { timeout: 40_000 }, () => {
  let root: string;
  let repo: string;
  let home: string;
  let hub: Hub;
  let store: Store;
  let projectId: string;
  let threadId: string;
  let image: string;
  let copy: string;
  let original: string;
  let beforeEnv: Record<string, string | undefined>;

  beforeAll(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-fichiers-"));
    repo = path.join(root, "repo");
    home = path.join(root, "home");
    mkdirSync(repo, { recursive: true });
    mkdirSync(home, { recursive: true });
    beforeEnv = {
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      MOONAGENTIC_DEMO_IMAGE_MS: process.env.MOONAGENTIC_DEMO_IMAGE_MS,
    };
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    process.env.MOONAGENTIC_DEMO_IMAGE_MS = "0";
    store = new Store(":memory:");
    hub = new Hub(store, new Agents({ demo: true }), {
      homeDir: home,
      worktreesDir: path.join(root, "worktrees"),
    });
    projectId = hub.createProject("demo", repo);
    threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Stp génère une image d'un pingouin",
    });
    await hub.whenIdle(threadId);
    const answer = store
      .listItems(threadId)
      .find((i): i is Extract<typeof i, { kind: "agent" }> => i.kind === "agent")!.text;
    const refs = [...answer.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]!);
    [image, copy, original] = [refs[0]!, refs[1]!, refs[2]!];
  });

  afterAll(async () => {
    await hub?.close();
    store?.close();
    for (const [key, value] of Object.entries(beforeEnv ?? {})) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });

  const ask = async (tid: string, ref: string) => {
    const client = new TestClient();
    await hub.handle(client, { type: "file.open", requestId: "f", threadId: tid, ref });
    return client.last("fileLink");
  };

  it("issues single-file links, enforces project locks, and refuses unnamed or cross-project files", async () => {
    expect(image).toMatch(/pingouin_\d+\.png$/);
    const link = await ask(threadId, image);
    expect(link).toMatchObject({ type: "fileLink", mime: "image/png", name: path.basename(image) });
    expect(link.url).toMatch(/^\/api\/artifacts\/[\w-]{43}\/pingouin_\d+\.png$/);
    const ticket = link.url.split("/")[3]!;
    expect(await hub.artifactLinks.resolve(ticket, link.name)).toMatchObject({ type: "image/png" });
    expect(await hub.artifactLinks.resolve(ticket, "autre.png")).toBeUndefined();
    expect((await ask(threadId, image)).url).toBe(link.url);
    expect((await ask(threadId, original)).url).toBe(link.url);
    expect(await ask(threadId, copy)).toMatchObject({ name: "pingouin.png" });

    hub.locks.setPin("123456");
    hub.locks.lock(projectId);
    try {
      expect(await hub.artifactLinks.resolve(ticket, link.name)).toBeUndefined();
    } finally {
      hub.locks.unlock(projectId, "123456");
    }
    expect(await hub.artifactLinks.resolve(ticket, link.name)).toBeDefined();

    const other = path.join(path.dirname(image), "autre_projet.png");
    writeFileSync(other, PNG);
    writeFileSync(path.join(repo, "photo.png"), PNG);
    writeFileSync(path.join(home, "photo.png"), PNG);
    for (const ref of [other, "photo.png", path.join(home, "photo.png")]) {
      await expect(ask(threadId, ref), ref).rejects.toThrow(/ne nomme ce fichier/);
    }
    const elsewhere = hub.createProject("autre", tempDir());
    const otherThread = hub.createThread({
      projectId: elsewhere,
      agentId: "demo",
      permissionMode: "full",
      text: "Bonjour",
    });
    await hub.whenIdle(otherThread);
    await expect(ask(otherThread, image)).rejects.toThrow(/ne nomme ce fichier/);
    expect(store.answerHolds(threadId, image)).toBe(true);
    expect(projectId).not.toBe(elsewhere);
  });

  it("keeps and serves an image reported only in a tool result, while blocking sibling files", async () => {
    const tid = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Stp peins une image de la lune",
    });
    await hub.whenIdle(tid);
    const items = store.listItems(tid);
    const answer = items.find((i) => i.kind === "agent")!;
    expect(answer.kind === "agent" && answer.text).not.toMatch(/\.png/);
    const tool = items.find((i): i is Extract<typeof i, { kind: "tool" }> => i.kind === "tool")!;
    expect(tool.images).toHaveLength(1);
    const made = tool.images![0]!;
    expect(made.startsWith(path.join(home, ".codex", "generated_images"))).toBe(true);
    expect(await ask(tid, made)).toMatchObject({ type: "fileLink", mime: "image/png" });
    const sibling = path.join(path.dirname(made), "autre.png");
    writeFileSync(sibling, PNG);
    await expect(ask(tid, sibling)).rejects.toThrow(/ne nomme ce fichier/);
  });

  it("serves relative files when the project folder itself is a Windows UNC/WSL path while blocking hostile UNC refs (#360)", async () => {
    const { vi } = await import("vitest");
    const realpathCalls: string[] = [];
    const proj = "\\\\nas\\share\\proj";
    const wslProj = "\\\\wsl.localhost\\Ubuntu\\home\\proj";
    const validFiles = new Set([
      "\\\\nas\\share\\proj\\images\\a.png",
      "\\\\wsl.localhost\\Ubuntu\\home\\proj\\images\\b.png",
    ]);
    vi.resetModules();
    vi.doMock("node:path", () => ({ default: path.win32, ...path.win32 }));
    vi.doMock("node:fs/promises", () => ({
      realpath: async (p: string) => {
        realpathCalls.push(p);
        if (p === proj || p === wslProj || validFiles.has(p)) return p;
        throw new Error("ENOENT");
      },
      stat: async () => ({ isFile: () => true, size: PNG.length }),
      readdir: async () => [],
    }));
    try {
      const mod = await import("../src/thread-files.ts");
      expect(await mod.resolveThreadFile("images/a.png", proj, [proj])).toMatchObject({
        file: "\\\\nas\\share\\proj\\images\\a.png",
        name: "a.png",
        type: "image/png",
      });
      expect(await mod.resolveThreadFile("images/b.png", wslProj, [wslProj])).toMatchObject({
        file: "\\\\wsl.localhost\\Ubuntu\\home\\proj\\images\\b.png",
        name: "b.png",
        type: "image/png",
      });
      realpathCalls.length = 0;
      for (const hostile of [
        "\\\\evil\\share\\x.png",
        "/\\evil\\share\\x.png",
        "\\/evil/share/x.png",
        "%5C%5Cevil%5Cshare%5Cx.png",
        "\\\\?\\UNC\\evil\\share\\x.png",
        "file://evil/share/x.png",
      ]) {
        expect(await mod.resolveThreadFile(hostile, proj, [proj]), hostile).toBeUndefined();
      }
      expect(realpathCalls.some((p) => /evil/i.test(p))).toBe(false);
    } finally {
      vi.doUnmock("node:path");
      vi.doUnmock("node:fs/promises");
      vi.resetModules();
    }
  });
});
