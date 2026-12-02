// Bots: Hermes agents made in MoonAgentic, each its own Hermes profile. Hermes's command line
// is played by the test, as in hermes.test.ts: what it is asked is noted, profiles and cron
// jobs are folders and files of the test.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BOT_COLORS,
  BOT_SHAPES,
  type Bot,
  type Item,
  type PermissionMode,
  type ServerMessage,
  type Thread,
} from "@moonagentic/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  Bots,
  type BotsHost,
  fileInside,
  freeName,
  listFiles,
  MAIN_BOT,
  MAX_BOT_HOPS,
  profileFor,
  readJobs,
  readRuns,
  receivedName,
  routineOf,
  runText,
  runTime,
  scheduleWords,
  toolsetsFor,
} from "../src/bots.ts";
import {
  BOT_COLOR_NAMES,
  BOT_SHAPE_NAMES,
  BOT_TOOL_NAMES,
  toolsForBridgeMode,
} from "../src/coordinator-tools.ts";
import type { HermesRun } from "../src/hermes-cli.ts";
import { Agents } from "../src/agents.ts";
import { createHttpServer } from "../src/http.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bots-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** How long Hermes says a text is: Python counts an emoji for one. */
const chars = (text: string) => [...text].length;
const DOC_HEAD = "**Job ID:** j1\n**Run Time:** 2026-11-30 08:00:00\n**Schedule:** every 30m\n\n";

/**
 * A run's document exactly as Hermes 0.23.4 writes it (cron/scheduler.py, `run_job`), the
 * lengths of the prompt and of the answer stamped before each.
 */
const hermesDoc = (prompt: string, response: string) =>
  `# Cron Job: Veille\n\n${DOC_HEAD}` +
  `**Prompt Characters:** ${chars(prompt)}\n## Prompt\n\n${prompt}\n\n` +
  `**Response Characters:** ${chars(response)}\n## Response\n\n${response}\n`;
/** The document of a run that raised an error (`format_run_error`). */
const errorDoc = (prompt: string, trace: string) =>
  `# Cron Job: Veille (FAILED)\n\n${DOC_HEAD}## Prompt\n\n${prompt}\n\n` +
  `## Error\n\n\`\`\`\n${trace}\n\`\`\`\n`;
/** The same file on a Windows PC: Hermes writes text, and each line ends with « \r\n » there. */
const onWindows = (doc: string) => doc.replace(/\n/g, "\r\n");

/** A run's document without the stamped lengths, as an older Hermes left them. */
const runDoc = (response: string, failed = false) =>
  `# Cron Job: Rangement${failed ? " (FAILED)" : ""}\n\n**Job ID:** j1\n**Run Time:** 2026-11-30 22:00:00\n\n## Prompt\n\nRange.\n\n${failed ? "**Status:** BLOCKED\n**Reason:** Le dossier n'existe pas.\n" : `## Response\n${response}\n`}`;

/**
 * Hermes's command line: each profile is a folder under `root/profiles`, the default one is
 * `root` itself; `cron create` writes the profile's `cron/jobs.json` and says the job's id.
 */
function fakeHermes(root: string) {
  const calls: string[][] = [];
  const profiles = new Set<string>();
  const fail: { on?: string } = {};
  let jobs = 0;
  const homeOf = (profile: string) =>
    profile === "default" ? root : path.join(root, "profiles", profile);
  const jobsFile = (profile: string) => path.join(homeOf(profile), "cron", "jobs.json");
  const readAll = (profile: string): Record<string, unknown>[] =>
    existsSync(jobsFile(profile))
      ? (JSON.parse(readFileSync(jobsFile(profile), "utf8")) as { jobs: Record<string, unknown>[] })
          .jobs
      : [];
  const writeAll = (profile: string, list: Record<string, unknown>[]) => {
    mkdirSync(path.dirname(jobsFile(profile)), { recursive: true });
    writeFileSync(jobsFile(profile), JSON.stringify({ jobs: list }));
  };
  /**
   * A command's arguments as Hermes's argparse reads them past its two words: `--name value`
   * or `--name=value`, the rest values, and after `--` values only.
   */
  const read = (args: string[]) => {
    const options = new Map<string, string>();
    const values: string[] = [];
    for (let at = 2; at < args.length; at++) {
      const arg = args[at]!;
      if (arg === "--") {
        values.push(...args.slice(at + 1));
        break;
      }
      const joined = /^(--[\w-]+)=([\s\S]*)$/.exec(arg);
      if (joined) options.set(joined[1]!, joined[2]!);
      else if (arg.startsWith("-")) options.set(arg, args[++at] ?? "");
      else values.push(arg);
    }
    return { options, values };
  };
  const flag = (args: string[], name: string) => read(args).options.get(name);
  const value = (args: string[], at = 0) => read(args).values[at];
  const ok = (out = ""): HermesRun => ({ code: 0, out, err: "" });
  /** A schedule as Hermes keeps it: an interval in minutes, whatever unit it was asked in. */
  const kept = (asked: string) => {
    const every = /^every (\d+)([mhd])$/.exec(asked);
    if (!every) return { kind: "cron", expr: asked, display: asked };
    const minutes = Number(every[1]) * { m: 1, h: 60, d: 1440 }[every[2] as "m" | "h" | "d"];
    return { kind: "interval", minutes, display: `every ${minutes}m` };
  };
  const run = async (full: string[]): Promise<HermesRun> => {
    calls.push(full);
    const said = full.join(" ");
    if (fail.on && said.includes(fail.on)) return { code: 1, out: "", err: "✗ Ça a raté.\n" };
    const [profile, args] =
      full[0] === "-p" ? [full[1]!, full.slice(2)] : (["default", full] as const);
    if (args[0] === "config" && args[1] === "path") {
      return ok(`${path.join(homeOf(profile), "config.yaml")}\n`);
    }
    if (args[0] === "config" && args[1] === "set") return ok("✓ Set\n");
    if (args.join(" ") === "config get model --json") {
      return ok(JSON.stringify({ default: "gpt-6.2-sol", provider: "openai-codex" }));
    }
    if (args[0] === "profile" && args[1] === "show") {
      return profiles.has(args[2]!)
        ? ok(`Profile: ${args[2]}\n`)
        : { code: 1, out: "", err: "✗ Not found\n" };
    }
    if (args[0] === "profile" && args[1] === "create") {
      profiles.add(args[2]!);
      mkdirSync(homeOf(args[2]!), { recursive: true });
      return ok(`✓ Created profile ${args[2]}\n`);
    }
    if (args[0] === "profile" && args[1] === "delete") {
      profiles.delete(args[2]!);
      rmSync(homeOf(args[2]!), { recursive: true, force: true });
      return ok();
    }
    if (args[0] === "cron" && args[1] === "create") {
      jobs += 1;
      const id = `job${jobs}`;
      writeAll(profile, [
        ...readAll(profile),
        {
          id,
          name: flag(args, "--name"),
          prompt: value(args, 1),
          schedule: kept(value(args)!),
          schedule_display: kept(value(args)!).display,
          enabled: true,
          state: "scheduled",
          next_run_at: "2026-12-01T07:00:00+01:00",
        },
      ]);
      return ok(`\u001b[32mCreated job: ${id}\u001b[0m\n`);
    }
    if (args[0] === "cron" && (args[1] === "pause" || args[1] === "resume")) {
      writeAll(
        profile,
        readAll(profile).map((j) =>
          j.id === value(args)
            ? {
                ...j,
                enabled: args[1] === "resume",
                state: args[1] === "resume" ? "scheduled" : "paused",
              }
            : j,
        ),
      );
      return ok();
    }
    if (args[0] === "cron" && args[1] === "edit") {
      writeAll(
        profile,
        readAll(profile).map((j) =>
          j.id === value(args)
            ? {
                ...j,
                ...(flag(args, "--name") ? { name: flag(args, "--name") } : {}),
                ...(flag(args, "--prompt") ? { prompt: flag(args, "--prompt") } : {}),
                ...(flag(args, "--schedule")
                  ? {
                      schedule: kept(flag(args, "--schedule")!),
                      schedule_display: kept(flag(args, "--schedule")!).display,
                    }
                  : {}),
              }
            : j,
        ),
      );
      return ok();
    }
    if (args[0] === "cron" && args[1] === "remove") {
      writeAll(
        profile,
        readAll(profile).filter((j) => j.id !== value(args)),
      );
      return ok();
    }
    if (args[0] === "cron" && args[1] === "run") return ok();
    return { code: 2, out: "", err: `inconnu : ${said}` };
  };
  return { run, calls, profiles, fail, homeOf };
}

/** What the hub gives the bots, kept in memory. */
function fakeHost(root: string, options: { ready?: boolean } = {}) {
  const hermes = fakeHermes(path.join(root, "hermes"));
  const settings = new Map<string, unknown>();
  const threads = new Map<string, Thread>();
  const items = new Map<string, Item[]>();
  const sent: {
    threadId: string;
    text: string;
    fromBot: string;
    context: string;
    mission?: string;
  }[] = [];
  const broadcasts: ServerMessage[] = [];
  const news: { threadId: string; summary: string }[] = [];
  const replies = new Map<string, string>();
  const restarted: string[] = [];
  let made = 0;
  const discussions = path.join(root, "MoonAgentic", "Discussions");
  const host: BotsHost = {
    getSetting: <T>(key: string, fallback: T) =>
      settings.has(key) ? (structuredClone(settings.get(key)) as T) : fallback,
    setSetting: (key, value) => settings.set(key, structuredClone(value)),
    broadcast: (message) => broadcasts.push(message),
    hermesReady: () => options.ready ?? true,
    runner: () => hermes.run,
    discussions: () => ({ projectId: "discussions", folder: discussions }),
    createThread: ({ projectId, title, botId, permissionMode }) => {
      made += 1;
      const id = `t${made}`;
      threads.set(id, {
        id,
        projectId,
        title,
        agentId: "hermes",
        status: "idle",
        permissionMode,
        bot: botId,
        createdAt: made,
        updatedAt: made,
      } as Thread);
      items.set(id, []);
      return id;
    },
    deleteThread: async (id) => {
      threads.delete(id);
      items.delete(id);
    },
    thread: (id) => threads.get(id),
    rename: (id, title) => {
      const t = threads.get(id);
      if (t) threads.set(id, { ...t, title });
    },
    setPermission: (id, mode: PermissionMode) => {
      const t = threads.get(id);
      if (t) threads.set(id, { ...t, permissionMode: mode });
    },
    setModel: async (id, model) => {
      const t = threads.get(id);
      if (t) threads.set(id, { ...t, model });
    },
    setUnread: (id, unread) => {
      const t = threads.get(id);
      if (t) threads.set(id, { ...t, unread });
    },
    restartAgent: async (id) => {
      restarted.push(id);
    },
    items: (id) => items.get(id) ?? [],
    putItem: (id, item) => {
      const list = items.get(id) ?? [];
      const at = list.findIndex((i) => i.id === item.id);
      if (at >= 0) list[at] = item;
      else list.push(item);
      items.set(id, list);
    },
    deliver: (threadId, text, fromBot, context, mission) =>
      sent.push({ threadId, text, fromBot, context, ...(mission ? { mission } : {}) }),
    lastReply: (id) => replies.get(id) ?? "",
    news: (threadId, summary) => news.push({ threadId, summary }),
  };
  return { host, hermes, settings, threads, items, sent, broadcasts, news, replies, restarted };
}

