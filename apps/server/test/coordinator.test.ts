import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ORIGIN_MARK,
  REPLY_MARK,
  queueRevision,
  queueTurns,
  type ClientMessage,
  type Item,
  threadGroup,
  WORK_KINDS,
} from "@moonagentic/protocol";
import { describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import { coordinatorPrompt, replyGuide } from "../src/coordinator.ts";
import { BRIDGE_BOOTSTRAP_ENV, COORDINATOR_TOOLS, THREAD_KINDS } from "../src/coordinator-tools.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import type { ThreadNews } from "../src/thread-news.ts";
import {
  APP_TOKEN,
  createCoordinatedEnv,
  diskFullError,
  initGitRepo,
  soon,
  TestClient,
  useCleanup,
} from "./helpers.ts";

const cleanup = useCleanup();
const SILENT_AGENT = fileURLToPath(new URL("./silent-agent.ts", import.meta.url));

type Env = Awaited<ReturnType<typeof coordinated>>;
type Shown = {
  id: string;
  state: string;
  model?: string;
  agent_name?: string;
  effort?: string;
  effort_applied?: boolean;
  plan?: unknown[];
  waits_on?: string;
  asks_permission_for?: string[];
};
type OpenRes = {
  opened: Shown;
  already_open?: boolean;
  pull_request_thread?: string;
  in_line?: string;
  shown?: string;
  note?: string;
};

const coordinated = (hubOptions?: Parameters<typeof createCoordinatedEnv>[0]["hubOptions"]) =>
  createCoordinatedEnv({ cleanup, secondProject: true, hubOptions });
const arm = async (env: Env) => {
  await env.say("/fils");
  await env.hold();
};
const act = (env: Env, msg: ClientMessage, as: Client = env.client) => env.hub.handle(as, msg);
const send = (env: Env, threadId: string, text: string) =>
  act(env, { type: "thread.send", threadId, text });
const archive = (env: Env, requestId: string, projectId = env.projectId, as?: Client) =>
  act(env, { type: "coordinator.archive", requestId, projectId }, as);
const setRoute = (env: Env, kind: string, extra: Record<string, unknown> = {}) =>
  act(env, { type: "coordinator.setRoute", kind, ...extra } as ClientMessage);
const open = (env: Env, task_key: string, extra: Record<string, unknown> = {}) =>
  env.call<OpenRes>("open_thread", { task_key, title: task_key, brief: "B", ...extra });
const openId = async (env: Env, task_key: string, extra?: Record<string, unknown>) =>
  (await open(env, task_key, extra)).result!.opened.id;
const mkThread = (
  env: Env,
  text: string,
  extra: Partial<Parameters<Hub["createThread"]>[0]> = {},
) =>
  env.hub.createThread({
    projectId: env.projectId,
    agentId: "demo",
    permissionMode: "full",
    text,
    ...extra,
  });
const th = (env: Env, id: string) => env.store.getThread(id)!;
const items = (env: Env, id: string) => env.store.listItems(id);
const openedBy = (store: Store, coordId: string) =>
  store.listThreads().find((t) => t.openedBy === coordId)!;
const activeCoords = (store: Store, projectId: string) =>
  store.listThreads().filter((t) => t.projectId === projectId && t.kind === "coordinator");
const wakesOf = (store: Store, coordId: string) =>
  store.listItems(coordId).filter((i) => i.kind === "user" && i.from === "threads");
const firstAgentText = (store: Store, id: string) => {
  const item = store.listItems(id).find((i) => i.kind === "agent");
  return item?.kind === "agent" ? item.text : undefined;
};
const cancelAndWait = async (hub: Hub, id: string) => {
  await hub.cancel(id);
  await hub.whenIdle(id);
};
const spyLog = () => {
  const logged: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((l: unknown) => void logged.push(`${l}`));
  cleanup.add(() => spy.mockRestore());
  return logged;
};

interface MockAgentSpec {
  models?: { value: string; name: string; efforts?: string[]; mode?: boolean }[];
  efforts?: string[];
  defaultEffort?: string;
  effortOnModel?: Record<string, string>;
  failSet?: string;
  refuseEffortOn?: string;
  answer?: string;
  tool?: boolean;
  loadEmpty?: boolean;
  loadedModel?: string;
  sessionId?: string;
  reply?: "model" | "model-effort" | "ok" | "prompt";
}

/** Compact mock ACP agent covering orchestrator, per-model probing, and effort_applied cases. */
function addMockAgent(hub: Hub, name: string, spec: MockAgentSpec) {
  const script = path.join(cleanup.dir("moonagentic-mock-coord-"), "mock.mjs");
  writeFileSync(
    script,
    `import readline from "node:readline";
const S = ${JSON.stringify(spec)}; let model = S.models?.[0]?.value ?? ""; let effort = S.defaultEffort ?? "medium";
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const sel = (id, name, category, currentValue, options) => ({ id, name, category, type: "select", currentValue, options });
const opts = () => {
  const out = [], cur = S.models?.find((m) => m.value === model), eff = cur?.efforts ?? S.efforts;
  if (S.models?.length) out.push(sel("model", "Model", "model", model, S.models.map((m) => ({ value: m.value, name: m.name }))));
  if (cur?.mode) out.push(sel("mode", "Mode", "mode", "agent", [{ value: "agent", name: "Agent" }]));
  if (eff?.length) out.push(sel("effort", "Effort", "thought_level", effort, eff.map((v) => ({ value: v, name: cap(v) }))));
  return out;
};
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: S.loadEmpty || S.loadedModel ? { loadSession: true } : {}, agentInfo: { name: "mock", version: "1.0.0" } } });
  else if (method === "session/new") send({ id, result: { sessionId: S.sessionId ?? "s1", configOptions: opts() } });
  else if (method === "session/load") {
    if (S.loadedModel) model = S.loadedModel;
    send({ id, result: S.loadEmpty ? {} : { configOptions: opts() } });
  }
  else if (method === "session/set_config_option") {
    if (params.configId === "effort" && S.refuseEffortOn === model) return send({id,error:{code:-32000,message:"Effort refused"}});
    if (S.failSet) return send({ id, error: { code: -32000, message: S.failSet } });
    if (params.configId === "model") { model = params.value; if (S.effortOnModel) effort = S.effortOnModel[model] ?? "medium"; }
    else if (params.configId === "effort") effort = params.value;
    send({ id, result: { configOptions: opts() } });
  } else if (method === "session/prompt") {
    const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join(" ");
    if (text.includes("CONFIRM_CONFIG")) { effort = "low"; send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "config_option_update", configOptions: opts() } } }); }
    const out = S.reply === "ok"
      ? "ok"
      : S.reply === "prompt"
        ? JSON.stringify({ model, effort, blocks: params.prompt.map((b) => (b.type === "text" ? b.text : b.type)) })
        : S.reply === "model-effort"
          ? "ran:" + model + ":" + effort
          : "ran:" + model;
    if (S.tool) {
      send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Vérification", status: "completed" } } });
    }
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: S.answer ?? out } } } });
    send({ id, result: { stopReason: "end_turn" } });
    if (text.includes("EXIT_AFTER")) setTimeout(() => process.exit(0), 25);
  }
});`,
  );
  return { script, id: hub.addCustomAgent({ name, command: process.execPath, args: [script] }) };
}

describe("a project's coordinator", () => {
  it("is one per project, kept apart from the project's threads", async () => {
    const env = await coordinated();
    expect(env.hub.openCoordinator(env.projectId, "demo")).toBe(env.coordinatorId);
    expect(env.hub.openCoordinator(env.otherId, "demo")).not.toBe(env.coordinatorId);
    const thread = th(env, env.coordinatorId);
    expect(thread).toMatchObject({ kind: "coordinator", permissionMode: "supervised" });
    expect(thread.workspace).toBeUndefined();
  });

  it("follows default permissionMode for new and synced coordinators, respects explicit overrides, and migrates legacy coordinators once", async () => {
    const env = await coordinated();
    const { hub, store, otherId, coordinatorId } = env;
    const otherCoordId = hub.openCoordinator(otherId, "demo");
    // Explicitly override `otherId`'s coordinator to `"edits"` before global defaults change.
    await act(env, {
      type: "thread.setPermissionMode",
      threadId: otherCoordId,
      permissionMode: "edits",
    });

    // Switching global defaults to `"full"` syncs non-overridden coordinators and leaves custom ones alone.
    await act(env, { type: "defaults.set", permissionMode: "full" });
    expect(th(env, coordinatorId).permissionMode).toBe("full");
    expect(th(env, otherCoordId).permissionMode).toBe("edits");

    // Threads opened by the synced coordinator inherit `"full"` and run without asking.
    await env.say("/ouvre Export complet");
    const opened = openedBy(store, coordinatorId);
    expect(opened.permissionMode).toBe("full");
    await hub.whenIdle(opened.id);
    expect(th(env, opened.id).status).toBe("idle");

    // Brand-new project coordinators start directly on the saved default (`"full"`).
    const thirdDir = path.join(env.root, "third");
    initGitRepo(thirdDir);
    const thirdId = hub.createProject("troisieme", thirdDir);
    const thirdCoordId = hub.openCoordinator(thirdId, "demo");
    expect(thirdId).not.toBe(env.projectId);
    expect(th(env, thirdCoordId).permissionMode).toBe("full");

    // Explicitly reverting one coordinator to `"supervised"` sticks even across later default changes.
    await act(env, {
      type: "thread.setPermissionMode",
      threadId: thirdCoordId,
      permissionMode: "supervised",
    });
    await act(env, { type: "defaults.set", permissionMode: "edits" });
    expect(th(env, coordinatorId).permissionMode).toBe("edits");
    expect(th(env, thirdCoordId).permissionMode).toBe("supervised");

    // Startup migration upgrades legacy `"supervised"` coordinators to the saved global default
    // while preserving any coordinator that already had a non-supervised mode.
    const legacyRoot = cleanup.dir("moon-legacy-coord-");
    const legacyRepo = path.join(legacyRoot, "repo");
    initGitRepo(legacyRepo);
    const legacyStore = new Store(":memory:");
    const pA = "proj-a";
    const pB = "proj-b";
    legacyStore.addProject({ id: pA, name: "A", path: legacyRepo, createdAt: 1 });
    legacyStore.addProject({ id: pB, name: "B", path: legacyRepo, createdAt: 2 });
    legacyStore.setSetting("defaults", { permissionMode: "full", isolated: true });
    legacyStore.addThread({
      id: "coord-a",
      projectId: pA,
      title: "Coordinateur · A",
      agentId: "demo",
      status: "idle",
      permissionMode: "supervised",
      kind: "coordinator",
      createdAt: 1,
      updatedAt: 1,
    });
    legacyStore.addThread({
      id: "coord-b",
      projectId: pB,
      title: "Coordinateur · B",
      agentId: "demo",
      status: "idle",
      permissionMode: "edits",
      kind: "coordinator",
      createdAt: 2,
      updatedAt: 2,
    });
    const migratedHub = new Hub(legacyStore, new Agents({ demo: true }), {
      worktreesDir: path.join(legacyRoot, "wt1"),
    });
    try {
      await migratedHub.recovered;
      expect(legacyStore.getThread("coord-a")?.permissionMode).toBe("full");
      expect(legacyStore.getThread("coord-b")?.permissionMode).toBe("edits");
      // Explicit downgrade after migration is never undone on a subsequent restart.
      migratedHub.setPermissionMode("coord-a", "supervised");
      migratedHub.noteCoordinatorAccess(pA, "supervised");
    } finally {
      await migratedHub.close();
    }
    const restartedHub = new Hub(legacyStore, new Agents({ demo: true }), {
      worktreesDir: path.join(legacyRoot, "wt2"),
    });
    try {
      await restartedHub.recovered;
      expect(legacyStore.getThread("coord-a")?.permissionMode).toBe("supervised");
      expect(legacyStore.getThread("coord-b")?.permissionMode).toBe("edits");
    } finally {
      await restartedHub.close();
      legacyStore.close();
    }
  });

  it("stays the only one of its project: one outside projects never moves into it", async () => {
    const env = await coordinated();
    const strayId = env.hub.openCoordinator(env.hub.discussionsProject(), "demo");
    await expect(
      act(env, { type: "thread.move", threadId: strayId, projectId: env.projectId }),
    ).rejects.toThrow("Un coordinateur reste dans son projet.");
    expect(activeCoords(env.store, env.projectId).map((t) => t.id)).toEqual([env.coordinatorId]);

    await send(env, strayId, "/ouvre Hors projet");
    await env.hub.whenIdle(strayId);
    const opened = openedBy(env.store, strayId);
    await soon(() => env.store.getSessionId(opened.id)).not.toBeNull();
    await cancelAndWait(env.hub, opened.id);
    await act(env, { type: "thread.move", threadId: opened.id, projectId: env.projectId });
    const moved = th(env, opened.id);
    expect(moved.projectId).toBe(env.projectId);
    expect([moved.openedBy, moved.taskKey]).toEqual([undefined, undefined]);
  });

  it("gives the threads of a deleted coordinator to the next one, never to no one", async () => {
    const env = await coordinated();
    const { hub, store, projectId, coordinatorId } = env;
    await env.say("/ouvre Export Safari");
    const opened = openedBy(store, coordinatorId);
    await soon(() => store.getSessionId(opened.id)).not.toBeNull();
    await cancelAndWait(hub, opened.id);
    await act(env, { type: "thread.delete", requestId: "d", threadId: coordinatorId });
    expect(th(env, opened.id).openedBy).toBeUndefined();
    expect(env.seen).toContainEqual({
      type: "thread",
      thread: expect.objectContaining({ id: opened.id, taskKey: "export-safari" }),
    });
    const next = hub.openCoordinator(projectId, "demo");
    expect(next).not.toBe(coordinatorId);
    expect(th(env, opened.id).openedBy).toBe(next);
    await send(env, next, "/ouvre Export Safari");
    await hub.whenIdle(next);
    expect(
      store.listThreads().filter((t) => t.projectId === projectId && t.kind !== "coordinator"),
    ).toHaveLength(1);
  });

  it("opens a thread on its own branch through MoonAgentic's tools, as its agent asks", async () => {
    const env = await coordinated();
    const { store, projectId, coordinatorId, say } = env;
    expect(await say("/ouvre Export Safari")).toBe("J'ai ouvert le fil « Export Safari ».");
    const opened = openedBy(store, coordinatorId);
    expect(opened).toMatchObject({ projectId, title: "Export Safari", agentId: "demo" });
    expect(opened.workspace?.branch).toBeTruthy();
    expect(items(env, opened.id)[0]).toMatchObject({
      kind: "user",
      from: "coordinator",
      text: `Corrige : Export Safari${REPLY_MARK}${replyGuide(undefined)}${ORIGIN_MARK}> /ouvre Export Safari`,
    });
    expect(await say("/ouvre Export Safari")).toBe("J'ai ouvert le fil « Export Safari ».");
    expect(store.listThreads().filter((t) => t.openedBy === coordinatorId)).toHaveLength(1);
    expect(items(env, coordinatorId)).toContainEqual(
      expect.objectContaining({ kind: "opened", threadId: opened.id, title: "Export Safari" }),
    );
    expect(th(env, coordinatorId).settings).toMatchObject({ effort: "bas" });
    expect(await say("/fils")).toBe("Ce projet a 1 fil.");
  });

  it("lets a thread open the next thread itself, for another PR, instead of a brief to paste", async () => {
    const env = await coordinated();
    const { store, hub, coordinatorId } = env;
    await env.say("/ouvre Lot 1 = Dis bonjour");
    const first = openedBy(store, coordinatorId);
    await soon(() => th(env, first.id).status).toBe("waiting");
    await cancelAndWait(hub, first.id);

    await send(env, first.id, "/ouvre Lot 2 = Corrige le lot 2 dans store.ts, puis ouvre sa PR.");
    await hub.whenIdle(first.id);
    const reply = items(env, first.id).findLast((i) => i.kind === "agent");
    expect(reply).toMatchObject({ text: "J'ai ouvert le fil « Lot 2 »." });

    const next = store.listThreads().find((t) => t.title === "Lot 2")!;
    // A thread of the project like the others: its own branch, followed by the coordinator.
    expect(next).toMatchObject({ openedBy: coordinatorId, agentId: "demo", taskKey: "lot-2" });
    expect(next.parentId).toBeUndefined();
    expect(next.workspace?.branch).toBeTruthy();
    expect(next.workspace?.branch).not.toBe(first.workspace?.branch);
    const brief = items(env, next.id)[0];
    expect(brief).toMatchObject({ kind: "user", from: "coordinator" });
    expect(brief?.kind === "user" && brief.text).toContain(
      "Corrige le lot 2 dans store.ts, puis ouvre sa PR.",
    );
    expect(brief?.kind === "user" && brief.text).toContain("« Lot 1 »");
    // Shown where the user follows the work, and where the coordinator follows its threads.
    for (const id of [first.id, coordinatorId])
      expect(items(env, id)).toContainEqual(
        expect.objectContaining({ kind: "opened", threadId: next.id, title: "Lot 2" }),
      );

    // The same subject asked again gives the thread already open.
    await send(env, first.id, "/ouvre Lot 2");
    await hub.whenIdle(first.id);
    expect(store.listThreads().filter((t) => t.title === "Lot 2")).toHaveLength(1);
  });

  it("tells a thread to do its work itself, never to hand the user a brief to paste", () => {
    for (const kind of [undefined, "bug", "fonctionnalite", "tests"] as const) {
      const guide = replyGuide(kind);
      expect(guide).toContain("open_pull_request");
      expect(guide).toContain("open_thread");
      expect(guide).toContain("delegate_step");
      expect(guide).toContain("coller");
    }
    // A review, a question or a text: nothing to commit, no thread to open.
    for (const kind of ["relecture", "question", "redaction"] as const) {
      const guide = replyGuide(kind);
      expect(guide).not.toContain("open_pull_request");
      expect(guide).not.toContain("open_thread");
    }
    expect(replyGuide("bug", true)).not.toContain("open_thread");
  });

  it("refuses a thread what only the coordinator gives open_thread: a PR, a check, a split", async () => {
    const env = await coordinated();
    const { store, hub, coordinatorId } = env;
    await env.say("/ouvre Lot 1");
    const first = openedBy(store, coordinatorId);
    // Its turn is under way while it waits for a permission: its own tools are open.
    await soon(() => th(env, first.id).status).toBe("waiting");
    // The thread's own bridge, as its agent gets it.
    const [bridge] = hub.coordinators.coordinatorServer(th(env, first.id));
    const env0 = bridge?.transport.type === "stdio" ? bridge.transport.env : [];
    const bootstrap = env0.find((e) => e.name === BRIDGE_BOOTSTRAP_ENV)!.value;
    const token = hub.coordinators.coordinatorExchange(bootstrap);
    for (const extra of [
      { pull_request: "341" },
      { verifies: coordinatorId },
      { separate: true },
    ]) {
      await expect(
        hub.coordinatorCall(token, "open_thread", {
          task_key: "lot-2",
          title: "Lot 2",
          brief: "Corrige le lot 2.",
          ...extra,
        }),
      ).rejects.toThrow("seul le coordinateur");
    }
    expect(store.listThreads().some((t) => t.title === "Lot 2")).toBe(false);
    await cancelAndWait(hub, first.id);
  });

  it("hands one step to a helper in the thread's own folder, and goes on with its report", async () => {
    const env = await coordinated();
    const { store, hub, coordinatorId } = env;
    await env.say("/ouvre Lot 1 = Dis bonjour");
    const first = openedBy(store, coordinatorId);
    await soon(() => th(env, first.id).status).toBe("waiting");
    await cancelAndWait(hub, first.id);
    const results = () =>
      items(env, coordinatorId).filter((i) => i.kind === "result" && i.threadId === first.id);
    const before = results().length;
    store.updateThread(first.id, {
      plan: {
        entries: [
          { content: "Ouvrir la PR", status: "completed" },
          { content: "Écrire les tests", status: "pending" },
          { content: "Résumer", status: "pending" },
        ],
        from: "tool",
      },
    });

    await send(env, first.id, "/delegue Écrire les tests = Dis bonjour");
    await hub.whenIdle(first.id);
    expect(items(env, first.id).findLast((i) => i.kind === "agent")).toMatchObject({
      text: "J'ai confié « Écrire les tests ».",
    });
    const helper = store.listThreads().find((t) => t.parentId === first.id)!;
    // No thread of its own: it works in the thread's folder, under it, unseen in the lists.
    expect(helper).toMatchObject({ role: "helper", worksIn: first.id, agentId: "demo" });
    expect(helper.workspace).toBeUndefined();
    expect(helper.openedBy).toBeUndefined();
    const by = th(env, first.id).plan!.entries[1]!.by;
    expect(by).toBeTruthy();
    expect(th(env, first.id)).toMatchObject({ helper: helper.id, status: "idle" });
    expect(th(env, first.id).plan!.entries[1]).toMatchObject({ status: "in_progress", by });
    expect(threadGroup(th(env, first.id))).toBe("running");
    // Its own turn is over, its work is not: the coordinator hears nothing yet.
    await new Promise((r) => setTimeout(r, 150));
    expect(results()).toHaveLength(before);
    // The helper asks, as the thread's agent would: once allowed, it ends its turn.
    await soon(() => th(env, helper.id).status).toBe("waiting");
    const asked = items(env, helper.id).findLast((i) => i.kind === "permission")!;
    hub.respondToPermission(helper.id, asked.id, "allow");
    await soon(() => th(env, first.id).helper).toBeUndefined();
    expect(th(env, helper.id).archived).toBe(true);
    expect(th(env, first.id).plan!.entries[1]).toMatchObject({ status: "completed", by });
    // Its report goes back to the thread, as MoonAgentic's, and the thread goes on.
    await soon(() =>
      items(env, first.id).some(
        (i) =>
          i.kind === "user" &&
          i.from === "threads" &&
          i.text.includes("a fini l'étape « Écrire les tests »"),
      ),
    ).toBe(true);
    await soon(() => th(env, first.id).status).not.toBe("idle");
    await cancelAndWait(hub, first.id);
  }, 30_000);

  it("queues steer behind a helper and stops both active turns for Send now", async () => {
    const env = await coordinated();
    const { hub, store, coordinatorId } = env;
    await env.say("/ouvre Lot 1 = Dis bonjour");
    const parent = openedBy(store, coordinatorId);
    await soon(() => th(env, parent.id).status).toBe("waiting");
    const [bridge] = hub.coordinators.coordinatorServer(th(env, parent.id));
    const vars = bridge?.transport.type === "stdio" ? bridge.transport.env : [];
    const token = hub.coordinators.coordinatorExchange(
      vars.find((v) => v.name === BRIDGE_BOOTSTRAP_ENV)!.value,
    );
    await hub.coordinatorCall(token, "delegate_step", { task: "Dis bonjour" });
    const helper = th(env, parent.id).helper!;
    await soon(() => th(env, helper).status).toBe("waiting");
    await arm(env);
    const response = await env.call("message_thread", {
      thread_id: parent.id,
      mode: "steer",
      text: "Plus tard",
    });
    expect(response.result).toMatchObject({ queued_for: parent.title });
    expect(th(env, parent.id).status).toBe("waiting");
    const next = hub.queueMessage(parent.id, "Maintenant");
    hub.sendQueuedNow(parent.id, next);
    await soon(() => th(env, helper).archived).toBe(true);
    await soon(() => items(env, parent.id).findLast((i) => i.kind === "user")?.text).toBe(
      "Maintenant",
    );
    expect(th(env, parent.id).queue?.[0]?.text).toBe("Plus tard");
    await cancelAndWait(hub, parent.id);
  }, 30000);

  it("identifies each delegation by helper id, including a quota response and a newly discovered model", async () => {
    const env = await coordinated();
    const { hub, store, coordinatorId } = env;
    const limited = addMockAgent(hub, "Limité", {
      answer: "You've hit your limit · resets 3pm",
    }).id;
    const fresh = addMockAgent(hub, "Nouveau", {
      models: [{ value: "worker", name: "Worker" }],
    }).id;
    const quotedAfterTool = addMockAgent(hub, "Outillé", {
      models: [{ value: "tool-worker", name: "Tool Worker" }],
      tool: true,
      answer: "Corrigé le test 'You've hit your limit'.",
    }).id;
    await env.say("/ouvre Lot 1 = Dis bonjour");
    const parent = openedBy(store, coordinatorId);
    await soon(() => th(env, parent.id).status).toBe("waiting");
    store.updateThread(parent.id, {
      plan: {
        entries: ["A", "B", "C"].map((content) => ({ content, status: "pending" })),
        from: "tool",
      },
    });
    const [bridge] = hub.coordinators.coordinatorServer(th(env, parent.id));
    const vars = bridge?.transport.type === "stdio" ? bridge.transport.env : [];
    const token = hub.coordinators.coordinatorExchange(
      vars.find((v) => v.name === BRIDGE_BOOTSTRAP_ENV)!.value,
    );
    const delegate = async (agent: string, step: string) => {
      await hub.coordinatorCall(token, "delegate_step", { agent, step, task: "Vérifie" });
      const id = th(env, parent.id).helper!;
      expect(th(env, parent.id).plan?.entries.find((e) => e.content === step)?.helperId).toBe(id);
      await soon(() => th(env, parent.id).helper).toBeUndefined();
    };
    await delegate(limited, "A");
    expect(th(env, parent.id).plan?.entries[0]).toEqual({ content: "A", status: "pending" });
    await delegate(fresh, "B");
    await delegate(quotedAfterTool, "C");
    expect(th(env, parent.id).plan?.entries).toMatchObject([
      { content: "A", status: "pending" },
      { content: "B", status: "completed", by: "Worker" },
      { content: "C", status: "completed", by: "Tool Worker" },
    ]);
    await cancelAndWait(hub, parent.id);
  }, 30000);

  it("does not brick a thread after an offline model switch when the new model lacks the carried-over effort", async () => {
    const env = await coordinated();
    const { hub } = env;
    const agentId = addMockAgent(hub, "Mixte", {
      models: [
        { value: "wide", name: "Wide", efforts: ["medium", "high", "xhigh"] },
        { value: "narrow", name: "Narrow", efforts: ["low", "medium", "high"] },
      ],
      reply: "model-effort",
    }).id;
    const tid = mkThread(env, "EXIT_AFTER", { agentId, model: "wide" });
    await hub.whenIdle(tid);
    await hub.setSetting(tid, "effort", "xhigh");
    // Wait for the agent process to exit so the model switch happens offline.
    await new Promise((r) => setTimeout(r, 80));
    await hub.setModel(tid, "narrow");
    expect(th(env, tid)).toMatchObject({
      model: "narrow",
      settings: { effort: "xhigh" },
      settingsApplied: false,
    });
    await send(env, tid, "Suite");
    await hub.whenIdle(tid);
    expect(th(env, tid)).toMatchObject({
      status: "idle",
      model: "narrow",
      settings: { effort: "medium" },
      settingsApplied: true,
    });
    expect(items(env, tid).findLast((i) => i.kind === "agent")?.text).toBe("ran:narrow:medium");
  }, 30000);

  it("keeps a thread to one helper, holds messages for its report, and stops it with the thread", async () => {
    const env = await coordinated();
    const { store, hub, coordinatorId } = env;
    await env.say("/ouvre Lot 1 = Dis bonjour");
    const first = openedBy(store, coordinatorId);
    await soon(() => th(env, first.id).status).toBe("waiting");
    await cancelAndWait(hub, first.id);
    store.updateThread(first.id, {
      plan: {
        entries: [
          { content: "Tests", status: "pending" },
          { content: "Doc", status: "pending" },
        ],
        from: "tool",
      },
    });
    // A second step waits for the first one's report: never two agents in the same folder.
    await send(env, first.id, "/delegue Tests = Dis bonjour\n/delegue Doc = Dis bonjour");
    await hub.whenIdle(first.id);
    const helpers = () => store.listThreads().filter((t) => t.parentId === first.id);
    expect(helpers()).toHaveLength(1);
    expect(items(env, first.id).findLast((i) => i.kind === "agent")?.text).toMatch(/attends/);
    const helper = helpers()[0]!;
    await soon(() => th(env, helper.id).status).toBe("waiting");

    // The user's message waits too, behind the report.
    await expect(send(env, first.id, "Et alors ?")).rejects.toThrow(/autre agent/);
    expect(hub.queueMessage(first.id, "Et alors ?")).toBeTruthy();
    expect(th(env, first.id)).toMatchObject({ status: "idle", queue: [{ text: "Et alors ?" }] });

    // The coordinator's word waits as well, in the same line.
    await arm(env);
    expect(
      await env.call("message_thread", { thread_id: first.id, text: "Pense à la doc." }),
    ).toMatchObject({ result: { queued_for: first.title } });
    await env.release();
    expect(th(env, first.id).queue?.map((m) => m.text)).toEqual(["Et alors ?", "Pense à la doc."]);

    // Stopping the thread stops its helper: the thread waits for the user, with no report,
    // and the step is its own again.
    await hub.cancelByUser(first.id, env.client);
    await soon(() => th(env, helper.id).archived).toBe(true);
    expect(th(env, first.id).helper).toBeUndefined();
    expect(th(env, first.id).plan!.entries[0]).toEqual({ content: "Tests", status: "pending" });
    await new Promise((r) => setTimeout(r, 150));
    expect(items(env, first.id).some((i) => i.kind === "user" && i.from === "threads")).toBe(false);
    expect(th(env, first.id).queue).toHaveLength(2);

    // « Envoyer maintenant » while a helper works: it stops, and the message leaves.
    await send(env, first.id, "/delegue Tests = Dis bonjour");
    await hub.whenIdle(first.id);
    const second = store.listThreads().find((t) => t.parentId === first.id && !t.archived)!;
    await soon(() => th(env, second.id).status).toBe("waiting");
    expect(th(env, first.id).queue).toHaveLength(2);
    hub.sendQueuedNow(first.id);
    await soon(() => th(env, second.id).archived).toBe(true);
    await soon(() =>
      items(env, first.id).some((i) => i.kind === "user" && i.text === "Et alors ?"),
    ).toBe(true);
    await cancelAndWait(hub, first.id);
  }, 30_000);

  it("frees a thread put away while its helper works", async () => {
    const env = await coordinated();
    const { store, hub, coordinatorId } = env;
    await env.say("/ouvre Lot 1 = Dis bonjour");
    const first = openedBy(store, coordinatorId);
    await soon(() => th(env, first.id).status).toBe("waiting");
    await cancelAndWait(hub, first.id);
    store.updateThread(first.id, {
      plan: { entries: [{ content: "Tests", status: "pending" }], from: "tool" },
    });
    await send(env, first.id, "/delegue Tests = Dis bonjour");
    await hub.whenIdle(first.id);
    const helper = store.listThreads().find((t) => t.parentId === first.id)!;
    await soon(() => th(env, helper.id).status).toBe("waiting");
    store.updateThread(first.id, { archived: true });
    const asked = items(env, helper.id).findLast((i) => i.kind === "permission")!;
    hub.respondToPermission(helper.id, asked.id, "allow");
    await soon(() => th(env, helper.id).archived).toBe(true);
    // Taken out again, it is not left at work for good and finished helpers stay archived.
    expect(th(env, first.id).helper).toBeUndefined();
    expect(items(env, first.id).some((i) => i.kind === "user" && i.from === "threads")).toBe(false);
    await hub.setArchived(first.id, false);
    expect(threadGroup(th(env, first.id))).toBe("idle");
    expect(th(env, helper.id).archived).toBe(true);
  }, 30_000);

  it("propagates permissionMode to an active helper, blocks ship() mid-delegation, and buffers a fast helper report without a premature result", async () => {
    const env = await coordinated();
    const { store, hub, coordinatorId } = env;
    await env.say("/ouvre Lot 1 = Dis bonjour");
    const first = openedBy(store, coordinatorId);
    await soon(() => th(env, first.id).status).toBe("waiting");
    await cancelAndWait(hub, first.id);
    store.updateThread(first.id, {
      plan: {
        entries: [
          { content: "Ouvrir la PR", status: "completed" },
          { content: "Écrire les tests", status: "pending" },
          { content: "Résumer", status: "pending" },
        ],
        from: "tool",
      },
    });

    // 1. Switching parent permissionMode to "full" immediately unblocks a waiting helper.
    await send(env, first.id, "/delegue Résumer = Dis bonjour");
    await hub.whenIdle(first.id);
    const helper0 = store.listThreads().find((t) => t.parentId === first.id && !t.archived)!;
    await soon(() => th(env, helper0.id).status).toBe("waiting");
    hub.setPermissionMode(first.id, "full");
    await soon(() => th(env, helper0.id).archived).toBe(true);
    expect(th(env, helper0.id).permissionMode).toBe("full");
    await soon(() =>
      items(env, first.id).some(
        (i) => i.kind === "user" && i.from === "threads" && i.text.includes("Résumer"),
      ),
    ).toBe(true);
    await cancelAndWait(hub, first.id);

    // 2. Helper finishes BEFORE parent's turn ends: report buffered, zero premature coordinator result,
    // and ship() is refused while the helper is editing the branch.
    hub.setPermissionMode(first.id, "supervised");
    const results = () =>
      items(env, coordinatorId).filter((i) => i.kind === "result" && i.threadId === first.id);
    await send(env, first.id, "Dis bonjour");
    await soon(() => th(env, first.id).status).toBe("waiting");
    const before = results().length;
    const [bridge] = hub.coordinators.coordinatorServer(th(env, first.id));
    const env0 = bridge?.transport.type === "stdio" ? bridge.transport.env : [];
    const token = hub.coordinators.coordinatorExchange(
      env0.find((e) => e.name === BRIDGE_BOOTSTRAP_ENV)!.value,
    );

    await hub.coordinatorCall(token, "delegate_step", {
      step: "Écrire les tests",
      task: "Dis bonjour",
    });
    const helper1 = store.listThreads().find((t) => t.parentId === first.id && !t.archived)!;
    await expect(
      hub.ship(first.id, "wip", false, undefined, undefined, undefined, true),
    ).rejects.toThrow(/Un autre agent travaille encore/);

    await soon(() => th(env, helper1.id).status).toBe("waiting");
    const helperAsk = items(env, helper1.id).findLast((i) => i.kind === "permission")!;
    hub.respondToPermission(helper1.id, helperAsk.id, "allow");
    await soon(() => th(env, helper1.id).archived).toBe(true);
    expect(th(env, first.id).helper).toBeUndefined();
    expect(th(env, first.id).plan!.entries[1]).toMatchObject({ status: "completed" });
    expect(results()).toHaveLength(before);

    // Parent ends its turn: buffered report starts immediately in goOn, still no premature result.
    const parentAsk = items(env, first.id).findLast((i) => i.kind === "permission")!;
    hub.respondToPermission(first.id, parentAsk.id, "allow");
    await soon(() =>
      items(env, first.id).some(
        (i) =>
          i.kind === "user" &&
          i.from === "threads" &&
          i.text.includes("a fini l'étape « Écrire les tests »"),
      ),
    ).toBe(true);
    expect(results()).toHaveLength(before);
    await soon(() => th(env, first.id).status).toBe("waiting");
    await cancelAndWait(hub, first.id);
  }, 30_000);

  it("gives a delegate_step helper its parent conversation, plan and read_thread access, and resolves cross-agent model/effort", async () => {
    const env = await coordinated();
    const { store, hub, coordinatorId } = env;

    // Open a thread on demo via coordinator so its first message carries brief + replyGuide + ORIGIN_MARK.
    await env.say("/ouvre Export PDF = Garde la mise en page Safari intacte");
    const parent = openedBy(store, coordinatorId);
    await soon(() => th(env, parent.id).status).toBe("waiting");
    await cancelAndWait(hub, parent.id);

    const claude = addMockAgent(hub, "Mock Claude", {
      models: [
        { value: "sonnet", name: "Sonnet 5.5", efforts: ["low", "medium", "high"] },
        { value: "opus", name: "Opus 5.5", efforts: ["low", "medium", "high", "xhigh"] },
      ],
      reply: "prompt",
    }).id;
    await hub.discover(claude);

    store.updateThread(parent.id, {
      plan: {
        entries: [
          { content: "Corriger la mise en page", status: "completed" },
          { content: "Écrire les tests", status: "pending" },
          { content: "Ouvrir la PR", status: "pending" },
        ],
        from: "tool",
      },
    });
    const mp4 = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02,
      0x00, 0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
    ]);
    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    ]);
    const vid = hub.attachments.add(mp4, "capture.mp4");
    hub.attachments.addFrame(vid.id, jpeg, {
      kind: "key",
      at: 1.5,
      meta: { duration: 6, width: 1280, height: 720, hasAudio: false },
    });
    await act(env, {
      type: "thread.send",
      threadId: parent.id,
      text: "Vérifie aussi le pied de page",
      attachments: [vid.id],
    });
    await soon(() => th(env, parent.id).status).toBe("waiting");
    const vidFile = hub.attachments.find(parent.id, vid.id)!.file;

    const tokenFor = (threadId: string) => {
      const [bridge] = hub.coordinators.coordinatorServer(th(env, threadId));
      const envVars = bridge?.transport.type === "stdio" ? bridge.transport.env : [];
      return hub.coordinators.coordinatorExchange(
        envVars.find((e) => e.name === BRIDGE_BOOTSTRAP_ENV)!.value,
      );
    };
    const parentToken = tokenFor(parent.id);

    // Invalid model is refused with delegate-specific wording and spawns no helper.
    await expect(
      hub.coordinatorCall(parentToken, "delegate_step", {
        step: "Écrire les tests",
        model: "Opus 99",
        task: "Écris les tests.",
      }),
    ).rejects.toThrow(/sans confier cette étape/);
    expect(store.listThreads().filter((t) => t.parentId === parent.id)).toHaveLength(0);

    // Model + effort without naming `agent`: resolves Mock Claude, probes Opus 5.5's efforts,
    // starts the helper on opus:high, and passes the parent conversation + plan (without replyGuide).
    const delegated = (await hub.coordinatorCall(parentToken, "delegate_step", {
      step: "Écrire les tests",
      model: "Opus 5.5",
      effort: "high",
      task: "Écris et lance les tests unitaires.",
    })) as { started?: string; effort?: string; step?: string };
    expect(delegated).toMatchObject({
      started: "Opus 5.5",
      effort: "High",
      step: "Écrire les tests",
    });

    const helper = store.listThreads().find((t) => t.parentId === parent.id)!;
    expect(helper).toMatchObject({
      role: "helper",
      worksIn: parent.id,
      agentId: claude,
      model: "opus",
      settings: { effort: "high" },
    });
    await soon(() => th(env, helper.id).archived).toBe(true);

    const payload = JSON.parse(firstAgentText(store, helper.id)!) as {
      model: string;
      effort: string;
      blocks: string[];
    };
    expect(payload.model).toBe("opus");
    expect(payload.effort).toBe("high");
    const preamble = payload.blocks[0] ?? "";
    const coordStart = preamble.indexOf("Coordinateur du projet");
    const agentEchoStart = preamble.indexOf("\n\nOutil : Lire src/app.ts");
    const coordEntry = preamble.slice(coordStart, agentEchoStart);
    expect(preamble).toContain(`fil parent (« ${parent.title} »)`);
    expect(coordEntry).toContain("Garde la mise en page Safari intacte");
    expect(coordEntry).toContain("> /ouvre Export PDF = Garde la mise en page Safari intacte");
    expect(coordEntry).not.toContain("open_pull_request");
    expect(coordEntry).not.toContain("Comment répondre, consigne de MoonAgentic");
    expect(preamble).toContain("Utilisateur : Vérifie aussi le pied de page");
    expect(preamble).toContain(`[vidéo jointe : ${vidFile} (video_id: ${vid.id})]`);
    expect(preamble).toContain("Plan actuel du fil parent :");
    expect(preamble).toContain("- [fait] Corriger la mise en page");
    expect(preamble).toContain("- [en cours · Opus 5.5] Écrire les tests");
    expect(preamble).toContain("- [à faire] Ouvrir la PR");
    expect(preamble).not.toContain("update_plan");
    expect(payload.blocks.at(-1)).toContain("Écris et lance les tests unitaires.");
    expect(payload.blocks.at(-1)).toContain(
      "Tu reçois déjà la conversation et le plan du fil parent",
    );

    // Helper's own readonly bridge can call read_thread and inspect_video on its parent thread.
    const helperToken = tokenFor(helper.id);
    const parentRead = (await hub.coordinatorCall(helperToken, "read_thread", {
      thread_id: parent.id,
    })) as { last_messages: { from: string; text: string }[] };
    expect(parentRead.last_messages.some((m) => m.text.includes("pied de page"))).toBe(true);
    const inspected = (await hub.coordinatorCall(helperToken, "inspect_video", {
      video_id: vid.id,
      at_sec: 1.5,
    })) as { mcpContent: { type: string }[] };
    expect(inspected.mcpContent.some((c) => c.type === "image")).toBe(true);

    // Long parent history (> 40k chars): second helper gets read_thread hint pointing to parent.id.
    const parentAsk = items(env, parent.id).findLast((i) => i.kind === "permission")!;
    hub.respondToPermission(parent.id, parentAsk.id, "allow");
    await soon(() =>
      items(env, parent.id).some(
        (i) => i.kind === "user" && i.from === "threads" && i.text.includes("Écrire les tests"),
      ),
    ).toBe(true);
    await soon(() => th(env, parent.id).status).toBe("waiting");
    for (let n = 0; n < 30; n += 1) {
      store.putItem(parent.id, {
        id: `bulk:${n}`,
        kind: "agent",
        text: `Analyse ${n} ${"z".repeat(2_200)}`,
        at: Date.now() + n,
      });
    }
    const parentToken2 = tokenFor(parent.id);
    await hub.coordinatorCall(parentToken2, "delegate_step", {
      step: "Ouvrir la PR",
      agent: "Mock Claude",
      model: "Sonnet 5.5",
      task: "Prépare le résumé final.",
    });
    const helper2 = store
      .listThreads()
      .filter((t) => t.parentId === parent.id)
      .find((t) => t.id !== helper.id)!;
    await soon(() => th(env, helper2.id).archived).toBe(true);
    const payload2 = JSON.parse(firstAgentText(store, helper2.id)!) as {
      model: string;
      blocks: string[];
    };
    expect(payload2.model).toBe("sonnet");
    expect(payload2.blocks[0]).toMatch(new RegExp(`read_thread \\(thread_id : "${parent.id}"\\)`));
    await cancelAndWait(hub, parent.id);

    // Agent display name also resolves in message_thread (e.g. "Mock Claude" -> claude id).
    await arm(env);
    const switched = await env.call<{ changed?: string; now_on?: string }>("message_thread", {
      thread_id: parent.id,
      agent: "Mock Claude",
      model: "Sonnet 5.5",
    });
    expect(switched.error).toBeUndefined();
    expect(switched.result).toMatchObject({ changed: parent.title, now_on: "Sonnet 5.5" });
    expect(th(env, parent.id)).toMatchObject({ agentId: claude, model: "sonnet" });
  }, 90_000);

  it("lays down the plan of a thread it opens, and changes it later", async () => {
    const env = await coordinated();
    await arm(env);
    const opened = await open(env, "menu", {
      title: "Menu",
      steps: ["Trouver la cause", "  Corriger   le menu ", "Ouvrir la PR"],
    });
    const id = opened.result!.opened.id;
    const up = (steps: unknown, thread_id = id) => env.call("update_plan", { thread_id, steps });
    expect(th(env, id).plan).toMatchObject({
      from: "tool",
      entries: [
        { content: "Trouver la cause", status: "pending" },
        { content: "Corriger le menu", status: "pending" },
        { content: "Ouvrir la PR", status: "pending" },
      ],
    });
    expect(opened.result!.opened.plan).toHaveLength(3);
    const s2 = [
      { title: "Trouver la cause", status: "completed" },
      { title: "Corriger le menu", status: "in_progress" },
    ];
    expect(await up(s2)).toMatchObject({ result: { saved: true, done: 1, steps: 2 } });
    expect(th(env, id).plan!.entries.map((e) => e.status)).toEqual(["completed", "in_progress"]);
    // The plan is a card in the thread's conversation too, the one its pill names.
    const cards = items(env, id).filter((i) => i.kind === "plan");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      id: th(env, id).plan!.item,
      entries: th(env, id).plan!.entries,
    });
    const twoInProg = [
      { title: "A", status: "in_progress" },
      { title: "B", status: "in_progress" },
    ];
    for (const bad of [
      "Corriger",
      [{ title: "", status: "pending" }],
      [{ title: "A", status: "fini" }],
      twoInProg,
      Array.from({ length: 13 }, () => ({ title: "A", status: "pending" })),
    ])
      expect((await up(bad)).error).toBeTruthy();
    expect((await up([], "autre")).error).toBe("Ce fil n'existe pas dans ce projet.");
    expect(th(env, id).plan!.entries).toHaveLength(2);
    // Between turns, a plan over keeps its card and the next one starts afresh in its own.
    await cancelAndWait(env.hub, id);
    // Even in the same millisecond.
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    cleanup.add(() => clock.mockRestore());
    const over = [
      { title: "Trouver la cause", status: "completed" },
      { title: "Corriger le menu", status: "completed" },
    ];
    await up(over);
    const first = th(env, id).plan!.item;
    await up([{ title: "Repartir", status: "pending" }]);
    const both = items(env, id).filter((i) => i.kind === "plan");
    expect(both).toHaveLength(2);
    expect(both[0]).toMatchObject({
      id: first,
      from: "tool",
      entries: [
        { content: "Trouver la cause", status: "completed" },
        { content: "Corriger le menu", status: "completed" },
      ],
    });
    expect(both[1]).toMatchObject({
      id: th(env, id).plan!.item,
      entries: [{ content: "Repartir", status: "pending" }],
    });
    // A plan begun between turns, over, then another, in that same millisecond: three cards.
    await up([{ title: "Repartir", status: "completed" }]);
    await up([{ title: "Encore", status: "pending" }]);
    const three = items(env, id).filter((i) => i.kind === "plan");
    expect(three.map((i) => i.kind === "plan" && i.entries.map((e) => e.content))).toEqual([
      ["Trouver la cause", "Corriger le menu"],
      ["Repartir"],
      ["Encore"],
    ]);
    clock.mockRestore();
    await up([]);
    expect(th(env, id).plan).toBeUndefined();
  });

  it("keeps the tool's plan in its own card when the agent sends its own in the same turn", async () => {
    const env = await coordinated();
    await arm(env);
    const id = await openId(env, "deux-plans", { title: "Deux plans" });
    await soon(() => th(env, id).status).toBe("running");
    await env.call("update_plan", {
      thread_id: id,
      steps: [{ title: "Outil", status: "in_progress" }],
    });
    const inner = env.hub as unknown as { applyUpdate(id: string, u: unknown): void };
    const agentPlan = (content: string) =>
      inner.applyUpdate(id, {
        sessionUpdate: "plan",
        entries: [{ content, priority: "high", status: "in_progress" }],
      });
    agentPlan("Plan agent 1");
    agentPlan("Plan agent 2");
    const plans = items(env, id).filter((i) => i.kind === "plan");
    expect(plans).toHaveLength(2);
    const tool = plans.find((i) => i.id === th(env, id).plan!.item);
    expect(tool).toMatchObject({
      from: "tool",
      entries: [{ content: "Outil", status: "in_progress" }],
    });
    expect(plans.find((i) => i !== tool)).toMatchObject({
      entries: [{ content: "Plan agent 2", status: "in_progress" }],
    });
    expect(th(env, id).plan).toMatchObject({ from: "tool", entries: tool!.entries });
    await cancelAndWait(env.hub, id);
  });

  it("checks a thread's findings only with a model of another family", async () => {
    const env = await coordinated();
    await arm(env);
    const op = (k: string, extra: Record<string, unknown>) => open(env, k, extra);
    const analyser = await openId(env, "audit", {
      kind: "question",
      agent: "demo",
      model: "rapide",
    });
    const same = await op("verif-1", {
      kind: "tests",
      agent: "demo",
      model: "rapide",
      verifies: analyser,
    });
    expect(same.error).toMatch(/autre famille de modèles/);
    expect(env.store.listThreads().some((t) => t.taskKey === "verif-1")).toBe(false);
    expect((await op("v", { verifies: "x" })).error).toMatch(
      /« verifies » doit être l'id d'un fil/,
    );

    const verifier = await openId(env, "verif-2", {
      kind: "tests",
      agent: "demo-2",
      verifies: analyser,
    });
    const reassigned = await env.call("message_thread", {
      thread_id: verifier,
      agent: "demo",
      model: "rapide",
      mode: "steer",
      text: "Vérifie",
    });
    expect(reassigned.error).toMatch(/autre famille de modèles/);
    expect(th(env, verifier)).toMatchObject({ agentId: "demo-2", verifies: analyser });
    const reversed = await env.call("message_thread", {
      thread_id: analyser,
      agent: "demo-2",
      mode: "steer",
      text: "Reprends l'analyse",
    });
    expect(reversed.error).toMatch(/autre famille de modèles/);
    expect(th(env, analyser)).toMatchObject({ agentId: "demo", model: "rapide" });
    const brief = items(env, verifier).find((i) => i.kind === "user");
    expect(brief?.kind === "user" && brief.text).toContain("CONFIRMÉ (le test échoue), RÉFUTÉ");

    env.store.setAgentModels("demo-2", {
      current: "",
      models: [
        { id: "alpha", name: "Alpha" },
        { id: "beta", name: "Beta" },
      ],
    });
    const d2Id = await openId(env, "audit-d2", {
      kind: "question",
      agent: "demo-2",
      model: "alpha",
    });
    const d2Bad = await op("verif-d2-unknown", { kind: "tests", agent: "demo-2", verifies: d2Id });
    expect(d2Bad.error).toMatch(/autre famille de modèles/);
    expect(env.store.listThreads().some((t) => t.taskKey === "verif-d2-unknown")).toBe(false);
  });

  it("sends a request about a thread's pull request to that thread, not to a new one", async () => {
    const env = await coordinated();
    await arm(env);
    const owner = await openId(env, "t3-code-3", { title: "T3 Code #3", brief: "Code-le." });
    const url = "https://github.com/moon/demo/pull/271";
    env.store.updateThread(owner, { pr: { url, number: 271, state: "open", checks: "pending" } });
    const before = env.store.listThreads().length;

    const review = await open(env, "revue-pr-271", {
      title: "Revue de la PR #271",
      brief: "Vérifie la PR #271 et ses tests.",
    });
    expect(review.result).toMatchObject({ already_open: true, opened: { id: owner } });
    expect(review.result!.pull_request_thread).toContain("message_thread");
    expect(env.store.listThreads()).toHaveLength(before);
    const ci = await open(env, "ci-271", {
      title: "Corrige la CI",
      brief: `La CI de ${url} est rouge.`,
    });
    expect(ci.result).toMatchObject({ already_open: true, opened: { id: owner } });

    for (const [key, title, brief, extra] of [
      ["suite-t3", "T3 Code #3 bis", "Fais-le.", {}],
      ["revue-pr-12", "Revue de la PR #12", "Fais-le.", {}],
      ["revue-a-part", "Revue de la PR #271", "Relis la PR #271 à part.", { separate: true }],
    ] as const) {
      const other = await open(env, key, { title, brief, ...extra });
      expect(other.result?.already_open).toBeUndefined();
      expect(other.result!.opened.id).not.toBe(owner);
    }
  });

  it("stops opening threads past a few for one message", async () => {
    const env = await coordinated();
    await arm(env);
    const postOpen = (key: string) =>
      env.post(env.tokens[0]!, {
        tool: "open_thread",
        args: { task_key: key, title: "T", brief: "B" },
      });
    for (let i = 0; i < 4; i++) expect((await postOpen(`sujet-${i}`)).status).toBe(200);
    expect((await open(env, "sujet-0")).result!.already_open).toBe(true);
    const refused = await postOpen("sujet-4");
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain("déjà ouvert 4 fils");
    await env.release();
    await env.hold();
    expect((await postOpen("sujet-4")).status).toBe(200);
    await env.release();
    const late = await postOpen("sujet-5");
    expect(late.status).toBe(400);
    expect(((await late.json()) as { error: string }).error).toContain("pendant qu'il répond");
  });

  it("leaves no thread behind when its brief cannot be written, so trying again opens it whole", async () => {
    const env = await coordinated();
    await arm(env);
    const { store, coordinatorId, seen } = env;
    const write = store.putItem.bind(store);
    const remove = store.deleteThread.bind(store);
    let briefRefused = 0;
    let removalRefused = 0;
    store.putItem = (tid, item) => {
      if (briefRefused > 0 && tid !== coordinatorId && item.kind === "user") {
        briefRefused -= 1;
        throw diskFullError();
      }
      return write(tid, item);
    };
    store.deleteThread = (id) => {
      if (removalRefused > 0) {
        removalRefused -= 1;
        throw diskFullError();
      }
      return remove(id);
    };
    const tryOpen = async (key: string) => {
      const res = await env.post(env.tokens[0]!, {
        tool: "open_thread",
        args: { task_key: key, title: key, brief: `Refais ${key}.` },
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const made = (k: string) =>
      store.listThreads().filter((t) => t.openedBy === coordinatorId && t.taskKey === k);
    const briefed = (id: string) =>
      items(env, id).some((i) => i.kind === "user" && i.text.startsWith("Refais"));

    const removedBefore = seen.filter((m) => m.type === "threadRemoved").length;
    briefRefused = 1;
    expect((await tryOpen("export")).status).toBe(400);
    expect(made("export")).toEqual([]);
    expect(seen.filter((m) => m.type === "threadRemoved")).toHaveLength(removedBefore + 1);
    const again = await tryOpen("export");
    expect(again.status).toBe(200);
    expect(again.body.result).not.toHaveProperty("already_open");
    expect(made("export")).toHaveLength(1);
    expect(briefed(made("export")[0]!.id)).toBe(true);

    briefRefused = 1;
    removalRefused = 1;
    expect((await tryOpen("import")).status).toBe(400);
    const left = made("import");
    expect(left).toHaveLength(1);
    expect(briefed(left[0]!.id)).toBe(false);
    const retry = await tryOpen("import");
    expect(retry.status).toBe(200);
    expect(retry.body.result).not.toHaveProperty("already_open");
    expect(store.getThread(left[0]!.id)).toBeUndefined();
    expect(made("import")).toHaveLength(1);
    expect(briefed(made("import")[0]!.id)).toBe(true);
    expect((await tryOpen("import")).body.result).toMatchObject({ already_open: true });
  });

  it("counts its threads and wakes again only from a message of the user that reaches it", async () => {
    const env = await coordinated();
    await arm(env);
    for (let i = 0; i < 4; i++) expect((await open(env, `sujet-${i}`)).error).toBeUndefined();
    const news = (env.hub as unknown as { coordinators: { news: ThreadNews } }).coordinators.news;
    const wake = () => {
      news.add({ threadId: "t", line: "x", still: () => true });
      return news.take(env.coordinatorId, () => true);
    };
    while (wake());
    await expect(send(env, env.coordinatorId, "Et aussi…")).rejects.toThrow(/travaille encore/);
    expect((await open(env, "sujet-4")).error).toBeTruthy();
    expect(wake()).toBeUndefined();
  });

  it("retains the request behind an explicit continuation after stopping", async () => {
    const env = await coordinated();
    await arm(env);
    await env.release();
    await send(env, env.coordinatorId, "Continue");
    await soon(() => th(env, env.coordinatorId).status).toBe("waiting");
    const request = items(env, await openId(env, "suite"))[0];
    expect(request?.kind === "user" && request.text).toContain("> Regarde\n> \n> Continue");
    expect(request?.kind === "user" && request.text).not.toContain("/fils");
  });

  it("keeps earlier answered questions out of the origin of each newly opened thread", async () => {
    const env = await coordinated();
    await env.say("/fils");
    await env.say("/fils");
    await env.hold();
    for (const key of ["un", "deux"]) {
      const item = items(env, await openId(env, key))[0];
      expect(item?.kind === "user" && item.text).toContain("> Regarde");
      expect(item?.kind === "user" && item.text).not.toContain("/fils");
    }
    await env.release();
    await env.hold();
    const third = items(env, await openId(env, "trois"))[0];
    expect(third?.kind === "user" && third.text).toMatch(/d'origine[^]*:\n\n> Regarde$/);
    expect(third?.kind === "user" && third.text).not.toContain("/fils");
  });

  it("lets its own tools through by title only, while still asking for commands with that title", async () => {
    const env = await coordinated();
    expect(await env.say("/fils-agy")).toBe("Liste lue.");
    expect(items(env, env.coordinatorId).some((i) => i.kind === "permission")).toBe(false);
    await send(env, env.coordinatorId, "/fils-agy commande");
    await soon(() => th(env, env.coordinatorId).status).toBe("waiting");
    expect(items(env, env.coordinatorId).some((i) => i.kind === "permission")).toBe(true);
  });

  it("reaches its own project only, with its own token only", async () => {
    const env = await coordinated();
    const elsewhere = mkThread(env, "", { projectId: env.otherId });
    await arm(env);
    const token = env.tokens[0]!;
    expect((await env.post(token, { tool: "list_threads" })).status).toBe(200);

    for (const [tok, headers, status] of [
      [APP_TOKEN, {}, 401],
      ["x".repeat(43), {}, 401],
      [token, { "x-forwarded-for": "100.64.0.2" }, 403],
      [token, { origin: "https://x.example" }, 403],
    ] as const)
      expect((await env.post(tok, { tool: "list_threads" }, headers)).status).toBe(status);
    for (const tool of ["read_thread", "resolve_thread", "message_thread", "update_plan"]) {
      const reply = await env.post(token, {
        tool,
        args: { thread_id: elsewhere, text: "x", steps: [] },
      });
      expect(reply.status).toBe(400);
      expect(((await reply.json()) as { error: string }).error).toContain("n'existe pas");
    }
    expect((await env.post(token, { tool: "project.remove" })).status).toBe(400);
    expect(COORDINATOR_TOOLS.map((t) => t.name)).toEqual([
      "list_threads",
      "search_threads",
      "read_thread",
      "read_memory",
      "list_issues",
      "list_agents",
      "save_memory",
      "publish_artifact",
      "inspect_video",
      "open_issue",
      "update_plan",
      "open_thread",
      "message_thread",
      "resolve_thread",
    ]);
  });

  it("reads a thread's real state, follows it up, and resolves it", async () => {
    const env = await coordinated();
    const tid = mkThread(env, "Corrige la réponse");
    await env.hub.whenIdle(tid);
    await arm(env);
    const read = await env.call<{ state: string; last_messages: { from: string; text: string }[] }>(
      "read_thread",
      { thread_id: tid },
    );
    expect(read.result!.state).toBe("inactif");
    expect(read.result!.last_messages[0]).toEqual({
      from: "utilisateur",
      text: "Corrige la réponse",
    });
    expect(read.result!.last_messages.at(-1)!.from).toBe("agent");

    expect(
      (await env.call("message_thread", { thread_id: tid, text: "Encore" })).error,
    ).toBeUndefined();
    await env.hub.whenIdle(tid);
    expect(items(env, tid).filter((i) => i.kind === "user")).toHaveLength(2);
    expect((await env.call("resolve_thread", { thread_id: tid })).error).toBeUndefined();
    expect(th(env, tid).archived).toBe(true);
  });

  it("gives its bridge a token of its own for what it was started with, once", async () => {
    const { hub, post, say, tokens, coordinatorId } = await coordinated();
    const started: string[] = [];
    const exchange = hub.coordinatorExchange.bind(hub);
    hub.coordinatorExchange = (bootstrap) => (started.push(bootstrap), exchange(bootstrap));
    await say("/fils");
    expect(started).toHaveLength(1);
    expect(started[0]).not.toBe(tokens[0]);
    expect((await post(started[0]!, { tool: "list_threads" })).status).toBe(401);
    expect((await post(started[0]!, { exchange: true })).status).toBe(401);
    expect((await post(tokens[0]!, { tool: "list_threads" })).status).toBe(200);
    await hub.deleteThread(coordinatorId);
    expect((await post(tokens[0]!, { tool: "list_threads" })).status).toBe(401);
  });

  it("sees what a review's reviewer waits for, on the review's own line", async () => {
    const env = await coordinated();
    const review = mkThread(env, "");
    const reviewer = mkThread(env, "Corrige la réponse", {
      permissionMode: "supervised",
      parentId: review,
    });
    await soon(() => th(env, reviewer).status).toBe("waiting");
    await env.say("/fils");
    const listed = (await env.call<Shown[]>("list_threads")).result!;
    expect(listed.map((t) => t.id)).toEqual([review]);
    expect(listed[0]).toMatchObject({ state: "en attente", waits_on: expect.any(String) });
    expect(
      (await env.call<Shown>("read_thread", { thread_id: review })).result!.asks_permission_for,
    ).toHaveLength(1);
    await cancelAndWait(env.hub, reviewer);
  }, 90_000);

  it("leaves a message for a thread at work, or cuts in when asked to", async () => {
    const env = await coordinated();
    await arm(env);
    const tid = mkThread(env, "Corrige la réponse");
    const users = () => items(env, tid).flatMap((i) => (i.kind === "user" ? [i.text] : []));
    const queued = await env.call<{ queued_for?: string }>("message_thread", {
      thread_id: tid,
      text: "Et les tests",
    });
    expect(queued.result!.queued_for).toBeTruthy();
    expect(users()).toEqual(["Corrige la réponse"]);
    await env.hub.whenIdle(tid);
    await soon(users).toEqual(["Corrige la réponse", "Et les tests"]);
    await env.hub.whenIdle(tid);

    const held = mkThread(env, "Corrige la réponse", { permissionMode: "supervised" });
    await soon(() => th(env, held).status).toBe("waiting");
    const steer = (mode: string) =>
      env.post(env.tokens[0]!, {
        tool: "message_thread",
        args: { thread_id: held, text: "Stop", mode },
      });
    expect((await steer("vite")).status).toBe(400);
    const cut = (await (await steer("steer")).json()) as { result: { interrupted?: boolean } };
    expect(cut.result.interrupted).toBe(true);
    expect(items(env, held).findLast((i) => i.kind === "user")).toMatchObject({ text: "Stop" });
    await soon(() => th(env, held).status).toBe("waiting");
    await cancelAndWait(env.hub, held);
  }, 90_000);

  it("blocks repeated starts if an agent no longer offers the plan mode it advertised", async () => {
    const env = await coordinated();
    const { hub, store } = env;
    const id = mkThread(env, "Début");
    await hub.whenIdle(id);
    await hub.setSetting(id, "mode", "plan");
    const target = addMockAgent(hub, "Mode disparu", {}).id;
    store.setAgentModels(target, {
      models: [],
      current: "",
      settings: [
        {
          id: "workflow",
          kind: "mode",
          current: "go",
          choices: [
            { id: "go", name: "Go" },
            { id: "preview", name: "Plan" },
          ],
        },
      ],
    });
    const previousAnswers = items(env, id).filter((i) => i.kind === "agent");
    await hub.switchAgent(id, target);
    for (const text of ["Suite", "Relance"]) {
      await send(env, id, text);
      await hub.whenIdle(id);
      expect(th(env, id)).toMatchObject({
        status: "error",
        pendingPlan: true,
        error: expect.stringMatching(/mode plan/i),
      });
    }
    expect(items(env, id).filter((i) => i.kind === "agent")).toEqual(previousAnswers);
    // Going back after a failed handoff must not silently release the user's plan constraint.
    await hub.switchAgent(id, "demo", true);
    expect(th(env, id).settings?.mode).toBe("plan");
  });

  it("keeps plan mode through message_thread and refuses an incompatible handoff before sending", async () => {
    const env = await coordinated();
    const { hub, store } = env;
    const bare = addMockAgent(hub, "Sans mode", {}).id;
    const id = mkThread(env, "Prépare le plan");
    await hub.whenIdle(id);
    await hub.setSetting(id, "mode", "plan");
    await arm(env);
    const change = (agent: string) =>
      env.call("message_thread", { thread_id: id, agent, text: "Continue le plan" });
    const before = store.listItems(id);
    expect((await change(bare)).error).toContain("mode plan");
    expect(store.listItems(id)).toEqual(before);
    expect(store.getThread(id)).toMatchObject({ agentId: "demo", settings: { mode: "plan" } });
    expect((await change("demo-2")).error).toBeUndefined();
    await hub.whenIdle(id);
    expect(store.getThread(id)).toMatchObject({ agentId: "demo-2", settings: { mode: "plan" } });
    expect(store.listItems(id).findLast((i) => i.kind === "agent")?.text).toContain("Mode plan");
  });

  it("carries an open thread on to the model and effort asked, in the same thread, then sends the follow-up", async () => {
    // 2026-12-10: « fait les tests avec opus en high, dans le même fil » got « mes outils ne
    // permettent pas de changer le modèle d'un fil déjà ouvert », and the user changed it himself.
    expect(coordinatorPrompt("p")).toContain(
      "Ne dis jamais que tu ne peux pas changer le modèle d'un fil ouvert",
    );
    const schema = COORDINATOR_TOOLS.find((t) => t.name === "message_thread")!.inputSchema;
    expect(Object.keys(schema.properties as object)).toEqual(
      expect.arrayContaining(["agent", "model", "effort"]),
    );
    const env = await coordinated();
    const { hub, store } = env;
    const claude = addMockAgent(hub, "Mock Claude", {
      models: [
        { value: "sonnet", name: "Sonnet 5.5", efforts: ["low", "medium", "high"] },
        { value: "opus", name: "Opus 5.5", efforts: ["low", "medium", "high", "xhigh"] },
      ],
      reply: "model-effort",
    }).id;
    await hub.discover(claude);
    const tid = mkThread(env, "Relis tout le projet");
    await hub.whenIdle(tid);
    await arm(env);
    const users = () => items(env, tid).filter((i) => i.kind === "user");
    expect(users()).toHaveLength(1);

    // Named without its agent: the one agent that offers it takes the thread over.
    const moved = await env.call<{ sent_to?: string; now_on?: string }>("message_thread", {
      thread_id: tid,
      model: "Opus 5.5",
      effort: "high",
      text: "Vérifie chaque constat par un test.",
    });
    expect(moved.error).toBeUndefined();
    expect(moved.result).toMatchObject({ sent_to: expect.any(String), now_on: "Opus 5.5 · High" });
    await soon(() => users().length).toBe(2);
    await hub.whenIdle(tid);
    expect(th(env, tid)).toMatchObject({
      agentId: claude,
      model: "opus",
      settings: { effort: "high" },
    });
    // The same thread, its conversation handed over, and the follow-up answered on that model.
    expect(store.listThreads().filter((t) => t.kind !== "coordinator")).toHaveLength(1);
    expect(items(env, tid)).toContainEqual(
      expect.objectContaining({ kind: "handoff", from: "demo", to: claude }),
    );
    expect(users().at(-1)).toMatchObject({
      from: "coordinator",
      text: expect.stringContaining("Vérifie chaque constat par un test."),
    });
    expect(items(env, tid).findLast((i) => i.kind === "agent")).toMatchObject({
      text: "ran:opus:high",
    });

    // An effort change on a fallback leaves its return destination intact.
    const from = { agentId: "demo", model: "rapide" };
    const quota = {
      state: "relief" as const,
      from,
      to: { agentId: claude, model: "opus" },
      since: Date.now(),
    };
    store.updateThread(tid, { quota });
    const listed = async () =>
      (await env.call<Shown[]>("list_threads")).result?.find((t) => t.id === tid);
    expect(await listed()).toMatchObject({ quota: { state: "relief", from } });
    // The same agent, another effort only, without a message: nothing is sent.
    const effortOnly = await env.call<{ changed?: string; now_on?: string }>("message_thread", {
      thread_id: tid,
      effort: "xhigh",
    });
    expect(th(env, tid).quota).toEqual(quota);
    store.updateThread(tid, {
      quota: { state: "wait", agentId: claude, model: "opus", since: 1, until: 500 },
    });
    expect(await listed()).toMatchObject({ quota: { state: "wait", until: 500 } });
    store.updateThread(tid, { quota: null });
    expect(effortOnly.result).toMatchObject({
      changed: expect.any(String),
      now_on: "Opus 5.5 · Xhigh (UltraMoon)",
    });
    expect(th(env, tid)).toMatchObject({
      agentId: claude,
      model: "opus",
      settings: { effort: "xhigh" },
    });
    expect(users()).toHaveLength(2);
    expect(
      (await env.call("message_thread", { thread_id: tid, text: "Et maintenant ?" })).error,
    ).toBeUndefined();
    await hub.whenIdle(tid);
    await soon(
      () => (items(env, tid).findLast((i) => i.kind === "agent") as { text?: string })?.text,
    ).toBe("ran:opus:xhigh");
  }, 90_000);

  it("uses the announced default and effort when returning to an agent with a parked session", async () => {
    const env = await coordinated();
    const { hub } = env;
    const agentId = addMockAgent(hub, "Reprise", {
      models: [
        { value: "sonnet", name: "Sonnet", efforts: ["medium", "high"] },
        { value: "opus", name: "Opus", efforts: ["medium"] },
      ],
      loadedModel: "opus",
      reply: "model-effort",
    }).id;
    const id = mkThread(env, "Début", { agentId, model: "opus" });
    await hub.whenIdle(id);
    expect(th(env, id).model).toBe("opus");
    await hub.switchAgent(id, "demo");
    await arm(env);
    const back = await env.call("message_thread", {
      thread_id: id,
      agent: agentId,
      effort: "high",
      text: "Reprends",
    });
    expect(back.error).toBeUndefined();
    expect(back.result).toMatchObject({ now_on: "Sonnet · High (UltraMoon)" });
    await hub.whenIdle(id);
    expect(th(env, id)).toMatchObject({ model: "sonnet", settings: { effort: "high" } });
    expect(items(env, id).findLast((i) => i.kind === "agent")?.text).toBe("ran:sonnet:high");
  });

  it("restores the live model after the agent accepts a model and refuses its effort", async () => {
    const env = await coordinated();
    const { hub } = env;
    const agentId = addMockAgent(hub, "Refus", {
      models: [
        { value: "one", name: "One", efforts: ["medium"] },
        { value: "two", name: "Two", efforts: ["medium", "high"] },
      ],
      reply: "model-effort",
      refuseEffortOn: "two",
    }).id;
    const tid = mkThread(env, "Début", { agentId, model: "one" });
    await hub.whenIdle(tid);
    await arm(env);
    const res = await env.call("message_thread", {
      thread_id: tid,
      model: "two",
      effort: "high",
      text: "Non envoyé",
    });
    expect(res.error).toContain("conserve");
    expect(th(env, tid)).toMatchObject({ model: "one", settings: { effort: "medium" } });
    expect(items(env, tid).filter((i) => i.kind === "user")).toHaveLength(1);
    await send(env, tid, "Suite");
    await hub.whenIdle(tid);
    expect(items(env, tid).findLast((i) => i.kind === "agent")?.text).toBe("ran:one:medium");
  });

  it("refuses a model or effort the agent lacks, leaving the thread as it was and its message unsent", async () => {
    const env = await coordinated();
    const tid = mkThread(env, "Corrige la réponse");
    await env.hub.whenIdle(tid);
    await arm(env);
    const before = th(env, tid);
    const users = () => items(env, tid).filter((i) => i.kind === "user").length;
    const tried = async (args: Record<string, unknown>) =>
      (await env.call("message_thread", { thread_id: tid, text: "Suite", ...args })).error;
    const badEffort = await tried({ model: "rapide", effort: "xhigh" });
    expect(badEffort).toContain("ne propose pas l'effort « xhigh »");
    expect(badEffort).toContain("sans changer ce fil");
    expect(badEffort).not.toContain("ouvrir");
    expect(await tried({ model: "Opus 9" })).toContain("ne propose pas le modèle « Opus 9 »");
    expect(await tried({ agent: "Inconnu" })).toContain("Agent inconnu");
    expect((await env.call("message_thread", { thread_id: tid })).error).toContain(
      "« text » est requis",
    );
    expect(th(env, tid)).toMatchObject({
      agentId: before.agentId,
      model: before.model,
      settings: before.settings,
    });
    expect(users()).toBe(1);

    // The same agent, another of its models and the effort only it has.
    const ok = await env.call<{ now_on?: string }>("message_thread", {
      thread_id: tid,
      model: "Démo précis",
      effort: "UltraMoon",
    });
    expect(ok.result!.now_on).toBe("Démo précis · Max (UltraMoon)");
    expect(th(env, tid)).toMatchObject({
      agentId: "demo",
      model: "precis",
      settings: { effort: "max" },
    });
    expect(users()).toBe(1);
  }, 60_000);

  it("changes the model of a thread at work only between turns: after cutting in, or when it is done", async () => {
    const env = await coordinated();
    await arm(env);
    const tid = mkThread(env, "Corrige la réponse", {
      permissionMode: "supervised",
      model: "precis",
    });
    await soon(() => th(env, tid).status).toBe("waiting");
    const queued = await env.call("message_thread", {
      thread_id: tid,
      model: "rapide",
      text: "Avec le modèle rapide",
    });
    expect(queued.error).toContain("Ce fil travaille");
    expect(queued.error).toContain("steer");
    expect(th(env, tid).model).toBe("precis");
    expect(th(env, tid).queue ?? []).toHaveLength(0);

    const cut = await env.call<{ interrupted?: boolean; now_on?: string }>("message_thread", {
      thread_id: tid,
      model: "rapide",
      effort: "haut",
      text: "Avec le modèle rapide",
      mode: "steer",
    });
    expect(cut.error).toBeUndefined();
    expect(cut.result).toMatchObject({
      interrupted: true,
      now_on: "Démo rapide · Haut (UltraMoon)",
    });
    expect(th(env, tid)).toMatchObject({ model: "rapide", settings: { effort: "haut" } });
    expect(items(env, tid).findLast((i) => i.kind === "user")).toMatchObject({
      text: expect.stringContaining("Avec le modèle rapide"),
    });
    await soon(() => th(env, tid).status).toBe("waiting");
    await cancelAndWait(env.hub, tid);
  }, 90_000);

  it("puts a thread still in line on the model asked, which it starts on", async () => {
    const env = await coordinated();
    await act(env, { type: "coordinator.setParallel", parallel: 1 });
    await arm(env);
    const first = (await open(env, "un", { brief: "Fais un" })).result!.opened.id;
    const second = (await open(env, "deux", { brief: "Fais deux" })).result!;
    expect(second.in_line).toBeTruthy();
    const sId = second.opened.id;
    const q = await env.call<{ queued_for?: string; now_on?: string }>("message_thread", {
      thread_id: sId,
      model: "precis",
      effort: "max",
      text: "Et pense aux tests",
    });
    expect(q.result).toMatchObject({
      queued_for: expect.any(String),
      now_on: "Démo précis · Max (UltraMoon)",
    });
    expect(th(env, sId)).toMatchObject({ model: "precis", settings: { effort: "max" } });
    expect(th(env, sId).held).toContain("Et pense aux tests");
    await soon(() => th(env, first).status).toBe("waiting");
    await cancelAndWait(env.hub, first);
    await soon(() => th(env, sId).held).toBeUndefined();
    await soon(() => env.store.getSessionId(sId)).not.toBeNull();
    expect(th(env, sId)).toMatchObject({ model: "precis", settings: { effort: "max" } });
    await soon(() => th(env, sId).status).toBe("waiting");
    await cancelAndWait(env.hub, sId);
  }, 90_000);

  it("routes by project default, general route, and role model, and notes work kind on the thread", async () => {
    const env = await coordinated();
    expect(THREAD_KINDS).toEqual(WORK_KINDS);
    await setRoute(env, "bug", { agentId: "demo", model: "rapide" });
    expect(env.hub.snapshot().coordinator.routes).toEqual({
      bug: { agentId: "demo", model: "rapide" },
    });
    await setRoute(env, "default", {
      agentId: "demo",
      model: "precis",
      settings: { effort: "max" },
      projectId: env.projectId,
    });
    await setRoute(env, "tests", { agentId: "demo", model: "rapide", projectId: env.otherId });
    await setRoute(env, "relecture", { agentId: "demo", model: "rapide" });
    await act(env, {
      type: "coordinator.setRole",
      role: "reviewer",
      slot: "main",
      agentId: "demo-2",
      model: "precis",
    });
    expect(env.hub.coordinators.coordinatorSettings().routes.relecture).toBeUndefined();
    await arm(env);

    const bug = (await open(env, "b", { kind: "bug" })).result!.opened;
    expect(th(env, bug.id)).toMatchObject({ model: "precis", settings: { effort: "max" } });
    expect(bug).toMatchObject({ agent_name: "Démo précis" });
    expect(th(env, await openId(env, "t", { kind: "tests" }))).toMatchObject({
      agentId: "demo",
      model: "precis",
    });
    await setRoute(env, "default", { projectId: env.projectId });
    expect(th(env, await openId(env, "r", { kind: "relecture" }))).toMatchObject({
      agentId: "demo-2",
      model: "precis",
      work: "relecture",
    });
    expect(th(env, await openId(env, "w", { kind: "redaction" }))).toMatchObject({
      work: "redaction",
    });
  }, 40_000);

  it("never hands a thread to an orchestrator, even one asked by name or last run", async () => {
    const env = await coordinated();
    const logged = spyLog();
    await arm(env);
    env.store.setAgentModels("demo-2", {
      current: "orch-x",
      models: [
        { id: "orch-x", name: "Orchestrator (Démo précis)" },
        { id: "rapide", name: "Démo rapide" },
        { id: "precis", name: "Démo précis" },
      ],
    });
    const named = (await open(env, "n", { agent: "demo-2", model: "Orchestrator (Démo précis)" }))
      .result!.opened;
    expect(th(env, named.id)).toMatchObject({ model: "precis" });
    expect(named.agent_name).toBe("Démo précis");
    expect(logged.join("\n")).toContain(
      `[coordinateur] fil ${named.id} ouvert par le coordinateur ${env.coordinatorId} (demo · `,
    );
    expect(logged.join("\n")).toContain(
      "agent demo-2 (demandé par le coordinateur) · modèle precis (demandé par le coordinateur : « Orchestrator (Démo précis) » ; orchestrateur « orch-x » remplacé)",
    );
    expect((await open(env, "b", { agent: "demo-2" })).result!.opened.agent_name).toBe(
      "Démo précis",
    );
    await setRoute(env, "default", {
      agentId: "demo-2",
      model: "orch-x",
      settings: { effort: "max" },
    });
    expect(th(env, await openId(env, "r"))).toMatchObject({
      model: "precis",
      settings: { effort: "max" },
    });
  });

  it("never leaves a coordinator-opened thread on an orchestrator at session start, while keeping an explicit coordinator on it", async () => {
    const env = await coordinated();
    const { hub, store } = env;
    const agy = addMockAgent(hub, "Mock Agy", {
      models: [
        { value: "agy-neon-m7", name: "Orchestrator (Neon)" },
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
      ],
      reply: "model",
    });
    const coldAgyId = hub.addCustomAgent({
      name: "Mock Agy Cold",
      command: process.execPath,
      args: [agy.script],
    });

    const agyCoordId = hub.openCoordinator(env.otherId, agy.id, "agy-neon-m7");
    await send(env, agyCoordId, "Bonjour");
    await hub.whenIdle(agyCoordId);
    expect(th(env, agyCoordId)).toMatchObject({ model: "agy-neon-m7" });
    expect(firstAgentText(store, agyCoordId)).toBe("ran:agy-neon-m7");

    const logged = spyLog();
    await setRoute(env, "relecture", { agentId: agy.id, model: "gemini-3-retired" });
    expect(store.getAgentModels(coldAgyId)).toBeUndefined();
    await setRoute(env, "tests", { agentId: coldAgyId, model: "agy-neon-m7" });
    await arm(env);

    for (const [key, kind, agentId, reason] of [
      [
        "stale-route",
        "relecture",
        agy.id,
        "voulu gemini-3-retired (absent de ses modèles, remplacé par gemini-4-neon)",
      ],
      [
        "cold-orch",
        "tests",
        coldAgyId,
        "voulu agy-neon-m7 (orchestrateur remplacé par gemini-4-neon)",
      ],
    ] as const) {
      const id = await openId(env, key, { brief: "Go", kind });
      await hub.whenIdle(id);
      expect(th(env, id)).toMatchObject({ model: "gemini-4-neon" });
      expect(firstAgentText(store, id)).toBe("ran:gemini-4-neon");
      expect(logged.join("\n")).toContain(
        `[coordinateur] fil ${id} démarré · ${agentId} était sur agy-neon-m7 · ${reason} · tourne sur gemini-4-neon`,
      );
    }
  });

  it("restarts its agent from the project's settings, its conversation kept", async () => {
    const env = await coordinated();
    const screen = new TestClient();
    env.hub.connect(screen);
    await env.say("/fils");
    expect(env.hub.liveAgents).toBe(1);
    await env.hold();
    await act(
      env,
      { type: "coordinator.restart", requestId: "r", projectId: env.projectId },
      screen,
    );
    expect(screen.messages).toContainEqual({ type: "done", requestId: "r" });
    expect(th(env, env.coordinatorId).status).not.toBe("running");
    expect(env.hub.liveAgents).toBe(0);
    expect(await env.say("/fils")).toBe("Ce projet a 0 fil.");
    await expect(
      act(env, { type: "coordinator.restart", requestId: "s", projectId: env.otherId }),
    ).rejects.toThrow("pas encore de coordinateur");
  });

  it("opens a thread on the requested effort, round-trips list_agents labels, and refuses unknown models/efforts", async () => {
    const env = await coordinated();
    await arm(env);
    const { hub, store } = env;
    const op = (k: string, extra: Record<string, unknown>) => open(env, k, extra);
    const opId = (k: string, extra: Record<string, unknown>) => openId(env, k, extra);
    type ListedAgent = { id: string; models: { id: string; name: string; efforts?: string[] }[] };
    const agents = (await env.call<ListedAgent[]>("list_agents")).result!;
    const rapideEfforts = agents
      .find((a) => a.id === "demo")!
      .models.find((m) => m.id === "rapide")!.efforts!;
    expect(rapideEfforts).toEqual(["Bas", "Moyen", "Haut (UltraMoon)"]);

    const before = store.listThreads().length;
    const badEffort = await op("xhigh", { agent: "demo", model: "rapide", effort: "xhigh" });
    expect(badEffort.error).toContain("ne propose pas l'effort « xhigh »");
    expect(badEffort.error).toContain("Bas, Moyen, Haut (UltraMoon)");
    for (const [key, extra, expected] of [
      ["neon", { agent: "demo", model: "Neon" }, "ne propose pas le modèle « Neon »"],
      ["inconnu", { agent: "Inconnu", effort: "high" }, "Agent inconnu"],
      ["d2-bogus", { agent: "demo-2", model: "Neon" }, "ne sont pas encore connus"],
      ["d2-display", { agent: "demo-2", model: "Démo précis" }, "ne sont pas encore connus"],
    ] as const)
      expect((await op(key, extra)).error).toContain(expected);
    expect(store.listThreads()).toHaveLength(before);

    const prev = process.env.MOONAGENTIC_DEMO_MODELS;
    process.env.MOONAGENTIC_DEMO_MODELS = "none";
    try {
      await hub.discover("demo-2");
    } finally {
      if (prev === undefined) delete process.env.MOONAGENTIC_DEMO_MODELS;
      else process.env.MOONAGENTIC_DEMO_MODELS = prev;
    }
    expect((await op("d2-none", { agent: "demo-2", model: "Neon" })).error).toContain(
      "ne propose pas de choix de modèle",
    );
    expect(store.listThreads()).toHaveLength(before);

    const labelId = await opId("ultramoon-label", {
      agent: "demo",
      model: "rapide",
      effort: rapideEfforts.at(-1),
    });
    expect(th(env, labelId)).toMatchObject({
      agentId: "demo",
      model: "rapide",
      settings: { effort: "haut" },
    });

    const opened = (await op("revue", { agent: "demo", model: "Démo précis", effort: "high" }))
      .result!.opened;
    expect(th(env, opened.id)).toMatchObject({ model: "precis", settings: { effort: "haut" } });
    expect(opened.effort).toMatch(/^Haut/);
    await soon(() => store.getSessionId(opened.id)).not.toBeNull();
    expect(th(env, opened.id).settings).toMatchObject({ effort: "haut" });
    const listed = (await env.call<Shown[]>("list_threads")).result!;
    expect(listed.find((t) => t.id === opened.id)).toMatchObject({
      model: "precis",
      effort: "Haut",
      effort_applied: true,
    });

    const ultraId = await opId("ultra", { agent: "demo", model: "precis", effort: "UltraMoon" });
    expect(th(env, ultraId).settings).toEqual({ effort: "max" });

    await setRoute(env, "relecture", {
      agentId: "demo",
      model: "rapide",
      settings: { effort: "bas" },
    });
    const routedId = await opId("route", { kind: "relecture", agent: "demo", model: "rapide" });
    expect(th(env, routedId).settings).toEqual({ effort: "bas" });
  }, 90_000);

  it("probes unobserved per-model effort on demand and handles list_agents, accent-insensitive models, route defaults, and already_open effort notes", async () => {
    const env = await coordinated();
    const { hub, store } = env;
    const op = (k: string, extra: Record<string, unknown>) => open(env, k, extra);
    const opId = (k: string, extra: Record<string, unknown>) => openId(env, k, extra);
    const multiId = addMockAgent(hub, "Mock Multi", {
      models: [
        { value: "sonnet", name: "Sonnet", mode: true, efforts: ["low", "medium", "high"] },
        { value: "opus", name: "Opus", mode: true, efforts: ["low", "medium", "high", "max"] },
        { value: "haiku", name: "Haiku", mode: true },
        { value: "nano", name: "Nano" },
      ],
      effortOnModel: { opus: "high" },
      reply: "model-effort",
    }).id;
    const bareId = addMockAgent(hub, "Mock Bare", {}).id;
    await hub.discover(multiId);
    await hub.discover(bareId);
    await arm(env);

    type AgentModel = { id: string; efforts?: string | string[] };
    const listed = (await env.call<{ id: string; models: string | AgentModel[] }[]>("list_agents"))
      .result!;
    const multiModels = listed.find((a) => a.id === multiId)!.models as AgentModel[];
    expect(multiModels.find((m) => m.id === "sonnet")?.efforts).toEqual([
      "Low",
      "Medium",
      "High (UltraMoon)",
    ]);
    expect(multiModels.find((m) => m.id === "opus")?.efforts).toBe(
      "pas encore observés pour ce modèle (vérifiés par open_thread)",
    );
    expect(listed.find((a) => a.id === bareId)?.models).toEqual([]);
    expect(listed.find((a) => a.id === "demo-2")?.models).toBe(
      "pas encore connus : l'agent doit avoir démarré une fois",
    );

    const beforeCount = store.listThreads().length;
    for (const [key, agent, model, expected] of [
      ["bare-effort", bareId, undefined, "ne propose pas de niveau d'effort"],
      ["haiku-effort", multiId, "haiku", "Haiku ne propose pas de niveau d'effort"],
      ["nano-effort", multiId, "nano", "Nano ne propose pas de niveau d'effort"],
    ] as const)
      expect(
        (await op(key, { agent, ...(model ? { model } : {}), effort: "high" })).error,
      ).toContain(expected);

    const failProbeId = addMockAgent(hub, "Mock Fail Probe", {
      models: [
        { value: "sonnet", name: "Sonnet", efforts: ["low", "high"] },
        { value: "haiku", name: "Haiku" },
      ],
      failSet: "model unavailable",
    }).id;
    await hub.discover(failProbeId);
    const probeFailed = await op("probe-failed-haiku", {
      agent: failProbeId,
      model: "haiku",
      effort: "high",
    });
    expect(probeFailed.error).toContain("n'a pas pu vérifier les niveaux d'effort");
    expect(probeFailed.error).toContain("model unavailable");
    expect(store.listThreads()).toHaveLength(beforeCount);

    const opusRes = await op("opus-ultra", { agent: multiId, model: "opus", effort: "UltraMoon" });
    expect(opusRes.error).toBeUndefined();
    const opusId = opusRes.result!.opened.id;
    expect(opusRes.result!.opened.effort).toBe("Max (UltraMoon)");
    await hub.whenIdle(opusId);
    expect(firstAgentText(store, opusId)).toBe("ran:opus:max");

    const sameRetry = (await op("opus-ultra", { effort: "max" })).result!;
    expect(sameRetry.already_open).toBe(true);
    expect(sameRetry.note).toBeUndefined();
    const diffRetry = (await op("opus-ultra", { effort: "low" })).result!;
    expect(diffRetry.already_open).toBe(true);
    expect(diffRetry.note).toContain("Max (UltraMoon)");
    expect(diffRetry.note).toContain("« low »");

    const noAccentId = await opId("accent-free", {
      agent: "demo",
      model: "Demo precis",
      effort: "max",
    });
    expect(th(env, noAccentId)).toMatchObject({ model: "precis", settings: { effort: "max" } });

    await setRoute(env, "relecture", { agentId: multiId, settings: { effort: "low" } });
    const defaultNamedId = await opId("route-default-named", {
      kind: "relecture",
      agent: multiId,
      model: "sonnet",
    });
    expect(th(env, defaultNamedId).settings).toMatchObject({ effort: "low" });
    const otherModelId = await opId("route-other-model", {
      kind: "relecture",
      agent: multiId,
      model: "opus",
    });
    await hub.whenIdle(otherModelId);
    expect(firstAgentText(store, otherModelId)).toBe("ran:opus:high");

    await hub.setModel(otherModelId, "nano");
    expect([th(env, otherModelId).settings, th(env, otherModelId).settingsApplied]).toEqual([
      undefined,
      undefined,
    ]);
  }, 90_000);

  it("tracks effort_applied accurately across start, offline setSetting, config-less session/load, and resolve_thread", async () => {
    const env = await coordinated();
    const { hub, store } = env;
    const agentId = addMockAgent(hub, "Mock Applied", {
      efforts: ["low", "medium", "high"],
      loadEmpty: true,
      sessionId: "s-applied",
      reply: "ok",
    }).id;
    await hub.discover(agentId);
    await arm(env);
    const shownOf = async (id: string) =>
      (await env.call<Shown[]>("list_threads")).result!.find((t) => t.id === id)!;

    const opened = (
      await open(env, "applied-track", { brief: "EXIT_AFTER", agent: agentId, effort: "high" })
    ).result!.opened;
    const tid = opened.id;
    expect(opened.effort_applied).toBe(false);
    await hub.whenIdle(tid);
    expect(await shownOf(tid)).toMatchObject({ effort: "High (UltraMoon)", effort_applied: true });

    await soon(() => hub.liveAgents).toBe(1);
    expect(store.getSessionId(tid)).toBe("s-applied");

    await hub.setSetting(tid, "effort", "low");
    expect(await shownOf(tid)).toMatchObject({ effort: "Low", effort_applied: false });

    await send(env, tid, "resume");
    await hub.whenIdle(tid);
    expect(await shownOf(tid)).toMatchObject({ effort: "Low", effort_applied: false });

    await send(env, tid, "CONFIRM_CONFIG");
    await hub.whenIdle(tid);
    expect(await shownOf(tid)).toMatchObject({ effort: "Low", effort_applied: true });

    await env.call("resolve_thread", { thread_id: tid });
    expect(store.getSessionId(tid)).toBeNull();
    expect(await shownOf(tid)).toMatchObject({
      state: "résolu",
      effort: "Low",
      effort_applied: true,
    });
  }, 90_000);

  it("archives its conversation, readable on its own, and goes on with an empty one", async () => {
    const env = await coordinated();
    const { hub, store, projectId, otherId, coordinatorId } = env;
    await env.say("/ouvre Export Safari");
    const opened = openedBy(store, coordinatorId);
    const kept = items(env, coordinatorId).length;
    const before = th(env, coordinatorId);
    await env.hold();
    const live = hub.liveAgents;
    const screen = new TestClient();
    hub.connect(screen);
    await archive(env, "a", projectId, screen);
    expect(screen.messages).toContainEqual({ type: "done", requestId: "a" });
    expect(hub.liveAgents).toBe(live - 1);

    const old = th(env, coordinatorId);
    expect(old).toMatchObject({ archived: true, status: "idle" });
    expect(old.kind).toBeUndefined();
    expect(store.getSessionId(coordinatorId)).toBeNull();
    expect(items(env, coordinatorId).length).toBeGreaterThanOrEqual(kept);

    const [next] = activeCoords(store, projectId);
    expect(next!.id).not.toBe(coordinatorId);
    expect(next).toMatchObject({
      agentId: before.agentId,
      permissionMode: before.permissionMode,
      settings: before.settings,
      status: "idle",
    });
    expect(next!.archived).toBeUndefined();
    expect(items(env, next!.id)).toEqual([]);
    expect(hub.openCoordinator(projectId, "demo")).toBe(next!.id);
    expect(th(env, opened.id).openedBy).toBe(next!.id);

    const told = screen.messages.flatMap((m) => (m.type === "thread" ? [m.thread] : []));
    expect(told.findIndex((t) => t.id === next!.id)).toBeLessThan(
      told.findIndex((t) => t.id === coordinatorId && !t.kind),
    );
    await send(env, next!.id, "/fils");
    await hub.whenIdle(next!.id);
    expect(th(env, next!.id).summary).toBe("Ce projet a 2 fils.");

    await act(env, { type: "thread.setArchived", threadId: coordinatorId, archived: false });
    expect(th(env, coordinatorId).archived).toBeFalsy();
    expect(activeCoords(store, projectId)).toHaveLength(1);
    await expect(archive(env, "b", otherId)).rejects.toThrow("pas encore de coordinateur");
  });

  it("downgrades an archived full-access coordinator to supervised and clears its grants", async () => {
    const env = await coordinated();
    const { hub, store, projectId, coordinatorId } = env;
    await env.say("/ouvre Export Safari");
    const opened = openedBy(store, coordinatorId);
    for (const threadId of [opened.id, coordinatorId])
      await act(env, { type: "thread.setPermissionMode", threadId, permissionMode: "full" });
    const grants = (hub as unknown as { threadGrants: Map<string, Set<string>> }).threadGrants;
    grants.set(coordinatorId, new Set(["edit"]));

    await archive(env, "a");
    expect(th(env, coordinatorId).permissionMode).toBe("supervised");
    expect(grants.has(coordinatorId)).toBe(false);
    expect(activeCoords(store, projectId)[0]!.permissionMode).toBe("full");
    expect(th(env, opened.id).permissionMode).toBe("full");

    await act(env, { type: "thread.setArchived", threadId: coordinatorId, archived: false });
    await send(env, coordinatorId, "Regarde");
    await soon(() => th(env, coordinatorId).status).toBe("waiting");
    await cancelAndWait(hub, coordinatorId);
  });

  it("refuses to archive while storage is down or items are buffered, preserving every item", async () => {
    const env = await coordinated({ storageRetryMs: 120 });
    const { store, seen, coordinatorId } = env;
    const notices = () => seen.flatMap((m) => (m.type === "storage" ? [m.error] : []));
    const write = store.putItem.bind(store);
    let full = true;
    store.putItem = (tid, item) => {
      if (full && tid === coordinatorId && item.kind === "agent") throw diskFullError();
      return write(tid, item);
    };
    await send(env, coordinatorId, "/fils");
    await env.hub.whenIdle(coordinatorId);
    expect(notices()).toContain("Disque plein : plus rien n'est enregistré");
    expect(items(env, coordinatorId).filter((i) => i.kind === "agent")).toEqual([]);

    full = false;
    await expect(archive(env, "a1")).rejects.toThrow("Disque plein : rien n'a été enregistré.");
    expect(th(env, coordinatorId).kind).toBe("coordinator");
    expect(th(env, coordinatorId).archived).toBeFalsy();

    await soon(() => notices().at(-1)).toBeNull();
    await archive(env, "a2");
    expect(
      items(env, coordinatorId)
        .flatMap((i) => (i.kind === "agent" ? [i.text] : []))
        .join(""),
    ).toContain("Ce projet a 0 fil.");
  });

  it("serializes concurrent archives, preserves queued sendAfterStop, and rejects on lock", async () => {
    const e1 = await coordinated();
    await e1.hold();
    const res = await Promise.allSettled([archive(e1, "a1"), archive(e1, "a2")]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const bad = res.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(bad).toHaveLength(1);
    expect((bad[0]!.reason as Error).message).toBe("Attends que le coordinateur soit archivé.");
    expect(th(e1, e1.coordinatorId).archived).toBe(true);
    expect(activeCoords(e1.store, e1.projectId)).toHaveLength(1);

    const e2 = await coordinated();
    await e2.hold();
    await act(e2, {
      type: "thread.queue",
      requestId: "q1",
      threadId: e2.coordinatorId,
      text: "Message en file",
    });
    await act(e2, { type: "thread.queueSend", requestId: "q2", threadId: e2.coordinatorId });
    await archive(e2, "a");
    const [next] = activeCoords(e2.store, e2.projectId);
    expect(next!.id).not.toBe(e2.coordinatorId);
    expect(th(e2, e2.coordinatorId).archived).toBe(true);
    expect(
      e2.store
        .listItems(e2.coordinatorId)
        .some((i) => i.kind === "user" && i.text === "Message en file"),
    ).toBe(false);
    expect(th(e2, next!.id).queue ?? []).toEqual([]);
    expect(
      e2.store.listItems(next!.id).some((i) => i.kind === "user" && i.text === "Message en file"),
    ).toBe(true);
    await e2.hub.cancel(next!.id);

    const e3 = await coordinated();
    e3.hub.locks.setPin("123456");
    await e3.hold();
    const archiving = archive(e3, "a");
    await act(e3, { type: "lock.project", requestId: "l", projectId: e3.projectId });
    await expect(archiving).rejects.toThrow("verrouillé");
    expect(th(e3, e3.coordinatorId).kind).toBe("coordinator");
    expect(th(e3, e3.coordinatorId).archived).toBeFalsy();
    expect(activeCoords(e3.store, e3.projectId)).toHaveLength(1);
  });

  it("waits for an in-flight archive during hub.close without hitting a closed database", async () => {
    const root = cleanup.dir("moonagentic-coord-close-");
    initGitRepo(path.join(root, "a"));
    const store = new Store(":memory:");
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(root, "worktrees"),
      prWatchMs: 0,
    });
    const projectId = hub.createProject("a", path.join(root, "a"));
    const coordinatorId = hub.openCoordinator(projectId, "demo");
    const client: Client = { send: () => undefined };
    await hub.handle(client, { type: "thread.send", threadId: coordinatorId, text: "Regarde" });
    await soon(() => store.getThread(coordinatorId)!.status).toBe("waiting");

    const escaped: string[] = [];
    const onUnhandled = (e: unknown) => escaped.push(e instanceof Error ? e.message : String(e));
    process.on("unhandledRejection", onUnhandled);
    try {
      const archiving = hub
        .handle(client, { type: "coordinator.archive", requestId: "a", projectId })
        .then(
          () => undefined,
          (e: unknown) => (e instanceof Error ? e.message : String(e)),
        );
      await hub.close();
      store.close();
      const failure = await archiving;
      if (failure !== undefined) {
        expect(failure).not.toContain("database is not open");
        expect(failure).toContain("arrête");
      }
      await new Promise((r) => setTimeout(r, 50));
      expect(escaped).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("archives a coordinator on a fallback model: the fallback goes on, the old error goes", async () => {
    const env = await coordinated();
    const relief = {
      state: "relief" as const,
      from: { agentId: "demo", model: "precis" },
      to: { agentId: "demo", model: "rapide" },
      since: Date.now(),
    };
    env.store.updateThread(env.coordinatorId, { quota: relief, error: "Quota épuisé." });
    env.store.putItem(env.coordinatorId, {
      id: "green:1",
      kind: "agent",
      text: "PR vertes : [A](fil:abc) : sa PR https://x/pr/1 attend.",
      at: Date.now(),
    });
    await archive(env, "a");
    expect(activeCoords(env.store, env.projectId)[0]!.quota).toEqual(relief);
    const old = th(env, env.coordinatorId);
    expect([old.quota, old.error]).toEqual([undefined, undefined]);
    expect(env.store.greenNotes(env.projectId).join("")).toContain("fil:abc");
  });

  it("ignores any legacy user MCP server named moonagentic on coordinator threads", async () => {
    const { store, say } = await coordinated();
    store.setSetting("mcpServers", [
      {
        id: "legacy-collision",
        name: "MoonAgentic",
        enabled: true,
        transport: { type: "stdio", command: "false", args: [], env: [] },
      },
    ]);
    expect(await say("/fils")).toBe("Ce projet a 0 fil.");
  });

  it("does not have the coordinator say again what the opened thread's row shows", async () => {
    const env = await coordinated();
    await arm(env);
    const { result } = await open(env, "doublon", { brief: "Fais doublon" });
    expect(result!.shown).toMatch(/ne la répète pas/);
    const prompt = coordinatorPrompt("p");
    expect(prompt).not.toContain("J'ai confié la retouche");
    expect(prompt).toContain("Ne les redis pas");
  });

  it("keeps the threads past what it may run at once in line, and starts them as places free", async () => {
    const env = await coordinated();
    await act(env, { type: "coordinator.setParallel", parallel: 1 });
    await arm(env);
    const openKey = async (key: string) => (await open(env, key, { brief: `Fais ${key}` })).result!;
    const first = await openKey("un");
    expect(first.in_line).toBeUndefined();
    const second = await openKey("deux");
    const sId = second.opened.id;
    expect(second.in_line).toBeTruthy();
    expect(second.opened.state).toBe("en file");
    expect(th(env, sId).held).toContain("Fais deux");
    expect(items(env, sId)).toHaveLength(0);
    expect(threadGroup(th(env, sId))).toBe("running");

    const q = await env.call<{ queued_for?: string }>("message_thread", {
      thread_id: sId,
      text: "Et pense aux tests",
    });
    expect(q.result!.queued_for).toBeTruthy();
    expect(items(env, sId)).toHaveLength(0);
    expect(th(env, sId).held).toContain("Et pense aux tests");

    const third = await openKey("trois");
    expect(third.in_line).toBeTruthy();
    await act(env, { type: "coordinator.setParallel", parallel: 2 });
    await soon(() => th(env, sId).held).toBeUndefined();
    expect(items(env, sId)[0]).toMatchObject({
      kind: "user",
      text: expect.stringContaining("Et pense aux tests"),
    });
    expect(th(env, third.opened.id).held).toBeTruthy();

    await soon(() => th(env, first.opened.id).status).toBe("waiting");
    await cancelAndWait(env.hub, first.opened.id);
    await soon(() => th(env, third.opened.id).held).toBeUndefined();
    for (const id of [sId, third.opened.id]) {
      await soon(() => th(env, id).status).toBe("waiting");
      await cancelAndWait(env.hub, id);
    }
    expect(items(env, sId).filter((i) => i.kind === "user")).toHaveLength(1);
  }, 90_000);
});

describe("a project", () => {
  it("pins projects and tracks unread thread state across open/leave/markRead", async () => {
    const env = await coordinated();
    const { hub, projectId, otherId } = env;
    hub.connect(env.client);
    const pinned = () =>
      hub
        .snapshot()
        .projects.filter((p) => p.pinned)
        .map((p) => p.id);
    await act(env, { type: "project.setPinned", projectId: otherId, pinned: true });
    expect(pinned()).toEqual([otherId]);
    await act(env, { type: "project.setPinned", projectId, pinned: true });
    await act(env, { type: "project.setPinned", projectId: otherId, pinned: false });
    expect(pinned()).toEqual([projectId]);

    const away = mkThread(env, "Dis bonjour");
    await hub.whenIdle(away);
    expect(th(env, away).unread).toBe(true);
    await act(env, { type: "thread.open", threadId: away });
    expect(th(env, away).unread).toBeFalsy();
    await send(env, away, "Encore");
    await hub.whenIdle(away);
    expect(th(env, away).unread).toBeFalsy();
    await act(env, { type: "thread.leave", threadId: away });
    await send(env, away, "Et encore");
    await hub.whenIdle(away);
    expect(th(env, away).unread).toBe(true);

    const other = mkThread(env, "Dis au revoir");
    await hub.whenIdle(other);
    await act(env, { type: "project.markRead", projectId });
    expect(env.store.listThreads().some((t) => t.unread)).toBe(false);
    await act(env, { type: "thread.setUnread", threadId: other, unread: true });
    expect(th(env, other).unread).toBe(true);
  });

  it("tells in its conversation what a thread it opened has finished, in the thread's own words", async () => {
    const env = await coordinated();
    const { hub, store, coordinatorId } = env;
    await env.say("/ouvre Export Safari");
    const opened = openedBy(store, coordinatorId);
    const results = () => items(env, coordinatorId).filter((i) => i.kind === "result");
    await soon(() => th(env, opened.id).status).toBe("waiting");
    expect(results()).toHaveLength(0);
    const asked = items(env, opened.id).findLast((i) => i.kind === "permission")!;
    hub.respondToPermission(opened.id, asked.id, "allow");
    await soon(() => results().length).toBe(1);
    const told = results()[0] as Extract<Item, { kind: "result" }>;
    expect(told).toMatchObject({ threadId: opened.id, title: "Export Safari" });
    const last = items(env, opened.id).findLast((i) => i.kind === "agent") as Extract<
      Item,
      { kind: "agent" }
    >;
    expect(last.text.replace(/\s+/g, " ")).toContain(told.summary.replace(/…$/, "").slice(0, 40));
    if (told.report !== undefined) expect(told.report).toBe(last.text.trim());
    expect(told.files).toEqual((await hub.review(opened.id)).files.map((f) => f.path));

    await soon(() => wakesOf(store, coordinatorId).length).toBe(1);
    const wake = wakesOf(store, coordinatorId)[0] as Extract<Item, { kind: "user" }>;
    expect(wake.text).toContain("pas de l'utilisateur");
    expect(wake.text).toContain(`[Export Safari](fil:${opened.id}) a fini son tour.`);
    expect(wake.text).toContain("> C'est fait, la réponse vaut 42.");
    await hub.whenIdle(coordinatorId);
    expect(th(env, coordinatorId).summary).toBe("Bien reçu : 1 nouvelle.");

    await hub.whenIdle(opened.id);
    hub.send(opened.id, "Dis bonjour");
    await soon(() => th(env, opened.id).status).not.toBe("running");
    await cancelAndWait(hub, opened.id);
    await new Promise((r) => setTimeout(r, 150));
    expect(results()).toHaveLength(1);
    expect(wakesOf(store, coordinatorId)).toHaveLength(1);
  }, 90_000);

  it("keeps what its threads did while it is busy, and tells it once its turn is over", async () => {
    const env = await coordinated();
    const { hub, store, coordinatorId } = env;
    await env.say("/ouvre Export Safari");
    const opened = openedBy(store, coordinatorId);
    await soon(() => th(env, opened.id).status).toBe("waiting");
    await env.hold();
    const own = items(env, coordinatorId).findLast((i) => i.kind === "permission")!;
    const asked = items(env, opened.id).findLast((i) => i.kind === "permission")!;
    hub.respondToPermission(opened.id, asked.id, "allow");
    await soon(() => items(env, coordinatorId).some((i) => i.kind === "result")).toBe(true);
    await new Promise((r) => setTimeout(r, 150));
    expect(wakesOf(store, coordinatorId)).toHaveLength(0);
    hub.respondToPermission(coordinatorId, own.id, "reject");
    await soon(() => wakesOf(store, coordinatorId).length).toBe(1);
    await hub.whenIdle(coordinatorId);
    expect(th(env, coordinatorId).summary).toBe("Bien reçu : 1 nouvelle.");
  }, 90_000);

  const openSilent = async (brief: string) => {
    const env = await coordinated();
    env.agents.setCustom([
      { id: "muet", name: "Muet", command: process.execPath, args: [SILENT_AGENT] },
    ]);
    await arm(env);
    const { opened } = (await env.hub.coordinatorCall(env.tokens[0]!, "open_thread", {
      task_key: "muet",
      title: "Lecture",
      brief,
      agent: "muet",
    })) as { opened: { id: string } };
    await soon(() => th(env, opened.id).status).toBe("idle");
    await env.hub.whenIdle(opened.id);
    return { env, openedId: opened.id };
  };

  it("hears of a thread whose turn ended on a tool, without a word after it", async () => {
    const { env, openedId } = await openSilent("Lis le README.");
    expect(items(env, openedId).map((i) => i.kind)).toEqual(["user", "tool"]);
    await soon(() => items(env, env.coordinatorId).find((i) => i.kind === "result")?.summary).toBe(
      "Tour fini sans réponse écrite.",
    );
    await env.release();
    await env.say("/fils");
    await soon(() => wakesOf(env.store, env.coordinatorId).length > 0).toBe(true);
  }, 90_000);

  it.each([
    [
      "announced its work before the tool",
      "[annonce] Lis le README.",
      "Tour fini sans réponse écrite.",
    ],
    [
      "concluded after the tool, then kept its plan",
      "[conclus] Lis le README.",
      "README lu : rien à changer.",
    ],
  ])(
    "hears of a thread that %s with what it said after its last tool",
    async (_n, brief, summary) => {
      const { env, openedId } = await openSilent(brief);
      expect(items(env, openedId).map((i) => i.kind)).toContain("agent");
      await soon(
        () => items(env, env.coordinatorId).find((i) => i.kind === "result")?.summary,
      ).toBe(summary);
    },
    90_000,
  );

  it("hears of a thread that stopped on an error, with the error", async () => {
    const env = await coordinated();
    await env.say("/ouvre Plante = /plante");
    const opened = openedBy(env.store, env.coordinatorId);
    await soon(() => th(env, opened.id).status).toBe("error");
    await soon(
      () => items(env, env.coordinatorId).find((i) => i.kind === "result" && i.failed)?.id,
    ).toBeTruthy();
    const wake = () => {
      const item = wakesOf(env.store, env.coordinatorId)[0];
      return item?.kind === "user" ? item.text : "";
    };
    await soon(wake).toContain(`[Plante](fil:${opened.id}) s'est arrêté sur une erreur :`);
    expect(wake()).toContain("Le fil a planté exprès");
    await env.hub.whenIdle(env.coordinatorId);
    expect(th(env, env.coordinatorId).summary).toBe("Bien reçu : 1 nouvelle.");
  }, 90_000);

  it("answers itself a question a thread holds its turn on, once it has waited a while", async () => {
    const env = await coordinated({ waitNoticeMs: 100 });
    await env.say("/ouvre Choix = /choix");
    const opened = openedBy(env.store, env.coordinatorId);
    await soon(() => wakesOf(env.store, env.coordinatorId).length).toBe(1);
    const wake = wakesOf(env.store, env.coordinatorId)[0] as Extract<Item, { kind: "user" }>;
    expect(wake.text).toContain(
      `[Choix](fil:${opened.id}) attend, son tour retenu, une réponse à sa question : « Quelle file de messages ? »`,
    );
    const answered = () =>
      items(env, opened.id).some(
        (i) =>
          i.kind === "user" && i.from === "coordinator" && i.text === "Prends la file en mémoire.",
      );
    await soon(answered).toBe(true);
    await env.hub.whenIdle(env.coordinatorId);
    expect(th(env, env.coordinatorId).summary).toBe("J'ai répondu à sa question à sa place.");
    await soon(() => th(env, opened.id).status).toBe("waiting");
    await new Promise((r) => setTimeout(r, 250));
    expect(wakesOf(env.store, env.coordinatorId)).toHaveLength(1);
  }, 90_000);

  it("opens its next threads with the agent and model the user last gave one by hand", async () => {
    const env = await coordinated();
    const { hub, store, coordinatorId } = env;
    await env.say("/ouvre Export Safari");
    const first = openedBy(store, coordinatorId);
    await soon(() => th(env, first.id).status).toBe("waiting");
    await cancelAndWait(hub, first.id);
    const back = th(env, first.id).model ?? "";
    const other = hub
      .snapshot()
      .agents.find((a) => a.id === "demo")!
      .models!.find((m) => m.id !== th(env, first.id).model)!;
    await act(env, { type: "thread.setModel", threadId: first.id, model: other.id });
    expect(hub.snapshot().coordinator.routes.default).toEqual({ agentId: "demo", model: other.id });

    await env.say("/ouvre Import CSV");
    const second = store
      .listThreads()
      .find((t) => t.openedBy === coordinatorId && t.id !== first.id)!;
    expect(second.model).toBe(other.id);
    const own = mkThread(env, "Dis bonjour", { projectId: second.projectId });
    await hub.whenIdle(own);
    await act(env, { type: "thread.setModel", threadId: own, model: back || other.id });
    expect(hub.snapshot().coordinator.routes.default?.model).toBe(other.id);
  }, 90_000);

  it("allows delegate_step on a non-isolated thread without a worktree (#367)", async () => {
    const env = await coordinated();
    const { hub, store, projectId } = env;
    // Keep parent turn open on a supervised permission so delegate_step runs while parent is active.
    const parentId = mkThread(env, "Corrige le fichier partagé", {
      projectId,
      isolated: false,
      permissionMode: "supervised",
    });
    await soon(() => th(env, parentId).status).toBe("waiting");
    expect(th(env, parentId).workspace).toBeUndefined();

    const [bridge] = hub.coordinators.coordinatorServer(th(env, parentId));
    const envVars = bridge?.transport.type === "stdio" ? bridge.transport.env : [];
    const parentToken = hub.coordinators.coordinatorExchange(
      envVars.find((e) => e.name === BRIDGE_BOOTSTRAP_ENV)!.value,
    );
    await hub.coordinatorCall(parentToken, "delegate_step", {
      agent: "demo",
      task: "Vérifie le dossier partagé.",
    });
    const helper = store.listThreads().find((t) => t.parentId === parentId)!;
    expect(helper).toBeTruthy();
    expect(helper.worksIn).toBeUndefined();
    // Helper inherits parent's permissionMode; switch parent to full so both finish cleanly.
    hub.setPermissionMode(parentId, "full");
    await soon(() => th(env, helper.id).archived).toBe(true);
    await hub.whenIdle(parentId);
    expect(th(env, helper.id).status).toBe("idle");
    expect(
      items(env, parentId).some(
        (i) => i.kind === "user" && i.from === "threads" && i.text.includes("Son rapport"),
      ),
    ).toBe(true);
  }, 90_000);
});

describe("one-place priority", () => {
  it.each(["normal", "cancel", "together", "archived", "unavailable"])(
    "keeps FIFO and the cap after %s",
    async (outcome) => {
      const env = await coordinated();
      await act(env, { type: "coordinator.setParallel", parallel: 2 });
      await arm(env);
      const x = await openId(env, "occupé 1"),
        y = await openId(env, "occupé 2");
      await env.release();
      await env.hold();
      const a = await openId(env, "A"),
        b = await openId(env, "B"),
        c = await openId(env, "C");
      const held = [a, b, c];
      const order = () => env.hub.coordinators.missionOrder(env.coordinatorId);
      const change = async (next: string | null, expected = order().revision) => {
        await act(env, {
          type: "thread.missionOrder",
          threadId: env.coordinatorId,
          requestId: "choose",
          change: { next, expected },
        });
      };
      expect(order()).toMatchObject({ order: held, limit: 2, active: 2 });
      const old = order().revision;
      await change(c);
      expect(order().order).toEqual([c, a, b]);
      await expect(change(a, old)).rejects.toThrow("changé");
      await expect(change(x)).rejects.toThrow("absente");
      // Reconnecting clients must read the one host choice, not replay a local action.
      const second = new TestClient();
      await act(
        env,
        { type: "thread.missionOrder", threadId: env.coordinatorId, requestId: "connect" },
        second,
      );
      expect(second.messages.at(-1)).toMatchObject({
        type: "missionOrder",
        order: { next: c, order: [c, a, b] },
      });
      if (outcome === "cancel") {
        await change(null);
        expect(order().order).toEqual(held);
      }
      if (outcome === "archived") {
        await env.hub.setArchived(c, true);
        expect(order().order).toEqual([a, b]);
        expect(order().note).toMatch(/archivée/);
      }
      if (outcome === "unavailable") {
        const spy = vi.spyOn(env.hub.coordinators, "sendFromCoordinator");
        spy.mockImplementationOnce(() => {
          throw new Error("Indisponible");
        });
      }
      await soon(() => th(env, x).status).toBe("waiting");
      await soon(() => th(env, y).status).toBe("waiting");
      if (outcome === "together") {
        await Promise.all([cancelAndWait(env.hub, x), cancelAndWait(env.hub, y)]);
        await soon(() => order().order).toEqual([b]);
        expect(order().active).toBe(2);
        expect(items(env, b)).toHaveLength(0);
        await cancelAndWait(env.hub, c);
      } else {
        await cancelAndWait(env.hub, x);
        const first = outcome === "normal" ? c : a;
        await soon(() => th(env, first).held).toBeUndefined();
        if (outcome === "unavailable") expect(order().note).toMatch(/indisponible/);
        expect(order().order).toEqual(
          held.filter((id) => id !== first && !(id === c && outcome === "archived")),
        );
        expect(order().next).toBeUndefined();
        expect(order().active).toBe(2);
        await cancelAndWait(env.hub, y);
        await soon(() => order().active).toBe(2);
        await cancelAndWait(env.hub, first);
      }
      await soon(() => order().order).toEqual([]);
      expect(order().active).toBeLessThanOrEqual(2);
      for (const id of held)
        expect(items(env, id).filter((i) => i.kind === "user")).toHaveLength(
          id === c && outcome === "archived" ? 0 : 1,
        );
    },
    60_000,
  );
});

describe("queue preview against actual turns", () => {
  const sources = [undefined, "bot", "hermes"] as const;
  const paths = ["wait", "switch", "interrupt", "delegate"] as const;
  it.each(paths.flatMap((mode) => sources.map((from) => ({ mode, from }))))(
    "dispatches the announced groups for $mode and $from",
    async ({ mode, from }) => {
      const env = await coordinated();
      const { hub, store, coordinatorId } = env;
      let id: string;
      let helper: string | undefined;
      if (mode === "delegate") {
        await env.say("/ouvre Lot 1 = Dis bonjour");
        id = openedBy(store, coordinatorId).id;
        await soon(() => th(env, id).status).toBe("waiting");
        const [bridge] = hub.coordinators.coordinatorServer(th(env, id));
        const vars = bridge?.transport.type === "stdio" ? bridge.transport.env : [];
        const token = hub.coordinators.coordinatorExchange(
          vars.find((v) => v.name === BRIDGE_BOOTSTRAP_ENV)!.value,
        );
        await hub.coordinatorCall(token, "delegate_step", { task: "Dis bonjour" });
        helper = th(env, id).helper!;
        await soon(() => th(env, helper!).status).toBe("waiting");
      } else {
        id = mkThread(env, "Prépare", { permissionMode: "supervised" });
        await soon(() => th(env, id).status).toBe("waiting");
      }
      hub.queueMessage(id, "Alpha", "coordinator");
      hub.queueMessage(id, "Bravo", from, from === "bot" ? "assistant" : undefined);
      hub.queueMessage(id, "Charlie", "coordinator");
      const read = () => th(env, id);
      const old = queueRevision(read());
      if (mode === "switch") {
        await cancelAndWait(hub, id);
        expect(() => hub.sendQueuedNow(id, undefined, old)).toThrow("a changé");
        const paused = queueRevision(read());
        await hub.switchAgent(id, "demo-2");
        expect(() => hub.sendQueuedNow(id, undefined, paused)).toThrow("a changé");
        expect(read().agentId).toBe("demo-2");
      }
      const row = read().queue![1]!;
      const position = from === "bot" ? 0 : 2;
      hub.editQueued(id, row.id, "Bravo corrigé", queueRevision(read()), position);
      const preview = read();
      const order = preview.queue!;
      const groups = queueTurns(order);
      expect(groups).toEqual(position === 0 ? [1, 2, 2] : [1, 1, 2]);
      const predicted = [1, 2].map((n) => {
        const batch = order.filter((_, index) => groups[index] === n);
        return { text: batch.map((r) => r.text).join("\n\n"), from: batch[0]!.from };
      });
      const offset = items(env, id).length;
      const actual = () =>
        items(env, id)
          .slice(offset)
          .filter((item) => item.kind === "user")
          .map(({ text, from }) => ({ text, from }));
      expect(actual()).toEqual([]);
      if (mode !== "wait") {
        hub.sendQueuedNow(id, order[0]!.id, queueRevision(preview));
        await soon(actual).toEqual(predicted.slice(0, 1));
        if (helper) expect(th(env, helper).archived).toBe(true);
      }
      hub.setPermissionMode(id, "full");
      await soon(actual).toEqual(predicted);
      await soon(() => read().status).toBe("idle");
      const answerIds = items(env, id)
        .slice(offset)
        .filter((item) => item.kind === "agent")
        .map((item) => item.agentId);
      expect(new Set(answerIds)).toEqual(new Set([preview.agentId]));
      expect(actual()).toEqual(predicted);
      expect(read().queue).toBeUndefined();
      expect(() => hub.sendQueuedNow(id)).toThrow("déjà parti");
    },
    60_000,
  );
});

describe("selective interruption", () => {
  it.each(Array.from({ length: process.env.MOON_INTERRUPT_SWEEP ? 20 : 1 }, (_, i) => i))(
    "holds a parent, its helper and another thread through lost confirmations %i",
    async (i) => {
      const env = await coordinated();
      const { hub, store, coordinatorId, projectId } = env;
      await env.say("/ouvre Lot 1 = Dis bonjour");
      const parent = openedBy(store, coordinatorId);
      await soon(() => th(env, parent.id).status).toBe("waiting");
      const [bridge] = hub.coordinators.coordinatorServer(th(env, parent.id));
      const vars = bridge?.transport.type === "stdio" ? bridge.transport.env : [];
      const token = hub.coordinators.coordinatorExchange(
        vars.find((v) => v.name === BRIDGE_BOOTSTRAP_ENV)!.value,
      );
      await hub.coordinatorCall(token, "delegate_step", { task: "Dis bonjour" });
      const helper = th(env, parent.id).helper!;
      await soon(() => th(env, helper).status).toBe("waiting");
      const other = mkThread(env, "Regarde", { permissionMode: "supervised" });
      await soon(() => th(env, other).status).toBe("waiting");
      hub.queueMessage(parent.id, "Mission reprise " + i);
      const get = async () => {
        const device = new TestClient("new");
        await act(
          env,
          { type: "project.controlActivity", projectId, requestId: "observe" },
          device,
        );
        const msg = device.messages.at(-1)!;
        if (msg.type !== "activityControl") throw new Error(msg.type);
        return msg.panel.rows;
      };
      const rows = await get();
      expect(rows.find((r) => r.threadId === helper)).toMatchObject({
        category: "helper",
        action: undefined,
      });
      const selected = rows
        .filter((r) => r.threadId === parent.id || r.threadId === other)
        .map(({ id, revision }) => ({ id, revision }));
      expect(selected).toHaveLength(2);
      const stop = {
        type: "project.controlActivity",
        projectId,
        requestId: "stop",
        action: { mode: "stop", confirm: true, rows: selected },
      } as const;
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const original = hub.cancelByUser.bind(hub);
      const spy = vi.spyOn(hub, "cancelByUser").mockImplementation(async (id, client) => {
        await blocked;
        await original(id, client);
      });
      try {
        // Drop the reply entirely. Observers reconnect to the actual Hub.
        await act(env, stop, { send: () => {} });
        const requested = await get();
        for (const id of [parent.id, helper, other])
          expect(requested.find((r) => r.threadId === id)?.state).toBe("requested");
        await expect(act(env, stop)).rejects.toThrow("changé");
      } finally {
        release();
      }
      await soon(() => th(env, parent.id).suspension?.state).toBe("confirmed");
      await soon(() => th(env, other).suspension?.state).toBe("confirmed");
      spy.mockRestore();
      const held = await get();
      for (const id of [parent.id, helper, other]) {
        expect(held.find((r) => r.threadId === id)?.state).toBe("confirmed");
        expect(["running", "waiting"]).not.toContain(th(env, id).status);
      }
      expect(th(env, helper).archived).toBe(true);
      expect(th(env, parent.id).queue?.length).toBe(1);
      await expect(act(env, { type: "thread.resume", threadId: parent.id })).rejects.toThrow(
        "suspendue",
      );
      const untouched = items(env, other);
      const resume = held
        .filter((r) => r.threadId === parent.id)
        .map(({ id, revision }) => ({ id, revision }));
      await act(env, {
        ...stop,
        requestId: "resume",
        action: { mode: "resume", confirm: true, rows: resume },
      });
      await soon(() => th(env, parent.id).status).toBe("waiting");
      expect(
        items(env, parent.id).filter(
          (it) => it.kind === "user" && it.text === "Mission reprise " + i,
        ),
      ).toHaveLength(1);
      expect(items(env, other)).toEqual(untouched);
      expect(th(env, other).suspension?.state).toBe("confirmed");
      await cancelAndWait(hub, parent.id);
    },
    60_000,
  );
});
