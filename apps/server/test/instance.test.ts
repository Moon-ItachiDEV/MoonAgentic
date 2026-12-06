import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { newToken } from "../src/http.ts";
import {
  ALREADY_RUNNING,
  ALREADY_RUNNING_LINE,
  lockAddress,
  lockDataDir,
  portFree,
  readOrCreateToken,
  writeFileAtomic,
} from "../src/instance.ts";
import { supervise } from "../src/supervisor.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const tempDir = () => cleanup.dir("moonagentic-instance-");

describe("instance lock, ports, and token file", () => {
  it("locks a data dir exclusively, frees on release, recovers stale sockets, and normalizes Windows pipes", async () => {
    const dir = tempDir();
    const first = await lockDataDir(dir);
    expect(first).toBeDefined();
    expect(await lockDataDir(dir)).toBeUndefined();
    const other = await lockDataDir(tempDir());
    expect(other).toBeDefined();
    other?.release();
    first?.release();
    await expect
      .poll(async () => {
        const again = await lockDataDir(dir);
        again?.release();
        return !!again;
      })
      .toBe(true);

    if (process.platform !== "win32") {
      const stale = tempDir();
      writeFileSync(lockAddress(stale), "");
      const lock = await lockDataDir(stale);
      expect(lock).toBeDefined();
      lock?.release();
    }

    expect(lockAddress("C:\\Users\\Moi\\.moonagentic", "win32")).toBe(
      lockAddress("c:\\users\\moi\\.moonagentic", "win32"),
    );
    expect(lockAddress("C:\\Users\\Moi\\.moonagentic", "win32")).toMatch(
      /^\\\\\.\\pipe\\moonagentic-[0-9a-f]{16}$/,
    );
  });

  it("detects taken vs free ports and reads/repairs/writes token files atomically", async () => {
    const taken = net.createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    cleanup.first(() => taken.close());
    const port = (taken.address() as net.AddressInfo).port;
    expect(await portFree(port, "127.0.0.1")).toBe(false);
    await new Promise<void>((resolve) => taken.close(() => resolve()));
    expect(await portFree(port, "127.0.0.1")).toBe(true);
    expect(await portFree(0, "127.0.0.1")).toBe(true);

    const file = path.join(tempDir(), "token");
    const token = readOrCreateToken(file, newToken);
    expect(readFileSync(file, "utf8")).toBe(token);
    expect(readOrCreateToken(file, newToken)).toBe(token);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    cleanup.add(() => warn.mockRestore());
    for (const broken of ["", "\n", "Ab3", "\0\0\0\0"]) {
      writeFileSync(file, broken);
      const fresh = readOrCreateToken(file, newToken);
      expect(fresh).toMatch(/^[\w-]{32}$/);
      expect(readFileSync(file, "utf8")).toBe(fresh);
    }

    const atomic = path.join(tempDir(), "atomic");
    writeFileAtomic(atomic, "old");
    writeFileAtomic(atomic, "new");
    expect(readFileSync(atomic, "utf8")).toBe("new");
    expect(existsSync(`${atomic}.tmp`)).toBe(false);
  });
});

describe("a second MoonAgentic on the same data folder", () => {
  const serverScript = fileURLToPath(new URL("../src/server.ts", import.meta.url));
  const run = (dataDir: string) => {
    const child = spawn(
      process.execPath,
      [serverScript, "--data-dir", dataDir, "--port", "0", "--host", "127.0.0.1"],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString()));
    return { child, output: () => out };
  };
  const ended = (child: ChildProcess) =>
    new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));

  it("exits immediately with ALREADY_RUNNING and is not restarted by supervise()", async () => {
    const dataDir = tempDir();
    const first = run(dataDir);
    cleanup.first(() => first.child.kill());
    await new Promise<void>((resolve, reject) => {
      first.child.stdout.on("data", () => {
        if (first.output().includes("MoonAgentic est prêt")) resolve();
      });
      first.child.once("exit", () => reject(new Error(first.output())));
    });
    const second = run(dataDir);
    expect(await ended(second.child)).toBe(ALREADY_RUNNING);
    expect(second.output()).toContain(ALREADY_RUNNING_LINE);
    expect(first.child.exitCode).toBeNull();

    const dir = tempDir();
    const script = path.join(dir, "server.mjs");
    const runs = path.join(dir, "runs");
    writeFileSync(
      script,
      `import { appendFileSync } from "node:fs";
      appendFileSync(${JSON.stringify(runs)}, "x");
      process.exit(${ALREADY_RUNNING});`,
    );
    const code = await new Promise<number>((resolve) => {
      supervise({
        script,
        args: [],
        logDir: path.join(dir, "logs"),
        stdout: { write: () => undefined },
        stderr: { write: () => undefined },
        exit: resolve,
      });
    });
    expect(code).toBe(ALREADY_RUNNING);
    expect(readFileSync(runs, "utf8")).toBe("x");
  });
});
