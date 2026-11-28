// A model that the agent LISTS but refuses to switch to (an ACP error on `session/set_config_option`,
// e.g. a model the account's plan does not include) stays "unobserved": the probe learns nothing
// when `setModel` throws, so `needsModelProbe` keeps answering true. Without a memory of that
// failure, every later `open_thread` with an effort on that model would start a brand-new agent
// process (up to 30 s each, for a real agent that is slow to start) just to hit the same refusal.
//
// A failed probe must not be paid again at once by the next call: three calls in a row on the
// same model must not start three more agents.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { AgentCatalog } from "../src/catalog.ts";
import { Store } from "../src/store.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function setupCatalog() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-probe-failure-"));
  const store = new Store(path.join(dir, "state.sqlite"));
  const catalog = new AgentCatalog(store, new Agents({ demo: true }), () => undefined, dir);
  cleanups.push(async () => {
    await catalog.close();
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return { dir, store, catalog };
}

describe("a listed model that the agent refuses to switch to", () => {
  it("is not probed again, with a new agent process, by every following call", async () => {
    const { dir, catalog } = setupCatalog();
    const startsFile = path.join(dir, "starts.log");
    const script = path.join(dir, "mock-refuses-opus.mjs");
    writeFileSync(
      script,
      `import { appendFileSync } from "node:fs";
      import readline from "node:readline";
      appendFileSync(${JSON.stringify(startsFile)}, "start\\n");
      let model = "sonnet";
      const effort = (levels) => ({
        id: "effort", name: "Effort", category: "thought_level", type: "select",
        currentValue: "medium", options: levels.map((v) => ({ value: v, name: v })),
      });
      const opts = () => [
        {
          id: "model", name: "Model", category: "model", type: "select", currentValue: model,
          options: [
            { value: "sonnet", name: "Sonnet" },
            { value: "opus", name: "Opus" },
          ],
        },
        effort(["low", "medium", "high"]),
      ];
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      readline.createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const { id, method, params } = JSON.parse(line);
        if (method === "initialize") {
          send({ id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "mock-refuses-opus", version: "1.0.0" } } });
        } else if (method === "session/new") {
          send({ id, result: { sessionId: "s1", configOptions: opts() } });
        } else if (method === "session/set_config_option") {
          if (params.configId === "model" && params.value === "opus") {
            send({ id, error: { code: -32602, message: "Model opus is not available on this plan" } });
            return;
          }
          if (params.configId === "model") model = params.value;
          send({ id, result: { configOptions: opts() } });
        }
      });`,
    );
    const id = catalog.addCustomAgent({
      name: "Mock Refuses Opus",
      command: process.execPath,
      args: [script],
    });
    const starts = () => readFileSync(startsFile, "utf8").trim().split("\n").length;

    await catalog.discover(id);
    expect(starts()).toBe(1);
    // Listed, never observed: sonnet is the model the agent started on.
    expect(catalog.needsModelProbe(id, "sonnet")).toBe(false);
    expect(catalog.needsModelProbe(id, "opus")).toBe(true);

    // The coordinator asks three times in a row for an effort on opus (a retry loop, or three
    // threads of one turn). Each ends in the same refusal.
    for (let call = 0; call < 3; call++) await catalog.probeModel(id, "opus", dir);
    expect(catalog.needsModelProbe(id, "opus")).toBe(true);

    // The discovery start, plus ONE failed probe: the two others must not start an agent.
    expect(starts()).toBe(2);
    // And the reason is kept, for the refusal the coordinator relays.
    expect(catalog.probeFailure(id, "opus")).toContain("Model opus is not available on this plan");
    expect(catalog.probeFailure(id, "sonnet")).toBeUndefined();
  }, 30_000);
});
