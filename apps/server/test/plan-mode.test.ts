import { writeFileSync } from "node:fs";
import path from "node:path";
import {
  handoffRevision,
  type ServerMessage,
  inPlanMode,
  type PermissionMode,
} from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { createHttpServer } from "../src/http.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { initGitRepo, soon, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

async function served() {
  const root = cleanup.dir("moonagentic-planmode-");
  const projectDir = path.join(root, "a");
  initGitRepo(projectDir);
  const store = new Store(":memory:");
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
    homeDir: root,
  });
  const server = createHttpServer({ hub, token: "app-token" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.first(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await hub.close();
    store.close();
  });
  const projectId = hub.createProject("a", projectDir);
  const client: Client = { send: () => undefined };
  const say = async (threadId: string, text: string) => {
    await hub.handle(client, { type: "thread.send", threadId, text });
    await hub.whenIdle(threadId);
    return store.getThread(threadId)!.summary;
  };
  const openCoord = async () => {
    const id = hub.openCoordinator(projectId, "demo");
    await say(id, "/fils");
    await hub.setSetting(id, "mode", "plan");
    return id;
  };
  const openThread = async (agentId: string, permissionMode: PermissionMode, text: string) => {
    const id = hub.createThread({ projectId, agentId, permissionMode, text });
    await hub.whenIdle(id);
    return id;
  };
  const respond = async (threadId: string, optionId: string) => {
    const req = hub.snapshot().requests.find((r) => r.threadId === threadId)!;
    expect(req).toBeDefined();
    await hub.handle(client, {
      type: "permission.respond",
      threadId,
      itemId: req.itemId,
      optionId,
    });
    await hub.whenIdle(threadId);
    return req;
  };
  return { root, projectDir, hub, store, projectId, client, say, openCoord, openThread, respond };
}

function writeConfigModeAgent(dir: string, projectDir: string): string {
  const agent = path.join(dir, "config-mode-agent.mjs");
  writeFileSync(
    agent,
    `import { createInterface } from "node:readline";
import path from "node:path";
let currentMode = "default", pendingPromptId = null, pendingTimer = null;
const send = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
const notify = (u) => send({ method: "session/update", params: { sessionId: "s1", update: u } });
const opts = () => [{ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: currentMode, options: [{ value: "default", name: "Default" }, { value: "plan", name: "Plan Mode" }] }];
const finish = (id, text, stopReason = "end_turn") => { notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }); send({ id, result: { stopReason } }); };
const askPerm = (pid, rid, toolCall, options) => { pendingPromptId = pid; notify({ sessionUpdate: "tool_call", ...toolCall, status: "pending" }); send({ id: rid, method: "session/request_permission", params: { sessionId: "s1", toolCall, options } }); };
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (!msg.method) {
    if (pendingPromptId === null) return;
    const pid = pendingPromptId; pendingPromptId = null;
    const o = msg.result?.outcome ?? { outcome: "cancelled" };
    const stop = o.outcome === "cancelled" ? "cancelled" : "end_turn";
    if (msg.id === 901) {
      const ok = o.outcome === "selected" && o.optionId !== "plan";
      if (ok) { currentMode = "default"; notify({ sessionUpdate: "current_mode_update", currentModeId: "default" }); }
      notify({ sessionUpdate: "tool_call_update", toolCallId: "exit-1", status: "completed" });
      finish(pid, ok ? "Plan validé." : "Je reste en mode plan.", stop);
    } else if (msg.id === 910) finish(pid, o.outcome === "selected" ? "ran:" + o.optionId : "cancelled", stop);
    return;
  }
  if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "mock-config-mode", version: "0.1.0" } } });
  else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "s1", configOptions: opts() } });
  else if (msg.method === "session/set_config_option") { if (msg.params?.configId === "mode" && typeof msg.params?.value === "string") currentMode = msg.params.value; send({ id: msg.id, result: { configOptions: opts() } }); }
  else if (msg.method === "session/cancel") { if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; } if (pendingPromptId !== null) { const pid = pendingPromptId; pendingPromptId = null; send({ id: pid, result: { stopReason: "cancelled" } }); } }
  else if (msg.method === "session/prompt") {
    const text = (msg.params?.prompt ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\\n");
    const std = [{ optionId: "allow", name: "Autoriser", kind: "allow_once" }, { optionId: "deny", name: "Refuser", kind: "reject_once" }];
    if (text.includes("CMD_ENTER_PLAN_AND_EXIT")) {
      pendingPromptId = msg.id; currentMode = "plan"; notify({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
      pendingTimer = setTimeout(() => { pendingTimer = null; if (pendingPromptId === null) return; askPerm(msg.id, 901, { toolCallId: "exit-1", title: "Ready to code?", kind: "switch_mode" }, [{ optionId: "acceptEdits", name: "Yes, auto", kind: "allow_always" }, { optionId: "default", name: "Yes, manual", kind: "allow_once" }, { optionId: "plan", name: "No", kind: "reject_once" }]); }, 50);
    } else if (text.includes("CMD_UNKNOWN_MODE")) { notify({ sessionUpdate: "current_mode_update", currentModeId: "nonexistent" }); finish(msg.id, "ignored"); }
    else if (text.includes("CMD_LEAVE_PLAN")) { currentMode = "default"; notify({ sessionUpdate: "current_mode_update", currentModeId: "default" }); finish(msg.id, "left"); }
    else if (text.includes("ASK_EXEC")) askPerm(msg.id, 910, { toolCallId: "exec-1", title: "git push --force", kind: "execute", rawInput: { command: "git push --force" } }, std);
    else if (text.includes("ASK_EDIT")) askPerm(msg.id, 910, { toolCallId: "edit-1", title: "Edit README.md", kind: "edit", locations: [{ path: path.join(${JSON.stringify(projectDir)}, "README.md") }] }, std);
    else if (text.includes("ASK_READ")) askPerm(msg.id, 910, { toolCallId: "read-1", title: "git status", kind: "execute", rawInput: { command: "git status" } }, std);
    else finish(msg.id, "ok");
  }
});`,
  );
  return agent;
}

