import { spawn } from "node:child_process";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renameImports, stageProtocol, stripServerSrc } from "../scripts/strip.ts";
import {
  MAX_RESTART_DELAY_MS,
  readLine,
  restartDelay,
  ServerProcess,
  type ServerState,
} from "../src/server-process.ts";
import { DEFAULTS, readSettings, writeSettings } from "../src/settings.ts";
import { mergePaths, pathFromShell } from "../src/shell-path.ts";
import { stateLabel, statusPage, startupAdvice } from "../src/status-page.ts";

const held = vi.hoisted(() => ({ ms: 0 }));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const spawn = ((...call: Parameters<typeof actual.spawn>) => {
    const child = actual.spawn(...call);
    if (held.ms > 0 && child.stderr) {
      child.stderr.pause();
      const delay = held.ms;
      child.once("exit", () => setTimeout(() => child.stderr?.resume(), delay));
    }
    return child;
  }) as typeof actual.spawn;
  return { ...actual, default: { ...actual, spawn }, spawn };
});

const fake = fileURLToPath(new URL("./fake-launcher.ts", import.meta.url));
const dirs: string[] = [];
const tempDir = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return (dirs.push(dir), dir);
};
afterEach(() => {
  held.ms = 0;
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const run = (mode: string, extra: Partial<ConstructorParameters<typeof ServerProcess>[0]> = {}) => {
  const states: ServerState[] = [];
  const server = new ServerProcess({
    command: process.execPath,
    script: fake,
    args: ["--port", "4999"],
    env: () => ({ ...process.env, FAKE_MODE: mode }),
    onState: (state) => states.push(state),
    ...extra,
  });
  return { server, states };
};
const until = (test: () => boolean) =>
  expect.poll(test, { timeout: 10_000, interval: 10 }).toBe(true);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const kinds = (states: ServerState[]) => states.map((s) => s.kind).join(",");
const count = (states: ServerState[], k: ServerState["kind"]) =>
  states.filter((s) => s.kind === k).length;
const hasRestart = (states: ServerState[], sub: string) =>
  states.some((s) => s.kind === "restarting" && s.reason.includes(sub));

describe("readLine, restartDelay, PATH, settings, statusPage, and renameImports", () => {
  it("parses server output lines, delays, PATH, settings, statusPage, and renameImports", () => {
    const has = (s: string) => expect.stringContaining(s);
    const check = (line: string, exp: unknown) => expect(readLine(line)).toEqual(exp);
    const url = "http://127.0.0.1:4747/#token=a-b_c";
    check(`MoonAgentic est prêt : ${url}`, { ready: url });
    check("Error: listen EADDRINUSE: address already in use 127.0.0.1:4747", {
      failed: has("port est déjà pris"),
    });
    check("Le serveur s'est arrêté sur une erreur (code 1) : il redémarre dans 1 s.", {
      restarting: has("redémarre"),
    });
    check("Le serveur ne répond plus depuis 60 s : il est arrêté, puis relancé.", {
      restarting: has("ne répondait plus"),
    });
    const newer =
      "MoonAgentic ne peut pas démarrer : Cette base de données vient d'une version plus récente de MoonAgentic. Mets MoonAgentic à jour pour l'ouvrir.";
    check(newer, {
      failed: expect.stringMatching(/version plus récente.*Mets MoonAgentic à jour/),
    });
    check("MoonAgentic tourne déjà sur ce dossier de données (/home/moi/.moonagentic).", {
      failed: has("tourne déjà"),
    });
    check("Sauvegarde de la base : x", undefined);
    check("[fil] fil-1 arrêté par l'utilisateur · source : EADDRINUSE · était running", undefined);
    check("[client-error] (ordinateur) MoonAgentic ne peut pas démarrer : faux", undefined);
    check("Hermes : erreur EADDRINUSE sur le port distant", undefined);
    check("Skills : « test » — MoonAgentic tourne déjà sur ce dossier de données", undefined);
    check("Le port 4999 est déjà pris (EADDRINUSE) : un autre programme l'utilise.", {
      failed: has("port est déjà pris"),
    });
    expect([1, 2, 3].map(restartDelay)).toEqual([1_000, 2_000, 4_000]);
    expect(restartDelay(30)).toBe(MAX_RESTART_DELAY_MS);

    const sh = "Bienvenue\n__MOONAGENTIC_PATH__/opt/homebrew/bin:/usr/bin__MOONAGENTIC_PATH__";
    expect(pathFromShell(sh)).toBe("/opt/homebrew/bin:/usr/bin");
    expect(pathFromShell("rien")).toBeUndefined();
    expect(mergePaths("/opt/homebrew/bin:/usr/bin", "/usr/bin:/bin")).toBe(
      "/opt/homebrew/bin:/usr/bin:/bin",
    );

    const file = path.join(tempDir("moonagentic-desktop-"), "settings.json");
    expect(readSettings(file)).toEqual(DEFAULTS);
    const s1 = { preventSleep: false, backgroundHintShown: true };
    const s2 = {
      preventSleep: true,
      backgroundHintShown: true,
      notificationsEnabled: true,
      mutedProjects: ["p1"],
    };
    for (const s of [s1, s2]) {
      writeSettings(file, s);
      expect(readSettings(file)).toEqual(s);
    }
    fs.writeFileSync(file, "{oops");
    expect(readSettings(file)).toEqual(DEFAULTS);

    expect(stateLabel({ kind: "ready", url: "x" }, 4747)).toBe("En marche, port 4747");
    for (const [cause, advice] of [
      ["EACCES", "Accès"],
      ["ENOSPC", "Stockage"],
      ["EADDRINUSE", "Adresse"],
      ["ENOENT", "introuvable"],
      ["SQLITE_CORRUPT", "copie"],
      ["SQLITE_BUSY", "occupée"],
    ] as const) {
      const result = startupAdvice(cause + " /private/secret");
      expect(result).toContain(advice);
      expect(result).not.toContain("secret");
    }
    const page = statusPage({ kind: "restarting", reason: "<b>port</b>" }, "C:\\logs");
    expect(page).toContain("MoonAgentic redémarre");
    expect(page).not.toContain("<b>port</b>");

    expect(renameImports(`import { a } from "./a.ts";\nexport { b } from '../b.ts';`)).toBe(
      `import { a } from "./a.js";\nexport { b } from '../b.js';`,
    );
    expect(renameImports(`const s = new URL("./server.ts", import.meta.url);`)).toBe(
      `const s = new URL("./server.js", import.meta.url);`,
    );
    expect(renameImports(`import x from "zod";`)).toBe(`import x from "zod";`);
  });
});

describe("ServerProcess", () => {
  it.each([
    ["reports address and stops cleanly", {}],
    ["waits for launcher over IPC on Windows", { platform: "win32" as const }],
  ])("%s", async (_label, extra) => {
    const { server, states } = run("steady", extra);
    server.start();
    await until(() => count(states, "ready") >= 1);
    expect(server.state).toEqual({ kind: "ready", url: "http://127.0.0.1:4999/#token=abc" });
    await server.stop();
    expect(kinds(states)).toBe("starting,ready,stopping,stopped");
  });

  it("handles stop during restart, auto-restart on crash, already-running, and hung server logs", async () => {
    const q = run("steady");
    q.server.start();
    await until(() => count(q.states, "ready") >= 1);
    const restarting = q.server.restart();
    await q.server.stop();
    await restarting;
    await sleep(40);
    expect([q.server.state.kind, count(q.states, "starting")]).toEqual(["stopped", 1]);

    const c = run("crash", { restartDelay: () => 30 });
    c.server.start();
    await until(() => count(c.states, "ready") >= 2);
    await c.server.stop();
    expect(kinds(c.states.slice(0, 5))).toBe("starting,ready,restarting,starting,ready");
    expect(c.server.state.kind).toBe("stopped");

    const a = run("already");
    a.server.start();
    await until(() => hasRestart(a.states, "repart"));
    await a.server.stop();
    expect(a.states.filter((s) => s.kind === "restarting").at(-1)).toEqual({
      kind: "restarting",
      reason: expect.stringMatching(/tourne déjà.*Nouvel essai : il repart dans 1 s\./),
    });

    const dir = tempDir("moonagentic-srvlog-");
    const messages: unknown[] = [];
    const h = run("hang", {
      logDir: dir,
      heartbeatLimitMs: 100,
      onMessage: (m) => messages.push(m),
    });
    h.server.start();
    await until(() => count(h.states, "restarting") >= 1);
    await h.server.stop();
    expect(messages).toEqual([{ moon: "hello" }]);
    expect(hasRestart(h.states, "ne répondait plus")).toBe(true);
    const logs = fs.readdirSync(dir).filter((f) => /^moonagentic-\d{4}-\d{2}-\d{2}\.log$/.test(f));
    expect(logs).toHaveLength(1);
    const text = fs.readFileSync(path.join(dir, logs[0]!), "utf8");
    expect(text).toContain("MoonAgentic démarre");
    expect(text).toContain("Le serveur ne répond plus");
    expect(text).not.toContain("secret_token_12345");
  });

  it("handles split UTF-8/CRLF, port-in-use reason, and missing executable retries", async () => {
    const sp = run("split");
    sp.server.start();
    await until(() => sp.server.state.kind === "ready");
    expect(kinds(sp.states)).toBe("starting,ready");
    expect(sp.server.state).toEqual({ kind: "ready", url: "http://127.0.0.1:4999/#token=abc" });
    await sp.server.stop();

    const rn = run("runtime-noise");
    rn.server.start();
    await until(() => rn.server.state.kind === "ready");
    await sleep(60);
    expect(kinds(rn.states)).toBe("starting,ready");
    expect(rn.server.state).toEqual({ kind: "ready", url: "http://127.0.0.1:4999/#token=abc" });
    await rn.server.stop();

    const p = run("port");
    p.server.start();
    await until(() => p.server.state.kind === "restarting");
    await sleep(40);
    expect(p.server.state).toEqual({
      kind: "restarting",
      reason: expect.stringContaining("port est déjà pris"),
    });
    await p.server.stop();

    const missing = path.join(os.tmpdir(), "moonagentic-introuvable", "electron");
    const m = run("steady", { command: missing, restartDelay: () => 30 });
    m.server.start();
    await until(() => count(m.states, "starting") >= 2);
    expect(hasRestart(m.states, "Impossible de lancer le serveur")).toBe(true);
    const before = Date.now();
    await m.server.stop();
    expect(Date.now() - before).toBeLessThan(1_000);
    expect(m.server.state.kind).toBe("stopped");
  });

  it.each([
    ["immediately on fatal stderr", "cannot", 0, true],
    ["when fatal stderr arrives after exit", "cannot", 120, false],
    ["when final fatal line has no newline", "cannot-unended", 0, false],
  ])("fails without restarting %s", async (_label, mode, delayMs, checkUi) => {
    held.ms = delayMs;
    const { server, states } = run(mode, { restartDelay: () => 30 });
    server.start();
    await until(() => count(states, "failed") >= 1);
    if (mode === "cannot") await sleep(60);
    expect(count(states, "starting")).toBe(1);
    expect(server.state).toEqual({
      kind: "failed",
      reason: expect.stringMatching(/abîmée.*remplace x par la sauvegarde y/),
    });
    if (checkUi) {
      expect(stateLabel(server.state, 4747)).toBe("Ne peut pas démarrer");
      expect(statusPage(server.state, "/logs")).toContain("MoonAgentic ne peut pas démarrer");
    }
    await server.stop();
  });

  it.skipIf(process.platform === "win32")(
    "starts once on restart even if previous child closes output late",
    async () => {
      const { server, states } = run("lingering");
      server.start();
      await until(() => server.state.kind === "ready");
      await server.restart();
      await until(() => count(states, "ready") >= 2);
      expect(kinds(states)).toBe("starting,ready,stopping,stopped,starting,ready");
      await server.stop();
    },
  );
});

describe("stripServerSrc", () => {
  it("leaves JS plus legacy hermes-bridge.ts, both running as MCP servers", async () => {
    const init =
      '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}\n';
    type Ans = { answer?: { result?: { serverInfo?: { name?: string } } }; said: string };
    const asHermes = (script: string) =>
      new Promise<Ans>((resolve) => {
        const child = spawn(process.execPath, [script, "http://127.0.0.1:1", "no-token"]);
        let [out, said] = ["", ""];
        const stop = setTimeout(() => child.kill(), 20_000);
        child.stdout.on("data", (c) => ((out += c), out.includes("\n") && child.stdin.end()));
        child.stderr.on("data", (c) => (said += c));
        child.on("close", () => {
          clearTimeout(stop);
          const line = out.split("\n").find((l) => l.includes('"id":1'));
          resolve({ ...(line ? { answer: JSON.parse(line) } : {}), said });
        });
        child.stdin.on("error", () => undefined);
        child.stdin.write(init);
      });

    const src = path.join(tempDir("moon-strip-"), "src");
    fs.cpSync(fileURLToPath(new URL("../../server/src", import.meta.url)), src, {
      recursive: true,
    });
    stripServerSrc(src);
    expect(fs.existsSync(path.join(src, "bin.js"))).toBe(true);
    const files = fs.readdirSync(src, { recursive: true }).map(String);
    expect(files.filter((f) => f.endsWith(".ts"))).toEqual(["hermes-bridge.ts"]);
    for (const name of ["hermes-bridge.ts", "hermes-bridge.js"]) {
      const res = await asHermes(path.join(src, name));
      expect(res.said).not.toMatch(/Cannot find module/);
      expect(res.answer?.result?.serverInfo?.name).toBe("moonagentic");
    }
  }, 60_000);

  it("boots the staged packaged server (plain JS, no TS stripping) over ServerProcess and serves HTTP + IPC", async () => {
    const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
    const stageRoot = tempDir("moon-packaged-smoke-");
    const stageServer = path.join(stageRoot, "server");
    const stageSrc = path.join(stageServer, "src");
    const stageMods = path.join(stageServer, "node_modules");
    const stageWebDist = path.join(stageRoot, "web", "dist");
    const dataDir = path.join(stageRoot, "data");

    fs.mkdirSync(stageMods, { recursive: true });
    fs.mkdirSync(stageWebDist, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    // Mirror apps/desktop/scripts/stage.ts: plain JS server + stripped @moonagentic/protocol + web/dist.
    fs.copyFileSync(
      path.join(repoRoot, "apps", "server", "package.json"),
      path.join(stageServer, "package.json"),
    );
    fs.cpSync(path.join(repoRoot, "apps", "server", "src"), stageSrc, { recursive: true });
    stripServerSrc(stageSrc);
    stageProtocol(
      path.join(repoRoot, "packages", "protocol", "src"),
      path.join(stageMods, "@moonagentic", "protocol"),
    );

    const staged = JSON.parse(
      fs.readFileSync(path.join(stageMods, "@moonagentic", "protocol", "package.json"), "utf8"),
    );
    const initial = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "packages", "protocol", "package.json"), "utf8"),
    );
    expect(Object.keys(staged.exports)).toEqual(Object.keys(initial.exports));
    for (const entry of Object.values(staged.exports) as string[]) {
      expect(entry).toMatch(/\.js$/);
      expect(fs.existsSync(path.join(stageMods, "@moonagentic", "protocol", entry))).toBe(true);
    }
    // Link production runtime dependencies into staged hoisted node_modules (junction works unprivileged on Windows).
    const linkType = process.platform === "win32" ? "junction" : "dir";
    const linkDep = (fromBase: string, name: string) => {
      const source = path.join(fromBase, name);
      if (!fs.existsSync(source)) return;
      const target = path.join(stageMods, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.symlinkSync(fs.realpathSync(source), target, linkType);
    };
    const serverMods = path.join(repoRoot, "apps", "server", "node_modules");
    for (const dep of ["ws", "@agentclientprotocol", "@anthropic-ai"]) linkDep(serverMods, dep);
    linkDep(path.join(repoRoot, "packages", "protocol", "node_modules"), "zod");

    fs.writeFileSync(
      path.join(stageWebDist, "index.html"),
      "<!doctype html><title>MoonAgentic Packaged Smoke</title>",
      "utf8",
    );

    const states: ServerState[] = [];
    const ipcMessages: unknown[] = [];
    const srv = new ServerProcess({
      command: process.execPath,
      script: path.join(stageSrc, "server.js"),
      // Disabling runtime type-stripping guarantees zero unstripped `.ts` imports remain in the bundle.
      nodeArgs: ["--no-experimental-strip-types", "--max-semi-space-size=2"],
      args: ["--port", "0", "--data-dir", dataDir],
      env: () => ({
        ...process.env,
        MOONAGENTIC_DESKTOP: "1",
        MOONAGENTIC_NO_OPEN: "1",
      }),
      onState: (state) => states.push(state),
      onMessage: (message) => ipcMessages.push(message),
    });

    try {
      srv.start();
      await until(() => srv.state.kind === "ready" || srv.state.kind === "failed");
      expect(srv.state.kind).toBe("ready");
      if (srv.state.kind !== "ready") return;

      const parsed = new URL(srv.state.url);
      expect(parsed.hostname).toBe("127.0.0.1");
      expect(Number(parsed.port)).toBeGreaterThan(0);
      expect(parsed.hash).toMatch(/^#token=.+/);

      // Child server announces itself to the Electron shell over IPC.
      await until(() =>
        ipcMessages.some(
          (m) => !!m && typeof m === "object" && (m as { moon?: unknown }).moon === "hello",
        ),
      );

      // Staged web UI is served from ../../web/dist and protected API routes enforce authentication.
      const indexRes = await fetch(`${parsed.origin}/`);
      expect(indexRes.status).toBe(200);
      expect(await indexRes.text()).toContain("MoonAgentic Packaged Smoke");

      const unauth = await fetch(`${parsed.origin}/api/widget`);
      expect(unauth.status).toBe(401);
    } finally {
      await srv.stop();
    }
    expect(srv.state.kind).toBe("stopped");
  }, 60_000);

  it("persists interfaceLocked and lockDeadline in settings.json", async () => {
    const { readSettings, writeSettings } = await import("../src/settings.ts");
    const file = path.join(tempDir("moon-settings-lock-"), "settings.json");
    const deadline = Date.now() + 60_000;
    expect(
      writeSettings(file, {
        preventSleep: true,
        backgroundHintShown: true,
        interfaceLocked: true,
        lockDeadline: deadline,
      }),
    ).toBe(true);
    expect(readSettings(file)).toMatchObject({
      interfaceLocked: true,
      lockDeadline: deadline,
    });
  });
});
