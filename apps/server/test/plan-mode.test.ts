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
  return { root, hub, store, projectId, client, say };
}

/**
 * Minimal ACP agent declaring `mode` solely through `configOptions` (no legacy `modes` field)
 * and notifying mode changes through `current_mode_update` without a companion
 * `config_option_update`.
 */
function writeConfigModeAgent(dir: string): string {
  const agent = path.join(dir, "config-mode-agent.mjs");
  writeFileSync(
    agent,
    `import { createInterface } from "node:readline";

let currentMode = "default";
let pendingPromptId = null;
let pendingTimer = null;

const send = (msg) => console.log(JSON.stringify({ jsonrpc: "2.0", ...msg }));
const notify = (update) =>
  send({ method: "session/update", params: { sessionId: "s1", update } });

const configOptions = () => [
  {
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue: currentMode,
    options: [
      { value: "default", name: "Default" },
      { value: "plan", name: "Plan Mode" },
    ],
  },
];

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (!msg.method) {
    if (msg.id === 901 && pendingPromptId !== null) {
      const promptId = pendingPromptId;
      pendingPromptId = null;
      const outcome = msg.result?.outcome ?? { outcome: "cancelled" };
      const approved = outcome.outcome === "selected" && outcome.optionId !== "plan";
      if (approved) {
        currentMode = "default";
        notify({ sessionUpdate: "current_mode_update", currentModeId: "default" });
      }
      notify({ sessionUpdate: "tool_call_update", toolCallId: "exit-1", status: "completed" });
      notify({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: approved ? "Plan validé." : "Je reste en mode plan." },
      });
      send({
        id: promptId,
        result: { stopReason: outcome.outcome === "cancelled" ? "cancelled" : "end_turn" },
      });
    }
    return;
  }
  if (msg.method === "initialize") {
    send({
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {},
        agentInfo: { name: "mock-config-mode", version: "0.1.0" },
      },
    });
  } else if (msg.method === "session/new") {
    send({ id: msg.id, result: { sessionId: "s1", configOptions: configOptions() } });
  } else if (msg.method === "session/set_config_option") {
    if (msg.params?.configId === "mode" && typeof msg.params?.value === "string") {
      currentMode = msg.params.value;
    }
    send({ id: msg.id, result: { configOptions: configOptions() } });
  } else if (msg.method === "session/cancel") {
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    if (pendingPromptId !== null) {
      const promptId = pendingPromptId;
      pendingPromptId = null;
      send({ id: promptId, result: { stopReason: "cancelled" } });
    }
  } else if (msg.method === "session/prompt") {
    const text = (msg.params?.prompt ?? [])
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\\n");
    if (text.includes("CMD_ENTER_PLAN_AND_EXIT")) {
      pendingPromptId = msg.id;
      currentMode = "plan";
      notify({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
      pendingTimer = setTimeout(() => {
        pendingTimer = null;
        if (pendingPromptId === null) return;
        const toolCall = {
          toolCallId: "exit-1",
          title: "Ready to code?",
          kind: "switch_mode",
          status: "pending",
        };
        notify({ sessionUpdate: "tool_call", ...toolCall });
        send({
          id: 901,
          method: "session/request_permission",
          params: {
            sessionId: "s1",
            toolCall,
            options: [
              { optionId: "acceptEdits", name: "Yes, and auto-accept edits", kind: "allow_always" },
              { optionId: "default", name: "Yes, and manually approve edits", kind: "allow_once" },
              { optionId: "plan", name: "No, keep planning", kind: "reject_once" },
            ],
          },
        });
      }, 50);
    } else if (text.includes("CMD_UNKNOWN_MODE")) {
      notify({ sessionUpdate: "current_mode_update", currentModeId: "nonexistent" });
      notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ignored" } });
      send({ id: msg.id, result: { stopReason: "end_turn" } });
    } else if (text.includes("CMD_LEAVE_PLAN")) {
      currentMode = "default";
      notify({ sessionUpdate: "current_mode_update", currentModeId: "default" });
      notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "left" } });
      send({ id: msg.id, result: { stopReason: "end_turn" } });
    } else {
      notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } });
      send({ id: msg.id, result: { stopReason: "end_turn" } });
    }
  }
});
`,
  );
  return agent;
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

  it("acts on the user's go to the plan it showed, and leaves plan mode", async () => {
    const { hub, store, projectId, say } = await served();
    const coordinatorId = hub.openCoordinator(projectId, "demo");
    const opened = () => store.listThreads().filter((t) => t.openedBy === coordinatorId);
    await say(coordinatorId, "/fils");
    await hub.setSetting(coordinatorId, "mode", "plan");
    // The user's request in plan mode: the plan, nothing opened.
    expect(await say(coordinatorId, "/ouvre Audit d'architecture")).toMatch(
      /^Mode plan : n'appelle pas « open_thread » maintenant/,
    );
    expect(opened()).toEqual([]);
    // What its threads did, meanwhile, is not the user's go.
    hub.send(coordinatorId, "/ouvre Audit d'architecture", undefined, undefined, "threads");
    await hub.whenIdle(coordinatorId);
    expect(store.getThread(coordinatorId)!.summary).toMatch(/^Mode plan : n'appelle pas/);
    expect(opened()).toEqual([]);

    // « oui go »: the coordinator opens the thread at once, with no « leave plan mode » first.
    expect(await say(coordinatorId, "/ouvre Audit d'architecture")).toBe(
      "J'ai ouvert le fil « Audit d'architecture ».",
    );
    expect(opened()).toHaveLength(1);
    // The plan is carried out: the coordinator is back in its usual mode.
    await soon(() => store.getThread(coordinatorId)!.settings?.mode).toBe("agent");

    // A new `/plan` waits for the user's go again.
    await hub.setSetting(coordinatorId, "mode", "plan");
    expect(await say(coordinatorId, "/ouvre Tests")).toMatch(/^Mode plan : n'appelle pas/);
    expect(opened()).toHaveLength(1);
  });

  it("takes no message written before the plan was shown for the user's go", async () => {
    const { hub, store, projectId, client, say } = await served();
    const coordinatorId = hub.openCoordinator(projectId, "demo");
    const opened = () => store.listThreads().filter((t) => t.openedBy === coordinatorId);
    await say(coordinatorId, "/fils");
    await hub.setSetting(coordinatorId, "mode", "plan");
    // A second request added while the coordinator still answers the first: kept for after it.
    await hub.handle(client, {
      type: "thread.send",
      threadId: coordinatorId,
      text: "/ouvre Audit",
    });
    await hub.handle(client, {
      type: "thread.queue",
      requestId: "q",
      threadId: coordinatorId,
      text: "/ouvre Export",
    });
    expect(store.getThread(coordinatorId)!.queue).toHaveLength(1);
    const asked = () => store.listItems(coordinatorId).filter((i) => i.kind === "user").length;
    await soon(asked).toBe(3);
    await soon(() => store.getThread(coordinatorId)!.status).toBe("idle");
    await hub.whenIdle(coordinatorId);
    // Written before the user could read any plan, it is no answer to one: the plan again.
    expect(store.getThread(coordinatorId)!.summary).toMatch(/^Mode plan : n'appelle pas/);
    expect(opened()).toEqual([]);
    expect(store.getThread(coordinatorId)!.settings).toMatchObject({ mode: "plan" });
    // The user's answer to the plan they read: their go.
    expect(await say(coordinatorId, "/ouvre Export")).toBe("J'ai ouvert le fil « Export ».");
    expect(opened()).toHaveLength(1);
  });

  it("lets the coordinator's own « Ready to code? » through on the user's go", async () => {
    const { hub, store, projectId, client, say } = await served();
    const coordinatorId = hub.openCoordinator(projectId, "demo");
    await say(coordinatorId, "/fils");
    await hub.setSetting(coordinatorId, "mode", "plan");
    // Asked while showing its plan, the request waits for the user, as before.
    await hub.handle(client, { type: "thread.send", threadId: coordinatorId, text: "/plan-pret" });
    await soon(() => store.getThread(coordinatorId)!.status).toBe("waiting");
    await hub.cancel(coordinatorId);
    await hub.whenIdle(coordinatorId);
    await say(coordinatorId, "Voici le plan.");
    // Asked in the turn of the user's go, it is that go: not a second question.
    expect(await say(coordinatorId, "/plan-pret")).toBe("Plan validé.");
    expect(store.getThread(coordinatorId)!.settings).toMatchObject({ mode: "agent" });
  });

  it("keeps the coordinator from changing another thread's plan meanwhile", async () => {
    const { hub, projectId, say } = await served();
    const coordinatorId = hub.openCoordinator(projectId, "demo");
    await say(coordinatorId, "/fils");
    await hub.setSetting(coordinatorId, "mode", "plan");
    expect(await say(coordinatorId, "/etapes 0 Lire; Tester")).toMatch(
      /^Mode plan : n'appelle pas « update_plan » maintenant/,
    );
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
    // Each plan is read: approving one is never granted for the whole thread.
    expect(request.options.map((o) => o.name)).not.toContain("Autoriser pour ce fil");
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

  it("tracks current_mode_update for configOptions modes and holds ExitPlanMode in full access", async () => {
    const { root, hub, store, projectId, client } = await served();
    const agentId = hub.addCustomAgent({
      name: "ConfigModeAgent",
      command: process.execPath,
      args: [writeConfigModeAgent(root)],
    });
    const threadId = hub.createThread({
      projectId,
      agentId,
      permissionMode: "full",
      text: "CMD_HELLO",
    });
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)!.settings).toMatchObject({ mode: "default" });

    await hub.handle(client, {
      type: "thread.send",
      threadId,
      text: "CMD_ENTER_PLAN_AND_EXIT",
    });
    await expect
      .poll(() => store.getThread(threadId)!.status, { timeout: 10_000 })
      .not.toBe("running");

    const waiting = store.getThread(threadId)!;
    const settings = hub.snapshot().agents.find((a) => a.id === agentId)?.settings;
    expect(waiting.status).toBe("waiting");
    expect(waiting.settings).toMatchObject({ mode: "plan" });
    expect(inPlanMode(settings, waiting.settings)).toBe(true);
    const request = hub.snapshot().requests.find((r) => r.threadId === threadId)!;
    expect(request).toBeDefined();

    await hub.handle(client, {
      type: "permission.respond",
      threadId,
      itemId: request.itemId,
      optionId: "default",
    });
    await hub.whenIdle(threadId);
    const done = store.getThread(threadId)!;
    expect(done.status).toBe("idle");
    expect(done.summary).toBe("Plan validé.");
    expect(done.settings).toMatchObject({ mode: "default" });
  }, 30_000);

  it("ignores unknown mode ids and leaves plan mode on current_mode_update without config_option_update", async () => {
    const { root, hub, store, projectId, say } = await served();
    const agentId = hub.addCustomAgent({
      name: "ConfigModeAgent",
      command: process.execPath,
      args: [writeConfigModeAgent(root)],
    });
    const threadId = hub.createThread({
      projectId,
      agentId,
      permissionMode: "full",
      text: "CMD_HELLO",
    });
    await hub.whenIdle(threadId);
    await hub.setSetting(threadId, "mode", "plan");
    const agentSettings = () => hub.snapshot().agents.find((a) => a.id === agentId)?.settings;
    expect(store.getThread(threadId)!.settings).toMatchObject({ mode: "plan" });
    expect(inPlanMode(agentSettings(), store.getThread(threadId)!.settings)).toBe(true);

    // An unknown mode id must not corrupt the current configOption mode.
    await say(threadId, "CMD_UNKNOWN_MODE");
    expect(store.getThread(threadId)!.settings).toMatchObject({ mode: "plan" });
    expect(inPlanMode(agentSettings(), store.getThread(threadId)!.settings)).toBe(true);

    // A valid current_mode_update back to default leaves plan mode without config_option_update.
    await say(threadId, "CMD_LEAVE_PLAN");
    expect(store.getThread(threadId)!.settings).toMatchObject({ mode: "default" });
    expect(inPlanMode(agentSettings(), store.getThread(threadId)!.settings)).toBe(false);
  }, 30_000);

  it("holds mutating execute and edit requests while in plan mode even under full or edits access, while letting read-only calls pass", async () => {
    const { root, hub, store, projectId, client } = await served();
    const projectDir = path.join(root, "a");
    const agent = path.join(root, "mutating-plan-agent.mjs");
    writeFileSync(
      agent,
      `import { createInterface } from "node:readline";
      import path from "node:path";
      let currentMode = "default";
      let pendingPromptId = null;
      const send = (msg) => console.log(JSON.stringify({ jsonrpc: "2.0", ...msg }));
      const notify = (update) => send({ method: "session/update", params: { sessionId: "s1", update } });
      const opts = () => [{
        id: "mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: currentMode,
        options: [
          { value: "default", name: "Default" },
          { value: "plan", name: "Plan Mode" },
        ],
      }];
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (!msg.method) {
          if (msg.id === 910 && pendingPromptId !== null) {
            const promptId = pendingPromptId;
            pendingPromptId = null;
            const outcome = msg.result?.outcome ?? { outcome: "cancelled" };
            notify({
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: outcome.outcome === "selected" ? "ran:" + outcome.optionId : "cancelled" },
            });
            send({ id: promptId, result: { stopReason: outcome.outcome === "cancelled" ? "cancelled" : "end_turn" } });
          }
          return;
        }
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "mock-plan-perm", version: "0.1.0" } } });
        } else if (msg.method === "session/new") {
          send({ id: msg.id, result: { sessionId: "s1", configOptions: opts() } });
        } else if (msg.method === "session/set_config_option") {
          if (msg.params?.configId === "mode") currentMode = msg.params.value;
          send({ id: msg.id, result: { configOptions: opts() } });
        } else if (msg.method === "session/cancel") {
          if (pendingPromptId !== null) {
            const promptId = pendingPromptId;
            pendingPromptId = null;
            send({ id: promptId, result: { stopReason: "cancelled" } });
          }
        } else if (msg.method === "session/prompt") {
          const text = (msg.params?.prompt ?? []).filter((b) => b.type === "text").map((b) => b.text).join(" ");
          const ask = (toolCall) => {
            pendingPromptId = msg.id;
            notify({ sessionUpdate: "tool_call", ...toolCall, status: "pending" });
            send({
              id: 910,
              method: "session/request_permission",
              params: {
                sessionId: "s1",
                toolCall,
                options: [
                  { optionId: "allow", name: "Autoriser", kind: "allow_once" },
                  { optionId: "deny", name: "Refuser", kind: "reject_once" },
                ],
              },
            });
          };
          if (text.includes("ASK_EXEC")) {
            ask({ toolCallId: "exec-1", title: "git push --force", kind: "execute", rawInput: { command: "git push --force" } });
          } else if (text.includes("ASK_EDIT")) {
            ask({
              toolCallId: "edit-1",
              title: "Edit README.md",
              kind: "edit",
              locations: [{ path: path.join(${JSON.stringify(projectDir)}, "README.md") }],
            });
          } else if (text.includes("ASK_READ")) {
            ask({ toolCallId: "read-1", title: "git status", kind: "execute", rawInput: { command: "git status" } });
          } else {
            notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } });
            send({ id: msg.id, result: { stopReason: "end_turn" } });
          }
        }
      });`,
    );
    const agentId = hub.addCustomAgent({
      name: "MutatingPlanAgent",
      command: process.execPath,
      args: [agent],
    });

    // 1. Full access thread in plan mode: mutating execute waits, read-only execute still passes.
    const fullId = hub.createThread({
      projectId,
      agentId,
      permissionMode: "full",
      text: "init",
    });
    await hub.whenIdle(fullId);
    await hub.setSetting(fullId, "mode", "plan");

    await hub.handle(client, { type: "thread.send", threadId: fullId, text: "ASK_READ" });
    await hub.whenIdle(fullId);
    expect(store.getThread(fullId)!.summary).toBe("ran:allow");

    await hub.handle(client, { type: "thread.send", threadId: fullId, text: "ASK_EXEC" });
    await soon(() => store.getThread(fullId)!.status).toBe("waiting");
    const execReq = hub.snapshot().requests.find((r) => r.threadId === fullId)!;
    expect(execReq).toBeDefined();
    await hub.handle(client, {
      type: "permission.respond",
      threadId: fullId,
      itemId: execReq.itemId,
      optionId: "deny",
    });
    await hub.whenIdle(fullId);

    // 2. Edits auto-accept thread in plan mode: in-folder edit also waits for user approval.
    const editsId = hub.createThread({
      projectId,
      agentId,
      permissionMode: "edits",
      text: "init",
    });
    await hub.whenIdle(editsId);
    await hub.setSetting(editsId, "mode", "plan");
    await hub.handle(client, { type: "thread.send", threadId: editsId, text: "ASK_EDIT" });
    await soon(() => store.getThread(editsId)!.status).toBe("waiting");
    const editReq = hub.snapshot().requests.find((r) => r.threadId === editsId)!;
    expect(editReq).toBeDefined();
    await hub.handle(client, {
      type: "permission.respond",
      threadId: editsId,
      itemId: editReq.itemId,
      optionId: "deny",
    });
    await hub.whenIdle(editsId);
  }, 30_000);
});
