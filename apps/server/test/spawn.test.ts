import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findOnPath } from "../src/agents.ts";
import { AgentSession } from "../src/session.ts";
import { killTree, spawnPlan } from "../src/spawn.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const tempDir = () => cleanup.dir("moonagentic-spawn-");
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("spawnPlan, findOnPath, and killTree", () => {
  it("wraps Windows .cmd files safely, rejects cmd metacharacters, and skips directories on PATH", () => {
    expect(spawnPlan("/usr/bin/agy", ["acp"], "linux")).toEqual({
      command: "/usr/bin/agy",
      args: ["acp"],
    });
    expect(spawnPlan("C:\\outils\\agy.exe", ["acp"], "win32", "cmd.exe")).toEqual({
      command: "C:\\outils\\agy.exe",
      args: ["acp"],
    });
    expect(spawnPlan("C:\\Program Files\\npm\\agent.CMD", ["acp"], "win32", "cmd.exe")).toEqual({
      command: "cmd.exe",
      args: ["/d", "/s", "/c", '""C:\\Program Files\\npm\\agent.CMD" acp"'],
      windowsVerbatimArguments: true,
    });
    for (const arg of ["a & calc", "%PATH%", 'a"b', "a b", "a|b", "a=b", "a,b", "^", ""]) {
      expect(() => spawnPlan("C:\\npm\\agent.cmd", [arg], "win32")).toThrow();
    }
    expect(() => spawnPlan("C:\\a&b\\agent.cmd", ["acp"], "win32")).toThrow();
    expect(() => spawnPlan("C:\\%TEMP%\\agent.bat", ["acp"], "win32")).toThrow();

    const dir = tempDir();
    const ext = process.platform === "win32" ? ".exe" : "";
    mkdirSync(path.join(dir, "premier", `outil${ext}`), { recursive: true });
    mkdirSync(path.join(dir, "second"));
    writeFileSync(path.join(dir, "second", `outil${ext}`), "", { mode: 0o755 });
    expect(
      findOnPath(
        "outil",
        [path.join(dir, "premier"), path.join(dir, "second")].join(path.delimiter),
      ),
    ).toBe(path.join(dir, "second", `outil${ext}`));
  });

  it("stops a process together with its descendants", async () => {
    const script = path.join(tempDir(), "parent.mjs");
    writeFileSync(
      script,
      `import { spawn } from "node:child_process";
       const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
       console.log(child.pid);
       setInterval(() => {}, 1000);`,
    );
    const parent = spawn(process.execPath, [script], {
      stdio: ["ignore", "pipe", "ignore"],
      detached: process.platform !== "win32",
    });
    const grandchild = await new Promise<number>((resolve) =>
      parent.stdout.once("data", (chunk: Buffer) => resolve(Number(chunk.toString().trim()))),
    );
    expect(alive(grandchild)).toBe(true);
    const exited = new Promise((resolve) => parent.once("exit", resolve));
    await killTree(parent, "SIGKILL");
    await exited;
    await expect.poll(() => alive(grandchild), { timeout: 10_000 }).toBe(false);
  });

  it.runIf(process.platform === "win32")(
    "starts an agent installed as a .cmd file on Windows and stops it whole",
    async () => {
      const dir = tempDir();
      const agent = fileURLToPath(new URL("../src/demo-agent.ts", import.meta.url));
      const cmd = path.join(dir, "agent.cmd");
      writeFileSync(cmd, `@"${process.execPath}" "${agent}" %*\r\n`);
      const session = await AgentSession.start({
        launch: { command: cmd, args: ["acp"] },
        cwd: dir,
        previousSessionId: null,
        handlers: {
          onUpdate: () => undefined,
          requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
          onExit: () => undefined,
        },
      });
      expect(session.sessionId).toBeTruthy();
      await session.close();
    },
  );
});
