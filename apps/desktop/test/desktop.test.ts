import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { renameImports, stripServerSrc } from "../scripts/strip.ts";
import {
  MAX_RESTART_DELAY_MS,
  readLine,
  restartDelay,
  ServerProcess,
  type ServerState,
} from "../src/server-process.ts";
import { DEFAULTS, readSettings, writeSettings } from "../src/settings.ts";
import { mergePaths, pathFromShell } from "../src/shell-path.ts";
import { stateLabel, statusPage } from "../src/status-page.ts";

/** For one test: the parent reads a child's error output only a while after the child's exit. */
const held = vi.hoisted(() => ({ ms: 0 }));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const spawn = ((...call: Parameters<typeof actual.spawn>) => {
    const child = actual.spawn(...call);
    const ms = held.ms;
    if (ms > 0 && child.stderr) {
      // Paused before anything listens: what the child wrote waits in the pipe.
      child.stderr.pause();
      child.once("exit", () => setTimeout(() => child.stderr?.resume(), ms));
    }
    return child;
  }) as typeof actual.spawn;
  return { ...actual, default: { ...actual, spawn }, spawn };
});

const fake = fileURLToPath(new URL("./fake-launcher.ts", import.meta.url));

describe("readLine", () => {
  it("finds the address the server prints once ready", () => {
    expect(readLine("MoonAgentic est prêt : http://127.0.0.1:4747/#token=a-b_c")).toEqual({
      ready: "http://127.0.0.1:4747/#token=a-b_c",
    });
  });

  it("says why the server is down", () => {
    expect(readLine("Error: listen EADDRINUSE: address already in use 127.0.0.1:4747")).toEqual({
      failed: expect.stringContaining("port est déjà pris"),
    });
    // Its supervisor's line says it starts again: less than a reason given before it.
    expect(
      readLine("Le serveur s'est arrêté sur une erreur (code 1) : il redémarre dans 1 s."),
    ).toEqual({ restarting: expect.stringContaining("redémarre") });
    expect(
      readLine("Le serveur ne répond plus depuis 60 s : il est arrêté, puis relancé."),
    ).toEqual({ restarting: expect.stringContaining("ne répondait plus") });
    expect(
      readLine(
        "MoonAgentic ne peut pas démarrer : Cette base de données vient d'une version plus récente de MoonAgentic. Mets MoonAgentic à jour pour l'ouvrir.",
      ),
    ).toEqual({ failed: expect.stringMatching(/version plus récente.*Mets MoonAgentic à jour/) });
    expect(
      readLine("MoonAgentic tourne déjà sur ce dossier de données (/home/moi/.moonagentic)."),
    ).toEqual({ failed: expect.stringContaining("tourne déjà") });
    expect(readLine("Sauvegarde de la base : x")).toBeUndefined();
  });
});

describe("restartDelay", () => {
  it("waits longer after each failure, up to a minute", () => {
    expect([1, 2, 3].map(restartDelay)).toEqual([1_000, 2_000, 4_000]);
    expect(restartDelay(30)).toBe(MAX_RESTART_DELAY_MS);
  });
});

