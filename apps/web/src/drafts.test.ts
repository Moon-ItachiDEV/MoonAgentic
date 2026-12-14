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

  it("counts private and saved drafts until a write, erasure or revocation and detaches its observer", async () => {
    const counts: ReturnType<typeof D.draftTally>[] = [];
    const stop = D.onDraftChange(() => counts.push(D.draftTally()));
    try {
      stubLimited((v) => v.includes("secret"));
      D.writeDraft("one", "public");
      await Promise.resolve();
      D.writeDraft("two", "secret");
      await Promise.resolve();
      D.writeDraft("two", "");
      await Promise.resolve();
      D.clearAllDrafts();
    } finally {
      stop();
    }
    D.writeDraft("three", "later");
    await Promise.resolve();
    expect(counts).toEqual([
      { saved: 1, temporary: 0 },
      { saved: 1, temporary: 1 },
      { saved: 1, temporary: 0 },
      { saved: 0, temporary: 0 },
    ]);
  });

  it("counts partial drafts once, drops each temporary editor on close and clears the inventory on revocation", async () => {
    D.writeDraft("one", "saved text with an unsent image");
    D.writeDraft("two", "saved in full");
    const contents = [...kept];
    const seen: ReturnType<typeof D.draftTally>[] = [];
    const stop = D.onDraftChange(() => seen.push(D.draftTally()));
    const home = D.trackTemporaryDrafts(1);
    const attachment = D.trackTemporaryDrafts(1, "one");
    const replies = D.trackTemporaryDrafts(2);
    expect(D.draftTally()).toEqual({ saved: 1, temporary: 4 });
    expect([...kept]).toEqual(contents);
    home();
    home();
    attachment();
    replies();
    expect(seen).toEqual([
      { saved: 2, temporary: 1 },
      { saved: 1, temporary: 2 },
      { saved: 1, temporary: 4 },
      { saved: 1, temporary: 3 },
      { saved: 2, temporary: 2 },
      { saved: 2, temporary: 0 },
    ]);
    stop();
    stubLimited(() => true);
    D.writeDraft("one", "replacement held in memory");
    const partial = D.trackTemporaryDrafts(1, "one");
    expect(D.draftTally()).toEqual({ saved: 1, temporary: 1 });
    D.clearAllDrafts();
    partial();
    await Promise.resolve();
    expect(D.draftTally()).toEqual({ saved: 0, temporary: 0 });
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

describe("a composer clearing its own draft", () => {
  it("does not erase different text saved by another tab, even on a second clear", () => {
    D.writeDraft("a", "initial");
    D.writeDraft("a", "more recent");
    D.writeDraft("a", "", "initial");
    D.writeDraft("a", "", "");
    expect(reload("a")).toEqual(["more recent"]);
    D.writeDraft("a", "", "more recent");
    expect(reload("a")).toEqual([""]);
  });
  it("compares what could actually be saved, including a cut before an emoji", () => {
    const value = "x".repeat(D.MAX_DRAFT_CHARS - 1) + "😀";
    D.writeDraft("a", value);
    D.writeDraft("a", "", value);
    expect(reload("a")).toEqual([""]);
  });
  it("does not remove another tab's text on an empty or image-only send", () => {
    D.writeDraft("a", "notes");
    D.writeDraft("a", "", "");
    expect(reload("a")).toEqual(["notes"]);
    D.forgetDrafts(["a"]);
    expect(reload("a")).toEqual([""]);
  });
});

import { versionsFor, discardVersion } from "./draft-history.ts";
import { takePrLinks } from "./pr-links.ts";
describe("concurrent drafts", () => {
  it("retains each writer separately across reloads, restores links and expires old versions", () => {
    vi.useFakeTimers();
    const a = "Revoir https://github.com/orion/project/pull/42";
    D.writeDraft("one", a, "", "A");
    D.writeDraft("one", "autre texte", "", "B");
    D.writeDraft("one", "version B", "autre texte", "B");
    reload("one");
    const versions = versionsFor("one");
    expect(versions).toHaveLength(2);
    const remote = versions.find((v) => v.id === "A")!;
    expect(takePrLinks(remote.text).links[0]?.number).toBe(42);
    D.writeDraft("one", "révision", a, "A");
    discardVersion(remote);
    expect(
      versionsFor("one")
        .map((v) => v.text)
        .sort(),
    ).toEqual(["révision", "version B"]);
    D.writeDraft("one", "", "version B");
    expect(versionsFor("one").map((v) => v.text)).toEqual(["révision"]);
    vi.advanceTimersByTime(15 * 86400_000);
    expect(versionsFor("one")).toHaveLength(0);
  });
  it("purges every slot on removal or revocation", () => {
    D.writeDraft("one", "Un", "", "A");
    D.writeDraft("two", "Deux", "", "B");
    D.forgetDrafts(["one"]);
    expect(versionsFor("one")).toEqual([]);
    expect(versionsFor("two")).toHaveLength(1);
    D.clearAllDrafts();
    expect(versionsFor("two")).toEqual([]);
  });
});
