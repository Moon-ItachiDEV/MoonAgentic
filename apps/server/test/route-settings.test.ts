// A route's settings (effort) follow its agent AND the model the thread really runs on: kept
// when the route names no model and the thread ends on the agent's default one, whether that
// default was named, implied, or put in place of an orchestrator; never lent to another model.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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

/** Same set-up as coordinator.test.ts: the real hub, a project, its coordinator on the demo agent. */
async function coordinated() {
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-route-settings-"));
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
  const call2 = async (tool: string, args: unknown = {}) =>
    (await (await post(tokens[0]!, { tool, args })).json()) as {
      result?: { opened: { id: string; model?: string; effort?: string } };
      error?: string;
    };
  return { hub, store, projectId, coordinatorId, client, say, hold, call: call2 };
}

describe("a route's settings follow the model the thread really runs on", () => {
  // The demo agent: models « rapide » and « precis » (its preferred one, so its default);
  // effort levels bas, moyen, haut (+ max on « precis »). The route says: reviews go to the
  // demo agent, on its default model (none named), effort « bas ».
  const reviewRoute = (client: Client, hub: Hub) =>
    hub.handle(client, {
      type: "coordinator.setRoute",
      kind: "relecture",
      agentId: "demo",
      settings: { effort: "bas" },
    });

  it("the agent named, no model, the coordinator on the agent's default model: the route's effort is kept", async () => {
    const { hub, store, client, say, hold, call } = await coordinated();
    await say("/fils");
    await hold();
    await reviewRoute(client, hub);
    // The coordinator runs on the default model (« precis »), and names its own agent.
    const res = await call("open_thread", {
      task_key: "ctl",
      title: "Relecture",
      brief: "B",
      kind: "relecture",
      agent: "demo",
    });
    expect(res.error).toBeUndefined();
    expect(store.getThread(res.result!.opened.id)).toMatchObject({
      model: "precis",
      settings: { effort: "bas" },
    });
  });

  it("the default model named by the coordinator keeps the route's effort", async () => {
    const { hub, store, client, say, hold, call } = await coordinated();
    await say("/fils");
    await hold();
    await reviewRoute(client, hub);
    const res = await call("open_thread", {
      task_key: "named",
      title: "Relecture",
      brief: "B",
      kind: "relecture",
      agent: "demo",
      model: "precis",
    });
    expect(res.error).toBeUndefined();
    expect(store.getThread(res.result!.opened.id)).toMatchObject({
      model: "precis",
      settings: { effort: "bas" },
    });
  });

  it("never lends the route's effort to another model", async () => {
    const { hub, store, client, say, hold, call } = await coordinated();
    await say("/fils");
    await hold();
    await reviewRoute(client, hub);
    const res = await call("open_thread", {
      task_key: "other",
      title: "Relecture",
      brief: "B",
      kind: "relecture",
      agent: "demo",
      model: "rapide",
    });
    expect(res.error).toBeUndefined();
    expect(store.getThread(res.result!.opened.id)!.model).toBe("rapide");
    // Neither at creation nor once the agent started on its own « moyen ».
    expect(store.getThread(res.result!.opened.id)!.settings?.effort).not.toBe("bas");
    await soon(() => store.getSessionId(res.result!.opened.id)).not.toBeNull();
    expect(store.getThread(res.result!.opened.id)!.settings?.effort).toBe("moyen");
  });

  it("keeps the route's effort when the coordinator's own orchestrator model is replaced by the agent's default", async () => {
    const { hub, store, coordinatorId, client, say, hold, call } = await coordinated();
    await say("/fils");
    await hold();
    // The coordinator was left on an orchestrator model (Antigravity's « Orchestrator (Neon) »):
    // a thread never works on it, MoonAgentic puts the agent's default in its place.
    store.updateThread(coordinatorId, { model: "orchestrator-demo" });
    await reviewRoute(client, hub);
    const res = await call("open_thread", {
      task_key: "orch",
      title: "Relecture",
      brief: "B",
      kind: "relecture",
      agent: "demo",
    });
    expect(res.error).toBeUndefined();
    // The thread works on the default model, which is exactly where the route sends reviews…
    expect(store.getThread(res.result!.opened.id)).toMatchObject({ model: "precis" });
    // …so the route's effort must come with it.
    expect(store.getThread(res.result!.opened.id)).toMatchObject({ settings: { effort: "bas" } });
  });
});
