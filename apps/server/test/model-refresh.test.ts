import { expect, it, vi } from "vitest";
import { pickAutoReviewTeam } from "../src/pr-review-github.ts";
import { AgentSession } from "../src/session.ts";
import { createHubEnv, TestClient, useCleanup, writeMockSettingsAgent } from "./helpers.ts";

const cleanup = useCleanup();

function setup() {
  const env = createHubEnv({ cleanup });
  const { hub, dir, projectId, client } = env;
  const { script, setCfg } = writeMockSettingsAgent(dir);
  const agentId = hub.addCustomAgent({ name: "Mock", command: process.execPath, args: [script] });
  const info = () => hub.snapshot().agents.find((agent) => agent.id === agentId)!;
  const ids = () => info().models?.map((m) => m.id);
  const discover = () => hub.handle(client, { type: "agent.discover", agentId, projectId });
  const start = () =>
    hub.createThread({ projectId, agentId, permissionMode: "full", model: "sonnet", text: "test" });
  return { ...env, agentId, setCfg, info, ids, discover, start };
}

it("keeps the saved reviewer on a failed refresh and clears the warning on a fresh session", async () => {
  const { hub, agentId, setCfg, discover, info, start } = setup();
  await discover();
  setCfg({ failNew: true });
  await discover();
  expect(info().modelsError).toContain("Catalogue indisponible");
  const choice = { agentId, model: "opus" };
  const team = pickAutoReviewTeam({ review: [choice, null, null] }, hub.snapshot().agents, {});
  expect(team.reviewers).toEqual([choice]);
  setCfg({});
  await hub.whenIdle(start());
  expect(info().check?.ok).toBe(true);
  expect(info().modelsError).toBeUndefined();
});

it("keeps new choices across old settings updates and resumes the same session on the new model", async () => {
  const { hub, client, store, setCfg, discover, ids, start } = setup();
  setCfg({ models: ["sonnet"] });
  const threadId = start();
  await hub.whenIdle(threadId);
  const sessionId = store.getSessionId(threadId);
  expect(sessionId).toBeTruthy();
  expect(ids()).toEqual(["sonnet"]);
  setCfg({ models: ["sonnet", "opus"] });
  await discover();
  await hub.setSetting(threadId, "effort", "high");
  await hub.setSetting(threadId, "mode", "plan");
  expect(ids()).toEqual(["sonnet", "opus"]);
  await hub.setModel(threadId, "opus");
  await hub.handle(client, { type: "thread.send", threadId, text: "suite" });
  await hub.whenIdle(threadId);
  expect(store.getSessionId(threadId)).toBe(sessionId);
  expect(store.listItems(threadId).filter((item) => item.kind === "agent")).toMatchObject([
    { text: "ran:sonnet:medium:default" },
    { text: "ran:opus:high:plan" },
  ]);
});

it("publishes completion only after closing the discovery, even when a thread starts meanwhile", async () => {
  const { hub, setCfg, discover, info, ids, start } = setup();
  let release!: () => void;
  const closed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const close = AgentSession.prototype.close;
  const spy = vi.spyOn(AgentSession.prototype, "close").mockImplementationOnce(async function (
    this: AgentSession,
  ) {
    await closed;
    await close.call(this);
  });
  const pending = discover();
  try {
    await expect.poll(() => spy.mock.calls.length, { timeout: 10_000 }).toBe(1);
    await hub.whenIdle(start());
    expect(info().check).toBeUndefined();
  } finally {
    release();
    spy.mockRestore();
    await pending;
  }
  const first = info().check!.at;
  setCfg({ models: ["sonnet"] });
  await discover();
  expect(info().check!.at).toBeGreaterThan(first);
  expect(ids()).toEqual(["sonnet"]);
});

it("keeps the last project for the same window only", async () => {
  const { hub, client, agentId, projectPath, homeDir, discover } = setup();
  const start = vi.spyOn(AgentSession, "start");
  try {
    await discover();
    await hub.handle(client, { type: "agent.discover", agentId });
    await hub.handle(new TestClient(), { type: "agent.discover", agentId });
    expect(start.mock.calls.map(([options]) => options.cwd)).toEqual([
      projectPath,
      projectPath,
      homeDir,
    ]);
  } finally {
    start.mockRestore();
  }
});

it("skips a withdrawn fallback without removing the saved ranking", async () => {
  const { hub, store, projectId, client, agentId, setCfg, discover, start } = setup();
  await discover();
  const models = ["haiku", "opus"].map((model) => ({ agentId, model }));
  await hub.handle(client, {
    type: "project.setQuotaRules",
    projectId,
    fallback: { on: true, back: true, models },
  });
  setCfg({ models: ["sonnet", "opus"], quota: "sonnet" });
  await discover();
  const id = start();
  await expect
    .poll(() => store.getThread(id), { timeout: 10_000 })
    .toMatchObject({ model: "opus", status: "idle" });
  expect(
    hub.snapshot().projects.find((project) => project.id === projectId)?.quota?.fallback?.models,
  ).toEqual(models);
});