describe("ServerProcess", () => {
  const run = (
    mode: string,
    extra: Partial<ConstructorParameters<typeof ServerProcess>[0]> = {},
  ) => {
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

  it("reports the address, then stops when asked", async () => {
    const { server, states } = run("steady");
    server.start();
    await until(() => states.some((x) => x.kind === "ready"));
    expect(server.state).toEqual({ kind: "ready", url: "http://127.0.0.1:4999/#token=abc" });
    await server.stop();
    expect(states.map((s) => s.kind)).toEqual(["starting", "ready", "stopping", "stopped"]);
  });

  it("waits for the launcher to end when only its channel can ask it to (Windows)", async () => {
    const { server, states } = run("steady", { platform: "win32" });
    server.start();
    await until(() => states.some((x) => x.kind === "ready"));
    await server.stop();
    expect(states.map((s) => s.kind)).toEqual(["starting", "ready", "stopping", "stopped"]);
  });

  it("does not start again when quitting during a restart", async () => {
    const { server, states } = run("steady");
    server.start();
    await until(() => states.some((x) => x.kind === "ready"));
    const restarting = server.restart();
    await server.stop();
    await restarting;
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(server.state.kind).toBe("stopped");
    expect(states.filter((s) => s.kind === "starting")).toHaveLength(1);
  });

  it("starts the launcher again when it ends by itself", async () => {
    const { server, states } = run("crash", { restartDelay: () => 30 });
    server.start();
    await until(() => states.filter((x) => x.kind === "ready").length >= 2);
    await server.stop();
    const kinds = states.map((s) => s.kind);
    expect(kinds.slice(0, 5)).toEqual(["starting", "ready", "restarting", "starting", "ready"]);
    expect(server.state.kind).toBe("stopped");
  });

  it("keeps saying why the server ended once it has ended", async () => {
    const { server, states } = run("already");
    server.start();
    await until(() => states.some((x) => x.kind === "restarting" && x.reason.includes("repart")));
    await server.stop();
    const restarting = states.filter((s) => s.kind === "restarting");
    expect(restarting.at(-1)).toEqual({
      kind: "restarting",
      reason: expect.stringMatching(/tourne déjà.*Nouvel essai : il repart dans 1 s\./),
    });
  });

  it("writes redacted daily logs, hides heartbeats from onMessage, and restarts a hung server", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-srvlog-"));
    const messages: unknown[] = [];
    const { server, states } = run("hang", {
      logDir: dir,
      heartbeatLimitMs: 100,
      onMessage: (message) => messages.push(message),
    });
    try {
      server.start();
      await until(() => states.some((x) => x.kind === "restarting"));
      await server.stop();
      expect(messages).toEqual([{ moon: "hello" }]);
      expect(
        states.some((s) => s.kind === "restarting" && s.reason.includes("ne répondait plus")),
      ).toBe(true);
      const logFiles = readdirSync(dir).filter((f) =>
        /^moonagentic-\d{4}-\d{2}-\d{2}\.log$/.test(f),
      );
      expect(logFiles).toHaveLength(1);
      const text = readFileSync(path.join(dir, logFiles[0]!), "utf8");
      expect(text).toContain("MoonAgentic démarre");
      expect(text).toContain("Le serveur ne répond plus");
      expect(text).not.toContain("secret_token_12345");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ServerProcess, when things go wrong (N4, N37)", () => {
  const run = (
    mode: string,
    extra: Partial<ConstructorParameters<typeof ServerProcess>[0]> = {},
  ) => {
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

  it("reads a line cut in the middle of a character, and one ended by \\r\\n", async () => {
    const { server, states } = run("split");
    server.start();
    await until(() => server.state.kind === "ready");
    expect(states.map((s) => s.kind)).toEqual(["starting", "ready"]);
    expect(server.state).toEqual({ kind: "ready", url: "http://127.0.0.1:4999/#token=abc" });
    await server.stop();
  });

  it("does not start again a server that cannot open its database, and says why", async () => {
    const { server, states } = run("cannot", { restartDelay: () => 30 });
    server.start();
    await until(() => server.state.kind === "failed");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(states.filter((s) => s.kind === "starting")).toHaveLength(1);
    expect(server.state).toEqual({
      kind: "failed",
      reason: expect.stringMatching(/abîmée.*remplace x par la sauvegarde y/),
    });
    expect(stateLabel(server.state, 4747)).toBe("Ne peut pas démarrer");
    expect(statusPage(server.state, "/logs")).toContain("MoonAgentic ne peut pas démarrer");
    await server.stop();
  });

  it("still says why, and that it cannot start, when the reason is read after the launcher's exit", async () => {
    held.ms = 120;
    try {
      const { server, states } = run("cannot", { restartDelay: () => 30 });
      server.start();
      await until(() => states.some((s) => s.kind === "failed"));
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(states.filter((s) => s.kind === "starting")).toHaveLength(1);
      // Never « it starts again » once it has ended for good: nothing would start it.
      expect(server.state).toEqual({
        kind: "failed",
        reason: expect.stringMatching(/abîmée.*remplace x par la sauvegarde y/),
      });
      await server.stop();
    } finally {
      held.ms = 0;
    }
  });

  it("reads a last line that has no end of line", async () => {
    const { server } = run("cannot-unended");
    server.start();
    await until(() => server.state.kind === "failed");
    expect(server.state).toEqual({
      kind: "failed",
      reason: expect.stringMatching(/abîmée.*remplace x par la sauvegarde y/),
    });
    await server.stop();
  });

  // Ended by its signal, which Windows does not have.
  it.skipIf(process.platform === "win32")(
    "starts once when asked to start again, though the run before closes its output late",
    async () => {
      const { server, states } = run("lingering");
      server.start();
      await until(() => server.state.kind === "ready");
      await server.restart();
      await until(() => states.filter((s) => s.kind === "ready").length >= 2);
      expect(states.map((s) => s.kind)).toEqual([
        "starting",
        "ready",
        "stopping",
        "stopped",
        "starting",
        "ready",
      ]);
      await server.stop();
    },
  );

  it("keeps the server's own reason when its supervisor then says it starts again", async () => {
    const { server } = run("port");
    server.start();
    await until(() => server.state.kind === "restarting");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(server.state).toEqual({
      kind: "restarting",
      reason: expect.stringContaining("port est déjà pris"),
    });
    await server.stop();
  });

  it("tries again when the program itself cannot be started, and stops at once", async () => {
    const missing = path.join(os.tmpdir(), "moonagentic-introuvable", "electron");
    const { server, states } = run("steady", { command: missing, restartDelay: () => 30 });
    server.start();
    await until(() => states.filter((s) => s.kind === "starting").length >= 2);
    expect(
      states.some(
        (s) => s.kind === "restarting" && s.reason.includes("Impossible de lancer le serveur"),
      ),
    ).toBe(true);
    const before = Date.now();
    await server.stop();
    expect(Date.now() - before).toBeLessThan(1_000);
    expect(server.state.kind).toBe("stopped");
  });
});

describe("login shell PATH", () => {
  it("reads the PATH between its marks, whatever else the shell printed", () => {
    expect(
      pathFromShell(
        "Bienvenue\n__MOONAGENTIC_PATH__/opt/homebrew/bin:/usr/bin__MOONAGENTIC_PATH__",
      ),
    ).toBe("/opt/homebrew/bin:/usr/bin");
    expect(pathFromShell("rien")).toBeUndefined();
  });

  it("puts the shell's folders first, each once", () => {
    expect(mergePaths("/opt/homebrew/bin:/usr/bin", "/usr/bin:/bin")).toBe(
      "/opt/homebrew/bin:/usr/bin:/bin",
    );
  });
});

describe("settings", () => {
  it("keeps sleep prevention on unless turned off", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-desktop-"));
    try {
      const file = path.join(dir, "settings.json");
      expect(readSettings(file)).toEqual(DEFAULTS);
      writeSettings(file, { preventSleep: false, backgroundHintShown: true });
      expect(readSettings(file)).toEqual({ preventSleep: false, backgroundHintShown: true });
      writeSettings(file, {
        preventSleep: true,
        backgroundHintShown: true,
        notificationsEnabled: true,
        mutedProjects: ["p1"],
      });
      expect(readSettings(file)).toEqual({
        preventSleep: true,
        backgroundHintShown: true,
        notificationsEnabled: true,
        mutedProjects: ["p1"],
      });
      writeFileSync(file, "{oops");
      expect(readSettings(file)).toEqual(DEFAULTS);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("status page", () => {
  it("names the state and escapes what it shows", () => {
    expect(stateLabel({ kind: "ready", url: "x" }, 4747)).toBe("En marche, port 4747");
    const page = statusPage({ kind: "restarting", reason: "<b>port</b>" }, "C:\\logs");
    expect(page).toContain("MoonAgentic redémarre");
    expect(page).not.toContain("<b>port</b>");
  });
});

describe("renameImports", () => {
  it("points relative imports and module URLs at the JavaScript files", () => {
    expect(renameImports(`import { a } from "./a.ts";\nexport { b } from '../b.ts';`)).toBe(
      `import { a } from "./a.js";\nexport { b } from '../b.js';`,
    );
    expect(renameImports(`const s = new URL("./server.ts", import.meta.url);`)).toBe(
      `const s = new URL("./server.js", import.meta.url);`,
    );
    expect(renameImports(`import x from "zod";`)).toBe(`import x from "zod";`);
  });
});

describe("stripServerSrc", () => {
  /** Starts a script the way Hermes starts its MCP servers, and gives its answer to `initialize`. */
  const asHermes = (script: string) =>
    new Promise<{ answer?: { result?: { serverInfo?: { name?: string } } }; said: string }>(
      (resolve) => {
        const child = spawn(process.execPath, [script, "http://127.0.0.1:1", "no-token"]);
        let out = "";
        let said = "";
        const stop = setTimeout(() => child.kill(), 20_000);
        child.stdout.on("data", (chunk) => {
          out += chunk;
          if (out.includes("\n")) child.stdin.end();
        });
        child.stderr.on("data", (chunk) => (said += chunk));
        child.on("close", () => {
          clearTimeout(stop);
          const line = out.split("\n").find((l) => l.includes('"id":1'));
          resolve({ ...(line ? { answer: JSON.parse(line) } : {}), said });
        });
        child.stdin.on("error", () => undefined);
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })}\n`,
        );
      },
    );

  it("leaves only JavaScript, and the path an earlier version gave Hermes for its bridge", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moon-strip-"));
    try {
      const src = path.join(dir, "src");
      cpSync(fileURLToPath(new URL("../../server/src", import.meta.url)), src, { recursive: true });
      stripServerSrc(src);
      expect(existsSync(path.join(src, "bin.js"))).toBe(true);
      const typed = readdirSync(src, { recursive: true }).filter((f) => String(f).endsWith(".ts"));
      expect(typed).toEqual(["hermes-bridge.ts"]);
      // Hermes's `config.yaml` was written once, by the version that connected it: the script
      // it names must still be an MCP server after the update.
      for (const name of ["hermes-bridge.ts", "hermes-bridge.js"]) {
        const run = await asHermes(path.join(src, name));
        expect(run.said).not.toMatch(/Cannot find module/);
        expect(run.answer?.result?.serverInfo?.name).toBe("moonagentic");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
