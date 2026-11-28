// `/plan`: the agent proposes, the user says go. Neither « Accès complet » nor MoonAgentic's
// own tools may carry the agent past that on their own.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inPlanMode } from "@moonagentic/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { createHttpServer } from "../src/http.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
const soon = <T>(read: () => T) => expect.poll(read, { timeout: 20_000 });

function repoAt(dir: string) {
  mkdirSync(dir);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  writeFileSync(path.join(dir, "README.md"), "# Demo\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
}

/** The real server, its bridge reachable, a project on the demo agents. */
async function served() {
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-planmode-"));
  repoAt(path.join(root, "a"));
  const store = new Store(path.join(root, "state.sqlite"));
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
    homeDir: root,
  });
  const server = createHttpServer({ hub, token: "app-token" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await hub.close();
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const projectId = hub.createProject("a", path.join(root, "a"));
  const client: Client = { send: () => undefined };
  const say = async (threadId: string, text: string) => {
    await hub.handle(client, { type: "thread.send", threadId, text });
    await hub.whenIdle(threadId);
    return store.getThread(threadId)!.summary;
  };
  return { hub, store, projectId, client, say };
}

describe("plan mode", () => {
  it("is read from the thread's own value of the agent's mode", () => {
    const settings = [
      {
        id: "mode",
        kind: "mode" as const,
        current: "default",
        choices: [
          { id: "default", name: "Default" },
          { id: "plan", name: "Plan Mode" },
        ],
      },
      { id: "effort", kind: "effort" as const, current: "high", choices: [] },
    ];
    expect(inPlanMode(settings, { mode: "plan" })).toBe(true);
    expect(inPlanMode(settings, { mode: "default" })).toBe(false);
    // No value of its own yet: the agent's.
    expect(inPlanMode(settings, undefined)).toBe(false);
    expect(inPlanMode([{ ...settings[0]!, current: "plan" }], {})).toBe(true);
    expect(inPlanMode(undefined, { mode: "plan" })).toBe(false);
  });

  it("keeps the coordinator from opening a thread until the user leaves it", async () => {
    const { hub, store, projectId, say } = await served();
    const coordinatorId = hub.openCoordinator(projectId, "demo");
    await say(coordinatorId, "/fils");
    await hub.setSetting(coordinatorId, "mode", "plan");
    const told = await say(coordinatorId, "/ouvre Audit d'architecture");
    expect(told).toMatch(/^Mode plan : n'appelle pas « open_thread » maintenant/);
    expect(store.listThreads().filter((t) => t.openedBy === coordinatorId)).toEqual([]);

    // Plan approved, back in its usual mode: it opens it.
    await hub.setSetting(coordinatorId, "mode", "agent");
    expect(await say(coordinatorId, "/ouvre Audit d'architecture")).toBe(
      "J'ai ouvert le fil « Audit d'architecture ».",
    );
    expect(store.listThreads().filter((t) => t.openedBy === coordinatorId)).toHaveLength(1);
  });

  it("leaves the approval of the plan to the user, even in full access", async () => {
    const { hub, store, projectId, client, say } = await served();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "/fils",
    });
    await hub.whenIdle(threadId);
    await hub.setSetting(threadId, "mode", "plan");
    await hub.handle(client, { type: "thread.send", threadId, text: "/plan-pret" });
    // The request to leave plan mode waits for the user, where full access lets others pass.
    await soon(() => store.getThread(threadId)!.status).toBe("waiting");
    const request = hub.snapshot().requests.find((r) => r.threadId === threadId)!;
    expect(request).toBeDefined();
    await hub.handle(client, {
      type: "permission.respond",
      threadId,
      itemId: request.itemId,
      optionId: "default",
    });
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)!.summary).toBe("Plan validé.");
    expect(store.getThread(threadId)!.settings).toMatchObject({ mode: "agent" });

    // Out of plan mode, the same request passes on its own in full access, as before.
    expect(await say(threadId, "/plan-pret")).toBe("Plan validé.");
  }, 30_000);
});
