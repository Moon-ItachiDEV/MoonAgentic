import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type AgentQuota, type Item, RESUME_TEXT, spentUntil } from "@moonagentic/protocol";
import { describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import { Hub } from "../src/hub.ts";
import { nextFallback, quotaStopped, resetFromText } from "../src/quota-relief.ts";
import type { QuotaReading } from "../src/quotas.ts";
import { Store } from "../src/store.ts";
import { TestClient, useCleanup } from "./helpers.ts";

const HOUR = 3_600_000;
const PRECIS = [{ agentId: "demo", model: "precis" }];
const cleanup = useCleanup();
const userTexts = (items: Item[]) => items.flatMap((i) => (i.kind === "user" ? [i.text] : []));
const replies = (items: Item[]) => items.flatMap((i) => (i.kind === "agent" ? [i.text] : []));

describe("quota-relief pure helpers", () => {
  it("detects quota errors, parses reset times/timezones, checks spentUntil, and picks fallbacks", () => {
    for (const said of [
      "You've hit your limit · resets 3pm (Europe/Paris)",
      "Claude AI usage limit reached|1764166800",
      "5-hour limit reached ∙ resets 11pm",
      "You've hit your usage limit. Upgrade to Pro or try again in 2 hours 3 minutes.",
      '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}',
      "You have exhausted your capacity on this model. Your quota will reset after 2h3m.",
      "Error code: 429 - insufficient_quota",
    ]) {
      expect(quotaStopped(said), said).toBe(true);
    }
    const long = `${"J'ai corrigé la lecture des quotas. ".repeat(30)} Le cas « quota exceeded » est géré.`;
    expect([
      quotaStopped("Le démo a planté exprès."),
      quotaStopped("connection closed"),
      quotaStopped(undefined, "Quota exceeded"),
      quotaStopped(undefined, long),
    ]).toEqual([false, false, true, false]);

    const local = new Date(2026, 10, 26, 14, 0).getTime();
    const utc = Date.UTC(2026, 10, 26, 10, 0);
    for (const [text, now, expected] of [
      ["try again in 2 hours 3 minutes", local, local + 2 * HOUR + 3 * 60_000],
      ["Your quota will reset after 2h3m.", local, local + 2 * HOUR + 3 * 60_000],
      ["You've hit your limit · resets 3pm", local, new Date(2026, 10, 26, 15, 0).getTime()],
      ["resets at 9:30", local, new Date(2026, 10, 27, 9, 30).getTime()],
      ["Claude AI usage limit reached|1796000000", local, 1796000000_000],
      ["You've hit your limit", local, undefined],
      ["You've hit your limit · resets 3pm (Europe/Paris)", utc, Date.UTC(2026, 10, 26, 14, 0)],
      ["resets 9am (UTC)", utc, Date.UTC(2026, 10, 27, 9, 0)],
      ["resets 11:30 (America/New_York)", utc, Date.UTC(2026, 10, 26, 16, 30)],
    ] as const) {
      expect(resetFromText(text, now), text).toBe(expected);
    }

    const now = Date.now();
    const quota = (usedPercent: number, resetsAt?: number): AgentQuota => ({
      agentId: "claude",
      state: "ok",
      windows: [{ label: "Session de 5 h", short: "5 h", usedPercent, resetsAt }],
      extras: [],
    });
    expect(spentUntil(quota(100, now + HOUR), ["opus"], now)).toEqual({ until: now + HOUR });
    expect([
      spentUntil(quota(40, now + HOUR), ["opus"], now),
      spentUntil(quota(100, now - 1), ["opus"], now),
      spentUntil(undefined, ["opus"], now),
    ]).toEqual([false, false, undefined]);

    // An expired 100% 5h window must not hide an active 100% weekly window, and two active
    // 100% windows return the later reset time.
    const expiredPlusWeekly: AgentQuota = {
      agentId: "claude",
      state: "ok",
      windows: [
        { label: "Session de 5 h", short: "5 h", usedPercent: 100, resetsAt: now - 1000 },
        { label: "Semaine", short: "semaine", usedPercent: 100, resetsAt: now + 24 * HOUR },
      ],
      extras: [],
    };
    expect(spentUntil(expiredPlusWeekly, ["opus"], now)).toEqual({ until: now + 24 * HOUR });
    const bothActiveFull: AgentQuota = {
      agentId: "claude",
      state: "ok",
      windows: [
        { label: "Session de 5 h", short: "5 h", usedPercent: 100, resetsAt: now + HOUR },
        { label: "Semaine", short: "semaine", usedPercent: 100, resetsAt: now + 24 * HOUR },
      ],
      extras: [],
    };
    expect(spentUntil(bothActiveFull, ["opus"], now)).toEqual({ until: now + 24 * HOUR });
    const expiredFullActiveOk: AgentQuota = {
      agentId: "claude",
      state: "ok",
      windows: [
        { label: "Session de 5 h", short: "5 h", usedPercent: 100, resetsAt: now - 1000 },
        { label: "Semaine", short: "semaine", usedPercent: 40, resetsAt: now + 24 * HOUR },
      ],
      extras: [],
    };
    expect(spentUntil(expiredFullActiveOk, ["opus"], now)).toBe(false);

    const spent = { agentId: "claude", model: "opus" };
    const models = [
      spent,
      { agentId: "cursor", model: "auto" },
      { agentId: "codex", model: "astra" },
      { agentId: "antigravity", model: "neon" },
    ];
    const full: AgentQuota = {
      agentId: "codex",
      state: "ok",
      windows: [{ label: "Semaine", short: "semaine", usedPercent: 100 }],
      extras: [],
    };
    const opts = {
      installed: (id: string) => id !== "cursor",
      quota: (id: string) => (id === "codex" ? full : undefined),
      names: (_: string, m: string) => [m],
    };
    const rules = { fallback: { on: true, back: true, models } };
    expect(nextFallback(rules, spent, opts)).toEqual({ agentId: "antigravity", model: "neon" });
    expect(
      nextFallback({ ...rules, fallback: { ...rules.fallback, on: false } }, spent, opts),
    ).toBeUndefined();
    expect(
      nextFallback(rules, spent, { ...opts, tried: [{ agentId: "antigravity", model: "neon" }] }),
    ).toBeUndefined();
  });
});

async function settled(hub: Hub, store: Store, id: string, done: () => boolean) {
  await vi.waitFor(async () => (await hub.whenIdle(id), expect(done()).toBe(true)), {
    timeout: 12_000,
    interval: 50,
  });
  await hub.whenIdle(id);
  return store.getThread(id)!;
}

function setup(readers: Record<string, () => Promise<QuotaReading>> = {}) {
  const dir = cleanup.dir("moonagentic-quota-");
  mkdirSync(path.join(dir, ".home"));
  const quotaFile = path.join(dir, "spent.txt");
  const prev = process.env.MOONAGENTIC_DEMO_QUOTA_FILE;
  process.env.MOONAGENTIC_DEMO_QUOTA_FILE = quotaFile;
  const store = new Store(":memory:");
  const hubOpts = {
    worktreesDir: path.join(dir, ".worktrees"),
    homeDir: path.join(dir, ".home"),
    quotaEveryMs: 0,
    quotaTickMs: 0,
  };
  const hub = new Hub(store, new Agents({ demo: true }), { ...hubOpts, quotaReaders: readers });
  const client = new TestClient();
  hub.connect(client);
  const projectId = hub.createProject("demo", dir);
  cleanup.first(async () => {
    if (prev === undefined) delete process.env.MOONAGENTIC_DEMO_QUOTA_FILE;
    else process.env.MOONAGENTIC_DEMO_QUOTA_FILE = prev;
    await hub.close();
    store.close();
  });
  const spend = (...models: string[]) => writeFileSync(quotaFile, models.join("\n"));
  const rules = (r: Record<string, unknown>) =>
    hub.handle(client, { type: "project.setQuotaRules", projectId, ...r } as never);
  const fallback = (models = PRECIS, back = true, extra: Record<string, unknown> = {}) =>
    rules({ fallback: { on: true, back, models }, ...extra });
  const setRole = (
    role: "builder" | "reviewer",
    slot: "main" | "backup",
    cfg: Record<string, unknown>,
  ) => hub.handle(client, { type: "coordinator.setRole", role, slot, ...cfg } as never);
  const start = (over: Record<string, unknown> = {}) =>
    hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      model: "rapide",
      text: "Un",
      ...over,
    } as Parameters<Hub["createThread"]>[0]);
  const waitState = (id: string, state: "relief" | "wait") =>
    settled(hub, store, id, () => store.getThread(id)?.quota?.state === state);
  const waitClear = (id: string, on = hub) =>
    settled(on, store, id, () => !store.getThread(id)?.quota);
  const waitReply = (id: string, piece: string) =>
    settled(hub, store, id, () => replies(store.listItems(id)).some((t) => t.includes(piece)));
  const reopen = () => {
    const again = new Hub(store, new Agents({ demo: true }), hubOpts);
    cleanup.first(() => again.close());
    return again;
  };
  return {
    store,
    hub,
    client,
    projectId,
    spend,
    rules,
    fallback,
    setRole,
    start,
    waitState,
    waitClear,
    waitReply,
    reopen,
  };
}

