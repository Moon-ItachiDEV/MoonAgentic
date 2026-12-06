import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as BB from "../src/black-box.ts";
import { BlackBox, type BoxState, type Sample, type SampleInput } from "../src/black-box.ts";

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moonagentic-black-box-"));
  return (dirs.push(dir), dir);
};
const is = (a: unknown, b: unknown) => expect(a).toBe(b);
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b);
const has = (text: string, ...parts: string[]) => parts.forEach((p) => expect(text).toContain(p));

const [GB, MIN, HOUR, T0] = [
  1024 ** 3,
  60_000,
  3600_000,
  new Date("2026-11-27T14:30:00").getTime(),
];
const netBoth = ["192.168.1.20", "100.88.1.2"];
const h0 = { freeMem: 8 * GB, totalMem: 16 * GB, cpu: 12, diskFree: 200 * GB };
const healthy: SampleInput = { ...h0, net: netBoth, server: "prêt" };
const TOPS = [
  { name: "node.exe", mem: 9 * GB },
  { name: "claude.exe", mem: 3 * GB },
];
type BoxExtra = Partial<ConstructorParameters<typeof BlackBox>[0]>;

function boxAt(dir: string, version = "0.1.16", boot = T0 - HOUR, now = T0, extra: BoxExtra = {}) {
  const clock = { now };
  let [measure, tops] = [healthy, 0];
  const base = { dir, version, pid: 4242, now: () => clock.now, bootAt: () => boot };
  const sample = () => measure;
  const topProcesses = async () => (++tops, TOPS);
  const box = new BlackBox({ ...base, sample, topProcesses, ...extra });
  const read = (f: string) => fs.readFileSync(path.join(dir, f), "utf8");
  const tick = async (n = 1, step = MIN) => {
    for (let i = 0; i < n; i++) {
      await box.tick();
      clock.now += step;
    }
  };
  const after = async (ms: number) => {
    clock.now += ms;
    await box.tick();
  };
  const set = (m: Partial<SampleInput>) => (measure = { ...healthy, ...m });
  const log = () => read("boite-noire.log");
  const state = () => JSON.parse(read("boite-noire.json")) as BoxState;
  return { box, clock, set, tick, after, tops: () => tops, log, state };
}
const rep = (b: ReturnType<typeof boxAt>) => b.box.open().report.join("\n");
const sBase = {
  version: "0.1.16",
  pid: 1,
  startedAt: T0,
  bootAt: T0 - HOUR,
  lastAt: T0 + 10 * MIN,
};
const mkState = (over: Partial<BoxState>): BoxState => ({ ...sBase, samples: [], ...over });

