import { spawn } from "node:child_process";
import { getEventListeners } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { discordNotices, discordWebhook, sameEntry, stateOf } from "../src/hermes.ts";
import * as HC from "../src/hermes-cli.ts";
import { HERMES_PATH, HERMES_TOOLS } from "../src/hermes-tools.ts";
import { createHttpServer } from "../src/http.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { APP_TOKEN, initGitRepo, soon, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const WEBHOOK = "https://discord.com/api/webhooks/123456/abc-DEF_9";
const BRIDGE = fileURLToPath(new URL("../src/hermes-bridge.ts", import.meta.url));
const SITE = "Site vitrine";
const MCP_KEY = "mcp_servers.moonagentic";
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b);
const has = (a: unknown, b: object) => expect(a).toMatchObject(b);
const race = <T>(p: Promise<T>, ms = 5_000) =>
  Promise.race([p, new Promise<string>((r) => setTimeout(() => r("toujours en attente"), ms))]);

function fakeHermes(root: string) {
  const configFile = path.join(root, "hermes-config.yaml");
  writeFileSync(configFile, "model:\n  default: gpt-6.2-sol\n  provider: openai-codex\n");
  const calls: string[][] = [];
  const config: Record<string, string> = {
    "model.default": "gpt-6.2-sol",
    "model.provider": "openai-codex",
  };
  const fail: { on?: string } = {};
  const mode = { old: false, gatewayUp: true };
  const hold: { on?: string; release?: () => void } = {};
  const run = async (args: string[]): Promise<HC.HermesRun> => {
    calls.push(args);
    const said = args.join(" ");
    if (hold.on && said.startsWith(hold.on)) {
      delete hold.on;
      await new Promise<void>((r) => (hold.release = r));
    }
    if (fail.on && said.startsWith(fail.on)) return { code: 1, out: "", err: "✗ Ça a raté.\n" };
    if (said === "config path") return { code: 0, out: `${configFile}\n`, err: "" };
    if (args[0] === "config" && args[1] === "set") {
      config[args[2]!] = args[3]!;
      return { code: 0, out: "✓ Set\n", err: "" };
    }
    if (said === "config get model --json") {
      const out = JSON.stringify({
        default: config["model.default"],
        provider: config["model.provider"],
      });
      return { code: 0, out, err: "" };
    }
    if (said === `config get ${MCP_KEY} --json`) {
      const v = config[MCP_KEY];
      return v === undefined
        ? { code: 1, out: "", err: "✗ Not set\n" }
        : { code: 0, out: mode.old ? JSON.stringify(v) : v, err: "" };
    }
    if (said === "gateway ensure --json --timeout 60") {
      return mode.gatewayUp
        ? { code: 0, out: '{"state":"running"}\n', err: "" }
        : { code: 1, out: '{"state":"stopped","message":"Discord refuse le jeton"}\n', err: "" };
    }
    if (said === "gateway restart --yes --detach")
      return { code: 0, out: "✓ Restarted\n", err: "" };
    return { code: 2, out: "", err: `inconnu : ${said}` };
  };
  return { configFile, calls, config, fail, mode, hold, run };
}

