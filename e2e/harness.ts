// Shared E2E server, template-cached git repo, and isolated BrowserContext harness.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  chromium,
  type Page,
} from "playwright";
import { inject } from "vitest";

export const E2E_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const shots = process.env.MOONAGENTIC_E2E_SHOTS ?? process.env.E2E_SHOTS;

export function writeFiles(base: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(base, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim();

function copyDirSync(src: string, dst: string): void {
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

const repoTemplates = new Map<string, string>();
let templateCleanupHooked = false;

/** Copies a cached one-commit git repo (`main`) into `dir` (~1 ms instead of 6 git spawns). */
export function initE2eGitRepo(
  dir: string,
  files: Record<string, string> = { "README.md": "# Démo\n" },
): void {
  const key = JSON.stringify(Object.entries(files).sort());
  let tpl = repoTemplates.get(key);
  if (!tpl || !existsSync(path.join(tpl, ".git", "HEAD"))) {
    if (!templateCleanupHooked) {
      templateCleanupHooked = true;
      process.once("exit", () => {
        for (const d of repoTemplates.values()) {
          try {
            rmSync(d, { recursive: true, force: true });
          } catch {
            // best-effort temp cleanup
          }
        }
      });
    }
    tpl = mkdtempSync(path.join(os.tmpdir(), "moonagentic-e2e-tpl-"));
    git(tpl, "init", "-q", "-b", "main");
    git(tpl, "config", "user.email", "e2e@example.com");
    git(tpl, "config", "user.name", "E2E");
    git(tpl, "config", "commit.gpgsign", "false");
    git(tpl, "config", "core.autocrlf", "false");
    git(tpl, "config", "maintenance.auto", "false");
    git(tpl, "config", "gc.auto", "0");
    writeFiles(tpl, files);
    git(tpl, "add", "-A");
    git(tpl, "-c", "maintenance.auto=false", "-c", "gc.auto=0", "commit", "-q", "-m", "init");
    repoTemplates.set(key, tpl);
  }
  copyDirSync(tpl, dir);
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as AddressInfo).port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

export async function connectBrowser(fullChromium = false): Promise<Browser> {
  if (fullChromium) return chromium.launch({ channel: "chromium" });
  let ws: string | undefined;
  try {
    ws = inject("browserWs");
  } catch {
    ws = undefined;
  }
  return ws ? chromium.connect(ws) : chromium.launch();
}

export interface StartE2eOptions {
  prefix?: string;
  port?: number;
  args?: string[];
  env?: Record<string, string | undefined>;
  /** Spawns `bin.ts` instead of `server.ts` when supervisor behavior itself is under test. */
  useBin?: boolean;
  /** Launches full Chromium (`channel: "chromium"`) for Notification & Push permission APIs. */
  fullChromium?: boolean;
  /** Runs inside the created temp dir before spawning the server (e.g. seed HOME/PATH/repos). */
  prepare?: (ctx: { dir: string; home: string; dataDir: string }) => Record<string, string> | void;
}

export interface E2eEnv {
  dir: string;
  home: string;
  dataDir: string;
  url: string;
  origin: string;
  token: string;
  server: ChildProcess;
  browser: Browser;
  /** Opens a fresh isolated `BrowserContext` + `Page` (auto-closed in `stop()`). */
  openPage: (
    opts?: BrowserContextOptions & { path?: string; raw?: boolean },
  ) => Promise<{ context: BrowserContext; page: Page }>;
  stop: () => Promise<void>;
}

/**
 * Starts a real MoonAgentic `--demo` server (`server.ts` directly by default, avoiding the extra
 * supervisor Node process) and connects to the shared Chromium server.
 */
export async function startE2e(options: StartE2eOptions = {}): Promise<E2eEnv> {
  if (!existsSync(path.join(E2E_ROOT, "apps/web/dist/index.html"))) {
    throw new Error("Lance d'abord « pnpm build » : ce test utilise l'app construite.");
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), options.prefix ?? "moonagentic-e2e-"));
  const home = path.join(dir, "home");
  const dataDir = path.join(dir, "data");
  mkdirSync(home, { recursive: true });
  const extraEnv = options.prepare?.({ dir, home, dataDir }) ?? {};
  const entry = options.useBin ? "apps/server/src/bin.ts" : "apps/server/src/server.ts";
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    MOONAGENTIC_DEMO_STEP_MS: "0",
    MOONAGENTIC_DEMO_IMAGE_MS: "0",
    ...extraEnv,
    ...options.env,
  };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete env[k];
  }
  const server = spawn(
    process.execPath,
    [
      entry,
      "--demo",
      "--port",
      String(options.port ?? 0),
      "--data-dir",
      dataDir,
      ...(options.args ?? []),
    ],
    { cwd: E2E_ROOT, env, stdio: "pipe" },
  );
  const url = await new Promise<string>((resolve, reject) => {
    let out = "";
    server.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString();
      const found = /http:\/\/\S+#token=\S+/.exec(out);
      if (found) resolve(found[0]);
    });
    server.stderr?.on("data", (chunk: Buffer) => process.stderr.write(chunk));
    server.once("exit", (code) => reject(new Error(`Le serveur s'est arrêté (code ${code}).`)));
  });
  const parsed = new URL(url);
  const token = new URLSearchParams(parsed.hash.slice(1)).get("token") ?? "";
  let browser: Browser;
  try {
    browser = await connectBrowser(options.fullChromium);
  } catch (err) {
    if (server.exitCode === null && server.signalCode === null) server.kill("SIGTERM");
    throw err;
  }
  const contexts = new Set<BrowserContext>();

  const openPage: E2eEnv["openPage"] = async (opts = {}) => {
    const { path: subPath, raw, ...ctxOpts } = opts;
    const context = await browser.newContext({
      viewport: { width: 1280, height: 820 },
      ...ctxOpts,
    });
    contexts.add(context);
    context.on("close", () => contexts.delete(context));
    const page = await context.newPage();
    if (!raw) {
      let target = url;
      if (subPath) {
        const u = new URL(subPath, url);
        if (!u.hash) u.hash = parsed.hash;
        target = u.href;
      }
      for (let attempt = 0; ; attempt++) {
        try {
          await page.goto(target);
          break;
        } catch (err) {
          if (attempt >= 3 || !/ERR_NO_BUFFER_SPACE/.test(String(err))) throw err;
          await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
        }
      }
    }
    return { context, page };
  };

  const stop = async () => {
    for (const ctx of Array.from(contexts)) await ctx.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
    if (server.exitCode === null && server.signalCode === null) {
      const exited = new Promise((resolve) => server.once("exit", resolve));
      server.kill("SIGTERM");
      await exited;
    }
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Windows may briefly keep a handle on a temp directory after process shutdown.
    }
  };

  return {
    dir,
    home,
    dataDir,
    url,
    origin: parsed.origin,
    token,
    server,
    browser,
    openPage,
    stop,
  };
}

export const composerOf = (page: Page) => page.getByRole("combobox", { name: "Message" });
