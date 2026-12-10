// What used to stop the whole server, and every agent at work with it (audit of 2026-11-25:
// N2, N3, N12, N18, N21, N22): a write the database refuses, an agent that leaves the
// protocol, saved values the server did not write, a stray line from Codex.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { ClientMessage, Item, ServerMessage, Thread } from "@moonagentic/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { Agents } from "../src/agents.ts";
import { DiagnosticsMonitor } from "../src/diagnostics.ts";
import { Hub } from "../src/hub.ts";
import { ProjectLocks } from "../src/locks.ts";
import { askCodex } from "../src/quotas.ts";
import { AgentSession } from "../src/session.ts";
import { Store, storageTrouble } from "../src/store.ts";
import { diskFullError, initGitRepo, TestClient, useCleanup } from "./helpers.ts";

const SERVER = fileURLToPath(new URL("../src/server.ts", import.meta.url));
const cleanup = useCleanup();
afterEach(() => vi.restoreAllMocks());

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const tmp = () => cleanup.dir("moonagentic-up-");

function setup(
  opts: { seed?: (store: Store, dir: string) => void; ownProject?: boolean; disk?: boolean } = {},
) {
  const { seed, ownProject = true, disk = false } = opts;
  const dir = tmp();
  mkdirSync(path.join(dir, ".home"));
  const file = path.join(dir, "state.sqlite");
  const store = new Store(disk ? file : ":memory:");
  seed?.(store, dir);
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(dir, ".worktrees"),
    homeDir: path.join(dir, ".home"),
    storageRetryMs: 40,
    prWatchMs: 0,
  });
  const screen = new TestClient();
  hub.connect(screen);
  const projectId = ownProject ? hub.createProject("demo", dir) : "";
  cleanup.first(async () => {
    await hub.close();
    store.close();
  });
  const run = (text: string, extra: Partial<Parameters<Hub["createThread"]>[0]> = {}) =>
    hub.createThread({ projectId, agentId: "demo", permissionMode: "full", text, ...extra });
  const act = (msg: ClientMessage, as: TestClient = screen) => hub.handle(as, msg);
  const waitClear = () => expect.poll(() => screen.storage.at(-1), { timeout: 5_000 }).toBeNull();
  return { dir, file, store, hub, screen, projectId, run, act, waitClear };
}

/** What nothing caught while `work` ran: what `server.ts` takes for a crash, and stops on. */
async function escaped(work: () => Promise<void>): Promise<string[]> {
  const seen: string[] = [];
  const note = (e: unknown) => seen.push(e instanceof Error ? e.message : `${e}`);
  process.on("unhandledRejection", note);
  process.on("uncaughtException", note);
  try {
    await work();
    await sleep(50);
  } finally {
    process.off("unhandledRejection", note);
    process.off("uncaughtException", note);
  }
  return seen;
}

/** Another program holding the database: its writes are refused until `release`. */
function hold(file: string): () => void {
  const other = new DatabaseSync(file);
  other.exec("PRAGMA busy_timeout = 2000; BEGIN IMMEDIATE");
  return () => {
    other.exec("ROLLBACK");
    other.close();
  };
}

