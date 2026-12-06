import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { createHttpServer } from "../src/http.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { initGitRepo, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const prevStepMs = process.env.MOONAGENTIC_DEMO_STEP_MS;
beforeAll(() => {
  process.env.MOONAGENTIC_DEMO_STEP_MS = "0";
});
afterAll(() => {
  if (prevStepMs === undefined) delete process.env.MOONAGENTIC_DEMO_STEP_MS;
  else process.env.MOONAGENTIC_DEMO_STEP_MS = prevStepMs;
});

/** The real server, its bridge reachable, and a project on the demo agents. */
async function served() {
  const root = cleanup.dir("moonagentic-plan-");
  const repo = path.join(root, "a");
  initGitRepo(repo);
  const store = new Store(":memory:");
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
    homeDir: root,
  });
  const server = createHttpServer({ hub, token: "app-token" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.first(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await hub.close();
    store.close();
  });
  const projectId = hub.createProject("a", repo);
  const client: Client = { send: () => undefined };
  const ask = async (threadId: string, text: string) => {
    await hub.handle(client, { type: "thread.send", threadId, text });
    await hub.whenIdle(threadId);
  };
  return { hub, store, projectId, ask };
}

describe("a thread's plan", () => {
  it("is kept by the thread's agent with update_plan, each step's times kept", async () => {
    const { hub, store, projectId, ask } = await served();
    const id = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "/etapes 0 Trouver la cause; Corriger le menu; Ouvrir la PR",
    });
    await hub.whenIdle(id);
    const first = store.getThread(id)!.plan!;
    expect(first.from).toBe("tool");
    expect(first.entries.map((e) => [e.content, e.status])).toEqual([
      ["Trouver la cause", "in_progress"],
      ["Corriger le menu", "pending"],
      ["Ouvrir la PR", "pending"],
    ]);
    const started = first.entries[0]!.startedAt;
    expect(started).toBeTypeOf("number");

    await ask(id, "/etapes 1 Trouver la cause; Corriger le menu; Ouvrir la PR");
    const next = store.getThread(id)!.plan!.entries;
    // The step it was on keeps when it started, and now has when it ended.
    expect(next[0]).toMatchObject({ status: "completed", startedAt: started });
    expect(next[0]!.endedAt).toBeTypeOf("number");
    expect(next[1]).toMatchObject({ status: "in_progress" });
    // Saved with the thread: read again from the database, it is still there.
    expect(store.listThreads().find((t) => t.id === id)!.plan!.entries).toHaveLength(3);
  });

  it("follows the agent's own plan, unless the agent keeps one with the tool", async () => {
    const { hub, store, projectId, ask } = await served();
    const id = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Corrige answer en 5 étapes",
    });
    await hub.whenIdle(id);
    const own = store.getThread(id)!.plan!;
    expect(own.from).toBe("agent");
    expect(own.entries).toHaveLength(5);
    expect(own.entries.every((e) => e.status === "completed")).toBe(true);
    // It names the timeline item it shows, so the phone draws it once, at the top.
    expect(store.listItems(id).some((i) => i.kind === "plan" && i.id === own.item)).toBe(true);

    await ask(id, "/etapes 0 Relire; Tester");
    expect(store.getThread(id)!.plan).toMatchObject({ from: "tool" });
    // The agent's own plan of a later turn no longer takes its place.
    await ask(id, "Encore en 5 étapes");
    expect(store.getThread(id)!.plan!.entries.map((e) => e.content)).toEqual(["Relire", "Tester"]);
  }, 45_000);

  it("gives way to the agent's own once every step of the tool's is done", async () => {
    const { hub, store, projectId, ask } = await served();
    const id = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "/etapes 2 Relire; Tester",
    });
    await hub.whenIdle(id);
    expect(store.getThread(id)!.plan).toMatchObject({ from: "tool" });
    await ask(id, "Corrige answer en 5 étapes");
    expect(store.getThread(id)!.plan).toMatchObject({ from: "agent" });
    expect(store.getThread(id)!.plan!.entries).toHaveLength(5);
  }, 45_000);

  it("keeps its steps as they read: no character turns them around", async () => {
    const { hub, store, projectId } = await served();
    const id = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "/etapes 0 \u202Eetirw\u202C Relire; Tester",
    });
    await hub.whenIdle(id);
    expect(store.getThread(id)!.plan!.entries.map((e) => e.content)).toEqual([
      "etirw Relire",
      "Tester",
    ]);
  });

  it("goes back with the thread to before the message it came with", async () => {
    const { hub, store, projectId, ask } = await served();
    const id = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated: true,
      text: "Corrige answer en 5 étapes",
    });
    await hub.whenIdle(id);
    const first = store.getThread(id)!.plan!.item;
    await ask(id, "Encore en 5 étapes");
    const second = store.getThread(id)!.plan!.item;
    expect(second).not.toBe(first);
    const users = () => store.listItems(id).filter((i) => i.kind === "user");
    // Back to before the second message: the first answer's plan again.
    await hub.restore(id, users()[1]!.id);
    expect(store.getThread(id)!.plan).toMatchObject({ from: "agent", item: first });
    // Back to the start: no plan any more.
    await hub.restore(id, users()[0]!.id);
    expect(store.getThread(id)!.plan).toBeUndefined();
  }, 45_000);

  it("is not kept for a coordinator, whose page shows no pill", async () => {
    const { hub, store, projectId, ask } = await served();
    const coordinatorId = hub.openCoordinator(projectId, "demo");
    await ask(coordinatorId, "Corrige answer en 5 étapes");
    expect(store.listItems(coordinatorId).some((i) => i.kind === "plan")).toBe(true);
    expect(store.getThread(coordinatorId)!.plan).toBeUndefined();
  }, 45_000);
});
