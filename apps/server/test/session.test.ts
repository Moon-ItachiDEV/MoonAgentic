import { writeFileSync } from "node:fs";
import path from "node:path";
import type * as acp from "@agentclientprotocol/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  agentEnv,
  AgentSession,
  electronEnv,
  jsonLines,
  needsSignIn,
  PROMPT_INACTIVITY_MS,
  PROMPT_QUIET_MS,
  settingOptions,
} from "../src/session.ts";
import { AgentPool } from "../src/sessions.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
type StartOpts = Parameters<typeof AgentSession.start>[0];
const handlers = (over: Partial<StartOpts["handlers"]> = {}): StartOpts["handlers"] => ({
  onUpdate: () => undefined,
  requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
  onExit: () => undefined,
  ...over,
});
const writeScript = (prefix: string, name: string, code: string) => {
  const dir = cleanup.dir(prefix);
  const file = path.join(dir, name);
  writeFileSync(file, code);
  return { dir, file };
};

async function filtered(chunks: string[]) {
  const others: string[] = [];
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
      c.close();
    },
  }).pipeThrough(jsonLines((l) => others.push(l)));
  let passed = "";
  const dec = new TextDecoder();
  for await (const p of stream) passed += dec.decode(p, { stream: true });
  return { passed, others };
}

describe("session stream, env, and option helpers", () => {
  it("filters JSON lines, caps non-JSON lines, strips agentEnv/electronEnv, and maps settingOptions", async () => {
    expect(
      await filtered([
        'Bienvenue\r\n{"id":1}\n',
        "Open the following link to authenticate the ACP server: https://exa",
        'mple.test/o\n\n  {"id":2,"te',
        'xt":"Open the following link"}\r\n{"id":3}\ndernière ligne sans fin',
      ]),
    ).toEqual({
      passed: '{"id":1}\n{"id":2,"text":"Open the following link"}\r\n{"id":3}\n',
      others: [
        "Bienvenue",
        "Open the following link to authenticate the ACP server: https://example.test/o",
        "dernière ligne sans fin",
      ],
    });
    expect(await filtered(["x".repeat(5000), "y".repeat(5000), '\n{"id":1}\n'])).toEqual({
      passed: '{"id":1}\n',
      others: ["x".repeat(2000)],
    });

    expect([PROMPT_QUIET_MS, PROMPT_INACTIVITY_MS]).toEqual([600_000, 1_800_000]);
    expect(
      agentEnv({
        PATH: "/usr/bin",
        HOME: "/home/u",
        ANTHROPIC_API_KEY: "sk-ant-keep",
        MOONAGENTIC_DEMO_MODELS: "options",
        MOONAGENTIC_DEMO_DELAY_MS: "0",
        MOONAGENTIC_TOKEN: "root-secret",
        MOONAGENTIC_GITHUB_TOKEN: "gho_secret",
        MOONAGENTIC_COORDINATOR_BOOTSTRAP: "boot",
        MOONAGENTIC_COORDINATOR_URL: "http://127.0.0.1:4747",
        MOONAGENTIC_HOME: "/home/u/.moonagentic",
        GH_TOKEN: "ghp_host",
        GITHUB_TOKEN: "ghp_host2",
        gh_enterprise_token: "ghe_host",
        GIT_ASKPASS: "/bin/askpass",
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "credential.helper",
        GIT_CONFIG_VALUE_0: "!secret",
        TAILSCALE_AUTHKEY: "tskey-secret",
        NPM_TOKEN: "npm_secret",
        NOTIFY_SOCKET: "/run/systemd/notify",
      }),
    ).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/u",
      ANTHROPIC_API_KEY: "sk-ant-keep",
      MOONAGENTIC_DEMO_MODELS: "options",
      MOONAGENTIC_DEMO_DELAY_MS: "0",
    });

    const eEnv = { PATH: "/bin", ELECTRON_RUN_AS_NODE: "1" };
    const plain = { PATH: "/bin" };
    expect(electronEnv("/app/MoonAgentic", eEnv, "/app/MoonAgentic")).toEqual(eEnv);
    expect(electronEnv("/usr/local/bin/agy", eEnv, "/app/MoonAgentic")).toEqual(plain);
    expect(electronEnv("/usr/local/bin/agy", plain, "/usr/bin/node")).toBe(plain);

    const sel = (
      id: string,
      category: acp.SessionConfigOption["category"],
      values: string[],
    ): acp.SessionConfigOption => ({
      id,
      name: id,
      ...(category !== undefined ? { category } : {}),
      type: "select",
      currentValue: values[0]!,
      options: values.map((v) => ({ value: v, name: v })),
    });
    expect(
      settingOptions([
        sel("model", "model", ["gemini-4-neon"]),
        sel("mode", "mode", ["default", "plan"]),
        sel("thought_level", "thought_level", ["low", "medium", "high"]),
        sel("thinking_level", "model_config", ["low", "high"]),
        sel("reasoning_effort", "other", ["minimal", "max"]),
        sel("effort", undefined, ["bas", "haut"]),
        sel("effort", "model", ["a", "b"]),
      ]).map((s) => ({ id: s.id, kind: s.kind })),
    ).toEqual([
      { id: "mode", kind: "mode" },
      { id: "thought_level", kind: "effort" },
      { id: "thinking_level", kind: "effort" },
      { id: "reasoning_effort", kind: "effort" },
      { id: "effort", kind: "effort" },
    ]);
  });
});

