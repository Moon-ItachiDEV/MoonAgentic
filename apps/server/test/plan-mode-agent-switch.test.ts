// Issue #403: a thread in plan mode stays in it when MoonAgentic or its coordinator hands it to
// another agent, and never goes, without the user, to an agent that has no plan mode.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentSetting } from "@moonagentic/protocol";
import { describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import { Hub } from "../src/hub.ts";
import { nextFallback } from "../src/quota-relief.ts";
import { planCarry } from "../src/plan-carry.ts";
import { Store } from "../src/store.ts";
import { createCoordinatedEnv, soon, TestClient, useCleanup } from "./helpers.ts";

const HOUR = 3_600_000;
const cleanup = useCleanup();

const modeSetting = (id: string, choices: string[], current = choices[0]!): AgentSetting => ({
  id,
  kind: "mode",
  current,
  choices: choices.map((c) => ({ id: c, name: c })),
});
const effortSetting: AgentSetting = {
  id: "effort",
  kind: "effort",
  current: "low",
  choices: [
    { id: "low", name: "Low" },
    { id: "high", name: "High" },
  ],
};

/** Makes the store believe `agentId` was started here and offers no plan mode. */
function knownWithoutPlan(store: Store, agentId: string) {
  store.setAgentModels(agentId, {
    current: "rapide",
    models: [
      { id: "rapide", name: "Démo rapide" },
      { id: "precis", name: "Démo précis" },
    ],
    settings: [modeSetting("mode", ["agent", "ask"]), effortSetting],
  });
}

function setup() {
  const dir = cleanup.dir("moonagentic-plan-switch-");
  mkdirSync(path.join(dir, ".home"));
  const quotaFile = path.join(dir, "spent.txt");
  const prev = process.env.MOONAGENTIC_DEMO_QUOTA_FILE;
  process.env.MOONAGENTIC_DEMO_QUOTA_FILE = quotaFile;
  const store = new Store(":memory:");
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(dir, ".worktrees"),
    homeDir: path.join(dir, ".home"),
    quotaEveryMs: 0,
    quotaTickMs: 0,
  });
  const client = new TestClient();
  hub.connect(client);
  const projectId = hub.createProject("demo", dir);
  cleanup.first(async () => {
    if (prev === undefined) delete process.env.MOONAGENTIC_DEMO_QUOTA_FILE;
    else process.env.MOONAGENTIC_DEMO_QUOTA_FILE = prev;
    await hub.close();
    store.close();
  });
  const spend = (...models: string[]) => writeFileSync(quotaFile, models.join("\n"));
  const rules = (models: { agentId: string; model: string }[], resume = false) =>
    hub.handle(client, {
      type: "project.setQuotaRules",
      projectId,
      fallback: { on: true, back: true, models },
      ...(resume ? { resume: true } : {}),
    } as never);
  const settled = async (id: string, done: () => boolean) => {
    await vi.waitFor(async () => (await hub.whenIdle(id), expect(done()).toBe(true)), {
      timeout: 30_000,
      interval: 50,
    });
    await hub.whenIdle(id);
    return store.getThread(id)!;
  };
  const planThread = async () => {
    const id = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      model: "precis",
      settings: { mode: "plan" },
      text: "Un",
    } as Parameters<Hub["createThread"]>[0]);
    await hub.whenIdle(id);
    return id;
  };
  return { hub, store, spend, rules, settled, planThread };
}