describe("a thread whose quota runs out", () => {
  it("preserves planning through a cross-agent fallback, return and next prompt", async () => {
    const { hub, store, spend, fallback, start, waitReply, waitClear } = setup();
    await fallback([{ agentId: "demo-2", model: "precis" }]);
    const id = start();
    await hub.whenIdle(id);
    await hub.setSetting(id, "mode", "plan");
    await hub.setSetting(id, "effort", "haut");
    spend("rapide");
    hub.send(id, "Continue le plan");
    expect(await waitReply(id, "Mode plan (modèle precis")).toMatchObject({
      agentId: "demo-2",
      settings: { mode: "plan" },
      quota: { state: "relief" },
    });
    spend();
    await hub.quotaTick(Date.now() + 3 * HOUR);
    expect(await waitClear(id)).toMatchObject({
      agentId: "demo",
      settings: { mode: "plan", effort: "haut" },
    });
    hub.send(id, "Et la suite ?");
    await hub.whenIdle(id);
    expect(replies(store.listItems(id)).at(-1)).toContain("Mode plan (modèle rapide, effort haut");
  }, 30_000);

  it("skips same-family fallbacks for verifiers, propagates PlanUnavailable on same-agent fallback, and restores effort atomically when own.model is empty", async () => {
    const { hub, store, projectId, spend, fallback, start, waitReply, waitClear, reopen } = setup();
    // 1. Verifier separation: analyzer on claude-sonnet; verifier on demo/rapide must skip claude fallback and pick openai fallback.
    const mockModelAgent = (label: string, modelId: string, modelName: string) => {
      const script = path.join(cleanup.dir(`moonagentic-qr-${modelId}-`), "agent.mjs");
      writeFileSync(
        script,
        `import readline from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const opts = [{ id: "model", name: "Model", category: "model", type: "select", currentValue: ${JSON.stringify(modelId)}, options: [{ value: ${JSON.stringify(modelId)}, name: ${JSON.stringify(modelName)} }] }];
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "mock", version: "1.0.0" } } });
  else if (method === "session/new") send({ id, result: { sessionId: "s1", configOptions: opts } });
  else if (method === "session/prompt") {
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok:" + ${JSON.stringify(modelId)} } } } });
    send({ id, result: { stopReason: "end_turn" } });
  }
});`,
      );
      const id = hub.addCustomAgent({ name: label, command: process.execPath, args: [script] });
      store.setAgentModels(id, {
        current: modelId,
        models: [{ id: modelId, name: modelName }],
      });
      return id;
    };
    const claudeId = mockModelAgent("Claude Mock", "claude-sonnet", "Claude Sonnet");
    const openaiId = mockModelAgent("OpenAI Mock", "gpt-5", "GPT-5");
    const analyzerId = "analyzer-thread";
    store.addThread({
      id: analyzerId,
      projectId,
      title: "Analyse",
      agentId: claudeId,
      model: "claude-sonnet",
      status: "idle",
      permissionMode: "full",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await fallback([
      { agentId: claudeId, model: "claude-sonnet" },
      { agentId: openaiId, model: "gpt-5" },
    ]);
    spend("rapide");
    const verifierId = start({ verifies: analyzerId });
    expect(await waitReply(verifierId, "ok:gpt-5")).toMatchObject({
      agentId: openaiId,
      quota: { state: "relief", to: { agentId: openaiId, model: "gpt-5" } },
    });
    spend();

    // 2. Implicit own.model (""): atomic restore returns to original agent with saved effort after restart.
    const implicitId = start({ model: undefined });
    await hub.whenIdle(implicitId);
    await hub.setSetting(implicitId, "effort", "haut");
    store.updateThread(implicitId, {
      agentId: "demo-2",
      model: "precis",
      settings: { effort: "bas" },
      quota: {
        state: "relief",
        from: { agentId: "demo", model: "" },
        originalSettings: { effort: "haut" },
        to: { agentId: "demo-2", model: "precis" },
        since: Date.now() - HOUR,
        back: Date.now() - 1_000,
      },
    });
    const again = reopen();
    await again.recovered;
    await again.quotaTick(Date.now() + 3 * HOUR);
    expect(await waitClear(implicitId, again)).toMatchObject({
      agentId: "demo",
      settings: { effort: "haut" },
    });

    // 3. Same-agent fallback onto a model that drops plan mode propagates PlanUnavailable to thread.status="error".
    const noPlanScript = path.join(cleanup.dir("moonagentic-qr-noplan-"), "agent.mjs");
    writeFileSync(
      noPlanScript,
      `import readline from "node:readline";
let model = "with-plan";
let mode = "agent";
const opts = () => {
  const out = [{ id: "model", name: "Model", category: "model", type: "select", currentValue: model, options: [
    { value: "with-plan", name: "With Plan" },
    { value: "no-plan", name: "No Plan" },
  ] }];
  if (model === "with-plan") out.push({ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: mode, options: [
    { value: "agent", name: "Agent" },
    { value: "plan", name: "Plan" },
  ] });
  return out;
};
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "mock", version: "1.0.0" } } });
  else if (method === "session/new") send({ id, result: { sessionId: "s1", configOptions: opts() } });
  else if (method === "session/set_config_option") {
    if (params.configId === "model") model = params.value;
    else if (params.configId === "mode") mode = params.value;
    send({ id, result: { configOptions: opts() } });
  } else if (method === "session/prompt") {
    const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join(" ");
    const out = text.includes("QUOTA") ? "You've hit your limit · resets 3pm" : "ok";
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: out } } } });
    send({ id, result: { stopReason: "end_turn" } });
  }
});`,
    );
    const noPlanAgent = hub.addCustomAgent({
      name: "SameAgentPlanDrop",
      command: process.execPath,
      args: [noPlanScript],
    });
    await fallback([{ agentId: noPlanAgent, model: "no-plan" }]);
    const planId = start({ agentId: noPlanAgent, model: "with-plan", text: "Init" });
    await hub.whenIdle(planId);
    await hub.setSetting(planId, "mode", "plan");
    hub.send(planId, "QUOTA");
    await expect
      .poll(() => store.getThread(planId), { timeout: 15_000 })
      .toMatchObject({
        status: "error",
        error: expect.stringMatching(/mode plan/i),
      });
  }, 45_000);

  it("falls back, rejects quotaCancel on relief, returns on reset/archive/8-day expiry, and switches to wait", async () => {
    const { hub, store, client, spend, fallback, start, waitState, waitClear, waitReply } = setup();
    spend("rapide");
    await fallback();
    const id = start();
    const thread = await waitReply(id, "(modèle precis)");
    expect(thread).toMatchObject({
      status: "idle",
      model: "precis",
      quota: {
        state: "relief",
        from: { agentId: "demo", model: "rapide" },
        to: { agentId: "demo", model: "precis" },
      },
    });
    if (thread.quota?.state === "relief")
      expect(thread.quota.back).toBeGreaterThan(Date.now() + HOUR);
    expect(userTexts(store.listItems(id))).toEqual(["Un", RESUME_TEXT]);

    // quotaCancel is rejected while in relief; archive/unarchive keeps relief; early tick waits, post-reset returns.
    await expect(hub.handle(client, { type: "thread.quotaCancel", threadId: id })).rejects.toThrow(
      "modèle de secours",
    );
    await hub.handle(client, { type: "thread.setArchived", threadId: id, archived: true });
    await hub.quotaTick(Date.now() + 60_000);
    expect([store.getThread(id)?.model, store.getThread(id)?.quota?.state]).toEqual([
      "precis",
      "relief",
    ]);
    await hub.handle(client, { type: "thread.setArchived", threadId: id, archived: false });
    spend();
    await hub.quotaTick(Date.now() + 3 * HOUR);
    expect((await waitClear(id)).model).toBe("rapide");
    expect(userTexts(store.listItems(id))).toEqual(["Un", RESUME_TEXT]);

    // Past 8 days (9 days offline) returns even without clearing spent; quotaWait leaves relief for wait.
    spend("rapide");
    const id2 = start();
    await waitState(id2, "relief");
    await hub.quotaTick(Date.now() + 9 * 24 * HOUR);
    expect((await waitClear(id2)).model).toBe("rapide");

    const id3 = start();
    await waitState(id3, "relief");
    await hub.handle(client, { type: "thread.quotaWait", threadId: id3 });
    expect(store.getThread(id3)!).toMatchObject({
      model: "rapide",
      quota: { state: "wait", agentId: "demo", model: "rapide" },
    });
  });

  it("handles role backups, priority over project fallback, cross-agent handoff, no-cycle, and snapshot rules", async () => {
    const { hub, store, projectId, spend, fallback, setRole, start, waitReply, waitClear } =
      setup();
    spend("rapide");
    await setRole("builder", "main", { agentId: "demo", model: "rapide" });
    await setRole("builder", "backup", { agentId: "demo", model: "precis" });
    const bId = start({ work: "bug" });
    const bt = await waitReply(bId, "(modèle precis)");
    expect(bt.model).toBe("precis");
    expect(bt.quota).toMatchObject({
      state: "relief",
      from: { agentId: "demo", model: "rapide" },
      to: { agentId: "demo", model: "precis" },
      byRole: true,
    });
    spend();
    await hub.quotaTick(Date.now() + 3 * HOUR);
    expect((await waitClear(bId)).model).toBe("rapide");

    // Role backup `none` stops without relief; project fallback overrides role backup and hands off to demo-2.
    spend("rapide");
    await setRole("reviewer", "main", { agentId: "demo", model: "rapide" });
    await setRole("reviewer", "backup", { none: true });
    const rId = start({ work: "relecture" });
    const stopped = await settled(hub, store, rId, () =>
      ["error", "idle"].includes(store.getThread(rId)?.status ?? ""),
    );
    expect([stopped.quota, stopped.model]).toEqual([undefined, "rapide"]);

    await setRole("reviewer", "backup", { agentId: "demo", model: "precis" });
    await fallback([{ agentId: "demo-2", model: "precis" }], false);
    const second = start({ work: "relecture", text: "Deux" });
    const st = await waitReply(second, "(modèle precis)");
    expect(st).toMatchObject({ agentId: "demo-2", status: "idle" });
    expect(store.listItems(second).some((i) => i.kind === "handoff")).toBe(true);
    expect(st.quota).toBeUndefined();

    // All fallbacks spent -> snapshot exposes rules; with resume off, each fallback tried once without cycling.
    const chain = [
      { agentId: "demo", model: "precis" },
      { agentId: "demo-2", model: "rapide" },
    ];
    spend("rapide", "precis");
    await fallback(chain, false, { resume: true });
    expect(hub.snapshot().projects.find((p) => p.id === projectId)?.quota).toEqual({
      resume: true,
      fallback: { on: true, back: false, models: chain },
    });
    await fallback(chain, false, { resume: false });
    const cyc = start();
    const ct = await settled(
      hub,
      store,
      cyc,
      () => userTexts(store.listItems(cyc)).length >= 3 && !store.getThread(cyc)?.quota,
    );
    expect(userTexts(store.listItems(cyc))).toEqual(["Un", RESUME_TEXT, RESUME_TEXT]);
    expect(ct).toMatchObject({ agentId: "demo", model: "rapide" });
  });

  it("matches the thread's own model in roleBackupOf, not a spent project fallback", async () => {
    const { hub, store, setRole, fallback, spend, start } = setup();
    await setRole("reviewer", "main", { agentId: "demo", model: "rapide" });
    await setRole("reviewer", "backup", { agentId: "demo-2", model: "precis" });
    await fallback([{ agentId: "demo", model: "rapide" }], false);
    spend("rapide");
    const tDef = start({ model: undefined });
    await settled(hub, store, tDef, () => store.getThread(tDef)?.status === "idle");
    store.updateThread(tDef, {
      model: "rapide",
      quota: {
        state: "relief",
        from: { agentId: "demo", model: "" },
        to: { agentId: "demo", model: "rapide" },
        since: Date.now(),
      },
    });
    const roleBackupOf = (
      hub as unknown as {
        roleBackupOf: (t: unknown, own: { agentId: string; model: string }) => unknown;
      }
    ).roleBackupOf.bind(hub);
    expect(roleBackupOf(store.getThread(tDef), { agentId: "demo", model: "" })).toBeUndefined();
    expect(roleBackupOf(store.getThread(tDef), { agentId: "demo", model: "rapide" })).toMatchObject(
      { fallback: { models: [{ agentId: "demo-2", model: "precis" }] } },
    );
  });

  it("waits for reset, extends on live quota figures, falls back to wait when all spent, and clears on user message or delete", async () => {
    const a = setup();
    a.spend("rapide");
    await a.rules({ resume: true });
    const id = a.start();
    const w = await a.waitState(id, "wait");
    expect(w.status).toBe("error");
    expect(w.quota).toMatchObject({ state: "wait", agentId: "demo", model: "rapide" });
    const until = w.quota?.state === "wait" ? w.quota.until : undefined;
    expect(until).toBeGreaterThan(Date.now() + HOUR);
    a.spend();
    await a.hub.quotaTick(Date.now() + 60_000);
    expect(userTexts(a.store.listItems(id))).toEqual(["Un"]);
    await a.hub.quotaTick(until! + 2 * 60_000);
    const done = await a.waitReply(id, "(modèle rapide)");
    expect([done.status, done.quota, userTexts(a.store.listItems(id))]).toEqual([
      "idle",
      undefined,
      ["Un", RESUME_TEXT],
    ]);

    // User writing clears wait and leaves ordinary errors alone; delete forgets waiting thread.
    a.spend("rapide");
    const id2 = a.start();
    await a.waitState(id2, "wait");
    a.spend();
    a.hub.send(id2, "boom");
    await a.hub.whenIdle(id2);
    expect(a.store.getThread(id2)).toMatchObject({
      status: "error",
      error: expect.stringContaining("Le démo a planté exprès."),
    });
    expect(a.store.getThread(id2)!.quota).toBeUndefined();

    a.spend("rapide|You've hit your usage limit.");
    const id3 = a.start();
    await a.waitState(id3, "wait");
    const inner = a.hub as unknown as {
      quotaThreads: Set<string>;
      quotaRetryAt: Map<string, number>;
    };
    inner.quotaRetryAt.set(id3, Date.now());
    await a.hub.handle(a.client, { type: "thread.delete", requestId: "d1", threadId: id3 });
    expect([inner.quotaThreads.has(id3), inner.quotaRetryAt.has(id3)]).toEqual([false, false]);

    // All fallbacks spent with resume: true -> waits on own model after trying fallback once.
    a.spend("rapide", "precis");
    await a.fallback(PRECIS, true, { resume: true });
    const id4 = a.start();
    const t4 = await a.waitState(id4, "wait");
    expect(t4.model).toBe("rapide");
    expect(t4.quota).toMatchObject({ state: "wait", agentId: "demo", model: "rapide" });
    expect(userTexts(a.store.listItems(id4))).toEqual(["Un", RESUME_TEXT]);

    // Live quota reader showing 100% extends wait until resetsAt.
    const later = Date.now() + 5 * HOUR;
    const ext = setup({
      demo: async () => ({
        state: "ok",
        windows: [{ label: "Session de 5 h", short: "5 h", usedPercent: 100, resetsAt: later }],
        extras: [],
      }),
    });
    ext.spend("rapide");
    await ext.rules({ resume: true });
    const eId = ext.start();
    await ext.waitState(eId, "wait");
    await ext.hub.quotaTick(Date.now() + 3 * HOUR);
    expect(ext.store.getThread(eId)!.quota).toMatchObject({ state: "wait", until: later });
    expect(userTexts(ext.store.listItems(eId))).toEqual(["Un"]);
  });

  it("handles shutdown mid-fallback, cancel during quota read, and restart with unknown wait time", async () => {
    // Close right as setModel switches to fallback -> restart still remembers relief & returns.
    const s = setup();
    s.spend("rapide");
    await s.fallback();
    const real = s.hub.setModel.bind(s.hub);
    let closing: Promise<void> | undefined;
    (s.hub as unknown as { setModel: typeof s.hub.setModel }).setModel = async (id, model) => {
      await real(id, model);
      if (model === "precis") closing ??= s.hub.close();
    };
    const id1 = s.start();
    await vi.waitFor(() => expect(closing).toBeDefined(), { timeout: 12_000, interval: 20 });
    await closing;
    expect(s.store.getThread(id1)).toMatchObject({
      model: "precis",
      quota: { state: "relief", from: { agentId: "demo", model: "rapide" } },
    });
    const again = s.reopen();
    s.spend();
    await vi.waitFor(() =>
      expect((again as unknown as { quotaThreads: Set<string> }).quotaThreads.has(id1)).toBe(true),
    );
    await again.quotaTick(Date.now() + 3 * HOUR);
    expect((await s.waitClear(id1, again)).model).toBe("rapide");

    // Restart with no reset time does not start immediately on tick.
    const r = setup();
    r.spend("rapide|You've hit your usage limit.");
    await r.rules({ resume: true });
    const id2 = r.start();
    expect((await r.waitState(id2, "wait")).quota).not.toHaveProperty("until");
    await r.hub.close();
    const again2 = r.reopen();
    const watched = (again2 as unknown as { quotaThreads: Set<string> }).quotaThreads;
    await vi.waitFor(() => expect(watched.has(id2)).toBe(true));
    await again2.quotaTick(Date.now() + 60_000);
    await again2.whenIdle(id2);
    expect(userTexts(r.store.listItems(id2))).toEqual(["Un"]);

    // Cancelling wait while quota figures are being read prevents restart.
    let release = () => {};
    let reads = 0;
    const c = setup({
      demo: () =>
        ++reads === 1
          ? Promise.resolve({ state: "none", windows: [], extras: [] })
          : new Promise((res) => (release = () => res({ state: "none", windows: [], extras: [] }))),
    });
    c.spend("rapide");
    await c.rules({ resume: true });
    const id3 = c.start();
    await c.waitState(id3, "wait");
    c.spend();
    reads = 1;
    (c.hub as unknown as { quotas: { lastAsked: Map<string, number> } }).quotas.lastAsked.clear();
    const tick = c.hub.quotaTick(Date.now() + 3 * HOUR);
    await vi.waitFor(() => expect(reads).toBe(2));
    await c.hub.handle(c.client, { type: "thread.quotaCancel", threadId: id3 });
    release();
    await tick;
    await c.hub.whenIdle(id3);
    expect(userTexts(c.store.listItems(id3))).toEqual(["Un"]);
  });

  it("skips paused projects on quotaTick, resumes via auto mode preserving unread, and wakes on unpause", async () => {
    const p = setup();
    p.spend("rapide");
    await p.rules({ resume: true });
    const id = p.start();
    const waiting = await p.waitState(id, "wait");
    const until = waiting.quota?.state === "wait" ? waiting.quota.until : undefined;
    expect(until).toBeDefined();

    // Mark unread and pause the project before quota resets.
    p.store.updateThread(id, { unread: true });
    await p.hub.handle(p.client, {
      type: "project.setPaused",
      projectId: p.projectId,
      paused: true,
    });
    p.spend();

    // Even well after the reset time, a paused project's waiting thread must stay paused.
    await p.hub.quotaTick(until! + 2 * 60_000);
    expect(p.store.getThread(id)?.quota?.state).toBe("wait");
    expect(userTexts(p.store.listItems(id))).toEqual(["Un"]);

    // Move `until` to the past so unpausing immediately triggers quotaTick() -> resumeAuto().
    p.store.updateThread(id, {
      quota: {
        state: "wait",
        agentId: "demo",
        model: "rapide",
        since: Date.now() - 60_000,
        until: Date.now() - 120_000,
      },
    });
    await p.hub.handle(p.client, {
      type: "project.setPaused",
      projectId: p.projectId,
      paused: false,
    });
    const resumed = await p.waitReply(id, "(modèle rapide)");
    expect(resumed.status).toBe("idle");
    expect(resumed.quota).toBeUndefined();
    // Auto-resuming must NOT clear unread as if the user had written a message.
    expect(resumed.unread).toBe(true);
    expect(userTexts(p.store.listItems(id))).toEqual(["Un", RESUME_TEXT]);
  });

  it("preserves coordinator origin for reports and coordinatorContext on quota fallback/resume (#357/#375)", async () => {
    const s = setup();
    const coordId = s.hub.openCoordinator(s.projectId, "demo");
    s.spend("rapide");
    await s.fallback();

    // 1. Coordinator-opened thread hits quota, falls back, finishes -> coordinator gets result card.
    const tid = s.hub.createThread({
      projectId: s.projectId,
      agentId: "demo",
      model: "rapide",
      permissionMode: "full",
      text: "Travail coordonné",
      openedBy: coordId,
    });
    await s.waitReply(tid, "(modèle precis)");
    const resumeItem = s.store
      .listItems(tid)
      .findLast((i) => i.kind === "user" && i.text === RESUME_TEXT);
    expect(resumeItem).toMatchObject({ kind: "user", from: "coordinator" });
    await vi.waitFor(() => {
      const results = s.store
        .listItems(coordId)
        .filter((i) => i.kind === "result" && i.threadId === tid);
      expect(results.length).toBeGreaterThanOrEqual(1);
    });
    // 2. Coordinator thread itself hits quota and switches to fallback -> send receives coordinatorContext.
    const c = setup();
    const coord2 = c.hub.openCoordinator(c.projectId, "demo", "rapide");
    c.spend("rapide");
    await c.fallback();
    const contexts: Array<string | undefined> = [];
    const realSend = c.hub.send.bind(c.hub);
    vi.spyOn(c.hub, "send").mockImplementation((...args) => {
      if (args[0] === coord2 && args[5] === true) contexts.push(args[2]);
      return realSend(...args);
    });
    c.hub.send(coord2, "Un");
    await vi.waitFor(() => expect(contexts).toHaveLength(1), { timeout: 10_000 });
    expect(contexts[0]).toBeTruthy();
    expect(c.store.getThread(coord2)?.model).toBe("precis");
    await c.hub.cancel(coord2);
    await c.hub.whenIdle(coord2);
  });

  it("drains the next held thread when a running thread enters quota wait (#358/#376)", async () => {
    const s = setup();
    await s.hub.handle(s.client, { type: "coordinator.setParallel", parallel: 1 });
    const coordId = s.hub.openCoordinator(s.projectId, "demo");
    s.spend("rapide");
    await s.rules({ resume: true });

    const first = s.hub.createThread({
      projectId: s.projectId,
      agentId: "demo",
      model: "rapide",
      permissionMode: "full",
      text: "Premier fil",
      openedBy: coordId,
    });
    const second = s.hub.createThread({
      projectId: s.projectId,
      agentId: "demo",
      model: "precis",
      permissionMode: "full",
      text: "Second fil en file",
      openedBy: coordId,
      held: true,
    });
    expect(s.store.getThread(second)?.held).toBeTruthy();

    // First thread hits quota and waits -> frees slot -> second held thread must start automatically.
    await s.waitState(first, "wait");
    await vi.waitFor(() => expect(s.store.getThread(second)?.held).toBeUndefined(), {
      timeout: 10_000,
    });
    await s.waitReply(second, "(modèle precis)");
  });

  it("does not bounce back to an exhausted model on the next tick when reset time is unknown (#382)", async () => {
    const s = setup();
    // Quota error with NO reset time and no quota reader figures.
    s.spend("rapide|You've hit your usage limit.");
    await s.fallback();

    const id = s.start();
    const onFallback = await s.waitReply(id, "(modèle precis)");
    expect(onFallback.model).toBe("precis");
    expect(onFallback.quota).toMatchObject({ state: "relief" });

    // Even after a normal user follow-up on the fallback, a tick 30 s later must still keep
    // the thread on fallback until UNKNOWN_RESET_RETRY_MS elapses.
    s.hub.send(id, "Deux");
    await s.hub.whenIdle(id);
    await s.hub.quotaTick(Date.now() + 30_000);
    const { steps } = s.hub as unknown as { steps: Set<Promise<unknown>> };
    await Promise.all(steps);
    await s.hub.whenIdle(id);
    expect(s.store.getThread(id)?.model).toBe("precis");
    expect(s.store.getThread(id)?.quota?.state).toBe("relief");

    // Once the backoff window elapses and quota is back, it returns to its own model.
    s.spend();
    await s.hub.quotaTick(Date.now() + 2 * HOUR);
    expect((await s.waitClear(id)).model).toBe("rapide");
  });

  it("refuses sendAutoResume while a helper is active, guards runStep catch errors, and reports failed fallback to coordinator", async () => {
    // 1. sendAutoResume refuses when a helper is working in the thread's folder.
    const s = setup();
    const parentId = s.start({ text: "Bonjour" });
    await s.hub.whenIdle(parentId);
    const helperId = s.hub.createThread({
      projectId: s.projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Étape",
      parentId,
      role: "helper",
    });
    s.store.updateThread(parentId, { helper: helperId });
    const sendAutoResume = (
      s.hub as unknown as { sendAutoResume: (id: string) => void }
    ).sendAutoResume.bind(s.hub);
    expect(() => sendAutoResume(parentId)).toThrow(/autre agent fait une étape/);
    await s.hub.whenIdle(helperId);

    // 2. A fallback configured to an unknown model fails cleanly, reports failure to coordinator,
    //    and a storage error inside runStep cleanup does not trigger unhandledRejection.
    const f = setup();
    const coordId = f.hub.openCoordinator(f.projectId, "demo");
    f.spend("rapide");
    await f.rules({
      fallback: { on: true, back: false, models: [{ agentId: "demo", model: "inexistant" }] },
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const tid = f.hub.createThread({
        projectId: f.projectId,
        agentId: "demo",
        model: "rapide",
        permissionMode: "full",
        text: "Travaille",
        openedBy: coordId,
      });
      await vi.waitFor(() => expect(f.store.getThread(tid)?.status).toBe("error"), {
        timeout: 10_000,
      });
      const { steps } = f.hub as unknown as { steps: Set<Promise<unknown>> };
      await Promise.all(steps);
      await vi.waitFor(() => {
        const failedCard = f.store
          .listItems(coordId)
          .find((i) => i.kind === "result" && i.threadId === tid && i.failed);
        expect(failedCard).toBeDefined();
      });

      // 3. runStep catch cleanup throwing a DB error never produces unhandledRejection.
      const unhandled: unknown[] = [];
      const onUnhandled = (e: unknown) => unhandled.push(e);
      process.on("unhandledRejection", onUnhandled);
      const getSpy = vi.spyOn(f.store, "getThread").mockImplementation(() => {
        throw new Error("database or disk is full");
      });
      try {
        const qr = (
          f.hub as unknown as {
            quotaRelief: { runStep: (id: string, work: () => Promise<void>) => void };
          }
        ).quotaRelief;
        qr.runStep("ghost-thread", async () => {
          throw new Error("boom");
        });
        await Promise.all(steps);
        await new Promise((r) => setTimeout(r, 20));
        expect(unhandled).toEqual([]);
      } finally {
        getSpy.mockRestore();
        process.off("unhandledRejection", onUnhandled);
      }
    } finally {
      errSpy.mockRestore();
    }
  });
});

it("uses the live fallback policy in 25 read-only scenarios with role cascades, mixed units and unknown resets", async () => {
  const { hub, store, client, projectId, setRole, fallback } = setup();
  const original = { agentId: "demo", model: "rapide" };
  const spare = { agentId: "demo-2", model: "rapide" };
  const backup = { agentId: "demo", model: "precis" };
  await setRole("builder", "main", original);
  await setRole("builder", "backup", backup);
  const quotas = (
    hub as unknown as {
      quotas: {
        get: (id: string) => AgentQuota | undefined;
        refresh: (id: string) => Promise<void>;
      };
    }
  ).quotas;
  const refresh = vi.spyOn(quotas, "refresh");
  const cached = vi.spyOn(quotas, "get");
  for (let n = 0; n < 25; n++) {
    const known = n % 5 !== 0;
    const back = n % 2 === 0;
    const when = Date.now() + HOUR;
    const record = (id: string): AgentQuota | undefined =>
      !known
        ? undefined
        : {
            agentId: id,
            state: "ok",
            readAt: Date.now(),
            windows: [
              {
                label: "Semaine",
                short: "sem",
                usedPercent: (id === "demo" ? n % 3 === 0 : n % 4 === 0) ? 100 : 80,
                ...(n % 3 === 0 ? { resetsAt: when } : {}),
              },
            ],
            extras: [
              { label: "USD", value: "1" },
              { label: "EUR", value: "1.2" },
            ],
          };
    cached.mockImplementation(record);
    const list = [original, spare, backup].slice(0, 1 + (n % 3));
    await fallback(list, back, { resume: n % 2 === 1 });
    const before = hub.snapshot();
    const calls = refresh.mock.calls.length;
    await hub.handle(client, {
      type: "project.quotaPreview",
      projectId,
      requestId: "s" + n,
      unknown: !known,
    });
    const answer = client.last("quotaPreview");
    expect(answer.lines).toHaveLength(6);
    const builder = answer.lines.find((x) => x.label === "builder")!;
    expect(builder.primary).toEqual(original);
    const opts = {
      installed: () => true,
      quota: record,
      names: (_: string, m: string) => [m],
      now: answer.at,
    };
    const fallbackOf = (models: typeof list) =>
      nextFallback({ fallback: { on: true, back, models } }, original, opts);
    const listed = fallbackOf(list);
    const actual = builder.choices.filter((x) => !x.reason);
    expect(actual[0]?.ref).toEqual(listed ?? fallbackOf([backup]));
    expect(new Set(actual.map((x) => JSON.stringify(x.ref))).size).toBe(actual.length);
    if (actual.length) expect(actual[0]!.back).toBe(listed ? back : true);
    if (known) expect(builder.choices[0]!.extra).toEqual(["USD · 1", "EUR · 1.2"]);
    else expect(builder.choices.every((x) => x.quota === "unknown")).toBe(true);
    expect(builder.resume).toBe(n % 2 === 1);
    expect(builder.returnAt).toBe(known && n % 3 === 0 ? when : undefined);
    expect(refresh.mock.calls).toHaveLength(calls);
    expect(hub.snapshot().threads).toEqual(before.threads);
    expect(store.getProject(projectId)).toBeDefined();
  }
});