/** Spawns a separate Node process that holds a write lock on `file` for `holdMs`. */
async function holdFromChild(file: string, holdMs = 350): Promise<void> {
  const script = `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.argv[1]); db.exec("BEGIN IMMEDIATE"); console.log("tenu"); setTimeout(() => { db.exec("ROLLBACK"); db.close(); }, ${holdMs});`;
  const other = spawn(process.execPath, ["-e", script, file], {
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  cleanup.first(() => other.kill());
  await new Promise<void>((held, failed) => {
    other.stdout.once("data", () => held());
    other.once("exit", () => failed(new Error("L'autre programme n'a pas pris la base.")));
  });
}

/** Custom ACP agent: arg 1 picks protocol deviations; last `TOUR:<name>` picks turn; arg 2 logs PIDs. */
function strayAgent(dir: string): string {
  const file = path.join(dir, "stray-agent.mjs");
  const src = [
    `import { appendFileSync } from "node:fs"; import { createInterface } from "node:readline";`,
    `const [, , mode, pids] = process.argv; if (pids) appendFileSync(pids, process.pid + "\\n");`,
    `const out = (m) => new Promise((d) => { const l = JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n"; if (process.stdout.write(l)) d(); else process.stdout.once("drain", d); });`,
    `const upd = (u) => out({ method: "session/update", params: { sessionId: "s1", update: u } });`,
    `const say = (text) => upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });`,
    `const sleep = (ms) => new Promise((d) => setTimeout(d, ms));`,
    `const model = (cur, opts) => ({ id: "model", name: "Modèle", category: "model", type: "select", currentValue: cur, options: opts ?? [{ value: "m1", name: "M1" }, { value: "m2", name: "M2" }] });`,
    `const asked = new Map(); let asks = 1000;`,
    `const ask = (method, params) => new Promise((ans) => { const id = ++asks; asked.set(id, ans); void out({ id, method, params }); });`,
    `createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", async (line) => {`,
    `  const { id, method, params, result } = JSON.parse(line);`,
    `  if (!method && asked.has(id)) { asked.get(id)(result); asked.delete(id); return; }`,
    `  if (method === "initialize") await out({ id, result: { protocolVersion: 1, agentCapabilities: {} } });`,
    `  else if (method === "session/new") {`,
    `    const configOptions = mode === "mauvais-depart" ? [12, { id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: "high", options: ["low", "high"] }, { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "ask", options: [{ value: "ask", name: "Demander" }] }, model("m1")] : mode === "categorie-objet" ? [{ id: "drole", name: "Drôle", category: { toString: 1, valueOf: 1 }, type: "select", currentValue: "a", options: [{ value: "a", name: "A" }] }, model("m1")] : [model("m1")];`,
    `    await out({ id, result: { sessionId: mode === "id-bizarre" ? true : "s1", configOptions } });`,
    `  } else if (method === "session/set_config_option") {`,
    `    const ans = mode === "mauvais-changement" ? model(params.value, ["m1", "m2"]) : model(params.value);`,
    `    await out({ id, result: { configOptions: mode === "options-objet" ? {} : mode === "options-nombre" ? 42 : [ans] } });`,
    `  } else if (method === "session/prompt") {`,
    `    const text = params.prompt.map((b) => b.text ?? "").join("\\n"); const turn = [...text.matchAll(/TOUR:(\\S+)/g)].at(-1)?.[1];`,
    `    if (turn === "ligne-34mo") { await say("x".repeat(34 * 1024 * 1024)); await sleep(80); }`,
    `    else if (turn === "lent") { for (let w = 1; w <= 30; w++) { await say("mot" + w + " "); await sleep(90); } }`,
    `    else if (turn === "alpha-beta-gamma") { await say("ALPHA "); await sleep(140); await say("BETA "); await sleep(140); await upd({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Lecture", kind: "read", status: "in_progress" }); await sleep(140); await say("GAMMA"); await sleep(140); }`,
    `    else if (turn === "permission") { await say("Je demande. "); const answer = await ask("session/request_permission", { sessionId: "s1", toolCall: { toolCallId: "t2", title: "Écrire", kind: "edit", status: "pending" }, options: [{ optionId: "oui", name: "Oui", kind: "allow_once" }] }); await say("Réponse : " + (answer?.outcome?.optionId ?? "aucune") + "."); }`,
    `    else if (turn === "outil-puis-suite") { await upd({ sessionUpdate: "tool_call", toolCallId: "t3", title: "Vérif", kind: "read", status: "in_progress" }); await sleep(60); await say("Debut "); await sleep(60); await upd({ sessionUpdate: "tool_call_update", toolCallId: "t3", status: "completed" }); await sleep(60); await say("suite"); await sleep(60); }`,
    `    else if (turn === "echo-contexte") { await say(text.includes("MEMOIRE_SECRETE") && text.includes("Bonjour.") ? "VU_MEMOIRE_ET_HISTORIQUE" : "OUBLIE"); }`,
    `    else if (turn === "repos-34mo") { await say("Bonjour."); await out({ id, result: { stopReason: "end_turn" } }); await sleep(60); await say("x".repeat(34 * 1024 * 1024)); return; }`,
    `    else await say("Bonjour.");`,
    `    await out({ id, result: { stopReason: "end_turn" } });`,
    `  } else if (id !== undefined && method) await out({ id, error: { code: -32601, message: "inconnu" } });`,
    `});`,
  ].join("\n");
  writeFileSync(file, src);
  return file;
}

const addStray = (hub: Hub, dir: string, name: string, mode = "", pids?: string) =>
  hub.addCustomAgent({
    name,
    command: process.execPath,
    args: [strayAgent(dir), mode, ...(pids ? [pids] : [])],
  });

const agentText = (items: Item[]) =>
  items.flatMap((i) => (i.kind === "agent" ? [i.text] : [])).join("");

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("a write the database refuses", () => {
  it("waits for another program holding the database (normal and pre-WAL open)", async () => {
    const file1 = path.join(tmp(), "state.sqlite");
    const store1 = new Store(file1);
    cleanup.first(() => store1.close());
    await holdFromChild(file1);
    const started = Date.now();
    store1.setSetting("note", "écrite");
    expect(Date.now() - started).toBeGreaterThan(100);
    expect(store1.getSetting("note", "")).toBe("écrite");

    const file2 = path.join(tmp(), "wal.sqlite");
    const before = new DatabaseSync(file2);
    before.exec("PRAGMA journal_mode = DELETE; CREATE TABLE autre (x)");
    before.close();
    await holdFromChild(file2);
    const store2 = new Store(file2);
    cleanup.first(() => store2.close());
    expect(store2.db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
  });

  it("classifies disk-full, locked, unopenable, and ordinary SQLite errors accurately", () => {
    const file = path.join(tmp(), "state.sqlite");
    const store = new Store(file);
    cleanup.first(() => store.close());
    const catchErr = (fn: () => void) => {
      try {
        fn();
      } catch (e) {
        return e;
      }
      return undefined;
    };
    expect(storageTrouble(diskFullError())).toBe("Disque plein");

    store.waitOnHold(false);
    const release = hold(file);
    const locked = catchErr(() => store.setSetting("note", "refusée"));
    release();
    expect(storageTrouble(locked)).toBe("Base verrouillée par un autre programme");

    const mistake = catchErr(() => store.db.exec("SELECT rien FROM nulle_part"));
    expect(mistake).toBeInstanceOf(Error);
    expect(storageTrouble(mistake)).toBeUndefined();
    expect(storageTrouble(new Error("database or disk is full"))).toBeUndefined();
    expect(
      storageTrouble(catchErr(() => new DatabaseSync(path.join(tmp(), "absent", "state.sqlite")))),
    ).toBe("Écriture impossible sur le disque");

    const { page_count: pages } = store.db.prepare("PRAGMA page_count").get() as {
      page_count: number;
    };
    store.db.exec(`PRAGMA max_page_count = ${pages}`);
    const txFail = catchErr(() =>
      store.transaction(() => store.setSetting("gros", "x".repeat(4_000_000))),
    );
    expect((txFail as Error).message).toMatch(/database or disk is full/);
    expect(storageTrouble(txFail)).toBe("Disque plein");
  });

  it("answers, then stops its agent, when the database refuses to note the agent works", async () => {
    const { dir, store, hub, run } = setup();
    const pids = path.join(dir, "pids.txt");
    writeFileSync(pids, "");
    const agentId = addStray(hub, dir, "Vérifié", "", pids);
    const write = store.setSetting.bind(store);
    store.setSetting = (key, value) => {
      if (key === "agentChecks") throw diskFullError();
      write(key, value);
    };
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    let threadId = "";
    const seen = await escaped(async () => {
      threadId = run("bonjour", { agentId });
      await hub.whenIdle(threadId);
    });
    expect(seen).toEqual([]);
    expect(store.getThread(threadId)?.status).toBe("idle");
    await expect
      .poll(() => agentText(store.listItems(threadId)), { timeout: 5_000 })
      .toBe("Bonjour.");
    await hub.close();
    const started = readFileSync(pids, "utf8").split("\n").filter(Boolean).map(Number);
    expect(started.length).toBeGreaterThan(0);
    for (const pid of started)
      await expect.poll(() => isRunning(pid), { timeout: 10_000 }).toBe(false);
  }, 20_000);

  it("ends the turn on the screens, tells them, and writes its end once writes pass again", async () => {
    const { store, hub, screen, run, waitClear } = setup();
    const write = store.updateThread.bind(store);
    let full = false;
    let threadId = "";
    const seen = await escaped(async () => {
      threadId = run("bonjour");
      full = true;
      store.updateThread = (id, patch) => {
        if (full && id === threadId && patch.status) throw diskFullError();
        return write(id, patch);
      };
      await expect.poll(() => hub.runningTurnCount, { timeout: 10_000 }).toBe(0);
    });
    expect(seen).toEqual([]);
    expect(screen.storage).toEqual(["Disque plein : plus rien n'est enregistré"]);
    expect(store.getThread(threadId)?.status).toBe("running");
    expect(screen.states(threadId).at(-1)).toBe("idle");
    const late = hub.snapshot();
    expect(late.storageError).toBe("Disque plein : plus rien n'est enregistré");
    expect(late.threads.find((t) => t.id === threadId)?.status).toBe("idle");

    full = false;
    await waitClear();
    expect(store.getThread(threadId)?.status).toBe("idle");
    expect(hub.snapshot().storageError).toBeUndefined();
  });

  it("keeps an agent's text the database refused, and writes it once writes pass again", async () => {
    const { store, hub, screen, run, waitClear } = setup();
    const write = store.putItem.bind(store);
    let full = true;
    store.putItem = (threadId, item) => {
      if (full && item.kind === "agent" && item.text.length > 20) throw diskFullError();
      return write(threadId, item);
    };
    let threadId = "";
    const seen = await escaped(async () => {
      threadId = run("/flux");
      await hub.whenIdle(threadId);
    });
    expect(seen).toEqual([]);
    expect(screen.storage).toEqual(["Disque plein : plus rien n'est enregistré"]);
    expect(agentText(store.listItems(threadId)).length).toBeLessThanOrEqual(20);

    full = false;
    await waitClear();
    const kept = agentText(store.listItems(threadId));
    expect(kept).toContain("## Partie 1");
    expect(kept).toContain("## Partie 12");
  });

  it("answers what a screen asked with what happened, in the user's words", async () => {
    const { store, screen, projectId, act } = setup();
    const write = store.setSetting.bind(store);
    store.setSetting = (key, value) => {
      if (key === "pinnedProjects") throw diskFullError();
      return write(key, value);
    };
    await expect(act({ type: "project.setPinned", projectId, pinned: true })).rejects.toThrow(
      "Disque plein : rien n'a été enregistré.",
    );
    expect(screen.storage).toEqual(["Disque plein : plus rien n'est enregistré"]);
  });
});

/** A real `server.ts` on a data folder, and one screen connected to it. */
async function realServer(dataDir: string) {
  const child: ChildProcess = spawn(
    process.execPath,
    [SERVER, "--demo", "--data-dir", dataDir, "--port", "0", "--host", "127.0.0.1"],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  cleanup.first(() => child.kill());
  let output = "";
  const [, host, token] = await new Promise<RegExpMatchArray>((ready, failed) => {
    const read = (c: Buffer) => {
      output += c.toString();
      const line = output.match(/MoonAgentic est prêt : http:\/\/([^/]+)\/#token=(\S+)/);
      if (line) ready(line);
    };
    child.stdout!.on("data", read);
    child.stderr!.on("data", read);
    child.once("exit", () => failed(new Error(`Le serveur n'a pas démarré :\n${output}`)));
  });
  const res = await fetch(`http://${host}/api/ws-ticket`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  const { ticket } = (await res.json()) as { ticket: string };
  const socket = new WebSocket(`ws://${host}/ws?ticket=${ticket}`);
  cleanup.first(() => socket.terminate());
  const messages: ServerMessage[] = [];
  socket.on("message", (data) => messages.push(JSON.parse(String(data)) as ServerMessage));
  await new Promise<void>((opened, failed) => {
    socket.once("open", () => opened());
    socket.once("error", failed);
  });
  let asked = 0;
  const create = async (message: Record<string, unknown>): Promise<string> => {
    const requestId = `r${++asked}`;
    socket.send(JSON.stringify({ ...message, requestId }));
    let id: string | undefined;
    await expect
      .poll(
        () => {
          const a = messages.find(
            (m) => (m.type === "created" || m.type === "error") && m.requestId === requestId,
          );
          if (a?.type === "error") throw new Error(a.message);
          return (id = a?.type === "created" ? a.id : undefined);
        },
        { timeout: 10_000 },
      )
      .toBeTruthy();
    return id!;
  };
  return { child, messages, create, output: () => output };
}

describe("a real server whose database another program holds while an agent works", () => {
  it("stays up, says so, and loses neither the answer nor the end of the turn", async () => {
    const dataDir = tmp();
    const project = tmp();
    const { child, messages, create, output } = await realServer(dataDir);
    const projectId = await create({ type: "project.create", name: "Projet", path: project });
    const agentId = await create({
      type: "agent.addCustom",
      agent: { name: "Agent lent", command: process.execPath, args: [strayAgent(project), ""] },
    });
    const threadId = await create({
      type: "thread.create",
      projectId,
      agentId,
      permissionMode: "full",
      text: "TOUR:lent",
    });
    const storage = () => messages.flatMap((m) => (m.type === "storage" ? [m.error] : []));
    const states = () =>
      messages.flatMap((m) => (m.type === "thread" && m.thread.id === threadId ? [m.thread] : []));
    await expect
      .poll(() => messages.some((m) => m.type === "append" && m.threadId === threadId), {
        timeout: 15_000,
      })
      .toBe(true);

    const release = hold(path.join(dataDir, "state.sqlite"));
    try {
      await expect
        .poll(storage, { timeout: 15_000 })
        .toEqual(["Base verrouillée par un autre programme : plus rien n'est enregistré"]);
      await expect.poll(() => states().at(-1)?.status, { timeout: 15_000 }).toBe("idle");
    } finally {
      release();
    }
    await expect.poll(() => storage().at(-1), { timeout: 15_000 }).toBeNull();

    expect(child.exitCode).toBeNull();
    expect(output()).not.toMatch(/Erreur imprévue/);
    const saved = new DatabaseSync(path.join(dataDir, "state.sqlite"), { readOnly: true });
    const thread = saved.prepare("SELECT status, error FROM threads WHERE id = ?").get(threadId);
    const items = saved
      .prepare("SELECT data FROM items WHERE thread_id = ?")
      .all(threadId)
      .map((row) => JSON.parse(String(row.data)) as Item);
    saved.close();
    expect(thread).toEqual({ status: "idle", error: null });
    expect(agentText(items).trim().split(" ")).toEqual(
      Array.from({ length: 30 }, (_, n) => `mot${n + 1}`),
    );
  }, 60_000);
});

describe("an agent that leaves the protocol", () => {
  const start = async (mode: string) => {
    const dir = tmp();
    const session = await AgentSession.start({
      launch: { command: process.execPath, args: [strayAgent(dir), mode] },
      cwd: dir,
      previousSessionId: null,
      handlers: {
        onUpdate: () => undefined,
        requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
        onExit: () => undefined,
      },
    });
    cleanup.first(() => session.close());
    return session;
  };

  it.each(["mauvais-changement", "options-objet", "options-nombre"])(
    "refuses an unreadable setModel response and keeps previous model (%s)",
    async (mode) => {
      const session = await start(mode);
      expect(session.model?.current).toBe("m1");
      await expect(session.setModel("m2")).rejects.toThrow(/format inattendu/);
      expect(session.model).toEqual({
        configId: "model",
        current: "m1",
        choices: [
          { id: "m1", name: "M1" },
          { id: "m2", name: "M2" },
        ],
      });
      expect(session.settings).toEqual([]);
    },
  );

  it("ignores malformed settings at session start while keeping valid ones", async () => {
    let catSession: AgentSession | undefined;
    expect(await escaped(async () => void (catSession = await start("categorie-objet")))).toEqual(
      [],
    );
    expect(catSession?.model?.current).toBe("m1");
    expect(catSession?.settings).toEqual([]);

    const startSession = await start("mauvais-depart");
    expect(startSession.model?.current).toBe("m1");
    expect(startSession.settings).toEqual([
      { id: "mode", kind: "mode", current: "ask", choices: [{ id: "ask", name: "Demander" }] },
    ]);
    await startSession.setModel("m2");
    expect(startSession.model?.current).toBe("m2");
  });

  it("tells the screen that asked, and the thread's agent stays readable", async () => {
    const { dir, hub, store, run, act } = setup();
    const agentId = addStray(hub, dir, "Hors protocole", "mauvais-changement");
    const threadId = run("bonjour", { agentId });
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)?.status).toBe("idle");

    await expect(act({ type: "thread.setModel", threadId, model: "m2" })).rejects.toThrow(
      /format inattendu/,
    );
    expect(hub.diagnosticAgents()).toMatchObject([{ agentId, model: "m1", running: false }]);
    hub.send(threadId, "encore");
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)).toMatchObject({ status: "idle" });
    expect(store.getThread(threadId)?.error).toBeUndefined();
  });

  it("drops a measure of the monitor that fails, instead of stopping the server on it", async () => {
    const dir = tmp();
    const said: string[] = [];
    let asked = 0;
    const seen = await escaped(async () => {
      const monitor = new DiagnosticsMonitor({
        dataDir: dir,
        logDir: dir,
        worktreesDir: dir,
        getAgents: () => {
          asked++;
          throw new TypeError("Cannot read properties of undefined (reading 'value')");
        },
        getRunningTurns: () => 1,
        getStartingAgents: () => 0,
        hasLockedProjects: () => false,
        sampleProcesses: async () => [],
        log: () => undefined,
        error: (line) => said.push(line),
        sampleIntervalMs: 20,
        lagCheckMs: 0,
      });
      cleanup.first(() => monitor.stop());
      await expect.poll(() => asked, { timeout: 5_000 }).toBeGreaterThan(1);
      monitor.stop();
    });
    expect(seen).toEqual([]);
    expect(said[0]).toMatch(/^\[perf\] mesure abandonnée : TypeError: Cannot read properties/);
  });

  it("starts a new agent after a line too long closed the connection of the first", async () => {
    const { dir, hub, store, run } = setup();
    const pids = path.join(dir, "pids.txt");
    writeFileSync(pids, "");
    const agentId = addStray(hub, dir, "Bavard", "", pids);
    const threadId = run("TOUR:ligne-34mo", { agentId });
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)?.status).toBe("error");
    expect(store.getThread(threadId)?.error).toMatch(
      /^L'agent s'est arrêté avant la fin de sa réponse\./,
    );

    hub.send(threadId, "TOUR:bonjour");
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)?.error).toBeUndefined();
    expect(store.getThread(threadId)?.status).toBe("idle");
    expect(agentText(store.listItems(threadId))).toContain("Bonjour.");
    const [first, second] = readFileSync(pids, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(Number);
    expect(second).toBeDefined();
    await expect.poll(() => isRunning(first!), { timeout: 10_000 }).toBe(false);
  }, 40_000);
});

