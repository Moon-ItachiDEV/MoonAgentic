// Shared test fixtures and helpers for `apps/server/test/*`: temp dirs, template-cached git
// repos (0 subprocesses per repo via `cpSync`), `TestClient`, in-memory or disk `Hub` setups,
// and the coordinated HTTP/bridge harness used across coordinator & settings tests.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Item, ServerMessage, Thread } from "@moonagentic/protocol";
import { afterEach, expect } from "vitest";
import { Agents } from "../src/agents.ts";
import { COORDINATOR_PATH } from "../src/coordinator-tools.ts";
import { createHttpServer } from "../src/http.ts";
import { type Client, Hub, type HubOptions } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { removeTempDir } from "./temp-dir.ts";

export type Cleanup = () => unknown;

/** Registers an `afterEach` cleanup stack for the calling test suite. */
export function useCleanup(hookTimeout?: number) {
  const list: Cleanup[] = [];
  afterEach(async () => {
    for (const fn of list.splice(0)) await fn();
  }, hookTimeout);
  const add = (fn: Cleanup) => void list.push(fn);
  const first = (fn: Cleanup) => void list.unshift(fn);
  const dir = (prefix = "moonagentic-test-") => {
    const created = mkdtempSync(path.join(os.tmpdir(), prefix));
    add(() => removeTempDir(created));
    return created;
  };
  return { add, first, dir };
}

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim();

export const readNormalized = (file: string) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");

export function gitIdentity(dir: string): void {
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "commit.gpgsign", "false");
}