describe("the black box across a freeze", () => {
  it("reports an unexpected Windows restart with last measures and top processes once", async () => {
    const dir = tempDir();
    const a = boxAt(dir);
    a.box.open();
    await a.tick(3);
    a.set({ freeMem: 0.5 * GB, cpu: 99 });
    await a.tick(3);
    const lastAt = a.state().lastAt;
    has(a.log(), "Mémoire presque pleine", "plus gros : node.exe 9,0 Go, claude.exe 3,0 Go");
    eq([a.log().includes("Processeur saturé depuis 3 min"), a.tops()], [true, 1]);
    const boot = lastAt + 20 * MIN;
    const b = boxAt(dir, "0.1.16", boot, boot + 2 * MIN);
    const opening = b.box.open();
    const out = opening.report.join("\n");
    has(out, "Arrêt précédent INATTENDU : Windows a redémarré");
    has(out, "mémoire presque pleine (3 % libre", "processeur saturé depuis");
    has(out, "soit 20 min sans signe de vie avant le redémarrage");
    eq(opening.unexpected, { from: lastAt - 15 * MIN, to: boot + 2 * MIN, focus: lastAt });
    has(b.log(), "Arrêt précédent INATTENDU");
    expect(b.state()).toMatchObject({ startedAt: boot + 2 * MIN, samples: [] });
    is(b.state().stop, undefined);
  });

  it("distinguishes an app-only stop from a reboot, and reports frozen/succeeded/abandoned updates", async () => {
    const prev = mkState({ samples: [{ ...healthy, at: T0 + 10 * MIN }] });
    const nowCtx = { at: T0 + 30 * MIN, bootAt: T0 - HOUR, version: "0.1.16" };
    const alone = BB.explainPrevious(prev, nowCtx);
    has(alone.report[0]!, "MoonAgentic s'est arrêté seul, Windows a continué");
    has(alone.report.join("\n"), "Rien d'anormal dans les dernières mesures");
    expect(alone.unexpected).toBeDefined();
    const early = mkState({ startedAt: T0 + 10_000, bootAt: T0, lastAt: T0 + 10_000 });
    for (const bootAt of [T0, T0 + 1_500]) {
      const r = BB.explainPrevious(early, { at: T0 + 40_000, bootAt, version: "0.1.16" });
      has(r.report[0]!, "MoonAgentic s'est arrêté seul");
    }
    const dir = tempDir();
    const a = boxAt(dir, "0.1.15");
    a.box.open();
    await a.tick(1);
    a.box.updating("0.1.16");
    const boot = a.clock.now + 30 * MIN;
    const b = boxAt(dir, "0.1.15", boot, boot + MIN);
    const bRep = rep(b);
    has(bRep, "Une mise à jour vers 0.1.16 était lancée depuis", "La mise à jour vers 0.1.16");
    has(bRep, "n'a pas remplacé l'app : toujours 0.1.15");
    b.box.updating("0.1.16");
    b.box.stop("mise à jour vers 0.1.16");
    b.box.stop("MoonAgentic quitté");
    is(b.state().stop?.reason, "mise à jour vers 0.1.16");
    const c = boxAt(dir, "0.1.16", boot, b.clock.now + 2 * MIN, { pid: undefined });
    const ok = c.box.open();
    is(ok.unexpected, undefined);
    has(ok.report.join("\n"), "Arrêt précédent normal");
    has(ok.report.join("\n"), "Mise à jour de 0.1.15 vers 0.1.16 réussie : lancée à");
    c.box.updating("0.1.17");
    c.box.updateFailed("l'installeur n'a pas pu démarrer : ENOENT");
    is(c.state().updating, undefined);
    has(c.log(), "Mise à jour vers 0.1.17 abandonnée : l'installeur n'a pas pu");
    c.box.stop("MoonAgentic quitté");
    const finalRep = rep(boxAt(dir, "0.1.16", boot, c.clock.now + 5 * MIN));
    expect(finalRep).not.toContain("n'a pas remplacé l'app");
  });

  it("tells a freeze from sleep, logs net/internet transitions, and stops ticking after stop()", async () => {
    const dir = tempDir();
    let online = true;
    const a = boxAt(dir, "0.1.16", T0 - HOUR, T0, { online: async () => online });
    a.box.open();
    await a.tick(1, 19 * MIN);
    await a.box.tick();
    has(a.log(), "Aucune mesure pendant 19 min");
    has(a.log(), "sans mise en veille : Windows ou MoonAgentic était figé");
    a.box.note("L'ordinateur se met en veille.", true);
    await a.after(40 * MIN);
    has(a.log(), "Aucune mesure pendant 40 min", "l'ordinateur était en veille");
    online = false;
    await a.after(MIN);
    has(a.log(), "Internet coupé : le réseau local reste là");
    expect(a.log()).not.toContain("Plus aucun réseau");
    const nextRep = rep(boxAt(dir, "0.1.16", a.clock.now + 5 * MIN, a.clock.now + 10 * MIN));
    has(nextRep, `internet coupé après ${BB.clock(T0 + 59 * MIN)}`);
    has(nextRep, "internet coupé · serveur prêt");
    a.clock.now += MIN;
    online = true;
    await a.tick(1);
    for (const net of [["192.168.1.20"], [], netBoth]) {
      a.set({ net });
      await a.tick(1);
    }
    has(a.log(), "Internet revenu.", "Tailscale a perdu son adresse.", "Plus aucun réseau.");
    has(a.log(), "Réseau revenu : 192.168.1.20, 100.88.1.2.");
    a.box.stop("MoonAgentic quitté");
    const { lastAt, samples } = a.state();
    await a.after(MIN);
    eq([a.state().lastAt, a.state().samples.length], [lastAt, samples.length]);
  });

  it("checks host reachability, cancels losing sockets, caps KEPT_SAMPLES, and defers run()", async () => {
    const srv = createServer((s) => s.end());
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const { port } = srv.address() as { port: number };
    is(await BB.reachable([{ host: "127.0.0.1", port }], 2_000), true);
    await new Promise<void>((r) => srv.close(() => r()));
    is(await BB.reachable([{ host: "127.0.0.1", port }], 2_000), false);
    is(await BB.reachable([], 2_000), false);
    const made: (EventEmitter & { destroyed: boolean; destroy(): void })[] = [];
    const open = () => {
      const s = Object.assign(new EventEmitter(), {
        destroyed: false,
        destroy() {
          this.destroyed = true;
        },
      });
      return (made.push(s), s);
    };
    const hosts = [
      { host: "a", port: 1 },
      { host: "b", port: 1 },
    ];
    const first = BB.reachable(hosts, 1_000, open as never);
    made[0]?.emit("connect");
    eq([await first, made[1]?.destroyed], [true, true]);
    made.length = 0;
    let settled: boolean | undefined;
    const second = BB.reachable(hosts, 1_000, open as never).then((ok) => (settled = ok));
    made[0]?.emit("timeout");
    made[0]?.emit("error", new Error("ECONNRESET"));
    await new Promise((r) => setTimeout(r, 10));
    is(settled, undefined);
    made[1]?.emit("connect");
    is(await second, true);
    const a = boxAt(tempDir());
    a.box.open();
    await a.tick(BB.KEPT_SAMPLES + 15);
    const st = a.state();
    eq([st.samples.length, st.samples.at(-1)?.at], [BB.KEPT_SAMPLES, a.clock.now - MIN]);
    vi.useFakeTimers();
    const b = boxAt(tempDir());
    b.box.open();
    b.box.run(60_000, 5_000);
    await vi.advanceTimersByTimeAsync(4_900);
    expect(b.state().samples).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(b.state().samples).toHaveLength(1);
    b.box.close();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(b.state().samples).toHaveLength(1);
  });

  it("starts cleanly on missing, corrupt, or hand-edited box JSON", () => {
    const dir = tempDir();
    const file = path.join(dir, "boite-noire.json");
    has(boxAt(dir).box.open().report[0]!, "Première mise en route");
    fs.writeFileSync(file, "{ pas du json");
    is(boxAt(dir).box.open().unexpected, undefined);
    const kept = JSON.stringify({ ...healthy, at: T0 - 10 * MIN });
    const head = `"version":"0.1.9","pid":1,"startedAt":${T0 - HOUR},"bootAt":${T0 - 2 * HOUR},"lastAt":${T0 - 10 * MIN}`;
    const s0 = `{"at":1,"freeMem":1,"totalMem":2,"server":"prêt"`;
    const bad = `[{}]|[null]|[${s0}}]|[${s0},"net":[],"top":[null]}]|[${s0},"net":[null]}]|[7,${kept},"x"]`;
    for (const samples of bad.split("|")) {
      fs.writeFileSync(file, `{${head},"samples":${samples}}`);
      const box = boxAt(dir);
      expect(rep(box), samples).toContain("INATTENDU");
      is(box.state().version, "0.1.16");
    }
    fs.writeFileSync(file, `{${head},"samples":[null, ${kept}]}`);
    has(rep(boxAt(dir)), "serveur prêt");
    for (const extra of [`"stop":{}`, `"stop":"oui"`, `"updating":{"to":5}`, `"updating":[]`]) {
      fs.writeFileSync(file, `{${head},"samples":[${kept}],${extra}}`);
      expect(() => boxAt(dir).box.open(), extra).not.toThrow();
    }
  });
});