describe("saved values the server did not write itself", () => {
  const thread = (id: string, over: Partial<Thread> = {}): Thread => ({
    id,
    projectId: "p1",
    title: id,
    agentId: "demo",
    status: "idle",
    permissionMode: "full",
    createdAt: 1,
    updatedAt: 1,
    ...over,
  });

  it("leaves out damaged thread rows, logs once, keeps searching, and still starts", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { store, hub } = setup({
      seed: (s, dir) => {
        s.addProject({ id: "p1", name: "projet", path: dir, createdAt: 1 });
        s.addThread(thread("sain", { status: "running" }));
        s.addThread(thread("abime", { pinned: true, status: "running" }));
        s.addThread(thread("liste", { pinned: true }));
        s.putItem("abime", { id: "i1", kind: "user", text: "cherche-moi", at: 1 });
        s.db.prepare(`UPDATE threads SET extra = '{"pinned":tru' WHERE id = 'abime'`).run();
        s.db.prepare(`UPDATE threads SET extra = '[1, 2]' WHERE id = 'liste'`).run();
        s.recoverAfterRestart();
      },
    });
    await hub.recovered;
    expect(store.listThreads().map((t) => t.id)).toEqual(["sain"]);
    expect(store.getThread("sain")?.status).toBe("error");
    expect(store.getThread("abime")).toBeUndefined();
    expect(hub.snapshot().threads.map((t) => t.id)).toEqual(["sain"]);
    expect(store.db.prepare(`SELECT extra FROM threads WHERE id = 'abime'`).get()).toEqual({
      extra: '{"pinned":tru',
    });
    expect(() => store.searchProjectItems("p1", "cherche")).not.toThrow();
    const about = said.mock.calls.map((c) => String(c[0]));
    expect(about.filter((l) => l.includes("le fil abime"))).toHaveLength(1);
    expect(about.filter((l) => l.includes("le fil liste"))).toHaveLength(1);
  });

  const custom = { id: "custom-garde", name: "Gardé", command: "garde", args: ["acp"] };
  const mcpServer = {
    id: "mcp-garde",
    name: "Gardé",
    enabled: true,
    transport: { type: "stdio", command: "garde", args: [], env: [] },
  };
  type Seen = ReturnType<Hub["snapshot"]>;
  const hasAgent = (id: string) => (s: Seen) => expect(s.agents.map((a) => a.id)).toContain(id);
  const mcpIds = (s: Seen) => expect(s.mcpServers.map((m) => m.id)).toEqual(["mcp-garde"]);
  const f = (k: keyof Seen, v: unknown) => (s: Seen) => expect(s[k]).toEqual(v);
  const fav = { "custom-garde": ["m1"] };
  const ord = [{ agentId: "custom-garde", model: "m1" }];
  const c0 = { routes: {} };
  const c1 = { routes: { code: { agentId: "demo" } } };

  it.each<[string, unknown, (seen: Seen) => void]>([
    ["pendingRestores", null, hasAgent("custom-garde")],
    ["pendingRestores", { t1: null, t2: { itemId: 4 } }, hasAgent("custom-garde")],
    ["pinnedProjects", { p1: true }, hasAgent("custom-garde")],
    ["lock.projects", { p1: true }, hasAgent("custom-garde")],
    ["defaults", "texte", f("defaults", undefined)],
    ["coordinatorCustomAccess", { p1: true }, hasAgent("custom-garde")],
    ["coordinatorsSyncedDefaults", "texte", hasAgent("custom-garde")],
    ["customAgents", { a: 1 }, hasAgent("demo")],
    ["customAgents", [null, 42, {}, custom], hasAgent("custom-garde")],
    ["favorites", [1, 2], f("favorites", {})],
    ["favorites", { demo: null, autre: 42, ...fav }, f("favorites", fav)],
    ["favoriteOrder", [null, 42, ord[0]], f("favoriteOrder", ord)],
    ["projectOrder", [null, 42, "p1", "p1", "fantome"], f("projectOrder", ["p1"])],
    ["mcpServers", [null, 42, {}, mcpServer], mcpIds],
    ["mcpServers", [{ ...mcpServer, id: "mcp-abime", projectIds: 42 }, mcpServer], mcpIds],
    ["coordinator", { routes: null }, f("coordinator", c0)],
    ["coordinator", { routes: { default: 42, ...c1.routes }, parallel: "3" }, f("coordinator", c1)],
    ["coordinator", { routes: {}, parallel: 99, maxTurns: 99 }, f("coordinator", c0)],
  ])("starts and opens a screen with « %s » saved as %j", async (key, value, check) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const seen = await escaped(async () => {
      const { hub, screen, projectId, act } = setup({
        seed: (s, dir) => {
          s.addProject({ id: "p1", name: "projet", path: dir, createdAt: 1 });
          s.addThread(thread("t1"));
          s.setSetting("customAgents", [custom]);
          s.setSetting("favorites", fav);
          s.setSetting(key, value);
        },
      });
      await hub.recovered;
      expect(screen.messages[0]?.type).toBe("snapshot");
      const snapshot = hub.snapshot();
      expect(snapshot.threads.map((t) => t.id)).toEqual(["t1"]);
      check(snapshot);
      await act({ type: "project.setPinned", projectId, pinned: true });
      await hub.catalog.ready;
    });
    expect(seen).toEqual([]);
  });

  it("leaves out damaged agent_models entries and damaged thread items", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const seen = await escaped(async () => {
      const { hub, store, projectId, run } = setup({
        seed: (s) => {
          s.db.prepare(`INSERT INTO agent_models (agent_id, data) VALUES ('demo', ?)`).run(
            JSON.stringify({
              models: [null, { id: "m1", name: "M1" }],
              current: "m1",
              settings: [null, 42],
              modelSettings: { m1: [{}], m2: "texte" },
            }),
          );
        },
      });
      await hub.recovered;
      expect(store.getAgentModels("demo")).toEqual({
        models: [{ id: "m1", name: "M1" }],
        current: "m1",
        settings: [],
        modelSettings: { m1: [] },
      });
      expect(hub.snapshot().agents.map((a) => a.id)).toContain("demo");

      const threadId = run("un");
      await hub.whenIdle(threadId);
      hub.send(threadId, "deux");
      await hub.whenIdle(threadId);
      const [first, second] = store.listItems(threadId);
      store.db.prepare(`UPDATE items SET data = 'null' WHERE id = ?`).run(first!.id);
      store.db.prepare(`UPDATE items SET data = '{"kind":"user"}' WHERE id = ?`).run(second!.id);
      expect(store.listItems(threadId).map((i) => i.id)).not.toContain(first!.id);
      expect(() => store.searchItems("deux")).not.toThrow();
      expect(() => store.searchProjectItems(projectId, "deux")).not.toThrow();
      expect(() => store.pageItems(threadId)).not.toThrow();
      hub.send(threadId, "trois");
      await hub.whenIdle(threadId);
      expect(store.getThread(threadId)?.status).toBe("idle");
    });
    expect(seen).toEqual([]);
  });

  it("keeps every project locked when the list of locked projects cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { hub, screen, store, act } = setup({
      ownProject: false,
      seed: (s, dir) => {
        s.addProject({ id: "p1", name: "un", path: path.join(dir, "un"), createdAt: 1 });
        s.addProject({ id: "p2", name: "deux", path: path.join(dir, "deux"), createdAt: 2 });
        s.addThread(thread("t1"));
        s.addThread(thread("t2", { projectId: "p2" }));
        const locks = new ProjectLocks(s);
        locks.setPin("482913");
        locks.lock("p1");
        s.db.prepare(`UPDATE settings SET value = '["p1"' WHERE key = 'lock.projects'`).run();
      },
    });
    await hub.recovered;
    const first = screen.messages[0];
    if (first?.type !== "snapshot") throw new Error("unreachable");
    expect(first.snapshot.threads).toEqual([]);
    expect(first.snapshot.projects.map((p) => [p.id, p.locked])).toEqual([
      ["p1", true],
      ["p2", true],
    ]);

    await act({ type: "lock.unlock", requestId: "r1", projectId: "p2", pin: "482913" });
    expect(hub.snapshot().projects.map((p) => [p.id, !!p.locked])).toEqual([
      ["p1", true],
      ["p2", false],
    ]);
    expect(store.getSetting("lock.projects", [])).toEqual(["p1"]);
  });

  it("starts a real server on such a database, and gives a screen its snapshot", async () => {
    const dataDir = tmp();
    const project = tmp();
    const store = new Store(path.join(dataDir, "state.sqlite"));
    store.addProject({ id: "p1", name: "projet", path: project, createdAt: 1 });
    store.addThread(thread("sain"));
    store.addThread(thread("abime", { pinned: true }));
    store.db.prepare(`UPDATE threads SET extra = '{"pinned":tru' WHERE id = 'abime'`).run();
    store.setSetting("pendingRestores", null);
    store.setSetting("pinnedProjects", { p1: true });
    store.setSetting("customAgents", [null, custom]);
    store.setSetting("mcpServers", [42]);
    store.close();

    const { child, messages, output } = await realServer(dataDir);
    await expect.poll(() => messages[0]?.type, { timeout: 10_000 }).toBe("snapshot");
    const first = messages[0];
    if (first?.type !== "snapshot") throw new Error("unreachable");
    expect(first.snapshot.threads.map((t) => t.id)).toEqual(["sain"]);
    expect(first.snapshot.agents.map((a) => a.id)).toContain("custom-garde");
    expect(child.exitCode).toBeNull();
    expect(output()).toContain("le fil abime est illisible et laissé de côté");
    expect(output()).not.toMatch(/Erreur imprévue/);
  }, 40_000);
});

