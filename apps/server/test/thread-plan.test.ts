import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { createHttpServer } from "../src/http.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { initGitRepo } from "./helpers.ts";

describe("a thread's plan", () => {
  const prevStepMs = process.env.MOONAGENTIC_DEMO_STEP_MS;
  const client: Client = { send: () => undefined };
  let root: string;
  let server: Server;
  let store: Store;
  let hub: Hub;
  let projectId: string;

  beforeAll(async () => {
    process.env.MOONAGENTIC_DEMO_STEP_MS = "0";
    root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-plan-"));
    const repo = path.join(root, "a");
    initGitRepo(repo);
    store = new Store(":memory:");
    hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(root, "worktrees"),
      prWatchMs: 0,
      homeDir: root,
    });
    server = createHttpServer({ hub, token: "app-token" });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    projectId = hub.createProject("a", repo);
  });

  afterAll(async () => {
    server?.closeAllConnections();
    if (server) await new Promise((resolve) => server.close(resolve));
    await hub?.close();
    store?.close();
    rmSync(root, { recursive: true, force: true });
    if (prevStepMs === undefined) delete process.env.MOONAGENTIC_DEMO_STEP_MS;
    else process.env.MOONAGENTIC_DEMO_STEP_MS = prevStepMs;
  });

  const ask = async (threadId: string, text: string) => {
    await hub.handle(client, { type: "thread.send", threadId, text });
    await hub.whenIdle(threadId);
  };
  const open = async (text: string, isolated = false) => {
    const id = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      isolated,
      text,
    });
    await hub.whenIdle(id);
    return id;
  };

  it("tracks update_plan steps with timestamps and strips bidi control characters", async () => {
    const id = await open("/etapes 0 Trouver la cause; Corriger le menu; Ouvrir la PR");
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
    expect(next[0]).toMatchObject({ status: "completed", startedAt: started });
    expect(next[0]!.endedAt).toBeTypeOf("number");
    expect(next[1]).toMatchObject({ status: "in_progress" });
    expect(store.listThreads().find((t) => t.id === id)!.plan!.entries).toHaveLength(3);

    await ask(id, "/etapes 0 \u202Eetirw\u202C Relire; Tester");
    expect(store.getThread(id)!.plan!.entries.map((e) => e.content)).toEqual([
      "etirw Relire",
      "Tester",
    ]);
  });

  it("switches between agent and tool plans, restores on rewind, and omits plans on coordinators", async () => {
    const id = await open("Corrige answer en 5 étapes", true);
    const own = store.getThread(id)!.plan!;
    expect(own.from).toBe("agent");
    expect(own.entries).toHaveLength(5);
    expect(own.entries.every((e) => e.status === "completed")).toBe(true);
    expect(store.listItems(id).some((i) => i.kind === "plan" && i.id === own.item)).toBe(true);

    // Second turn plan, then rewind restores previous plan and clearing to start removes it.
    await ask(id, "Encore en 5 étapes");
    expect(store.getThread(id)!.plan!.item).not.toBe(own.item);
    const users = () => store.listItems(id).filter((i) => i.kind === "user");
    await hub.restore(id, users()[1]!.id);
    expect(store.getThread(id)!.plan).toMatchObject({ from: "agent", item: own.item });
    await hub.restore(id, users()[0]!.id);
    expect(store.getThread(id)!.plan).toBeUndefined();

    // Active tool plan takes precedence over agent plans, then yields once all tool steps finish.
    await ask(id, "/etapes 0 Relire; Tester");
    expect(store.getThread(id)!.plan).toMatchObject({ from: "tool" });
    await ask(id, "Encore en 5 étapes");
    expect(store.getThread(id)!.plan!.entries.map((e) => e.content)).toEqual(["Relire", "Tester"]);

    await ask(id, "/etapes 2 Relire; Tester");
    expect(store.getThread(id)!.plan).toMatchObject({ from: "tool" });
    await ask(id, "Corrige answer en 5 étapes");
    expect(store.getThread(id)!.plan).toMatchObject({ from: "agent" });
    expect(store.getThread(id)!.plan!.entries).toHaveLength(5);

    const coordinatorId = hub.openCoordinator(projectId, "demo");
    await ask(coordinatorId, "Corrige answer en 5 étapes");
    expect(store.listItems(coordinatorId).some((i) => i.kind === "plan")).toBe(true);
    expect(store.getThread(coordinatorId)!.plan).toBeUndefined();
  }, 45_000);
});
