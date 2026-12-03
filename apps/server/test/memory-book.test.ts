// Réglages › Mémoire, on its own: the notes of a shared memory, what MoonAgentic sees of each,
// and the notes Claude Code and Hermes keep in their own files.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MEMORY_GLOBAL, type Project } from "@moonagentic/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  claudeMemoryDir,
  forgetClaudeNote,
  forgetHermesEntry,
  hermesEntries,
  KEPT_USES,
  keyOf,
  type MemoryContext,
  MemoryBook,
  memoryBlocks,
  readClaudeNotes,
  withoutNote,
} from "../src/memory.ts";
import { Store } from "../src/store.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-memory-book-"));
  const store = new Store(path.join(root, "state.sqlite"));
  cleanups.push(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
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
  it("makes a note of each bullet with its lines, and of each paragraph", () => {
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
  });

  it("takes out one note with its lines, and no other", () => {
    const text = "- Un\n  suite de un\n- Deux\n\nTrois\n\n- Un\n  suite de un";
    expect(withoutNote(text, keyOf("Un suite de un"))).toBe("- Deux\n\nTrois");
    expect(withoutNote(text, keyOf("Trois"))).toBe(
      "- Un\n  suite de un\n- Deux\n\n- Un\n  suite de un",
    );
  });
});

describe("MemoryBook", () => {
  it("gives the new notes to their author, and none to what was there before", () => {
    const { store, book, ctx } = setup();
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
    return book.overview(ctx()).then((view) => {
      const [group] = view.groups;
      expect(group?.title).toBe("Alpha");
      const [old, fresh] = group!.entries;
      expect(old?.text).toBe("Ancienne note");
      expect(old?.learned).toBeUndefined();
      expect(fresh?.learned).toEqual({
        by: "thread",
        at: expect.any(Number),
        threadId: "t1",
        threadTitle: "Premier fil",
        agent: "Claude Code",
        words: { text: "retiens ça", at: 5 },
      });
    });
  });

  it("counts each time a note is given to an agent, and keeps the last threads", async () => {
    const { book, ctx, changes } = setup();
    book.remember(MEMORY_GLOBAL, "Répondre en français");
    for (let i = 0; i < KEPT_USES + 2; i += 1) {
      book.read([MEMORY_GLOBAL], `t${i}`, i % 2 ? "read" : "start");
    }
    const entry = (await book.overview(ctx())).groups[0]!.entries[0]!;
    expect(entry.scope).toBe(MEMORY_GLOBAL);
    expect(entry.learned?.by).toBe("user");
    expect(entry.uses).toBe(KEPT_USES + 2);
    expect(entry.usedIn).toHaveLength(KEPT_USES);
    expect(entry.usedIn?.[0]).toMatchObject({ threadId: `t${KEPT_USES + 1}`, how: "start" });
    // A thread gone keeps its line, without a title.
    expect(entry.usedIn?.[0]?.title).toBe("");
    expect(changes()).toBe(1 + KEPT_USES + 2);
    // An empty memory is read by nobody: nothing to count, nothing to tell.
    book.read(["p1"], "t1", "start");
    expect(changes()).toBe(1 + KEPT_USES + 2);
  });

  it("refuses the same note twice, and forgets one with what was seen of it", async () => {
    const { book, ctx, store } = setup();
    book.remember("p1", "Jamais de force-push");
    book.read(["p1"], "t1", "start");
    expect(() => book.remember("p1", "  Jamais   de force-push ")).toThrow("déjà");
    const id = (await book.overview(ctx())).groups[0]!.entries[0]!.id;
    await book.forgetEntry(id, ctx());
    expect(book.text("p1")).toBe("");
    expect(store.getSetting("memoryNotes:p1", null)).toBeNull();
    // Said again, it starts over.
    book.remember("p1", "Jamais de force-push");
    expect((await book.overview(ctx())).groups[0]!.entries[0]!.uses).toBeUndefined();
    await expect(book.forgetEntry("moon:p1:0000", ctx())).rejects.toThrow("n'y est plus");
    await expect(book.forgetEntry("moon:p2:0000", ctx())).rejects.toThrow("introuvable");
  });

  it("moves a note to another scope with its author and its uses", async () => {
    const { book, ctx, changes } = setup();
    book.remember("p1", "Heures à l'heure de Paris");
    book.read(["p1"], "t1", "read");
    const id = (await book.overview(ctx())).groups[0]!.entries[0]!.id;
    const changesBefore = changes();
    book.moveEntry(id, MEMORY_GLOBAL, ctx());
    expect(changes() - changesBefore).toBe(1);
    expect(book.text("p1")).toBe("");
    expect(book.text(MEMORY_GLOBAL)).toBe("- Heures à l'heure de Paris");
    const view = await book.overview(ctx());
    expect(view.groups.map((g) => g.id)).toEqual(["you"]);
    expect(view.groups[0]!.entries[0]).toMatchObject({
      id: id.replace("moon:p1:", "moon:global:"),
      scopeLabel: "Partout",
      uses: 1,
      learned: { by: "user" },
    });
    expect(() => book.moveEntry(id, "ailleurs", ctx())).toThrow("introuvable");
    expect(() => book.moveEntry("claude:p1:x.md", MEMORY_GLOBAL, ctx())).toThrow(
      "Seule la mémoire",
    );
  });

  it("scrubs hidden threads and origin words from global notes when threadHidden matches", async () => {
    const { store, book, ctx } = setup();
    store.setGlobalMemory("- Note globale");
    book.written(MEMORY_GLOBAL, "", "- Note globale", {
      by: "thread",
      threadId: "t1",
      agent: "Claude Code",
      words: { text: "secret words", at: 10 },
    });
    book.read([MEMORY_GLOBAL], "t1", "start");
    const hiddenView = await book.overview(ctx({ threadHidden: (id) => id === "t1" }));
    const entry = hiddenView.groups[0]!.entries[0]!;
    expect(entry.learned?.threadId).toBeUndefined();
    expect(entry.learned?.threadTitle).toBeUndefined();
    expect(entry.learned?.words).toBeUndefined();
    expect(entry.usedIn).toBeUndefined();
    expect(entry.lastUsed).toBeUndefined();
  });

  it("leaves a note where it was when the other memory is too full to take it", () => {
    const { book, store } = setup();
    store.setGlobalMemory(`- ${"x".repeat(16 * 1024 - 10)}`);
    book.remember("p1", "Une note de plus");
    const key = keyOf("Une note de plus");
    expect(() => book.move("p1", key, MEMORY_GLOBAL)).toThrow("trop longue");
    expect(book.text("p1")).toBe("- Une note de plus");
  });
});