describe("Codex's app-server writing a line that is not a message", () => {
  it("skips it and still reads the answers", async () => {
    const script = path.join(tmp(), "codex.mjs");
    writeFileSync(
      script,
      `import readline from "node:readline";
const say = (l) => process.stdout.write(l + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") { say("null"); say(JSON.stringify({ id: m.id, result: {} })); }
  else if (m.id !== undefined) { say("42"); say('"du texte"'); say("null"); say(JSON.stringify({ id: m.id, result: { account: { type: "chatgpt" } } })); }
});`,
    );
    let answers: Record<string, unknown> | undefined;
    expect(
      await escaped(async () => {
        answers = await askCodex(
          { command: process.execPath, args: [script] },
          ["account/read"],
          5_000,
        );
      }),
    ).toEqual([]);
    expect(answers).toEqual({ "account/read": { account: { type: "chatgpt" } } });
  });
});

describe("a write refused in the middle of a turn", () => {
  const refuseText = (store: Store, after = 0) => {
    const write = store.putItem.bind(store);
    const state = { full: true, written: 0 };
    store.putItem = (threadId, item) => {
      if (state.full && item.kind === "agent" && ++state.written > after) throw diskFullError();
      return write(threadId, item);
    };
    return state;
  };
  const shown = async (hub: Hub, threadId: string) => {
    const reader = new TestClient();
    await hub.handle(reader, { type: "thread.open", threadId });
    await hub.handle(reader, { type: "thread.leave", threadId });
    const timeline = reader.messages.find((m) => m.type === "items");
    return timeline?.type === "items" ? agentText(timeline.items) : "";
  };

  it("keeps an answer whose very first words the database refused", async () => {
    const { store, hub, screen, run, waitClear } = setup();
    const disk = refuseText(store);
    let threadId = "";
    expect(
      await escaped(async () => {
        threadId = run("/flux");
        await hub.whenIdle(threadId);
      }),
    ).toEqual([]);
    expect(screen.storage).toEqual(["Disque plein : plus rien n'est enregistré"]);
    expect(await shown(hub, threadId)).toContain("## Partie 12");
    expect(agentText(store.listItems(threadId))).toBe("");

    disk.full = false;
    await waitClear();
    const kept = agentText(store.listItems(threadId));
    expect(kept).toContain("## Partie 1\n");
    expect(kept).toContain("## Partie 12");
  });

  it("loses no words when a tool comes between two pieces of text the database refused", async () => {
    const { dir, store, hub, run, waitClear } = setup();
    const agentId = addStray(hub, dir, "Outil");
    const disk = refuseText(store, 1);
    expect(
      await escaped(async () => {
        const threadId = run("TOUR:alpha-beta-gamma", { agentId });
        await hub.whenIdle(threadId);
        disk.full = false;
        await waitClear();
        expect(agentText(store.listItems(threadId))).toBe("ALPHA BETA GAMMA");
        expect(store.listItems(threadId).some((i) => i.kind === "tool")).toBe(true);
      }),
    ).toEqual([]);
  }, 20_000);

  it("gives the agent the user's answer to a permission the database refused to write", async () => {
    const { dir, store, hub, run, act, waitClear } = setup();
    const agentId = addStray(hub, dir, "Demande");
    const threadId = run("TOUR:permission", { agentId, permissionMode: "supervised" });
    await expect.poll(() => store.getThread(threadId)?.status, { timeout: 10_000 }).toBe("waiting");
    const asked = store.listItems(threadId).find((i) => i.kind === "permission")!;
    const write = store.putItem.bind(store);
    const update = store.updateThread.bind(store);
    let full = true;
    store.putItem = (id, item) =>
      full
        ? (() => {
            throw diskFullError();
          })()
        : write(id, item);
    store.updateThread = (id, patch) =>
      full
        ? (() => {
            throw diskFullError();
          })()
        : update(id, patch);

    await act({ type: "permission.respond", threadId, itemId: asked.id, optionId: "oui" });
    await expect.poll(() => hub.runningTurnCount, { timeout: 10_000 }).toBe(0);
    expect(await shown(hub, threadId)).toContain("Réponse : oui.");

    full = false;
    await waitClear();
    expect(agentText(store.listItems(threadId))).toContain("Réponse : oui.");
    expect(store.listItems(threadId).find((i) => i.id === asked.id)).toMatchObject({
      outcome: "oui",
    });
    expect(store.getThread(threadId)?.status).toBe("idle");
  }, 20_000);

  it("brings a screen that opened during the outage up to date once writes pass again", async () => {
    const { store, hub, run, waitClear } = setup();
    const disk = refuseText(store, 1);
    const threadId = run("/flux");
    await hub.whenIdle(threadId);

    const late = new TestClient();
    hub.connect(late);
    await hub.handle(late, { type: "thread.open", threadId });
    const opened = late.last("items");
    expect(agentText(opened.items)).toContain("## Partie 12");

    disk.full = false;
    await waitClear();
    late.messages.length = 0;
    await hub.handle(late, {
      type: "thread.open",
      threadId,
      since: { epoch: opened.epoch, rev: opened.rev, first: opened.first },
    });
    const changes = late.messages.find((m) => m.type === "changes" || m.type === "items");
    const items = new Map(opened.items.map((item) => [item.id, item]));
    if (changes?.type === "changes") for (const { item } of changes.items) items.set(item.id, item);
    if (changes?.type === "items") for (const item of changes.items) items.set(item.id, item);
    expect(agentText([...items.values()])).toBe(agentText(store.listItems(threadId)));
    expect(agentText(store.listItems(threadId))).toContain("## Partie 12");
  });

  it("does not bring back what a step back or deletion took away during the outage", async () => {
    const e1 = setup({ ownProject: false });
    const repo = path.join(e1.dir, "repo");
    initGitRepo(repo);
    const t1 = e1.run("Un", { projectId: e1.hub.createProject("repo", repo), isolated: true });
    await e1.hub.whenIdle(t1);
    const d1 = refuseText(e1.store);
    e1.hub.send(t1, "/flux");
    await e1.hub.whenIdle(t1);
    expect(e1.screen.storage).toEqual(["Disque plein : plus rien n'est enregistré"]);
    const second = e1.store.listItems(t1).filter((i) => i.kind === "user")[1]!;
    await e1.hub.restore(t1, second.id);
    d1.full = false;
    await e1.waitClear();
    await sleep(60);
    expect(agentText(e1.store.listItems(t1))).not.toContain("## Partie");
    expect(e1.store.listItems(t1).some((i) => i.id === second.id)).toBe(false);
    expect(e1.store.getThread(t1)?.status).toBe("idle");

    const e2 = setup();
    const d2 = refuseText(e2.store, 1);
    const t2 = e2.run("/flux");
    await e2.hub.whenIdle(t2);
    await e2.act({ type: "thread.delete", requestId: "r1", threadId: t2 });
    d2.full = false;
    await e2.waitClear();
    expect(e2.store.getThread(t2)).toBeUndefined();
    expect(e2.store.listItems(t2)).toEqual([]);
  }, 30_000);

  it("stops quickly on a held database, whatever text waits to be written", async () => {
    const { dir, file, store, hub, run } = setup({ disk: true });
    const agentId = addStray(hub, dir, "Lent");
    const threads = [1, 2, 3].map(() => run("TOUR:lent", { agentId }));
    await expect
      .poll(() => threads.every((id) => agentText(store.listItems(id)).length > 0), {
        timeout: 15_000,
      })
      .toBe(true);
    await sleep(100);
    cleanup.first(hold(file));
    const started = Date.now();
    await hub.close();
    expect(Date.now() - started).toBeLessThan(4_500);
  }, 30_000);

  it("opens an unread thread and finds what was written while the database is held", async () => {
    const { file, store, hub, screen, projectId, run, act } = setup({ disk: true });
    const threadId = run("bonjour");
    await hub.whenIdle(threadId);
    store.updateThread(threadId, { unread: true });
    cleanup.first(hold(file));
    await act({ type: "thread.open", threadId });
    expect(
      screen.messages.find((m) => m.type === "items" && m.threadId === threadId),
    ).toBeDefined();
    expect(() => store.searchItems("bonjour")).not.toThrow();
    expect(() => store.searchProjectItems(projectId, "bonjour")).not.toThrow();
  });
});

