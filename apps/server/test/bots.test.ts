// Bots: Hermes agents made in MoonAgentic, each its own Hermes profile. Hermes's command line
// is played by the test, as in hermes.test.ts: what it is asked is noted, profiles and cron
// jobs are folders and files of the test.
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as P from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import * as B from "../src/bots.ts";
import * as CT from "../src/coordinator-tools.ts";
import * as Egg from "../src/eggbot.ts";
import type { HermesRun } from "../src/hermes-cli.ts";
import { createHttpServer } from "../src/http.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const tempDir = () => cleanup.dir("bots-");
const mk = (d: string) => fs.mkdirSync(d, { recursive: true });
const is = (a: unknown, b: unknown) => expect(a).toBe(b);
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b);
const has = (a: unknown, b: object) => expect(a).toMatchObject(b);
const fails = (p: Promise<unknown>, re: RegExp) => expect(p).rejects.toThrow(re);
const poll = <T>(fn: () => T, timeout = 20_000) => expect.poll(fn, { timeout });
const gate = () => {
  let open!: () => void;
  return [new Promise<void>((r) => (open = r)), open] as const;
};

const DOC_HEAD = "**Job ID:** j1\n**Run Time:** 2026-11-30 08:00:00\n**Schedule:** every 30m\n\n";
const hd = (p: string, r: string) =>
  `# Cron Job: Veille\n\n${DOC_HEAD}**Prompt Characters:** ${[...p].length}\n## Prompt\n\n${p}\n\n` +
  `**Response Characters:** ${[...r].length}\n## Response\n\n${r}\n`;
const errorDoc = (p: string, trace: string) =>
  `# Cron Job: Veille (FAILED)\n\n${DOC_HEAD}## Prompt\n\n${p}\n\n## Error\n\n\`\`\`\n${trace}\n\`\`\`\n`;
const win = (doc: string) => doc.replace(/\n/g, "\r\n");
const runDoc = (r: string, failed = false) =>
  `# Cron Job: Rangement${failed ? " (FAILED)" : ""}\n\n**Job ID:** j1\n**Run Time:** 2026-11-30 22:00:00\n\n## Prompt\n\nRange.\n\n` +
  (failed ? "**Status:** BLOCKED\n**Reason:** Le dossier n'existe pas.\n" : `## Response\n${r}\n`);

function putRun(home: string, id: string, stamp: string, doc: string, offsetMs = 2_000) {
  const dir = path.join(home, "cron", "output", id);
  mk(dir);
  const file = path.join(dir, `2026-11-${stamp}-00.md`);
  fs.writeFileSync(file, doc);
  const at = new Date(Date.now() + offsetMs);
  fs.utimesSync(file, at, at);
}

function writeJobs(home: string, jobs: unknown[]) {
  mk(path.join(home, "cron"));
  fs.writeFileSync(path.join(home, "cron", "jobs.json"), JSON.stringify({ jobs }));
}

type JobRec = Record<string, unknown>;
const j0 = { enabled: true, state: "scheduled" };
const mkJob = (id: string, prompt: string, schedule: unknown, ex: JobRec = {}) => ({
  ...j0,
  id,
  prompt,
  schedule,
  ...ex,
});

/** Fake Hermes CLI backed by profile folders and `cron/jobs.json`. */
function fakeHermes(root: string) {
  const [calls, profiles] = [[] as string[][], new Set<string>()];
  const fail: { on?: string } = {};
  let jobs = 0;
  const homeOf = (p: string) => (p === "default" ? root : path.join(root, "profiles", p));
  const jFile = (p: string) => path.join(homeOf(p), "cron", "jobs.json");
  const readAll = (p: string): JobRec[] =>
    fs.existsSync(jFile(p)) ? JSON.parse(fs.readFileSync(jFile(p), "utf8")).jobs : [];
  const edit = (p: string, fn: (l: JobRec[]) => JobRec[]) => writeJobs(homeOf(p), fn(readAll(p)));
  const upd = (p: string, id: string, patch: JobRec) =>
    edit(p, (l) => l.map((j) => (j.id === id ? { ...j, ...patch } : j)));
  const parse = (args: string[]) => {
    const [opts, vals] = [new Map<string, string>(), [] as string[]];
    for (let i = 2; i < args.length; i++) {
      const a = args[i]!;
      if (a === "--") return { opts, vals: [...vals, ...args.slice(i + 1)] };
      const m = /^(--[\w-]+)=([\s\S]*)$/.exec(a);
      if (m) opts.set(m[1]!, m[2]!);
      else if (a.startsWith("-")) opts.set(a, args[++i] ?? "");
      else vals.push(a);
    }
    return { opts, vals };
  };
  const ok = (out = ""): HermesRun => ({ code: 0, out, err: "" });
  const kept = (asked: string) => {
    const m = /^every (\d+)([mhd])$/.exec(asked);
    if (!m) return { kind: "cron", expr: asked, display: asked };
    const minutes = Number(m[1]) * { m: 1, h: 60, d: 1440 }[m[2] as "m" | "h" | "d"];
    return { kind: "interval", minutes, display: `every ${minutes}m` };
  };
  const run = async (full: string[]): Promise<HermesRun> => {
    calls.push(full);
    const line = full.join(" ");
    if (fail.on && line.includes(fail.on)) return { code: 1, out: "", err: "✗ Ça a raté.\n" };
    const [p, args] = full[0] === "-p" ? [full[1]!, full.slice(2)] : (["default", full] as const);
    const [cmd, sub, a2] = args;
    if (cmd === "config") {
      if (sub === "path") return ok(`${path.join(homeOf(p), "config.yaml")}\n`);
      if (sub === "set") return ok("✓ Set\n");
      if (args.join(" ") === "config get model --json")
        return ok(JSON.stringify({ default: "gpt-6.2-sol", provider: "openai-codex" }));
    }
    if (cmd === "profile") {
      if (sub === "show")
        return profiles.has(a2!)
          ? ok(`Profile: ${a2}\n`)
          : { code: 1, out: "", err: "✗ Not found\n" };
      if (sub === "create") {
        profiles.add(a2!);
        mk(homeOf(a2!));
        return ok(`✓ Created profile ${a2}\n`);
      }
      if (sub === "delete") {
        profiles.delete(a2!);
        fs.rmSync(homeOf(a2!), { recursive: true, force: true });
        return ok();
      }
    }
    if (cmd === "cron") {
      const { opts, vals } = parse(args);
      if (sub === "run") return ok();
      if (sub === "create") {
        const [id, sc] = [`job${++jobs}`, kept(vals[0]!)];
        const next_run_at = "2026-12-01T07:00:00+01:00";
        const ex = { name: opts.get("--name"), schedule_display: sc.display, next_run_at };
        edit(p, (l) => [...l, mkJob(id, vals[1]!, sc, ex)]);
        return ok(`\u001b[32mCreated job: ${id}\u001b[0m\n`);
      }
      if (sub === "pause" || sub === "resume") {
        const on = sub === "resume";
        upd(p, vals[0]!, { enabled: on, state: on ? "scheduled" : "paused" });
        return ok();
      }
      if (sub === "edit") {
        const patch: JobRec = {};
        if (opts.get("--name")) patch.name = opts.get("--name");
        if (opts.get("--prompt")) patch.prompt = opts.get("--prompt");
        const s = opts.get("--schedule");
        if (s) Object.assign(patch, { schedule: kept(s), schedule_display: kept(s).display });
        upd(p, vals[0]!, patch);
        return ok();
      }
      if (sub === "remove") {
        edit(p, (l) => l.filter((j) => j.id !== vals[0]));
        return ok();
      }
    }
    return { code: 2, out: "", err: `inconnu : ${line}` };
  };
  const said = () => calls.map((c) => c.join(" "));
  const soul = (p: string) => fs.readFileSync(path.join(homeOf(p), "SOUL.md"), "utf8");
  return { run, calls, profiles, fail, homeOf, said, soul };
}

type SentMsg = {
  threadId: string;
  text: string;
  fromBot: string;
  context: string;
  mission?: string;
};

/** In-memory `Bots` + `BotsHost` fixture. */
function botsWith(options: { ready?: boolean; makingWaitMs?: number } = {}) {
  const root = tempDir();
  const cli = fakeHermes(path.join(root, "hermes"));
  const cfg = new Map<string, unknown>();
  const threads = new Map<string, P.Thread>();
  const items = new Map<string, P.Item[]>();
  const sent: SentMsg[] = [];
  const bc: P.ServerMessage[] = [];
  const news: { threadId: string; summary: string }[] = [];
  const [replies, restarted] = [new Map<string, string>(), [] as string[]];
  let made = 0;
  const patch = (id: string, p: Partial<P.Thread>) => {
    const t = threads.get(id);
    if (t) threads.set(id, { ...t, ...p });
  };
  const discFolder = path.join(root, "MoonAgentic", "Discussions");
  const host: B.BotsHost = {
    getSetting: <T>(k: string, fb: T) => (cfg.has(k) ? (structuredClone(cfg.get(k)) as T) : fb),
    setSetting: (k, v) => void cfg.set(k, structuredClone(v)),
    broadcast: (m) => void bc.push(m),
    hermesReady: () => options.ready ?? true,
    runner: () => cli.run,
    discussions: () => ({ projectId: "discussions", folder: discFolder }),
    createThread: ({ projectId, title, botId, permissionMode }) => {
      const id = `t${++made}`;
      const base = { id, projectId, title, agentId: "hermes", status: "idle", permissionMode };
      threads.set(id, { ...base, bot: botId, createdAt: made, updatedAt: made } as P.Thread);
      return (items.set(id, []), id);
    },
    deleteThread: async (id) => void (threads.delete(id), items.delete(id)),
    thread: (id) => threads.get(id),
    rename: (id, title) => patch(id, { title }),
    setPermission: (id, permissionMode: P.PermissionMode) => patch(id, { permissionMode }),
    setModel: async (id, model) => patch(id, { model }),
    setUnread: (id, unread) => patch(id, { unread }),
    restartAgent: async (id) => void restarted.push(id),
    items: (id) => items.get(id) ?? [],
    putItem: (id, item) => {
      const list = items.get(id) ?? [];
      const at = list.findIndex((i) => i.id === item.id);
      if (at >= 0) list[at] = item;
      else list.push(item);
      items.set(id, list);
    },
    deliver: (threadId, text, fromBot, context, mission) =>
      void sent.push({ threadId, text, fromBot, context, ...(mission ? { mission } : {}) }),
    lastReply: (id) => replies.get(id) ?? "",
    news: (threadId, summary) => void news.push({ threadId, summary }),
  };
  const bots = new B.Bots(host, {
    pollMs: 0,
    ...(options.makingWaitMs !== undefined ? { makingWaitMs: options.makingWaitMs } : {}),
  });
  cleanup.first(() => bots.close());
  return { root, bots, host, cli, cfg, threads, items, sent, bc, news, replies, restarted };
}

type BotInit = Partial<Parameters<B.Bots["create"]>[0]>;
async function madeBot(bots: B.Bots, name = "Nova", extra: BotInit = {}) {
  const bot = bots.create({ name, personality: "Fait la veille. Reste bref.", ...extra });
  await bots.ready(bot.threadId);
  return bots.get(bot.id)!;
}

describe("names and profiles", () => {
  it("normalizes profile names, deduplicates bot names, maps toolsets, and matches enums", () => {
    const pCases =
      "Zéphyr||zephyr;Mon Bot n°1 !||mon-bot-n-1;Test||bot-test;cron||bot-cron;" +
      "Nova|nova|nova-2;Nova|nova,nova-2|nova-3;🦊🦊||bot";
    for (const [n, t, want] of pCases.split(";").map((s) => s.split("|")))
      is(B.profileFor(n!, new Set(t ? t.split(",") : [])), want);
    for (const name of ["Zéphyr", "a".repeat(90), "Test", "-x-"])
      expect(B.profileFor(name, new Set())).toMatch(/^[a-z0-9][a-z0-9_-]{0,63}$/);
    const ex = [
      { id: "a", name: "Nova" },
      { id: "b", name: "Zéphyr" },
    ];
    const fnCases = "nova=nova 2|Zephyr=Zephyr 2|Nova=Nova=a|  Pixel   Bot =Pixel Bot";
    for (const [n, out, keep] of fnCases.split("|").map((s) => s.split("=")))
      is(B.freeName(n!, ex, keep), out);
    const taken = [{ id: "c", name: "Un nom beaucoup trop" }];
    const long = B.freeName("Un nom beaucoup trop long", taken);
    eq([long.length <= 20, long], [true, "Un nom beaucoup tr 2"]);
    const sets = B.toolsetsFor(["terminal", "files", "moonagentic"]);
    eq(sets, expect.arrayContaining(["terminal", "code_execution", "file", "memory"]));
    eq([sets.includes("web"), sets.includes("moonagentic")], [false, false]);
    expect(B.toolsetsFor(["computer"])).toContain("computer_use");
    eq([CT.BOT_SHAPE_NAMES, CT.BOT_COLOR_NAMES], [[...P.BOT_SHAPES], [...P.BOT_COLORS]]);
  });
});

