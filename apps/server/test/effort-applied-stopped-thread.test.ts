import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { ServerMessage } from "@moonagentic/protocol";
import { afterEach, expect, it, onTestFinished } from "vitest";
import { Agents } from "../src/agents.ts";
import { COORDINATOR_PATH } from "../src/coordinator-tools.ts";
import { createHttpServer } from "../src/http.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const APP_TOKEN = "jeton-de-l-app";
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

/**
 * A mock ACP agent that behaves as the bundled adapters do: it keeps each session's choices in
 * a file, answers every change with the whole refreshed list of options, and lists its options
 * again when a session is loaded. `cfg.json`, read at each request, can make `session/load`
 * leave `configOptions` out (`load: "none"`), or make a resumed session start again on the
 * agent's own choices instead of the session's (`restore: false`, as a CLI whose effort comes
 * from its own settings file does).
 */
const MOCK = `
import readline from "node:readline";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const dir = path.dirname(fileURLToPath(import.meta.url));
const cfg = () => JSON.parse(fs.readFileSync(path.join(dir, "cfg.json"), "utf8"));
const stateFile = path.join(dir, "state.json");
const load = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return {}; } };
const save = (s) => fs.writeFileSync(stateFile, JSON.stringify(s));
const MODELS = ["sonnet", "opus", "haiku", "nano"];
const EFFORTS = { sonnet: ["low", "medium", "high"], opus: ["low", "medium", "high", "max"] };
const sel = (id, name, category, current, options) => ({
  id, name, category, type: "select", currentValue: current,
  options: options.map((o) => ({ value: o, name: o })),
});
// nano lists no mode and no effort at all; haiku only a mode; the others both.
const opts = (st) => [
  sel("model", "Model", "model", st.model, MODELS),
  ...(EFFORTS[st.model] ? [sel("effort", "Effort", "thought_level", st.effort, EFFORTS[st.model])] : []),
  ...(st.model !== "nano" ? [sel("mode", "Mode", "mode", st.mode, ["default", "plan"])] : []),
];
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
const sessions = {};
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  const c = cfg();
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "mock", version: "1" } } });
  } else if (method === "session/new") {
    const sid = "s-" + Math.random().toString(36).slice(2, 8);
    sessions[sid] = { model: "sonnet", effort: "medium", mode: "default" };
    const all = load(); all[sid] = sessions[sid]; save(all);
    send({ id, result: { sessionId: sid, configOptions: opts(sessions[sid]) } });
  } else if (method === "session/load") {
    const saved = load()[params.sessionId];
    sessions[params.sessionId] = c.restore === false || !saved ? { model: "sonnet", effort: "medium", mode: "default" } : saved;
    if (c.load === "none") send({ id, result: {} });
    else send({ id, result: { configOptions: opts(sessions[params.sessionId]) } });
  } else if (method === "session/set_config_option") {
    const st = sessions[params.sessionId];
    if (params.configId === "model") {
      st.model = params.value;
      if (EFFORTS[st.model] && !EFFORTS[st.model].includes(st.effort)) st.effort = "medium";
    } else if (params.configId === "effort") st.effort = params.value;
    else if (params.configId === "mode") st.mode = params.value;
    const all = load(); all[params.sessionId] = st; save(all);
    send({ id, result: { configOptions: opts(st) } });
  } else if (method === "session/prompt") {
    const st = sessions[params.sessionId];
    const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join(" ");
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ran:" + st.model + ":" + st.effort + ":" + st.mode } } } });
    send({ id, result: { stopReason: "end_turn" } });
    if (text.includes("EXIT_AFTER")) setTimeout(() => process.exit(0), 60);
  }
});
`;

