import { afterEach, describe, expect, it, vi } from "vitest";
import { makeThread, makeAgent } from "./test-helpers.ts";
import { compareRoute, confirmHandoff, onHandoff, setThreadModel } from "./thread-model.ts";
import { connection } from "./connection.ts";
import { threadMarkdown } from "./export.ts";
const thread = makeThread({ agentId: "a", model: "m", settings: { effort: "high", mode: "plan" } });
const effort = {
  kind: "effort" as const,
  id: "effort",
  current: "low",
  choices: ["low", "high"].map((id) => ({ id, name: id })),
};
const from = makeAgent({ id: "a", settings: [effort] });
const to = makeAgent({ id: "b", name: "B", settings: [{ ...effort, id: "thinking" }] });
const route = { agentId: "b", model: "z" };
afterEach(() => {
  vi.restoreAllMocks();
});
describe("verified route changes", () => {
  it("translates compatible effort ids, honours explicit choices, drops unsupported ones and keeps a pending plan", () => {
    expect(compareRoute(thread, route, [from, to])).toMatchObject({
      planning: true,
      settings: { thinking: "high" },
    });
    expect(
      compareRoute(thread, { ...route, settings: { thinking: "low" } }, [from, to]).settings,
    ).toEqual({ thinking: "low" });
    expect(
      compareRoute(thread, route, [from, { ...to, modelSettings: { z: [] } }]).settings,
    ).toBeUndefined();
    expect(compareRoute(makeThread({ pendingPlan: true }), route, []).planning).toBe(true);
  });
  it("only opens a review on selection, no RPC until consent", async () => {
    const ask = vi.spyOn(connection, "ask").mockRejectedValue(new Error("Pas de confirmation"));
    const send = vi.spyOn(connection, "send").mockReturnValue(true);
    const preview = vi.fn();
    const close = onHandoff(preview);
    setThreadModel(thread.id, route);
    close();
    setThreadModel(thread.id, route);
    expect(preview).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    const current = connection.getState();
    vi.spyOn(connection, "getState").mockReturnValue({
      ...current,
      status: "open",
      agents: [from, to],
      threads: [thread],
    });
    await expect(confirmHandoff(thread, to, route, true, false)).rejects.toThrow("historique");
    expect(ask).not.toHaveBeenCalled();
    await expect(confirmHandoff(thread, to, route, true, true)).rejects.toThrow(
      "Pas de confirmation",
    );
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "thread.handoff",
        agentId: "b",
        model: "z",
        planning: true,
        confirmHistory: true,
      }),
      90000,
    );
    expect(ask).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });
  it("does not leave a delayed handoff after an offline, busy or superseded confirmation", async () => {
    const ask = vi.spyOn(connection, "ask");
    const state = {
      ...connection.getState(),
      status: "open" as const,
      agents: [from, to],
      threads: [thread],
    };
    const get = vi.spyOn(connection, "getState");
    for (const next of [
      { ...state, status: "closed" as const },
      { ...state, threads: [] },
      { ...state, threads: [{ ...thread, updatedAt: 2 }] },
      { ...state, threads: [{ ...thread, status: "running" as const }] },
      { ...state, agents: [{ ...to, name: "X" }] },
    ]) {
      get.mockReturnValue(next);
      await expect(confirmHandoff(thread, to, route, true, true)).rejects.toThrow();
    }
    expect(ask).not.toHaveBeenCalled();
  });
  it("keeps the original signature on a slice even after rename or removal", () => {
    const item = {
      kind: "agent" as const,
      id: "item",
      at: 1,
      text: "bonjour",
      agentId: "b",
      authorName: "Nom d’origine",
    };
    for (const agents of [[from, to], []])
      expect(threadMarkdown(thread, [item], agents)).toContain("## Nom d’origine");
  });
});