describe("plan mode across a change of agent (#403)", () => {
  it("planCarry keeps only plan mode, on the new agent's own setting", () => {
    const from = [modeSetting("mode", ["agent", "plan"]), effortSetting];
    const to = [modeSetting("session_mode", ["default", "plan", "acceptEdits"]), effortSetting];
    expect(planCarry(from, { mode: "plan", effort: "high" }, to)).toEqual({
      kind: "carry",
      settings: { session_mode: "plan" },
    });
    expect(planCarry(from, { mode: "agent" }, to)).toEqual({ kind: "none" });
    expect(planCarry(from, { mode: "plan" }, [effortSetting])).toEqual({ kind: "lost" });
    expect(planCarry(from, { mode: "plan" }, [modeSetting("mode", ["agent", "ask"])])).toEqual({
      kind: "lost",
    });
    expect(planCarry(from, { mode: "plan" }, undefined)).toEqual({ kind: "unknown" });
    // Not in plan mode: whatever the new agent offers, nothing to keep.
    expect(planCarry(from, undefined, undefined)).toEqual({ kind: "none" });
  });

  it("nextFallback skips a fallback the thread may not use", () => {
    const rules = {
      fallback: {
        on: true,
        back: false,
        models: [
          { agentId: "b", model: "x" },
          { agentId: "c", model: "y" },
        ],
      },
    };
    const options = { installed: () => true, quota: () => undefined, names: () => [] };
    expect(nextFallback(rules, { agentId: "a", model: "z" }, options)?.agentId).toBe("b");
    expect(
      nextFallback(
        rules,
        { agentId: "a", model: "z" },
        { ...options, usable: (r) => r.agentId !== "b" },
      )?.agentId,
    ).toBe("c");
  });

  it("a quota fallback on another agent keeps plan mode, there and back", async () => {
    const { hub, store, spend, rules, settled, planThread } = setup();
    spend();
    await rules([{ agentId: "demo-2", model: "rapide" }]);
    const id = await planThread();
    expect(store.getThread(id)!.settings?.mode).toBe("plan");
    spend("precis");
    hub.send(id, "Deux");
    const relief = await settled(id, () => store.getThread(id)?.quota?.state === "relief");
    expect(relief.agentId).toBe("demo-2");
    expect(relief.settings?.mode).toBe("plan");
    await settled(id, () => store.getThread(id)?.status === "idle");
    // Its agent really runs in plan mode there: the session reported it.
    expect(store.getThread(id)!.settings?.mode).toBe("plan");
    spend();
    await hub.quotaTick(Date.now() + 3 * HOUR);
    const back = await settled(id, () => !store.getThread(id)?.quota);
    expect(back.agentId).toBe("demo");
    hub.send(id, "Trois");
    await hub.whenIdle(id);
    expect(store.getThread(id)!.settings?.mode).toBe("plan");
  }, 120_000);

  it("a quota fallback never takes a thread in plan mode to an agent without one", async () => {
    const { hub, store, spend, rules, settled, planThread } = setup();
    spend();
    await rules(
      [
        { agentId: "demo-2", model: "rapide" },
        { agentId: "demo", model: "rapide" },
      ],
      true,
    );
    const id = await planThread();
    knownWithoutPlan(store, "demo-2");
    spend("precis");
    hub.send(id, "Deux");
    // demo-2 is skipped: the next fallback, on the same agent, takes over in plan mode.
    const relief = await settled(id, () => store.getThread(id)?.quota?.state === "relief");
    expect(relief.agentId).toBe("demo");
    expect(relief.model).toBe("rapide");
    expect(relief.settings?.mode).toBe("plan");
  }, 120_000);

  it("the user's own change of agent keeps plan mode when the new agent has one", async () => {
    const { hub, store, planThread } = setup();
    const id = await planThread();
    await hub.switchAgent(id, "demo-2");
    expect(store.getThread(id)!.agentId).toBe("demo-2");
    expect(store.getThread(id)!.settings).toEqual({ mode: "plan" });
    hub.send(id, "Deux");
    await hub.whenIdle(id);
    expect(store.getThread(id)!.settings?.mode).toBe("plan");
  }, 120_000);

  it("a thread out of plan mode still starts on the new agent's own settings", async () => {
    const { hub, store } = setup();
    const projectId = store.listProjects()[0]!.id;
    const id = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      settings: { mode: "agent" },
      text: "Un",
    } as Parameters<Hub["createThread"]>[0]);
    await hub.whenIdle(id);
    await hub.switchAgent(id, "demo-2", true);
    expect(store.getThread(id)!.agentId).toBe("demo-2");
    expect(store.getThread(id)!.settings).toBeUndefined();
  }, 120_000);

  it("message_thread keeps plan mode on another agent", async () => {
    const env = await createCoordinatedEnv({ cleanup });
    const tid = env.hub.createThread({
      projectId: env.projectId,
      agentId: "demo",
      permissionMode: "full",
      settings: { mode: "plan" },
      text: "Un",
    } as Parameters<Hub["createThread"]>[0]);
    await env.hub.whenIdle(tid);
    await env.say("/fils");
    await env.hold();
    const users = () => env.store.listItems(tid).filter((i) => i.kind === "user").length;
    const res = await env.call("message_thread", {
      thread_id: tid,
      agent: "demo-2",
      text: "Continue ici",
    });
    expect(res.error).toBeUndefined();
    await soon(() => users()).toBe(2);
    await soon(() => env.store.getThread(tid)!.status).not.toBe("running");
    const after = env.store.getThread(tid)!;
    expect(after.agentId).toBe("demo-2");
    expect(after.settings?.mode).toBe("plan");
    await env.release();
  }, 120_000);

  it("message_thread refuses an agent without plan mode, before cutting or changing anything", async () => {
    const env = await createCoordinatedEnv({ cleanup });
    const tid = env.hub.createThread({
      projectId: env.projectId,
      agentId: "demo",
      permissionMode: "full",
      settings: { mode: "plan" },
      text: "Un",
    } as Parameters<Hub["createThread"]>[0]);
    await env.hub.whenIdle(tid);
    knownWithoutPlan(env.store, "demo-2");
    await env.say("/fils");
    await env.hold();
    const items = env.store.listItems(tid).length;
    const res = await env.call("message_thread", {
      thread_id: tid,
      agent: "demo-2",
      text: "Continue ici",
      mode: "steer",
    });
    expect(res.error).toMatch(/mode plan/);
    expect(res.error).toMatch(/Second agent de démo/);
    const after = env.store.getThread(tid)!;
    expect(after.agentId).toBe("demo");
    expect(after.settings?.mode).toBe("plan");
    expect(env.store.listItems(tid).length).toBe(items);
    // The agent side refuses it too, should anything else ask for it.
    await expect(env.hub.switchAgent(tid, "demo-2", true)).rejects.toThrow(/mode plan/);
    expect(env.store.getThread(tid)!.agentId).toBe("demo");
    await env.release();
  }, 120_000);
});
