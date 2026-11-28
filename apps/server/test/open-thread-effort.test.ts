// `open_thread` as the coordinator's LLM calls it: the probe of an unobserved model (an `await`
// in the middle of the call), what is re-checked after it, the « already open » answer and its
// note, and how a model is asked for by name.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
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

async function coordinated() {
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-open-thread-"));
  repoAt(path.join(root, "a"));
  const store = new Store(path.join(root, "state.sqlite"));
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
  });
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
    return store.getThread(coordinatorId)!.summary;
  };
  const hold = async () => {
    await hub.handle(client, { type: "thread.send", threadId: coordinatorId, text: "Regarde" });
    await soon(() => store.getThread(coordinatorId)!.status).toBe("waiting");
  };
  const release = async () => {
    await hub.cancel(coordinatorId);
    await hub.whenIdle(coordinatorId);
  };
  cleanups.unshift(release);
  const post = (token: string, body: unknown) =>
    fetch(`${origin}${COORDINATOR_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  type Out = {
    result?: {
      already_open?: boolean;
      note?: string;
      opened: {
        id: string;
        model?: string;
        effort?: string;
        effort_applied?: boolean;
        state?: string;
      };
    };
    error?: string;
  };
  const call2 = async (tool: string, args: unknown = {}) =>
    (await (await post(tokens[0]!, { tool, args })).json()) as Out;
  return {
    hub,
    store,
    projectId,
    coordinatorId,
    client,
    say,
    hold,
    release,
    call: call2,
    projectPath: path.join(root, "a"),
  };
}

type ModelSpec = { name: string; efforts?: string[]; mode?: boolean };

/**
 * An ACP agent with several models, each with its own effort levels, that logs every session it
 * is asked to open (with its folder) and can be slow to switch model.
 */
function mockAgent(
  hub: Hub,
  name: string,
  models: Record<string, ModelSpec>,
  options: { switchDelayMs?: number; failSwitch?: boolean } = {},
) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-open-thread-mock-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const log = path.join(dir, "log.jsonl");
  writeFileSync(log, "");
  const script = path.join(dir, "mock.mjs");
  writeFileSync(
    script,
    `import readline from "node:readline";
import fs from "node:fs";
const MODELS = ${JSON.stringify(models)};
const LOG = ${JSON.stringify(log)};
const DELAY = ${options.switchDelayMs ?? 0};
const FAIL_SWITCH = ${options.failSwitch ? "true" : "false"};
const ids = Object.keys(MODELS);
let model = ids[0];
let effort = null;
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const note = (o) => fs.appendFileSync(LOG, JSON.stringify(o) + "\\n");
const opts = () => {
  const spec = MODELS[model];
  const out = [{
    id: "model", name: "Model", category: "model", type: "select", currentValue: model,
    options: ids.map((id) => ({ value: id, name: MODELS[id].name })),
  }];
  if (spec.mode) out.push({ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "agent", options: [{ value: "agent", name: "Agent" }] });
  if (spec.efforts && spec.efforts.length) {
    if (!effort || !spec.efforts.includes(effort)) effort = spec.efforts.includes("medium") ? "medium" : spec.efforts[0];
    out.push({ id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: effort,
      options: spec.efforts.map((v) => ({ value: v, name: cap(v) })) });
  }
  return out;
};
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "mock", version: "1.0.0" } } });
  } else if (method === "session/new") {
    note({ ev: "new", cwd: params.cwd });
    send({ id, result: { sessionId: "s" + Math.random().toString(36).slice(2), configOptions: opts() } });
  } else if (method === "session/set_config_option") {
    note({ ev: "set", id: params.configId, value: params.value });
    if (FAIL_SWITCH && params.configId === "model") {
      send({ id, error: { code: -32000, message: "model unavailable" } });
      return;
    }
    const apply = () => {
      if (params.configId === "model") { model = params.value; effort = null; }
      else if (params.configId === "effort") effort = params.value;
      send({ id, result: { configOptions: opts() } });
    };
    if (params.configId === "model" && DELAY) setTimeout(apply, DELAY); else apply();
  } else if (method === "session/prompt") {
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ran:" + model + ":" + effort } } } });
    send({ id, result: { stopReason: "end_turn" } });
  }
});`,
  );
  const id = hub.addCustomAgent({ name, command: process.execPath, args: [script] });
  const events = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { ev: string; cwd?: string; id?: string; value?: string });
  return { id, events };
}

const CLAUDE_LIKE: Record<string, ModelSpec> = {
  sonnet: { name: "Sonnet", efforts: ["low", "medium", "high"], mode: true },
  opus: { name: "Opus", efforts: ["low", "medium", "high", "xhigh", "max"], mode: true },
  haiku: { name: "Haiku", mode: true },
};

describe("open_thread probes an unobserved model before it validates the effort", () => {
  it("two calls for the same subject, in parallel, open one thread and probe once", async () => {
    const { hub, store, say, hold, call, projectPath } = await coordinated();
    const multi = mockAgent(hub, "Mock Claude", CLAUDE_LIKE, { switchDelayMs: 600 });
    await hub.discover(multi.id);
    expect(hub.catalog.needsModelProbe(multi.id, "opus")).toBe(true);
    await say("/fils");
    await hold();
    const args = {
      task_key: "meme-sujet",
      title: "Opus",
      brief: "B",
      agent: multi.id,
      model: "opus",
      effort: "max",
    };
    const [one, two] = await Promise.all([call("open_thread", args), call("open_thread", args)]);
    expect(one.error).toBeUndefined();
    expect(two.error).toBeUndefined();
    // One of them opened it, the other was told it was already open.
    expect([one, two].filter((r) => r.result?.already_open).length).toBe(1);
    expect(store.listThreads().filter((t) => t.taskKey === "meme-sujet")).toHaveLength(1);
    // And the unobserved model was probed once, in the project's own folder.
    const probes = multi.events().filter((e) => e.ev === "new" && e.cwd === projectPath);
    expect(probes).toHaveLength(1);
  });

  it("two subjects in parallel on the same unobserved model share the probe and both open", async () => {
    const { hub, store, say, hold, call, projectPath } = await coordinated();
    const multi = mockAgent(hub, "Mock Claude", CLAUDE_LIKE, { switchDelayMs: 600 });
    await hub.discover(multi.id);
    await say("/fils");
    await hold();
    const open = (key: string, effort: string) =>
      call("open_thread", {
        task_key: key,
        title: key,
        brief: "B",
        agent: multi.id,
        model: "opus",
        effort,
      });
    const [a, b] = await Promise.all([open("sujet-a", "max"), open("sujet-b", "xhigh")]);
    expect(a.error).toBeUndefined();
    expect(b.error).toBeUndefined();
    expect(store.getThread(a.result!.opened.id)).toMatchObject({ settings: { effort: "max" } });
    expect(store.getThread(b.result!.opened.id)).toMatchObject({ settings: { effort: "xhigh" } });
    expect(multi.events().filter((e) => e.ev === "new" && e.cwd === projectPath)).toHaveLength(1);
  });

  it("opens nothing when the coordinator's turn ended while the model was being probed", async () => {
    const { hub, store, say, hold, release, call } = await coordinated();
    const multi = mockAgent(hub, "Mock Claude", CLAUDE_LIKE, { switchDelayMs: 600 });
    await hub.discover(multi.id);
    await say("/fils");
    await hold();
    const before = store.listThreads().length;
    const pending = call("open_thread", {
      task_key: "tard",
      title: "Opus",
      brief: "B",
      agent: multi.id,
      model: "opus",
      effort: "max",
    });
    // The user presses « Arrêter » while the probe runs.
    await new Promise((r) => setTimeout(r, 200));
    await release();
    const out = await pending;
    expect(out.error).toContain("n'agit que pendant");
    expect(store.listThreads()).toHaveLength(before);
  });
});

describe("when the probe of the model fails", () => {
  it("refuses without opening, and does not tell the user an agent that already ran « doit avoir démarré une fois »", async () => {
    const { hub, store, say, hold, call } = await coordinated();
    const multi = mockAgent(hub, "Mock Claude", CLAUDE_LIKE, { failSwitch: true });
    await hub.discover(multi.id);
    // The agent started (it was discovered): its models are known, opus was never observed.
    expect(hub.catalog.list().find((a) => a.id === multi.id)!.models).toHaveLength(3);
    await say("/fils");
    await hold();
    const before = store.listThreads().length;
    const out = await call("open_thread", {
      task_key: "sonde-ratee",
      title: "Opus",
      brief: "B",
      agent: multi.id,
      model: "opus",
      effort: "max",
    });
    // Refused, nothing opened…
    expect(out.error).toBeDefined();
    expect(store.listThreads()).toHaveLength(before);
    // …but the cause is that opus could not be switched to, not that the agent never started:
    // the coordinator's LLM relays this sentence to the user, who has used this agent.
    expect(out.error).not.toContain("doit avoir démarré une fois");
    expect(out.error).toContain("n'a pas pu vérifier les niveaux d'effort");
  });
});

describe("the cap of threads per message, with calls that wait on the same probe", () => {
  it("six parallel subjects on an unobserved model open four threads, not more", async () => {
    const { hub, store, say, hold, call } = await coordinated();
    const multi = mockAgent(hub, "Mock Claude", CLAUDE_LIKE, { switchDelayMs: 400 });
    await hub.discover(multi.id);
    await say("/fils");
    await hold();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        call("open_thread", {
          task_key: `sujet-${i}`,
          title: `Sujet ${i}`,
          brief: "B",
          agent: multi.id,
          model: "opus",
          effort: "high",
        }),
      ),
    );
    expect(results.filter((r) => r.result?.opened).length).toBe(4);
    expect(results.filter((r) => r.error?.includes("déjà ouvert 4 fils")).length).toBe(2);
    expect(store.listThreads().filter((t) => t.taskKey?.startsWith("sujet-"))).toHaveLength(4);
  });
});

describe("what the coordinator is, after the wait", () => {
  it("a thread opened after the probe gets the access the coordinator has then, not the one it had before", async () => {
    const { hub, store, coordinatorId, say, hold, call } = await coordinated();
    const multi = mockAgent(hub, "Mock Claude", CLAUDE_LIKE, { switchDelayMs: 600 });
    await hub.discover(multi.id);
    await say("/fils");
    hub.setPermissionMode(coordinatorId, "full");
    await hold();
    const pending = call("open_thread", {
      task_key: "acces",
      title: "Opus",
      brief: "B",
      agent: multi.id,
      model: "opus",
      effort: "max",
    });
    // While its model is probed, the user takes the coordinator's full access back.
    await new Promise((r) => setTimeout(r, 200));
    hub.setPermissionMode(coordinatorId, "supervised");
    const out = await pending;
    expect(out.error).toBeUndefined();
    expect(store.getThread(out.result!.opened.id)!.permissionMode).toBe("supervised");
  });
});

describe("the « already open » answer", () => {
  it("says nothing more when the effort asked is the one the thread has, however it is written", async () => {
    const { hub, store, say, hold, call } = await coordinated();
    const multi = mockAgent(hub, "Mock Claude", CLAUDE_LIKE);
    await hub.discover(multi.id);
    await say("/fils");
    await hold();
    // Opus was never observed: probed, then opened on « xhigh ».
    const first = await call("open_thread", {
      task_key: "xh",
      title: "Opus",
      brief: "B",
      agent: multi.id,
      model: "opus",
      effort: "xhigh",
    });
    expect(first.error).toBeUndefined();
    expect(store.getThread(first.result!.opened.id)).toMatchObject({
      settings: { effort: "xhigh" },
    });
    for (const again of ["xhigh", "extra-high", "Extra High", "x-high", "XHIGH", "Xhigh"]) {
      const out = await call("open_thread", {
        task_key: "xh",
        title: "Opus",
        brief: "B",
        effort: again,
      });
      expect(out.result?.already_open, again).toBe(true);
      expect(out.result?.note, again).toBeUndefined();
    }
  });

  it("says nothing more when the effort asked is the one the thread has in the other language, or as UltraMoon", async () => {
    const { say, hold, call } = await coordinated();
    await say("/fils");
    await hold();
    // The demo agent's « Démo précis » goes bas / moyen / haut / max.
    const first = await call("open_thread", {
      task_key: "langue",
      title: "Précis",
      brief: "B",
      agent: "demo",
      model: "precis",
      effort: "haut",
    });
    expect(first.error).toBeUndefined();
    for (const again of ["haut", "Haut", "high", "HIGH", "élevé", "Haut (UltraMoon)"]) {
      const out = await call("open_thread", {
        task_key: "langue",
        title: "Précis",
        brief: "B",
        effort: again,
      });
      // « Haut (UltraMoon) » only names the highest level of a model that stops at « Haut ».
      if (again === "Haut (UltraMoon)") continue;
      expect(out.result?.already_open, again).toBe(true);
      expect(out.result?.note, again).toBeUndefined();
    }
    // « UltraMoon » is « Max » for this model: not the thread's level.
    const ultra = await call("open_thread", {
      task_key: "langue",
      title: "Précis",
      brief: "B",
      effort: "UltraMoon",
    });
    expect(ultra.result?.note).toContain("« UltraMoon »");
  });

  it("tells that the thread's effort is not the one asked, and which it is", async () => {
    const { hub, say, hold, call } = await coordinated();
    const multi = mockAgent(hub, "Mock Claude", CLAUDE_LIKE);
    await hub.discover(multi.id);
    await say("/fils");
    await hold();
    await call("open_thread", {
      task_key: "diff",
      title: "Opus",
      brief: "B",
      agent: multi.id,
      model: "opus",
      effort: "max",
    });
    const out = await call("open_thread", {
      task_key: "diff",
      title: "Opus",
      brief: "B",
      effort: "low",
    });
    expect(out.result?.already_open).toBe(true);
    expect(out.result?.note).toContain("Max");
    expect(out.result?.note).toContain("« low »");
  });

  it("does not say a thread that has not started « tourne sur » an effort", async () => {
    const { hub, store, say, hold, call } = await coordinated();
    const multi = mockAgent(hub, "Mock Claude", CLAUDE_LIKE);
    await hub.discover(multi.id);
    await say("/fils");
    await hold();
    // Parallel limit of one: a first thread takes the only place, the second waits in line.
    await hub.handle({ send: () => undefined }, { type: "coordinator.setParallel", parallel: 1 });
    const running = await call("open_thread", {
      task_key: "premier",
      title: "Premier",
      brief: "B",
      agent: "demo",
    });
    expect(running.error).toBeUndefined();
    const queued = await call("open_thread", {
      task_key: "en-file",
      title: "En file",
      brief: "B",
      agent: multi.id,
      model: "sonnet",
      effort: "high",
    });
    expect(queued.error).toBeUndefined();
    expect(store.getThread(queued.result!.opened.id)!.held).toBeTruthy();
    expect(queued.result!.opened.effort_applied).toBe(false);
    const again = await call("open_thread", {
      task_key: "en-file",
      title: "En file",
      brief: "B",
      effort: "low",
    });
    expect(again.result?.already_open).toBe(true);
    // The thread is « en file »: it runs on nothing yet, and its agent was never started.
    expect(again.result?.opened.state).toBe("en file");
    expect(again.result?.note).toBeDefined();
    expect(again.result?.note).not.toContain("tourne");
    expect(again.result?.note).toContain("n'a pas encore confirmé");
  });
});

describe("a model asked for by name", () => {
  it("is the model whose exact name it is, before one that only matches once accents are dropped", async () => {
    const { hub, store, say, hold, call } = await coordinated();
    // Two models whose names differ by an accent only, the accented one listed first.
    const multi = mockAgent(hub, "Mock Accents", {
      m1: { name: "Précis", efforts: ["low", "high"] },
      m2: { name: "Precis", efforts: ["low", "high"] },
    });
    await hub.discover(multi.id);
    await say("/fils");
    await hold();
    const out = await call("open_thread", {
      task_key: "accents",
      title: "Precis",
      brief: "B",
      agent: multi.id,
      model: "Precis",
    });
    expect(out.error).toBeUndefined();
    expect(store.getThread(out.result!.opened.id)!.model).toBe("m2");
  });
});
