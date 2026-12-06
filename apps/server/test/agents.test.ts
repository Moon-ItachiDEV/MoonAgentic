import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Agents, agyPlaces, findCommand, shortName } from "../src/agents.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

describe("agents the user adds", () => {
  it("finds a command by path, with ~ for the home folder", () => {
    const home = cleanup.dir("moonagentic-home-");
    mkdirSync(path.join(home, "bin"));
    const name = process.platform === "win32" ? "mon-agent.cmd" : "mon-agent";
    const full = path.join(home, "bin", name);
    writeFileSync(full, "");
    chmodSync(full, 0o755);

    expect(findCommand("~/bin/mon-agent", home)).toBe(full);
    expect(findCommand(path.join(home, "bin", "mon-agent"), home)).toBe(full);
    expect(findCommand("~/bin/absent", home)).toBeUndefined();
    expect(findCommand("~/bin", home)).toBeUndefined();
    expect(findCommand(path.basename(process.execPath).replace(/\.exe$/, ""))).toBeDefined();
  });

  it("finds agy where its installer puts it, off the PATH", () => {
    const home = cleanup.dir("moonagentic-home-");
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
    const dir = cleanup.dir("moonagentic-agents-cache-");
    const prevPath = process.env.PATH;
    cleanup.add(() => {
      process.env.PATH = prevPath;
    });
    const binName = process.platform === "win32" ? "cache-cli.cmd" : "cache-cli";
    const agents = new Agents({ demo: true });
    agents.setCustom([{ id: "c1", name: "Cache CLI", command: "cache-cli", args: [] }]);
    process.env.PATH = dir;
    expect(agents.list().find((a) => a.id === "c1")?.available).toBe(false);

    writeFileSync(path.join(dir, binName), "");
    chmodSync(path.join(dir, binName), 0o755);
    expect(agents.list().find((a) => a.id === "c1")?.available).toBe(false);

    agents.invalidateCache();
    expect(agents.list().find((a) => a.id === "c1")?.available).toBe(true);
    expect(agents.has("c1")).toBe(true);
    expect(agents.name("c1")).toBe("Cache CLI");

    process.env.PATH = "";
    expect(agents.list().find((a) => a.id === "c1")?.available).toBe(false);
  });
});