function botsWith(options: { ready?: boolean } = {}) {
  const root = tempDir();
  const fake = fakeHost(root, options);
  const bots = new Bots(fake.host, { pollMs: 0 });
  cleanups.push(() => bots.close());
  return { root, bots, ...fake };
}

/** A bot made and ready: its profile created, its personality and accesses written. */
async function madeBot(
  bots: Bots,
  name = "Nova",
  extra: Partial<Parameters<Bots["create"]>[0]> = {},
) {
  const bot = bots.create({ name, personality: "Fait la veille. Reste bref.", ...extra });
  await bots.ready(bot.threadId);
  return bots.get(bot.id)!;
}

describe("names and profiles", () => {
  it("gives Hermes a profile name he accepts, never one he keeps or one taken", () => {
    expect(profileFor("Zéphyr", new Set())).toBe("zephyr");
    expect(profileFor("Mon Bot n°1 !", new Set())).toBe("mon-bot-n-1");
    expect(profileFor("Test", new Set())).toBe("bot-test");
    expect(profileFor("cron", new Set())).toBe("bot-cron");
    expect(profileFor("Nova", new Set(["nova"]))).toBe("nova-2");
    expect(profileFor("Nova", new Set(["nova", "nova-2"]))).toBe("nova-3");
    expect(profileFor("🦊🦊", new Set())).toBe("bot");
    for (const name of ["Zéphyr", "a".repeat(90), "Test", "-x-"]) {
      expect(profileFor(name, new Set())).toMatch(/^[a-z0-9][a-z0-9_-]{0,63}$/);
    }
  });

  it("keeps names apart without case or accents, within 20 characters", () => {
    const bots = [
      { id: "a", name: "Nova" },
      { id: "b", name: "Zéphyr" },
    ];
    expect(freeName("nova", bots)).toBe("nova 2");
    expect(freeName("Zephyr", bots)).toBe("Zephyr 2");
    expect(freeName("Nova", bots, "a")).toBe("Nova");
    expect(freeName("  Pixel   Bot ", bots)).toBe("Pixel Bot");
    const long = freeName("Un nom beaucoup trop long", [{ id: "c", name: "Un nom beaucoup trop" }]);
    expect(long.length).toBeLessThanOrEqual(20);
    expect(long).toBe("Un nom beaucoup tr 2");
  });

  it("turns accesses into Hermes toolsets, MoonAgentic coming through its bridge", () => {
    const sets = toolsetsFor(["terminal", "files", "moonagentic"]);
    expect(sets).toEqual(expect.arrayContaining(["terminal", "code_execution", "file", "memory"]));
    expect(sets).not.toContain("web");
    expect(sets).not.toContain("moonagentic");
    expect(toolsetsFor(["computer"])).toContain("computer_use");
  });

  it("offers create_bot the same shapes and colours as the protocol", () => {
    expect(BOT_SHAPE_NAMES).toEqual([...BOT_SHAPES]);
    expect(BOT_COLOR_NAMES).toEqual([...BOT_COLORS]);
  });
});

describe("routines in words and from Hermes's files", () => {
  it("says a schedule as the routines' page does", () => {
    expect(scheduleWords("0 7 * * *")).toBe("Tous les jours à 07:00");
    expect(scheduleWords("30 18 * * 1-5")).toBe("Les jours ouvrés à 18:30");
    expect(scheduleWords("0 8 * * 1")).toBe("Chaque lundi à 08:00");
    expect(scheduleWords("0 10 * * 0,6")).toBe("Le week-end à 10:00");
    expect(scheduleWords("0 * * * *")).toBe("Toutes les heures");
    expect(scheduleWords("0 */3 * * *")).toBe("Toutes les 3 heures");
    expect(scheduleWords("*/15 * * * *")).toBe("Toutes les 15 minutes");
    expect(scheduleWords("0 9 1 * *")).toBe("Le 1 de chaque mois à 09:00");
    expect(scheduleWords("5 4 * 2 *", "At 04:05 in February")).toBe("At 04:05 in February");
  });

  it("says an interval as it was asked, though Hermes keeps it in minutes", () => {
    // « every 2h » is kept as « every 120m », « every 1d » as « every 1440m ».
    expect(scheduleWords("every 120m")).toBe("Toutes les 2 heures");
    expect(scheduleWords("every 60m")).toBe("Toutes les heures");
    expect(scheduleWords("every 1440m")).toBe("Tous les jours");
    expect(scheduleWords("every 2880m")).toBe("Tous les 2 jours");
    expect(scheduleWords("every 30m")).toBe("Toutes les 30 minutes");
    expect(scheduleWords("every 90m")).toBe("Toutes les 90 minutes");
    expect(scheduleWords("every 1m")).toBe("Toutes les minutes");
    expect(scheduleWords("every 2h")).toBe("Toutes les 2 heures");
    // A bare duration is an interval too, for Hermes.
    expect(scheduleWords("30m")).toBe("Toutes les 30 minutes");
  });

  it("says when a one-shot runs, from the moment Hermes keeps for it", () => {
    expect(scheduleWords("2026-12-01T09:05:00")).toBe("Une fois, le 1 décembre à 09:05");
    const home = tempDir();
    mkdirSync(path.join(home, "cron"), { recursive: true });
    // Asked as « in 30m »: Hermes keeps the moment, and its own words for it.
    const job = {
      id: "j1",
      name: "Rappel",
      prompt: "Rappelle le linge.",
      schedule: { kind: "once", run_at: "2026-08-03T14:30:00", display: "once in 30m" },
      schedule_display: "once in 30m",
      enabled: true,
      state: "scheduled",
      next_run_at: "2026-08-03T14:30:00",
    };
    const every = {
      id: "j2",
      name: "Veille",
      prompt: "Fais la veille.",
      schedule: { kind: "interval", minutes: 120, display: "every 120m" },
      schedule_display: "every 120m",
      enabled: true,
      state: "scheduled",
      next_run_at: "2026-08-03T16:00:00",
    };
    writeFileSync(path.join(home, "cron", "jobs.json"), JSON.stringify({ jobs: [job, every] }));
    const [once, veille] = readJobs(home).map((j) => routineOf(home, j));
    expect(once).toMatchObject({ when: "Une fois, le 3 août à 14:30", active: true });
    // What it is made again from, in a template: a schedule Hermes takes.
    expect(once!.schedule).toBe("2026-08-03T14:30:00");
    expect(veille).toMatchObject({ when: "Toutes les 2 heures", schedule: "every 120m" });
  });

  it("reads what a run said, why it failed, and when it chose to say nothing", () => {
    expect(runText(runDoc("J'ai rangé 12 fichiers."))).toEqual({
      text: "J'ai rangé 12 fichiers.",
      failed: false,
      silent: false,
    });
    expect(runText(runDoc("[SILENT]")).silent).toBe(true);
    const failed = runText(runDoc("", true));
    expect(failed.failed).toBe(true);
    expect(failed.text).toBe("Le dossier n'existe pas.");
    expect(runTime("2026-11-30_07-00-03.md")).toBe(new Date(2026, 10, 30, 7, 0, 3).getTime());
    expect(runTime("notes.md")).toBeUndefined();
  });

  it("reads a run's document as Hermes writes it, under Windows as elsewhere", () => {
    const said = "Trois nouveautés ce matin.\n\n- un article\n- deux mises à jour";
    const doc = hermesDoc("Fais la veille.", said);
    const read = { text: said, failed: false, silent: false };
    expect(runText(doc)).toEqual(read);
    // On the PC each line ends with « \r\n »: the answer was not found, and took for silence.
    expect(runText(onWindows(doc))).toEqual(read);
    expect(runText(onWindows(hermesDoc("Fais la veille.", "[SILENT]"))).silent).toBe(true);
  });

  it("takes the answer by its stamped length: no « ## Response » quoted in it is its start", () => {
    const prompt = "Réponds sous ce titre 🙂 :\n\n## Response\n\nTon résumé.";
    const said = "Voici 🌙 le résumé.\n\n## Response\nLa suite compte aussi.";
    for (const doc of [hermesDoc(prompt, said), onWindows(hermesDoc(prompt, said))]) {
      expect(runText(doc)).toEqual({ text: said, failed: false, silent: false });
    }
  });

  it("does not take a run for failed on a line of its prompt or of its answer", () => {
    const said = "Error: le site ne répondait pas à 8 h.\nJe l'ai relu à 9 h : rien de neuf.";
    const prompt = "Si tu lis :\n**Status:** BLOCKED\nsur la page, dis-le.";
    expect(runText(hermesDoc(prompt, said))).toEqual({ text: said, failed: false, silent: false });
  });

  it("says nothing where Hermes holds the answer back, or wrote that there was none", () => {
    for (const said of [
      "[SILENT]",
      "[SILENT] Rien de neuf ce matin.",
      "Aucun changement sur les trois sites.\n\n[SILENT]",
      "NO_REPLY",
      "(No response generated)",
    ]) {
      expect(runText(hermesDoc("Fais la veille.", said)), said).toMatchObject({
        failed: false,
        silent: true,
      });
    }
    const kept = "Le marqueur [SILENT] n'a pas servi : voici le rapport.";
    expect(runText(hermesDoc("Fais la veille.", kept)).silent).toBe(false);
    // A script that found nothing to wake the bot for.
    const gate = `# Cron Job: Veille\n\n${DOC_HEAD}Script gate returned \`wakeAgent=false\` — agent skipped.\n`;
    expect(runText(gate)).toMatchObject({ failed: false, silent: true });
  });

  it("says why a run failed: the bot's own word, the error raised, or Hermes's reason", () => {
    // The bot says so itself, « [CRON_FAILURE] » alone on its first line.
    expect(
      runText(hermesDoc("Range.", "[CRON_FAILURE]\nLe dossier demande un mot de passe.")),
    ).toEqual({ text: "Le dossier demande un mot de passe.", failed: true, silent: false });
    expect(runText(hermesDoc("Range.", "[CRON_FAILURE]"))).toEqual({
      text: "La routine a signalé un échec.",
      failed: true,
      silent: false,
    });
    // An error raised while it ran: the last line of its trace, whatever the prompt quotes.
    const trace =
      'Traceback (most recent call last):\n  File "run_agent.py", line 10, in run\n' +
      "    raise RuntimeError(reason)\nRuntimeError: Le fournisseur a refusé la clé (401)\n";
    const raised = errorDoc("Réponds sous :\n\n## Response\n\nTon résumé.", trace);
    for (const doc of [raised, onWindows(raised)]) {
      expect(runText(doc)).toEqual({
        text: "RuntimeError: Le fournisseur a refusé la clé (401)",
        failed: true,
        silent: false,
      });
    }
    // Stopped before it ran, by Hermes's check of its configuration.
    const blocked =
      "# Cron Job: Veille\n\n**Job ID:** j1\n**Run Time:** 2026-11-30 08:00:00\n" +
      "**Status:** BLOCKED (configuration)\n\nThe pre-run configuration check found a problem, " +
      "so the agent did not run (nothing was charged).\n\n**Reason:** Aucune clé pour ce " +
      "fournisseur\n\nHermes tries again at the next scheduled time.";
    expect(runText(onWindows(blocked))).toEqual({
      text: "Aucune clé pour ce fournisseur",
      failed: true,
      silent: false,
    });
    // Or with nothing but the error under its title.
    expect(runText("# Cron Job: j1 (FAILED)\n\nLe processus s'est arrêté (code 1)\n")).toEqual({
      text: "Le processus s'est arrêté (code 1)",
      failed: true,
      silent: false,
    });
    expect(runText("# Cron Job: Veille\n\nError: config.yaml illisible\n")).toMatchObject({
      text: "Error: config.yaml illisible",
      failed: true,
    });
  });

  it("lists jobs and their runs, newest first, paused ones without a next time", () => {
    const home = tempDir();
    mkdirSync(path.join(home, "cron", "output", "j1"), { recursive: true });
    writeFileSync(
      path.join(home, "cron", "jobs.json"),
      JSON.stringify({
        jobs: [
          {
            id: "j1",
            name: "Rangement",
            prompt: "Range.",
            schedule: { expr: "0 22 * * *" },
            enabled: true,
            next_run_at: "2026-12-01T22:00:00Z",
          },
          {
            id: "j2",
            prompt: "Résume.",
            schedule: "0 7 * * *",
            enabled: false,
            next_run_at: "2026-12-01T07:00:00Z",
          },
        ],
      }),
    );
    writeFileSync(
      path.join(home, "cron", "output", "j1", "2026-11-29_22-00-00.md"),
      runDoc("Hier."),
    );
    writeFileSync(
      path.join(home, "cron", "output", "j1", "2026-11-30_22-00-00.md"),
      runDoc("", true),
    );
    const jobs = readJobs(home);
    expect(jobs.map((j) => j.id)).toEqual(["j1", "j2"]);
    const first = routineOf(home, jobs[0]!);
    expect(first).toMatchObject({
      name: "Rangement",
      when: "Tous les jours à 22:00",
      active: true,
    });
    expect(first.next).toBe(Date.parse("2026-12-01T22:00:00Z"));
    expect(first.runs.map((r) => r.summary)).toEqual(["Échec : Le dossier n'existe pas.", "Hier."]);
    expect(first.runs[0]!.failed).toBe(true);
    const second = routineOf(home, jobs[1]!);
    expect(second).toMatchObject({ name: "j2", active: false });
    expect(second.next).toBeUndefined();
    expect(readRuns(home, "absent")).toEqual([]);
    expect(readJobs(tempDir())).toEqual([]);
  });
});