async function withHermes() {
  const root = cleanup.dir("moonagentic-hermes-");
  const dataDir = path.join(root, "data");
  mkdirSync(dataDir);
  initGitRepo(path.join(root, "site"));
  const store = new Store(":memory:");
  const posted: { url: string; body: Record<string, unknown> }[] = [];
  const cli = fakeHermes(root);
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
    hermesGatewayMs: 0,
    hermesPollMs: 20,
    dataDir,
    hermesRunner: cli.run,
    webhookSend: async (url, init) => {
      posted.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return { status: 204 };
    },
  });
  const server = createHttpServer({ hub, token: APP_TOKEN });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.first(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await hub.close();
    store.close();
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const projectId = hub.createProject(SITE, path.join(root, "site"));
  const cid = hub.openCoordinator(projectId, "demo");
  const client: Client = { send: () => undefined };
  const tokenFile = path.join(dataDir, "hermes-token");
  const token = () => readFileSync(tokenFile, "utf8").trim();
  const st = () => hub.hermes.status();
  const send = (msg: Record<string, unknown>) => hub.handle(client, msg as never);
  const set = (o: Record<string, unknown>) => send({ type: "hermes.set", requestId: "s", ...o });
  const setModel = (model: string) => send({ type: "hermes.setModel", requestId: "m", model });
  const cut = () => send({ type: "hermes.cut", requestId: "c" });
  const settled = () => hub.hermes.settled();
  const connect = async (wait = false) => {
    await send({ type: "hermes.connect", requestId: "r1" });
    if (wait) await settled();
  };
  const postWith = (bearer: string, body: unknown = { tool: "list_projects", args: {} }) =>
    fetch(`${origin}${HERMES_PATH}`, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}` },
      body: JSON.stringify(body),
    });
  const call = (tool: string, args: unknown = {}, headers: Record<string, string> = {}) =>
    fetch(`${origin}${HERMES_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token()}`,
        ...headers,
      },
      body: JSON.stringify({ tool, args }),
    });
  const res = async (tool: string, args: unknown = {}) => {
    const r = await call(tool, args);
    return { status: r.status, ...((await r.json()) as { result?: unknown; error?: string }) };
  };
  const ask = (message: string, project = SITE) => res("ask_coordinator", { project, message });
  const item = () => store.listItems(cid).find((i) => i.kind === "user" && i.from === "hermes");
  const cmds = () => cli.calls.map((c) => c.join(" "));
  const watch = async () => (await hub.hermes.watchGateway(), await settled());
  return {
    store,
    hub,
    origin,
    projectId,
    cid,
    posted,
    tokenFile,
    token,
    st,
    send,
    set,
    setModel,
    cut,
    settled,
    connect,
    postWith,
    call,
    res,
    ask,
    item,
    cmds,
    watch,
    cli,
  };
}

function spawnBridge(url: string, tokenFile: string) {
  const bridge = spawn(process.execPath, [BRIDGE, url, tokenFile], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  cleanup.add(() => void bridge.kill());
  const replies = new Map<number, Record<string, unknown>>();
  let rest = "";
  bridge.stdout.on("data", (chunk: Buffer) => {
    rest += chunk.toString("utf8");
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const m = JSON.parse(line) as { id: number } & Record<string, unknown>;
      replies.set(m.id, m);
    }
  });
  return async (id: number, method: string, params: unknown = {}) => {
    bridge.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    await soon(() => replies.has(id)).toBe(true);
    return replies.get(id)!;
  };
}

describe("Hermes · helpers purs", () => {
  it("parses models, webhooks, notices, runner errors, and sameEntry", async () => {
    const models: [string, unknown][] = [
      ["openai-codex:gpt-6.2-sol", { provider: "openai-codex", model: "gpt-6.2-sol" }],
      ["custom:local:qwen-2.5", { provider: "custom:local", model: "qwen-2.5" }],
      [
        "openrouter:anthropic/claude:beta",
        { provider: "openrouter", model: "anthropic/claude:beta" },
      ],
      ["gpt-6.2-sol", { model: "gpt-6.2-sol" }],
    ];
    for (const [inp, exp] of models) eq(HC.splitModel(inp), exp);
    eq(HC.modelOf('{"default":"x","provider":"auto"}'), { model: "x" });
    eq(HC.modelOf('{"model":"y","provider":"nous"}'), { provider: "nous", model: "y" });
    eq(HC.modelOf('"z"'), { model: "z" });
    eq(HC.modelOf("pas du json"), undefined);
    for (const ok of [WEBHOOK, "https://discordapp.com/api/webhooks/1/x"])
      eq(discordWebhook(ok), true);
    const badHooks = [
      "http://discord.com/api/webhooks/1/x",
      "https://discord.com.evil.io/api/webhooks/1/x",
      "https://discord.com:8443/api/webhooks/1/x",
      "https://discord.com/api/users/1",
      "pas une adresse",
    ];
    for (const bad of badHooks) expect(discordWebhook(bad), bad).toBe(false);
    const base = {
      id: "t",
      projectId: "p",
      title: "Formulaire de contact",
      status: "running",
      updatedAt: 0,
    } as never;
    const all = { done: true, waiting: true, prReady: true };
    const dn = (over: object, n = all) =>
      discordNotices(base, { ...(base as object), ...over } as never, n, "Site");
    eq(dn({ status: "idle" }), ["**Fil terminé** · Site\nFormulaire de contact"]);
    eq(dn({ status: "waiting" }), ["**Attend ta réponse** · Site\nFormulaire de contact"]);
    eq(dn({ status: "idle", kind: "coordinator" }), []);
    eq(dn({ status: "idle", parentId: "x" }), []);
    eq(dn({ status: "idle" }, { ...all, done: false }), []);
    const status = (checks: "none" | "passed", checkedHead = "") =>
      ({
        ...(base as object),
        status: "idle",
        pr: { number: 7, state: "open", checks, checkedHead, url: "https://github.com/o/r/pull/7" },
      }) as never;
    const green = status("passed", "a".repeat(40));
    for (const unknown of [status("none", "a".repeat(40)), status("passed")]) {
      eq(stateOf(unknown), "PR ouverte");
      eq(discordNotices(status("none"), unknown, all, "Site"), []);
      eq(discordNotices(unknown, green, all, "Site"), [
        "**PR #7 prête à fusionner** · Site\nFormulaire de contact\n<https://github.com/o/r/pull/7>",
      ]);
    }
    eq(discordNotices(green, green, all, "Site"), []);
    const want = {
      command: "C:\\App\\MoonAgentic.exe",
      args: [
        "C:\\App\\resources\\server\\src\\hermes-bridge.js",
        "http://127.0.0.1:4747",
        "C:\\Users\\Me\\AppData\\moon\\hermes-token",
      ],
      env: { ELECTRON_RUN_AS_NODE: "1" },
      timeout: 900,
      connect_timeout: 60,
    };
    const lowCmd = want.command.toLowerCase();
    const lowArgs = want.args.map((a) => a.toLowerCase());
    eq(sameEntry({ command: lowCmd, args: lowArgs, env: want.env }, want, "win32"), true);
    eq(sameEntry({ ...want, env: { ELECTRON_RUN_AS_NODE: "0" } }, want, "win32"), false);
    eq(sameEntry({ ...want, env: "invalid" }, want, "win32"), false);
    eq(sameEntry({ ...want, command: lowCmd }, want, "linux"), false);
    const cmd = await HC.hermesRunner("C:\\hermes\\hermes.cmd", "win32")(
      ["config", "set", MCP_KEY, '{"command": "node"}'],
      1000,
    );
    eq(cmd.code, 1);
    expect(HC.reason(cmd)).toContain("copie le réglage dans config.yaml");
    const timed = await HC.hermesRunner(process.execPath)(
      ["-e", "setTimeout(() => {}, 5000)"],
      300,
    );
    expect(timed.code).not.toBe(0);
    expect(HC.reason(timed)).toContain("délai dépassé");
  });
});

describe("Hermes · accès, réglages et outils", () => {
  it("gère Connecter/Couper, refuse navigateur/distant/GET, et expose la commande du pont", async () => {
    const h = await withHermes();
    eq(h.st().connected, false);
    for (const p of ["  moonagentic:", h.origin, h.tokenFile, "hermes-bridge.ts"])
      expect(h.st().config).toContain(p);
    eq((await h.postWith(APP_TOKEN)).status, 401);
    await h.connect();
    eq(h.st().connected, true);
    expect(JSON.stringify(h.store.getSetting("hermes", {}))).not.toContain(h.token());
    const listed = await h.res("list_projects");
    eq(listed.status, 200);
    eq(listed.result, [
      expect.objectContaining({ project: SITE, project_id: h.projectId, coordinator: true }),
    ]);
    eq((await h.postWith(APP_TOKEN)).status, 401);
    eq((await h.call("list_projects", {}, { origin: "https://evil.example" })).status, 403);
    eq((await h.call("list_projects", {}, { "x-forwarded-for": "100.64.0.2" })).status, 403);
    const getRes = await fetch(`${h.origin}${HERMES_PATH}`, {
      headers: { authorization: `Bearer ${h.token()}` },
    });
    eq(getRes.status, 405);
    const old = h.token();
    await h.cut();
    eq(h.st().connected, false);
    eq((await h.postWith(old)).status, 401);
  });

  it("relaye ask_coordinator, message_thread (non relayé) et remonte les erreurs", async () => {
    const h = await withHermes();
    await h.connect();
    const asked = await h.ask("/ouvre Refaire le logo", "site");
    const wantRes = {
      answer: "J'ai ouvert le fil « Refaire le logo ».",
      opened_threads: [{ thread_id: expect.any(String), title: "Refaire le logo" }],
    };
    eq(asked, { status: 200, result: wantRes });
    has(h.item(), { kind: "user", from: "hermes", text: "/ouvre Refaire le logo", relayed: true });
    has(h.st().log[0], { what: "Message au coordinateur", project: SITE });
    expect(h.st().lastSeen).toBeGreaterThan(0);
    has(await h.ask("boom"), { status: 400, error: expect.stringContaining("planté") });
    const h2 = await withHermes();
    await h2.connect();
    await h2.res("message_thread", { thread_id: h2.cid, message: "/fils" });
    await h2.hub.whenIdle(h2.cid);
    expect(h2.item()).toBeDefined();
    expect(h2.item()).not.toHaveProperty("relayed");
  });

  it("respecte réglages, ancien champ « plan », sous-fils, verrouillage et archivage", async () => {
    const h = await withHermes();
    const leg = { coordinators: false, threads: true, requests: true };
    h.store.setSetting("hermes", { allow: { ...leg, plan: true } });
    eq(h.hub.hermes.allow(), leg);
    eq(h.st().allow, leg);
    await h.set({ allow: { threads: false } });
    eq(h.hub.hermes.allow(), { coordinators: false, threads: false, requests: true });
    await h.connect();
    await h.set({ allow: { coordinators: false, threads: true, requests: false } });
    const rReq = await h.res("answer_request", { thread_id: h.cid, request_id: "x" });
    has(rReq, { status: 400, error: expect.stringContaining("répondre aux demandes") });
    has(await h.ask("Salut"), {
      status: 400,
      error: expect.stringContaining("écrire aux coordinateurs"),
    });
    eq((await h.res("message_thread", { thread_id: h.cid, message: "Porte" })).status, 400);
    eq(
      h.store.listItems(h.cid).some((i) => i.kind === "user"),
      false,
    );
    eq((await h.res("project_status", { project: SITE })).status, 200);
    const parent = h.store.getThread(h.cid)!;
    h.store.addThread({
      ...parent,
      id: "sous-fil",
      kind: undefined,
      parentId: "p",
      title: "Rev",
    } as never);
    eq((await h.res("message_thread", { thread_id: "sous-fil", message: "Salut" })).status, 400);
    has(await h.res("project_status", { project: "Inexistant" }), {
      status: 400,
      error: expect.stringContaining(SITE),
    });
    await h.set({ allow: { coordinators: true, requests: true } });
    const hub = h.hub as unknown as {
      pendingQuestions: () => unknown[];
      respondToQuestion: (...a: unknown[]) => void;
    };
    const [origP, origR] = [hub.pendingQuestions, hub.respondToQuestion];
    const answered: unknown[] = [];
    hub.pendingQuestions = () => [
      { threadId: "ailleurs", itemId: "q1", questions: [{ question: "?", options: ["a"] }] },
    ];
    hub.respondToQuestion = (...a) => void answered.push(a);
    const wrongQ = await h.res("answer_request", {
      thread_id: h.cid,
      request_id: "q1",
      answers: ["a"],
    });
    has(wrongQ, { status: 400, error: expect.stringContaining("n'attend plus") });
    eq(answered, []);
    hub.pendingQuestions = origP;
    hub.respondToQuestion = origR;
    has((await h.ask("Bonjour")).result as object, { waiting_for_user: true });
    type P = { permissions: { thread_id: string; request_id: string }[] };
    const perms = async () => ((await h.res("list_requests")).result as P).permissions;
    const [req] = await perms();
    has(req, { thread_id: h.cid, project: SITE });
    await h.send({
      type: "project.setArchived",
      requestId: "a1",
      projectId: h.projectId,
      archived: true,
    });
    expect(h.hub.snapshot().requests.map((r) => r.threadId)).toContain(h.cid);
    eq(await perms(), []);
    const ans = await h.res("answer_request", {
      thread_id: req!.thread_id,
      request_id: req!.request_id,
      option_id: "allow",
    });
    eq(ans.status, 400);
    eq((await h.res("list_projects")).result, []);
    eq((await h.res("project_status", { project: SITE })).status, 400);
    eq((await h.res("read_thread", { thread_id: h.cid })).status, 400);
    await h.send({
      type: "project.setArchived",
      requestId: "a2",
      projectId: h.projectId,
      archived: false,
    });
    h.hub.locks.setPin("123456");
    h.hub.locks.lock(h.projectId);
    eq((await h.res("project_status", { project: SITE })).status, 400);
    eq((await h.res("list_projects")).result, []);
  });

  it("n'empile pas d'écouteurs d'abort et rend la main si en attente ou archivé", async () => {
    const h = await withHermes();
    h.hub.hermes.connect();
    const stop = new AbortController();
    const p1 = h.hub.hermes.call(
      h.token(),
      "ask_coordinator",
      { project: SITE, message: "/ouvre Logo en 5 étapes" },
      stop.signal,
    );
    await new Promise((r) => setTimeout(r, 200));
    expect(getEventListeners(stop.signal, "abort").length).toBeLessThanOrEqual(1);
    stop.abort();
    await p1;
    const w = await withHermes();
    w.hub.hermes.connect();
    await w.send({ type: "thread.send", threadId: w.cid, text: "Regarde" });
    await soon(() => w.store.getThread(w.cid)!.status).toBe("waiting");
    const t0 = Date.now();
    const outW = await race(
      w.hub.hermes.call(w.token(), "ask_coordinator", { project: SITE, message: "/fils" }),
      6_000,
    );
    expect(outW).not.toBe("toujours en attente");
    expect(Date.now() - t0).toBeLessThan(6_000);
    has(outW, { waiting_for_user: true });
    const q = await withHermes();
    q.hub.hermes.connect();
    await q.send({ type: "thread.send", threadId: q.cid, text: "Travail en 5 étapes" });
    await soon(() => q.store.getThread(q.cid)!.status).toBe("running");
    const qCall = q.hub.hermes.call(q.token(), "ask_coordinator", {
      project: SITE,
      message: "/fils",
    });
    await soon(() => q.store.getThread(q.cid)!.queue?.length ?? 0).toBe(1);
    await q.send({ type: "coordinator.archive", requestId: "arch1", projectId: q.projectId });
    const outQ = await race(qCall);
    has(outQ, { waited_for_previous_turn: true });
    expect((outQ as { answer?: string }).answer).toContain("Ce projet a 1 fil.");
    const next = q.store
      .listThreads()
      .find((t) => t.projectId === q.projectId && t.kind === "coordinator")!;
    await q.hub.whenIdle(next.id);
    eq(q.store.getThread(next.id)?.queue ?? [], []);
    const a = await withHermes();
    a.hub.hermes.connect();
    const aCall = a.hub.hermes.call(a.token(), "ask_coordinator", {
      project: SITE,
      message: "Travail en 5 étapes",
    });
    await soon(() => a.store.getThread(a.cid)!.status).toBe("running");
    await soon(() => Boolean(a.item())).toBe(true);
    await a.send({ type: "coordinator.archive", requestId: "arch2", projectId: a.projectId });
    const outA = await race(aCall);
    has(outA, { archived: true });
    expect(outA).not.toHaveProperty("answer");
    expect(a.item()).toBeDefined();
    expect(a.item()).not.toHaveProperty("relayed");
  }, 30_000);
});

describe("Hermes · réglage, modèle, passerelle, Discord et pont MCP", () => {
  it("écrit config.yaml avec sauvegarde, relance, gère échec/réessai, concurrence et vieux Hermes", async () => {
    const h = await withHermes();
    const orig = readFileSync(h.cli.configFile, "utf8");
    await h.connect();
    has(h.st().setup, { what: "connect", state: "running" });
    await expect(h.send({ type: "hermes.install", requestId: "r2" })).rejects.toThrow("déjà");
    await h.settled();
    has(h.st().setup, { what: "connect", state: "done" });
    const entry = JSON.parse(h.cli.config[MCP_KEY]!) as {
      command: string;
      args: string[];
      timeout: number;
    };
    eq(entry.command, process.execPath);
    eq(entry.args, [expect.stringContaining("hermes-bridge.ts"), h.origin, h.tokenFile]);
    expect(entry.timeout).toBeGreaterThan(13 * 60);
    expect(h.cli.config[MCP_KEY]).not.toContain(h.token());
    eq(readFileSync(`${h.cli.configFile}${HC.BACKUP_SUFFIX}`, "utf8"), orig);
    eq(
      h.cli.calls.map((c) => c.slice(0, 3).join(" ")),
      [
        "config path",
        `config set ${MCP_KEY}`,
        `config get ${MCP_KEY}`,
        "gateway restart --yes",
        "config get model",
      ],
    );
    eq(h.cli.calls[3], ["gateway", "restart", "--yes", "--detach"]);
    const f = await withHermes();
    f.cli.fail.on = "gateway restart";
    await f.connect(true);
    has(f.st().setup, { state: "failed", error: expect.stringContaining("Ça a raté") });
    delete f.cli.fail.on;
    await f.send({ type: "hermes.install", requestId: "r2" });
    await f.settled();
    has(f.st().setup, { state: "done" });
    const old = await withHermes();
    old.cli.mode.old = true;
    await old.connect(true);
    has(old.st().setup, { state: "failed", error: expect.stringContaining("hermes update") });
    eq(
      old.cli.calls.some((c) => c[1] === "restart"),
      false,
    );
  });

  it("change le modèle, ignore lecture périmée, sépare modelSetup, et enchaîne Connecter", async () => {
    const h = await withHermes();
    await h.send({ type: "hermes.get" });
    await soon(() => h.st().model).toEqual({ provider: "openai-codex", model: "gpt-6.2-sol" });
    h.cli.calls.length = 0;
    await h.setModel("openrouter:anthropic/claude-sonnet-4");
    await h.settled();
    has(h.st().modelSetup, { what: "model", state: "done" });
    eq(h.st().setup, undefined);
    eq(
      h.cli.calls.filter((c) => c[1] === "set"),
      [
        ["config", "set", "model.provider", "openrouter"],
        ["config", "set", "model.default", "anthropic/claude-sonnet-4"],
      ],
    );
    eq(h.cli.calls.at(-2), ["gateway", "restart", "--yes", "--detach"]);
    await soon(() => h.st().model).toEqual({
      provider: "openrouter",
      model: "anthropic/claude-sonnet-4",
    });
    h.cli.hold.on = "config get model";
    // @ts-expect-error -- reset throttle for test.
    h.hub.hermes.modelReadAt = 0;
    const oldRead = h.hub.hermes.readModel();
    await soon(() => !!h.cli.hold.release).toBe(true);
    eq(h.st().model?.model, "anthropic/claude-sonnet-4");
    const rel = h.cli.hold.release!;
    h.cli.hold.release = undefined;
    await h.setModel("nous:hermes-5");
    await h.settled();
    await soon(() => h.st().model).toEqual({ provider: "nous", model: "hermes-5" });
    h.cli.config["model.default"] = "gpt-6.2-sol";
    rel();
    await oldRead;
    eq(h.st().model, { provider: "nous", model: "hermes-5" });
    const sep = await withHermes();
    sep.cli.fail.on = "config set model.default";
    await sep.setModel("nous:hermes-5");
    await sep.settled();
    has(sep.st().modelSetup, { state: "failed" });
    eq(sep.st().setup, undefined);
    delete sep.cli.fail.on;
    await sep.connect(true);
    has(sep.st().setup, { state: "done" });
    has(sep.st().modelSetup, { state: "failed" });
    await sep.cut();
    eq(sep.st().setup, undefined);
    const q = await withHermes();
    q.cli.hold.on = "gateway restart";
    await q.setModel("nous:hermes-5");
    await soon(() => !!q.cli.hold.release).toBe(true);
    await q.connect();
    has(q.st().setup, { state: "running" });
    q.cli.hold.release!();
    await q.settled();
    expect(q.cli.config[MCP_KEY]).toContain("hermes-bridge");
    has(q.st().setup, { state: "done" });
    has(q.st().modelSetup, { state: "done" });
  });

  it("attend close, répare entrées absentes/périmées et surveille la passerelle", async () => {
    const h = await withHermes();
    h.store.setSetting("hermes", { setup: { what: "connect", state: "running", at: 1 } });
    eq(h.st().setup, undefined);
    h.store.setSetting("hermes", {});
    await h.hub.hermes.watchGateway();
    eq(h.st().gateway, undefined);
    h.cli.hold.on = "gateway restart";
    await h.connect();
    await soon(() => !!h.cli.hold.release).toBe(true);
    eq(h.store.getSetting<{ setup?: unknown }>("hermes", {}).setup, undefined);
    let closed = false;
    const closing = h.hub.close().then(() => (closed = true));
    await new Promise((r) => setTimeout(r, 50));
    eq(closed, false);
    h.cli.hold.release!();
    await closing;
    has(h.store.getSetting<{ setup?: unknown }>("hermes", {}).setup, { state: "done" });
    const g = await withHermes();
    await g.connect(true);
    g.cli.calls.length = 0;
    await g.watch();
    eq(g.cmds(), [`config get ${MCP_KEY} --json`, "gateway ensure --json --timeout 60"]);
    has(g.st().gateway, { running: true });
    g.cli.mode.gatewayUp = false;
    await g.send({ type: "hermes.gateway", requestId: "g1" });
    has(g.st().gateway, { running: false, reason: "Discord refuse le jeton" });
    g.cli.mode.gatewayUp = true;
    await g.send({ type: "hermes.gateway", requestId: "g2" });
    has(g.st().gateway, { running: true });
    const r = await withHermes();
    await r.connect(true);
    delete r.cli.config[MCP_KEY];
    r.cli.calls.length = 0;
    r.cli.fail.on = `config get ${MCP_KEY}`;
    await r.watch();
    eq(
      r.cli.calls.some((c) => c[1] === "set" || c[1] === "restart"),
      false,
    );
    has(r.st().setup, { state: "done" });
    delete r.cli.fail.on;
    r.cli.calls.length = 0;
    await r.watch();
    expect(r.cli.config[MCP_KEY]).toContain("hermes-bridge");
    expect(r.cmds()).toContain("gateway restart --yes --detach");
    r.cli.calls.length = 0;
    await r.hub.hermes.watchGateway();
    eq(r.cmds(), ["gateway ensure --json --timeout 60"]);
    const s = await withHermes();
    await s.connect(true);
    const ent = JSON.parse(s.cli.config[MCP_KEY]!) as { args: string[] };
    ent.args[0] = "C:\\ailleurs\\server\\src\\hermes-bridge.ts";
    s.cli.config[MCP_KEY] = JSON.stringify(ent);
    await s.watch();
    expect(s.cli.config[MCP_KEY]).not.toContain("ailleurs");
    const c = await withHermes();
    await c.connect(true);
    delete c.cli.config[MCP_KEY];
    c.cli.calls.length = 0;
    c.cli.hold.on = `config get ${MCP_KEY}`;
    const pending = c.hub.hermes.watchGateway();
    await soon(() => !!c.cli.hold.release).toBe(true);
    c.hub.hermes.close();
    c.cli.hold.release!();
    await pending;
    await c.settled();
    eq(c.cmds(), [`config get ${MCP_KEY} --json`]);
  });

  it("gère le webhook Discord, les avis de fin de fil et le pont MCP stdio", async () => {
    const h = await withHermes();
    await expect(h.set({ webhook: "https://x.io/a" })).rejects.toThrow("webhook Discord");
    await h.set({ webhook: WEBHOOK });
    eq(h.st().webhook, true);
    expect(JSON.stringify(h.st())).not.toContain("abc-DEF_9");
    await h.send({ type: "hermes.test", requestId: "r2" });
    const wantBody = { username: "MoonAgentic", allowed_mentions: { parse: [] } };
    eq(h.posted, [
      expect.objectContaining({ url: WEBHOOK, body: expect.objectContaining(wantBody) }),
    ]);
    await h.send({
      type: "thread.create",
      requestId: "t1",
      projectId: h.projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Bonjour",
    });
    const findW = () =>
      h.store.listThreads().find((t) => t.projectId === h.projectId && t.kind !== "coordinator");
    await soon(() => Boolean(findW())).toBe(true);
    const work = findW()!;
    await h.hub.whenIdle(work.id);
    const msgs = () => h.posted.map((p) => String(p.body.content));
    await soon(msgs).toContainEqual(expect.stringContaining(`**Fil terminé** · ${SITE}`));
    const count = h.posted.length;
    await h.set({ notify: { done: false } });
    await h.send({ type: "thread.send", threadId: work.id, text: "Encore" });
    await h.hub.whenIdle(work.id);
    await new Promise((r) => setTimeout(r, 200));
    eq(
      h.posted.slice(count).some((p) => String(p.body.content).includes("Fil terminé")),
      false,
    );
    await h.set({ webhook: null });
    eq(h.st().webhook, false);
    await h.connect();
    const ask = spawnBridge(h.origin, h.tokenFile);
    type ToolRes = { content: { text: string }[]; isError?: boolean };
    const init = await ask(1, "initialize", { protocolVersion: "2025-06-18" });
    has(init.result as object, { serverInfo: { name: "moonagentic" } });
    const tools = (await ask(2, "tools/list")).result as { tools: { name: string }[] };
    eq(
      tools.tools.map((t) => t.name),
      HERMES_TOOLS.map((t) => t.name),
    );
    const lp = { name: "list_projects", arguments: {} };
    const listed = (await ask(3, "tools/call", lp)).result as ToolRes;
    eq(listed.isError, undefined);
    expect(listed.content[0]!.text).toContain(SITE);
    const bad = await ask(4, "tools/call", { name: "rm_rf", arguments: {} });
    has(bad.error as object, { code: -32602 });
    const ask404 = spawnBridge(`${h.origin}/rien`, h.tokenFile);
    const nf = (await ask404(1, "tools/call", lp)).result as ToolRes;
    expect(nf.content[0]!.text).not.toContain("JSON");
    expect(nf.content[0]!.text).toMatch(/\d{3}/);
    await h.cut();
    const ref = (await ask(5, "tools/call", lp)).result as ToolRes;
    eq(ref.isError, true);
    expect(ref.content[0]!.text).toContain("Connecter Hermes");
  });
});