describe("an agent at rest whose connection closed", () => {
  it("is replaced by a new one with project memory and conversation history on the next message", async () => {
    const { dir, hub, store, projectId, run } = setup();
    store.setProjectMemory(projectId, "MEMOIRE_SECRETE");
    const agentId = addStray(hub, dir, "Bavard au repos");
    const threadId = run("TOUR:repos-34mo", { agentId });
    await hub.whenIdle(threadId);
    await expect.poll(() => hub.liveAgents, { timeout: 10_000, interval: 20 }).toBe(0);

    hub.send(threadId, "TOUR:echo-contexte");
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)?.error).toBeUndefined();
    expect(store.getThread(threadId)?.status).toBe("idle");
    expect(agentText(store.listItems(threadId))).toBe("Bonjour.VU_MEMOIRE_ET_HISTORIQUE");
  }, 30_000);

  it("keeps timeline order and avoids splitting text when an earlier tool updates while storage is down", async () => {
    const expectOrdered = (items: Item[]) => {
      expect(items.map((i) => i.kind)).toEqual(["user", "tool", "agent"]);
      expect(items[1]).toMatchObject({ kind: "tool", status: "completed" });
      expect(items[2]).toMatchObject({ kind: "agent", text: "Debut suite" });
    };

    const e1 = setup();
    const a1 = addStray(e1.hub, e1.dir, "Outil maj");
    const w1 = e1.store.putItem.bind(e1.store);
    let full1 = false;
    e1.store.putItem = (id, item) => {
      if (full1 && item.kind !== "user") throw diskFullError();
      return w1(id, item);
    };
    const t1 = e1.run("TOUR:bonjour", { agentId: a1 });
    await e1.hub.whenIdle(t1);
    const watcher = new TestClient();
    const disconnect = e1.hub.connect(watcher);
    await e1.act({ type: "thread.open", threadId: t1 }, watcher);
    const before = watcher.last("items");
    disconnect();

    full1 = true;
    e1.hub.send(t1, "TOUR:outil-puis-suite");
    await e1.hub.whenIdle(t1);
    watcher.messages.length = 0;
    e1.hub.connect(watcher);
    await e1.act(
      {
        type: "thread.open",
        threadId: t1,
        since: { epoch: before.epoch, rev: before.rev, first: before.first },
      },
      watcher,
    );
    const delta = watcher.last("changes");
    expect(delta.items.map((c) => c.item.kind)).toEqual(["user", "tool", "agent"]);
    const deltaAgent = delta.items.find((c) => c.item.kind === "agent")?.item;
    expect(deltaAgent?.kind === "agent" ? deltaAgent.text : "").toBe("Debut suite");

    full1 = false;
    await e1.waitClear();
    expectOrdered(e1.store.listItems(t1).slice(2));

    const e2 = setup();
    const a2 = addStray(e2.hub, e2.dir, "Outil persiste");
    const w2 = e2.store.putItem.bind(e2.store);
    let full2 = false;
    e2.store.putItem = (id, item) => {
      if (full2) throw diskFullError();
      const seq = w2(id, item);
      if (item.kind === "agent" && item.text === "Debut ") full2 = true;
      return seq;
    };
    const t2 = e2.run("TOUR:outil-puis-suite", { agentId: a2 });
    await e2.hub.whenIdle(t2);
    full2 = false;
    await e2.waitClear();
    expectOrdered(e2.store.listItems(t2));
  }, 20_000);

  it("ends the turn in words when the agent opens a session with an id that is not a text", async () => {
    const { dir, hub, store, run } = setup();
    const agentId = addStray(hub, dir, "Identifiant", "id-bizarre");
    let threadId = "";
    expect(
      await escaped(async () => {
        threadId = run("bonjour", { agentId });
        await hub.whenIdle(threadId);
      }),
    ).toEqual([]);
    expect(store.getThread(threadId)?.status).toBe("error");
    expect(store.getThread(threadId)?.error).toMatch(/sans identifiant lisible/);
  }, 20_000);
});