describe("a bot's library", () => {
  it("lists what it wrote and opens nothing outside its folder", () => {
    const folder = tempDir();
    const outside = tempDir();
    mkdirSync(path.join(folder, "notes"));
    writeFileSync(path.join(folder, "notes", "a.md"), "A");
    writeFileSync(path.join(folder, ".cache"), "x");
    writeFileSync(path.join(outside, "secret.txt"), "non");
    symlinkSync(path.join(outside, "secret.txt"), path.join(folder, "lien.txt"));
    utimesSync(path.join(folder, "notes", "a.md"), new Date(), new Date());
    expect(listFiles(folder).map((f) => f.path)).toContain("notes/a.md");
    expect(listFiles(folder).map((f) => f.path)).not.toContain(".cache");
    expect(fileInside(folder, "notes/a.md")).toBeTruthy();
    expect(fileInside(folder, "../x")).toBeUndefined();
    expect(fileInside(folder, path.join(outside, "secret.txt"))).toBeUndefined();
    expect(fileInside(folder, "lien.txt")).toBeUndefined();
    expect(fileInside(folder, "notes")).toBeUndefined();
  });
});

describe("making bots", () => {
  it("adds Hermes himself only when the page opens, with his conversation", () => {
    const { bots, threads } = botsWith();
    expect(bots.list()).toEqual([]);
    expect(threads.size).toBe(0);
    const [hermes] = bots.ensure();
    expect(hermes).toMatchObject({
      id: MAIN_BOT,
      name: "Hermes",
      main: true,
      profile: "default",
      pinned: true,
    });
    expect(threads.get(hermes!.threadId)?.bot).toBe(MAIN_BOT);
    expect(bots.ensure()).toHaveLength(1);
    expect(threads.size).toBe(1);
  });

  it("adds nothing while Hermes is not installed, and refuses a new bot", () => {
    const { bots } = botsWith({ ready: false });
    expect(bots.ensure()).toEqual([]);
    expect(() => bots.create({ name: "Nova" })).toThrow(/Hermes n'est pas installé/);
  });

  it("makes its profile, its personality and its accesses, then says it is ready", async () => {
    const { bots, hermes, threads } = botsWith();
    const bot = bots.create({
      name: "Zéphyr",
      personality: "Range mes dossiers. Jamais de suppression.",
    });
    expect(bot).toMatchObject({
      profile: "zephyr",
      setup: { state: "making" },
      suggestion: "Range mes dossiers",
    });
    expect(threads.get(bot.threadId)).toMatchObject({ title: "Zéphyr", bot: bot.id });
    await bots.ready(bot.threadId);
    expect(bots.get(bot.id)?.setup).toBeUndefined();
    const said = hermes.calls.map((c) => c.join(" "));
    expect(said).toContain("profile show zephyr");
    expect(
      said.some((c) =>
        c.startsWith("profile create zephyr --no-alias --description Range mes dossiers."),
      ),
    ).toBe(true);
    // What it may use, in its conversation and in its routines.
    for (const platform of ["acp", "cron"]) {
      expect(
        said.some((c) =>
          c.startsWith(`-p zephyr config set platform_toolsets.${platform} [skills,`),
        ),
      ).toBe(true);
    }
    // Hermes's own skills serve it too.
    expect(said).toContain(
      `-p zephyr config set skills.external_dirs ${JSON.stringify([path.join(hermes.homeOf("default"), "skills")])}`,
    );
    const soul = readFileSync(path.join(hermes.homeOf("zephyr"), "SOUL.md"), "utf8");
    expect(soul).toContain("Tu es Zéphyr");
    expect(soul).toContain("Jamais de suppression.");
    // Hermes first, then the others as they were made.
    expect(bots.list().map((b) => b.name)).toEqual(["Hermes", "Zéphyr"]);
  });

  it("says why its profile could not be made, and makes it again on demand", async () => {
    const { bots, hermes } = botsWith();
    hermes.fail.on = "profile create";
    const bot = bots.create({ name: "Nova" });
    await expect(bots.ready(bot.threadId)).rejects.toThrow(/Ça a raté/);
    expect(bots.get(bot.id)?.setup).toMatchObject({
      state: "failed",
      error: expect.stringContaining("Ça a raté"),
    });
    delete hermes.fail.on;
    await bots.retry(bot.id);
    expect(bots.get(bot.id)?.setup).toBeUndefined();
  });

  it("keeps its own profile when it is made again after failing half-way", async () => {
    const { bots, hermes } = botsWith();
    hermes.fail.on = "platform_toolsets";
    const bot = bots.create({ name: "Nova" });
    await expect(bots.ready(bot.threadId)).rejects.toThrow(/Ça a raté/);
    expect(hermes.profiles.has("nova")).toBe(true);
    delete hermes.fail.on;
    await bots.retry(bot.id);
    expect(bots.get(bot.id)).toMatchObject({ profile: "nova" });
    expect(bots.get(bot.id)?.setup).toBeUndefined();
    expect([...hermes.profiles]).toEqual(["nova"]);
  });

  it("leaves a Hermes profile of its name that it did not make, and takes the next name", async () => {
    const { bots, hermes, root } = botsWith();
    // A profile the user made in Hermes himself, with its own personality and memory.
    hermes.profiles.add("nova");
    mkdirSync(hermes.homeOf("nova"), { recursive: true });
    writeFileSync(path.join(hermes.homeOf("nova"), "SOUL.md"), "Le Nova de Discord.");
    const bot = await madeBot(bots);
    expect(bot.profile).toBe("nova-2");
    expect(bot.setup).toBeUndefined();
    // Its folder is under the name it took, and no other was made.
    expect(readdirSync(path.join(root, "MoonAgentic", "Bots"))).toEqual(["nova-2"]);
    expect(readFileSync(path.join(hermes.homeOf("nova-2"), "SOUL.md"), "utf8")).toContain(
      "Tu es Nova",
    );
    const said = () => hermes.calls.map((c) => c.join(" "));
    // Nothing of that profile is written, nor read as the bot's.
    expect(readFileSync(path.join(hermes.homeOf("nova"), "SOUL.md"), "utf8")).toBe(
      "Le Nova de Discord.",
    );
    expect(said().filter((c) => c.startsWith("-p nova "))).toEqual([]);
    expect((await bots.settings(bot.id)).home).toBe(hermes.homeOf("nova-2"));
    // A second bot of the name takes the one after, and deleting the first deletes its own only.
    const twin = await madeBot(bots, "Nova");
    expect(twin).toMatchObject({ name: "Nova 2", profile: "nova-2-2" });
    await bots.remove(bot.id);
    expect(said()).toContain("profile delete nova-2 --yes");
    expect(said()).not.toContain("profile delete nova --yes");
    expect([...hermes.profiles].sort()).toEqual(["nova", "nova-2-2"]);
  });

  it("gives up on a Hermes that says every profile name is taken", async () => {
    const { bots, hermes } = botsWith();
    const { run } = hermes;
    let asked = 0;
    hermes.run = async (args) => {
      if (args[0] !== "profile" || args[1] !== "show") return run(args);
      asked += 1;
      return { code: 0, out: `Profile: ${args[2]}\n`, err: "" };
    };
    const bot = bots.create({ name: "Nova" });
    await expect(bots.ready(bot.threadId)).rejects.toThrow(/nom de profil libre/);
    expect(bots.get(bot.id)?.setup).toMatchObject({ state: "failed" });
    expect(asked).toBe(21);
    expect(hermes.calls).toEqual([]);
  });

  it("gives two bots made while Hermes answers a profile each", async () => {
    const { bots, hermes } = botsWith();
    // A profile « nova » MoonAgentic did not make.
    hermes.profiles.add("nova");
    const { run } = hermes;
    const said: string[] = [];
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    let make = () => {};
    const made = new Promise<void>((resolve) => (make = resolve));
    hermes.run = async (args) => {
      const line = args.join(" ");
      said.push(line);
      // Hermes takes its time to say « nova » is taken, and to make the second bot's profile.
      if (line === "profile show nova") await answered;
      if (line.startsWith("profile create nova-2") && said.filter((l) => l === line).length === 1) {
        await made;
      }
      return run(args);
    };
    const first = bots.create({ name: "Nova" });
    const second = bots.create({ name: "Nova" });
    expect(bots.get(second.id)).toMatchObject({ name: "Nova 2", profile: "nova-2" });
    await expect.poll(() => said.some((l) => l.startsWith("profile create nova-2"))).toBe(true);
    // Hermes answers the first bot while the second one's profile is not there yet.
    answer();
    const shows = () => said.filter((l) => l.startsWith("profile show ")).length;
    // « nova », the second bot's two looks, then the first bot's look at its next name and
    // at the profile it took.
    await expect.poll(shows).toBeGreaterThanOrEqual(5);
    make();
    await bots.ready(first.threadId);
    await bots.ready(second.threadId);
    const a = bots.get(first.id)!;
    const b = bots.get(second.id)!;
    expect([a.setup, b.setup]).toEqual([undefined, undefined]);
    expect(b.profile).toBe("nova-2");
    expect(a.profile).not.toBe("nova");
    expect(a.profile).not.toBe(b.profile);
    expect(bots.folder(a)).not.toBe(bots.folder(b));
  });

  it("starts a bot made again after its namesake was deleted with an empty library", async () => {
    const { bots } = botsWith();
    const old = await madeBot(bots, "Compta");
    const folder = bots.folder(old);
    writeFileSync(path.join(folder, "comptes-2026.md"), "privé");
    const sent = bots.incoming(old.id, "releve-bancaire.pdf");
    writeFileSync(sent.temp, "%PDF");
    sent.finish();
    expect(bots.files(old.id).files).toHaveLength(2);
    await bots.remove(old.id);
    const again = await madeBot(bots, "Compta");
    expect(again.profile).toBe("compta-2");
    expect(bots.files(again.id).files).toEqual([]);
    // What the deleted bot kept stays where it was, for the user.
    expect(readFileSync(path.join(folder, "comptes-2026.md"), "utf8")).toBe("privé");
  });

  it("deletes with it the profile of a bot deleted while it was being made", async () => {
    const { bots, hermes, threads } = botsWith();
    // Hermes takes its time to make the profile.
    let asked = false;
    let made = () => {};
    const waited = new Promise<void>((resolve) => {
      made = resolve;
    });
    const { run } = hermes;
    hermes.run = async (args) => {
      if (args[0] === "profile" && args[1] === "create") {
        asked = true;
        await waited;
      }
      return run(args);
    };
    const bot = bots.create({ name: "Rangement", template: "rangement" });
    await expect.poll(() => asked).toBe(true);
    const removed = bots.remove(bot.id);
    await expect.poll(() => bots.get(bot.id)).toBeUndefined();
    expect(threads.has(bot.threadId)).toBe(false);
    made();
    await removed;
    const said = hermes.calls.map((c) => c.join(" "));
    expect(said.at(-1)).toBe("profile delete rangement --yes");
    expect([...hermes.profiles]).toEqual([]);
    expect(existsSync(hermes.homeOf("rangement"))).toBe(false);
    // Nothing more was made for it: no personality, no accesses, no routine.
    expect(said.filter((c) => c.startsWith("-p rangement "))).toEqual([]);
  });

  it("starts from a template with its routines", async () => {
    const { bots, hermes } = botsWith();
    const bot = bots.create({ name: "Rangement", template: "rangement" });
    expect(bot).toMatchObject({ shape: "carre", color: "vert", accesses: ["files", "terminal"] });
    await bots.ready(bot.threadId);
    await expect
      .poll(() => readJobs(hermes.homeOf(bot.profile)).map((j) => j.name))
      .toEqual(["Rangement du soir"]);
    expect(() => bots.create({ name: "X", template: "absent" })).toThrow(/modèle n'existe plus/);
  });

  it("shares a bot as a template of the user's, routines included, and deletes it", async () => {
    const { bots } = botsWith();
    const bot = await madeBot(bots);
    await bots.createRoutine(
      bot.id,
      { name: "Veille du matin", schedule: "0 8 * * *", instruction: "Fais la veille." },
      false,
    );
    const template = await bots.share(bot.id);
    expect(template).toMatchObject({
      name: "Nova",
      personality: "Fait la veille. Reste bref.",
      routines: [{ name: "Veille du matin", schedule: "0 8 * * *" }],
    });
    expect(bots.templates().map((t) => t.id)).toContain(template.id);
    bots.deleteTemplate(template.id);
    expect(bots.templates().map((t) => t.id)).not.toContain(template.id);
    expect(() => bots.deleteTemplate("veille")).toThrow();
  });
});

describe("changing bots", () => {
  it("keeps Hermes's name, look and place, and his accesses but MoonAgentic", async () => {
    const { bots } = botsWith();
    const [hermes] = bots.ensure();
    await expect(bots.update({ botId: hermes!.id, name: "Autre" })).rejects.toThrow(
      /garde son nom/,
    );
    await expect(bots.update({ botId: hermes!.id, hidden: true })).rejects.toThrow(/garde son nom/);
    await expect(
      bots.update({ botId: hermes!.id, accesses: ["files", "moonagentic"] }),
    ).rejects.toThrow(/se règlent dans Hermes/);
    await bots.update({
      botId: hermes!.id,
      accesses: hermes!.accesses.filter((a) => a !== "moonagentic"),
    });
    expect(bots.get(hermes!.id)?.accesses).not.toContain("moonagentic");
    expect(bots.bridgeMode(hermes!.threadId)).toBe("bot");
  });

  it("renames, rewrites its personality, and restarts its agent when its accesses change", async () => {
    const { bots, hermes, threads, restarted } = botsWith();
    const bot = await madeBot(bots);
    await bots.update({ botId: bot.id, name: "Pixel", personality: "Trie les photos." });
    expect(threads.get(bot.threadId)?.title).toBe("Pixel");
    expect(readFileSync(path.join(hermes.homeOf(bot.profile), "SOUL.md"), "utf8")).toContain(
      "Trie les photos.",
    );
    expect(bots.get(bot.id)?.suggestion).toBe("Trie les photos");
    // Its profile keeps its name: Hermes's folders do not move.
    expect(bots.get(bot.id)?.profile).toBe("nova");
    expect(restarted).toEqual([]);
    await bots.update({ botId: bot.id, accesses: ["files"] });
    expect(restarted).toEqual([bot.threadId]);
    expect(bots.bridgeMode(bot.threadId)).toBe("bot");
    // Files alone, and no terminal: in its routines as in its conversation.
    const only = `[${toolsetsFor(["files"]).join(",")}]`;
    expect(only).not.toContain("terminal");
    expect(hermes.calls.slice(-2).map((c) => c.join(" "))).toEqual([
      `-p nova config set platform_toolsets.acp ${only}`,
      `-p nova config set platform_toolsets.cron ${only}`,
    ]);
  });

  it("pins, hides, files under a section, and asks or not before acting", async () => {
    const { bots, threads } = botsWith();
    const bot = await madeBot(bots);
    await bots.update({ botId: bot.id, pinned: true });
    expect(bots.get(bot.id)?.pinned).toBe(true);
    await bots.update({ botId: bot.id, hidden: true });
    expect(bots.get(bot.id)).toMatchObject({ hidden: true });
    expect(bots.get(bot.id)?.pinned).toBeUndefined();
    await bots.update({ botId: bot.id, hidden: false, section: "Maison" });
    expect(bots.get(bot.id)).toMatchObject({ section: "Maison" });
    expect(bots.get(bot.id)?.hidden).toBeUndefined();
    await bots.update({
      botId: bot.id,
      section: null,
      permission: "full",
      unread: true,
      notify: false,
    });
    expect(bots.get(bot.id)?.section).toBeUndefined();
    expect(threads.get(bot.threadId)).toMatchObject({ permissionMode: "full", unread: true });
    expect(bots.get(bot.id)?.notify).toBe(false);
  });

  it("gives its routines the model of its conversation", async () => {
    const { bots, hermes, threads } = botsWith();
    const bot = await madeBot(bots);
    await bots.update({ botId: bot.id, model: "openai-codex:gpt-6.2-sol" });
    expect(threads.get(bot.threadId)?.model).toBe("openai-codex:gpt-6.2-sol");
    const said = hermes.calls.map((c) => c.join(" "));
    expect(said).toContain("-p nova config set model.provider openai-codex");
    expect(said).toContain("-p nova config set model.default gpt-6.2-sol");
  });

  it("deletes a bot with its conversation and its profile, never Hermes", async () => {
    const { bots, hermes, threads } = botsWith();
    const bot = await madeBot(bots);
    await bots.remove(bot.id);
    expect(bots.get(bot.id)).toBeUndefined();
    expect(threads.has(bot.threadId)).toBe(false);
    expect(hermes.calls.at(-1)).toEqual(["profile", "delete", "nova", "--yes"]);
    await expect(bots.remove("absent")).resolves.toBeUndefined();
    const [hermesBot] = bots.ensure();
    await expect(bots.remove(hermesBot!.id)).rejects.toThrow(/ne se supprime pas/);
  });

  it("keeps a bot whole while its conversation cannot be deleted", async () => {
    const { bots, host, hermes, threads } = botsWith();
    const bot = await madeBot(bots);
    const { deleteThread } = host;
    host.deleteThread = async () => {
      throw new Error("Attends la fin de la suppression.");
    };
    await expect(bots.remove(bot.id)).rejects.toThrow(/Attends la fin/);
    expect(bots.get(bot.id)).toMatchObject({ name: "Nova", profile: "nova" });
    expect(threads.has(bot.threadId)).toBe(true);
    expect(hermes.profiles.has("nova")).toBe(true);
    // Asked again once it can go: the bot goes whole.
    host.deleteThread = deleteThread;
    await bots.remove(bot.id);
    expect(bots.get(bot.id)).toBeUndefined();
    expect(hermes.calls.at(-1)).toEqual(["profile", "delete", "nova", "--yes"]);
  });
});

describe("routines", () => {
  it("creates, pauses, edits and deletes a routine, with a card when the bot made it", async () => {
    const { bots, items, broadcasts } = botsWith();
    const bot = await madeBot(bots);
    const made = await bots.createRoutine(bot.id, {
      name: "Veille du matin",
      schedule: "0 8 * * 1-5",
      instruction: "Fais la veille.",
    });
    expect(made).toMatchObject({
      name: "Veille du matin",
      when: "Les jours ouvrés à 08:00",
      active: true,
    });
    expect(items.get(bot.threadId)?.at(-1)).toMatchObject({
      kind: "routine",
      name: "Veille du matin",
    });
    expect(broadcasts.at(-1)).toEqual({ type: "botRoutinesChanged", botId: bot.id });
    const paused = await bots.updateRoutine(bot.id, made.id, { active: false }, false);
    expect(paused.active).toBe(false);
    const edited = await bots.updateRoutine(bot.id, made.id, {
      schedule: "0 9 * * *",
      active: true,
    });
    expect(edited).toMatchObject({ when: "Tous les jours à 09:00", active: true });
    // Asked in hours, kept by Hermes in minutes, said in hours.
    const hourly = await bots.updateRoutine(bot.id, made.id, { schedule: "every 2h" });
    expect(hourly).toMatchObject({ when: "Toutes les 2 heures", schedule: "every 120m" });
    await bots.deleteRoutine(bot.id, made.id);
    expect(await bots.routines(bot.id)).toEqual([]);
    await expect(bots.updateRoutine(bot.id, made.id, { active: true })).rejects.toThrow(
      /n'existe plus/,
    );
  });

  it("gives Hermes what a bot or the app writes as a value, never as one of its options", async () => {
    const { bots, hermes } = botsWith();
    const bot = await madeBot(bots);
    // What the bot's own model writes in its tool calls, and a routine's id as the app's
    // messages carry it: any text.
    const outside = ["-h", "--deliver=discord", "--script=/tmp/x.py", "--no-agent", "--all"];
    hermes.calls.length = 0;
    const made = await bots.createRoutine(bot.id, {
      name: "-h",
      schedule: "0 7 * * *",
      instruction: "--deliver=discord",
    });
    expect(made).toMatchObject({ name: "-h", instruction: "--deliver=discord" });
    const edited = await bots.updateRoutine(bot.id, made.id, {
      name: "--no-agent",
      instruction: "--script=/tmp/x.py",
    });
    expect(edited).toMatchObject({ name: "--no-agent", instruction: "--script=/tmp/x.py" });
    await bots.updateRoutine(bot.id, made.id, { active: false });
    await bots.runRoutine(bot.id, "-h");
    await bots.deleteRoutine(bot.id, "--all");
    const cron = hermes.calls.filter((call) => call.includes("cron"));
    expect(cron).toHaveLength(5);
    // Hermes's argparse reads an argument as one of its options unless it comes after `--`;
    // joined to its option by `=`, a value is not an argument of its own.
    for (const call of cron) {
      const end = call.indexOf("--");
      const before = end >= 0 ? call.slice(0, end) : call;
      for (const text of outside) expect(before, call.join(" ")).not.toContain(text);
    }
  });

  it("brings what a routine wrote to the conversation, once, and nothing when it chose silence", async () => {
    const { bots, hermes, items, news, settings } = botsWith();
    const bot = await madeBot(bots);
    const routine = await bots.createRoutine(
      bot.id,
      { name: "Rangement", schedule: "0 22 * * *", instruction: "Range." },
      false,
    );
    // Met for the first time: what its routines wrote before is not news.
    await bots.pollRoutines();
    expect((settings.get("botRoutinesSeen") as Record<string, number>)[bot.id]).toBeGreaterThan(0);
    const dir = path.join(hermes.homeOf(bot.profile), "cron", "output", routine.id);
    mkdirSync(dir, { recursive: true });
    const later = new Date(Date.now() + 5_000);
    writeFileSync(path.join(dir, "2026-11-30_22-00-00.md"), runDoc("J'ai rangé 12 fichiers."));
    utimesSync(path.join(dir, "2026-11-30_22-00-00.md"), later, later);
    const quiet = new Date(Date.now() + 6_000);
    writeFileSync(path.join(dir, "2026-11-30_23-00-00.md"), runDoc("[SILENT]"));
    utimesSync(path.join(dir, "2026-11-30_23-00-00.md"), quiet, quiet);
    await bots.pollRoutines();
    const said = (items.get(bot.threadId) ?? []).filter((i) => i.kind === "agent");
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({
      text: "J'ai rangé 12 fichiers.",
      routine: { id: routine.id, name: "Rangement" },
    });
    expect(news).toEqual([{ threadId: bot.threadId, summary: "J'ai rangé 12 fichiers." }]);
    await bots.pollRoutines();
    expect((items.get(bot.threadId) ?? []).filter((i) => i.kind === "agent")).toHaveLength(1);
  });

  it("brings what a routine wrote on a Windows PC, and why another failed there", async () => {
    const { bots, hermes, items, news } = botsWith();
    const bot = await madeBot(bots);
    const routine = await bots.createRoutine(
      bot.id,
      { name: "Veille", schedule: "every 30m", instruction: "Fais la veille." },
      false,
    );
    const dir = path.join(hermes.homeOf(bot.profile), "cron", "output", routine.id);
    mkdirSync(dir, { recursive: true });
    // The files as Hermes leaves them there: each line ending with « \r\n ».
    const write = (name: string, doc: string, inMs: number) => {
      writeFileSync(path.join(dir, name), onWindows(doc));
      const at = new Date(Date.now() + inMs);
      utimesSync(path.join(dir, name), at, at);
    };
    write(
      "2026-11-30_08-00-00.md",
      hermesDoc("Fais la veille.", "Trois nouveautés ce matin."),
      2_000,
    );
    write("2026-11-30_08-30-00.md", hermesDoc("Fais la veille.", "[SILENT] Rien de neuf."), 3_000);
    write(
      "2026-11-30_09-00-00.md",
      errorDoc(
        "Fais la veille.",
        "Traceback (most recent call last):\nTimeoutError: délai dépassé\n",
      ),
      4_000,
    );
    await bots.pollRoutines();
    expect((items.get(bot.threadId) ?? []).filter((i) => i.kind === "agent")).toMatchObject([
      { text: "Trois nouveautés ce matin.", routine: { id: routine.id, name: "Veille" } },
      { text: "TimeoutError: délai dépassé", routine: { id: routine.id, failed: true } },
    ]);
    expect(news.map((n) => n.summary)).toEqual(["Trois nouveautés ce matin.", "Veille : échec"]);
    expect(readRuns(hermes.homeOf(bot.profile), routine.id).map((r) => r.summary)).toEqual([
      "Échec : TimeoutError: délai dépassé",
      "Rien d'important",
      "Trois nouveautés ce matin.",
    ]);
  });

  it("brings what a routine of a bot just made wrote, before anything looked at its routines", async () => {
    const { bots, hermes, items } = botsWith();
    // Hermes himself: what his own routines wrote before he came here is not news.
    const [main] = bots.ensure();
    const old = path.join(hermes.homeOf("default"), "cron", "output", "ancien");
    mkdirSync(old, { recursive: true });
    writeFileSync(path.join(old, "2026-11-01_08-00-00.md"), runDoc("Vieux résumé."));
    const before = new Date(Date.now() - 60_000);
    utimesSync(path.join(old, "2026-11-01_08-00-00.md"), before, before);
    // A bot made a moment ago, whose routine runs before the first look at the routines.
    const bot = await madeBot(bots);
    const routine = await bots.createRoutine(
      bot.id,
      { name: "Veille", schedule: "every 30m", instruction: "Fais la veille." },
      false,
    );
    const dir = path.join(hermes.homeOf(bot.profile), "cron", "output", routine.id);
    mkdirSync(dir, { recursive: true });
    const soon = new Date(Date.now() + 2_000);
    writeFileSync(path.join(dir, "2026-11-30_14-00-00.md"), runDoc("Trois nouveautés ce matin."));
    utimesSync(path.join(dir, "2026-11-30_14-00-00.md"), soon, soon);
    await bots.pollRoutines();
    expect((items.get(bot.threadId) ?? []).filter((i) => i.kind === "agent")).toMatchObject([
      { text: "Trois nouveautés ce matin.", routine: { id: routine.id, name: "Veille" } },
    ]);
    expect((items.get(main!.threadId) ?? []).filter((i) => i.kind === "agent")).toEqual([]);
  });

  it("keeps a bot made while the routines are read: its first run is not lost", async () => {
    const { bots, hermes, items, settings } = botsWith();
    const first = await madeBot(bots, "Atlas");
    // Reading the routines takes a moment (Hermes is asked where each profile is); a bot is made
    // meanwhile, and what the reading keeps must not forget it.
    const reading = bots.pollRoutines();
    const late = await madeBot(bots, "Nova");
    await reading;
    const seen = settings.get("botRoutinesSeen") as Record<string, number>;
    expect(seen[first.id]).toBeGreaterThan(0);
    expect(seen[late.id]).toBeGreaterThan(0);
    const routine = await bots.createRoutine(
      late.id,
      { name: "Veille", schedule: "every 30m", instruction: "Fais la veille." },
      false,
    );
    const dir = path.join(hermes.homeOf(late.profile), "cron", "output", routine.id);
    mkdirSync(dir, { recursive: true });
    const soon = new Date(Date.now() + 2_000);
    writeFileSync(path.join(dir, "2026-11-30_14-00-00.md"), runDoc("Rien de neuf."));
    utimesSync(path.join(dir, "2026-11-30_14-00-00.md"), soon, soon);
    await bots.pollRoutines();
    expect((items.get(late.threadId) ?? []).filter((i) => i.kind === "agent")).toHaveLength(1);
  });
});

describe("bots talking to each other", () => {
  it("gives each bot the tools its accesses allow", async () => {
    const { bots } = botsWith();
    const [hermes] = bots.ensure();
    const bot = await madeBot(bots);
    const plain = await madeBot(bots, "Pixel", { accesses: ["files"] });
    expect(bots.bridgeMode(hermes!.threadId)).toBe("bot-main");
    expect(bots.bridgeMode(bot.threadId)).toBe("bot-moon");
    expect(bots.bridgeMode(plain.threadId)).toBe("bot");
    expect(bots.bridgeMode("autre")).toBeUndefined();
    const names = (mode: "bot" | "bot-moon" | "bot-main") =>
      toolsForBridgeMode(mode).map((t) => t.name);
    expect(names("bot")).toEqual([
      "list_routines",
      "create_routine",
      "update_routine",
      "delete_routine",
      "react",
    ]);
    expect(names("bot-moon")).toEqual(
      expect.arrayContaining(["list_bots", "send_to_bot", "publish_artifact"]),
    );
    expect(names("bot-moon")).not.toContain("create_bot");
    expect(names("bot-main")).toContain("create_bot");
    expect(BOT_TOOL_NAMES.has("publish_artifact")).toBe(false);
    // Hermes is told how to make a bot: its name first.
    const create = toolsForBridgeMode("bot-main").find((t) => t.name === "create_bot")!;
    expect(create.description).toMatch(/1\. comment on l'appelle/);
    expect(bots.context(hermes!.threadId)).toContain("create_bot");
    expect(bots.context(bot.threadId)).toContain("Tu es Nova");
    expect(bots.launchArgs(bot.threadId, ["acp"])).toEqual(["-p", "nova", "acp"]);
    expect(bots.launchArgs(hermes!.threadId, ["acp"])).toEqual(["acp"]);
  });

  it("lets a bot react to the user's last message with an emoji, as on Discord", async () => {
    const { bots, items } = botsWith();
    const nova = await madeBot(bots);
    await expect(bots.tool(nova.threadId, "react", { emoji: "❤️" })).rejects.toThrow(/rien écrit/);
    items
      .get(nova.threadId)!
      .push(
        { id: "u1", kind: "user", text: "Parfait, continue comme ça", at: 1 } as Item,
        { id: "u2", kind: "user", text: "Mission", from: "bot", fromBot: MAIN_BOT, at: 2 } as Item,
        { id: "a1", kind: "agent", text: "Merci !", at: 3 } as Item,
      );
    // The user's own message, not the one another bot wrote after it.
    expect(await bots.tool(nova.threadId, "react", { emoji: "❤️" })).toEqual({ reacted: "❤️" });
    expect(items.get(nova.threadId)!.find((i) => i.id === "u1")).toMatchObject({
      reaction: "❤️",
    });
    expect(items.get(nova.threadId)!.find((i) => i.id === "u2")).not.toHaveProperty("reaction");
    await bots.tool(nova.threadId, "react", { emoji: "👍🏽" });
    expect(items.get(nova.threadId)!.find((i) => i.id === "u1")).toMatchObject({
      reaction: "👍🏽",
    });
    await expect(bots.tool(nova.threadId, "react", { emoji: "super" })).rejects.toThrow(
      /Un seul emoji/,
    );
    await bots.tool(nova.threadId, "react", { emoji: "" });
    expect(items.get(nova.threadId)!.find((i) => i.id === "u1")).not.toHaveProperty("reaction");
  });

  it("lets Hermes give a mission to the right bot, and brings its answer back", async () => {
    const { bots, items, sent, replies } = botsWith();
    const [hermes] = bots.ensure();
    const nova = await madeBot(bots);
    const listed = (await bots.tool(hermes!.threadId, "list_bots", {})) as {
      bots: { name: string; job: string }[];
    };
    expect(listed.bots).toEqual([
      expect.objectContaining({ name: "Nova", job: "Fait la veille." }),
    ]);
    await expect(
      bots.tool(hermes!.threadId, "send_to_bot", { bot: "inconnu", message: "x" }),
    ).rejects.toThrow(/list_bots/);
    const out = await bots.tool(hermes!.threadId, "send_to_bot", {
      bot: "nova",
      message: "Surveille la sortie de GPT-7. Rends-moi trois liens.",
    });
    expect(out).toMatchObject({ sent: true, bot: "Nova" });
    expect(items.get(hermes!.threadId)?.at(-1)).toMatchObject({
      kind: "delegated",
      botId: nova.id,
      mission: "Surveille la sortie de GPT-7.",
      state: "running",
    });
    expect(sent.at(-1)).toMatchObject({
      threadId: nova.threadId,
      fromBot: MAIN_BOT,
      context: expect.stringContaining("vient de Hermes"),
    });
    // Nova's turn: the message lands as Hermes's, and its answer goes back.
    items.get(nova.threadId)!.push(
      {
        id: "u1",
        kind: "user",
        text: "Surveille…",
        from: "bot",
        fromBot: MAIN_BOT,
        mission: sent.at(-1)!.mission,
        at: 1,
      } as Item,
      { id: "a1", kind: "agent", text: "Trois liens.", at: 2 } as Item,
    );
    replies.set(nova.threadId, "Trois liens.");
    bots.turnEnded(nova.threadId, false);
    expect(items.get(nova.threadId)?.find((i) => i.id === "a1")).toMatchObject({
      sentTo: MAIN_BOT,
    });
    expect(items.get(hermes!.threadId)?.at(-1)).toMatchObject({ kind: "delegated", state: "done" });
    expect(sent.at(-1)).toMatchObject({
      threadId: hermes!.threadId,
      text: "Trois liens.",
      fromBot: nova.id,
      context: expect.stringContaining("la réponse de Nova"),
    });
    expect(bots.get(nova.id)?.sent).toBe(true);
    // The user's own turn there next: the « sent » mark goes.
    items.get(nova.threadId)!.push({ id: "u2", kind: "user", text: "Merci", at: 3 } as Item);
    bots.turnEnded(nova.threadId, false);
    expect(bots.get(nova.id)?.sent).toBeUndefined();
  });

  it("sends an answer back once: the bot that gave the mission answers it to no one", async () => {
    const { bots, items, sent, replies } = botsWith();
    const [hermes] = bots.ensure();
    const nova = await madeBot(bots);
    await bots.tool(hermes!.threadId, "send_to_bot", { bot: "Nova", message: "Fais la veille." });
    items.get(nova.threadId)!.push(
      {
        id: "u1",
        kind: "user",
        text: "Fais la veille.",
        from: "bot",
        fromBot: MAIN_BOT,
        mission: sent.at(-1)!.mission,
        at: 1,
      } as Item,
      { id: "a1", kind: "agent", text: "Trois liens.", at: 2 } as Item,
    );
    replies.set(nova.threadId, "Trois liens.");
    bots.turnEnded(nova.threadId, false);
    expect(sent.at(-1)).toMatchObject({ threadId: hermes!.threadId, fromBot: nova.id });
    const before = sent.length;
    // Hermes's turn on that answer: what he says of it is for the user. Sent to Nova, it
    // would be answered back, and the two would talk for ever.
    items.get(hermes!.threadId)!.push(
      {
        id: "u2",
        kind: "user",
        text: "Trois liens.",
        from: "bot",
        fromBot: nova.id,
        at: 3,
      } as Item,
      { id: "a2", kind: "agent", text: "Merci Nova, je transmets.", at: 4 } as Item,
    );
    replies.set(hermes!.threadId, "Merci Nova, je transmets.");
    bots.turnEnded(hermes!.threadId, false);
    expect(sent.length).toBe(before);
    expect(items.get(hermes!.threadId)?.find((i) => i.id === "a2")).not.toHaveProperty("sentTo");
  });

  it("says after a restart that a mission the stop cut short failed, and keeps those in line", async () => {
    const { host, bots, items, threads } = botsWith();
    const [hermes] = bots.ensure();
    const nova = await madeBot(bots);
    const veille = await madeBot(bots, "Veille");
    await bots.tool(hermes!.threadId, "send_to_bot", { bot: "Nova", message: "Range." });
    await bots.tool(hermes!.threadId, "send_to_bot", { bot: "Nova", message: "Trie." });
    await bots.tool(hermes!.threadId, "send_to_bot", { bot: "Veille", message: "Lis." });
    // The server stopped during Nova's first mission, the second one still in its line;
    // Veille's turn was cut short too.
    const t = threads.get(nova.threadId)!;
    threads.set(nova.threadId, {
      ...t,
      status: "error",
      queue: [{ id: "q", text: "Trie.", from: "bot", fromBot: hermes!.id, at: 2 }],
    });
    const cards = () =>
      items
        .get(hermes!.threadId)!
        .flatMap((i) => (i.kind === "delegated" ? [[i.mission, i.state]] : []));
    expect(cards()).toEqual([
      ["Range.", "running"],
      ["Trie.", "running"],
      ["Lis.", "running"],
    ]);
    const again = new Bots(host, { pollMs: 0 });
    cleanups.push(() => again.close());
    again.recover();
    expect(cards()).toEqual([
      ["Range.", "failed"],
      ["Trie.", "running"],
      ["Lis.", "failed"],
    ]);
    expect(veille.id).not.toBe(nova.id);
  });

  // Review of PR #281: Hermes's turn on Nova's answer closed the mission Nova had given him
  // meanwhile, still waiting, and sent his « Merci » back as its result.
  it("closes only the mission the turn answers, never one given meanwhile", async () => {
    const { bots, items, sent, replies } = botsWith();
    const [hermes] = bots.ensure();
    const nova = await madeBot(bots);
    await bots.tool(hermes!.threadId, "send_to_bot", { bot: "Nova", message: "Fais la veille." });
    // Nova's answer reaches Hermes; while he reads it, Nova gives him a mission of her own.
    items.get(hermes!.threadId)!.push({
      id: "u1",
      kind: "user",
      text: "Trois liens.",
      from: "bot",
      fromBot: nova.id,
      at: 1,
    } as Item);
    await bots.tool(nova.threadId, "send_to_bot", { bot: "Hermes", message: "Relis ma note." });
    const given = items.get(nova.threadId)!.findLast((i) => i.kind === "delegated")!;
    expect(sent.at(-1)).toMatchObject({ threadId: hermes!.threadId, mission: given.id });
    const before = sent.length;
    items.get(hermes!.threadId)!.push({ id: "a1", kind: "agent", text: "Merci.", at: 2 } as Item);
    replies.set(hermes!.threadId, "Merci.");
    bots.turnEnded(hermes!.threadId, false);
    expect(items.get(nova.threadId)!.find((i) => i.id === given.id)).toMatchObject({
      state: "running",
    });
    expect(sent.length).toBe(before);
    // His turn on that mission, once it starts, closes it.
    items.get(hermes!.threadId)!.push(
      {
        id: "u2",
        kind: "user",
        text: "Relis ma note.",
        from: "bot",
        fromBot: nova.id,
        mission: given.id,
        at: 3,
      } as Item,
      { id: "a2", kind: "agent", text: "Relue : deux fautes.", at: 4 } as Item,
    );
    replies.set(hermes!.threadId, "Relue : deux fautes.");
    bots.turnEnded(hermes!.threadId, false);
    expect(items.get(nova.threadId)!.find((i) => i.id === given.id)).toMatchObject({
      state: "done",
    });
    expect(sent.at(-1)).toMatchObject({ threadId: nova.threadId, text: "Relue : deux fautes." });
  });

  it("stops bots that keep talking without the user", async () => {
    const { bots } = botsWith();
    const [hermes] = bots.ensure();
    await madeBot(bots);
    for (let i = 0; i < MAX_BOT_HOPS; i += 1) {
      await bots.tool(hermes!.threadId, "send_to_bot", { bot: "Nova", message: `Mission ${i}` });
      // Nova's answer came back to Hermes: one more hop each time.
      (bots as unknown as { hops: Map<string, number> }).hops.set(hermes!.threadId, i + 1);
    }
    await expect(
      bots.tool(hermes!.threadId, "send_to_bot", { bot: "Nova", message: "Encore" }),
    ).rejects.toThrow(/allers-retours/);
    bots.userSpoke(hermes!.threadId);
    await expect(
      bots.tool(hermes!.threadId, "send_to_bot", { bot: "Nova", message: "Encore" }),
    ).resolves.toMatchObject({ sent: true });
  });

  it("lets only Hermes make a bot, from the user's answers", async () => {
    const { bots, items, hermes: cli } = botsWith();
    const [hermes] = bots.ensure();
    const nova = await madeBot(bots);
    await expect(bots.tool(nova.threadId, "create_bot", { name: "X", job: "y" })).rejects.toThrow(
      /Seul Hermes/,
    );
    const out = (await bots.tool(hermes!.threadId, "create_bot", {
      name: "Rangeur",
      job: "ranger mes téléchargements chaque soir.",
      rule: "Ne rien supprimer sans me demander",
      accesses: ["files", "terminal", "nimporte"],
      shape: "fleur",
      color: "menthe",
      routine: {
        name: "Rangement du soir",
        schedule: "0 22 * * *",
        instruction: "Range les téléchargements.",
      },
    })) as { id: string; created: string };
    expect(out.created).toBe("Rangeur");
    const made = bots.get(out.id)!;
    expect(made).toMatchObject({
      shape: "fleur",
      color: "menthe",
      personality:
        "Ranger mes téléchargements chaque soir. Sa règle : Ne rien supprimer sans me demander.",
      suggestion: "Ranger mes téléchargements chaque soir",
    });
    expect(made.accesses).toEqual(["files", "terminal", "moonagentic"]);
    expect(items.get(hermes!.threadId)?.at(-1)).toMatchObject({ kind: "botMade", botId: out.id });
    await bots.ready(made.threadId);
    await expect
      .poll(() => readJobs(cli.homeOf(made.profile)).map((j) => j.name))
      .toEqual(["Rangement du soir"]);
  });

  it("refuses the bots' tools to any other thread", async () => {
    const { bots } = botsWith();
    await expect(bots.tool("autre", "list_bots", {})).rejects.toThrow(/ceux des bots/);
  });
});

describe("what a bot keeps for the user", () => {
  it("serves its library and what it runs on", async () => {
    const { bots, root } = botsWith();
    const bot = await madeBot(bots);
    const folder = bots.folder(bot);
    expect(folder).toBe(path.join(root, "MoonAgentic", "Bots", "nova"));
    writeFileSync(path.join(folder, "rapport.md"), "# Rapport");
    expect(bots.files(bot.id).files.map((f) => f.path)).toEqual(["rapport.md"]);
    expect(bots.file(bot.id, "rapport.md")).toBe(path.join(folder, "rapport.md"));
    expect(() => bots.file(bot.id, "../x")).toThrow();
    const settings = await bots.settings(bot.id);
    expect(settings.host).toBe(os.hostname());
    expect(settings.home).toBe(path.join(root, "hermes", "profiles", "nova"));
    expect(settings.model).toBe("openai-codex:gpt-6.2-sol");
    const [hermes] = bots.ensure();
    expect(bots.folder(hermes!)).toBe(path.join(root, "MoonAgentic", "Bots", "Hermes"));
  });
});

/**
 * The app itself, with a `hermes` command that is the demo agent: what `hermes -p <bot> acp`
 * starts answers as an agent would, and calls MoonAgentic's tools when asked (`/outil`).
 */
async function botsApp(root = tempDir()) {
  const bin = path.join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const demo = fileURLToPath(new URL("../src/demo-agent.ts", import.meta.url));
  if (process.platform === "win32") {
    writeFileSync(
      path.join(bin, "hermes.cmd"),
      `@chcp 65001 >nul\r\n@"${process.execPath}" "${demo}" %*\r\n`,
    );
  } else {
    writeFileSync(
      path.join(bin, "hermes"),
      `#!/bin/sh\nexec "${process.execPath}" "${demo}" "$@"\n`,
    );
    chmodSync(path.join(bin, "hermes"), 0o755);
  }
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${PATH ?? ""}`;
  cleanups.push(() => {
    process.env.PATH = PATH;
  });
  const cli = fakeHermes(path.join(root, "hermes"));
  const store = new Store(path.join(root, "state.sqlite"));
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
    dataDir: path.join(root, "data"),
    hermesRunner: cli.run,
    botsPollMs: 0,
    // « Discussions » and the bots' folders go in the test's own folder, not the home folder.
    homeDir: path.join(root, "home"),
  });
  const server = createHttpServer({ hub, token: "jeton" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  expect(hub.coordinatorUrl).toContain(String((server.address() as AddressInfo).port));
  const seen: ServerMessage[] = [];
  const client: Client = { send: (m) => void seen.push(m) };
  const leave = hub.connect(client);
  const asyncCleanup = async () => {
    leave();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await hub.close();
    store.close();
  };
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { root, cli, store, hub, client, seen, url, asyncCleanup };
}

const said = (store: Store, threadId: string) =>
  store
    .listItems(threadId)
    .filter((i) => i.kind === "agent")
    .map((i) => (i.kind === "agent" ? i.text : ""))
    .join("\n");

describe("bots in the app", () => {
  it("says, once the server started again, that a mission it stopped failed", async () => {
    const app = await botsApp();
    await app.hub.handle(app.client, { type: "bots.open", requestId: "r1" });
    const [hermes] = app.hub.bots.list();
    await app.hub.handle(app.client, {
      type: "bot.create",
      requestId: "r2",
      name: "Nova",
      shape: "etoile4",
      color: "bleu",
    });
    const nova = app.hub.bots.list().find((b) => b.name === "Nova")!;
    await app.hub.bots.ready(nova.threadId);
    // Hermes gave Nova a mission; the server stops while Nova works on it.
    app.store.putItem(hermes!.threadId, {
      id: "delegated:1",
      kind: "delegated",
      botId: nova.id,
      mission: "Range mes dossiers",
      state: "running",
      at: 1,
    });
    await app.asyncCleanup();
    const again = await botsApp(app.root);
    try {
      expect(
        again.store.listItems(hermes!.threadId).find((i) => i.id === "delegated:1"),
      ).toMatchObject({ state: "failed" });
    } finally {
      await again.asyncCleanup();
    }
  });

  it("opens Hermes's conversation, keeps bots out of the threads, and makes a bot", async () => {
    const app = await botsApp();
    try {
      expect(app.hub.snapshot().bots).toBeUndefined();
      await app.hub.handle(app.client, { type: "bots.open", requestId: "r1" });
      const [hermes] = app.hub.bots.list();
      expect(hermes).toMatchObject({ id: MAIN_BOT, main: true });
      expect(app.store.getThread(hermes!.threadId)).toMatchObject({
        bot: MAIN_BOT,
        agentId: "hermes",
      });
      expect(app.hub.snapshot().bots?.map((b) => b.name)).toEqual(["Hermes"]);
      await app.hub.handle(app.client, {
        type: "bot.create",
        requestId: "r2",
        name: "Nova",
        shape: "etoile4",
        color: "bleu",
      });
      const nova = app.hub.bots.list().find((b) => b.name === "Nova")!;
      expect(app.seen).toContainEqual(expect.objectContaining({ type: "bots" }));
      await app.hub.bots.ready(nova.threadId);
      await app.hub.handle(app.client, {
        type: "bot.update",
        requestId: "r-veille",
        botId: nova.id,
        personality: "Fait la veille.",
      });
      expect(app.hub.bots.get(nova.id)?.personality).toBe("Fait la veille.");
      await app.hub.handle(app.client, { type: "bot.delete", requestId: "r3", botId: nova.id });
      expect(app.hub.bots.get(nova.id)).toBeUndefined();
      expect(app.store.getThread(nova.threadId)).toBeUndefined();
    } finally {
      await app.asyncCleanup();
    }
  });

  it(
    "tracks unread state for bot conversations across replies, opening, manual toggle and project markRead",
    { timeout: 60_000 },
    async () => {
      const app = await botsApp();
      try {
        await app.hub.handle(app.client, { type: "bots.open", requestId: "r1" });
        const [hermes] = app.hub.bots.list();
        expect(app.store.getThread(hermes!.threadId)?.unread).toBeFalsy();
        await app.hub.handle(app.client, {
          type: "bot.create",
          requestId: "r2",
          name: "Nova",
          shape: "etoile4",
          color: "bleu",
        });
        const nova = app.hub.bots.list().find((b) => b.name === "Nova")!;
        await app.hub.bots.ready(nova.threadId);
        // Newly created bots are read until they say something while no window shows them.
        expect(app.store.getThread(nova.threadId)?.unread).toBeFalsy();

        // A reply with no window open on the bot marks its conversation unread.
        await app.hub.handle(app.client, {
          type: "bot.update",
          requestId: "r-perm",
          botId: nova.id,
          permission: "full",
        });
        await app.hub.handle(app.client, {
          type: "thread.send",
          threadId: nova.threadId,
          text: "Dis bonjour",
        });
        await app.hub.whenIdle(nova.threadId);
        expect(app.store.getThread(nova.threadId)?.unread).toBe(true);

        // Marking the « Discussions » project read leaves bots' unread status untouched.
        const discussionsId = app.store.getThread(nova.threadId)!.projectId;
        await app.hub.handle(app.client, { type: "project.markRead", projectId: discussionsId });
        expect(app.store.getThread(nova.threadId)?.unread).toBe(true);

        // Opening the conversation marks it read; replying while open keeps it read.
        await app.hub.handle(app.client, { type: "thread.open", threadId: nova.threadId });
        expect(app.store.getThread(nova.threadId)?.unread).toBeFalsy();
        await app.hub.handle(app.client, {
          type: "thread.send",
          threadId: nova.threadId,
          text: "Encore",
        });
        await app.hub.whenIdle(nova.threadId);
        expect(app.store.getThread(nova.threadId)?.unread).toBeFalsy();

        // Leaving, then manually marking unread and read through bot.update works reliably.
        await app.hub.handle(app.client, { type: "thread.leave", threadId: nova.threadId });
        await app.hub.handle(app.client, {
          type: "bot.update",
          requestId: "r-u1",
          botId: nova.id,
          unread: true,
        });
        expect(app.store.getThread(nova.threadId)?.unread).toBe(true);
        await app.hub.handle(app.client, {
          type: "bot.update",
          requestId: "r-u2",
          botId: nova.id,
          unread: false,
        });
        expect(app.store.getThread(nova.threadId)?.unread).toBeFalsy();

        // Writing in a conversation marked unread clears unread immediately.
        await app.hub.handle(app.client, {
          type: "bot.update",
          requestId: "r-u3",
          botId: nova.id,
          unread: true,
        });
        expect(app.store.getThread(nova.threadId)?.unread).toBe(true);
        await app.hub.handle(app.client, { type: "thread.open", threadId: nova.threadId });
        await app.hub.handle(app.client, {
          type: "bot.update",
          requestId: "r-u4",
          botId: nova.id,
          unread: true,
        });
        expect(app.store.getThread(nova.threadId)?.unread).toBe(true);
        await app.hub.handle(app.client, {
          type: "thread.send",
          threadId: nova.threadId,
          text: "Je réponds",
        });
        expect(app.store.getThread(nova.threadId)?.unread).toBeFalsy();
        await app.hub.whenIdle(nova.threadId);
        expect(app.store.getThread(nova.threadId)?.unread).toBeFalsy();
      } finally {
        await app.asyncCleanup();
      }
    },
  );

  // Two agents to start, and one to stop: as long as the mission below may take on Windows.
  it(
    "stops a bot at work to delete it, and tells the bot that waited on it",
    { timeout: 60_000 },
    async () => {
      const app = await botsApp();
      try {
        await app.hub.handle(app.client, { type: "bots.open", requestId: "r1" });
        const [hermes] = app.hub.bots.list();
        await app.hub.handle(app.client, {
          type: "bot.create",
          requestId: "r2",
          name: "Nova",
          shape: "etoile4",
          color: "bleu",
        });
        const nova = app.hub.bots.list().find((b) => b.name === "Nova")!;
        await app.hub.bots.ready(nova.threadId);
        // Hermes gives it a mission: its turn asks before acting, and waits for the answer.
        await app.hub.handle(app.client, {
          type: "thread.send",
          threadId: hermes!.threadId,
          text: '/outil send_to_bot {"bot":"Nova","message":"Range mes dossiers."}',
        });
        const asks = () =>
          app.store.listItems(nova.threadId).some((i) => i.kind === "permission" && !i.outcome);
        await expect.poll(asks, { timeout: 20_000 }).toBe(true);
        expect(app.store.getThread(nova.threadId)?.status).not.toBe("idle");
        await app.hub.handle(app.client, { type: "bot.delete", requestId: "r3", botId: nova.id });
        expect(app.seen).toContainEqual({ type: "done", requestId: "r3" });
        expect(app.hub.bots.get(nova.id)).toBeUndefined();
        expect(app.store.getThread(nova.threadId)).toBeUndefined();
        expect(app.cli.calls).toContainEqual(["profile", "delete", "nova", "--yes"]);
        expect(app.cli.profiles.has("nova")).toBe(false);
        // The mission did not end: its card says so, and Hermes is told.
        const told = app.store.listItems(hermes!.threadId);
        expect(told.find((i) => i.kind === "delegated")).toMatchObject({
          botId: nova.id,
          state: "failed",
        });
        expect(told.findLast((i) => i.kind === "user")).toMatchObject({
          from: "bot",
          fromBot: nova.id,
          text: expect.stringContaining("Nova n'a pas pu finir"),
        });
      } finally {
        await app.asyncCleanup();
      }
    },
  );

  it(
    "lets Hermes make a bot and give it a mission whose answer comes back",
    { timeout: 60_000 },
    async () => {
      const app = await botsApp();
      try {
        await app.hub.handle(app.client, { type: "bots.open", requestId: "r1" });
        const [hermes] = app.hub.bots.list();
        // Hermes's tools, through MoonAgentic's bridge in his conversation.
        await app.hub.handle(app.client, {
          type: "thread.send",
          threadId: hermes!.threadId,
          text: "/mcp-outils",
        });
        await expect
          .poll(() => said(app.store, hermes!.threadId), { timeout: 20_000 })
          .toContain("create_bot");
        expect(said(app.store, hermes!.threadId)).toContain("send_to_bot");
        await expect
          .poll(() => app.store.getThread(hermes!.threadId)?.status, { timeout: 20_000 })
          .toBe("idle");
        await app.hub.handle(app.client, {
          type: "thread.send",
          threadId: hermes!.threadId,
          text: '/outil create_bot {"name":"Nova","job":"faire la veille","rule":"ne rien publier","accesses":["web"]}',
        });
        const state = () => {
          const bot = app.hub.bots.list().find((b) => b.name === "Nova");
          return bot ? (bot.setup?.state ?? "ready") : "none";
        };
        await expect.poll(state, { timeout: 20_000 }).toBe("ready");
        const nova = app.hub.bots.list().find((b) => b.name === "Nova")!;
        expect(nova.personality).toBe("Faire la veille. Sa règle : ne rien publier.");
        await expect
          .poll(() => app.store.getThread(hermes!.threadId)?.status, { timeout: 20_000 })
          .toBe("idle");
        expect(app.store.listItems(hermes!.threadId)).toContainEqual(
          expect.objectContaining({ kind: "botMade", botId: nova.id }),
        );
        // The mission: Nova lists its own tools, and its answer goes back to Hermes.
        await app.hub.handle(app.client, {
          type: "thread.send",
          threadId: hermes!.threadId,
          text: '/outil send_to_bot {"bot":"Nova","message":"/mcp-outils"}',
        });
        await expect
          .poll(() => said(app.store, nova.threadId), { timeout: 30_000 })
          .toContain("send_to_bot");
        expect(said(app.store, nova.threadId)).not.toContain("create_bot");
        expect(app.store.listItems(nova.threadId).find((i) => i.kind === "user")).toMatchObject({
          from: "bot",
          fromBot: MAIN_BOT,
          text: "/mcp-outils",
        });
        await expect
          .poll(
            () =>
              app.store
                .listItems(hermes!.threadId)
                .find((i) => i.kind === "user" && i.from === "bot" && i.fromBot === nova.id),
            { timeout: 30_000 },
          )
          .toBeTruthy();
        await expect
          .poll(() => app.store.listItems(hermes!.threadId).find((i) => i.kind === "delegated"), {
            timeout: 20_000,
          })
          .toMatchObject({ botId: nova.id, state: "done" });
        expect(app.store.listItems(nova.threadId).find((i) => i.kind === "agent")).toMatchObject({
          sentTo: MAIN_BOT,
        });
        // Bots' conversations are not threads of « Discussions ».
        const search = app.hub.bots.list().map((b) => b.threadId);
        expect(search).toHaveLength(2);
      } finally {
        await app.asyncCleanup();
      }
    },
  );
});

describe("files sent to a bot", () => {
  it("keeps a sent file's name, without folders, hidden dots or forbidden characters", () => {
    expect(receivedName("vacances.mov")).toBe("vacances.mov");
    expect(receivedName("../../etc/passwd")).toBe("passwd");
    expect(receivedName("C:\\Users\\x\\rapport final.pdf")).toBe("rapport final.pdf");
    expect(receivedName(".env")).toBe("env");
    expect(receivedName('a<b>:c"d|e?f*.txt')).toBe("a_b__c_d_e_f_.txt");
    expect(receivedName("  ")).toBe("fichier");
    expect(receivedName(`${"x".repeat(300)}.jpeg`)).toHaveLength(120);
    expect(receivedName(`${"x".repeat(300)}.jpeg`).endsWith(".jpeg")).toBe(true);
  });

  it("writes it in the bot's folder, under « Reçus », and never over another", async () => {
    const app = await botsApp();
    try {
      await app.hub.handle(app.client, { type: "bots.open", requestId: "r1" });
      const [hermes] = app.hub.bots.list();
      const send = (body: string, name: string, botId = hermes!.id, token = "jeton") =>
        fetch(`${app.url}/api/bots/${encodeURIComponent(botId)}/files`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "x-file-name": encodeURIComponent(name) },
          body,
        });
      const first = await send("première", "Vidéo du jardin.mov");
      expect(first.status).toBe(201);
      expect(await first.json()).toEqual({
        path: "Reçus/Vidéo du jardin.mov",
        name: "Vidéo du jardin.mov",
        size: Buffer.byteLength("première"),
      });
      const second = await send("seconde", "Vidéo du jardin.mov");
      expect(await second.json()).toMatchObject({ path: "Reçus/Vidéo du jardin (2).mov" });
      const folder = app.hub.bots.folder(hermes!);
      expect(readFileSync(path.join(folder, "Reçus", "Vidéo du jardin.mov"), "utf8")).toBe(
        "première",
      );
      expect(readFileSync(path.join(folder, "Reçus", "Vidéo du jardin (2).mov"), "utf8")).toBe(
        "seconde",
      );
      // Its library shows them, and nothing of a file still on its way.
      expect(
        listFiles(folder)
          .map((f) => f.path)
          .sort(),
      ).toEqual(["Reçus/Vidéo du jardin (2).mov", "Reçus/Vidéo du jardin.mov"]);
      expect((await send("x", "a.txt", "absent")).status).toBe(404);
      expect((await send("x", "a.txt", hermes!.id, "faux")).status).toBe(401);
    } finally {
      await app.asyncCleanup();
    }
  });
});

// A bot as the protocol carries it, for the type checker only.
export type _Bot = Bot;
