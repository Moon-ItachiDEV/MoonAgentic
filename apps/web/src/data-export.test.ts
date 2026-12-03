import type { AgentInfo, Item, Project, Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import {
  archiveName,
  crc32,
  exportArchive,
  ExportCancelled,
  exportPaths,
  type Page,
  zip,
} from "./data-export.ts";

const thread = (id: string, title: string, projectId = "p", extra: Partial<Thread> = {}) =>
  ({
    id,
    projectId,
    title,
    agentId: "a",
    status: "idle",
    permissionMode: "supervised",
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  }) satisfies Thread;
const project = (id: string, name: string): Project => ({ id, name, path: `/${id}`, createdAt: 1 });
const agents: AgentInfo[] = [{ id: "a", name: "Agent A", short: "A", available: true }];

/** The files of a stored ZIP, read back from its central directory alone. */
function unzip(data: Uint8Array): { path: string; text: string; crc: number }[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const end = data.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files = [];
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    expect(view.getUint16(at + 8, true) & 0x0800).toBe(0x0800);
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const offset = view.getUint32(at + 42, true);
    const path = new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLength));
    expect(view.getUint32(offset, true)).toBe(0x04034b50);
    const start = offset + 30 + view.getUint16(offset + 26, true);
    const body = data.subarray(start, start + size);
    expect(crc32(body)).toBe(crc);
    files.push({ path, text: new TextDecoder().decode(body), crc });
    at += 46 + nameLength;
  }
  return files;
}

describe("data export", () => {
  it("computes the CRC-32 every ZIP reader checks", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it("writes a ZIP whose files read back whole, names with accents included", () => {
    const encoder = new TextEncoder();
    const data = zip(
      [
        { path: "Démo/écran.md", data: encoder.encode("# Écran\n") },
        { path: "vide.md", data: new Uint8Array() },
      ],
      new Date(2026, 11, 2, 18, 30, 10),
    );
    expect(unzip(data).map((f) => [f.path, f.text])).toEqual([
      ["Démo/écran.md", "# Écran\n"],
      ["vide.md", ""],
    ]);
  });

  it("puts each thread in its project's folder and tells the same names apart", () => {
    const paths = exportPaths(
      [
        thread("1", "Corrige l'écran"),
        thread("2", "Corrige l'écran"),
        thread("3", "Bilan", "p", { kind: "coordinator" }),
        thread("4", "Autre", "q"),
        thread("5", "Perdu", "gone"),
      ],
      [project("p", "ADE"), project("q", "ade"), project("r", "a/b")],
    );
    expect([...paths.values()]).toEqual([
      "ADE/corrige-l-ecran.md",
      "ADE/corrige-l-ecran-2.md",
      "ADE/coordinateur.md",
      "ade 2/autre.md",
      "Sans projet/perdu.md",
    ]);
  });

  it("keeps no character a system refuses in a folder name", () => {
    const paths = exportPaths([thread("1", "x")], [project("p", '..a/b:c*?"<>|')]);
    expect(paths.get("1")).toBe("a b c/x.md");
  });

  it("blocks Zip Slip, dot folders, fils.json collisions, trailing dots, and Windows device names", () => {
    const paths = exportPaths(
      [
        thread("1", "x", "p1"),
        thread("2", "x", "p2"),
        thread("3", "x", "p3"),
        thread("4", "x", "p4"),
        thread("5", "x", "p5"),
        thread("6", "CON", "p6"),
        thread("7", "Aux", "p7"),
      ],
      [
        project("p1", ". .."),
        project("p2", ".. .."),
        project("p3", ". .env"),
        project("p4", "fils.json"),
        project("p5", `${"a".repeat(59)}.js`),
        project("p6", "CON"),
        project("p7", "NUL."),
      ],
    );
    expect(paths.get("1")).toBe("Projet/x.md");
    expect(paths.get("2")).toBe("Projet 2/x.md");
    expect(paths.get("3")).toBe("env/x.md");
    expect(paths.get("4")).toBe("fils.json 2/x.md");
    expect(paths.get("5")?.startsWith(`${"a".repeat(59)}/`)).toBe(true);
    expect(paths.get("6")).toBe("CON-projet/con-fil.md");
    expect(paths.get("7")).toBe("NUL-projet/aux-fil.md");
    expect(() => zip([{ path: "../escape.md", data: new Uint8Array() }])).toThrow();
    expect(() => zip([{ path: "/abs.md", data: new Uint8Array() }])).toThrow();
    expect(() => zip([{ path: "a\\b.md", data: new Uint8Array() }])).toThrow();
  });

  it("reads all of each thread, page after page, and lists them in fils.json", async () => {
    const all: Item[] = Array.from({ length: 5 }, (_, n) => ({
      id: `i${n}`,
      kind: n % 2 ? "agent" : "user",
      text: `message ${n}`,
      at: n,
    })) as Item[];
    const asked: [string, number][] = [];
    // Two items a page: the end, then what is before it.
    const page = async (threadId: string, before: number): Promise<Page> => {
      asked.push([threadId, before]);
      const end = Math.min(before, all.length);
      const first = Math.max(0, end - 2);
      return { items: all.slice(first, end), first, earlier: first };
    };
    const progress: string[] = [];
    const data = await exportArchive({
      threads: [thread("t", "Long fil")],
      projects: [project("p", "ADE")],
      agents,
      page,
      onProgress: (done, total) => progress.push(`${done}/${total}`),
    });
    const files = unzip(data);
    expect(files.map((f) => f.path)).toEqual(["ADE/long-fil.md", "fils.json"]);
    for (let n = 0; n < 5; n++) expect(files[0]!.text).toContain(`message ${n}`);
    expect(files[0]!.text.indexOf("message 0")).toBeLessThan(files[0]!.text.indexOf("message 4"));
    expect(asked).toEqual([
      ["t", Number.MAX_SAFE_INTEGER],
      ["t", 3],
      ["t", 1],
    ]);
    expect(JSON.parse(files[1]!.text)).toEqual([
      {
        id: "t",
        title: "Long fil",
        project: "ADE",
        agent: "Agent A",
        messages: 5,
        file: "ADE/long-fil.md",
      },
    ]);
    expect(progress).toEqual(["0/1", "1/1"]);
  });

  it("aborts when locked mid-export and drops threads of projects locked mid-export", async () => {
    const locked = new Set<string>();
    const page = async (threadId: string): Promise<Page> => {
      // Simulate project p1 being locked while p2 is fetched.
      if (threadId === "t2") locked.add("p1");
      return { items: [], first: 0, earlier: 0 };
    };
    const data = await exportArchive({
      threads: [thread("t1", "Secret", "p1"), thread("t2", "Public", "p2")],
      projects: [project("p1", "Secret"), project("p2", "Public")],
      agents,
      page,
      isAllowed: (t) => !locked.has(t.projectId),
    });
    const files = unzip(data);
    expect(files.map((f) => f.path)).toEqual(["Public/public.md", "fils.json"]);
    expect(JSON.parse(files[1]!.text).map((entry: { id: string }) => entry.id)).toEqual(["t2"]);

    let appLocked = false;
    await expect(
      exportArchive({
        threads: [thread("t1", "One", "p1")],
        projects: [project("p1", "P1")],
        agents,
        page: async () => {
          appLocked = true;
          return { items: [], first: 0, earlier: 0 };
        },
        shouldStop: () => appLocked,
      }),
    ).rejects.toBeInstanceOf(ExportCancelled);
  });

  it("names the archive after the day", () => {
    expect(archiveName(new Date(2026, 0, 5))).toBe("moonagentic-2026-01-05.zip");
  });
});