describe("routines in words and from Hermes's files", () => {
  it("formats cron expressions, intervals, and one-shot dates from Hermes jobs", () => {
    const cases =
      "0 7 * * *=Tous les jours à 07:00|30 18 * * 1-5=Les jours ouvrés à 18:30|" +
      "0 8 * * 1=Chaque lundi à 08:00|0 10 * * 0,6=Le week-end à 10:00|0 * * * *=Toutes les heures|" +
      "0 */3 * * *=Toutes les 3 heures|*/15 * * * *=Toutes les 15 minutes|" +
      "0 9 1 * *=Le 1 de chaque mois à 09:00|5 4 * 2 *=At 04:05 in February=At 04:05 in February|" +
      "every 120m=Toutes les 2 heures|every 60m=Toutes les heures|every 1440m=Tous les jours|" +
      "every 2880m=Tous les 2 jours|every 30m=Toutes les 30 minutes|every 90m=Toutes les 90 minutes|" +
      "every 1m=Toutes les minutes|every 2h=Toutes les 2 heures|30m=Toutes les 30 minutes|" +
      "2026-12-01T09:05:00=Une fois, le 1 décembre à 09:05";
    for (const [expr, want, fb] of cases.split("|").map((s) => s.split("=")))
      is(B.scheduleWords(expr!, fb), want);
    const home = tempDir();
    const s1 = { kind: "once", run_at: "2026-08-03T14:30:00", display: "once in 30m" };
    const s2 = { kind: "interval", minutes: 120, display: "every 120m" };
    const x1 = { name: "Rappel", schedule_display: s1.display, next_run_at: s1.run_at };
    const x2 = { name: "Veille", schedule_display: s2.display, next_run_at: "2026-08-03T16:00:00" };
    writeJobs(home, [
      mkJob("j1", "Rappelle le linge.", s1, x1),
      mkJob("j2", "Fais la veille.", s2, x2),
    ]);
    const [once, veille] = B.readJobs(home).map((j) => B.routineOf(home, j));
    has(once, { when: "Une fois, le 3 août à 14:30", active: true, schedule: s1.run_at });
    has(veille, { when: "Toutes les 2 heures", schedule: "every 120m" });
  });

  it("parses run outputs across line endings, stamped lengths, silence markers, and errors", () => {
    is(B.runTime("2026-11-30_07-00-03.md"), new Date(2026, 10, 30, 7, 0, 3).getTime());
    is(B.runTime("notes.md"), undefined);
    const ok = (text: string) => ({ text, failed: false, silent: false });
    const fail = (text: string) => ({ text, failed: true, silent: false });
    const v = (r: string) => hd("Fais la veille.", r);
    const multi = "Trois nouveautés ce matin.\n\n- un article\n- deux mises à jour";
    const pq = "Réponds sous ce titre 🙂 :\n\n## Response\n\nTon résumé.";
    const aq = "Voici 🌙 le résumé.\n\n## Response\nLa suite compte aussi.";
    const benign = "Error: le site ne répondait pas à 8 h.\nJe l'ai relu à 9 h : rien de neuf.";
    const err401 = "RuntimeError: Le fournisseur a refusé la clé (401)";
    const tr = `Traceback (most recent call last):\n  File "run_agent.py", line 10, in run\n    raise RuntimeError(reason)\n${err401}\n`;
    const raised = errorDoc("Réponds sous :\n\n## Response\n\nTon résumé.", tr);
    const blocked =
      "# Cron Job: Veille\n\n**Job ID:** j1\n**Run Time:** 2026-11-30 08:00:00\n**Status:** BLOCKED (configuration)\n\n" +
      "The pre-run configuration check found a problem, so the agent did not run (nothing was charged).\n\n" +
      "**Reason:** Aucune clé pour ce fournisseur\n\nHermes tries again at the next scheduled time.";
    const c = (doc: string, want: ReturnType<typeof ok>) => eq(B.runText(doc), want);
    c(runDoc("J'ai rangé 12 fichiers."), ok("J'ai rangé 12 fichiers."));
    c(v(multi), ok(multi));
    c(win(v(multi)), ok(multi));
    c(hd(pq, aq), ok(aq));
    c(win(hd(pq, aq)), ok(aq));
    c(hd("Si tu lis :\n**Status:** BLOCKED\nsur la page, dis-le.", benign), ok(benign));
    const pw = "Le dossier demande un mot de passe.";
    c(hd("Range.", `[CRON_FAILURE]\n${pw}`), fail(pw));
    c(hd("Range.", "[CRON_FAILURE]"), fail("La routine a signalé un échec."));
    c(raised, fail(err401));
    c(win(raised), fail(err401));
    c(win(blocked), fail("Aucune clé pour ce fournisseur"));
    const p1 = "Le processus s'est arrêté (code 1)";
    c(`# Cron Job: j1 (FAILED)\n\n${p1}\n`, fail(p1));
    c(runDoc("", true), fail("Le dossier n'existe pas."));
    c("# Cron Job: Veille\n\nError: config.yaml illisible\n", fail("Error: config.yaml illisible"));
    const sMsgs =
      "[SILENT]|[SILENT] Rien de neuf ce matin.|Aucun changement sur les trois sites.\n\n[SILENT]|NO_REPLY|(No response generated)";
    const gateSkip = `# Cron Job: Veille\n\n${DOC_HEAD}Script gate returned \`wakeAgent=false\` — agent skipped.\n`;
    const silents = [runDoc("[SILENT]"), win(v("[SILENT]")), ...sMsgs.split("|").map(v), gateSkip];
    for (const doc of silents) has(B.runText(doc), { failed: false, silent: true });
    is(B.runText(v("Le marqueur [SILENT] n'a pas servi : voici le rapport.")).silent, false);
  });

  it("lists jobs and their runs, newest first, paused ones without a next time", () => {
    const home = tempDir();
    const out = path.join(home, "cron", "output", "j1");
    mk(out);
    const [n1, n2] = ["2026-12-01T22:00:00Z", "2026-12-01T07:00:00Z"];
    const j1 = mkJob(
      "j1",
      "Range.",
      { expr: "0 22 * * *" },
      { name: "Rangement", next_run_at: n1 },
    );
    const j2 = mkJob("j2", "Résume.", "0 7 * * *", { enabled: false, next_run_at: n2 });
    writeJobs(home, [j1, j2]);
    fs.writeFileSync(path.join(out, "2026-11-29_22-00-00.md"), runDoc("Hier."));
    fs.writeFileSync(path.join(out, "2026-11-30_22-00-00.md"), runDoc("", true));
    const jobs = B.readJobs(home);
    const ids = jobs.map((j) => j.id);
    eq(ids, ["j1", "j2"]);
    const [first, second] = jobs.map((j) => B.routineOf(home, j));
    has(first, { name: "Rangement", when: "Tous les jours à 22:00", active: true });
    is(first!.next, Date.parse(n1));
    const sums = first!.runs.map((r) => r.summary);
    eq(sums, ["Échec : Le dossier n'existe pas.", "Hier."]);
    is(first!.runs[0]!.failed, true);
    has(second, { name: "j2", active: false });
    eq([second!.next, B.readRuns(home, "absent"), B.readJobs(tempDir())], [undefined, [], []]);
  });
});

describe("a bot's library", () => {
  it("lists what it wrote and opens nothing outside its folder", () => {
    const [folder, outside] = [tempDir(), tempDir()];
    const note = path.join(folder, "notes", "a.md");
    mk(path.dirname(note));
    fs.writeFileSync(note, "A");
    fs.writeFileSync(path.join(folder, ".cache"), "x");
    fs.writeFileSync(path.join(outside, "secret.txt"), "non");
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(folder, "lien.txt"));
    fs.utimesSync(note, new Date(), new Date());
    const listed = B.listFiles(folder).map((f) => f.path);
    eq([listed.includes("notes/a.md"), listed.includes(".cache")], [true, false]);
    expect(B.fileInside(folder, "notes/a.md")).toBeTruthy();
    for (const bad of ["../x", path.join(outside, "secret.txt"), "lien.txt", "notes"])
      is(B.fileInside(folder, bad), undefined);
  });
});

