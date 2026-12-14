import { it, expect, vi } from "vitest";
import { existsSync, mkdtempSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firstCheck } from "../src/first-run.ts";

it("isolates initial folder, rights, agent and session failures; only the last check can start a program", async () => {
  const real = mkdtempSync(join(tmpdir(), "moon-first-"));
  try {
    const path = join(real, "private.md");
    writeFileSync(path, "example");
    const launch = vi.fn((id: string) => {
      if (id !== "local") throw Error("path and details");
      return { command: "agent", args: [] };
    });
    const folders: string[] = [];
    const discover = vi.fn(async (_agent: string, cwd?: string) => {
      folders.push(cwd!);
      expect(cwd).not.toEqual(real);
      expect(readdirSync(cwd!)).toEqual([]);
    });
    const deps = {
      agents: { launch },
      project: (id: string) =>
        id === "p"
          ? real
          : id === "file"
            ? path
            : id === "lost"
              ? join(real, "missing")
              : undefined,
      catalog: {
        discover,
        list: () =>
          ["local", "needsLogin", "failed"].map((id) => ({
            id,
            name: "Agent",
            short: "A",
            available: true,
            check: {
              ok: id === "local",
              signInNeeded: id === "needsLogin",
              at: 1,
              error: "details not to share",
            },
          })),
      },
    };
    const ask = (
      step: "access" | "agent" | "folder" | "session",
      projectId?: string,
      agentId?: string,
      confirmSession?: boolean,
    ) =>
      firstCheck(
        { type: "first.check", step, requestId: "req", projectId, agentId, confirmSession },
        deps,
      );
    expect(await ask("folder", "hidden")).toBe("no-project");
    expect(await ask("folder", "lost")).toBe("missing");
    expect(await ask("folder", "file")).toBe("not-directory");
    expect(await ask("access", "lost")).toBe("unreadable");
    expect(await ask("agent")).toBe("no-agent");
    expect(await ask("agent", undefined, "gone")).toBe("unavailable");
    expect(await ask("session", undefined, "local")).toBe("consent");
    expect(discover).not.toHaveBeenCalled();
    expect(await ask("session", undefined, "needsLogin", true)).toBe("sign-in");
    expect(await ask("session", undefined, "failed", true)).toBe("session-failed");
    expect(await ask("session", undefined, "local", true)).toBe("ok");
    expect(discover).toHaveBeenCalledTimes(3);
    expect(await ask("access", "p")).toBe("ok");
    expect(await ask("agent", undefined, "local")).toBe("ok");
    expect(launch).toHaveBeenCalledTimes(2);
    expect(await ask("folder", "p")).toBe("ok");
    expect(discover).toHaveBeenCalledTimes(3);
    expect(folders.every((f) => !existsSync(f))).toBe(true);
    expect(readdirSync(real)).toEqual(["private.md"]);
  } finally {
    rmSync(real, { recursive: true, force: true });
  }
});
