// What `list_agents` tells the coordinator's LLM, against what `open_thread` then does with it
// (`catalog.needsModelProbe`), and how many times it reads the stored models.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { AgentSetting } from "@moonagentic/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-list-agents-"));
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
      result?: unknown;
      error?: string;
    };
  return { hub, store, projectId, coordinatorId, client, say, hold, call: call2 };
}

const effort = (...ids: string[]): AgentSetting => ({
  id: "effort",
  kind: "effort",
  choices: ids.map((id) => ({ id, name: id[0]!.toUpperCase() + id.slice(1) })),
  current: ids[0]!,
});

type Listed = {
  id: string;
  models: string | { id: string; default?: boolean; efforts?: string | string[] }[];
  efforts?: string[];
};

describe("list_agents against open_thread", () => {
  it("states the models of an agent that was discovered with none as `[]`, not as unknown", async () => {
    const { hub, say, hold, call } = await coordinated();
    await say("/fils");
    await hold();
    const previous = process.env.MOONAGENTIC_DEMO_MODELS;
    process.env.MOONAGENTIC_DEMO_MODELS = "none";
    try {
      await hub.discover("demo-2");
    } finally {
      if (previous === undefined) delete process.env.MOONAGENTIC_DEMO_MODELS;
      else process.env.MOONAGENTIC_DEMO_MODELS = previous;
    }
    const listed = (await call("list_agents")).result as Listed[];
    // It started, and offers no model: never « pas encore connus : l'agent doit avoir démarré ».
    expect(listed.find((a) => a.id === "demo-2")!.models).toEqual([]);
  });

  it("a model the cache has no levels for is said to be unobserved, exactly when open_thread would probe it", async () => {
    const { hub, store, say, hold, call } = await coordinated();
    await say("/fils");
    await hold();
    // demo-2 discovered by hand: only « rapide » was seen, with bas / moyen / haut.
    store.setAgentModels("demo-2", {
      models: [
        { id: "rapide", name: "Démo rapide" },
        { id: "precis", name: "Démo précis" },
      ],
      current: "rapide",
      settings: [effort("bas", "moyen", "haut")],
      modelSettings: { rapide: [effort("bas", "moyen", "haut")] },
    });
    expect(hub.catalog.needsModelProbe("demo-2", "precis")).toBe(true);
    const listed = (await call("list_agents")).result as Listed[];
    const models = listed.find((a) => a.id === "demo-2")!.models as Exclude<
      Listed["models"],
      string
    >;
    expect(models.find((m) => m.id === "rapide")!.efforts).toEqual([
      "Bas",
      "Moyen",
      "Haut (UltraMoon)",
    ]);
    // Probed on demand, then accepted with the levels its own session reports.
    expect(typeof models.find((m) => m.id === "precis")!.efforts).toBe("string");
    const opened = await call("open_thread", {
      task_key: "probe-ok",
      title: "Probe",
      brief: "B",
      agent: "demo-2",
      model: "precis",
      effort: "max",
    });
    expect(opened.error).toBeUndefined();
    expect(hub.catalog.needsModelProbe("demo-2", "precis")).toBe(false);
    const after = (await call("list_agents")).result as Listed[];
    const precis = (
      after.find((a) => a.id === "demo-2")!.models as { id: string; efforts?: string[] }[]
    ).find((m) => m.id === "precis")!;
    expect(precis.efforts).toEqual(["Bas", "Moyen", "Haut", "Max (UltraMoon)"]);
  });

  it("an agent cached before per-model settings existed (no `modelSettings`) is not shown with levels that open_thread would probe anyway", async () => {
    const { hub, store, say, hold, call } = await coordinated();
    await say("/fils");
    await hold();
    // A row as an older server wrote it: two models, the agent's general settings, nothing per model.
    store.setAgentModels("demo-2", {
      models: [
        { id: "rapide", name: "Démo rapide" },
        { id: "precis", name: "Démo précis" },
      ],
      current: "rapide",
      settings: [effort("bas", "moyen", "haut")],
    });
    // open_thread treats « precis » as never observed…
    expect(hub.catalog.needsModelProbe("demo-2", "precis")).toBe(true);
    const listed = (await call("list_agents")).result as Listed[];
    const models = listed.find((a) => a.id === "demo-2")!.models as {
      id: string;
      efforts?: string | string[];
    }[];
    // …so list_agents must not hand the LLM the general levels as if they were « precis »'s own
    // (it would be told its highest is « Haut », while its session really goes up to « Max »).
    expect(models.find((m) => m.id === "precis")!.efforts).not.toEqual([
      "Bas",
      "Moyen",
      "Haut (UltraMoon)",
    ]);
  });

  it("reads the stored models once per agent, however many models an agent has (no « N+1 »)", async () => {
    const { store, say, hold, call } = await coordinated();
    await say("/fils");
    await hold();
    const reads = vi.spyOn(store, "getAgentModels");
    const readsFor = async (modelCount: number) => {
      const ids = Array.from({ length: modelCount }, (_, i) => `m${i}`);
      store.setAgentModels("demo-2", {
        models: ids.map((id) => ({ id, name: `Modèle ${id}` })),
        current: "m0",
        settings: [effort("low", "high")],
        modelSettings: Object.fromEntries(ids.map((id) => [id, [effort("low", "medium", "high")]])),
      });
      reads.mockClear();
      const listed = (await call("list_agents")).result as Listed[];
      expect(listed.find((a) => a.id === "demo-2")!.models).toHaveLength(modelCount);
      return { calls: reads.mock.calls.length };
    };
    await readsFor(2); // warm up
    const few = await readsFor(2);
    const many = await readsFor(40);
    expect(many.calls).toBe(few.calls);
  });
});
