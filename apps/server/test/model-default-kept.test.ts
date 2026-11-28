// A running thread switched to a model nobody observed yet teaches the catalog that model's
// levels, never its defaults: the values the session reports then are the thread's own. Its
// effort was raised, and the agent carries it over to the new model (the Claude Code adapter
// keeps a pinned effort across switches; the Codex adapter and the demo agent keep it when the
// new model has that level).
//
// What a new session on that model really starts with is observable: start one and read it.
// The cached default must be that value, because the pickers show `current` as the model's
// default and the composer only sends the settings that differ from it.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function setup() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-model-default-"));
  mkdirSync(path.join(dir, ".home"));
  const store = new Store(path.join(dir, "state.sqlite"));
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(dir, ".worktrees"),
    homeDir: path.join(dir, ".home"),
  });
  const client: Client = { send: () => undefined };
  hub.connect(client);
  const projectId = hub.createProject("demo", dir);
  cleanups.push(async () => {
    await hub.close();
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return { hub, store, client, projectId };
}

describe("a model first met in a live thread", () => {
  it("is not given that thread's effort as its default for new threads", async () => {
    const { hub, store, client, projectId } = setup();
    const effortDefault = (model: string) =>
      hub.catalog.settingsFor("demo", model).find((s) => s.kind === "effort")?.current;

    // A thread on "rapide" whose effort was raised to "haut" (what open_thread(effort) does).
    const first = hub.createThread({
      projectId,
      agentId: "demo",
      model: "rapide",
      settings: { effort: "haut" },
      permissionMode: "full",
      text: "salut",
    });
    await hub.whenIdle(first);
    expect(store.getThread(first)?.settings?.effort).toBe("haut");
    // "precis" has never been observed: only the model the agent started on is known.
    expect(Object.keys(store.getAgentModels("demo")?.modelSettings ?? {})).toEqual(["rapide"]);

    // The user switches that running thread to "precis" (thread.setModel -> Hub.setModel).
    await hub.handle(client, { type: "thread.setModel", threadId: first, model: "precis" });

    // Ground truth: a brand-new thread on "precis" with nothing set starts on the agent's own
    // default for that model.
    const second = hub.createThread({
      projectId,
      agentId: "demo",
      model: "precis",
      permissionMode: "full",
      text: "salut",
    });
    await hub.whenIdle(second);
    const realDefault = store.getThread(second)?.settings?.effort;
    expect(realDefault).toBe("moyen");

    // What the pickers show (and what the composer compares against) for "precis": not the
    // first thread's "haut".
    expect(effortDefault("precis")).toBe(realDefault);
  }, 30_000);
});