describe("parsing, formatting, warning signs, and Windows events", () => {
  it("parses Tailscale IPs, CPU delta, sampleLine, tasklist, and memory warning signs", () => {
    const ips = ["100.88.1.2", "100.64.0.1", "100.128.0.1", "192.168.1.20"];
    eq(ips.map(BB.isTailscale), [true, true, false, false]);
    let busy = 0;
    const cpu = () =>
      [
        { times: { user: busy, nice: 0, sys: 0, idle: busy ? 1100 : 1000, irq: 0 } },
      ] as os.CpuInfo[];
    const meter = BB.cpuMeter(cpu);
    busy = 900;
    expect(meter()).toBeCloseTo(90, 5);
    is(meter(), undefined);
    const wantLine =
      "14:30:00 · RAM libre 8,0 Go sur 16,0 Go (50 %) · processeur 12 % · disque libre 200,0 Go · réseau 192.168.1.20, Tailscale 100.88.1.2 · serveur prêt";
    is(BB.sampleLine({ ...healthy, at: T0 }), wantLine);
    const fr =
      '"node.exe","1200","Console","1","1 234 567 Ko"\r\n"node.exe","1300","Console","1","100 000 Ko"\r\n' +
      '"claude.exe","1400","Console","1","2 000 000 Ko"\r\n"System Idle Process","0","Services","0","8 Ko"';
    const [cMem, nMem] = [2_000_000 * 1024, 1_334_567 * 1024];
    eq(BB.parseTasklist(fr).slice(0, 2), [
      { name: "claude.exe", mem: cMem },
      { name: "node.exe", mem: nMem },
    ]);
    const en = BB.parseTasklist('"Code.exe","1","Console","1","512,000 K"');
    eq(en, [{ name: "Code.exe", mem: 512_000 * 1024 }]);
    const at = (m: number, f: number): Sample => ({
      ...healthy,
      at: T0 + m * MIN,
      freeMem: f * GB,
    });
    const old = [at(0, 1), ...Array.from({ length: 45 }, (_, i) => at(i + 1, 8))];
    const signs = BB.warningSigns(old).join(" ; ");
    expect(signs).not.toContain("mémoire presque pleine (");
    has(signs, `mémoire presque pleine plus tôt (6 % libre à ${BB.clock(T0)})`);
    const late = [...old, at(46, 1.5), at(47, 0.3), at(48, 0.9)];
    const lateS = BB.warningSigns(late).join(" ; ");
    has(lateS, `mémoire presque pleine (2 % libre à ${BB.clock(T0 + 47 * MIN)})`);
  });

  it("parses Windows events oldest-first, prioritises known and near-freeze events, builds script", () => {
    const [D, MW] = ["2026-11-27T", "Microsoft-Windows-"];
    const ev = (id: number, provider: string, level: number, at: string, message?: string) =>
      message === undefined ? { at, id, provider, level } : { at, id, provider, level, message };
    const dcom = (at: string, msg: string) => ev(10016, `${MW}DistributedCOM`, 3, at, msg);
    const parse = (data: unknown, max?: number, focus?: number) =>
      BB.parseWindowsEvents(JSON.stringify(data), max, focus);
    const k41 = ev(41, `${MW}Kernel-Power`, 1, `${D}14:10:00.000Z`, "Redémarré sans arrêt propre.");
    const m2004 = ev(2004, `${MW}Resource-Exhaustion-Detector`, 3, `${D}13:40:00.000Z`, "Mémoire.");
    const lines = parse([k41, m2004, dcom(`${D}13:45:00.000Z`, "Paramètres d'autorisation")]);
    expect(lines).toHaveLength(3);
    has(lines[0]!, "Resource-Exhaustion-Detector 2004 [avertissement]");
    has(lines[0]!, "mémoire virtuelle presque épuisée");
    has(lines[2]!, "Kernel-Power 41 [critique]", "redémarrage sans arrêt propre");
    const s506 = parse(ev(506, `${MW}Kernel-Power`, 4, `${D}13:33:42Z`, "Veille moderne"))[0]!;
    has(s506, "Kernel-Power 506 · entrée en veille moderne");
    has(parse(ev(6008, "EventLog", 2, `${D}14:10:00Z`))[0]!, "l'arrêt précédent était inattendu");
    eq([BB.parseWindowsEvents(""), BB.parseWindowsEvents("pas du json")], [[], []]);
    const utc = (h: number, m: number) => Date.UTC(2026, 10, 27, h, m);
    const iso = (ms: number) => new Date(ms).toISOString();
    const noise = Array.from({ length: 100 }, (_, i) => dcom(iso(utc(12, i % 60)), `bruit ${i}`));
    const m1074 = "TrustedInstaller.exe a lancé le redémarrage";
    const capped = parse([ev(1074, "User32", 4, `${D}11:00:00Z`, m1074), ...noise], 10);
    expect(capped).toHaveLength(10);
    has(capped[0]!, "redémarrage ou arrêt demandé par un programme", "TrustedInstaller.exe");
    const freeze = utc(13, 40);
    const later = Array.from({ length: 50 }, (_, i) =>
      dcom(iso(freeze + (120 + i) * MIN), `bruit ${i + 1}`),
    );
    const gel = ev(7031, "Service Control Manager", 3, iso(freeze - MIN), "près du gel");
    has(parse([gel, ...later], 10, freeze).join("\n"), "près du gel");
    const script = BB.windowsEventsScript(utc(13, 25), utc(14, 12));
    has(script, "506,507", `[datetime]::Parse('${D}13:25:00.000Z')`);
    has(script, `[datetime]::Parse('${D}14:12:00.000Z')`, "ConvertTo-Json -Compress", "-Oldest");
    has(script, "LogName = 'System'");
    expect(script).toMatch(/LogName = 'System'; Id = \$ids;/);
    expect(script).toMatch(/LogName = 'System'; Level = 1,2,3;/);
    expect(script).toMatch(/LogName = 'Application'; Id = 1000,1001,1002;/);
    has(script, "BugcheckCode=0x", "Properties");
    expect(script).not.toContain("Where-Object { $_.Level -in 1,2,3");
  });

  it("catches short freezes, dedups rapid notes, captures CPU-hog tops, parses POSIX/app metrics and hardware/app events", async () => {
    const dir = tempDir();
    const a = boxAt(dir);
    a.box.open();
    // Rapid duplicate OS note collapses to one; after 2s it logs again.
    a.box.note("Session verrouillée.");
    a.clock.now += 500;
    a.box.note("Session verrouillée.");
    a.clock.now += 3_000;
    a.box.note("Session verrouillée.");
    expect(a.log().match(/Session verrouillée\./g)).toHaveLength(2);
    // Short freeze (>90s, <=5m) without sleep is logged; with sleep it is not.
    await a.tick(1, 2 * MIN);
    await a.box.tick();
    has(a.log(), "Gel court détecté (2 min");
    a.box.note("L'ordinateur se met en veille.", true);
    await a.after(2 * MIN);
    expect(a.log().match(/Gel court détecté/g)).toHaveLength(1);
    // CPU saturation triggers topProcesses even with plenty of free RAM.
    a.set({ freeMem: 10 * GB, cpu: 96 });
    await a.tick(3);
    has(a.log(), "Processeur saturé depuis 3 min", "plus gros : node.exe 9,0 Go");
    is(a.tops(), 1);
    // POSIX ps parsing + Electron appMetrics formatting.
    const ps = "/usr/bin/node 100000\nnode 50000\nchrome 300000\nbad line\n";
    eq(BB.parsePosixTop(ps), [
      { name: "chrome", mem: 300_000 * 1024 },
      { name: "node", mem: 150_000 * 1024 },
    ]);
    const metrics = BB.formatAppMetrics([
      { type: "Browser", memory: { workingSetSize: 100 * 1024 }, cpu: { percentCPUUsage: 0.4 } },
      {
        type: "Utility",
        name: "GPU",
        memory: { workingSetSize: 200 * 1024 },
        cpu: { percentCPUUsage: 42 },
      },
    ]);
    has(metrics, "app 300 Mo", "Browser 100 Mo", "Utility/GPU 200 Mo 42 % CPU");
    is(BB.formatAppMetrics([]), "");
    // New Windows GPU TDR, WHEA, NVMe, ACPI, and Application Hang/Crash labels.
    const D = "2026-12-05T10:0";
    const parsed = BB.parseWindowsEvents(
      JSON.stringify([
        { at: `${D}0:00Z`, id: 4101, provider: "Display", level: 3, message: "nvlddmkm" },
        {
          at: `${D}1:00Z`,
          id: 18,
          provider: "Microsoft-Windows-WHEA-Logger",
          level: 1,
          message: "CPU",
        },
        { at: `${D}2:00Z`, id: 129, provider: "stornvme", level: 3, message: "Reset" },
        { at: `${D}3:00Z`, id: 56, provider: "Application Popup", level: 2, message: "ACPI, 2" },
        {
          at: `${D}4:00Z`,
          id: 1002,
          provider: "Application Hang",
          level: 2,
          message: "MoonAgentic.exe",
        },
      ]),
    ).join("\n");
    has(
      parsed,
      "pilote graphique figé et récupéré (TDR)",
      "erreur matérielle CPU fatale (WHEA)",
      "disque NVMe réinitialisé (gel disque)",
      "erreur pilote/ACPI au démarrage — ACPI, 2",
      "application figée — MoonAgentic.exe",
    );
    // High-frequency known Windows events (e.g. WHEA-Logger:17 storm) stay strictly bounded by max,
    // and windowsEventsScript filters by exact provider:id and caps $known at 200 entries.
    const script = BB.windowsEventsScript(Date.UTC(2026, 11, 5, 8), Date.UTC(2026, 11, 5, 10));
    has(script, "$knownKeys", "$knownRaw.Count -gt 200");
    const storm = Array.from({ length: 150 }, (_, idx) => ({
      at: new Date(Date.UTC(2026, 11, 5, 9, 0, idx)).toISOString(),
      id: 17,
      provider: "Microsoft-Windows-WHEA-Logger",
      level: 3,
      message: `PCIe #${idx}`,
    }));
    expect(BB.parseWindowsEvents(JSON.stringify(storm), 80)).toHaveLength(80);
    // macOS vm_stat parser sums free + inactive + speculative pages using the reported page size.
    const vmStat = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                               10000.",
      "Pages active:                            200000.",
      "Pages inactive:                          300000.",
      "Pages speculative:                         5000.",
      "Pages purgeable:                          40000.",
    ].join("\n");
    is(BB.parseDarwinVmStat(vmStat), (10000 + 300000 + 5000) * 16384);
    is(BB.parseDarwinVmStat("not vm_stat"), undefined);
  });
});

describe.runIf(process.platform === "win32")("on a real Windows", () => {
  it("reads the System log of the last day and the biggest programs", async () => {
    const now = Date.now();
    const lines = await BB.windowsEvents(now - 24 * HOUR, now);
    expect(lines[0]).toMatch(/^ {2}Journal de Windows \(/);
    expect(lines.join("\n")).not.toContain("illisible");
    const top = await BB.windowsTopProcesses();
    expect(top.length).toBeGreaterThan(0);
    expect(top[0]?.mem).toBeGreaterThan(0);
  }, 90_000);
});
