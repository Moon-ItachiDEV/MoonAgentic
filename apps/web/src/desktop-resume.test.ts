import type { Project, ReviewFile, Thread } from "@moonagentic/protocol";
import { expect, it, vi } from "vitest";
import {
  checkpoint,
  parseView,
  restore,
  fileMarks,
  rememberReview,
  readCommitBatch,
  writeCommitBatch,
  resumeReview,
} from "./desktop-resume.ts";
const thread = {
  id: "t",
  projectId: "p",
  workspace: { base: "main" },
  updatedAt: 10,
  status: "running",
} as Thread;
const s = { projects: [{ id: "p" } as Project], threads: [thread], requests: [], questions: [] };
const initial = { pane: true, overview: false, plan: false };
it("restores only a still accessible target and never accepts a forged file list", () => {
  const before = checkpoint(
    s,
    { ...initial, thread: "t", review: { tab: "changes", selected: [] } },
    2,
    20,
  );
  expect(parseView(JSON.stringify(before))).toEqual(before);
  for (const raw of [
    "{",
    "x".repeat(90000),
    JSON.stringify({ ...before, review: { tab: "changes", selected: ["notes.md"] } }),
  ])
    expect(parseView(raw)).toBeUndefined();
  expect(
    restore(before, { ...s, projects: [{ ...s.projects[0]!, locked: true }] }, "t").view,
  ).toBeUndefined();
  expect(restore(before, { ...s, threads: [] }, "t").message).toContain("supprimée");
  expect(restore(before, s, "other").view).toBeUndefined();
  const next = restore(
    before,
    { ...s, threads: [{ ...thread, status: "idle", updatedAt: 40 }] },
    "t",
  );
  expect(next.message).toMatch(/modifiés depuis la veille · 1.*1 → 0.*confirmation · 2/);
  expect(next.view?.review).toEqual(before.review);
  const side = checkpoint(s, { ...initial, project: "p", side: "t", settings: "env" }, 0);
  expect(restore(side, s, undefined, "p").view?.side).toBe("t");
  expect(restore(side, { ...s, threads: [] }, undefined, "p").view).toMatchObject({
    settings: "env",
    side: undefined,
  });
});
it("reopens the current patch without reselecting a file silently changed, renamed, truncated or binary", async () => {
  const file: ReviewFile = {
    path: "private/example",
    added: 2,
    removed: 1,
    status: "modified",
    patch: "@@ +example",
  };
  const prior = rememberReview("changes", file.path, [file], await fileMarks([file]), false);
  expect(JSON.stringify(prior)).not.toContain("example");
  for (const fresh of [
    { ...file, patch: "@@ different" },
    { ...file, path: "elsewhere" },
    { ...file, truncated: true },
    { ...file, added: null },
  ]) {
    const next = resumeReview(prior, await fileMarks([fresh]));
    expect(next.message).toBeTruthy();
    expect(next.selection.size).toBe(0);
    expect(next.shown).toBe(fresh.path === file.path ? file.path : null);
  }
  const intact = resumeReview(prior, await fileMarks([file]));
  expect([...intact.selection]).toEqual([file.path]);
  expect(intact.message).toBeUndefined();
});

it("keeps only checked fingerprints in the same tab, scoped to the thread", async () => {
  const values = new Map<string, string>();
  const set = vi.fn((k: string, v: string) => values.set(k, v));
  vi.stubGlobal("sessionStorage", {
    setItem: set,
    removeItem: (k: string) => values.delete(k),
    getItem: (k: string) => values.get(k) ?? null,
  });
  try {
    const file: ReviewFile = {
      path: "drafts/private-note.txt",
      added: 1,
      removed: 0,
      status: "modified",
      patch: "@@ private-change",
    };
    const other = { ...file, path: "drafts/other.txt" };
    const marks = await fileMarks([file, other]);
    const prior = rememberReview("files", file.path, [file], marks, true);
    expect(readCommitBatch("a")).toBeUndefined();
    writeCommitBatch("a", prior);
    const raw = [...values.values()][0]!;
    expect(raw).not.toMatch(/drafts|private|shown|reader|files/);
    const saved = readCommitBatch("a")!;
    expect(saved).toEqual({ tab: "changes", selected: prior.selected, incomplete: false });
    expect([...resumeReview(saved, marks).selection]).toEqual([file.path]);
    expect(readCommitBatch("b")).toBeUndefined();
    // A failed reduction of the batch must not restore a broader old choice.
    set.mockImplementationOnce(() => {
      throw Error("full");
    });
    writeCommitBatch("a", { tab: "changes", selected: [] });
    expect(readCommitBatch("a")).toEqual({ tab: "changes", selected: [], incomplete: true });
    const key = [...values.keys()][0]!;
    for (const broken of [
      "{",
      "null",
      JSON.stringify({ selected: [file.path] }),
      "0".repeat(40001),
    ]) {
      values.set(key, broken);
      expect(readCommitBatch("a")).toEqual({ tab: "changes", selected: [], incomplete: true });
    }
    writeCommitBatch("a");
    expect(readCommitBatch("a")).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});