describe("plan mode", () => {
  it("keeps plan mode on a cold handoff and a return to the original agent", async () => {
    const { openThread, store, hub, say } = await served();
    const id = await openThread("demo", "full", "Bonjour");
    await hub.setSetting(id, "mode", "plan");
    for (const agentId of ["demo-2", "demo"]) {
      await hub.switchAgent(id, agentId);
      expect(store.getThread(id)).toMatchObject({
        agentId,
        settings: { mode: "plan" },
        settingsApplied: false,
      });
      expect(await say(id, "Et ensuite ?")).toContain("Mode plan");
      expect(store.getThread(id)).toMatchObject({
        settings: { mode: "plan" },
        settingsApplied: true,
      });
    }
  });

  it("translates the choice by meaning across mode identifiers and checks the live settings", async () => {
    const { openThread, store, hub, say } = await served();
    const id = await openThread("demo", "full", "Bonjour");
    await hub.setSetting(id, "mode", "plan");
    store.setAgentModels("demo-2", {
      models: [],
      current: "",
      settings: [
        {
          id: "workflow",
          kind: "mode",
          current: "work",
          choices: [
            { id: "work", name: "Work" },
            { id: "preview", name: "Plan" },
          ],
        },
      ],
    });
    await hub.switchAgent(id, "demo-2");
    expect(store.getThread(id)?.settings).toEqual({ workflow: "preview" });
    expect(await say(id, "Et ensuite ?")).toContain("Mode plan");
  });
  it("detects inPlanMode and gates coordinator open_thread/update_plan/switch_mode on user go", async () => {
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
    expect([
      inPlanMode(settings, { mode: "plan" }),
      inPlanMode(settings, { mode: "default" }),
      inPlanMode(settings, undefined),
      inPlanMode([{ ...settings[0]!, current: "plan" }], {}),
      inPlanMode(undefined, { mode: "plan" }),
    ]).toEqual([true, false, false, true, false]);

    // Coordinator blocks open_thread & update_plan in plan mode, ignores thread-wake, exits on user go.
    const { hub, store, client, say, openCoord } = await served();
    const cid = await openCoord();
    const opened = () => store.listThreads().filter((t) => t.openedBy === cid);
    expect(await say(cid, "/etapes 0 Lire; Tester")).toMatch(
      /^Mode plan : n'appelle pas « update_plan » maintenant/,
    );
    await hub.setSetting(cid, "mode", "plan");
    expect(await say(cid, "/ouvre Audit d'architecture")).toMatch(
      /^Mode plan : n'appelle pas « open_thread » maintenant/,
    );
    expect(opened()).toEqual([]);
    hub.send(cid, "/ouvre Audit d'architecture", undefined, undefined, "threads");
    await hub.whenIdle(cid);
    expect([
      store.getThread(cid)!.summary?.startsWith("Mode plan : n'appelle pas"),
      opened().length,
    ]).toEqual([true, 0]);
    expect(await say(cid, "/ouvre Audit d'architecture")).toBe(
      "J'ai ouvert le fil « Audit d'architecture ».",
    );
    expect(opened()).toHaveLength(1);
    await soon(() => store.getThread(cid)!.settings?.mode).toBe("agent");

    // Re-entering plan mode blocks again, and explicit switch to agent unblocks.
    await hub.setSetting(cid, "mode", "plan");
    expect(await say(cid, "/ouvre Tests")).toMatch(/^Mode plan : n'appelle pas/);
    expect(opened()).toHaveLength(1);
    await hub.setSetting(cid, "mode", "agent");
    expect(await say(cid, "/ouvre Tests")).toBe("J'ai ouvert le fil « Tests ».");
    expect(opened()).toHaveLength(2);

    // Queued message written before plan was shown is not treated as the user's go.
    const q = await served();
    const qid = await q.openCoord();
    await q.hub.handle(q.client, { type: "thread.send", threadId: qid, text: "/ouvre Audit" });
    await q.hub.handle(q.client, {
      type: "thread.queue",
      requestId: "q",
      threadId: qid,
      text: "/ouvre Export",
    });
    expect(q.store.getThread(qid)!.queue).toHaveLength(1);
    await soon(() => q.store.listItems(qid).filter((i) => i.kind === "user").length).toBe(3);
    await soon(() => q.store.getThread(qid)!.status).toBe("idle");
    await q.hub.whenIdle(qid);
    expect(q.store.getThread(qid)!.summary).toMatch(/^Mode plan : n'appelle pas/);
    expect(q.store.listThreads().filter((t) => t.openedBy === qid)).toEqual([]);
    expect(q.store.getThread(qid)!.settings).toMatchObject({ mode: "plan" });
    expect(await q.say(qid, "/ouvre Export")).toBe("J'ai ouvert le fil « Export ».");
    expect(q.store.listThreads().filter((t) => t.openedBy === qid)).toHaveLength(1);

    // Coordinator's « Ready to code? » waits on plan turn, auto-passes on user's go turn.
    await hub.setSetting(cid, "mode", "plan");
    await hub.handle(client, { type: "thread.send", threadId: cid, text: "/plan-pret" });
    await soon(() => store.getThread(cid)!.status).toBe("waiting");
    await hub.cancel(cid);
    await hub.whenIdle(cid);
    await say(cid, "Voici le plan.");
    expect(await say(cid, "/plan-pret")).toBe("Plan validé.");
    expect(store.getThread(cid)!.settings).toMatchObject({ mode: "agent" });
  }, 40_000);

  it("holds switch_mode, mutating execute/edit in plan mode, and tracks configOptions current_mode_update", async () => {
    const { root, projectDir, hub, store, client, say, openThread, respond } = await served();

    // Regular thread in full access: ExitPlanMode waits without grant-for-thread; outside plan mode it passes.
    const demoId = await openThread("demo", "full", "/fils");
    await hub.setSetting(demoId, "mode", "plan");
    await hub.handle(client, { type: "thread.send", threadId: demoId, text: "/plan-pret" });
    await soon(() => store.getThread(demoId)!.status).toBe("waiting");
    const req = await respond(demoId, "default");
    expect(req.options.map((o) => o.name)).not.toContain("Autoriser pour ce fil");
    expect(store.getThread(demoId)).toMatchObject({
      summary: "Plan validé.",
      settings: { mode: "agent" },
    });
    expect(await say(demoId, "/plan-pret")).toBe("Plan validé.");

    // ConfigOptions-only agent: current_mode_update, ExitPlanMode hold, unknown mode ignored, leave plan, exec/edit/read gating.
    const agentId = hub.addCustomAgent({
      name: "ConfigModeAgent",
      command: process.execPath,
      args: [writeConfigModeAgent(root, projectDir)],
    });
    const settings = () => hub.snapshot().agents.find((a) => a.id === agentId)?.settings;
    const fullId = await openThread(agentId, "full", "CMD_HELLO");
    expect(store.getThread(fullId)!.settings).toMatchObject({ mode: "default" });

    await hub.handle(client, {
      type: "thread.send",
      threadId: fullId,
      text: "CMD_ENTER_PLAN_AND_EXIT",
    });
    await expect
      .poll(() => store.getThread(fullId)!.status, { timeout: 10_000 })
      .not.toBe("running");
    expect(store.getThread(fullId)).toMatchObject({
      status: "waiting",
      settings: { mode: "plan" },
    });
    expect(inPlanMode(settings(), store.getThread(fullId)!.settings)).toBe(true);
    await respond(fullId, "default");
    expect(store.getThread(fullId)).toMatchObject({
      status: "idle",
      summary: "Plan validé.",
      settings: { mode: "default" },
    });

    await hub.setSetting(fullId, "mode", "plan");
    await say(fullId, "CMD_UNKNOWN_MODE");
    expect([
      store.getThread(fullId)!.settings?.mode,
      inPlanMode(settings(), store.getThread(fullId)!.settings),
    ]).toEqual(["plan", true]);
    expect(await say(fullId, "ASK_READ")).toBe("ran:allow");
    await hub.handle(client, { type: "thread.send", threadId: fullId, text: "ASK_EXEC" });
    await soon(() => store.getThread(fullId)!.status).toBe("waiting");
    await respond(fullId, "deny");
    await say(fullId, "CMD_LEAVE_PLAN");
    expect([
      store.getThread(fullId)!.settings?.mode,
      inPlanMode(settings(), store.getThread(fullId)!.settings),
    ]).toEqual(["default", false]);

    const editsId = await openThread(agentId, "edits", "init");
    await hub.setSetting(editsId, "mode", "plan");
    await hub.handle(client, { type: "thread.send", threadId: editsId, text: "ASK_EDIT" });
    await soon(() => store.getThread(editsId)!.status).toBe("waiting");
    await respond(editsId, "deny");
  }, 40_000);
});

it("verifies the live destination, plan and effort while preserving the original author and withholding all prompts", async () => {
  const { hub, openThread, store } = await served();
  const threadId = await openThread("demo", "full", "avant passation");
  await hub.setSetting(threadId, "mode", "plan");
  const replies: ServerMessage[] = [];
  const client: Client = {
    send: (m) => {
      replies.push(m);
    },
  };
  const want = {
    type: "thread.handoff" as const,
    threadId,
    requestId: "req",
    agentId: "demo-2",
    targetName: "Second agent de démo",
    model: "precis",
    planning: true,
    settings: { effort: "haut" },
    confirmHistory: true,
    expected: handoffRevision(store.getThread(threadId)!),
  };
  const items = store.listItems(threadId);
  expect(items.find((x) => x.kind === "agent")).toMatchObject({
    agentId: "demo",
    authorName: "Agent de démo",
  });
  await expect(hub.handle(client, { ...want, confirmHistory: false })).rejects.toThrow(
    "historique",
  );
  expect(store.listItems(threadId)).toEqual(items);
  expect(store.getThread(threadId)?.agentId).toBe("demo");
  await hub.handle(client, want);
  expect(replies.at(-1)).toMatchObject({
    type: "handoffReceipt",
    receipt: {
      phase: "done",
      agentId: "demo-2",
      model: "precis",
      live: true,
      planning: true,
      settings: { effort: "haut", mode: "plan" },
    },
  });
  expect(store.listItems(threadId).filter((x) => x.kind !== "handoff")).toEqual(items);
  const after = store.getThread(threadId);
  await expect(hub.handle(client, want)).rejects.toThrow("changé");
  expect(store.getThread(threadId)).toEqual(after);
});
