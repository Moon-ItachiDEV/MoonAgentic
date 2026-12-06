// Réglages › Mémoire, on its own: the notes of a shared memory, what MoonAgentic sees of each,
// and the notes Claude Code and Hermes keep in their own files.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { MEMORY_GLOBAL, type Project } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import {
  claudeMemoryDir,
  forgetClaudeNote,
  forgetHermesEntry,
  hermesEntries,
  KEPT_USES,
  keyOf,
  MemoryBook,
  type MemoryContext,
  memoryBlocks,
  readClaudeNotes,
  withoutNote,
} from "../src/memory.ts";
import { Store } from "../src/store.ts";
import { useCleanup, writeFiles } from "./helpers.ts";

const cleanup = useCleanup();

function setup() {
  const root = cleanup.dir("moonagentic-memory-book-");
  const store = new Store(":memory:");
  cleanup.add(() => store.close());
  let changes = 0;
  const book = new MemoryBook(store, () => (changes += 1));
  const project: Project = {
    id: "p1",
    name: "Alpha",
    path: path.join(root, "Alpha"),
    createdAt: 1,
  };
  mkdirSync(project.path);
  store.addProject(project);
  const ctx = (extra: Partial<MemoryContext> = {}): MemoryContext => ({
    projects: [project],
    threadTitle: (id) => (id === "t1" ? "Premier fil" : undefined),
    review: [],
    hermes: [],
    claudeHome: path.join(root, "claude"),
    ...extra,
  });
  return { root, store, book, project, ctx, changes: () => changes };
}

describe("memoryBlocks", () => {
  it("parses bullets and paragraphs and removes one note by key", () => {
    const text = [
      "# Conventions",
      "- Lancer pnpm test",
      "  avant chaque PR",
      "* Pas de force-push",
      "",
      "Les tags de release sont",
      "en minuscules.",
      "1. Numérotée",
    ].join("\n");
    expect(memoryBlocks(text).map((b) => [b.text, b.start, b.end])).toEqual([
      ["Lancer pnpm test avant chaque PR", 1, 3],
      ["Pas de force-push", 3, 4],
      ["Les tags de release sont en minuscules.", 5, 7],
      ["Numérotée", 7, 8],
    ]);
    expect(memoryBlocks("")).toEqual([]);
    expect(memoryBlocks("## Seulement un titre\n\n")).toEqual([]);

    const sample = "- Un\n  suite de un\n- Deux\n\nTrois\n\n- Un\n  suite de un";
    expect(withoutNote(sample, keyOf("Un suite de un"))).toBe("- Deux\n\nTrois");
    expect(withoutNote(sample, keyOf("Trois"))).toBe(
      "- Un\n  suite de un\n- Deux\n\n- Un\n  suite de un",
    );
  });
});

