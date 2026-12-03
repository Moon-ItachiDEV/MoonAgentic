import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Agents, agyPlaces, findCommand, shortName } from "../src/agents.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe("agents the user adds", () => {
  it("finds a command by path, with ~ for the home folder", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "moonagentic-home-"));
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(path.join(home, "bin"));
    const name = process.platform === "win32" ? "mon-agent.cmd" : "mon-agent";
    writeFileSync(path.join(home, "bin", name), "");
    chmodSync(path.join(home, "bin", name), 0o755);

    expect(findCommand("~/bin/mon-agent", home)).toBe(path.join(home, "bin", name));
    expect(findCommand(path.join(home, "bin", "mon-agent"), home)).toBe(
      path.join(home, "bin", name),
    );
    expect(findCommand("~/bin/absent", home)).toBeUndefined();
    expect(findCommand("~/bin", home)).toBeUndefined();
    expect(findCommand(path.basename(process.execPath).replace(/\.exe$/, ""))).toBeDefined();
  });

  it("finds agy where its installer puts it, off the PATH", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "moonagentic-home-"));
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    const [place] = agyPlaces({ LOCALAPPDATA: path.join(home, "AppData", "Local") }, home);
    expect(findCommand(place!)).toBeUndefined();
    mkdirSync(path.dirname(place!), { recursive: true });
    const file = process.platform === "win32" ? `${place}.exe` : place!;
    writeFileSync(file, "");
    chmodSync(file, 0o755);
    expect(findCommand(place!)).toBe(file);
  });

  it("gives an agent two letters for its badge", () => {
    expect(shortName("Mon agent")).toBe("Ma");
    expect(shortName("hermes")).toBe("He");
    expect(shortName("  ")).toBe("?");
  });

  it("caches Agents.list() for the same PATH and invalidates on setCustom, PATH change, or invalidateCache", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-agents-cache-"));
    const prevPath = process.env.PATH;
    cleanups.push(() => {
      process.env.PATH = prevPath;
      rmSync(dir, { recursive: true, force: true });
    });
    const binName = process.platform === "win32" ? "cache-cli.cmd" : "cache-cli";
    const agents = new Agents({ demo: true });
    agents.setCustom([{ id: "c1", name: "Cache CLI", command: "cache-cli", args: [] }]);
    process.env.PATH = dir;
    expect(agents.list().find((a) => a.id === "c1")?.available).toBe(false);

    // Create binary on PATH: cached list still returns previous result until invalidated or PATH changes.
    writeFileSync(path.join(dir, binName), "");
    chmodSync(path.join(dir, binName), 0o755);
    expect(agents.list().find((a) => a.id === "c1")?.available).toBe(false);

    agents.invalidateCache();
    expect(agents.list().find((a) => a.id === "c1")?.available).toBe(true);
    expect(agents.has("c1")).toBe(true);
    expect(agents.name("c1")).toBe("Cache CLI");

    // Changing PATH bypasses stale cache automatically.
    process.env.PATH = "";
    expect(agents.list().find((a) => a.id === "c1")?.available).toBe(false);
  });
});
