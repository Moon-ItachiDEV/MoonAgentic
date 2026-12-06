import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LineComment } from "./diff.ts";
import {
  MAX_DRAFT_THREADS,
  MAX_DRAFTS,
  readReviewDrafts as read,
  writeReviewDrafts as write,
} from "./review-drafts.ts";
import { stubStorage } from "./test-helpers.ts";

const KEY = "moonagentic.reviewDrafts";
const r = (id: string, text = "À revoir"): LineComment => ({
  id,
  path: "src/app.ts",
  line: 3,
  removed: false,
  code: "export const answer = 42;",
  text,
});

let stored: Map<string, string>;
beforeEach(() => void (stored = stubStorage("localStorage")));
afterEach(() => vi.unstubAllGlobals());

describe("review remarks not sent yet", () => {
  it("persists per thread, clears empties, caps size, and handles corrupt/unavailable storage", () => {
    expect(read("t1")).toEqual([]);
    write("t1", [r("a"), r("b", "Un test manque")]);
    write("t2", [r("c")]);
    expect(read("t1").map((c) => c.text)).toEqual(["À revoir", "Un test manque"]);
    expect(read("t2").map((c) => c.id)).toEqual(["c"]);
    write("t1", [{ ...r("a"), lost: true }]);
    expect(read("t1")).toEqual([r("a")]);

    write("t1", []);
    expect(read("t1")).toEqual([]);
    expect(JSON.parse(stored.get(KEY)!)).toEqual({ t2: expect.anything() });
    write("t2", []);
    expect(JSON.parse(stored.get(KEY)!)).toEqual({});
    stored.clear();
    write("t9", []);
    expect(stored.size).toBe(0);

    for (let i = 0; i < MAX_DRAFT_THREADS + 3; i++) write(`t${i}`, [r("a")], i);
    expect([read("t0"), read("t2")]).toEqual([[], []]);
    expect([read("t3").length, read(`t${MAX_DRAFT_THREADS + 2}`).length]).toEqual([1, 1]);
    const many = Array.from({ length: MAX_DRAFTS + 5 }, (_, i) => r(`r${i}`));
    write("big", many, 1_000);
    expect([read("big").length, read("big").at(-1)?.id]).toEqual([
      MAX_DRAFTS,
      `r${MAX_DRAFTS + 4}`,
    ]);

    stored.set(KEY, "pas du JSON");
    expect(read("t1")).toEqual([]);
    const corrupt = { t1: { at: 1, comments: [{ id: "x" }, r("ok"), null] }, t2: [] };
    stored.set(KEY, JSON.stringify(corrupt));
    expect([read("t1"), read("t2")]).toEqual([[r("ok")], []]);

    const fail = () => {
      throw new Error("refusé");
    };
    vi.stubGlobal("localStorage", { getItem: fail, setItem: fail });
    expect(read("t1")).toEqual([]);
    expect(() => write("t1", [r("a")])).not.toThrow();
  });
});