describe("MemoryBook", () => {
  it("attributes new notes to their author, counts uses, and scrubs hidden threads", async () => {
    const { store, book, ctx, changes } = setup();
    store.setProjectMemory("p1", "- Ancienne note");
    const before = book.text("p1");
    const after = `${before}\n- Nouvelle note`;
    store.setProjectMemory("p1", after);
    book.written("p1", before, after, {
      by: "thread",
      threadId: "t1",
      agent: "Claude Code",
      words: { text: "retiens ça", at: 5 },
    });
    const [group] = (await book.overview(ctx())).groups;
    expect(group?.title).toBe("Alpha");
    expect(group!.entries[0]?.text).toBe("Ancienne note");
    expect(group!.entries[0]?.learned).toBeUndefined();
    expect(group!.entries[1]?.learned).toEqual({
      by: "thread",
      at: expect.any(Number),
      threadId: "t1",
      threadTitle: "Premier fil",
      agent: "Claude Code",
      words: { text: "retiens ça", at: 5 },
    });

    const baseChanges = changes();
    book.remember(MEMORY_GLOBAL, "Répondre en français");
    for (let i = 0; i < KEPT_USES + 2; i += 1) {
      book.read([MEMORY_GLOBAL], `t${i}`, i % 2 ? "read" : "start");
    }
    const entry = (await book.overview(ctx())).groups[0]!.entries[0]!;
    expect(entry).toMatchObject({
      scope: MEMORY_GLOBAL,
      learned: { by: "user" },
      uses: KEPT_USES + 2,
    });
    expect(entry.usedIn).toHaveLength(KEPT_USES);
    expect(entry.usedIn?.[0]).toMatchObject({
      threadId: `t${KEPT_USES + 1}`,
      how: "start",
      title: "",
    });
    expect(changes() - baseChanges).toBe(1 + KEPT_USES + 2);
    // Reading an empty memory does nothing.
    book.read(["empty"], "t1", "start");
    expect(changes() - baseChanges).toBe(1 + KEPT_USES + 2);

    // Scrubs hidden thread provenance from global notes.
    const hidden = setup();
    hidden.store.setGlobalMemory("- Note globale");
    hidden.book.written(MEMORY_GLOBAL, "", "- Note globale", {
      by: "thread",
      threadId: "t1",
      agent: "Claude Code",
      words: { text: "secret words", at: 10 },
    });
    hidden.book.read([MEMORY_GLOBAL], "t1", "start");
    const scrubbed = (await hidden.book.overview(hidden.ctx({ threadHidden: (id) => id === "t1" })))
      .groups[0]!.entries[0]!;
    expect(scrubbed.learned?.threadId).toBeUndefined();
    expect(scrubbed.learned?.threadTitle).toBeUndefined();
    expect(scrubbed.learned?.words).toBeUndefined();
    expect(scrubbed.usedIn).toBeUndefined();
    expect(scrubbed.lastUsed).toBeUndefined();
  });

  it("refuses duplicates, forgets notes with stats, and moves notes across scopes safely", async () => {
    const { book, ctx, store, changes } = setup();
    book.remember("p1", "Jamais de force-push");
    book.read(["p1"], "t1", "start");
    expect(() => book.remember("p1", "  Jamais   de force-push ")).toThrow("déjà");
    const id = (await book.overview(ctx())).groups[0]!.entries[0]!.id;
    await book.forgetEntry(id, ctx());
    expect(book.text("p1")).toBe("");
    expect(store.getSetting("memoryNotes:p1", null)).toBeNull();
    book.remember("p1", "Jamais de force-push");
    expect((await book.overview(ctx())).groups[0]!.entries[0]!.uses).toBeUndefined();
    await expect(book.forgetEntry("moon:p1:0000", ctx())).rejects.toThrow("n'y est plus");
    await expect(book.forgetEntry("moon:p2:0000", ctx())).rejects.toThrow("introuvable");

    // Moving carries author and uses, and rejects unknown or external entries.
    const moved = setup();
    moved.book.remember("p1", "Heures à l'heure de Paris");
    moved.book.read(["p1"], "t1", "read");
    const moveId = (await moved.book.overview(moved.ctx())).groups[0]!.entries[0]!.id;
    const beforeChanges = moved.changes();
    moved.book.moveEntry(moveId, MEMORY_GLOBAL, moved.ctx());
    expect(moved.changes() - beforeChanges).toBe(1);
    expect(moved.book.text("p1")).toBe("");
    expect(moved.book.text(MEMORY_GLOBAL)).toBe("- Heures à l'heure de Paris");
    const view = await moved.book.overview(moved.ctx());
    expect(view.groups.map((g) => g.id)).toEqual(["you"]);
    expect(view.groups[0]!.entries[0]).toMatchObject({
      id: moveId.replace("moon:p1:", "moon:global:"),
      scopeLabel: "Partout",
      uses: 1,
      learned: { by: "user" },
    });
    expect(() => moved.book.moveEntry(moveId, "ailleurs", moved.ctx())).toThrow("introuvable");
    expect(() => moved.book.moveEntry("claude:p1:x.md", MEMORY_GLOBAL, moved.ctx())).toThrow(
      "Seule la mémoire",
    );

    // Leaves the note untouched when the target scope is full.
    store.setGlobalMemory(`- ${"x".repeat(16 * 1024 - 10)}`);
    expect(() => book.move("p1", keyOf("Jamais de force-push"), MEMORY_GLOBAL)).toThrow(
      "trop longue",
    );
    expect(book.text("p1")).toBe("- Jamais de force-push");
    expect(changes()).toBeGreaterThan(0);
  });
});