describe("ACP sign-in, authWhenAsked, overlapped stdin, env isolation, and exit drain", () => {
  it("detects sign-in prompts on stdout/stderr without leaking the link", async () => {
    const start = (login?: string, output = "log") => {
      const { dir, file } = writeScript(
        "moonagentic-session-",
        "agent.mjs",
        `process.stdin.once("data", () => {
          console.${output}("Avant");
          console.${output}("Open the following link to authenticate the ACP server:");
          console.${output}("https://example.test/o?x=1");
        }); setInterval(() => {}, 1000);`,
      );
      return AgentSession.start({
        launch: { command: process.execPath, args: [file], ...(login ? { login } : {}) },
        cwd: dir,
        previousSessionId: null,
        handlers: handlers(),
      });
    };
    for (const out of ["log", "error"] as const) {
      const withHint = await start("lance « agy »", out).catch((e: unknown) => e);
      expect(withHint).toBeInstanceOf(Error);
      expect((withHint as Error).message).toBe(
        "Connecte-toi d'abord avec ton compte : lance « agy ».",
      );
      expect(needsSignIn(withHint)).toBe(true);

      const noHint = await start(undefined, out).catch((e: unknown) => e);
      expect((noHint as Error).message).toContain("Avant");
      expect((noHint as Error).message).toContain("L'agent demande d'abord une connexion");
      expect((noHint as Error).message).not.toContain("example.test");
      expect(needsSignIn(noHint)).toBe(true);
    }
  });

  it("handles authWhenAsked (signed in, challenged, eager, and session/resume) and overlappedStdin", async () => {
    const startAuth = (
      signedIn: boolean,
      authWhenAsked: boolean,
      previousSessionId: string | null = null,
    ) => {
      const { dir, file } = writeScript(
        "moonagentic-session-",
        "agent.mjs",
        `import { createInterface } from "node:readline";
        let signedIn = ${signedIn};
        const reply = (id, body) => console.log(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
        createInterface({ input: process.stdin }).on("line", (line) => {
          const { id, method } = JSON.parse(line);
          if (method === "initialize") reply(id, { result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } }, authMethods: [{ id: "oauth-personal", name: "Compte" }, { id: "gemini-api-key", name: "Clé" }] } });
          else if (method === "authenticate") { signedIn = true; reply(id, { result: {} }); }
          else if (method === "session/new") reply(id, signedIn ? { result: { sessionId: "s1" } } : { error: { code: -32000, message: "Authentication required" } });
          else if (method === "session/resume" || method === "session/load") reply(id, signedIn ? { result: {} } : { error: { code: -32000, message: "Authentication required" } });
          if (method !== "initialize") console.error(method.toUpperCase());
          if (method.startsWith("session/") && signedIn) process.exit(3);
        });`,
      );
      let exit!: (r: string | undefined) => void;
      const exited = new Promise<string | undefined>((r) => (exit = r));
      return AgentSession.start({
        launch: {
          command: process.execPath,
          args: [file],
          authMethodId: "oauth-personal",
          ...(authWhenAsked ? { authWhenAsked } : {}),
        },
        cwd: dir,
        previousSessionId,
        handlers: handlers({ onExit: exit }),
      }).then(async ({ fresh }) => ({ fresh, asked: (await exited) ?? "" }));
    };

    expect((await startAuth(true, true)).asked).not.toContain("AUTHENTICATE");
    expect((await startAuth(false, true)).asked).toContain("AUTHENTICATE");
    expect((await startAuth(true, false)).asked).toMatch(/^AUTHENTICATE\s+SESSION\/NEW/);
    const resumed = await startAuth(false, true, "s0");
    expect(resumed.fresh).toBe(false);
    expect(resumed.asked.split(/\s+/).filter(Boolean)).toEqual([
      "SESSION/RESUME",
      "AUTHENTICATE",
      "SESSION/RESUME",
    ]);

    const overlapped = await AgentSession.start({
      launch: {
        command: process.execPath,
        args: [path.join(import.meta.dirname, "../src/demo-agent.ts")],
        overlappedStdin: true,
      },
      cwd: cleanup.dir("moonagentic-overlapped-"),
      previousSessionId: null,
      handlers: handlers(),
    });
    expect(overlapped.sessionId).toBeTruthy();
    await overlapped.close();
  });

  it("strips host secrets from spawned ACP agents and drains late stdout chunks after exit", async () => {
    const keys = ["MOONAGENTIC_GITHUB_TOKEN", "GH_TOKEN", "MOONAGENTIC_TOKEN"] as const;
    const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    cleanup.add(() => {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
    });
    process.env.MOONAGENTIC_GITHUB_TOKEN = "gho_must_not_leak";
    process.env.GH_TOKEN = "ghp_must_not_leak";
    process.env.MOONAGENTIC_TOKEN = "root_must_not_leak";

    const envAgent = writeScript(
      "moonagentic-env-",
      "env-agent.mjs",
      `import { createInterface } from "node:readline";
      const send = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
      createInterface({ input: process.stdin }).on("line", (line) => {
        const { id, method } = JSON.parse(line);
        if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
        else if (method === "session/new") send({ id, result: { sessionId: "s1" } });
        else if (method === "session/prompt") {
          const leaked = ${JSON.stringify(keys)}.filter((k) => process.env[k] !== undefined);
          send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(leaked) } } } });
          send({ id, result: { stopReason: "end_turn" } });
        }
      });`,
    );
    let reply = "";
    const s1 = await AgentSession.start({
      launch: { command: process.execPath, args: [envAgent.file] },
      cwd: envAgent.dir,
      previousSessionId: null,
      handlers: handlers({
        onUpdate: (u) => {
          if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text")
            reply += u.content.text;
        },
      }),
    });
    cleanup.first(() => s1.close().catch(() => undefined));
    await s1.prompt("check env");
    expect(JSON.parse(reply)).toEqual([]);

    // Detached child finishes writing stdout chunks after agent exits.
    const { dir, file: late } = writeScript(
      "moonagentic-last-words-",
      "late.mjs",
      `import { writeSync } from "node:fs";
      setTimeout(() => { for (const text of ["commence ", "le ", "travail…"]) writeSync(1, JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } }) + "\\n"); }, 300);`,
    );
    const agent = path.join(dir, "agent.mjs");
    writeFileSync(
      agent,
      `import { spawn } from "node:child_process";
      import { writeSync } from "node:fs";
      import { createInterface } from "node:readline";
      const send = (m) => writeSync(1, JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        const { id, method } = JSON.parse(line);
        if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
        else if (method === "session/new") send({ id, result: { sessionId: "s1" } });
        else if (method === "session/prompt") {
          send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Je " } } } });
          spawn(process.execPath, [${JSON.stringify(late)}], { stdio: ["ignore", "inherit", "ignore"], detached: true }).unref();
          process.exit(1);
        }
      });`,
    );
    const words: string[] = [];
    let exited!: () => void;
    const exit = new Promise<void>((r) => (exited = r));
    const s2 = await AgentSession.start({
      launch: { command: process.execPath, args: [agent] },
      cwd: dir,
      previousSessionId: null,
      handlers: handlers({
        onUpdate: (u) => {
          if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text")
            words.push(u.content.text);
        },
        onExit: () => exited(),
      }),
    });
    cleanup.first(() => s2.close().catch(() => undefined));
    await s2.prompt("parle").catch(() => undefined);
    await exit;
    expect(words.join("")).toBe("Je commence le travail…");
  });
});