describe("making bots", () => {
  it("adds Hermes and Dr EggBot once on ensure(), refuses bots when Hermes is absent, and never respawns a deleted Dr EggBot", async () => {
    const { bots, cli, threads } = botsWith();
    eq([bots.list(), threads.size], [[], 0]);
    const [h, egg] = bots.ensure();
    has(h, { id: B.MAIN_BOT, name: "Hermes", main: true, profile: "default", pinned: true });
    has(egg, {
      id: B.DR_EGGBOT,
      name: "Dr EggBot",
      shape: "goutte",
      color: "rouge",
      profile: "dr-eggbot",
      builder: true,
      pinned: true,
    });
    eq([threads.get(h!.threadId)?.bot, bots.ensure().length, threads.size], [B.MAIN_BOT, 2, 2]);
    await bots.ready(egg!.threadId);
    const eggHome = cli.homeOf("dr-eggbot");
    const jobs = await bots.routines(egg!.id);
    eq(
      jobs.map((j) => [j.name, j.schedule]),
      [
        ["transcript-healthcheck", "44 8 * * 1-5"],
        ["routine-healthcheck", "49 8 * * 1"],
      ],
    );
    for (const skill of [
      "design-moon-bot",
      "make-bot-ui",
      "routine-healthcheck",
      "transcript-healthcheck",
    ]) {
      is(fs.existsSync(path.join(eggHome, "skills", skill, "SKILL.md")), true);
    }
    // Deleting Dr EggBot keeps it deleted across ensure() calls, and template restores builder.
    await bots.remove(egg!.id);
    eq(
      bots.ensure().map((b) => b.id),
      [B.MAIN_BOT],
    );
    const recreated = bots.create({ name: "Dr EggBot", template: B.DR_EGGBOT });
    await bots.ready(recreated.threadId);
    has(bots.get(recreated.id), {
      shape: "goutte",
      color: "rouge",
      builder: true,
    });

    const absent = botsWith({ ready: false }).bots;
    eq(absent.ensure(), []);
    expect(() => absent.create({ name: "Nova" })).toThrow(/Hermes n'est pas installé/);
  });

  it("makes its profile, its personality and its accesses, then says it is ready", async () => {
    const { bots, cli, threads } = botsWith();
    const p = "Range mes dossiers. Jamais de suppression.";
    const bot = bots.create({ name: "Zéphyr", personality: p });
    has(bot, { profile: "zephyr", setup: { state: "making" }, suggestion: "Range mes dossiers" });
    has(threads.get(bot.threadId), { title: "Zéphyr", bot: bot.id });
    await bots.ready(bot.threadId);
    is(bots.get(bot.id)?.setup, undefined);
    const said = cli.said();
    const hasCmd = (pre: string) =>
      is(
        said.some((c) => c.startsWith(pre)),
        true,
      );
    expect(said).toContain("profile show zephyr");
    hasCmd("profile create zephyr --no-alias --description Range mes dossiers.");
    for (const k of ["acp", "cron"]) hasCmd(`-p zephyr config set platform_toolsets.${k} [skills,`);
    const ext = JSON.stringify([path.join(cli.homeOf("default"), "skills")]);
    expect(said).toContain(`-p zephyr config set skills.external_dirs ${ext}`);
    expect(cli.soul("zephyr")).toContain("Tu es Zéphyr");
    expect(cli.soul("zephyr")).toContain("Jamais de suppression.");
    eq(
      bots.list().map((b) => b.name),
      ["Hermes", "Dr EggBot", "Zéphyr"],
    );
  });

  it.each([
    ["profile create", false],
    ["platform_toolsets", true],
  ] as const)("reports setup failure on %s and retries cleanly", async (failOn, keepsProfile) => {
    const { bots, cli } = botsWith();
    const [, egg] = bots.ensure();
    await bots.ready(egg!.threadId);
    cli.fail.on = failOn;
    const bot = bots.create({ name: "Nova" });
    await fails(bots.ready(bot.threadId), /Ça a raté/);
    const err = expect.stringContaining("Ça a raté");
    has(bots.get(bot.id)?.setup, { state: "failed", error: err });
    is(cli.profiles.has("nova"), keepsProfile);
    delete cli.fail.on;
    await bots.retry(bot.id);
    has(bots.get(bot.id), { profile: "nova" });
    eq([bots.get(bot.id)?.setup, cli.profiles.has("nova")], [undefined, true]);
  });

  it("leaves a pre-existing profile untouched, takes next name, fails if 21 are taken", async () => {
    const { bots, cli, root } = botsWith();
    cli.profiles.add("nova");
    mk(cli.homeOf("nova"));
    fs.writeFileSync(path.join(cli.homeOf("nova"), "SOUL.md"), "Le Nova de Discord.");
    const bot = await madeBot(bots);
    await bots.ready(bots.get(B.DR_EGGBOT)!.threadId);
    eq([bot.profile, bot.setup], ["nova-2", undefined]);
    eq(fs.readdirSync(path.join(root, "MoonAgentic", "Bots")).sort(), ["dr-eggbot", "nova-2"]);
    expect(cli.soul("nova-2")).toContain("Tu es Nova");
    is(cli.soul("nova"), "Le Nova de Discord.");
    eq(
      cli.said().filter((c) => c.startsWith("-p nova ")),
      [],
    );
    is((await bots.settings(bot.id)).home, cli.homeOf("nova-2"));
    has(await madeBot(bots, "Nova"), { name: "Nova 2", profile: "nova-2-2" });
    await bots.remove(bot.id);
    const del = (p: string) => cli.said().includes(`profile delete ${p} --yes`);
    eq([del("nova-2"), del("nova")], [true, false]);
    eq([...cli.profiles].sort(), ["dr-eggbot", "nova", "nova-2-2"]);
    const full = botsWith();
    const [, fullEgg] = full.bots.ensure();
    await full.bots.ready(fullEgg!.threadId);
    full.cli.calls.length = 0;
    const origRun = full.cli.run;
    let asked = 0;
    full.cli.run = async (args) => {
      if (args[0] !== "profile" || args[1] !== "show") return origRun(args);
      return (++asked, { code: 0, out: `Profile: ${args[2]}\n`, err: "" });
    };
    const stuck = full.bots.create({ name: "Nova" });
    await fails(full.bots.ready(stuck.threadId), /nom de profil libre/);
    has(full.bots.get(stuck.id)?.setup, { state: "failed" });
    eq([asked, full.cli.calls], [21, []]);
  });

  it("gives concurrent bots distinct profiles, and deletes one removed mid-setup", async () => {
    const c1 = botsWith();
    const [, egg1] = c1.bots.ensure();
    await c1.bots.ready(egg1!.threadId);
    c1.cli.profiles.add("nova");
    const [run1, log1] = [c1.cli.run, [] as string[]];
    const [[answered, answer], [made, make]] = [gate(), gate()];
    c1.cli.run = async (args) => {
      const line = args.join(" ");
      log1.push(line);
      if (line === "profile show nova") await answered;
      if (line.startsWith("profile create nova-2") && log1.filter((l) => l === line).length === 1)
        await made;
      return run1(args);
    };
    const [first, second] = [c1.bots.create({ name: "Nova" }), c1.bots.create({ name: "Nova" })];
    has(c1.bots.get(second.id), { name: "Nova 2", profile: "nova-2" });
    await expect.poll(() => log1.some((l) => l.startsWith("profile create nova-2"))).toBe(true);
    answer();
    const shows = () => log1.filter((l) => l.startsWith("profile show ")).length;
    await expect.poll(shows).toBeGreaterThanOrEqual(5);
    make();
    await Promise.all([c1.bots.ready(first.threadId), c1.bots.ready(second.threadId)]);
    const [a, b] = [c1.bots.get(first.id)!, c1.bots.get(second.id)!];
    eq([a.setup, b.setup, b.profile], [undefined, undefined, "nova-2"]);
    expect(a.profile).not.toBe("nova");
    expect(a.profile).not.toBe(b.profile);
    expect(c1.bots.folder(a)).not.toBe(c1.bots.folder(b));

    const c2 = botsWith();
    const [, egg2] = c2.bots.ensure();
    await c2.bots.ready(egg2!.threadId);
    let asked = false;
    const [waited, finish] = gate();
    const run2 = c2.cli.run;
    c2.cli.run = async (args) => {
      if (args[0] === "profile" && args[1] === "create") {
        asked = true;
        await waited;
      }
      return run2(args);
    };
    const mid = c2.bots.create({ name: "Rangement", template: "rangement" });
    await expect.poll(() => asked).toBe(true);
    const removed = c2.bots.remove(mid.id);
    await expect.poll(() => c2.bots.get(mid.id)).toBeUndefined();
    is(c2.threads.has(mid.threadId), false);
    finish();
    await removed;
    const said2 = c2.cli.said();
    is(said2.at(-1), "profile delete rangement --yes");
    eq([...c2.cli.profiles], ["dr-eggbot"]);
    is(fs.existsSync(c2.cli.homeOf("rangement")), false);
    eq(
      said2.filter((c) => c.startsWith("-p rangement ")),
      [],
    );
  });

  it("gives recreated namesake an empty library, uses templates, shares/deletes templates", async () => {
    const { bots, cli } = botsWith();
    const old = await madeBot(bots, "Compta");
    const folder = bots.folder(old);
    fs.writeFileSync(path.join(folder, "comptes-2026.md"), "privé");
    const sent = bots.incoming(old.id, "releve-bancaire.pdf");
    fs.writeFileSync(sent.temp, "%PDF");
    sent.finish();
    expect(bots.files(old.id).files).toHaveLength(2);
    await bots.remove(old.id);
    const again = await madeBot(bots, "Compta");
    eq([again.profile, bots.files(again.id).files], ["compta-2", []]);
    is(fs.readFileSync(path.join(folder, "comptes-2026.md"), "utf8"), "privé");
    const tplBot = bots.create({ name: "Rangement", template: "rangement" });
    has(tplBot, { shape: "carre", color: "vert", accesses: ["files", "terminal"] });
    await bots.ready(tplBot.threadId);
    const jobNames = (p: string) => B.readJobs(cli.homeOf(p)).map((j) => j.name);
    await expect.poll(() => jobNames(tplBot.profile)).toEqual(["Rangement du soir"]);
    expect(() => bots.create({ name: "X", template: "absent" })).toThrow(/modèle n'existe plus/);
    const nova = await madeBot(bots);
    const r = { name: "Veille du matin", schedule: "0 8 * * *", instruction: "Fais la veille." };
    await bots.createRoutine(nova.id, r, false);
    const tpl = await bots.share(nova.id);
    has(tpl, { name: "Nova", personality: "Fait la veille. Reste bref." });
    has(tpl.routines?.[0], { name: r.name, schedule: r.schedule });
    expect(bots.templates().map((t) => t.id)).toContain(tpl.id);
    bots.deleteTemplate(tpl.id);
    expect(bots.templates().map((t) => t.id)).not.toContain(tpl.id);
    expect(() => bots.deleteTemplate("veille")).toThrow();
  });
});

describe("changing bots", () => {
  it("guards Hermes core fields, updates custom bots fields/model/accesses, deletes safely", async () => {
    const { bots, host, cli, threads, restarted } = botsWith();
    const [main] = bots.ensure();
    type Upd = Omit<Parameters<B.Bots["update"]>[0], "botId">;
    const updMain = (p: Upd) => bots.update({ botId: main!.id, ...p });
    await fails(updMain({ name: "Autre" }), /garde son nom/);
    await fails(updMain({ hidden: true }), /garde son nom/);
    await fails(updMain({ accesses: ["files", "moonagentic"] }), /se règlent dans Hermes/);
    await updMain({ accesses: main!.accesses.filter((a) => a !== "moonagentic") });
    is(bots.get(main!.id)?.accesses.includes("moonagentic"), false);
    is(bots.bridgeMode(main!.threadId), "bot");
    restarted.length = 0;

    const bot = await madeBot(bots);
    const cur = () => bots.get(bot.id);
    const upd = (p: Upd) => bots.update({ botId: bot.id, ...p });
    await upd({ name: "Pixel", personality: "Trie les photos." });
    is(threads.get(bot.threadId)?.title, "Pixel");
    expect(cli.soul(bot.profile)).toContain("Trie les photos.");
    has(cur(), { suggestion: "Trie les photos", profile: "nova" });
    eq(restarted, []);
    await upd({ accesses: ["files"] });
    eq([restarted, bots.bridgeMode(bot.threadId)], [[bot.threadId], "bot"]);
    const only = `[${B.toolsetsFor(["files"]).join(",")}]`;
    expect(only).not.toContain("terminal");
    const toolCmd = (k: string) => `-p nova config set platform_toolsets.${k} ${only}`;
    eq(cli.said().slice(-2), [toolCmd("acp"), toolCmd("cron")]);
    await upd({ pinned: true });
    is(cur()?.pinned, true);
    await upd({ hidden: true });
    eq([cur()?.hidden, cur()?.pinned], [true, undefined]);
    await upd({ hidden: false, section: "Maison" });
    eq([cur()?.section, cur()?.hidden], ["Maison", undefined]);
    const model = "openai-codex:gpt-6.2-sol";
    await upd({ section: null, permission: "full", unread: true, notify: false, model });
    eq([cur()?.section, cur()?.notify], [undefined, false]);
    has(threads.get(bot.threadId), { permissionMode: "full", unread: true, model });
    expect(cli.said()).toContain("-p nova config set model.provider openai-codex");
    expect(cli.said()).toContain("-p nova config set model.default gpt-6.2-sol");

    const { deleteThread } = host;
    host.deleteThread = async () => {
      throw new Error("Attends la fin de la suppression.");
    };
    await fails(bots.remove(bot.id), /Attends la fin/);
    has(cur(), { name: "Pixel", profile: "nova" });
    eq([threads.has(bot.threadId), cli.profiles.has("nova")], [true, true]);
    host.deleteThread = deleteThread;
    await bots.remove(bot.id);
    eq([cur(), threads.has(bot.threadId)], [undefined, false]);
    eq(cli.calls.at(-1), ["profile", "delete", "nova", "--yes"]);
    await expect(bots.remove("absent")).resolves.toBeUndefined();
    await fails(bots.remove(main!.id), /ne se supprime pas/);
  });
});

describe("routines", () => {
  const agentItems = (items: Map<string, P.Item[]>, tid: string) =>
    (items.get(tid) ?? []).filter((i) => i.kind === "agent");
  const addR = (b: B.Bots, id: string, n: string, s: string, i: string, ann?: boolean) =>
    b.createRoutine(id, { name: n, schedule: s, instruction: i }, ann);

  it("requires another simulation after only a recipient, fallback schedule or time zone changes", async () => {
    const { bots, cli } = botsWith();
    const bot = await madeBot(bots);
    const home = cli.homeOf(bot.profile);
    const job = {
      id: "check",
      name: "Bilan",
      enabled: false,
      prompt: "Résumé.",
      schedule_display: "0 7 * * *",
      deliver: "Équipe",
      timezone: "Europe/Paris",
    };
    writeJobs(home, [job]);
    const [snapshot] = await bots.routines(bot.id);
    expect(snapshot?.revision).toBeTruthy();
    for (const delta of [
      { deliver: "Projet" },
      { timezone: "Europe/London" },
      { schedule_display: "0 20 * * *" },
    ]) {
      writeJobs(home, [{ ...job, ...delta }]);
      await expect(
        bots.updateRoutine(bot.id, job.id, { active: true }, false, snapshot!.revision),
      ).rejects.toThrow("modifiée");
    }
    expect(cli.calls.filter((call) => call.includes("resume"))).toHaveLength(0);
    writeJobs(home, [job]);
    const active = await bots.updateRoutine(
      bot.id,
      job.id,
      { active: true },
      false,
      snapshot!.revision,
    );
    expect(active.active).toBe(true);
  });

  it("creates, pauses, edits, deletes routines, and passes values safely past --", async () => {
    const { bots, cli, items, bc } = botsWith();
    const bot = await madeBot(bots);
    await bots.ready(bots.get(B.DR_EGGBOT)!.threadId);
    const r = await addR(bots, bot.id, "Veille du matin", "0 8 * * 1-5", "Fais la veille.");
    has(r, { name: "Veille du matin", when: "Les jours ouvrés à 08:00", active: true });
    has(items.get(bot.threadId)?.at(-1), { kind: "routine", name: "Veille du matin" });
    eq(bc.at(-1), { type: "botRoutinesChanged", botId: bot.id });
    const updR = (id: string, p: Parameters<B.Bots["updateRoutine"]>[2], ann?: boolean) =>
      bots.updateRoutine(bot.id, id, p, ann);
    is((await updR(r.id, { active: false }, false)).active, false);
    const u1 = await updR(r.id, { schedule: "0 9 * * *", active: true });
    has(u1, { when: "Tous les jours à 09:00", active: true });
    const u2 = await updR(r.id, { schedule: "every 2h" });
    has(u2, { when: "Toutes les 2 heures", schedule: "every 120m" });
    await bots.deleteRoutine(bot.id, r.id);
    eq(await bots.routines(bot.id), []);
    await fails(updR(r.id, { active: true }), /n'existe plus/);
    const outside = ["-h", "--deliver=discord", "--script=/tmp/x.py", "--no-agent", "--all"];
    cli.calls.length = 0;
    const tricky = await addR(bots, bot.id, "-h", "0 7 * * *", "--deliver=discord");
    has(tricky, { name: "-h", instruction: "--deliver=discord" });
    const patch = { name: "--no-agent", instruction: "--script=/tmp/x.py" };
    has(await updR(tricky.id, patch), patch);
    await updR(tricky.id, { active: false });
    await bots.runRoutine(bot.id, "-h");
    await bots.deleteRoutine(bot.id, "--all");
    const cron = cli.calls.filter((c) => c.includes("cron"));
    expect(cron).toHaveLength(5);
    for (const call of cron) {
      const end = call.indexOf("--");
      const before = end >= 0 ? call.slice(0, end) : call;
      for (const text of outside) expect(before, call.join(" ")).not.toContain(text);
    }
  });

  it("polls routine runs once, handles CRLF/errors/silence, ignores old runs, keeps concurrent bots", async () => {
    const c1 = botsWith();
    const [main] = c1.bots.ensure();
    putRun(c1.cli.homeOf("default"), "ancien", "01_08-00", runDoc("Vieux résumé."), -60_000);
    const bot = await madeBot(c1.bots);
    const r1 = await addR(c1.bots, bot.id, "Rangement", "0 22 * * *", "Range.", false);
    const h1 = c1.cli.homeOf(bot.profile);
    putRun(h1, r1.id, "30_22-00", runDoc("J'ai rangé 12 fichiers."), 2_000);
    putRun(h1, r1.id, "30_23-00", runDoc("[SILENT]"), 3_000);
    await c1.bots.pollRoutines();
    const seen1 = c1.cfg.get("botRoutinesSeen") as Record<string, number>;
    expect(seen1[bot.id]).toBeGreaterThan(0);
    const r1Item = { text: "J'ai rangé 12 fichiers.", routine: { id: r1.id, name: "Rangement" } };
    has(agentItems(c1.items, bot.threadId), [r1Item]);
    eq(c1.news, [{ threadId: bot.threadId, summary: "J'ai rangé 12 fichiers." }]);
    eq(agentItems(c1.items, main!.threadId), []);
    await c1.bots.pollRoutines();
    expect(agentItems(c1.items, bot.threadId)).toHaveLength(1);

    const c2 = botsWith();
    const b2 = await madeBot(c2.bots);
    const r2 = await addR(c2.bots, b2.id, "Veille", "every 30m", "Fais la veille.", false);
    const h2 = c2.cli.homeOf(b2.profile);
    const tr = "Traceback (most recent call last):\nTimeoutError: délai dépassé\n";
    putRun(h2, r2.id, "30_08-00", win(hd("Fais la veille.", "Trois nouveautés ce matin.")), 2_000);
    putRun(h2, r2.id, "30_08-30", win(hd("Fais la veille.", "[SILENT] Rien de neuf.")), 3_000);
    putRun(h2, r2.id, "30_09-00", win(errorDoc("Fais la veille.", tr)), 4_000);
    await c2.bots.pollRoutines();
    const a2 = agentItems(c2.items, b2.threadId);
    has(a2[0], { text: "Trois nouveautés ce matin.", routine: { id: r2.id, name: "Veille" } });
    has(a2[1], { text: "TimeoutError: délai dépassé", routine: { id: r2.id, failed: true } });
    const n2 = c2.news.map((n) => n.summary);
    eq(n2, ["Trois nouveautés ce matin.", "Veille : échec"]);
    const sums = B.readRuns(h2, r2.id).map((r) => r.summary);
    const w2 = [
      "Échec : TimeoutError: délai dépassé",
      "Rien d'important",
      "Trois nouveautés ce matin.",
    ];
    eq(sums, w2);

    const c3 = botsWith();
    const first = await madeBot(c3.bots, "Atlas");
    const reading = c3.bots.pollRoutines();
    const late = await madeBot(c3.bots, "Nova");
    await reading;
    const seen = c3.cfg.get("botRoutinesSeen") as Record<string, number>;
    expect(seen[first.id]).toBeGreaterThan(0);
    expect(seen[late.id]).toBeGreaterThan(0);
    const r3 = await addR(c3.bots, late.id, "Veille", "every 30m", "Fais la veille.", false);
    putRun(c3.cli.homeOf(late.profile), r3.id, "30_14-00", runDoc("Rien de neuf."));
    await c3.bots.pollRoutines();
    expect(agentItems(c3.items, late.threadId)).toHaveLength(1);
  });
});

describe("bots talking to each other", () => {
  const sendBot = (bots: B.Bots, from: string, bot: string, message: string) =>
    bots.tool(from, "send_to_bot", { bot, message });
  const bm0 = { kind: "user", from: "bot" } as const;
  const botMsg = (id: string, text: string, fromBot: string, at: number, m?: string) =>
    ({ ...bm0, id, text, fromBot, at, ...(m ? { mission: m } : {}) }) as P.Item;
  type Env = ReturnType<typeof botsWith>;
  type Reply = { id: string; text: string; at: number };
  const pushTurn = (env: Env, tid: string, user: P.Item, reply?: Reply) => {
    env.items.get(tid)!.push(user);
    if (reply) {
      env.items.get(tid)!.push({ kind: "agent", ...reply } as P.Item);
      env.replies.set(tid, reply.text);
    }
    env.bots.turnEnded(tid, false);
  };
  const itemOf = (items: Map<string, P.Item[]>, tid: string, id: string) =>
    items.get(tid)?.find((i) => i.id === id);

  it("gives each bot the tools its accesses allow, and refuses non-bot threads", async () => {
    const { bots } = botsWith();
    const [h, egg] = bots.ensure();
    const bot = await madeBot(bots);
    const plain = await madeBot(bots, "Pixel", { accesses: ["files"] });
    const modes = [h!.threadId, egg!.threadId, bot.threadId, plain.threadId, "autre"].map((t) =>
      bots.bridgeMode(t),
    );
    eq(modes, ["bot-main", "bot-main", "bot-moon", "bot", undefined]);
    const names = (m: "bot" | "bot-moon" | "bot-main") =>
      CT.toolsForBridgeMode(m).map((t) => t.name);
    eq(names("bot"), "list_routines,create_routine,update_routine,delete_routine,react".split(","));
    eq(names("bot-moon"), expect.arrayContaining(["list_bots", "send_to_bot", "publish_artifact"]));
    is(names("bot-moon").includes("create_bot"), false);
    is(names("bot-moon").includes("update_bot"), false);
    is(names("bot-moon").includes("write_bot_skill"), false);
    is(names("bot-moon").includes("audit_bot_routines"), false);
    is(names("bot-moon").includes("read_bot_transcripts"), false);
    eq(
      names("bot-main"),
      expect.arrayContaining([
        "create_bot",
        "update_bot",
        "write_bot_skill",
        "audit_bot_routines",
        "read_bot_transcripts",
      ]),
    );
    for (const rName of ["list_routines", "create_routine", "update_routine", "delete_routine"]) {
      const mainR = CT.toolsForBridgeMode("bot-main").find((t) => t.name === rName)!;
      const moonR = CT.toolsForBridgeMode("bot-moon").find((t) => t.name === rName)!;
      const plainR = CT.toolsForBridgeMode("bot").find((t) => t.name === rName)!;
      expect(mainR.inputSchema.properties).toHaveProperty("bot");
      expect(moonR.inputSchema.properties).not.toHaveProperty("bot");
      expect(plainR.inputSchema.properties).not.toHaveProperty("bot");
    }
    is(CT.BOT_TOOL_NAMES.has("publish_artifact"), false);
    const createTool = CT.toolsForBridgeMode("bot-main").find((t) => t.name === "create_bot")!;
    expect(createTool.description).toMatch(/Clarifie rapidement/);
    const accessesField = createTool.inputSchema.properties.accesses!;
    expect((accessesField.items as { enum?: readonly string[] } | undefined)?.enum).toContain(
      "moonagentic",
    );
    expect(createTool.inputSchema.properties).toHaveProperty("suggestion");
    expect(createTool.inputSchema.properties).toHaveProperty("skills");
    expect(bots.context(h!.threadId)).toContain("create_bot");
    expect(bots.context(h!.threadId)).toContain("update_bot");
    expect(bots.context(egg!.threadId)).toContain("create_bot");
    expect(bots.context(egg!.threadId)).toContain("update_bot");
    expect(bots.context(egg!.threadId)).toContain("write_bot_skill");
    expect(bots.context(egg!.threadId)).toContain("audit_bot_routines");
    expect(bots.context(bot.threadId)).toContain("Tu es Nova");
    expect(Egg.DR_EGGBOT_PERSONALITY.length).toBeLessThan(P.BOT_PERSONALITY_MAX);
    for (const r of Egg.DR_EGGBOT_ROUTINES) {
      expect(r.instruction).toContain("${HERMES_HOME:-~/.hermes}");
    }
    eq(bots.launchArgs(bot.threadId, ["acp"]), ["-p", "nova", "acp"]);
    eq(bots.launchArgs(egg!.threadId, ["acp"]), ["-p", "dr-eggbot", "acp"]);
    eq(bots.launchArgs(h!.threadId, ["acp"]), ["acp"]);
    await fails(bots.tool("autre", "list_bots", {}), /ceux des bots/);
  });

  it("lets a bot react to the user's last message with an emoji, as on Discord", async () => {
    const { bots, items } = botsWith();
    const nova = await madeBot(bots);
    const react = (emoji: string) => bots.tool(nova.threadId, "react", { emoji });
    await fails(react("❤️"), /rien écrit/);
    const u1 = { id: "u1", kind: "user", text: "Parfait, continue comme ça", at: 1 } as P.Item;
    const a1 = { id: "a1", kind: "agent", text: "Merci !", at: 3 } as P.Item;
    items.get(nova.threadId)!.push(u1, botMsg("u2", "Mission", B.MAIN_BOT, 2), a1);
    eq(await react("❤️"), { reacted: "❤️" });
    has(itemOf(items, nova.threadId, "u1"), { reaction: "❤️" });
    expect(itemOf(items, nova.threadId, "u2")).not.toHaveProperty("reaction");
    await react("👍🏽");
    has(itemOf(items, nova.threadId, "u1"), { reaction: "👍🏽" });
    await fails(react("super"), /Un seul emoji/);
    await react("");
    expect(itemOf(items, nova.threadId, "u1")).not.toHaveProperty("reaction");
  });

  it("delegates missions, returns answers once without ping-pong, enforces hop cap, creates bots", async () => {
    const env = botsWith();
    const { bots, items, sent, cli } = env;
    const hId = bots.ensure()[0]!.threadId;
    const nova = await madeBot(bots);
    const listed = (await bots.tool(hId, "list_bots", {})) as {
      bots: { name: string; job: string }[];
    };
    eq(listed.bots, [
      expect.objectContaining({ name: "Dr EggBot" }),
      expect.objectContaining({ name: "Nova", job: "Fait la veille." }),
    ]);
    await fails(sendBot(bots, hId, "inconnu", "x"), /list_bots/);
    const m = "Surveille la sortie de GPT-7. Rends-moi trois liens.";
    has(await sendBot(bots, hId, "nova", m), { sent: true, bot: "Nova" });
    const mission = "Surveille la sortie de GPT-7.";
    has(items.get(hId)?.at(-1), { kind: "delegated", botId: nova.id, mission, state: "running" });
    has(sent.at(-1), { threadId: nova.threadId, fromBot: B.MAIN_BOT });
    expect(sent.at(-1)!.context).toContain("vient de Hermes");

    const u1 = botMsg("u1", "Surveille…", B.MAIN_BOT, 1, sent.at(-1)!.mission);
    pushTurn(env, nova.threadId, u1, { id: "a1", text: "Trois liens.", at: 2 });
    has(itemOf(items, nova.threadId, "a1"), { sentTo: B.MAIN_BOT });
    has(items.get(hId)?.at(-1), { kind: "delegated", state: "done" });
    has(sent.at(-1), { threadId: hId, text: "Trois liens.", fromBot: nova.id });
    expect(sent.at(-1)!.context).toContain("la réponse de Nova");
    is(bots.get(nova.id)?.sent, true);

    const beforeBounce = sent.length;
    const u2 = botMsg("u2", "Trois liens.", nova.id, 3);
    pushTurn(env, hId, u2, { id: "a2", text: "Merci Nova, je transmets.", at: 4 });
    is(sent.length, beforeBounce);
    expect(itemOf(items, hId, "a2")).not.toHaveProperty("sentTo");
    pushTurn(env, nova.threadId, { id: "u3", kind: "user", text: "Merci", at: 5 } as P.Item);
    is(bots.get(nova.id)?.sent, undefined);

    for (let i = 0; i < B.MAX_BOT_HOPS; i++) {
      await sendBot(bots, hId, "Nova", `Mission ${i}`);
      (bots as unknown as { hops: Map<string, number> }).hops.set(hId, i + 1);
    }
    await fails(sendBot(bots, hId, "Nova", "Encore"), /allers-retours/);
    bots.userSpoke(hId);
    has(await sendBot(bots, hId, "Nova", "Encore"), { sent: true });

    await fails(
      bots.tool(nova.threadId, "create_bot", { name: "X", job: "y" }),
      /Seuls Hermes et Dr EggBot/,
    );
    const job = "ranger mes téléchargements chaque soir.";
    const rule = "Ne rien supprimer sans me demander";
    const r0 = {
      name: "Rangement du soir",
      schedule: "0 22 * * *",
      instruction: "Range les téléchargements.",
    };
    const accesses = ["files", "terminal", "nimporte"];
    const base = { name: "Rangeur", job, rule, accesses, shape: "fleur", color: "menthe" };
    const out = (await bots.tool(hId, "create_bot", { ...base, routine: r0 })) as {
      id: string;
      created: string;
    };
    is(out.created, "Rangeur");
    const made = bots.get(out.id)!;
    const wantPers = `Ranger mes téléchargements chaque soir. Sa règle : ${rule}.`;
    has(made, { shape: "fleur", color: "menthe", personality: wantPers });
    const wantAcc = ["files", "terminal", "moonagentic"];
    has(made, { suggestion: "Ranger mes téléchargements chaque soir", accesses: wantAcc });
    has(items.get(hId)?.at(-1), { kind: "botMade", botId: out.id });
    await bots.ready(made.threadId);
    const jobsOf = () => B.readJobs(cli.homeOf(made.profile)).map((j) => j.name);
    await expect.poll(jobsOf).toEqual(["Rangement du soir"]);
  });

  it("lets Dr EggBot design bots with full persona/routines, audit routines & transcripts safely, and keep user skill edits", async () => {
    const { bots, cli, items } = botsWith();
    const [, egg] = bots.ensure();
    await bots.ready(egg!.threadId);
    const nova = await madeBot(bots);

    // Dr EggBot creates a bot directly with a full tight persona and multiple routines.
    const persona =
      "Éclaireur de mentions. Voix sèche et courte. Anti-rôle : ne publie jamais. Répond [SILENT] si rien.";
    const out = (await bots.tool(egg!.threadId, "create_bot", {
      name: "Éclaireur",
      job: "repérer les mentions utiles",
      personality: persona,
      accesses: ["web"],
      shape: "soleil",
      color: "ambre",
      routines: [
        { name: "Scan matin", schedule: "0 9 * * 1-5", instruction: "Scanne les mentions." },
        { name: "Scan soir", schedule: "0 18 * * 1-5", instruction: "Scanne les mentions." },
      ],
    })) as { id: string; created: string; profile: string };
    is(out.created, "Éclaireur");
    const scout = bots.get(out.id)!;
    has(scout, { personality: persona, shape: "soleil", color: "ambre" });
    has(items.get(egg!.threadId)?.at(-1), { kind: "botMade", botId: scout.id });
    await bots.ready(scout.threadId);
    await expect
      .poll(() => B.readJobs(cli.homeOf(scout.profile)).map((j) => j.name))
      .toEqual(["Scan matin", "Scan soir"]);

    // Regular bots cannot call fleet audit tools.
    await fails(bots.tool(nova.threadId, "audit_bot_routines", {}), /Seuls Hermes et Dr EggBot/);
    await fails(bots.tool(nova.threadId, "read_bot_transcripts", {}), /Seuls Hermes et Dr EggBot/);

    // Dr EggBot audits all fleet routines, or a single filtered bot.
    const audit = (await bots.tool(egg!.threadId, "audit_bot_routines", {})) as {
      bots: { name: string; personalityChars: number; routines: { name: string }[] }[];
    };
    const eggAudit = audit.bots.find((b) => b.name === "Dr EggBot")!;
    eq(
      eggAudit.routines.map((r) => r.name),
      ["transcript-healthcheck", "routine-healthcheck"],
    );
    expect(eggAudit.personalityChars).toBeGreaterThan(200);
    const scoutAudit = (await bots.tool(egg!.threadId, "audit_bot_routines", {
      bot: "Éclaireur",
    })) as { bots: { name: string; routines: { name: string }[] }[] };
    eq(scoutAudit.bots.length, 1);
    eq(
      scoutAudit.bots[0]!.routines.map((r) => r.name),
      ["Scan matin", "Scan soir"],
    );

    // Dr EggBot scans recent transcripts with secret redaction, excluding itself by default.
    const now = Date.now();
    items.get(nova.threadId)!.push(
      { id: "old", kind: "user", text: "Trop vieux", at: now - 100 * 3_600_000 } as P.Item,
      {
        id: "u-sec",
        kind: "user",
        text: "Mon token est sk-ant-secret123456789012345678901234567890 et fais plus court",
        at: now - 1_000,
      } as P.Item,
      { id: "a-sec", kind: "agent", text: "Compris, je fais bref.", at: now - 500 } as P.Item,
    );
    items.get(egg!.threadId)!.push({
      id: "egg-self",
      kind: "user",
      text: "Message interne",
      at: now - 500,
    } as P.Item);
    const transcripts = (await bots.tool(egg!.threadId, "read_bot_transcripts", {
      since_hours: 24,
    })) as { bots: { name: string; messages: { who: string; text: string }[] }[] };
    eq(
      transcripts.bots.map((b) => b.name),
      ["Nova"],
    );
    eq(transcripts.bots[0]!.messages.length, 2);
    expect(transcripts.bots[0]!.messages[0]!.text).not.toContain("sk-ant-secret");
    expect(transcripts.bots[0]!.messages[0]!.text).toContain("fais plus court");

    // Removing moonagentic access drops Dr EggBot's bridgeMode to "bot".
    await bots.update({
      botId: egg!.id,
      accesses: egg!.accesses.filter((a) => a !== "moonagentic"),
    });
    is(bots.bridgeMode(egg!.threadId), "bot");

    // Sharing Dr EggBot preserves full live personality and builder flag.
    const shared = await bots.share(egg!.id);
    has(shared, { builder: true, personality: egg!.personality });

    // Re-running setup on a builder profile preserves user edits to skills and does not duplicate routines.
    const skillPath = path.join(cli.homeOf("dr-eggbot"), "skills", "design-moon-bot", "SKILL.md");
    fs.writeFileSync(skillPath, "# Mon playbook custom\n");
    // Simulate a failed setup state on Dr EggBot and retry it.
    (bots as unknown as { change: (id: string, fn: (b: P.Bot) => P.Bot) => P.Bot }).change(
      egg!.id,
      (b) => ({ ...b, setup: { state: "failed", error: "test" } }),
    );
    await bots.retry(egg!.id);
    is(fs.readFileSync(skillPath, "utf8"), "# Mon playbook custom\n");
    eq(
      B.readJobs(cli.homeOf("dr-eggbot")).map((j) => j.name),
      ["transcript-healthcheck", "routine-healthcheck"],
    );
  });

  it("audits a bot asked for a moment ago once it is made, as Dr EggBot's playbook does", async () => {
    type Audit = {
      bots: {
        name: string;
        setup?: { state: string };
        note?: string;
        routines: { name: string }[];
      }[];
    };
    const wanted = (name: string) => ({
      name,
      job: "surveiller les sorties",
      routines: [
        { name: "Tour du matin", schedule: "0 9 * * 1-5", instruction: "Regarde les sorties." },
      ],
    });
    const { bots } = botsWith();
    const [, egg] = bots.ensure();
    await bots.ready(egg!.threadId);
    // Checked in the same breath as it is asked for: its profile and its routine are on their way.
    await bots.tool(egg!.threadId, "create_bot", wanted("Veilleur"));
    const audit = (await bots.tool(egg!.threadId, "audit_bot_routines", {
      bot: "Veilleur",
    })) as Audit;
    is(audit.bots[0]!.setup, undefined);
    eq(
      audit.bots[0]!.routines.map((r) => r.name),
      ["Tour du matin"],
    );
    // The whole fleet at once waits for it too.
    await bots.tool(egg!.threadId, "create_bot", wanted("Vigie"));
    const fleet = (await bots.tool(egg!.threadId, "audit_bot_routines", {})) as Audit;
    eq(
      fleet.bots.find((b) => b.name === "Vigie")!.routines.map((r) => r.name),
      ["Tour du matin"],
    );

    // A Hermes that takes its time: said as it is, not as a bot without a routine.
    const slow = botsWith({ makingWaitMs: 20 });
    const [, egg2] = slow.bots.ensure();
    await slow.bots.ready(egg2!.threadId);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const run = slow.cli.run;
    slow.cli.run = async (args) => {
      if (args[0] === "profile" && args[1] === "create") await held;
      return run(args);
    };
    const made = (await slow.bots.tool(egg2!.threadId, "create_bot", wanted("Lent"))) as {
      id: string;
    };
    const early = (await slow.bots.tool(egg2!.threadId, "audit_bot_routines", {
      bot: "Lent",
    })) as Audit;
    has(early.bots[0], { setup: { state: "making" }, routines: [] });
    expect(early.bots[0]!.note).toContain("en cours de création");
    release();
    await slow.bots.ready(slow.bots.get(made.id)!.threadId);
    const later = (await slow.bots.tool(egg2!.threadId, "audit_bot_routines", {
      bot: "Lent",
    })) as Audit;
    is(later.bots[0]!.note, undefined);
    eq(
      later.bots[0]!.routines.map((r) => r.name),
      ["Tour du matin"],
    );
  });

  it("equips Dr EggBot with update_bot, write_bot_skill, fleet routine targeting, initial skills and retry-safe pendingSetup", async () => {
    const { bots, cli, items, cfg, bc, restarted } = botsWith();
    const [, egg] = bots.ensure();
    await bots.ready(egg!.threadId);
    const nova = await madeBot(bots);

    // 1. create_bot with initial skills (auto-wrapped YAML + pre-formatted YAML), custom suggestion & routines.
    await fails(
      bots.tool(egg!.threadId, "create_bot", {
        name: "BadSkill",
        job: "tester",
        skills: [{ name: "../evil", content: "# Non" }],
      }),
      /Nom de skill invalide/,
    );
    const created = (await bots.tool(egg!.threadId, "create_bot", {
      name: "Vigie",
      job: "surveiller les alertes RSS",
      suggestion: "Ajoute un flux RSS à surveiller : ",
      accesses: ["web", "browser", "moonagentic"],
      routines: [
        {
          name: "Check flux",
          schedule: "0 9 * * *",
          instruction: "Lis les flux. Réponds [SILENT] si rien de neuf.",
        },
      ],
      skills: [
        {
          name: "Format-Alerte",
          description: "Formate : titre + « lien » court",
          content: "# Format\nUne ligne par alerte.",
        },
        {
          name: "frontmatter-ok",
          content: "---\nname: frontmatter-ok\ndescription: Custom\n---\n\n# Déjà prêt\n",
        },
      ],
    })) as { id: string; created: string; profile: string };
    const vigie = bots.get(created.id)!;
    has(vigie, { suggestion: "Ajoute un flux RSS à surveiller :" });
    await bots.ready(vigie.threadId);
    const vigieHome = cli.homeOf(vigie.profile);
    eq(B.readProfileSkills(vigieHome), ["format-alerte", "frontmatter-ok"]);
    const wrapped = fs.readFileSync(
      path.join(vigieHome, "skills", "format-alerte", "SKILL.md"),
      "utf8",
    );
    expect(wrapped).toContain("name: format-alerte");
    expect(wrapped).toContain('description: "Formate : titre + « lien » court"');
    expect(wrapped).toContain("# Format\nUne ligne par alerte.");
    const keptFrontmatter = fs.readFileSync(
      path.join(vigieHome, "skills", "frontmatter-ok", "SKILL.md"),
      "utf8",
    );
    expect(keptFrontmatter).toBe(
      "---\nname: frontmatter-ok\ndescription: Custom\n---\n\n# Déjà prêt\n",
    );
    eq(
      B.readJobs(vigieHome).map((j) => j.name),
      ["Check flux"],
    );
    // Pending setup is cleared after success.
    expect((cfg.get("botPendingSetup") as Record<string, unknown> | undefined)?.[vigie.id]).toBe(
      undefined,
    );

    // 2. Pending routines + skills survive a failed profile setup and install cleanly on retry().
    cli.fail.on = "profile create";
    const retried = (await bots.tool(egg!.threadId, "create_bot", {
      name: "Phénix",
      job: "vérifier les sauvegardes",
      routines: [
        {
          name: "Vérif nuit",
          schedule: "0 3 * * *",
          instruction: "Vérifie la sauvegarde. [SILENT] si OK.",
        },
      ],
      skills: [{ name: "check-backup", content: "# Recette backup" }],
    })) as { id: string };
    await fails(bots.ready(bots.get(retried.id)!.threadId), /raté/);
    has(bots.get(retried.id)?.setup, { state: "failed" });
    expect((cfg.get("botPendingSetup") as Record<string, unknown>)[retried.id]).toBeTruthy();
    cli.fail.on = undefined;
    await bots.retry(retried.id);
    const phoenix = bots.get(retried.id)!;
    is(phoenix.setup, undefined);
    eq(B.readProfileSkills(cli.homeOf(phoenix.profile)), ["check-backup"]);
    eq(
      B.readJobs(cli.homeOf(phoenix.profile)).map((j) => j.name),
      ["Vérif nuit"],
    );
    expect((cfg.get("botPendingSetup") as Record<string, unknown>)[phoenix.id]).toBeUndefined();

    // Deleting a failed bot also removes its pending setup entry.
    cli.fail.on = "profile create";
    const doomed = (await bots.tool(egg!.threadId, "create_bot", {
      name: "Éphémère",
      job: "tester",
      skills: [{ name: "temp-skill", content: "# Temp" }],
    })) as { id: string };
    await fails(bots.ready(bots.get(doomed.id)!.threadId), /raté/);
    cli.fail.on = undefined;
    expect((cfg.get("botPendingSetup") as Record<string, unknown>)[doomed.id]).toBeTruthy();
    await bots.remove(doomed.id);
    expect((cfg.get("botPendingSetup") as Record<string, unknown>)[doomed.id]).toBeUndefined();

    // 3. update_bot: updates persona, trims accesses (acp+cron + restart), guards Hermes & errors.
    restarted.length = 0;
    cli.calls.length = 0;
    const updOut = (await bots.tool(egg!.threadId, "update_bot", {
      bot: "Vigie",
      personality: "Surveille les flux RSS critiques. Ne publie jamais. Répond [SILENT] si rien.",
      accesses: ["web", "moonagentic"],
      suggestion: "Liste les alertes critiques",
      color: "menthe",
    })) as { updated: string; accesses: string[]; personalityChars: number };
    has(updOut, { updated: "Vigie", accesses: ["web", "moonagentic"] });
    const afterVigie = bots.get(vigie.id)!;
    has(afterVigie, {
      color: "menthe",
      accesses: ["web", "moonagentic"],
      suggestion: "Liste les alertes critiques",
    });
    expect(cli.soul(vigie.profile)).toContain("Surveille les flux RSS critiques.");
    eq(restarted, [vigie.threadId]);
    const toolsets = `[${B.toolsetsFor(["web", "moonagentic"]).join(",")}]`;
    expect(cli.said()).toContain(
      `-p ${vigie.profile} config set platform_toolsets.acp ${toolsets}`,
    );
    expect(cli.said()).toContain(
      `-p ${vigie.profile} config set platform_toolsets.cron ${toolsets}`,
    );
    await fails(
      bots.tool(egg!.threadId, "update_bot", { bot: "Hermes", personality: "x" }),
      /propres réglages/,
    );
    await fails(bots.tool(egg!.threadId, "update_bot", { bot: "Vigie" }), /au moins un champ/);
    await fails(
      bots.tool(egg!.threadId, "update_bot", { bot: "Vigie", accesses: ["file"] }),
      /Accès inconnu/,
    );
    await fails(
      bots.tool(egg!.threadId, "update_bot", { bot: "Dr EggBot", accesses: ["files", "web"] }),
      /moonagentic/,
    );
    await fails(
      bots.tool(nova.threadId, "update_bot", { bot: "Vigie", color: "bleu" }),
      /Seuls Hermes et Dr EggBot/,
    );

    // 4. write_bot_skill: installs & updates skills on target bot or self, rejects invalid slugs & regular bots.
    const w1 = (await bots.tool(egg!.threadId, "write_bot_skill", {
      bot: "Vigie",
      name: "Triage-RSS",
      description: "Priorise les alertes",
      content: "---\n# Pas du frontmatter\nPriorise P0 d'abord.",
    })) as { bot: string; skill: string; updated: boolean };
    has(w1, { bot: "Vigie", skill: "triage-rss", updated: false });
    const w2 = (await bots.tool(egg!.threadId, "write_bot_skill", {
      bot: "Vigie",
      name: "triage-rss",
      content: "# Version 2\nP0 puis P1.",
    })) as { updated: boolean };
    is(w2.updated, true);
    expect(
      fs.readFileSync(path.join(vigieHome, "skills", "triage-rss", "SKILL.md"), "utf8"),
    ).toContain("Version 2");
    const selfSkill = (await bots.tool(egg!.threadId, "write_bot_skill", {
      name: "egg-note",
      content: "# Mémo EggBot",
    })) as { bot: string; skill: string; updated: boolean };
    has(selfSkill, { bot: "Dr EggBot", skill: "egg-note", updated: false });
    await fails(
      bots.tool(egg!.threadId, "write_bot_skill", {
        bot: "Vigie",
        name: "../escape",
        content: "# Non",
      }),
      /minuscules avec tirets/,
    );
    await fails(
      bots.tool(nova.threadId, "write_bot_skill", { name: "x", content: "# Non" }),
      /Seuls Hermes et Dr EggBot/,
    );

    // 5. Fleet-wide routine targeting (`bot` parameter on list/create/update/delete_routine).
    const listed = (await bots.tool(egg!.threadId, "list_routines", { bot: "Vigie" })) as {
      bot: string;
      routines: { id: string; name: string }[];
    };
    is(listed.bot, "Vigie");
    eq(
      listed.routines.map((r) => r.name),
      ["Check flux"],
    );
    const added = (await bots.tool(egg!.threadId, "create_routine", {
      bot: "Vigie",
      name: "Bilan hebdo",
      schedule: "0 10 * * 1",
      instruction: "Résume la semaine. Réponds [SILENT] si rien.",
    })) as { bot: string; id: string; created: string };
    has(added, { bot: "Vigie", created: "Bilan hebdo" });
    has(items.get(vigie.threadId)?.at(-1), { kind: "routine", name: "Bilan hebdo" });
    eq(bc.at(-1), { type: "botRoutinesChanged", botId: vigie.id });
    const paused = (await bots.tool(egg!.threadId, "update_routine", {
      bot: "Vigie",
      id: added.id,
      schedule: "0 11 * * 1",
      active: false,
    })) as { bot: string; active: boolean; when: string };
    has(paused, { bot: "Vigie", active: false, when: "Chaque lundi à 11:00" });
    const deleted = (await bots.tool(egg!.threadId, "delete_routine", {
      bot: "Vigie",
      id: added.id,
    })) as { bot: string; deleted: boolean };
    has(deleted, { bot: "Vigie", deleted: true });
    eq(
      B.readJobs(vigieHome).map((j) => j.name),
      ["Check flux"],
    );
    // Regular bots cannot target another bot's routines.
    await fails(
      bots.tool(nova.threadId, "list_routines", { bot: "Vigie" }),
      /Seuls Hermes et Dr EggBot/,
    );
    await fails(
      bots.tool(nova.threadId, "create_routine", {
        bot: "Vigie",
        name: "Pirate",
        schedule: "0 9 * * *",
        instruction: "x",
      }),
      /Seuls Hermes et Dr EggBot/,
    );
    await fails(
      bots.tool(nova.threadId, "delete_routine", { bot: "Vigie", id: listed.routines[0]!.id }),
      /Seuls Hermes et Dr EggBot/,
    );
  });

  it("enriches audit_bot_routines with skills, silence flags & run stats, and types/prioritizes read_bot_transcripts by recency", async () => {
    const { bots, cli, items } = botsWith();
    const [, egg] = bots.ensure();
    await bots.ready(egg!.threadId);
    const vigie = await madeBot(bots, "Vigie");
    const vigieHome = cli.homeOf(vigie.profile);
    B.writeProfileSkill(vigieHome, { name: "rss-tri", content: "# Tri RSS" });
    const rSilent = await bots.createRoutine(
      vigie.id,
      {
        name: "Scan silencieux",
        schedule: "0 9 * * *",
        instruction: "Vérifie les flux. Réponds [SILENT] si rien.",
      },
      false,
    );
    const rChatty = await bots.createRoutine(
      vigie.id,
      { name: "Scan bavard", schedule: "every 15m", instruction: "Dis bonjour." },
      false,
    );
    putRun(vigieHome, rSilent.id, "29_09-00", errorDoc("Vérifie.", "TimeoutError: slow"), -4_000);
    putRun(vigieHome, rSilent.id, "30_09-00", hd("Vérifie.", "[SILENT]"), -1_000);
    putRun(vigieHome, rChatty.id, "30_09-15", hd("Dis bonjour.", "Bonjour, rien de neuf."), -500);

    const audit = (await bots.tool(egg!.threadId, "audit_bot_routines", { bot: "Vigie" })) as {
      bots: {
        name: string;
        skills: string[];
        routines: {
          name: string;
          hasSilentRule: boolean;
          recentRuns: number;
          recentFailures: number;
          lastRun?: { silent?: boolean; failed?: boolean; summary: string };
        }[];
      }[];
    };
    const row = audit.bots[0]!;
    eq(row.skills, ["rss-tri"]);
    const silentAudit = row.routines.find((r) => r.name === "Scan silencieux")!;
    has(silentAudit, {
      hasSilentRule: true,
      recentRuns: 2,
      recentFailures: 1,
      lastRun: { silent: true, summary: "Rien d'important" },
    });
    const chattyAudit = row.routines.find((r) => r.name === "Scan bavard")!;
    has(chattyAudit, { hasSilentRule: false, recentRuns: 1, recentFailures: 0 });
    is(chattyAudit.lastRun?.silent, undefined);
    expect(chattyAudit.lastRun?.summary).toContain("Bonjour");

    // Typed messages in read_bot_transcripts (user, other_bot, bot, routine).
    const now = Date.now();
    items.get(vigie.threadId)!.push(
      { id: "m1", kind: "user", text: "Sois plus court", at: now - 4_000 } as P.Item,
      botMsg("m2", "Fais un point", B.MAIN_BOT, now - 3_000),
      { id: "m3", kind: "agent", text: "Voici le point.", at: now - 2_000 } as P.Item,
      {
        id: "m4",
        kind: "agent",
        text: "TimeoutError",
        routine: { id: rSilent.id, name: "Scan silencieux", failed: true },
        at: now - 1_000,
      } as P.Item,
    );
    const typed = (await bots.tool(egg!.threadId, "read_bot_transcripts", {
      bot: "Vigie",
      since_hours: 24,
    })) as {
      bots: {
        name: string;
        messages: {
          who: string;
          fromBot?: string;
          routine?: string;
          failed?: boolean;
          text: string;
        }[];
      }[];
    };
    eq(
      typed.bots[0]!.messages.map((m) => ({
        who: m.who,
        ...(m.fromBot ? { fromBot: m.fromBot } : {}),
        ...(m.routine ? { routine: m.routine } : {}),
        ...(m.failed ? { failed: m.failed } : {}),
      })),
      [
        { who: "user" },
        { who: "other_bot", fromBot: "Hermes" },
        { who: "bot" },
        { who: "routine", routine: "Scan silencieux", failed: true },
      ],
    );

    // Recency sorting: 6 bots × 12 messages = 72 > 60 budget; newest active bot comes first and is never starved.
    const extras: P.Bot[] = [];
    for (let idx = 0; idx < 6; idx++) {
      const b = await madeBot(bots, `Bot${idx + 1}`);
      extras.push(b);
      const baseAt = now - (6 - idx) * 10_000;
      for (let j = 0; j < 12; j++) {
        items.get(b.threadId)!.push({
          id: `b${idx}-m${j}`,
          kind: "user",
          text: `Message ${idx}-${j}`,
          at: baseAt + j * 100,
        } as P.Item);
      }
    }
    const fleet = (await bots.tool(egg!.threadId, "read_bot_transcripts", {
      since_hours: 24,
      limit: 12,
    })) as { bots: { name: string; messages: unknown[] }[] };
    const total = fleet.bots.reduce((sum, b) => sum + b.messages.length, 0);
    expect(total).toBeLessThanOrEqual(60);
    is(fleet.bots[0]!.name, "Vigie");
    is(fleet.bots[1]!.name, "Bot6");
    expect(fleet.bots.map((b) => b.name)).not.toContain("Bot1");
  });

  it("preserves suggestion on BotTemplate when recreating Dr EggBot or sharing custom templates", async () => {
    const { bots } = botsWith();
    const [, egg] = bots.ensure();
    await bots.ready(egg!.threadId);
    is(egg!.suggestion, Egg.DR_EGGBOT_SUGGESTION);
    await bots.remove(egg!.id);
    const recreated = bots.create({ name: "Dr EggBot", template: B.DR_EGGBOT });
    has(recreated, { builder: true, suggestion: Egg.DR_EGGBOT_SUGGESTION });
    await bots.ready(recreated.threadId);
    const custom = bots.create({
      name: "Coach",
      personality: "Aide sur mes objectifs.",
      suggestion: "Fais le point sur ma semaine : ",
    });
    await bots.ready(custom.threadId);
    const tpl = await bots.share(custom.id);
    is(tpl.suggestion, "Fais le point sur ma semaine : ");
    const clone = bots.create({ name: "Coach 2", template: tpl.id });
    is(clone.suggestion, "Fais le point sur ma semaine : ");
    await bots.ready(clone.threadId);
  });

  it("recovers interrupted missions while keeping queued ones, closes only matching missions", async () => {
    const { host, bots, items, threads } = botsWith();
    const [hermes] = bots.ensure();
    const hId = hermes!.threadId;
    const [nova, veille] = [await madeBot(bots), await madeBot(bots, "Veille")];
    await sendBot(bots, hId, "Nova", "Range.");
    await sendBot(bots, hId, "Nova", "Trie.");
    await sendBot(bots, hId, "Veille", "Lis.");
    const q = [{ id: "q", text: "Trie.", from: "bot" as const, fromBot: hermes!.id, at: 2 }];
    threads.set(nova.threadId, { ...threads.get(nova.threadId)!, status: "error", queue: q });
    const cards = () =>
      items.get(hId)!.flatMap((i) => (i.kind === "delegated" ? [[i.mission, i.state]] : []));
    const rows = (s: string) => [
      ["Range.", s],
      ["Trie.", "running"],
      ["Lis.", s],
    ];
    eq(cards(), rows("running"));
    const again = new B.Bots(host, { pollMs: 0 });
    cleanup.first(() => again.close());
    again.recover();
    eq(cards(), rows("failed"));
    expect(veille.id).not.toBe(nova.id);

    const c2 = botsWith();
    const h2Id = c2.bots.ensure()[0]!.threadId;
    const n2 = await madeBot(c2.bots);
    await sendBot(c2.bots, h2Id, "Nova", "Fais la veille.");
    c2.items.get(h2Id)!.push(botMsg("u1", "Trois liens.", n2.id, 1));
    await sendBot(c2.bots, n2.threadId, "Hermes", "Relis ma note.");
    const given = c2.items.get(n2.threadId)!.findLast((i) => i.kind === "delegated")!;
    has(c2.sent.at(-1), { threadId: h2Id, mission: given.id });
    const before = c2.sent.length;
    c2.items.get(h2Id)!.push({ id: "a1", kind: "agent", text: "Merci.", at: 2 } as P.Item);
    c2.replies.set(h2Id, "Merci.");
    c2.bots.turnEnded(h2Id, false);
    has(itemOf(c2.items, n2.threadId, given.id), { state: "running" });
    is(c2.sent.length, before);
    const u2 = botMsg("u2", "Relis ma note.", n2.id, 3, given.id);
    pushTurn(c2, h2Id, u2, { id: "a2", text: "Relue : deux fautes.", at: 4 });
    has(itemOf(c2.items, n2.threadId, given.id), { state: "done" });
    has(c2.sent.at(-1), { threadId: n2.threadId, text: "Relue : deux fautes." });
  });
});

describe("what a bot keeps for the user", () => {
  it("serves its library and what it runs on", async () => {
    const { bots, root } = botsWith();
    const bot = await madeBot(bots);
    const folder = bots.folder(bot);
    is(folder, path.join(root, "MoonAgentic", "Bots", "nova"));
    fs.writeFileSync(path.join(folder, "rapport.md"), "# Rapport");
    const files = bots.files(bot.id).files.map((f) => f.path);
    eq(files, ["rapport.md"]);
    is(bots.file(bot.id, "rapport.md"), path.join(folder, "rapport.md"));
    expect(() => bots.file(bot.id, "../x")).toThrow();
    const home = path.join(root, "hermes", "profiles", "nova");
    const got = await bots.settings(bot.id);
    has(got, { host: os.hostname(), home, model: "openai-codex:gpt-6.2-sol" });
    is(bots.folder(bots.ensure()[0]!), path.join(root, "MoonAgentic", "Bots", "Hermes"));
  });
});

/** Real Hub + HTTP server with a fake `hermes` wrapper invoking the built-in demo agent. */
async function botsApp(options: { root?: string; disk?: boolean } = {}) {
  const root = options.root ?? tempDir();
  const bin = path.join(root, "bin");
  mk(bin);
  const demo = fileURLToPath(new URL("../src/demo-agent.ts", import.meta.url));
  const winWrap = `@chcp 65001 >nul\r\n@"${process.execPath}" "${demo}" %*\r\n`;
  const shWrap = `#!/bin/sh\nexec "${process.execPath}" "${demo}" "$@"\n`;
  if (process.platform === "win32") fs.writeFileSync(path.join(bin, "hermes.cmd"), winWrap);
  else {
    fs.writeFileSync(path.join(bin, "hermes"), shWrap);
    fs.chmodSync(path.join(bin, "hermes"), 0o755);
  }
  if (!process.env.PATH?.startsWith(`${bin}${path.delimiter}`)) {
    const prev = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${prev ?? ""}`;
    cleanup.first(() => void (process.env.PATH = prev));
  }
  const p = (k: string) => path.join(root, k);
  const cli = fakeHermes(p("hermes"));
  const store = new Store(options.disk ? p("state.sqlite") : ":memory:");
  const o0 = { worktreesDir: p("worktrees"), prWatchMs: 0, dataDir: p("data"), botsPollMs: 0 };
  const opts = { ...o0, hermesRunner: cli.run, homeDir: p("home") };
  const hub = new Hub(store, new Agents({ demo: true }), opts);
  const server = createHttpServer({ hub, token: "jeton" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  expect(hub.coordinatorUrl).toContain(String(port));
  const seen: P.ServerMessage[] = [];
  const client: Client = { send: (m) => void seen.push(m) };
  const leave = hub.connect(client);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    leave();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await hub.close();
    store.close();
  };
  cleanup.first(close);
  let req = 0;
  const act = (msg: P.ClientMessage) => hub.handle(client, msg);
  const send = (threadId: string, text: string) => act({ type: "thread.send", threadId, text });
  const th = (id: string) => store.getThread(id);
  const items = (id: string) => store.listItems(id);
  const said = (id: string) => {
    const texts = items(id).flatMap((i) => (i.kind === "agent" ? [i.text] : []));
    return texts.join("\n");
  };
  const mkNova = (requestId = `r${++req}`) =>
    act({ type: "bot.create", requestId, name: "Nova", shape: "etoile4", color: "bleu" });
  const openNova = async () => {
    await act({ type: "bots.open", requestId: `r${++req}` });
    const [hermes] = hub.bots.list();
    await mkNova();
    const nova = hub.bots.list().find((b) => b.name === "Nova")!;
    await hub.bots.ready(nova.threadId);
    return { hermes: hermes!, nova };
  };
  const url = `http://127.0.0.1:${port}`;
  return { root, cli, store, hub, seen, url, act, send, th, items, said, mkNova, openNova, close };
}

describe("bots in the app", () => {
  it("says, once the server started again, that a mission it stopped failed", async () => {
    const app = await botsApp({ disk: true });
    const { hermes, nova } = await app.openNova();
    const d0 = { id: "delegated:1", kind: "delegated", botId: nova.id, state: "running", at: 1 };
    app.store.putItem(hermes.threadId, { ...d0, mission: "Range mes dossiers" } as P.Item);
    await app.close();
    const again = await botsApp({ root: app.root, disk: true });
    const found = again.items(hermes.threadId).find((i) => i.id === "delegated:1");
    has(found, { state: "failed" });
  });

  it("opens Hermes's conversation, keeps bots out of threads, creates/updates/deletes a bot", async () => {
    const { hub, seen, act, th, mkNova } = await botsApp();
    is(hub.snapshot().bots, undefined);
    await act({ type: "bots.open", requestId: "r1" });
    const [h] = hub.bots.list();
    has(h, { id: B.MAIN_BOT, main: true });
    has(th(h!.threadId), { bot: B.MAIN_BOT, agentId: "hermes" });
    const names = hub.snapshot().bots?.map((b) => b.name);
    eq(names, ["Hermes", "Dr EggBot"]);
    await mkNova("r2");
    const nova = hub.bots.list().find((b) => b.name === "Nova")!;
    expect(seen).toContainEqual(expect.objectContaining({ type: "bots" }));
    await hub.bots.ready(nova.threadId);
    const u = { type: "bot.update" as const, requestId: "r-v", botId: nova.id };
    await act({ ...u, personality: "Fait la veille." });
    is(hub.bots.get(nova.id)?.personality, "Fait la veille.");
    await act({ type: "bot.delete", requestId: "r3", botId: nova.id });
    eq([hub.bots.get(nova.id), th(nova.threadId)], [undefined, undefined]);
  });

  it("tracks unread state for bot threads across replies, open, toggle and markRead", async () => {
    const { hub, act, send, th, openNova } = await botsApp();
    const { hermes, nova } = await openNova();
    const tid = nova.threadId;
    const unread = () => th(tid)?.unread;
    const setU = async (requestId: string, val: boolean) => {
      await act({ type: "bot.update", requestId, botId: nova.id, unread: val });
      is(Boolean(unread()), val);
    };
    const say = async (t: string) => {
      await send(tid, t);
      await hub.whenIdle(tid);
    };
    eq([th(hermes.threadId)?.unread ?? false, unread() ?? false], [false, false]);
    await act({ type: "bot.update", requestId: "rp", botId: nova.id, permission: "full" });
    await say("Dis bonjour");
    is(unread(), true);
    await act({ type: "project.markRead", projectId: th(tid)!.projectId });
    is(unread(), true);
    await act({ type: "thread.open", threadId: tid });
    expect(unread()).toBeFalsy();
    await say("Encore");
    expect(unread()).toBeFalsy();
    await act({ type: "thread.leave", threadId: tid });
    await setU("u1", true);
    await setU("u2", false);
    await setU("u3", true);
    await act({ type: "thread.open", threadId: tid });
    await setU("u4", true);
    await send(tid, "Je réponds");
    expect(unread()).toBeFalsy();
    await hub.whenIdle(tid);
    expect(unread()).toBeFalsy();
  }, 60_000);

  it("stops a bot at work to delete it, and tells the bot that waited on it", async () => {
    const { hub, cli, seen, act, send, th, items, openNova } = await botsApp();
    const { hermes, nova } = await openNova();
    const cmd = '/outil send_to_bot {"bot":"Nova","message":"Range mes dossiers."}';
    await send(hermes.threadId, cmd);
    const pending = () => items(nova.threadId).some((i) => i.kind === "permission" && !i.outcome);
    await poll(pending).toBe(true);
    expect(th(nova.threadId)?.status).not.toBe("idle");
    await act({ type: "bot.delete", requestId: "r3", botId: nova.id });
    expect(seen).toContainEqual({ type: "done", requestId: "r3" });
    eq([hub.bots.get(nova.id), th(nova.threadId)], [undefined, undefined]);
    is(cli.profiles.has("nova"), false);
    expect(cli.calls).toContainEqual(["profile", "delete", "nova", "--yes"]);
    const told = items(hermes.threadId);
    const del = told.find((i) => i.kind === "delegated");
    has(del, { botId: nova.id, state: "failed" });
    const lastU = told.findLast((i) => i.kind === "user");
    const errTxt = expect.stringContaining("Nova n'a pas pu finir");
    has(lastU, { from: "bot", fromBot: nova.id, text: errTxt });
  }, 60_000);

  it("lets Hermes make a bot and give it a mission whose answer comes back", async () => {
    const { hub, cli, act, send, th, items, said } = await botsApp();
    await act({ type: "bots.open", requestId: "r1" });
    const [hermes, egg] = hub.bots.list();
    const hId = hermes!.threadId;
    await hub.bots.ready(egg!.threadId);
    await send(hId, "/mcp-outils");
    await poll(() => said(hId)).toContain("create_bot");
    expect(said(hId)).toContain("send_to_bot");
    expect(said(hId)).toContain("update_bot");
    expect(said(hId)).toContain("write_bot_skill");
    await poll(() => th(hId)?.status).toBe("idle");
    const createCmd =
      '/outil create_bot {"name":"Nova","job":"faire la veille","rule":"ne rien publier","accesses":["web"]}';
    await send(hId, createCmd);
    const findNova = () => hub.bots.list().find((x) => x.name === "Nova");
    await poll(() => {
      const b = findNova();
      return b ? (b.setup?.state ?? "ready") : "none";
    }).toBe("ready");
    const nova = findNova()!;
    is(nova.personality, "Faire la veille. Sa règle : ne rien publier.");
    await poll(() => th(hId)?.status).toBe("idle");
    expect(items(hId)).toContainEqual(expect.objectContaining({ kind: "botMade", botId: nova.id }));
    await send(hId, '/outil send_to_bot {"bot":"Nova","message":"/mcp-outils"}');
    await poll(() => said(nova.threadId), 30_000).toContain("send_to_bot");
    expect(said(nova.threadId)).not.toContain("create_bot");
    expect(said(nova.threadId)).not.toContain("update_bot");
    expect(said(nova.threadId)).not.toContain("write_bot_skill");
    expect(said(nova.threadId)).not.toContain("audit_bot_routines");
    const uItem = items(nova.threadId).find((i) => i.kind === "user");
    has(uItem, { from: "bot", fromBot: B.MAIN_BOT, text: "/mcp-outils" });
    const replyBack = () =>
      items(hId).find((i) => i.kind === "user" && i.from === "bot" && i.fromBot === nova.id);
    await poll(replyBack, 30_000).toBeTruthy();
    const delItem = () => items(hId).find((i) => i.kind === "delegated");
    await poll(delItem).toMatchObject({ botId: nova.id, state: "done" });
    const ag = items(nova.threadId).find((i) => i.kind === "agent");
    has(ag, { sentTo: B.MAIN_BOT });
    expect(hub.bots.list().map((b) => b.threadId)).toHaveLength(3);

    // Dr EggBot runs update_bot and write_bot_skill live over the real Coordinator MCP bridge.
    await send(
      egg!.threadId,
      '/outil update_bot {"bot":"Nova","personality":"Veille IA ultra-courte. Ne publie jamais."}',
    );
    await poll(() => hub.bots.get(nova.id)?.personality).toBe(
      "Veille IA ultra-courte. Ne publie jamais.",
    );
    await poll(() => th(egg!.threadId)?.status).toBe("idle");
    await send(
      egg!.threadId,
      '/outil write_bot_skill {"bot":"Nova","name":"format-veille","content":"# Format veille\\n3 puces max."}',
    );
    await poll(() => B.readProfileSkills(cli.homeOf(nova.profile))).toEqual(["format-veille"]);
    await poll(() => th(egg!.threadId)?.status).toBe("idle");

    // Regular bot Nova is refused by its MCP bridge when calling update_bot.
    await send(nova.threadId, '/outil update_bot {"bot":"Nova","color":"rouge"}');
    await poll(() => said(nova.threadId)).toContain("Outil inconnu : update_bot");
    await poll(() => th(nova.threadId)?.status).toBe("idle");
    expect(hub.bots.get(nova.id)?.color).not.toBe("rouge");
  }, 60_000);
});

describe("files sent to a bot", () => {
  it("sanitizes filenames and writes uploads under « Reçus » without overwriting", async () => {
    const names =
      'vacances.mov=vacances.mov;../../etc/passwd=passwd;C:\\Users\\x\\rapport final.pdf=rapport final.pdf;.env=env;a<b>:c"d|e?f*.txt=a_b__c_d_e_f_.txt;  =fichier';
    for (const [inp, want] of names.split(";").map((s) => s.split("=")))
      is(B.receivedName(inp!), want);
    const long = B.receivedName(`${"x".repeat(300)}.jpeg`);
    eq([long.length, long.endsWith(".jpeg")], [120, true]);

    const { hub, url, act } = await botsApp();
    await act({ type: "bots.open", requestId: "r1" });
    const [h] = hub.bots.list();
    const upload = (body: string, name: string, botId = h!.id, token = "jeton") => {
      const headers = { authorization: `Bearer ${token}`, "x-file-name": encodeURIComponent(name) };
      return fetch(`${url}/api/bots/${encodeURIComponent(botId)}/files`, {
        method: "POST",
        headers,
        body,
      });
    };
    const [vid, vid2] = ["Vidéo du jardin.mov", "Vidéo du jardin (2).mov"];
    const first = await upload("première", vid);
    is(first.status, 201);
    const want1 = { path: `Reçus/${vid}`, name: vid, size: Buffer.byteLength("première") };
    eq(await first.json(), want1);
    has(await (await upload("seconde", vid)).json(), { path: `Reçus/${vid2}` });
    const folder = hub.bots.folder(h!);
    const readR = (n: string) => fs.readFileSync(path.join(folder, "Reçus", n), "utf8");
    eq([readR(vid), readR(vid2)], ["première", "seconde"]);
    const paths = B.listFiles(folder).map((f) => f.path);
    eq(paths.sort(), [`Reçus/${vid2}`, `Reçus/${vid}`]);
    is((await upload("x", "a.txt", "absent")).status, 404);
    is((await upload("x", "a.txt", h!.id, "faux")).status, 401);
    is((await upload("x", "a.txt", "%E0%A4%A")).status, 404);

    // Aborting an upload whose temp handle is still held (Windows EBUSY/EPERM) never throws
    // or crashes the server, and cleans up once the stream closes.
    const incoming = hub.bots.incoming(h!.id, "partiel.bin");
    const held = fs.createWriteStream(incoming.temp, { flags: "wx" });
    await new Promise<void>((r) => held.once("open", () => r()));
    expect(() => incoming.abort()).not.toThrow();
    await new Promise<void>((r) => held.close(() => r()));
    incoming.abort();
    is(fs.existsSync(incoming.temp), false);

    // Mid-stream client abort leaves no leftover temp file and keeps the server healthy.
    const ac = new AbortController();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("debut"));
        setTimeout(() => ac.abort(), 15);
      },
    });
    await fetch(`${url}/api/bots/${encodeURIComponent(h!.id)}/files`, {
      method: "POST",
      headers: {
        authorization: "Bearer jeton",
        "x-file-name": "coupe.bin",
      },
      body: stream,
      duplex: "half",
      signal: ac.signal,
    }).catch(() => undefined);
    await expect
      .poll(() => fs.readdirSync(path.join(folder, "Reçus")).filter((f) => f.startsWith(".envoi-")))
      .toEqual([]);
    is((await upload("apres", "ok.txt")).status, 201);
  });

  it("strips UTF-8 BOM in readJobs and isolates corrupted jobs.json across bots in pollRoutines (#384)", async () => {
    const { bots, cli, items, cfg } = botsWith();
    const b1 = await madeBot(bots, "Premier");
    const b2 = await madeBot(bots, "Casse");
    const b3 = await madeBot(bots, "Suivant");

    // Seed SEEN_SETTING in the past for all 3 bots so new routine outputs are picked up.
    cfg.set("botRoutinesSeen", { [b1.id]: 1, [b2.id]: 1, [b3.id]: 1 });

    // b1: valid jobs.json WITH a UTF-8 BOM.
    const h1 = cli.homeOf(b1.profile);
    fs.mkdirSync(path.join(h1, "cron", "output", "j1"), { recursive: true });
    fs.writeFileSync(
      path.join(h1, "cron", "jobs.json"),
      `\uFEFF${JSON.stringify({ jobs: [{ id: "j1", name: "Matin BOM" }] })}`,
    );
    eq(
      B.readJobs(h1).map((j) => j.name),
      ["Matin BOM"],
    );
    fs.writeFileSync(
      path.join(h1, "cron", "output", "j1", "2026-12-01_08-00-00.md"),
      runDoc("Salut b1"),
    );

    // b2: corrupted / truncated jobs.json.
    const h2 = cli.homeOf(b2.profile);
    fs.mkdirSync(path.join(h2, "cron", "output", "j2"), { recursive: true });
    fs.writeFileSync(path.join(h2, "cron", "jobs.json"), "{truncated");
    fs.writeFileSync(
      path.join(h2, "cron", "output", "j2", "2026-12-01_08-01-00.md"),
      runDoc("Salut b2"),
    );

    // b3: valid jobs.json placed AFTER the broken bot.
    const h3 = cli.homeOf(b3.profile);
    fs.mkdirSync(path.join(h3, "cron", "output", "j3"), { recursive: true });
    fs.writeFileSync(
      path.join(h3, "cron", "jobs.json"),
      JSON.stringify({ jobs: [{ id: "j3", name: "Soir" }] }),
    );
    fs.writeFileSync(
      path.join(h3, "cron", "output", "j3", "2026-12-01_08-02-00.md"),
      runDoc("Salut b3"),
    );

    const prevError = console.error;
    console.error = () => undefined;
    try {
      await bots.pollRoutines();
      // Poll a second time: earlier bots must NOT get duplicate messages!
      await bots.pollRoutines();
    } finally {
      console.error = prevError;
    }

    const routinesOf = (threadId: string) =>
      (items.get(threadId) ?? [])
        .filter((i): i is Extract<P.Item, { kind: "agent" }> => i.kind === "agent" && !!i.routine)
        .map((i) => ({ text: i.text, name: i.routine!.name }));

    eq(routinesOf(b1.threadId), [{ text: "Salut b1", name: "Matin BOM" }]);
    eq(routinesOf(b2.threadId), [{ text: "Salut b2", name: "j2" }]);
    eq(routinesOf(b3.threadId), [{ text: "Salut b3", name: "Soir" }]);
  });
});

// A bot as the protocol carries it, for the type checker only.
export type _Bot = P.Bot;