describe("Claude Code and Hermes notes", () => {
  it("reads, matches long folders, and forgets Claude Code notes safely", async () => {
    const { book, ctx, project, root } = setup();
    const dir = claudeMemoryDir(path.join(root, "claude"), project.path)!;
    expect(path.basename(path.dirname(dir))).toBe(project.path.replace(/[^a-zA-Z0-9]/g, "-"));
    writeFiles(dir, {
      "user_role.md":
        "---\nname: role\ndescription: Construit MoonAgentic seul\nmetadata:\n  type: user\n---\n\nSur un mini-PC Windows.\n",
      "sans-tete.md": "# Tests lents\n\nRelancer ceux qui échouent.\n",
      "MEMORY.md": "- [Rôle](user_role.md) — qui\n- [Tests](sans-tete.md)\n",
    });
    const notes = readClaudeNotes(dir);
    expect(notes).toHaveLength(2);
    expect(notes.map((n) => [n.name, n.text, n.type])).toEqual(
      expect.arrayContaining([
        ["user_role.md", "Construit MoonAgentic seul", "user"],
        ["sans-tete.md", "Tests lents", undefined],
      ]),
    );
    const role = (await book.overview(ctx())).groups[0]!.entries.find(
      (e) => e.file?.name === "user_role.md",
    )!;
    expect(role).toMatchObject({
      source: "claude",
      claudeType: "user",
      body: "Sur un mini-PC Windows.",
      learned: { by: "agent", agent: "Claude Code" },
      move: false,
    });
    await book.forgetEntry(role.id, ctx());
    expect(existsSync(path.join(dir, "user_role.md"))).toBe(false);
    expect(readFileSync(path.join(dir, "MEMORY.md"), "utf8")).toBe("- [Tests](sans-tete.md)\n");
    expect(() => forgetClaudeNote(dir, "user_role.md")).toThrow("n'y est plus");
    for (const bad of ["../state.sqlite", "MEMORY.md", "memory.md", "a:b.md"]) {
      expect(() => forgetClaudeNote(dir, bad), bad).toThrow("introuvable");
    }

    // Long folder prefix lookup.
    const home = path.join(root, "claude");
    const folder = `/${"a".repeat(240)}`;
    const name = folder.replace(/[^a-zA-Z0-9]/g, "-");
    expect(claudeMemoryDir(home, folder)).toBeUndefined();
    mkdirSync(path.join(home, "projects", `${name.slice(0, 200)}-k3j9`), { recursive: true });
    expect(claudeMemoryDir(home, folder)).toBe(
      path.join(home, "projects", `${name.slice(0, 200)}-k3j9`, "memory"),
    );
  });

  it("reads Hermes entries (including CRLF/BOM), deduplicates whitespace, and forgets entries", async () => {
    const { book, ctx, root } = setup();
    const home = path.join(root, "hermes");
    const user = path.join(home, "memories", "USER.md");
    writeFiles(home, {
      "memories/USER.md":
        "\uFEFFS'appelle Breezy\r\n§\r\nParle français\n§\nS'appelle Breezy\n§\nParle  français",
      "memories/MEMORY.md": "Le mini-PC tourne sous Windows",
    });
    expect(hermesEntries(readFileSync(user, "utf8"))).toEqual([
      "S'appelle Breezy",
      "Parle français",
      "Parle  français",
    ]);
    const hermes = [
      { profile: "default", name: "Hermes", botId: "b0", main: true, home: async () => home },
      {
        profile: "veille",
        name: "Veille",
        botId: "b1",
        main: false,
        home: async () => {
          throw new Error("pas de profil");
        },
      },
    ];
    const view = await book.overview(ctx({ hermes }));
    expect(view.groups.map((g) => [g.id, g.entries.map((e) => e.text)])).toEqual([
      ["you", ["S'appelle Breezy", "Parle français"]],
      ["hermes:default", ["Le mini-PC tourne sous Windows"]],
    ]);
    const speaks = view.groups[0]!.entries[1]!;
    expect(speaks).toMatchObject({ source: "hermes", aboutUser: true, scopeLabel: "Hermes" });
    await book.forgetEntry(speaks.id, ctx({ hermes }));
    expect(readFileSync(user, "utf8")).toBe("S'appelle Breezy");
    expect(() => forgetHermesEntry(user, keyOf("Parle français"))).toThrow("n'y est plus");
    expect(() => forgetHermesEntry(path.join(home, "memories", "MISSING.md"), "abc")).toThrow(
      "n'y est plus",
    );
  });
});
