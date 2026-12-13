import type { Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { projectFocus } from "./project-focus.ts";
import { makeProject, makeThread } from "./test-helpers.ts";

const t = (id: string, patch: Partial<Thread> = {}) => makeThread({ id, title: id, ...patch });
const pr = (patch: Partial<NonNullable<Thread["pr"]>> = {}): NonNullable<Thread["pr"]> => ({
  url: "https://github.com/moon/demo/pull/42",
  number: 42,
  state: "open",
  checks: "passed",
  ...patch,
});
const ids = (threads: Thread[], filter: "answer" | "fix" | "ready", projects = [makeProject()]) =>
  projectFocus(projects, threads, filter).map((r) => r.thread.id);

describe("project filters", () => {
  it("uses the filtered project order and the oldest update first within each one", () => {
    const threads = [
      t("new", { updatedAt: 9, status: "waiting" }),
      t("old", { updatedAt: 2, status: "waiting" }),
      t("other", { updatedAt: 10, status: "waiting", projectId: "o" }),
    ];
    expect(ids(threads, "answer", [makeProject({ id: "o" }), makeProject()])).toEqual([
      "other",
      "old",
      "new",
    ]);
    expect(ids(threads, "answer")).toEqual(["old", "new"]);
    expect(threads.map((x) => x.id)).toEqual(["new", "old", "other"]);
  });
  it("has one entry per review and directs a coordinator to its own conversation", () => {
    const threads = [
      t("a", { status: "waiting", kind: "coordinator" }),
      t("b", { kind: "coordinator", status: "error" }),
      t("c"),
      t("d", { role: "reviewer", status: "waiting", parentId: "c" }),
      t("e", { status: "waiting", parentId: "c" }),
    ];
    expect(ids(threads, "answer")).toEqual(["a", "c"]);
    expect(ids(threads, "fix")).toEqual([]);
  });
  it("keeps locked, archived, bot, out-of-project and automatically deferred work off the list", () => {
    const projects = [
      makeProject(),
      makeProject({ id: "l", locked: true }),
      makeProject({ id: "a", archived: true }),
      makeProject({ id: "d", name: "Discussions", path: "/Discussions" }),
    ];
    const threads = [
      ...["l", "a", "d", "missing"].map((projectId) =>
        t(projectId, { projectId, status: "waiting" }),
      ),
      t("arch", { archived: true, status: "waiting" }),
      t("bot", { bot: "b", status: "waiting" }),
      t("quota", { status: "waiting", quota: { state: "wait", agentId: "demo", since: 1 } }),
      t("review"),
      t("child", { parentId: "review", projectId: "l", status: "waiting" }),
    ];
    expect(ids(threads, "answer", projects)).toEqual([]);
  });
  it("does not promote running, draft, pending or blocked PRs to ready", () => {
    const threads = [
      t("busy", { status: "running", pr: pr() }),
      t("draft", { pr: pr({ state: "draft" }) }),
      t("pending", { pr: pr({ checks: "pending" }) }),
      t("hold", { pr: pr({ blocked: true }) }),
      t("done", { pr: pr({ state: "merged" }) }),
      t("ok", { pr: pr() }),
    ];
    expect(ids(threads, "ready")).toEqual(["ok"]);
    expect(ids(threads, "fix")).toEqual([]);
  });
  it("never duplicates a thread when an answer, a failure and a PR compete", () => {
    const threads = [
      t("x", { pr: pr({ checks: "failed" }), status: "waiting" }),
      t("y", { status: "error", pr: pr() }),
      t("z", { pr: pr({ checks: "failed" }) }),
      t("c", { pr: pr({ conflicts: true }) }),
    ];
    expect(ids(threads, "answer")).toEqual(["x"]);
    expect(ids(threads, "fix")).toEqual(["y", "z", "c"]);
    expect(ids(threads, "ready")).toEqual([]);
  });
});

it("shows all 89 active failures, once each, across ten projects", () => {
  const projects = Array.from({ length: 10 }, (_, i) => makeProject({ id: "p" + i }));
  const threads = Array.from({ length: 93 }, (_, i) =>
    t("t" + i, { projectId: "p" + (i % 10), status: "error", archived: i >= 89 }),
  );
  const rows = projectFocus(projects, threads, "fix");
  expect(rows).toHaveLength(89);
  expect(new Set(rows.map((r) => r.thread.id))).toEqual(
    new Set(threads.slice(0, 89).map((t) => t.id)),
  );
  expect(
    rows.every((r) => r.reason === "Erreur du fil" && r.project.id === r.thread.projectId),
  ).toBe(true);
  expect(ids(threads, "ready", projects)).toEqual([]);
  expect(ids(threads, "answer", projects)).toEqual([]);
});

it("keeps automatic retries out of human decisions and explains what a coordinator needs", () => {
  const threads = [
    t("queued", { status: "error", inLine: true }),
    t("held", { status: "waiting", held: "auto" }),
    t("ask", { kind: "coordinator", status: "waiting" }),
    t("plain", { status: "error" }),
    t("nocheck", { pr: pr({ checks: "none" }) }),
  ];
  expect(ids(threads, "fix")).toEqual(["plain"]);
  expect(ids(threads, "answer")).toEqual(["ask"]);
  expect(projectFocus([makeProject()], threads, "answer")[0]?.reason).toMatch(/réponse/i);
  expect(projectFocus([makeProject()], threads, "ready")[0]?.reason).toMatch(/inconnu/i);
});
