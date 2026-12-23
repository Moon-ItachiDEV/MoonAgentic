import type { PendingRequest, Thread } from "@moonagentic/protocol";
import { expect, it } from "vitest";
import { createInbox, type DecisionState } from "./decisions.ts";

function corpus(n: number): DecisionState {
  return {
    threads: Array.from(
      { length: n },
      (_, i) =>
        ({
          id: "fil" + i,
          projectId: i < 25 ? "nord" : "sud",
          title: "Lot " + i,
          status: "running",
          updatedAt: 10,
        }) as Thread,
    ),
    projects: ["nord", "sud"].map((id) => ({ id, name: id, path: "", createdAt: 1 })),
    requests: [],
    questions: [],
    bots: [],
  };
}
it("replays 50 waits, 30 duplicate events and 20 resolutions without actionable history", () => {
  const inbox = createInbox();
  let state = corpus(50);
  const step = (i: number, status: "waiting" | "idle") => {
    state = { ...state, threads: state.threads.map((t, j) => (i === j ? { ...t, status } : t)) };
    inbox.update(state, () => false);
  };
  for (let i = 0; i < 50; i++) step(i, "waiting");
  const original = inbox.get();
  for (let i = 0; i < 30; i++) step(i, "waiting");
  expect(inbox.get()).toBe(original);
  for (let i = 0; i < 20; i++) step(i, "idle");
  expect(inbox.get()).toHaveLength(50);
  const active = inbox.get().filter((r) => r.active);
  expect(new Set(active.map((r) => r.threadId)).size).toBe(30);
  expect(active).toHaveLength(30);
  expect(active.every((r) => r.unread === 1)).toBe(true);
  inbox.read();
  expect(inbox.get().some((r) => r.unread)).toBe(false);
  const changed = {
    ...state,
    threads: state.threads.map((t, i) => (i === 25 ? { ...t, title: "Nouvelle tâche" } : t)),
  };
  inbox.update(changed, () => false);
  expect(inbox.get().filter((r) => r.unread)).toMatchObject([
    { threadId: "fil25", unread: 1, changes: ["decisionRenamed"] },
  ]);
  const failed = {
    ...changed,
    threads: changed.threads.map((t, i) =>
      i === 25 ? { ...t, status: "error" as const, error: "secret" } : t,
    ),
  };
  inbox.update(failed, (id) => id === "nord");
  expect(inbox.get()[0]).toMatchObject({ kind: "failed", active: true });
  expect(inbox.get().filter((r) => r.active)).toHaveLength(25);
  inbox.read();
  inbox.forgetRead();
  expect(inbox.get().some((r) => r.kind === "failed")).toBe(true);
  expect(JSON.stringify(inbox.get())).not.toMatch(/secret|Nouvelle tâche/);
  inbox.update(
    { ...failed, projects: failed.projects.map((p) => ({ ...p, locked: true })) },
    () => false,
  );
  expect(inbox.get()).toEqual([]);
});
it("distinguishes two live item IDs and deactivates the first even with a late duplicate", () => {
  const state = corpus(1);
  state.threads[0]!.status = "waiting";
  const item = (itemId: string): PendingRequest => ({
    threadId: "fil0",
    itemId,
    at: 1,
    options: [],
    title: "a private prompt",
  });
  const inbox = createInbox();
  inbox.update(state, () => false);
  inbox.update({ ...state, requests: [item("a"), item("b"), item("a")] }, () => false);
  expect(inbox.get()).toHaveLength(2);
  inbox.update({ ...state, requests: [item("b")] }, () => false);
  expect(inbox.get().filter((r) => r.active)).toMatchObject([{ itemId: "b" }]);
  inbox.update({ ...state, requests: [] }, () => false);
  expect(inbox.get()).toHaveLength(2);
  expect(inbox.get().every((r) => !r.active)).toBe(true);
  inbox.update(
    {
      ...state,
      threads: state.threads.map((t) => ({ ...t, status: "idle" })),
      requests: [item("b")],
    },
    () => false,
  );
  expect(inbox.get().some((r) => r.active)).toBe(false);
  expect(JSON.stringify(inbox.get())).not.toContain("prompt");
});

it("ignores timestamp-only repeats and names real changes without retaining prompts or choices", () => {
  const inbox = createInbox();
  const state = corpus(1);
  state.threads[0]!.status = "waiting";
  const request: PendingRequest = {
    threadId: "fil0",
    itemId: "r",
    at: 1,
    title: "Libellé privé",
    options: [{ optionId: "1", name: "Accord confidentiel", kind: "allow_once" }],
  };
  const update = (...requests: PendingRequest[]) =>
    inbox.update({ ...state, requests }, () => false);
  update(request);
  inbox.read();
  const viewed = inbox.get();
  for (let at = 2; at <= 31; at++) update({ ...request, at });
  expect(inbox.get()).toBe(viewed);
  const changed: PendingRequest = {
    ...request,
    at: 40,
    options: [{ ...request.options[0]!, kind: "allow_always" }],
  };
  update(changed, request);
  expect(inbox.get()).toMatchObject([{ active: true, unread: 1, changes: ["decisionChoices"] }]);
  update(changed);
  expect(inbox.get()[0]?.unread).toBe(1);
  update({ ...changed, title: "Nouveau libellé privé" });
  expect(inbox.get()[0]?.changes).toEqual(["decisionChoices", "decisionPrompt"]);
  expect(JSON.stringify(inbox.get())).not.toMatch(/privé|confidentiel|allow_always/);
  inbox.update({ ...state, requests: [request], projects: [] }, () => false);
  expect(inbox.get()).toHaveLength(0);
});

it("keeps live errors first after a flood of resolutions, and separates a changed failure from a renamed thread", () => {
  const inbox = createInbox();
  const state = corpus(230);
  const threads = state.threads.map((t, i): Thread =>
    i === 0 ? { ...t, status: "error", error: "Trace privée" } : { ...t, status: "waiting" },
  );
  inbox.update({ ...state, threads }, () => false);
  inbox.read();
  inbox.update(
    {
      ...state,
      threads: threads.map((t, i) =>
        i === 0 ? { ...t, error: "Autre trace privée" } : { ...t, status: "idle" },
      ),
    },
    () => false,
  );
  expect(inbox.get()).toHaveLength(201);
  expect(inbox.get().filter((r) => r.active)).toEqual([inbox.get()[0]]);
  expect(inbox.get()[0]).toMatchObject({
    kind: "failed",
    active: true,
    unread: 1,
    changes: ["decisionError"],
  });
  expect(JSON.stringify(inbox.get())).not.toContain("privée");
});
