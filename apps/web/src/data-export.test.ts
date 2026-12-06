import type { Item, Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as E from "./data-export.ts";
import { makeAgent, makeProject, makeThread } from "./test-helpers.ts";

const thr = (id: string, title: string, projectId = "p", extra: Partial<Thread> = {}) =>
  makeThread({ id, title, projectId, agentId: "a", ...extra });
const proj = (id: string, name: string) => makeProject({ id, name, path: `/${id}` });
const agents = [makeAgent({ id: "a", name: "Agent A", short: "A" })];

function unzip(data: Uint8Array) {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const end = data.length - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  const count = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  const dec = new TextDecoder();
  const files: { path: string; text: string; crc: number }[] = [];
  for (let i = 0; i < count; i++) {
    expect([v.getUint32(at, true), v.getUint16(at + 8, true) & 0x0800]).toEqual([
      0x02014b50, 0x0800,
    ]);
    const [crc, size, nLen, off] = [
      v.getUint32(at + 16, true),
      v.getUint32(at + 20, true),
      v.getUint16(at + 28, true),
      v.getUint32(at + 42, true),
    ];
    expect(v.getUint32(off, true)).toBe(0x04034b50);
    const start = off + 30 + v.getUint16(off + 26, true);
    const body = data.subarray(start, start + size);
    expect(E.crc32(body)).toBe(crc);
    files.push({
      path: dec.decode(data.subarray(at + 46, at + 46 + nLen)),
      text: dec.decode(body),
      crc,
    });
    at += 46 + nLen;
  }
  return files;
}

describe("data export", () => {
  it("computes CRC-32, stores UTF-8 ZIP entries, rejects unsafe paths, maps exportPaths, and formats archiveName", () => {
    const enc = new TextEncoder();
    expect([E.crc32(enc.encode("123456789")), E.crc32(new Uint8Array())]).toEqual([0xcbf43926, 0]);
    const data = E.zip(
      [
        { path: "Démo/écran.md", data: enc.encode("# Écran\n") },
        { path: "vide.md", data: new Uint8Array() },
      ],
      new Date(2026, 11, 2, 18, 30, 10),
    );
    expect(unzip(data).map((f) => `${f.path}|${f.text}`)).toEqual([
      "Démo/écran.md|# Écran\n",
      "vide.md|",
    ]);
    for (const bad of ["../escape.md", "/abs.md", "a\\b.md"]) {
      expect(() => E.zip([{ path: bad, data: new Uint8Array() }])).toThrow();
    }
    expect(E.archiveName(new Date(2026, 0, 5))).toBe("moonagentic-2026-01-05.zip");

    const basic = E.exportPaths(
      [
        thr("1", "Corrige l'écran"),
        thr("2", "Corrige l'écran"),
        thr("3", "Bilan", "p", { kind: "coordinator" }),
        thr("4", "Autre", "q"),
        thr("5", "Perdu", "gone"),
      ],
      [proj("p", "ADE"), proj("q", "ade"), proj("r", "a/b")],
    );
    expect([...basic.values()]).toEqual([
      "ADE/corrige-l-ecran.md",
      "ADE/corrige-l-ecran-2.md",
      "ADE/coordinateur.md",
      "ade 2/autre.md",
      "Sans projet/perdu.md",
    ]);
    expect(E.exportPaths([thr("1", "x")], [proj("p", '..a/b:c*?"<>|')]).get("1")).toBe(
      "a b c/x.md",
    );

    const names = [". ..", ".. ..", ". .env", "fils.json", `${"a".repeat(59)}.js`, "CON", "NUL."];
    const titles = ["x", "x", "x", "x", "x", "CON", "Aux"];
    const guarded = E.exportPaths(
      titles.map((t, i) => thr(String(i + 1), t, `p${i + 1}`)),
      names.map((n, i) => proj(`p${i + 1}`, n)),
    );
    const exp =
      "1=Projet/x.md|2=Projet 2/x.md|3=env/x.md|4=fils.json 2/x.md|6=CON-projet/con-fil.md|7=NUL-projet/aux-fil.md";
    for (const pair of exp.split("|")) {
      const [k, v] = pair.split("=");
      expect(guarded.get(k!)).toBe(v);
    }
    expect(guarded.get("5")?.startsWith(`${"a".repeat(59)}/`)).toBe(true);
  });

  it("paginates threads into fils.json and drops or cancels on mid-export locks", async () => {
    const all = Array.from({ length: 5 }, (_, n) => ({
      id: `i${n}`,
      kind: n % 2 ? "agent" : "user",
      text: `message ${n}`,
      at: n,
    })) as Item[];
    const asked: [string, number][] = [];
    const progress: string[] = [];
    const files = unzip(
      await E.exportArchive({
        threads: [thr("t", "Long fil")],
        projects: [proj("p", "ADE")],
        agents,
        page: async (id, before) => {
          asked.push([id, before]);
          const end = Math.min(before, all.length);
          const first = Math.max(0, end - 2);
          return { items: all.slice(first, end), first, earlier: first };
        },
        onProgress: (d, t) => progress.push(`${d}/${t}`),
      }),
    );
    expect(files.map((f) => f.path)).toEqual(["ADE/long-fil.md", "fils.json"]);
    for (let n = 0; n < 5; n++) expect(files[0]!.text).toContain(`message ${n}`);
    expect(files[0]!.text.indexOf("message 0")).toBeLessThan(files[0]!.text.indexOf("message 4"));
    expect(asked).toEqual([
      ["t", Number.MAX_SAFE_INTEGER],
      ["t", 3],
      ["t", 1],
    ]);
    expect(progress).toEqual(["0/1", "1/1"]);
    const meta = {
      id: "t",
      title: "Long fil",
      project: "ADE",
      agent: "Agent A",
      messages: 5,
      file: "ADE/long-fil.md",
    };
    expect(JSON.parse(files[1]!.text)).toEqual([meta]);

    const locked = new Set<string>();
    const kept = unzip(
      await E.exportArchive({
        threads: [thr("t1", "Secret", "p1"), thr("t2", "Public", "p2")],
        projects: [proj("p1", "Secret"), proj("p2", "Public")],
        agents,
        page: async (id) => (id === "t2" && locked.add("p1"), { items: [], first: 0, earlier: 0 }),
        isAllowed: (t) => !locked.has(t.projectId),
      }),
    );
    expect(kept.map((f) => f.path)).toEqual(["Public/public.md", "fils.json"]);
    expect(JSON.parse(kept[1]!.text).map((e: { id: string }) => e.id)).toEqual(["t2"]);

    let appLocked = false;
    const cancelled = E.exportArchive({
      threads: [thr("t1", "One", "p1")],
      projects: [proj("p1", "P1")],
      agents,
      page: async () => ((appLocked = true), { items: [], first: 0, earlier: 0 }),
      shouldStop: () => appLocked,
    });
    await expect(cancelled).rejects.toBeInstanceOf(E.ExportCancelled);
  });
});
