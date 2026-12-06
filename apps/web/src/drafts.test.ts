// Audit of 2026-11-25, N26: drafts survive switching threads, reloads, and storage quotas.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as D from "./drafts.ts";
import { stubStorage } from "./test-helpers.ts";

const KEY = "moonagentic.drafts";
let kept: Map<string, string>;
beforeEach(() => {
  kept = stubStorage("localStorage");
  D.forgetDraftsInMemory();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const stubLimited = (fail: (v: string) => boolean) =>
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (fail(v)) throw new DOMException("QuotaExceededError", "QuotaExceededError");
      kept.set(k, v);
    },
    removeItem: (k: string) => void kept.delete(k),
  });
const read = (...ids: string[]) => ids.map(D.readDraft);
const reload = (...ids: string[]) => (D.forgetDraftsInMemory(), ids.map(D.readDraft));
const putAt = (ts: number, id: string, text: string) => {
  vi.setSystemTime(ts);
  D.writeDraft(id, text);
};

describe("a thread's draft", () => {
  it("persists per thread across reloads, clears/forgets, truncates safely, caps count, and merges tabs", () => {
    D.writeDraft("t1", `${"a".repeat(D.MAX_DRAFT_CHARS - 1)}😀`);
    const [cut] = reload("t1");
    expect(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(cut!),
    ).toBe(false);
    expect(cut).toBe("a".repeat(D.MAX_DRAFT_CHARS - 1));

    D.writeDraft("a", "Moitié d'une");
    D.writeDraft("b", "Autre chose");
    expect(reload("a", "b", "c")).toEqual(["Moitié d'une", "Autre chose", ""]);
    D.writeDraft("a", "");
    expect(reload("a")).toEqual([""]);

    for (const [id, text] of [
      ["t1", "Un"],
      ["t2", "Deux"],
      ["t3", "Trois"],
    ] as const)
      D.writeDraft(id, text);
    D.forgetDrafts(["t1", "t3"]);
    expect(read("t1", "t2", "t3")).toEqual(["", "Deux", ""]);
    D.clearAllDrafts();
    expect([kept.has(KEY), D.readDraft("t2")]).toEqual([false, ""]);
    kept.set(KEY, '{"a":{"text":3},"b":{"text":"ok","at":1},"c":null}');
    expect(read("a", "b")).toEqual(["", "ok"]);

    vi.useFakeTimers();
    for (let n = 0; n <= D.MAX_DRAFTS; n++) putAt(1_000 + n, `t${n}`, `texte ${n}`);
    expect(reload("t0", `t${D.MAX_DRAFTS}`)).toEqual(["", `texte ${D.MAX_DRAFTS}`]);
    D.writeDraft("long", "x".repeat(D.MAX_DRAFT_CHARS + 10));
    expect(D.readDraft("long")).toHaveLength(D.MAX_DRAFT_CHARS);

    D.clearAllDrafts();
    putAt(5_000, "0", "numeric-key-oldest");
    for (let n = 1; n < D.MAX_DRAFTS; n++) D.writeDraft(`t${n}`, `texte ${n}`);
    D.writeDraft("latest", "tout frais");
    expect(reload("latest")).toEqual(["tout frais"]);

    vi.useRealTimers();
    D.clearAllDrafts();
    D.writeDraft("tab1", "Depuis onglet 1");
    const raw = JSON.parse(kept.get(KEY) ?? "{}") as Record<string, { text: string; at: number }>;
    raw.tab2 = { text: "Depuis onglet 2", at: Date.now() + 10 };
    kept.set(KEY, JSON.stringify(raw));
    D.writeDraft("tab1-other", "Encore onglet 1");
    expect(reload("tab1", "tab2", "tab1-other")).toEqual([
      "Depuis onglet 1",
      "Depuis onglet 2",
      "Encore onglet 1",
    ]);
  });

  it("evicts oldest on quota, retains unsaved drafts in memory across full/private storage, and flushes later", () => {
    vi.useFakeTimers();
    stubLimited((v) => v.length > 180);
    putAt(1_000, "old-1", "a".repeat(60));
    putAt(2_000, "old-2", "b".repeat(60));
    putAt(3_000, "newest", "c".repeat(80));
    vi.useRealTimers();
    expect(reload("newest", "old-1")).toEqual(["c".repeat(80), ""]);

    kept.clear();
    D.forgetDraftsInMemory();
    stubLimited((v) => v.length > 100);
    D.writeDraft("a", "A".repeat(150));
    expect(D.readDraft("a")).toHaveLength(150);
    D.writeDraft("b", "ok");
    expect([D.readDraft("a").length, D.readDraft("b")]).toEqual([150, "ok"]);
    expect(reload("a", "b")).toEqual(["", "ok"]);

    kept.clear();
    D.forgetDraftsInMemory();
    let full = true;
    stubLimited(() => full);
    D.writeDraft("a", "Écrit avant de changer de fil");
    expect(D.readDraft("a")).toBe("Écrit avant de changer de fil");
    full = false;
    D.writeDraft("b", "première version");
    full = true;
    D.writeDraft("b", "seconde version, plus longue");
    expect(D.readDraft("b")).toBe("seconde version, plus longue");
    D.writeDraft("b", "");
    D.forgetDrafts(["a"]);
    expect(read("a", "b")).toEqual(["", ""]);
    D.writeDraft("c", "Encore en mémoire");
    full = false;
    D.writeDraft("d", "Écrit");
    expect(reload("b", "c", "d")).toEqual(["", "Encore en mémoire", "Écrit"]);

    const fail = () => {
      throw new Error("private");
    };
    vi.stubGlobal("localStorage", { getItem: fail, setItem: fail });
    D.forgetDraftsInMemory();
    D.writeDraft("a", "Gardé ici");
    expect(D.readDraft("a")).toBe("Gardé ici");
  });
});
