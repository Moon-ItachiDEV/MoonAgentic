import { expect, it } from "vitest";
import { notesFor, findNotes, revision, sourceState, updateNote, type Note } from "./notes.ts";
it("keeps projects separate, distinguishes a changed source from an unavailable one and checks stale edits", async () => {
  const mem = new Map<string, string>();
  const store: Storage = {
    clear: () => mem.clear(),
    get length() {
      return mem.size;
    },
    key: (i: number) => [...mem.keys()][i] ?? null,
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => mem.set(k, v),
    removeItem: (k: string) => mem.delete(k),
  };
  const hash = await revision("café ☕");
  for (let i = 0; i < 31; i++) {
    const n: Note = {
      id: String(i),
      projectId: i === 30 ? "second" : "first",
      threadId: String(Math.floor(i / 3)),
      itemId: String(i % 3),
      memo: `Mémo choisi-${i}.`,
      quote: "café ☕",
      created: i,
      whole: true,
      revision: hash,
    };
    updateNote(undefined, n, store);
  }
  mem.set("moonagentic.note.broken", "{}");
  const list = notesFor("first", store);
  expect(list).toHaveLength(30);
  expect(new Set(list.map((n) => n.threadId)).size).toBe(10);
  expect(notesFor("second", store)).toHaveLength(1);
  for (const i of [1, 6, 9, 24, 29]) {
    const notes = findNotes(list, `choisi-${i}. cafe memo`);
    expect(notes.map((n) => n.id)).toEqual([String(i)]);
  }
  const n = list[0]!;
  expect(sourceState(n, hash)).toBe("Source identique");
  expect(sourceState(n, await revision(n.quote + "?"))).toBe("Source modifiée");
  expect(sourceState(n, null)).toBe("Source indisponible");
  const newer = { ...n, memo: "suite" };
  updateNote(n, newer, store);
  expect(() => updateNote(n, undefined, store)).toThrow(/changé/);
  updateNote(newer, undefined, store);
  expect(notesFor("first", store)).toHaveLength(29);
  expect(() => updateNote(n, newer, store)).toThrow();
  expect(() => updateNote(undefined, { ...newer, memo: "x".repeat(2001) }, store)).toThrow();
});