/** The real server, a project with its coordinator on the demo agent, and the mock agent. */
async function coordinated() {
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-effort-applied-"));
  repoAt(path.join(root, "a"));
  const store = new Store(path.join(root, "state.sqlite"));
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
  });
  // What the screens are told, as a connected window would be.
  const seen: ServerMessage[] = [];
  hub.connect({ send: (m) => void seen.push(m) });
  const tokens: string[] = [];
  const call = hub.coordinatorCall.bind(hub);
  hub.coordinatorCall = (token, tool, args) => {
    tokens.push(token);
    return call(token, tool, args);
  };
  const server = createHttpServer({ hub, token: APP_TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await hub.close();
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const projectId = hub.createProject("a", path.join(root, "a"));
  const coordinatorId = hub.openCoordinator(projectId, "demo");
  const client: Client = { send: () => undefined };
  const say = async (text: string) => {
    await hub.handle(client, { type: "thread.send", threadId: coordinatorId, text });
    await hub.whenIdle(coordinatorId);
  };
  // A turn of the coordinator kept under way: its tools only work meanwhile.
  const hold = async () => {
    await hub.handle(client, { type: "thread.send", threadId: coordinatorId, text: "Regarde" });
    await soon(() => store.getThread(coordinatorId)!.status).toBe("waiting");
  };
  cleanups.unshift(async () => {
    await hub.cancel(coordinatorId);
    await hub.whenIdle(coordinatorId);
  });
  const post = (body: unknown) =>
    fetch(`${origin}${COORDINATOR_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokens[0]}` },
      body: JSON.stringify(body),
    });
  const call2 = async (tool: string, args: unknown = {}) =>
    (await (await post({ tool, args })).json()) as { result?: unknown; error?: string };

  // The mock agent, discovered so that its models and effort levels are known.
  const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-effort-applied-agent-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  writeFileSync(path.join(dir, "mock.mjs"), MOCK);
  const setCfg = (cfg: Record<string, unknown>) =>
    writeFileSync(path.join(dir, "cfg.json"), JSON.stringify(cfg));
  setCfg({});
  const agentId = hub.addCustomAgent({
    name: "Mock",
    command: process.execPath,
    args: [path.join(dir, "mock.mjs")],
  });
  await hub.discover(agentId);
  await say("/fils");
  await hold();

  type Shown = { id: string; state: string; effort?: string; effort_applied?: boolean };
  /** What the coordinator is told of the thread, through its own `list_threads` tool. */
  const shownOf = async (id: string) =>
    ((await call2("list_threads")).result as Shown[]).find((t) => t.id === id)!;
  /** Opens a thread on the mock agent at the effort "high", as the coordinator does. */
  const open = async (brief: string) => {
    const opened = await call2("open_thread", {
      task_key: `t-${Math.random().toString(36).slice(2, 8)}`,
      title: "Relecture",
      brief,
      agent: agentId,
      effort: "high",
    });
    expect(opened.error).toBeUndefined();
    return (opened.result as { opened: Shown }).opened.id;
  };
  /** The thread's last answer: `ran:<model>:<effort>:<mode>` as the mock agent ran it. */
  const lastAnswer = (id: string) =>
    store.listItems(id).findLast((i) => i.kind === "agent" && "text" in i) as
      { text: string } | undefined;
  return {
    hub,
    store,
    client,
    seen,
    projectId,
    agentId,
    call: call2,
    shownOf,
    open,
    setCfg,
    lastAnswer,
  };
}

// While the thread's agent is stopped, a change that changes nothing (the same model, the same
// level) or that is not about the effort (the mode) must not be told to the coordinator as
// « effort_applied: false »: the effort is the very one a live session confirmed, and the next
// start applies it again. A change that does move the effort, or the model, is told.

async function stoppedThread() {
  const env = await coordinated();
  const { hub, store, shownOf, open } = env;
  const tid = await open("EXIT_AFTER");
  await hub.whenIdle(tid);
  // Its agent is gone (as after the pool's idle minutes) and its session is kept.
  await soon(() => hub.liveAgents).toBe(1);
  expect(store.getSessionId(tid)).not.toBeNull();
  // The effort was confirmed by the session that ran the turn.
  expect(await shownOf(tid)).toMatchObject({
    effort: expect.stringMatching(/^high/),
    effort_applied: true,
  });
  return { ...env, tid };
}

it("keeps effort_applied when the picker re-selects the model the stopped thread already has", async () => {
  const { hub, store, client, shownOf, tid } = await stoppedThread();
  // « Tous les modèles » shows the thread's own model checked, and a tap on that row sends
  // that very model again (Picker.tsx onClick → Composer.tsx onPickModel → thread.setModel).
  const model = store.getThread(tid)!.model!;
  await hub.handle(client, { type: "thread.setModel", threadId: tid, model });
  expect(store.getThread(tid)!.model).toBe(model);
  expect(await shownOf(tid)).toMatchObject({ effort_applied: true });
});

it("keeps effort_applied when the effort level the stopped thread has is picked again", async () => {
  const { hub, client, shownOf, tid } = await stoppedThread();
  await hub.handle(client, {
    type: "thread.setSetting",
    threadId: tid,
    settingId: "effort",
    value: "high",
  });
  expect(await shownOf(tid)).toMatchObject({ effort_applied: true });
});

it("keeps effort_applied when only the mode of the stopped thread changes", async () => {
  const { hub, client, shownOf, tid } = await stoppedThread();
  await hub.handle(client, {
    type: "thread.setSetting",
    threadId: tid,
    settingId: "mode",
    value: "plan",
  });
  // The effort is the one the last session confirmed, and nothing about it was touched.
  expect(await shownOf(tid)).toMatchObject({
    effort: expect.stringMatching(/^high/),
    effort_applied: true,
  });
});

it("tells that another effort picked on the stopped thread is not applied yet", async () => {
  const { hub, client, shownOf, tid } = await stoppedThread();
  await hub.handle(client, {
    type: "thread.setSetting",
    threadId: tid,
    settingId: "effort",
    value: "low",
  });
  expect(await shownOf(tid)).toMatchObject({
    effort: expect.stringMatching(/^low/),
    effort_applied: false,
  });
});

it("tells that another model picked on the stopped thread is not applied yet, until it starts on it", async () => {
  const { hub, store, client, shownOf, tid } = await stoppedThread();
  const other = store.getThread(tid)!.model === "opus" ? "sonnet" : "opus";
  await hub.handle(client, { type: "thread.setModel", threadId: tid, model: other });
  expect(await shownOf(tid)).toMatchObject({
    effort: expect.stringMatching(/^high/),
    effort_applied: false,
  });
  await hub.handle(client, { type: "thread.send", threadId: tid, text: "reprends" });
  await hub.whenIdle(tid);
  expect(await shownOf(tid)).toMatchObject({ effort_applied: true });
});