describe("prompt inactivity watchdog", () => {
  async function startMock(options: {
    inactivityMs?: number;
    quietMs?: number;
    onQuiet?: (since: number | undefined) => void;
    onUpdate?: (u: acp.SessionUpdate) => void;
    onConfig?: (c: { model: unknown; settings: unknown }) => void;
    requestPermission?: StartOpts["handlers"]["requestPermission"];
  }) {
    const { dir, file } = writeScript(
      "moonagentic-watchdog-",
      "agent.mjs",
      `import { createInterface } from "node:readline";
      const send = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
      const notify = (u) => send({ method: "session/update", params: { sessionId: "s1", update: u } });
      const timers = []; let pending = null;
      const clearAll = () => { for (const t of timers.splice(0)) { clearTimeout(t); clearInterval(t); } };
      const modelOpt = (v) => [{ id: "model", name: "Modèle", category: "model", type: "select", currentValue: v, options: [{ value: "m1", name: "M1" }, { value: "m2", name: "M2" }] }];
      createInterface({ input: process.stdin }).on("line", (line) => {
        const msg = JSON.parse(line);
        if (!msg.method) { if (msg.id === 99 && pending) { const r = pending; pending = null; r(msg.result); } return; }
        const { id, method, params } = msg;
        if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
        else if (method === "session/new") send({ id, result: { sessionId: "s1", modes: { availableModes: [{ id: "a", name: "Mode A" }, { id: "b", name: "Mode B" }], currentModeId: "a" }, configOptions: modelOpt("m1") } });
        else if (method === "session/cancel") clearAll();
        else if (method === "session/prompt") {
          const mode = params.prompt[0]?.text ?? "";
          if (mode === "progress") [
            () => notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "a" } }),
            () => notify({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "b" } }),
            () => notify({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Outil", kind: "read", status: "in_progress" }),
            () => notify({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" }),
            () => notify({ sessionUpdate: "plan", entries: [{ content: "Étape", priority: "high", status: "in_progress" }] }),
            () => send({ id, result: { stopReason: "end_turn" } }),
          ].forEach((fn, i) => timers.push(setTimeout(fn, 110 * (i + 1))));
          else if (mode === "usage") timers.push(setInterval(() => notify({ sessionUpdate: "usage_update", used: 100, size: 1000 }), 60));
          else if (mode === "config") { let n = 0; timers.push(setInterval(() => (++n % 2 ? notify({ sessionUpdate: "config_option_update", configOptions: modelOpt(n % 4 === 1 ? "m2" : "m1") }) : notify({ sessionUpdate: "current_mode_update", currentModeId: n % 4 === 2 ? "b" : "a" })), 60)); }
          else if (mode === "permission-finish" || mode === "permission-hang") {
            pending = () => { if (mode === "permission-finish") send({ id, result: { stopReason: "end_turn" } }); };
            send({ id: 99, method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId: "t1", title: "Éditer", kind: "edit", status: "pending" }, options: [{ optionId: "allow", name: "Autoriser", kind: "allow_once" }] } });
          }
        }
      });`,
    );
    let exited!: () => void;
    const exitPromise = new Promise<void>((r) => (exited = r));
    const session = await AgentSession.start({
      launch: { command: process.execPath, args: [file] },
      cwd: dir,
      previousSessionId: null,
      ...(options.inactivityMs !== undefined ? { inactivityMs: options.inactivityMs } : {}),
      ...(options.quietMs !== undefined ? { quietMs: options.quietMs } : {}),
      handlers: handlers({
        onUpdate: (u) => options.onUpdate?.(u),
        onQuiet: (s) => options.onQuiet?.(s),
        onConfig: (c) => options.onConfig?.(c),
        ...(options.requestPermission ? { requestPermission: options.requestPermission } : {}),
        onExit: () => exited(),
      }),
    });
    cleanup.first(() => session.close().catch(() => undefined));
    return { session, exitPromise };
  }

  it("warns on silence, cancels then closes on timeout, and resets only on real progress updates", async () => {
    const quiet: (number | undefined)[] = [];
    const started = Date.now();
    const h = await startMock({ inactivityMs: 400, quietMs: 150, onQuiet: (s) => quiet.push(s) });
    const events: string[] = [];
    const [origCancel, origClose] = [
      h.session.cancel.bind(h.session),
      h.session.close.bind(h.session),
    ];
    const cancelSpy = vi
      .spyOn(h.session, "cancel")
      .mockImplementation(async () => (events.push("cancel"), origCancel()));
    const closeSpy = vi
      .spyOn(h.session, "close")
      .mockImplementation(async () => (events.push("close"), origClose()));
    await expect(h.session.prompt("hang")).rejects.toThrow(/inactivité/i);
    expect([
      quiet.length,
      quiet[1],
      cancelSpy.mock.calls.length,
      closeSpy.mock.calls.length,
      events,
    ]).toEqual([2, undefined, 1, 1, ["cancel", "close"]]);
    expect(quiet[0]).toBeGreaterThanOrEqual(started);
    expect(Date.now() - (quiet[0] ?? 0)).toBeGreaterThanOrEqual(380);
    await h.exitPromise;

    const updates: acp.SessionUpdate["sessionUpdate"][] = [];
    const prog = await startMock({
      inactivityMs: 300,
      onUpdate: (u) => updates.push(u.sessionUpdate),
    });
    expect(await prog.session.prompt("progress")).toBe("end_turn");
    expect(updates).toEqual([
      "agent_message_chunk",
      "agent_thought_chunk",
      "tool_call",
      "tool_call_update",
      "plan",
    ]);

    // usage_update and config/mode updates do not reset inactivity deadline.
    const uList: acp.SessionUpdate["sessionUpdate"][] = [];
    const usage = await startMock({
      inactivityMs: 220,
      onUpdate: (u) => uList.push(u.sessionUpdate),
    });
    const uClose = vi.spyOn(usage.session, "close");
    await expect(usage.session.prompt("usage")).rejects.toThrow(/inactivité/i);
    expect(uList.filter((u) => u === "usage_update").length).toBeGreaterThanOrEqual(2);
    expect(uClose).toHaveBeenCalledTimes(1);
    await usage.exitPromise;

    const cfgs: unknown[] = [];
    const cfg = await startMock({ inactivityMs: 220, onConfig: (c) => cfgs.push(c) });
    const cClose = vi.spyOn(cfg.session, "close");
    await expect(cfg.session.prompt("config")).rejects.toThrow(/inactivité/i);
    expect(cfgs.length).toBeGreaterThanOrEqual(2);
    expect(cClose).toHaveBeenCalledTimes(1);
    await cfg.exitPromise;
  });

  it("pauses both quiet and inactivity timers during requestPermission and resumes after answer", async () => {
    const quiet: (number | undefined)[] = [];
    const ok = await startMock({
      inactivityMs: 220,
      quietMs: 150,
      onQuiet: (s) => quiet.push(s),
      requestPermission: async () => {
        await new Promise((r) => setTimeout(r, 420));
        return { outcome: { outcome: "selected", optionId: "allow" } };
      },
    });
    expect(await ok.session.prompt("permission-finish")).toBe("end_turn");
    expect(quiet).toEqual([]);

    let answeredAt = 0;
    const stuck = await startMock({
      inactivityMs: 220,
      requestPermission: async () => {
        await new Promise((r) => setTimeout(r, 400));
        answeredAt = Date.now();
        return { outcome: { outcome: "selected", optionId: "allow" } };
      },
    });
    const closeSpy = vi.spyOn(stuck.session, "close");
    await expect(stuck.session.prompt("permission-hang")).rejects.toThrow(/inactivité/i);
    expect(answeredAt).toBeGreaterThan(0);
    expect(Date.now() - answeredAt).toBeGreaterThanOrEqual(180);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    await stuck.exitPromise;
  });

  it("aborts in-flight starts (#370) and serializes concurrent open() behind closing sessions (#391) in AgentPool.stop", async () => {
    const steps = new Set<Promise<void>>();
    const pool = new AgentPool({
      idleMs: 60_000,
      maxLiveAgents: 4,
      busy: () => false,
      running: () => false,
      closed: () => false,
      steps,
    });

    // #370: stop() aborts an in-flight open() immediately via its AbortSignal.
    let startSignal: AbortSignal | undefined;
    let releaseStart!: () => void;
    const pendingOpen = pool.open(
      "t-starting",
      (signal) =>
        new Promise((_resolve, reject) => {
          startSignal = signal;
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          releaseStart = () => reject(new Error("timeout"));
        }),
    );
    await Promise.resolve();
    expect(startSignal?.aborted).toBe(false);
    await pool.stop("t-starting");
    expect(startSignal?.aborted).toBe(true);
    await expect(pendingOpen).rejects.toThrow("aborted");
    releaseStart();

    // #391: stop() retires an active session into `pausing` so a concurrent open() waits for close().
    let releaseClose!: () => void;
    let closedDone = false;
    const events: string[] = [];
    const fake1 = {
      dead: false,
      close: () =>
        new Promise<void>((resolve) => {
          events.push("close-start");
          releaseClose = () => {
            closedDone = true;
            events.push("close-end");
            resolve();
          };
        }),
    } as unknown as AgentSession;
    const fake2 = { dead: false, close: async () => undefined } as unknown as AgentSession;

    await pool.open("t-swap", async () => fake1);
    const stopping = pool.stop("t-swap");
    const reopening = pool.open("t-swap", async () => {
      events.push(closedDone ? "open2-after-close" : "open2-BEFORE-close");
      return fake2;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual(["close-start"]);
    releaseClose();
    await Promise.all([stopping, reopening]);
    expect(events).toEqual(["close-start", "close-end", "open2-after-close"]);
    await pool.closeAll();
  });
});
