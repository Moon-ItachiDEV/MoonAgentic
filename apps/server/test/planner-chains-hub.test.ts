import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PlanLaunch, ServerMessage } from "@moonagentic/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";

class TestClient implements Client {
  readonly messages: ServerMessage[] = [];
  send(message: ServerMessage): void {
    this.messages.push(message);
  }
}

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function repoAt(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  writeFileSync(path.join(dir, "README.md"), "# Demo\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
}

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-plan-chains-"));
  const repoDir = path.join(root, "repo");
  const worktreesDir = path.join(root, "worktrees");
  repoAt(repoDir);
  const store = new Store(path.join(root, "state.sqlite"));
  const openHub = () =>
    new Hub(store, new Agents({ demo: true }), {
      worktreesDir,
      prWatchMs: 0,
      homeDir: root,
    });
  const hub = openHub();
  const client = new TestClient();
  hub.connect(client);
  const projectId = hub.createProject("demo", repoDir);
  cleanups.push(async () => {
    await hub.close();
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { root, store, hub, openHub, client, projectId };
}

const FULL_LAUNCH: PlanLaunch = { agentId: "demo", permissionMode: "full" };

const firstUserText = (store: Store, threadId: string): string => {
  const first = store.listItems(threadId).find((item) => item.kind === "user");
  return first?.kind === "user" ? first.text : "";
};

describe("planner chains with Hub (shutdown, pause, cancel)", () => {
  it("postpones an interrupted card on hub.close() without launching or cascading chains, including across restart", async () => {
    const { hub, openHub, store, client, projectId } = setup();

    const card1 = hub.planner.add({ projectId, title: "Regarde" });
    const card2 = hub.planner.add({ projectId, title: "Synthèse" });
    const card3 = hub.planner.add({ projectId, title: "Publication" });

    await hub.handle(client, {
      type: "plan.chain",
      requestId: "c2",
      id: card2.id,
      after: [card1.id],
      launch: FULL_LAUNCH,
    });
    await hub.handle(client, {
      type: "plan.chain",
      requestId: "c3",
      id: card3.id,
      after: [card2.id],
      launch: FULL_LAUNCH,
    });

    await hub.handle(client, {
      type: "plan.run",
      requestId: "r1",
      id: card1.id,
      agentId: "demo",
      permissionMode: "supervised",
    });

    const card1ThreadId = store.getPlanTask(card1.id)!.threadId!;
    expect(store.getThread(card1ThreadId)?.status).toBe("running");
    expect(store.getPlanTask(card1.id)?.status).toBe("doing");

    // Shut down while Card #1's turn is starting: Card #1 is postponed, #2 and #3 stay untouched.
    await hub.close();

    expect(store.getThread(card1ThreadId)?.status).toBe("idle");
    expect(store.getPlanTask(card1.id)?.status).toBe("report");
    expect(store.getPlanTask(card2.id)).toMatchObject({
      status: "todo",
      after: [card1.id],
      launch: FULL_LAUNCH,
    });
    expect(store.getPlanTask(card2.id)?.threadId).toBeUndefined();
    expect(store.getPlanTask(card3.id)).toMatchObject({
      status: "todo",
      after: [card2.id],
      launch: FULL_LAUNCH,
    });
    expect(store.getPlanTask(card3.id)?.threadId).toBeUndefined();
    expect(store.listThreads()).toHaveLength(1);

    // Reopening a new Hub on the same Store keeps Card #1 postponed and does not auto-launch #2.
    const restarted = openHub();
    cleanups.unshift(() => restarted.close());

    await expect
      .poll(() => store.getPlanTask(card2.id)?.held, { timeout: 10_000 })
      .toBe("#1 est reportée : elle attend.");
    expect(store.getPlanTask(card1.id)?.status).toBe("report");
    expect(store.getPlanTask(card2.id)?.threadId).toBeUndefined();
    expect(store.getPlanTask(card2.id)?.after).toEqual([card1.id]);
    expect(store.getPlanTask(card2.id)?.launch).toEqual(FULL_LAUNCH);
    expect(store.getPlanTask(card3.id)?.threadId).toBeUndefined();
    expect(store.getPlanTask(card3.id)?.after).toEqual([card2.id]);
    expect(store.listThreads()).toHaveLength(1);

    // Re-running Card #1 to completion starts Card #2, then Card #3 once Card #2 finishes.
    restarted.send(card1ThreadId, "/compact");
    await restarted.whenIdle(card1ThreadId);
    expect(store.getPlanTask(card1.id)?.status).toBe("test");

    await expect
      .poll(() => store.getPlanTask(card2.id)?.threadId, { timeout: 15_000 })
      .toBeDefined();
    const card2ThreadId = store.getPlanTask(card2.id)!.threadId!;
    await restarted.whenIdle(card2ThreadId);
    expect(firstUserText(store, card2ThreadId)).toContain("Contexte compacté.");

    await expect
      .poll(() => store.getPlanTask(card3.id)?.threadId, { timeout: 15_000 })
      .toBeDefined();
    const card3ThreadId = store.getPlanTask(card3.id)!.threadId!;
    await restarted.whenIdle(card3ThreadId);
    expect(store.getPlanTask(card2.id)?.status).toBe("test");
    expect(store.getPlanTask(card3.id)?.status).toBe("test");
    expect(store.listThreads()).toHaveLength(3);
  });

  it("postpones Card #1 when pausing the project and keeps Card #2 waiting even after unpausing until Card #1 finishes", async () => {
    const { hub, store, client, projectId } = setup();

    const card1 = hub.planner.add({ projectId, title: "Regarde" });
    const card2 = hub.planner.add({ projectId, title: "Synthèse" });

    await hub.handle(client, {
      type: "plan.chain",
      requestId: "c2",
      id: card2.id,
      after: [card1.id],
      launch: FULL_LAUNCH,
    });

    await hub.handle(client, {
      type: "plan.run",
      requestId: "r1",
      id: card1.id,
      agentId: "demo",
      permissionMode: "supervised",
    });

    const card1ThreadId = store.getPlanTask(card1.id)!.threadId!;
    await expect
      .poll(() => store.getThread(card1ThreadId)?.status, { timeout: 15_000 })
      .toBe("waiting");
    expect(store.getPlanTask(card1.id)?.status).toBe("doing");

    // Pausing cancels Card #1 -> postponed ("report"), Card #2 stays unlaunched and held.
    await hub.handle(client, { type: "project.setPaused", projectId, paused: true });
    await hub.whenIdle(card1ThreadId);

    expect(store.getPlanTask(card1.id)?.status).toBe("report");
    expect(store.getPlanTask(card2.id)).toMatchObject({
      status: "todo",
      after: [card1.id],
      launch: FULL_LAUNCH,
      held: "#1 est reportée : elle attend.",
    });
    expect(store.getPlanTask(card2.id)?.threadId).toBeUndefined();
    expect(store.listThreads()).toHaveLength(1);

    // Resuming the project still does NOT launch Card #2 while Card #1 remains postponed.
    await hub.handle(client, { type: "project.setPaused", projectId, paused: false });
    expect(store.getPlanTask(card2.id)).toMatchObject({
      status: "todo",
      after: [card1.id],
      launch: FULL_LAUNCH,
      held: "#1 est reportée : elle attend.",
    });
    expect(store.getPlanTask(card2.id)?.threadId).toBeUndefined();
    expect(store.listThreads()).toHaveLength(1);

    // Completing Card #1 launches Card #2 automatically with Card #1's final reply.
    hub.send(card1ThreadId, "/compact");
    await hub.whenIdle(card1ThreadId);
    expect(store.getPlanTask(card1.id)?.status).toBe("test");

    await expect
      .poll(() => store.getPlanTask(card2.id)?.threadId, { timeout: 15_000 })
      .toBeDefined();
    const card2ThreadId = store.getPlanTask(card2.id)!.threadId!;
    await hub.whenIdle(card2ThreadId);
    expect(store.getPlanTask(card2.id)?.status).toBe("test");
    expect(store.getPlanTask(card2.id)?.after).toBeUndefined();
    expect(store.getPlanTask(card2.id)?.launch).toBeUndefined();
    expect(store.getPlanTask(card2.id)?.held).toBeUndefined();
    expect(firstUserText(store, card2ThreadId)).toContain("Contexte compacté.");
    expect(store.listThreads()).toHaveLength(2);
  });

  it("holds a ready chained card while the project is paused and launches it automatically on resume", async () => {
    const { hub, store, client, projectId } = setup();

    const cardA = hub.planner.add({
      projectId,
      title: "Préparation",
      description: "Notes prêtes pour la suite.",
    });
    const cardB = hub.planner.add({ projectId, title: "Suite" });

    await hub.handle(client, {
      type: "plan.chain",
      requestId: "cb",
      id: cardB.id,
      after: [cardA.id],
      launch: FULL_LAUNCH,
    });

    await hub.handle(client, { type: "project.setPaused", projectId, paused: true });
    await hub.handle(client, {
      type: "plan.update",
      requestId: "ua",
      id: cardA.id,
      status: "test",
    });

    // Ready while paused: Card #B stays unlaunched with its chain config intact.
    expect(store.getPlanTask(cardA.id)?.status).toBe("test");
    expect(store.getPlanTask(cardB.id)).toMatchObject({
      status: "todo",
      after: [cardA.id],
      launch: FULL_LAUNCH,
    });
    expect(store.getPlanTask(cardB.id)?.threadId).toBeUndefined();
    expect(store.getPlanTask(cardB.id)?.held).toBeUndefined();
    expect(store.listThreads()).toHaveLength(0);

    // Resuming the project starts Card #B automatically.
    await hub.handle(client, { type: "project.setPaused", projectId, paused: false });

    await expect
      .poll(() => store.getPlanTask(cardB.id)?.threadId, { timeout: 15_000 })
      .toBeDefined();
    const cardBThreadId = store.getPlanTask(cardB.id)!.threadId!;
    await hub.whenIdle(cardBThreadId);

    expect(store.getPlanTask(cardB.id)?.status).toBe("test");
    expect(store.getPlanTask(cardB.id)?.after).toBeUndefined();
    expect(store.getPlanTask(cardB.id)?.launch).toBeUndefined();
    expect(firstUserText(store, cardBThreadId)).toContain("Notes prêtes pour la suite.");
    expect(store.listThreads()).toHaveLength(1);
  });

  it("holds Card #2 when Card #1 is cancelled via hub.cancel(), then launches Card #2 with the final answer after a successful follow-up turn", async () => {
    const { hub, store, client, projectId } = setup();

    const card1 = hub.planner.add({ projectId, title: "Regarde" });
    const card2 = hub.planner.add({ projectId, title: "Synthèse" });

    await hub.handle(client, {
      type: "plan.chain",
      requestId: "c2",
      id: card2.id,
      after: [card1.id],
      launch: FULL_LAUNCH,
    });

    await hub.handle(client, {
      type: "plan.run",
      requestId: "r1",
      id: card1.id,
      agentId: "demo",
      permissionMode: "supervised",
    });

    const card1ThreadId = store.getPlanTask(card1.id)!.threadId!;
    await expect
      .poll(() => store.getThread(card1ThreadId)?.status, { timeout: 15_000 })
      .toBe("waiting");
    expect(store.getPlanTask(card1.id)?.status).toBe("doing");

    // Cancelling Card #1 postpones it and holds Card #2 without starting it.
    await hub.cancel(card1ThreadId);
    await hub.whenIdle(card1ThreadId);

    expect(store.getPlanTask(card1.id)?.status).toBe("report");
    expect(store.getPlanTask(card2.id)).toMatchObject({
      status: "todo",
      after: [card1.id],
      launch: FULL_LAUNCH,
      held: "#1 est reportée : elle attend.",
    });
    expect(store.getPlanTask(card2.id)?.threadId).toBeUndefined();
    expect(store.listThreads()).toHaveLength(1);

    // Sending a normal follow-up turn on Card #1 finishes it and auto-launches Card #2.
    hub.send(card1ThreadId, "/compact");
    await hub.whenIdle(card1ThreadId);
    expect(store.getPlanTask(card1.id)?.status).toBe("test");

    await expect
      .poll(() => store.getPlanTask(card2.id)?.threadId, { timeout: 15_000 })
      .toBeDefined();
    const card2ThreadId = store.getPlanTask(card2.id)!.threadId!;
    await hub.whenIdle(card2ThreadId);

    expect(store.getPlanTask(card2.id)?.status).toBe("test");
    expect(store.getPlanTask(card2.id)?.after).toBeUndefined();
    expect(store.getPlanTask(card2.id)?.launch).toBeUndefined();
    expect(store.getPlanTask(card2.id)?.held).toBeUndefined();
    const card2Prompt = firstUserText(store, card2ThreadId);
    expect(card2Prompt).toContain("Synthèse");
    expect(card2Prompt).toContain("#1 · Regarde");
    expect(card2Prompt).toContain("Contexte compacté.");
    expect(store.listThreads()).toHaveLength(2);
  });
});