describe("Claude Code's notes", () => {
  it("are read from the folder Claude Code makes of the project's, one per file", async () => {
    const { book, ctx, project, root } = setup();
    const dir = claudeMemoryDir(path.join(root, "claude"), project.path)!;
    expect(path.basename(path.dirname(dir))).toBe(project.path.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, "user_role.md"),
      "---\nname: role\ndescription: Construit MoonAgentic seul\nmetadata:\n  type: user\n---\n\nSur un mini-PC Windows.\n",
    );
    writeFileSync(path.join(dir, "sans-tete.md"), "# Tests lents\n\nRelancer ceux qui échouent.\n");
    writeFileSync(
      path.join(dir, "MEMORY.md"),
      "- [Rôle](user_role.md) — qui\n- [Tests](sans-tete.md)\n",
    );
    const notes = readClaudeNotes(dir);
    expect(notes.map((n) => [n.name, n.text, n.type])).toEqual(
      expect.arrayContaining([
        ["user_role.md", "Construit MoonAgentic seul", "user"],
        ["sans-tete.md", "Tests lents", undefined],
      ]),
    );
    expect(notes).toHaveLength(2);
    const entries = (await book.overview(ctx())).groups[0]!.entries;
    const role = entries.find((e) => e.file?.name === "user_role.md")!;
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
    expect(() => forgetClaudeNote(dir, "../state.sqlite")).toThrow("introuvable");
    expect(() => forgetClaudeNote(dir, "MEMORY.md")).toThrow("introuvable");
    expect(() => forgetClaudeNote(dir, "memory.md")).toThrow("introuvable");
    expect(() => forgetClaudeNote(dir, "a:b.md")).toThrow("introuvable");
  });

  it("finds a long folder's by the start Claude Code keeps of its name", () => {
    const { root } = setup();
    const home = path.join(root, "claude");
    const folder = `/${"a".repeat(240)}`;
    const name = folder.replace(/[^a-zA-Z0-9]/g, "-");
    expect(claudeMemoryDir(home, folder)).toBeUndefined();
    mkdirSync(path.join(home, "projects", `${name.slice(0, 200)}-k3j9`), { recursive: true });
    expect(claudeMemoryDir(home, folder)).toBe(
      path.join(home, "projects", `${name.slice(0, 200)}-k3j9`, "memory"),
    );
  });
});

describe("Hermes's notes", () => {
  it("are his entries, with Windows line ends too, and one is forgotten as he writes them", async () => {
    const { book, ctx, root } = setup();
    const home = path.join(root, "hermes");
    mkdirSync(path.join(home, "memories"), { recursive: true });
    const user = path.join(home, "memories", "USER.md");
    writeFileSync(
      user,
      "﻿S'appelle Breezy\r\n§\r\nParle français\n§\nS'appelle Breezy\n§\nParle  français",
    );
    writeFileSync(path.join(home, "memories", "MEMORY.md"), "Le mini-PC tourne sous Windows");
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
    // Whitespace-equivalent entries are deduplicated to avoid duplicate ids.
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