export function writeFiles(base: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(base, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

export function copyDirSync(src: string, dst: string): void {
  mkdirSync(dst, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    if (entry.name.endsWith(".lock")) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirSync(from, to);
    else {
      try {
        copyFileSync(from, to);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    }
  }
}

/** Points `origin` in `repoDir/.git/config` at `remotePath` (POSIX slashes avoid Windows `\\` escaping). */
export function rewriteOrigin(repoDir: string, remotePath: string): void {
  const cfgPath = path.join(repoDir, ".git", "config");
  const url = remotePath.replaceAll("\\", "/");
  const cfg = readFileSync(cfgPath, "utf8");
  const next = cfg.replace(
    /(\[remote "origin"\][^[]*?^\s*url\s*=\s*)[^\r\n]*/m,
    (_m, head: string) => `${head}${url}`,
  );
  if (next === cfg && !cfg.includes(`url = ${url}`)) {
    throw new Error(`rewriteOrigin: [remote "origin"] url not found in ${cfgPath}`);
  }
  writeFileSync(cfgPath, next);
}

// Process-scoped cached template repos copied with `copyDirSync` (~1 ms instead of 6-10 git spawns).
const templateCache = new Map<string, string>();
let templateHooked = false;

function ensureTemplateCleanup(): void {
  if (templateHooked) return;
  templateHooked = true;
  process.once("exit", () => {
    for (const dir of templateCache.values()) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // best-effort temp cleanup on worker exit
      }
    }
  });
}

function getRepoTemplate(files: Record<string, string>): string {
  const key = `repo:${JSON.stringify(Object.entries(files).sort())}`;
  const cached = templateCache.get(key);
  if (cached && existsSync(path.join(cached, ".git", "HEAD"))) return cached;
  ensureTemplateCleanup();
  const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-tpl-repo-"));
  git(dir, "init", "-q", "-b", "main");
  gitIdentity(dir);
  git(dir, "config", "maintenance.auto", "false");
  git(dir, "config", "gc.auto", "0");
  writeFiles(dir, files);
  git(dir, "add", "-A");
  git(dir, "-c", "maintenance.auto=false", "-c", "gc.auto=0", "commit", "-q", "-m", "init");
  templateCache.set(key, dir);
  return dir;
}

const DEFAULT_REPO_FILES: Record<string, string> = { "README.md": "# Demo\n" };

/** Copies a cached initial git repository (one commit on `main`) into `dir`. */
export function initGitRepo(dir: string, files: Record<string, string> = DEFAULT_REPO_FILES): void {
  copyDirSync(getRepoTemplate(files), dir);
}

function getRemoteTemplate(files: Record<string, string>): { root: string; barePath: string } {
  const key = `remote:${JSON.stringify(Object.entries(files).sort())}`;
  const cached = templateCache.get(key);
  if (
    cached &&
    existsSync(path.join(cached, "repo", ".git", "HEAD")) &&
    existsSync(path.join(cached, "remote.git", "HEAD"))
  ) {
    return { root: cached, barePath: path.join(cached, "remote.git") };
  }
  ensureTemplateCleanup();
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-tpl-remote-"));
  const repo = path.join(root, "repo");
  const bare = path.join(root, "remote.git");
  git(root, "init", "-q", "--bare", "-b", "main", bare);
  git(bare, "config", "maintenance.auto", "false");
  git(bare, "config", "gc.auto", "0");
  copyDirSync(getRepoTemplate(files), repo);
  git(repo, "remote", "add", "origin", bare.replaceAll("\\", "/"));
  git(repo, "push", "-q", "-u", "origin", "main");
  templateCache.set(key, root);
  return { root, barePath: bare };
}

/**
 * Copies a cached repo + bare remote pair into `root/repo` and `root/remote.git`, rewriting
 * `origin` to point at the copied bare remote without spawning git.
 */
export function initGitRepoWithRemote(
  root: string,
  files: Record<string, string> = DEFAULT_REPO_FILES,
): { repo: string; remote: string } {
  const tpl = getRemoteTemplate(files);
  const repo = path.join(root, "repo");
  const remote = path.join(root, "remote.git");
  copyDirSync(path.join(tpl.root, "repo"), repo);
  copyDirSync(tpl.barePath, remote);
  rewriteOrigin(repo, remote);
  return { repo, remote };
}

export class TestClient implements Client {
  openThreadIds?: Set<string>;
  readonly deviceId?: string;
  readonly source?: () => string;
  readonly messages: ServerMessage[] = [];
  private waiters: {
    match: (m: ServerMessage) => boolean;
    resolve: (m: ServerMessage) => void;
  }[] = [];

  constructor(deviceId?: string, source?: () => string) {
    if (deviceId) this.deviceId = deviceId;
    if (source) this.source = source;
  }

  send(message: ServerMessage): void {
    this.messages.push(message);
    this.waiters = this.waiters.filter((w) => !(w.match(message) && (w.resolve(message), true)));
  }

  next(match: (m: ServerMessage) => boolean): Promise<ServerMessage> {
    return new Promise((resolve) => this.waiters.push({ match, resolve }));
  }

  last<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage, { type: T }> {
    const found = this.messages.findLast((m) => m.type === type);
    if (!found) throw new Error(`no ${type} message`);
    return found as Extract<ServerMessage, { type: T }>;
  }

  get storage(): (string | null)[] {
    return this.messages.flatMap((m) => (m.type === "storage" ? [m.error] : []));
  }

  states(threadId: string): Thread["status"][] {
    return this.messages.flatMap((m) =>
      m.type === "thread" && m.thread.id === threadId ? [m.thread.status] : [],
    );
  }
}

export const soon = <T>(read: () => T, timeout = 20_000) => expect.poll(read, { timeout });

export const lastTurnSaid = (items: Item[], sep = " "): string =>
  items
    .slice(items.findLastIndex((i) => i.kind === "user") + 1)
    .flatMap((i) => (i.kind === "agent" ? [i.text] : []))
    .join(sep);

/** Produces a real `ERR_SQLITE_ERROR` full-disk error from `node:sqlite`. */
export function diskFullError(): Error {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE t (x TEXT); PRAGMA max_page_count = 2");
    db.prepare("INSERT INTO t VALUES (?)").run("x".repeat(1_000_000));
  } catch (error) {
    return error as Error;
  } finally {
    db.close();
  }
  throw new Error("Expected disk full error.");
}

export const APP_TOKEN = "jeton-de-l-app";

export interface CoordinatedOptions {
  cleanup: ReturnType<typeof useCleanup>;
  prefix?: string;
  secondProject?: boolean;
  disk?: boolean;
  hubOptions?: Partial<HubOptions>;
}

/**
 * Real HTTP server + Hub + git project(s) + demo coordinator + helper to call coordinator tools.
 * Uses `Store(":memory:")` by default (pass `disk: true` for persistence/outage tests).
 */
export async function createCoordinatedEnv(options: CoordinatedOptions) {
  const { cleanup, prefix = "moonagentic-coord-", secondProject = false, disk = false } = options;
  const root = cleanup.dir(prefix);
  const projectPath = path.join(root, "a");
  initGitRepo(projectPath);
  if (secondProject) initGitRepo(path.join(root, "b"));
  const store = new Store(disk ? path.join(root, "state.sqlite") : ":memory:");
  const agents = new Agents({ demo: true });
  const hub = new Hub(store, agents, {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
    ...options.hubOptions,
  });
  const seen: ServerMessage[] = [];
  hub.connect({ send: (m) => void seen.push(m) });
  const tokens: string[] = [];
  const origCall = hub.coordinatorCall.bind(hub);
  hub.coordinatorCall = (token, tool, args) => {
    tokens.push(token);
    return origCall(token, tool, args);
  };
  const server = createHttpServer({ hub, token: APP_TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const projectId = hub.createProject("a", projectPath);
  const otherId = secondProject ? hub.createProject("b", path.join(root, "b")) : "";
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
  cleanup.first(async () => {
    await release();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await hub.close();
    store.close();
  });
  const post = (token: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${origin}${COORDINATOR_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...headers },
      body: JSON.stringify(body),
    });
  const call = async <T = unknown>(tool: string, args: unknown = {}) =>
    (await (await post(tokens[0]!, { tool, args })).json()) as { result?: T; error?: string };

  return {
    root,
    projectPath,
    hub,
    store,
    agents,
    client,
    seen,
    projectId,
    otherId,
    coordinatorId,
    tokens,
    origin,
    say,
    hold,
    release,
    post,
    call,
  };
}

/**
 * Mock ACP agent that keeps per-session model/effort/mode choices in `state.json` and reads
 * `cfg.json` on each request (`load: "none"` omits `configOptions` on `session/load`;
 * `restore: false` starts resumed sessions on defaults).
 */
export function writeMockSettingsAgent(dir: string) {
  const script = path.join(dir, "mock.mjs");
  const setCfg = (cfg: Record<string, unknown>) =>
    writeFileSync(path.join(dir, "cfg.json"), JSON.stringify(cfg));
  setCfg({});
  writeFileSync(
    script,
    `import readline from "node:readline";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const dir = path.dirname(fileURLToPath(import.meta.url));
const cfg = () => JSON.parse(fs.readFileSync(path.join(dir, "cfg.json"), "utf8"));
const stateFile = path.join(dir, "state.json");
const load = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return {}; } };
const save = (s) => fs.writeFileSync(stateFile, JSON.stringify(s));
// A process keeps the list it read at startup, even when another process refreshes it.
const MODELS = cfg().models ?? ["sonnet", "opus", "haiku", "nano"];
const EFFORTS = { sonnet: ["low", "medium", "high"], opus: ["low", "medium", "high", "max"] };
const sel = (id, name, category, current, options) => ({
  id, name, category, type: "select", currentValue: current,
  options: options.map((o) => ({ value: o, name: o })),
});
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
    if (c.failNew) return send({ id, error: { code: -32603, message: "Catalogue indisponible" } });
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
    if (c.quota === st.model) return send({ id, error: { code: -32000, message: "Quota exceeded" } });
    const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join(" ");
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ran:" + st.model + ":" + st.effort + ":" + st.mode } } } });
    send({ id, result: { stopReason: "end_turn" } });
    if (text.includes("EXIT_AFTER")) setTimeout(() => process.exit(0), 25);
  }
});
`,
  );
  return { script, setCfg };
}

export interface HubEnvOptions {
  cleanup: ReturnType<typeof useCleanup>;
  prefix?: string;
  disk?: boolean;
  git?: boolean;
  gitFiles?: Record<string, string>;
  projectName?: string;
  hubOptions?: Partial<HubOptions>;
}

/** Creates an isolated `Hub` + `Store` (`:memory:` by default) + `TestClient` + project. */
export function createHubEnv(options: HubEnvOptions) {
  const {
    cleanup,
    prefix = "moonagentic-test-",
    disk = false,
    git: withGit = false,
    gitFiles,
    projectName = "demo",
  } = options;
  const dir = cleanup.dir(prefix);
  const homeDir = path.join(dir, ".home");
  mkdirSync(homeDir);
  const projectPath = withGit ? path.join(dir, "repo") : dir;
  if (withGit) initGitRepo(projectPath, gitFiles);
  const store = new Store(disk ? path.join(dir, "state.sqlite") : ":memory:");
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(dir, ".worktrees"),
    homeDir,
    prWatchMs: 0,
    ...options.hubOptions,
  });
  const client = new TestClient();
  hub.connect(client);
  const projectId = hub.createProject(projectName, projectPath);
  cleanup.first(async () => {
    await hub.close();
    store.close();
  });
  return { dir, homeDir, projectPath, store, hub, client, projectId };
}
