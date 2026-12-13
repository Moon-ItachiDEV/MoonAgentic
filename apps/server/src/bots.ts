// Bots: Hermes agents made in MoonAgentic. Each is its own Hermes profile
// (`hermes -p <profile> acp`), with its own memory, model, personality (SOUL.md), accesses
// (`platform_toolsets`, in its conversation as in its routines) and routines (Hermes's cron
// jobs of that profile). Hermes himself, the one on Discord, is the main bot: the default
// profile, left as it is set up, with his skills and his memory. The other bots use his skills
// too (`skills.external_dirs`).
//
// Each bot talks in a thread of the Hermes agent kept out of the lists of threads. A bot gives
// another a mission with `send_to_bot`: the message lands in that bot's conversation
// (« Message de … »), and its answer goes back by itself (« Envoyé à … »).
//
// Checked against Hermes Agent's documentation and source, as of Hermes 0.23.4: profiles.md,
// cron.md, hermes_cli/subcommands/profile.py, cron.py and config.py, cron/jobs.py (jobs.json,
// output/<job>/*.md), cron/scheduler.py (the run document), gateway/response_filters.py (a run
// that says nothing), gateway/run_profile_reconcile.py (the running gateway takes a new profile
// and its routines without a restart), toolsets.py and tools_config.py (`platform_toolsets`),
// agent/skill_utils.py (`skills.external_dirs`) and agent/review_signals.py (the review).
// Hermes writes its files as text: under Windows their lines end with « \r\n ».
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BOT_ACCESSES,
  BOT_COLORS,
  BOT_NAME_MAX,
  BOT_PERSONALITY_MAX,
  BOT_SHAPES,
  type Bot,
  type BotAccess,
  type BotColor,
  type BotFile,
  type BotRoutine,
  type BotRoutineRun,
  type BotShape,
  type BotTemplate,
  type Item,
  type PermissionMode,
  type ServerMessage,
  type Thread,
} from "@moonagentic/protocol";
import { saysNothing } from "./bot-silence.ts";
import {
  DR_EGGBOT,
  DR_EGGBOT_ACCESSES,
  DR_EGGBOT_COLOR,
  DR_EGGBOT_NAME,
  DR_EGGBOT_PERSONALITY,
  DR_EGGBOT_ROUTINES,
  DR_EGGBOT_SHAPE,
  DR_EGGBOT_SKILLS,
  DR_EGGBOT_SUGGESTION,
  DR_EGGBOT_TEMPLATE,
} from "./eggbot.ts";
import { type HermesRun, type HermesRunner, modelOf, reason, splitModel } from "./hermes-cli.ts";
import { redact } from "./redact.ts";

export { DR_EGGBOT };

const BOTS_SETTING = "bots";
const TEMPLATES_SETTING = "botTemplates";
/** When each bot's routines last wrote something MoonAgentic brought to its conversation. */
const SEEN_SETTING = "botRoutinesSeen";
/** The Hermes profiles MoonAgentic made itself: the only ones it writes in, and deletes. */
const MADE_SETTING = "botProfilesMade";
/** Default bots already added once (so deleting one never brings it back on the next restart). */
export const SEEDED_DEFAULTS_SETTING = "botsSeededDefaults";
/** Initial routines and skills waiting on a bot's Hermes profile setup (preserved across retry). */
const PENDING_SETUP_SETTING = "botPendingSetup";
/** The id of Hermes himself among the bots. */
export const MAIN_BOT = "hermes";
/** Valid Hermes skill folder slug (`skills/<name>/SKILL.md`), safe across OSes. */
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_SKILL_CHARS = 20_000;
const SILENT_RULE_RE = /\b(?:SILENT|NO[_ ]REPLY)\b/i;

export interface BotSkillSpec {
  name: string;
  description?: string | undefined;
  content: string;
}

interface PendingBotSetup {
  routines?: NonNullable<BotTemplate["routines"]>;
  skills?: BotSkillSpec[];
}

const COMMAND_MS = 60_000;
/** How many profile names in a row may be someone else's before a bot's making gives up. */
const MAX_PROFILE_TRIES = 20;
/** `hermes profile create` may wait for the running gateway to serve the new profile. */
const CREATE_MS = 180_000;
/**
 * How long a look at the fleet waits for a bot still being made, within the 30 s Hermes gives a
 * tool's call: its playbook has Dr EggBot check a bot right after asking for it, and one still
 * being made has no routine yet.
 */
const MAKING_WAIT_MS = 20_000;
/** How often the routines' outputs are looked for. */
export const ROUTINES_EVERY_MS = 60_000;
/** Turns bots give each other without the user writing in between: a loop stops there. */
export const MAX_BOT_HOPS = 6;
/** The runs of a routine listed under « Historique des exécutions ». */
const MAX_RUNS = 20;
/** The files listed in a bot's « Bibliothèque ». */
const MAX_FILES = 200;
const MAX_FILE_DEPTH = 4;
/** What a routine's run brings to the conversation, at most. */
const MAX_ROUTINE_TEXT = 20_000;
/** Why a run failed, at most: the last line of an error can be long. */
const MAX_REASON = 300;
/** What Hermes writes in a run's document where the answer goes, when there was none. */
const NO_ANSWER = "(No response generated)";
/** The first line by which a bot says itself that its run failed (cron/scheduler.py). */
const SAID_FAILED = "[CRON_FAILURE]";
/** Names Hermes keeps for itself: never a profile's (hermes_cli/profiles.py and its commands). */
const RESERVED_PROFILES = new Set([
  "hermes",
  "default",
  "test",
  "tmp",
  "root",
  "sudo",
  "chat",
  "model",
  "gateway",
  "setup",
  "whatsapp",
  "login",
  "logout",
  "status",
  "cron",
  "doctor",
  "dump",
  "config",
  "pairing",
  "skills",
  "tools",
  "mcp",
  "connectors",
  "sessions",
  "insights",
  "version",
  "update",
  "uninstall",
  "profile",
  "plugins",
  "acp",
]);
/** Each access, as Hermes's toolsets. MoonAgentic's own tools come through its bridge. */
const ACCESS_TOOLSETS: Record<Exclude<BotAccess, "moonagentic">, string[]> = {
  terminal: ["terminal", "code_execution"],
  files: ["file"],
  web: ["web"],
  browser: ["browser"],
  computer: ["computer_use"],
};
/** What every bot keeps: its skills, its notes, its memory, its past conversations, images. */
const BASE_TOOLSETS = ["skills", "todo", "memory", "session_search", "vision", "delegation"];
/** A new bot's accesses, as the sheet makes it. */
export const DEFAULT_ACCESSES: BotAccess[] = ["terminal", "files", "web", "browser", "moonagentic"];

/** The bots one can start from, as the « Modèles de bots » sheet lists them. */
export const BUILTIN_TEMPLATES: BotTemplate[] = [
  DR_EGGBOT_TEMPLATE,
  {
    id: "veille",
    name: "Veille",
    shape: "etoile4",
    color: "bleu",
    description: "Surveille tes sujets et te prévient quand ça bouge.",
    personality:
      "Fait la veille sur les sujets que je lui donne et me prévient quand un post compte vraiment, avec le lien et une phrase. Reste silencieux quand il n'y a rien d'important.",
    accesses: ["web", "browser", "files", "moonagentic"],
    builtin: true,
  },
  {
    id: "rangement",
    name: "Rangement",
    shape: "carre",
    color: "vert",
    description: "Trie tes téléchargements et tes dossiers.",
    personality:
      "Range mes dossiers et garde le PC propre. Ne supprime jamais rien sans me le demander : les doublons sont mis de côté.",
    accesses: ["files", "terminal"],
    routines: [
      {
        name: "Rangement du soir",
        schedule: "0 22 * * *",
        instruction:
          "Trie le dossier Téléchargements : range chaque fichier dans le bon dossier et mets les doublons de côté dans un dossier « Doublons ». Ne supprime rien. Écris en une ligne ce que tu as rangé.",
      },
    ],
    builtin: true,
  },
  {
    id: "resume-matin",
    name: "Résumé du matin",
    shape: "soleil",
    color: "ambre",
    description: "T'écrit chaque matin ce qui compte.",
    personality:
      "M'écrit chaque matin un résumé court de ce qui compte pour ma journée, dix lignes au plus.",
    accesses: ["web", "files", "moonagentic"],
    routines: [
      {
        name: "Résumé du matin",
        schedule: "0 7 * * *",
        instruction:
          "Écris-moi un résumé court de ce qui compte aujourd'hui : l'actualité de mes sujets et ce qui m'attend. Dix lignes au plus.",
      },
    ],
    builtin: true,
  },
  {
    id: "relecteur",
    name: "Relecteur",
    shape: "hexa",
    color: "violet",
    description: "Relit tes PR et lance les tests.",
    personality:
      "Relit mes pull requests, lance les tests et me dit en quelques lignes ce qui doit changer avant de fusionner.",
    accesses: ["terminal", "files", "web", "moonagentic"],
    builtin: true,
  },
];

/** Text without case or accents, so « zephyr » finds « Zéphyr ». */
const fold = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const cap = (text: string): string => (text ? text[0]!.toUpperCase() + text.slice(1) : text);
/** The first sentence of a text, for a line under a name. */
export const firstSentence = (text: string): string =>
  (text.split(/(?<=[.!?])\s|\n/)[0] ?? "").trim();

/**
 * A Hermes profile name for a bot: lowercase letters, digits and dashes, starting with a
 * letter or a digit (Hermes's `^[a-z0-9][a-z0-9_-]{0,63}$`), never one Hermes keeps for itself
 * nor one already taken.
 */
export function profileFor(name: string, taken: ReadonlySet<string>): string {
  const base =
    fold(name)
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "bot";
  const stem = RESERVED_PROFILES.has(base) ? `bot-${base}` : base;
  let id = stem;
  for (let n = 2; taken.has(id) || RESERVED_PROFILES.has(id); n += 1) id = `${stem}-${n}`;
  return id;
}

/** A name no other bot has: « Nova », else « Nova 2 », « Nova 3 »… */
export function freeName(name: string, bots: readonly Pick<Bot, "id" | "name">[], self?: string) {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, BOT_NAME_MAX);
  const taken = (n: string) => bots.some((b) => b.id !== self && fold(b.name) === fold(n));
  if (!taken(clean)) return clean;
  for (let n = 2; ; n += 1) {
    const next = `${clean.slice(0, BOT_NAME_MAX - String(n).length - 1)} ${n}`;
    if (!taken(next)) return next;
  }
}

/** The toolsets of a bot's profile for its accesses, as Hermes's `platform_toolsets` takes them. */
export function toolsetsFor(accesses: readonly BotAccess[]): string[] {
  return [
    ...BASE_TOOLSETS,
    ...accesses.flatMap((a) => (a === "moonagentic" ? [] : ACCESS_TOOLSETS[a])),
  ];
}

const DAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const MONTHS = [
  "janvier",
  "février",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "août",
  "septembre",
  "octobre",
  "novembre",
  "décembre",
];
const pad = (n: number) => String(n).padStart(2, "0");
const MINUTES_IN = { m: 1, h: 60, d: 24 * 60 };

/**
 * A routine's schedule in words, as the routines' page says it: « Toutes les heures »,
 * « Tous les jours à 07:00 », « Les jours ouvrés à 09:00 », « Chaque lundi à 08:00 ».
 * Hermes's own wording (`schedule_display`) when the schedule is none of these.
 */
export function scheduleWords(schedule: string, display?: string): string {
  const text = schedule.trim().toLowerCase();
  // An interval, which Hermes keeps in minutes whatever was asked: « every 2h » is « every 120m ».
  const every = /^(?:every\s+)?(\d+)\s*(m|min|mins|minutes?|h|hrs?|hours?|d|days?)$/.exec(text);
  if (every) {
    const minutes = Number(every[1]) * MINUTES_IN[every[2]![0] as keyof typeof MINUTES_IN];
    const [n, one, many] =
      minutes % MINUTES_IN.d === 0
        ? [minutes / MINUTES_IN.d, "Tous les jours", "Tous les % jours"]
        : minutes % MINUTES_IN.h === 0
          ? [minutes / MINUTES_IN.h, "Toutes les heures", "Toutes les % heures"]
          : [minutes, "Toutes les minutes", "Toutes les % minutes"];
    return n === 1 ? one : many.replace("%", String(n));
  }
  // Once, at the moment Hermes keeps for it.
  if (/^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}/.test(text)) {
    const at = new Date(schedule.trim());
    if (!Number.isNaN(at.getTime())) {
      const hour = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
      return `Une fois, le ${at.getDate()} ${MONTHS[at.getMonth()]} à ${hour}`;
    }
  }
  const fields = text.split(/\s+/);
  if (fields.length === 5) {
    const [min, hour, dom, mon, dow] = fields as [string, string, string, string, string];
    const fixedMin = /^\d{1,2}$/.test(min);
    if (dom === "*" && mon === "*") {
      if (hour === "*" && fixedMin && dow === "*") {
        return min === "0" ? "Toutes les heures" : `Toutes les heures, à la minute ${min}`;
      }
      const step = /^\*\/(\d+)$/.exec(hour);
      if (step && fixedMin && dow === "*") return `Toutes les ${step[1]} heures`;
      const minStep = /^\*\/(\d+)$/.exec(min);
      if (minStep && hour === "*" && dow === "*") return `Toutes les ${minStep[1]} minutes`;
      if (/^\d{1,2}$/.test(hour) && fixedMin) {
        const at = `${pad(Number(hour))}:${pad(Number(min))}`;
        if (dow === "*") return `Tous les jours à ${at}`;
        if (dow === "1-5") return `Les jours ouvrés à ${at}`;
        if (dow === "0,6" || dow === "6,0" || dow === "6-7") return `Le week-end à ${at}`;
        if (/^[0-7]$/.test(dow)) return `Chaque ${DAYS[Number(dow) % 7]} à ${at}`;
        const list = dow.split(",");
        if (list.every((d) => /^[0-7]$/.test(d))) {
          return `Le ${list.map((d) => DAYS[Number(d) % 7]).join(", ")} à ${at}`;
        }
      }
    }
    if (dom !== "*" && /^\d{1,2}$/.test(dom) && mon === "*" && /^\d{1,2}$/.test(hour) && fixedMin) {
      return `Le ${dom} de chaque mois à ${pad(Number(hour))}:${pad(Number(min))}`;
    }
  }
  return display?.trim() || schedule;
}

/** A job as Hermes keeps it in `cron/jobs.json`: only what the routines' pages show. */
interface CronJob {
  id: string;
  name?: string;
  prompt?: string;
  schedule?: unknown;
  schedule_display?: string;
  enabled?: boolean;
  state?: string;
  paused_at?: unknown;
  next_run_at?: string | null;
}

/**
 * A job's schedule as Hermes takes one back (cron/jobs.py, `parse_schedule`): its cron fields, the
 * moment a one-shot runs at, or its interval (« every 120m »).
 */
const scheduleOf = (job: CronJob): string => {
  const s = job.schedule;
  if (typeof s === "string") return s;
  if (s && typeof s === "object") {
    const record = s as Record<string, unknown>;
    for (const key of ["expr", "run_at", "display"]) {
      if (typeof record[key] === "string") return record[key] as string;
    }
  }
  return job.schedule_display ?? "";
};

/** The jobs of a profile's `cron/jobs.json`; none when it is not there yet. */
export function readJobs(home: string): CronJob[] {
  const file = path.join(home, "cron", "jobs.json");
  if (!existsSync(file)) return [];
  const data: unknown = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  const raw =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as { jobs?: unknown }).jobs
      : data;
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object"
      ? Object.entries(raw as Record<string, unknown>).map(([k, v]) =>
          v && typeof v === "object" ? { id: k, ...(v as object) } : undefined,
        )
      : [];
  return list.filter(
    (j): j is CronJob => !!j && typeof j === "object" && typeof (j as CronJob).id === "string",
  );
}

/** The time a run's document was written, from its name (`2026-11-30_07-00-03.md`), local. */
export function runTime(file: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})\.md$/.exec(file);
  if (!m) return undefined;
  const [, y, mo, d, h, mi, s] = m.map(Number) as number[];
  return new Date(y!, mo! - 1, d, h, mi, s).getTime();
}

/** Where `count` characters end from `from`, counted as Hermes counts them: an emoji is one. */
function charsEnd(text: string, from: number, count: number): number {
  let at = from;
  for (let n = 0; n < count && at < text.length; n += 1) {
    at += text.codePointAt(at)! > 0xffff ? 2 : 1;
  }
  return at;
}

/**
 * The answer in a run's document. Hermes stamps how long the prompt and the answer are, so a
 * « ## Response » quoted in either is no boundary; a document without the stamps ends with its
 * answer, under its last « ## Response ».
 */
function answerOf(doc: string): string | undefined {
  const prompt = /^\*\*Prompt Characters:\*\* (\d+)\n## Prompt\n\n/m.exec(doc);
  if (prompt) {
    const stamp = /\*\*Response Characters:\*\* (\d+)\n## Response\n\n/y;
    // The prompt, then the empty line Hermes leaves after it.
    stamp.lastIndex = charsEnd(doc, prompt.index + prompt[0].length, Number(prompt[1])) + 2;
    const answer = stamp.exec(doc);
    if (answer) {
      return doc.slice(stamp.lastIndex, charsEnd(doc, stamp.lastIndex, Number(answer[1])));
    }
  }
  const at = doc.lastIndexOf("## Response\n");
  return at >= 0 ? doc.slice(at + "## Response\n".length) : undefined;
}

/** Why a run did not go through: the reason Hermes gives, or the last line of its error. */
function reasonOf(doc: string): string | undefined {
  // An error raised while it ran: its trace, written after the prompt, the error on its last line.
  const head = "\n## Error\n";
  const at = doc.lastIndexOf(head);
  const trace =
    at < 0 ? undefined : /^\n+```\n([\s\S]*?)\n```/.exec(doc.slice(at + head.length))?.[1];
  const error = trace
    ?.split("\n")
    .map((l) => l.trim())
    .findLast(Boolean);
  if (error) return error;
  // Stopped before it ran: Hermes says why on a line of its own.
  const lines = doc.split("\n").map((l) => l.trim());
  const given = lines.find((l) => /^(\*\*Reason:\*\*|\*\*Scanner result:\*\*|Error:)/.test(l));
  if (given) return given.replace(/^\*\*[^*]+\*\*\s*/, "");
  // Or in plain words under its title, when the run did not get as far as its prompt.
  if (doc.includes("\n## Prompt\n")) return undefined;
  return lines.slice(1).find((l) => l && !/^(#|\*\*[^*]+:\*\*)/.test(l));
}

/**
 * What a run wrote, from Hermes's run document (cron/scheduler.py, `run_job`): its answer, or why
 * it did not run. `silent` when the bot chose to say nothing, as Hermes itself decides it.
 */
export function runText(written: string): { text: string; failed: boolean; silent: boolean } {
  // Hermes writes its documents as text: under Windows each of their lines ends with « \r\n ».
  const doc = written.replace(/\r\n?/g, "\n");
  // A run that failed is told by the document, never by a line of its prompt or of its answer:
  // its title says so, or it was stopped before any prompt was made.
  const titled = /^# Cron Job:.*\(FAILED\)$/.test(doc.split("\n", 1)[0] ?? "");
  const answer = titled ? undefined : answerOf(doc);
  let failed = titled || (answer === undefined && /^\*\*Status:\*\* BLOCKED|^Error: /m.test(doc));
  let text = (answer ?? "").trim();
  if (text === NO_ANSWER) text = "";
  if (!failed) {
    // The bot says itself that its run failed, the rest of its answer being why.
    const [first = "", ...rest] = text.split("\n");
    if (first.trimEnd() === SAID_FAILED) {
      failed = true;
      text = rest.join("\n").trim() || "La routine a signalé un échec.";
    }
  }
  if (!text && failed) {
    text = (reasonOf(doc) ?? "La routine n'a pas pu tourner.").slice(0, MAX_REASON);
  }
  const silent = !failed && (!text || saysNothing(text));
  return { text: text.slice(0, MAX_ROUTINE_TEXT), failed, silent };
}

/** A line for the history of runs. */
const runSummary = (doc: string): BotRoutineRun & { at: number } => {
  const { text, failed, silent } = runText(doc);
  const line = (text.split("\n").find((l) => l.trim()) ?? "").replace(/[*_#`>]/g, "").trim();
  return {
    at: 0,
    summary: silent
      ? "Rien d'important"
      : failed
        ? `Échec : ${line}`.slice(0, 80)
        : line.length > 60
          ? `${line.slice(0, 59)}…`
          : line || "Terminée",
    ...(failed ? { failed: true as const } : {}),
    ...(silent ? { silent: true as const } : {}),
  };
};

/** The runs of one job, newest first, from the documents Hermes kept. */
export function readRuns(home: string, jobId: string, max = MAX_RUNS): BotRoutineRun[] {
  const dir = path.join(home, "cron", "output", jobId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((f) => ({ f, at: runTime(f) }))
    .filter((r): r is { f: string; at: number } => r.at !== undefined)
    .sort((a, b) => b.at - a.at)
    .slice(0, max)
    .map(({ f, at }) => {
      try {
        return { ...runSummary(readFileSync(path.join(dir, f), "utf8")), at };
      } catch {
        return { at, summary: "Illisible" };
      }
    });
}

/** A job as the routines' pages show it. */
function revisionOfJob(job: CronJob) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        job.id,
        job.name,
        job.schedule,
        job.prompt,
        job.enabled,
        job.state,
        job.paused_at,
      ]),
    )
    .digest("hex");
}
export function routineOf(home: string, job: CronJob): BotRoutine {
  const schedule = scheduleOf(job);
  const paused = job.enabled === false || job.state === "paused" || !!job.paused_at;
  const next = job.next_run_at ? Date.parse(job.next_run_at) : Number.NaN;
  return {
    id: job.id,
    name: job.name?.trim() || job.id,
    schedule,
    when: scheduleWords(schedule, job.schedule_display),
    instruction: job.prompt ?? "",
    active: !paused && job.state !== "completed",
    ...(!paused && Number.isFinite(next) ? { next } : {}),
    runs: readRuns(home, job.id),
  };
}

/** The files a bot wrote in its folder, newest first. */
export function listFiles(folder: string): BotFile[] {
  const files: BotFile[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > MAX_FILE_DEPTH) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile()) {
        try {
          const s = statSync(full);
          files.push({
            path: path.relative(folder, full).split(path.sep).join("/"),
            size: s.size,
            at: s.mtimeMs,
          });
        } catch {
          // gone meanwhile
        }
      }
    }
  };
  walk(folder, 0);
  return files.sort((a, b) => b.at - a.at).slice(0, MAX_FILES);
}

/** A file of the bot's folder by its path in the list; never one outside it. */
/** Where the files the user sends to a bot land, in its folder. */
export const RECEIVED_FOLDER = "Reçus";

/**
 * A received file's name, kept as it came where it can be: no folder in it, nothing a
 * system refuses in a name, not hidden, not too long.
 */
export function receivedName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? "")
    // oxlint-disable-next-line no-control-regex
    .replace(/[<>:"|?*\u0000-\u001f]/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .trim();
  if (!base) return "fichier";
  if (base.length <= 120) return base;
  const ext = path.extname(base).slice(0, 12);
  return base.slice(0, 120 - ext.length) + ext;
}

/** `name` in `dir`, or « name (2).ext » when that one is taken. */
export function freeFile(dir: string, name: string): string {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  for (let n = 2; existsSync(candidate); n++) candidate = path.join(dir, `${stem} (${n})${ext}`);
  return candidate;
}

export function fileInside(folder: string, relative: string): string | undefined {
  if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/).includes("..")) {
    return undefined;
  }
  try {
    const root = realpathSync(folder);
    const real = realpathSync(path.join(folder, relative));
    const inside = path.relative(root, real);
    if (
      !inside ||
      inside === ".." ||
      inside.startsWith(`..${path.sep}`) ||
      path.isAbsolute(inside)
    ) {
      return undefined;
    }
    return statSync(real).isFile() ? real : undefined;
  } catch {
    return undefined;
  }
}

/** What a bot tool was given, read. */
const text = (input: Record<string, unknown>, key: string, max: number, need = false) => {
  const value = input[key];
  if (value === undefined || value === null || value === "") {
    if (need) throw new Error(`« ${key} » est requis.`);
    return undefined;
  }
  if (typeof value !== "string" || value.length > max) {
    throw new Error(`« ${key} » doit être un texte d'au plus ${max} caractères.`);
  }
  const trimmed = value.trim();
  if (need && !trimmed) throw new Error(`« ${key} » est requis.`);
  return trimmed || undefined;
};

export interface BotsHost {
  getSetting<T>(key: string, fallback: T): T;
  setSetting(key: string, value: unknown): void;
  broadcast(message: ServerMessage): void;
  /** Hermes is installed here: its agent starts. */
  hermesReady(): boolean;
  runner(): HermesRunner | undefined;
  /** The project « Discussions », made when needed, where the bots' conversations are kept. */
  discussions(): { projectId: string; folder: string };
  createThread(input: {
    projectId: string;
    title: string;
    botId: string;
    permissionMode: PermissionMode;
  }): string;
  /** Deletes a bot's conversation, the turn it is in stopped first. */
  deleteThread(threadId: string): Promise<void>;
  thread(id: string): Thread | undefined;
  rename(threadId: string, title: string): void;
  setPermission(threadId: string, mode: PermissionMode): void;
  setModel(threadId: string, model: string): Promise<void>;
  setUnread(threadId: string, unread: boolean): void;
  /** Lets the agent go: its next turn starts it again, with what changed. */
  restartAgent(threadId: string): Promise<void>;
  items(threadId: string): Item[];
  putItem(threadId: string, item: Item): void;
  /**
   * Sends a bot's message to another bot's conversation, or keeps it for after its turn. A
   * mission carries its card (`mission`), which the turn answering it closes.
   */
  deliver(threadId: string, text: string, fromBot: string, context: string, mission?: string): void;
  /** Everything the agent said in the thread's last turn. */
  lastReply(threadId: string): string;
  /** Something came to the conversation: its last line, unread when no one looks. */
  news(threadId: string, summary: string): void;
}

/** What a bot's turn is told before the user's words: who it is, and how it works. */
const botContext = (bot: Bot) =>
  [
    bot.main
      ? "[MoonAgentic] Tu es Hermes, le bot principal de l'utilisateur dans MoonAgentic, ici dans sa page « Bots ». Tu peux créer ou ajuster d'autres bots (create_bot, update_bot, write_bot_skill), auditer et réparer la flotte (audit_bot_routines, read_bot_transcripts, outils routines avec paramètre bot) et confier une mission au bot le mieux placé (list_bots, send_to_bot), puis dire à l'utilisateur à qui tu l'as confiée."
      : bot.builder
        ? `[MoonAgentic] Tu es ${bot.name}, un des bots de l'utilisateur dans MoonAgentic (page « Bots »). Tu conçois, crées et répares directement d'autres bots (create_bot, update_bot, write_bot_skill, outils routines avec paramètre bot), tu audites la flotte (list_bots, audit_bot_routines, read_bot_transcripts), tu peux déléguer (send_to_bot) et publier des interfaces interactives (publish_artifact).`
        : `[MoonAgentic] Tu es ${bot.name}, un des bots de l'utilisateur dans MoonAgentic.`,
    bot.personality.trim() ? `Ton travail et ta façon de faire : ${bot.personality.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n");

/** Told to a bot before another bot's message. */
const fromBotContext = (from: Bot) =>
  `[MoonAgentic] Le message qui suit vient de ${from.name}, un autre bot de l'utilisateur, pas de l'utilisateur lui-même. Fais ce qu'il demande si c'est dans ton travail. Ta réponse lui sera transmise d'elle-même : réponds-lui directement, en quelques phrases.`;

/** Told to a bot before the answer of the bot it gave a mission to. */
const answerContext = (from: Bot) =>
  `[MoonAgentic] Le message qui suit est la réponse de ${from.name}, à qui tu as confié une mission. Dis à l'utilisateur, en une ou deux phrases, ce qui en ressort. Ne réponds pas à ${from.name}, sauf si l'utilisateur l'a demandé.`;

/** The SOUL.md of a bot's profile: who it is, for its routines too. */
const soulOf = (bot: Pick<Bot, "name" | "personality">) =>
  `Tu es ${bot.name}, un des bots Hermes de l'utilisateur, fait dans MoonAgentic. Tu as un seul travail et tu le fais bien.\n\n${bot.personality.trim()}\n\nSois direct : une question d'une ligne a une réponse d'une ligne, et un travail fini un compte rendu court. Écris en français.\n`;

/** Lists installed Hermes skill slugs in `<home>/skills/<slug>/SKILL.md`, sorted alphabetically. */
export function readProfileSkills(home: string): string[] {
  const root = path.join(home, "skills");
  if (!existsSync(root)) return [];
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && SKILL_NAME_RE.test(e.name))
      .filter((e) => existsSync(path.join(root, e.name, "SKILL.md")))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/** Formats and writes `<home>/skills/<name>/SKILL.md`, wrapping valid YAML frontmatter if omitted. */
export function writeProfileSkill(
  home: string,
  skill: BotSkillSpec,
): { file: string; updated: boolean } {
  const name = skill.name.trim().toLowerCase();
  if (!SKILL_NAME_RE.test(name)) {
    throw new Error(
      "Le nom du skill doit être en minuscules avec tirets (a-z, 0-9, « - », 64 caractères max).",
    );
  }
  const trimmed = skill.content.trim();
  if (!trimmed || trimmed.length > MAX_SKILL_CHARS) {
    throw new Error(`Le contenu du skill doit faire entre 1 et ${MAX_SKILL_CHARS} caractères.`);
  }
  let body = `${trimmed}\n`;
  if (!/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(trimmed)) {
    const desc = (skill.description?.trim() || firstSentence(trimmed) || `Skill ${name}`)
      .replace(/[\r\n]+/g, " ")
      .slice(0, 240);
    body = `---\nname: ${name}\ndescription: ${JSON.stringify(desc)}\n---\n\n${trimmed}\n`;
  }
  const dir = path.join(home, "skills", name);
  const file = path.join(dir, "SKILL.md");
  const updated = existsSync(file);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, body);
  return { file, updated };
}

export class Bots {
  private readonly host: BotsHost;
  /** Each profile's folder (`HERMES_HOME`), once Hermes said it. */
  private readonly homes = new Map<string, string>();
  /** A bot whose profile is being made. */
  private readonly making = new Map<string, Promise<void>>();
  /** The profile each bot being made is asking Hermes about, by bot id. */
  private readonly claims = new Map<string, string>();
  /** A bot being deleted. */
  private readonly removing = new Set<string>();
  /** Turns bots gave each conversation since the user last wrote in it. */
  private readonly hops = new Map<string, number>();
  /** The routines' names, as last read, for what their runs bring. */
  private readonly jobNames = new Map<string, string>();
  private timer: NodeJS.Timeout | undefined;
  private polling = false;
  private closed = false;
  private readonly makingWaitMs: number;

  constructor(host: BotsHost, options: { pollMs?: number; makingWaitMs?: number } = {}) {
    this.host = host;
    this.makingWaitMs = options.makingWaitMs ?? MAKING_WAIT_MS;
    const every = options.pollMs ?? ROUTINES_EVERY_MS;
    if (every > 0) {
      this.timer = setInterval(() => void this.pollRoutines(), every);
      this.timer.unref();
    }
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
  }

  private saved(): Bot[] {
    const bots = this.host.getSetting<Bot[]>(BOTS_SETTING, []);
    return Array.isArray(bots) ? bots : [];
  }

  private save(bots: Bot[]): void {
    this.host.setSetting(BOTS_SETTING, bots);
    this.host.broadcast({ type: "bots", bots: this.view(bots) });
  }

  /** As the page shows them: Hermes first, then the others as they were made. */
  private view(bots: Bot[]): Bot[] {
    return [...bots].sort(
      (a, b) => Number(!!b.main) - Number(!!a.main) || a.createdAt - b.createdAt,
    );
  }

  private change(id: string, patch: (bot: Bot) => Bot): Bot {
    const bots = this.saved();
    const at = bots.findIndex((b) => b.id === id);
    if (at < 0) throw new Error("Ce bot n'existe plus.");
    const next = patch(bots[at]!);
    bots[at] = next;
    this.save(bots);
    return next;
  }

  /** Every bot, Hermes first. */
  list(): Bot[] {
    return this.view(this.saved());
  }

  /**
   * The bots as the page opens them: Hermes and Dr EggBot added once when Hermes is found
   * installed, each bot given its conversation back if it lost it.
   */
  ensure(): Bot[] {
    let bots = this.saved();
    let changed = false;
    let eggbotToMake: Bot | undefined;
    if (this.host.hermesReady() && !bots.some((b) => b.main)) {
      const { projectId } = this.host.discussions();
      const threadId = this.host.createThread({
        projectId,
        title: "Hermes",
        botId: MAIN_BOT,
        permissionMode: "supervised",
      });
      bots = [
        {
          id: MAIN_BOT,
          name: "Hermes",
          shape: "rond",
          color: "noir",
          profile: "default",
          main: true,
          threadId,
          personality: "",
          accesses: [...BOT_ACCESSES],
          pinned: true,
          notify: true,
          suggestion: "Crée-moi un bot qui ",
          createdAt: Date.now(),
        },
        ...bots,
      ];
      this.met(MAIN_BOT);
      changed = true;
    }
    if (this.host.hermesReady()) {
      const seededRaw = this.host.getSetting<string[]>(SEEDED_DEFAULTS_SETTING, []);
      const seeded = Array.isArray(seededRaw) ? seededRaw : [];
      if (!seeded.includes(DR_EGGBOT)) {
        this.host.setSetting(SEEDED_DEFAULTS_SETTING, [...seeded, DR_EGGBOT]);
        if (!bots.some((b) => b.id === DR_EGGBOT)) {
          const { projectId } = this.host.discussions();
          const name = freeName(DR_EGGBOT_NAME, bots);
          const profile = profileFor(DR_EGGBOT_NAME, new Set(bots.map((b) => b.profile)));
          const threadId = this.host.createThread({
            projectId,
            title: name,
            botId: DR_EGGBOT,
            permissionMode: "supervised",
          });
          eggbotToMake = {
            id: DR_EGGBOT,
            name,
            shape: DR_EGGBOT_SHAPE,
            color: DR_EGGBOT_COLOR,
            profile,
            builder: true,
            threadId,
            personality: DR_EGGBOT_PERSONALITY,
            accesses: [...DR_EGGBOT_ACCESSES],
            pinned: true,
            notify: true,
            suggestion: DR_EGGBOT_SUGGESTION,
            setup: { state: "making" },
            createdAt: Date.now(),
          };
          bots = [...bots, eggbotToMake];
          this.met(DR_EGGBOT);
          changed = true;
        }
      }
    }
    for (const [i, bot] of bots.entries()) {
      if (this.host.thread(bot.threadId)) continue;
      // Its conversation went (the project « Discussions » removed): a new one, empty.
      const { projectId } = this.host.discussions();
      const threadId = this.host.createThread({
        projectId,
        title: bot.name,
        botId: bot.id,
        permissionMode: "supervised",
      });
      bots[i] = { ...bot, threadId };
      changed = true;
    }
    if (changed) this.save(bots);
    if (eggbotToMake) {
      this.setPendingSetup(eggbotToMake.id, { routines: DR_EGGBOT_ROUTINES });
      void this.make(eggbotToMake);
    }
    return this.view(bots);
  }

  get(id: string): Bot | undefined {
    return this.saved().find((b) => b.id === id);
  }

  byThread(threadId: string): Bot | undefined {
    return this.saved().find((b) => b.threadId === threadId);
  }

  /** The bot a tool names: by its id, or by its name without case or accents. */
  private named(ref: string): Bot | undefined {
    const bots = this.saved();
    return bots.find((b) => b.id === ref) ?? bots.find((b) => fold(b.name) === fold(ref));
  }

  /** Where a bot works and keeps what it writes: beside « Discussions », a folder each. */
  folder(bot: Bot): string {
    const folder = path.join(this.botsRoot(), bot.main ? "Hermes" : bot.profile);
    mkdirSync(folder, { recursive: true });
    return folder;
  }

  private botsRoot(): string {
    return path.join(path.dirname(this.host.discussions().folder), "Bots");
  }

  /** The folder of a profile holds files: a deleted bot's, kept for the user. */
  private folderUsed(profile: string): boolean {
    try {
      return readdirSync(path.join(this.botsRoot(), profile)).length > 0;
    } catch {
      return false;
    }
  }

  /** How a bot's agent starts: its own profile, before the command. */
  launchArgs(threadId: string, args: string[]): string[] {
    const bot = this.byThread(threadId);
    if (!bot || bot.main) return args;
    return ["-p", bot.profile, ...args];
  }

  /** What a bot's turn is told before the user's words. */
  context(threadId: string): string | undefined {
    const bot = this.byThread(threadId);
    return bot ? botContext(bot) : undefined;
  }

  /** The user wrote in a bot's conversation: bots may talk to each other again from there. */
  userSpoke(threadId: string): void {
    this.hops.delete(threadId);
  }

  /** The MoonAgentic tools a bot gets: its routines, other bots when it may, and making bots. */
  bridgeMode(threadId: string): "bot" | "bot-moon" | "bot-main" | undefined {
    const bot = this.byThread(threadId);
    if (!bot) return undefined;
    if (!bot.accesses.includes("moonagentic")) return "bot";
    return bot.main || bot.builder ? "bot-main" : "bot-moon";
  }

  private cli(): HermesRunner {
    const run = this.host.runner();
    if (!run) throw new Error("Hermes n'est pas installé sur cet ordinateur.");
    return run;
  }

  private async hermes(
    profile: string,
    args: string[],
    timeoutMs = COMMAND_MS,
  ): Promise<HermesRun> {
    const full = profile === "default" ? args : ["-p", profile, ...args];
    const done = await this.cli()(full, timeoutMs);
    if (done.code !== 0) throw new Error(`hermes ${args.slice(0, 2).join(" ")} : ${reason(done)}`);
    return done;
  }

  /** The profile's own folder, where its SOUL.md, its config and its cron jobs are. */
  async home(profile: string): Promise<string> {
    const known = this.homes.get(profile);
    if (known) return known;
    const file = (await this.hermes(profile, ["config", "path"])).out
      .trim()
      .split(/\r?\n/)
      .at(-1)
      ?.trim();
    if (!file) throw new Error("Hermes n'a pas dit où est le profil de ce bot.");
    const home = path.dirname(file);
    this.homes.set(profile, home);
    return home;
  }

  /** Makes a bot: its conversation now, its Hermes profile in the background. */
  create(input: {
    name: string;
    shape?: BotShape | undefined;
    color?: BotColor | undefined;
    personality?: string | undefined;
    accesses?: BotAccess[] | undefined;
    suggestion?: string | undefined;
    routines?: BotTemplate["routines"];
    skills?: BotSkillSpec[] | undefined;
    template?: string | undefined;
    builder?: boolean | undefined;
  }): Bot {
    if (!this.host.hermesReady()) {
      throw new Error("Hermes n'est pas installé sur cet ordinateur : installe-le d'abord.");
    }
    const bots = this.ensure();
    const template = input.template
      ? this.templates().find((t) => t.id === input.template)
      : undefined;
    if (input.template && !template) throw new Error("Ce modèle n'existe plus.");
    const name = freeName(input.name, bots);
    if (!name) throw new Error("Donne un nom au bot.");
    const profile = profileFor(name, new Set(bots.map((b) => b.profile)));
    const id = randomUUID();
    const { projectId } = this.host.discussions();
    const threadId = this.host.createThread({
      projectId,
      title: name,
      botId: id,
      permissionMode: "supervised",
    });
    const personality = (input.personality ?? template?.personality ?? "").trim();
    const shape = input.shape ?? template?.shape ?? unusedShape(bots);
    const color = input.color ?? template?.color ?? unusedColor(bots);
    const builder = input.builder || template?.builder ? (true as const) : undefined;
    const rawSuggestion = input.suggestion ?? template?.suggestion ?? firstSentence(personality);
    const suggestion = rawSuggestion ? rawSuggestion.replace(/[.!]$/, "") : undefined;
    const bot: Bot = {
      id,
      name,
      shape,
      color,
      profile,
      ...(builder ? { builder } : {}),
      threadId,
      personality,
      accesses: [...new Set(input.accesses ?? template?.accesses ?? DEFAULT_ACCESSES)],
      notify: true,
      ...(suggestion ? { suggestion } : {}),
      setup: { state: "making" },
      createdAt: Date.now(),
    };
    const routines = input.routines ?? template?.routines ?? [];
    const skills = input.skills ?? [];
    this.save([...this.saved(), bot]);
    this.met(id);
    if (routines.length || skills.length) {
      this.setPendingSetup(id, {
        ...(routines.length ? { routines } : {}),
        ...(skills.length ? { skills } : {}),
      });
    }
    void this.make(bot);
    return bot;
  }

  /**
   * From now on, what the bot's routines write is news: said as the bot arrives, so a routine
   * that runs before the next look at the routines is not taken for one of before.
   */
  private met(botId: string): void {
    const seen = this.host.getSetting<Record<string, number>>(SEEN_SETTING, {});
    if (seen[botId] !== undefined) return;
    this.host.setSetting(SEEN_SETTING, { ...seen, [botId]: Date.now() });
  }

  private getPendingSetup(botId: string): PendingBotSetup | undefined {
    const all = this.host.getSetting<Record<string, PendingBotSetup>>(PENDING_SETUP_SETTING, {});
    return all && typeof all === "object" ? all[botId] : undefined;
  }

  private setPendingSetup(botId: string, pending: PendingBotSetup | undefined): void {
    const raw = this.host.getSetting<Record<string, PendingBotSetup>>(PENDING_SETUP_SETTING, {});
    const next = raw && typeof raw === "object" ? { ...raw } : {};
    if (pending && (pending.routines?.length || pending.skills?.length)) {
      next[botId] = pending;
    } else if (next[botId] !== undefined) {
      delete next[botId];
    } else {
      return;
    }
    this.host.setSetting(PENDING_SETUP_SETTING, next);
  }

  /** Makes the bot's Hermes profile, its personality, skills and accesses, then its routines. */
  private make(bot: Bot, explicitRoutines?: NonNullable<BotTemplate["routines"]>): Promise<void> {
    const running = this.making.get(bot.id);
    if (running) return running;
    const pending = this.getPendingSetup(bot.id);
    const routines =
      explicitRoutines ?? pending?.routines ?? (bot.builder ? DR_EGGBOT_ROUTINES : []);
    const skills = pending?.skills ?? [];
    const work = (async () => {
      // Deleted meanwhile: nothing more is made for it, and what was made goes with it.
      const gone = () => !this.get(bot.id);
      try {
        const run = this.cli();
        bot = await this.withOwnProfile(bot);
        this.folder(bot);
        const exists = await this.profileExists(bot.profile);
        if (!exists) {
          const args = ["profile", "create", bot.profile, "--no-alias"];
          const job = firstSentence(bot.personality);
          if (job) args.push("--description", job.slice(0, 300));
          const done = await run(args, CREATE_MS);
          if (done.code !== 0) throw new Error(reason(done));
        }
        if (gone()) return;
        await this.writeSoul(bot);
        await this.writeBundledSkills(bot);
        if (skills.length) {
          const home = await this.home(bot.profile);
          for (const skill of skills) {
            try {
              writeProfileSkill(home, skill);
            } catch (error) {
              console.error(`Skill ${skill.name} de ${bot.name} :`, error);
            }
          }
        }
        await this.writeToolsets(bot);
        await this.shareSkills(bot);
        if (gone()) return;
        this.change(bot.id, ({ setup: _setup, ...rest }) => rest);
        const existingNames = routines.length
          ? new Set((await this.routines(bot.id).catch(() => [])).map((r) => fold(r.name)))
          : new Set<string>();
        for (const r of routines) {
          if (existingNames.has(fold(r.name))) continue;
          try {
            await this.createRoutine(bot.id, r, false);
          } catch (error) {
            console.error(`Routine de ${bot.name} :`, error);
          }
        }
        this.setPendingSetup(bot.id, undefined);
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        console.error(`Profil Hermes du bot ${bot.name} :`, why);
        if (this.get(bot.id)) {
          this.change(bot.id, (b) => ({
            ...b,
            setup: { state: "failed", error: why.slice(0, 300) },
          }));
        }
        throw error;
      } finally {
        this.making.delete(bot.id);
        if (gone()) {
          this.setPendingSetup(bot.id, undefined);
          await this.dropProfile(bot.profile);
        }
      }
    })();
    this.making.set(bot.id, work);
    // Said where the bot is used; nothing waits on it here.
    work.catch(() => undefined);
    return work;
  }

  /** The bot once it is made, when that comes soon enough; as it is until then, otherwise. */
  private async onceMade(bot: Bot): Promise<Bot> {
    const running = this.making.get(bot.id);
    if (!running) return bot;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      running.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.makingWaitMs);
        timer.unref();
      }),
    ]);
    clearTimeout(timer);
    return this.get(bot.id) ?? bot;
  }

  private async profileExists(profile: string): Promise<boolean> {
    const done = await this.cli()(["profile", "show", profile], COMMAND_MS);
    return done.code === 0;
  }

  /**
   * The bot under a profile name that is its own. A profile of its name that MoonAgentic did not
   * make is someone's, with its memory and its routines: the bot takes the next name, never its
   * place, and nothing of that profile is written or deleted from here.
   */
  private async withOwnProfile(bot: Bot): Promise<Bot> {
    if (this.host.getSetting<string[]>(MADE_SETTING, []).includes(bot.profile)) return bot;
    /** Names someone else has: a profile MoonAgentic did not make, a folder a deleted bot left. */
    const foreign = new Set<string>();
    /**
     * The other bots' profiles, and those they are asking Hermes about, read when asked: a bot
     * made while Hermes answers may have taken a name since.
     */
    const others = () => {
      const names = new Set(foreign);
      for (const b of this.saved()) if (b.id !== bot.id) names.add(b.profile);
      for (const [id, asked] of this.claims) if (id !== bot.id) names.add(asked);
      return names;
    };
    let profile = bot.profile;
    try {
      for (let tries = 0; ; tries += 1) {
        if (others().has(profile)) profile = profileFor(bot.name, others());
        this.claims.set(bot.id, profile);
        if (this.folderUsed(profile) || (await this.profileExists(profile))) foreign.add(profile);
        // Read again once Hermes answered; nothing is awaited from here to the end, so no other
        // bot can take it meanwhile.
        else if (!others().has(profile)) break;
        // A Hermes that says yes to every name is not asked for ever.
        if (tries === MAX_PROFILE_TRIES) {
          throw new Error("Hermes n'a pas de nom de profil libre pour ce bot.");
        }
      }
      const made = this.host.getSetting<string[]>(MADE_SETTING, []);
      this.host.setSetting(MADE_SETTING, [...made.filter((p) => p !== profile), profile]);
      if (profile === bot.profile) return bot;
      return this.get(bot.id)
        ? this.change(bot.id, (b) => ({ ...b, profile }))
        : { ...bot, profile };
    } finally {
      this.claims.delete(bot.id);
    }
  }

  private async writeSoul(bot: Bot): Promise<void> {
    if (bot.main) return;
    const home = await this.home(bot.profile);
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(home, "SOUL.md"), soulOf(bot));
  }

  /** Installs Dr EggBot's playbooks in its profile's `skills/` folder without overwriting edits. */
  private async writeBundledSkills(bot: Bot): Promise<void> {
    if (bot.main || !bot.builder) return;
    const home = await this.home(bot.profile);
    for (const [name, content] of Object.entries(DR_EGGBOT_SKILLS)) {
      const dir = path.join(home, "skills", name);
      const file = path.join(dir, "SKILL.md");
      if (existsSync(file)) continue;
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, content);
    }
  }

  private async writeToolsets(bot: Bot): Promise<void> {
    // Hermes himself keeps his own: his profile is also the one of his threads and of Discord.
    if (bot.main) return;
    const toolsets = `[${toolsetsFor(bot.accesses).join(",")}]`;
    // For its conversation and for its routines alike: a routine runs with the toolsets of
    // Hermes's « cron », which are all of them while none are set (cron/scheduler.py).
    for (const platform of ["acp", "cron"]) {
      await this.hermes(bot.profile, ["config", "set", `platform_toolsets.${platform}`, toolsets]);
    }
  }

  /**
   * Hermes's own skills, which the bot uses too (`skills.external_dirs`): what Hermes learned, on
   * Discord or here, serves it, and its review may improve them for everyone. The skills it writes
   * itself stay in its own profile.
   */
  private async shareSkills(bot: Bot): Promise<void> {
    if (bot.main) return;
    try {
      const skills = path.join(await this.home("default"), "skills");
      await this.hermes(bot.profile, [
        "config",
        "set",
        "skills.external_dirs",
        JSON.stringify([skills]),
      ]);
    } catch (error) {
      // Without them the bot still works: it only misses what Hermes learned.
      const why = error instanceof Error ? error.message : String(error);
      console.error(`Skills de Hermes pour le bot ${bot.name} :`, why);
    }
  }

  /**
   * Waits for the bot's profile before its agent starts: being made, or made again when it
   * failed. Throws why it cannot start.
   */
  async ready(threadId: string): Promise<void> {
    const bot = this.byThread(threadId);
    if (!bot || bot.main) return;
    if (!this.host.hermesReady()) throw new Error("Hermes n'est pas installé sur cet ordinateur.");
    const running = this.making.get(bot.id);
    if (running) {
      await running;
      return;
    }
    if (bot.setup) await this.make(bot);
  }

  /** Makes the bot's profile again, after it failed. */
  async retry(id: string): Promise<void> {
    const bot = this.get(id);
    if (!bot) throw new Error("Ce bot n'existe plus.");
    if (!bot.setup) return;
    this.change(id, (b) => ({ ...b, setup: { state: "making" } }));
    await this.make({ ...bot, setup: { state: "making" } });
  }

  /** Changes a bot. Hermes keeps his name and his look. */
  async update(input: {
    botId: string;
    name?: string | undefined;
    shape?: BotShape | undefined;
    color?: BotColor | undefined;
    personality?: string | undefined;
    suggestion?: string | undefined;
    accesses?: BotAccess[] | undefined;
    permission?: "ask" | "full" | undefined;
    pinned?: boolean | undefined;
    hidden?: boolean | undefined;
    section?: string | null | undefined;
    notify?: boolean | undefined;
    unread?: boolean | undefined;
    model?: string | undefined;
  }): Promise<void> {
    const bot = this.get(input.botId);
    if (!bot) throw new Error("Ce bot n'existe plus.");
    if (bot.main && (input.name || input.shape || input.color || input.hidden)) {
      throw new Error("Hermes garde son nom, son allure et sa place.");
    }
    if (input.accesses && bot.main && !sameSet(input.accesses, bot.accesses)) {
      const others = (a: readonly BotAccess[]) => a.filter((x) => x !== "moonagentic");
      if (!sameSet(others(input.accesses), others(bot.accesses))) {
        throw new Error(
          "Les accès de Hermes se règlent dans Hermes : ils valent aussi pour Discord et ses fils.",
        );
      }
    }
    const name =
      input.name !== undefined ? freeName(input.name, this.saved(), bot.id) || bot.name : bot.name;
    const next = this.change(bot.id, (b) => {
      const out: Bot = {
        ...b,
        name,
        ...(input.shape ? { shape: input.shape } : {}),
        ...(input.color ? { color: input.color } : {}),
        ...(input.personality !== undefined ? { personality: input.personality.trim() } : {}),
        ...(input.accesses
          ? { accesses: BOT_ACCESSES.filter((a) => input.accesses!.includes(a)) }
          : {}),
        ...(input.notify !== undefined ? { notify: input.notify } : {}),
      };
      if (input.pinned !== undefined) {
        if (input.pinned) out.pinned = true;
        else delete out.pinned;
      }
      if (input.hidden !== undefined) {
        if (input.hidden) {
          out.hidden = true;
          // A hidden bot leaves the top of the list too.
          delete out.pinned;
        } else delete out.hidden;
      }
      if (input.section !== undefined) {
        if (input.section) {
          out.section = input.section;
          delete out.pinned;
        } else delete out.section;
      }
      if (input.suggestion !== undefined) {
        const clean = input.suggestion.trim().slice(0, 160);
        if (clean) out.suggestion = clean;
        else delete out.suggestion;
      } else if (input.personality !== undefined && !bot.main) {
        const line = firstSentence(out.personality).replace(/[.!]$/, "");
        if (
          line &&
          (!b.suggestion || b.suggestion === firstSentence(b.personality).replace(/[.!]$/, ""))
        ) {
          out.suggestion = line;
        }
      }
      return out;
    });
    if (name !== bot.name) this.host.rename(bot.threadId, name);
    if (input.unread !== undefined && this.host.thread(bot.threadId)) {
      this.host.setUnread(bot.threadId, input.unread);
    }
    if (input.permission) {
      this.host.setPermission(bot.threadId, input.permission === "full" ? "full" : "supervised");
    }
    if (input.model) await this.setModel(next, input.model);
    const soul = input.personality !== undefined || name !== bot.name;
    const tools = input.accesses && !sameSet(input.accesses, bot.accesses);
    if ((soul || tools) && !next.main && !next.setup) {
      if (soul) await this.writeSoul(next);
      if (tools) await this.writeToolsets(next);
    }
    // Its agent starts again on its next turn, with its new tools.
    if (tools) await this.host.restartAgent(bot.threadId);
  }

  private async setModel(bot: Bot, model: string): Promise<void> {
    await this.host.setModel(bot.threadId, model);
    // Its routines run on its profile's model: the conversation's alone would leave them behind.
    if (bot.main || bot.setup) return;
    const { provider, model: name } = splitModel(model);
    if (provider) await this.hermes(bot.profile, ["config", "set", "model.provider", provider]);
    await this.hermes(bot.profile, ["config", "set", "model.default", name]);
  }

  /** Deletes a bot: its conversation, and its Hermes profile with its memory and routines. */
  async remove(id: string): Promise<void> {
    const bot = this.get(id);
    if (!bot) return;
    if (bot.main) throw new Error("Hermes ne se supprime pas d'ici.");
    if (this.removing.has(id)) return;
    this.removing.add(id);
    try {
      // Its conversation first: while it cannot go, the bot stays whole.
      await this.host.deleteThread(bot.threadId);
      // Its profile as it is now: its making may have given it another name meanwhile.
      const { profile } = this.get(id) ?? bot;
      this.save(this.saved().filter((b) => b.id !== id));
      this.setPendingSetup(id, undefined);
      const seen = this.host.getSetting<Record<string, number>>(SEEN_SETTING, {});
      if (seen[id] !== undefined) {
        delete seen[id];
        this.host.setSetting(SEEN_SETTING, seen);
      }
      // A profile still on its way is deleted by its making, which finds the bot gone.
      const making = this.making.get(id);
      if (making) await making.catch(() => undefined);
      else await this.dropProfile(profile);
    } finally {
      this.removing.delete(id);
    }
  }

  /** Deletes a bot's Hermes profile. Only one MoonAgentic made is its own to delete. */
  private async dropProfile(profile: string): Promise<void> {
    this.homes.delete(profile);
    const made = this.host.getSetting<string[]>(MADE_SETTING, []);
    if (!made.includes(profile)) return;
    this.host.setSetting(
      MADE_SETTING,
      made.filter((p) => p !== profile),
    );
    try {
      await this.hermes("default", ["profile", "delete", profile, "--yes"], CREATE_MS);
    } catch (error) {
      // The bot is gone from MoonAgentic all the same: its profile stays for Hermes to remove.
      console.error(`Profil Hermes ${profile} :`, error instanceof Error ? error.message : error);
    }
  }

  /* ---------- Routines: Hermes's cron jobs of the bot's profile ---------- */

  async routines(botId: string): Promise<BotRoutine[]> {
    const bot = this.get(botId);
    if (!bot) throw new Error("Ce bot n'existe plus.");
    if (bot.setup) return [];
    const home = await this.home(bot.profile);
    const routines = readJobs(home).map((job) => ({
      ...routineOf(home, job),
      revision: revisionOfJob(job),
    }));
    for (const r of routines) this.jobNames.set(`${bot.id}/${r.id}`, r.name);
    return routines;
  }

  private changed(bot: Bot): void {
    this.host.broadcast({ type: "botRoutinesChanged", botId: bot.id });
  }

  /** Makes a routine; its card goes in the conversation when a turn of the bot made it. */
  async createRoutine(
    botId: string,
    input: { name: string; schedule: string; instruction: string },
    card = true,
  ): Promise<BotRoutine> {
    const bot = this.get(botId);
    if (!bot) throw new Error("Ce bot n'existe plus.");
    const home = await this.home(bot.profile);
    const before = new Set(readJobs(home).map((j) => j.id));
    // What comes from outside (the bot's own tool calls, the app's messages) is a value, never
    // an option of `hermes`: joined to its option by `=`, or after `--`.
    const done = await this.hermes(bot.profile, [
      "cron",
      "create",
      `--name=${input.name}`,
      "--deliver=local",
      "--",
      input.schedule,
      input.instruction,
    ]);
    // oxlint-disable-next-line no-control-regex -- the terminal's colours are what is removed
    const plain = done.out.replace(/\x1b\[[0-9;]*m/g, "");
    const said = /Created job:\s*(\S+)/.exec(plain)?.[1];
    const jobs = readJobs(home);
    const job = jobs.find((j) => j.id === said) ?? jobs.find((j) => !before.has(j.id));
    if (!job) throw new Error("Hermes n'a pas gardé la routine.");
    const routine = routineOf(home, job);
    this.jobNames.set(`${bot.id}/${routine.id}`, routine.name);
    if (card) this.routineCard(bot, routine);
    this.changed(bot);
    return routine;
  }

  async updateRoutine(
    botId: string,
    routineId: string,
    input: { name?: string; schedule?: string; instruction?: string; active?: boolean },
    card = true,
    expected?: string,
  ): Promise<BotRoutine> {
    const bot = this.get(botId);
    if (!bot) throw new Error("Ce bot n'existe plus.");
    const home = await this.home(bot.profile);
    const saved = readJobs(home).find((j) => j.id === routineId);
    if (!saved) {
      throw new Error("Cette routine n'existe plus.");
    }
    if (expected && expected !== revisionOfJob(saved))
      throw new Error("Routine modifiée. Relis ses horaires et recommence la simulation.");
    const edit: string[] = [];
    if (input.schedule) edit.push(`--schedule=${input.schedule}`);
    if (input.instruction) edit.push(`--prompt=${input.instruction}`);
    if (input.name) edit.push(`--name=${input.name}`);
    if (edit.length) await this.hermes(bot.profile, ["cron", "edit", ...edit, "--", routineId]);
    if (input.active !== undefined) {
      const verb = input.active ? "resume" : "pause";
      await this.hermes(bot.profile, ["cron", verb, "--", routineId]);
    }
    const job = readJobs(home).find((j) => j.id === routineId);
    if (!job) throw new Error("Cette routine n'existe plus.");
    const routine = routineOf(home, job);
    this.jobNames.set(`${bot.id}/${routine.id}`, routine.name);
    if (card && edit.length) this.routineCard(bot, routine);
    this.changed(bot);
    return routine;
  }

  async deleteRoutine(botId: string, routineId: string): Promise<void> {
    const bot = this.get(botId);
    if (!bot) throw new Error("Ce bot n'existe plus.");
    await this.hermes(bot.profile, ["cron", "remove", "--", routineId]);
    this.changed(bot);
  }

  async runRoutine(botId: string, routineId: string): Promise<void> {
    const bot = this.get(botId);
    if (!bot) throw new Error("Ce bot n'existe plus.");
    await this.hermes(bot.profile, ["cron", "run", "--", routineId]);
  }

  private routineCard(bot: Bot, routine: BotRoutine): void {
    this.host.putItem(bot.threadId, {
      id: `routine:${randomUUID()}`,
      kind: "routine",
      routineId: routine.id,
      name: routine.name,
      when: routine.when,
      at: Date.now(),
    });
  }

  /**
   * Brings what the routines wrote since last time into each bot's conversation, a message
   * each, as Hermes keeps them (`cron/output/<job>/<time>.md`). A run that chose to say
   * nothing brings nothing.
   */
  async pollRoutines(): Promise<void> {
    if (this.polling || this.closed || !this.host.runner()) return;
    this.polling = true;
    // What this reading moved on, bot by bot: a bot made or deleted meanwhile keeps its own.
    const read = new Map<string, number>();
    const first = new Set<string>();
    try {
      const seen = { ...this.host.getSetting<Record<string, number>>(SEEN_SETTING, {}) };
      for (const bot of this.saved()) {
        if (bot.setup || this.closed) continue;
        try {
          let home: string;
          try {
            home = await this.home(bot.profile);
          } catch {
            continue;
          }
          const out = path.join(home, "cron", "output");
          const since = seen[bot.id];
          if (since === undefined) {
            // Met for the first time: what its routines wrote before is not news.
            first.add(bot.id);
            continue;
          }
          if (!existsSync(out)) continue;
          let jobDirs: string[];
          try {
            jobDirs = readdirSync(out);
          } catch {
            continue;
          }
          const runs: { jobId: string; file: string; at: number }[] = [];
          for (const jobId of jobDirs) {
            const dir = path.join(out, jobId);
            let files: string[];
            try {
              files = readdirSync(dir);
            } catch {
              continue;
            }
            for (const file of files) {
              const at = runTime(file);
              if (at === undefined) continue;
              let mtime = at;
              try {
                mtime = statSync(path.join(dir, file)).mtimeMs;
              } catch {
                continue;
              }
              if (mtime > since) runs.push({ jobId, file, at: mtime });
            }
          }
          if (!runs.length) continue;
          runs.sort((a, b) => a.at - b.at);
          if (runs.some((r) => !this.jobNames.has(`${bot.id}/${r.jobId}`))) {
            try {
              for (const job of readJobs(home)) {
                this.jobNames.set(`${bot.id}/${job.id}`, job.name?.trim() || job.id);
              }
            } catch (error) {
              console.error(
                `Routines du bot ${bot.name} (jobs.json) :`,
                error instanceof Error ? error.message : error,
              );
            }
          }
          for (const run of runs) {
            let doc: string;
            try {
              doc = readFileSync(path.join(out, run.jobId, run.file), "utf8");
            } catch {
              continue;
            }
            const { text: said, failed, silent } = runText(doc);
            if (!silent && this.host.thread(bot.threadId)) {
              const name = this.jobNames.get(`${bot.id}/${run.jobId}`) ?? run.jobId;
              this.host.putItem(bot.threadId, {
                id: `agent:routine:${randomUUID()}`,
                kind: "agent",
                text: said,
                routine: { id: run.jobId, name, ...(failed ? { failed: true as const } : {}) },
                at: run.at,
              });
              this.host.news(bot.threadId, failed ? `${name} : échec` : said);
            }
            read.set(bot.id, Math.max(read.get(bot.id) ?? since, run.at));
          }
          this.changed(bot);
        } catch (error) {
          console.error(
            `Routines du bot ${bot.name} :`,
            error instanceof Error ? error.message : error,
          );
        }
      }
    } catch (error) {
      console.error("Routines des bots :", error instanceof Error ? error.message : error);
    } finally {
      if (read.size || first.size) {
        try {
          const now = { ...this.host.getSetting<Record<string, number>>(SEEN_SETTING, {}) };
          for (const [id, at] of read) {
            if (this.get(id)) now[id] = Math.max(now[id] ?? 0, at);
          }
          for (const id of first) {
            if (this.get(id) && now[id] === undefined) now[id] = Date.now();
          }
          this.host.setSetting(SEEN_SETTING, now);
        } catch (error) {
          console.error("Routines des bots :", error instanceof Error ? error.message : error);
        }
      }
      this.polling = false;
    }
  }

  /* ---------- Bots talk to each other ---------- */

  /**
   * A bot's turn ended. When another bot gave it a mission, its answer goes back: marked
   * « Envoyé à … » here, « Message de … » there, and the card of the mission says it is done.
   * An answer is not a mission: what the asking bot makes of it is for the user, and goes
   * nowhere, or two bots would answer each other for ever.
   */
  turnEnded(threadId: string, cancelled: boolean): void {
    const bot = this.byThread(threadId);
    if (!bot) return;
    const items = this.host.items(threadId);
    const askedAt = items.findLastIndex((i) => i.kind === "user");
    const asked = askedAt >= 0 ? items[askedAt] : undefined;
    const from =
      asked?.kind === "user" && asked.from === "bot" && asked.fromBot
        ? this.get(asked.fromBot)
        : undefined;
    // The mission this turn answers: the one its message carried, still under way. Another
    // given meanwhile waits for a turn of its own, and an answer to a mission closes none.
    const mission = asked?.kind === "user" ? asked.mission : undefined;
    const card =
      from && mission
        ? this.host
            .items(from.threadId)
            .find(
              (i) =>
                i.id === mission &&
                i.kind === "delegated" &&
                i.botId === bot.id &&
                i.state === "running",
            )
        : undefined;
    const asker = card ? from : undefined;
    if (!asker || card?.kind !== "delegated") {
      if (bot.sent) this.change(bot.id, ({ sent: _sent, ...rest }) => rest);
      return;
    }
    const reply = this.host.lastReply(threadId).trim();
    const failed = cancelled || !reply;
    const last = items.findLast((i, n) => n > askedAt && i.kind === "agent");
    if (last?.kind === "agent" && !failed)
      this.host.putItem(threadId, { ...last, sentTo: asker.id });
    this.change(bot.id, (b) => ({ ...b, sent: true }));
    this.host.putItem(asker.threadId, { ...card, state: failed ? "failed" : "done" });
    if (!this.host.thread(asker.threadId)) return;
    const hops = (this.hops.get(threadId) ?? 0) + 1;
    this.hops.set(asker.threadId, hops);
    try {
      this.host.deliver(
        asker.threadId,
        failed ? `${bot.name} n'a pas pu finir : son tour s'est arrêté avant sa réponse.` : reply,
        bot.id,
        answerContext(bot),
      );
    } catch (error) {
      console.error(`Réponse de ${bot.name} :`, error instanceof Error ? error.message : error);
    }
  }

  /**
   * After a restart, a mission whose turn the stop cut short ends nowhere: its card says it
   * failed. Missions still in their bot's line run later, and keep theirs; since missions are
   * answered in the order they came, those are the newest of that bot's cards.
   */
  recover(): void {
    for (const asker of this.saved()) {
      try {
        const running = new Map<string, Extract<Item, { kind: "delegated" }>[]>();
        for (const item of this.host.items(asker.threadId)) {
          if (item.kind !== "delegated" || item.state !== "running") continue;
          running.set(item.botId, [...(running.get(item.botId) ?? []), item]);
        }
        for (const [botId, cards] of running) {
          const target = this.get(botId);
          const line = (target && this.host.thread(target.threadId)?.queue) ?? [];
          const waiting = line.filter((q) => q.from === "bot" && q.fromBot === asker.id).length;
          for (const card of cards.slice(0, Math.max(0, cards.length - waiting))) {
            this.host.putItem(asker.threadId, { ...card, state: "failed" });
          }
        }
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        console.error(`Missions de ${asker.name} :`, why);
      }
    }
  }

  /** A tool of a bot's bridge, for the bot whose conversation `threadId` is. */
  async tool(threadId: string, tool: string, input: Record<string, unknown>): Promise<unknown> {
    const me = this.byThread(threadId);
    if (!me) throw new Error("Ces outils sont ceux des bots.");
    switch (tool) {
      case "list_bots":
        return {
          bots: this.ensure()
            .filter((b) => b.id !== me.id)
            .map((b) => ({
              id: b.id,
              name: b.name,
              ...(b.main ? { main: true } : {}),
              job: firstSentence(b.personality) || (b.main ? "Le bot principal." : ""),
              ...(b.hidden ? { hidden: true } : {}),
              ...(b.setup?.state === "failed" ? { unavailable: b.setup.error } : {}),
              busy: this.host.thread(b.threadId)?.status === "running",
            })),
        };
      case "react": {
        const emoji = text(input, "emoji", 16) ?? "";
        // One emoji, with its joiners and skin tones: no word, no number.
        if (emoji && !/^[^\p{L}\p{N}\s]{1,16}$/u.test(emoji)) throw new Error("Un seul emoji.");
        const said = this.host
          .items(threadId)
          .findLast((i) => i.kind === "user" && !i.byTeam && i.from !== "bot");
        if (said?.kind !== "user") throw new Error("L'utilisateur n'a encore rien écrit ici.");
        const { reaction: _was, ...rest } = said;
        this.host.putItem(threadId, emoji ? { ...rest, reaction: emoji } : rest);
        return { reacted: emoji || null };
      }
      case "send_to_bot": {
        const ref = text(input, "bot", 200, true)!;
        const message = text(input, "message", 8000, true)!;
        const target = this.named(ref);
        if (!target) throw new Error(`Aucun bot ne s'appelle « ${ref} » : regarde list_bots.`);
        if (target.id === me.id) throw new Error("C'est toi : fais-le toi-même.");
        if (target.setup?.state === "failed") {
          throw new Error(`${target.name} n'a pas pu être fait : ${target.setup.error ?? ""}`);
        }
        const hops = this.hops.get(threadId) ?? 0;
        if (hops >= MAX_BOT_HOPS) {
          throw new Error(
            "Trop d'allers-retours entre bots sans l'utilisateur : réponds-lui d'abord.",
          );
        }
        const card = `delegated:${randomUUID()}`;
        this.host.putItem(threadId, {
          id: card,
          kind: "delegated",
          botId: target.id,
          mission: firstSentence(message).slice(0, 200) || message.slice(0, 200),
          state: "running",
          at: Date.now(),
        });
        this.hops.set(target.threadId, hops + 1);
        if (target.sent) this.change(target.id, ({ sent: _sent, ...rest }) => rest);
        this.host.deliver(target.threadId, message, me.id, fromBotContext(me), card);
        return {
          sent: true,
          bot: target.name,
          note: `${target.name} a reçu ta mission. Sa réponse arrivera ici d'elle-même, dans un message à part : n'attends pas, dis à l'utilisateur à qui tu l'as confiée.`,
        };
      }
      case "create_bot": {
        if (!me.main && !me.builder) throw new Error("Seuls Hermes et Dr EggBot créent des bots.");
        const name = text(input, "name", BOT_NAME_MAX * 2, true)!;
        const job = text(input, "job", 600, true)!;
        const rule = text(input, "rule", 400);
        const fullPersonality = text(input, "personality", BOT_PERSONALITY_MAX);
        const customSuggestion = text(input, "suggestion", 160);
        const accesses = Array.isArray(input.accesses)
          ? input.accesses.filter((a): a is BotAccess =>
              (BOT_ACCESSES as readonly string[]).includes(a as string),
            )
          : undefined;
        const shape = (BOT_SHAPES as readonly string[]).includes(input.shape as string)
          ? (input.shape as BotShape)
          : undefined;
        const color = (BOT_COLORS as readonly string[]).includes(input.color as string)
          ? (input.color as BotColor)
          : undefined;
        const parseRoutine = (raw: unknown) => {
          if (!raw || typeof raw !== "object") return undefined;
          const given = raw as Record<string, unknown>;
          return {
            name: text(given, "name", 60, true)!,
            schedule: text(given, "schedule", 100, true)!,
            instruction: text(given, "instruction", 4000, true)!,
          };
        };
        const routines: NonNullable<BotTemplate["routines"]> = [];
        const single = parseRoutine(input.routine);
        if (single) routines.push(single);
        if (Array.isArray(input.routines)) {
          for (const raw of input.routines.slice(0, 6)) {
            const parsed = parseRoutine(raw);
            if (parsed && routines.length < 6) routines.push(parsed);
          }
        }
        const skills: BotSkillSpec[] = [];
        if (Array.isArray(input.skills)) {
          for (const raw of input.skills.slice(0, 4)) {
            if (!raw || typeof raw !== "object") continue;
            const given = raw as Record<string, unknown>;
            const skillName = text(given, "name", 64, true)!.toLowerCase();
            if (!SKILL_NAME_RE.test(skillName)) {
              throw new Error(
                `Nom de skill invalide (« ${skillName} ») : utilise des minuscules et tirets.`,
              );
            }
            const content = text(given, "content", MAX_SKILL_CHARS, true)!;
            const description = text(given, "description", 240);
            skills.push({ name: skillName, ...(description ? { description } : {}), content });
          }
        }
        const personality =
          fullPersonality ??
          `${cap(job.replace(/[.!]+$/, ""))}.${rule ? ` Sa règle : ${rule.replace(/[.!]+$/, "")}.` : ""}`;
        const bot = this.create({
          name: name.slice(0, BOT_NAME_MAX),
          shape,
          color,
          personality,
          accesses: [...(accesses ?? ["files", "web"]), "moonagentic"],
          suggestion: customSuggestion ?? cap(job.replace(/[.!]+$/, "")),
          routines,
          skills,
        });
        this.host.putItem(threadId, {
          id: `botMade:${randomUUID()}`,
          kind: "botMade",
          botId: bot.id,
          at: Date.now(),
        });
        const extras: string[] = [];
        if (routines.length > 1) extras.push(`${routines.length} routines`);
        else if (routines.length === 1) extras.push("sa routine");
        if (skills.length > 1) extras.push(`${skills.length} skills`);
        else if (skills.length === 1) extras.push("son skill");
        const extraNote = extras.length ? ` avec ${extras.join(" et ")}` : "";
        return {
          created: bot.name,
          id: bot.id,
          profile: bot.profile,
          note: `${bot.name} est créé${extraNote}. Dis-le à l'utilisateur en une phrase : son nom, son seul travail, sa règle et ses accès.`,
        };
      }
      case "audit_bot_routines": {
        if (!me.main && !me.builder) {
          throw new Error("Seuls Hermes et Dr EggBot peuvent faire ça.");
        }
        const filter = text(input, "bot", 200);
        const targets = filter
          ? (() => {
              const found = this.named(filter);
              if (!found)
                throw new Error(`Aucun bot ne s'appelle « ${filter} » : regarde list_bots.`);
              return [found];
            })()
          : this.ensure();
        const bots = await Promise.all(
          targets.map(async (asked) => {
            // Asked for a moment ago: its profile and its routines are still on their way.
            const b = await this.onceMade(asked);
            const [routines, home] = await Promise.all([
              this.routines(b.id).catch(() => []),
              b.setup ? Promise.resolve(undefined) : this.home(b.profile).catch(() => undefined),
            ]);
            const skills = home ? readProfileSkills(home) : [];
            return {
              id: b.id,
              name: b.name,
              profile: b.profile,
              ...(b.main ? { main: true } : {}),
              ...(b.builder ? { builder: true } : {}),
              ...(b.hidden ? { hidden: true } : {}),
              ...(b.setup ? { setup: b.setup } : {}),
              ...(b.setup?.state === "making"
                ? {
                    note: "Ce bot est encore en cours de création : ses routines ne sont pas encore là. Redemande dans quelques secondes avant de conclure.",
                  }
                : {}),
              accesses: b.accesses,
              personalityChars: b.personality.length,
              skills,
              routines: routines.map((r) => {
                const last = r.runs[0];
                const recentFailures = r.runs.filter((run) => run.failed).length;
                return {
                  id: r.id,
                  name: r.name,
                  schedule: r.schedule,
                  when: r.when,
                  active: r.active,
                  promptChars: r.instruction.length,
                  hasSilentRule: SILENT_RULE_RE.test(r.instruction),
                  recentRuns: r.runs.length,
                  recentFailures,
                  ...(r.next ? { next: new Date(r.next).toISOString() } : {}),
                  ...(last
                    ? {
                        lastRun: {
                          at: new Date(last.at).toISOString(),
                          ...(last.failed ? { failed: true } : {}),
                          ...(last.silent ? { silent: true } : {}),
                          summary: last.summary,
                          summaryChars: last.summary.length,
                        },
                      }
                    : {}),
                };
              }),
            };
          }),
        );
        return { bots };
      }
      case "read_bot_transcripts": {
        if (!me.main && !me.builder) {
          throw new Error("Seuls Hermes et Dr EggBot peuvent faire ça.");
        }
        const filter = text(input, "bot", 200);
        const rawHours = input.since_hours;
        const sinceHours =
          typeof rawHours === "number" && Number.isFinite(rawHours)
            ? Math.max(1, Math.min(336, Math.round(rawHours)))
            : 48;
        const rawLimit = input.limit;
        const perBot =
          typeof rawLimit === "number" && Number.isFinite(rawLimit)
            ? Math.max(1, Math.min(30, Math.round(rawLimit)))
            : 12;
        const allBots = this.ensure();
        const nameById = new Map(allBots.map((b) => [b.id, b.name]));
        const targets = filter
          ? (() => {
              const found = this.named(filter);
              if (!found)
                throw new Error(`Aucun bot ne s'appelle « ${filter} » : regarde list_bots.`);
              return [found];
            })()
          : allBots.filter((b) => b.id !== me.id);
        const cutoff = Date.now() - sinceHours * 3_600_000;
        // Prioritize bots with the most recent activity so active bots are never starved by the global budget.
        const candidates = targets
          .map((b) => {
            const matched = this.host
              .items(b.threadId)
              .filter(
                (item): item is Extract<Item, { kind: "user" | "agent" }> =>
                  (item.kind === "user" || item.kind === "agent") &&
                  item.at >= cutoff &&
                  !!item.text.trim(),
              );
            const latestAt = matched.reduce((max, m) => Math.max(max, m.at), 0);
            return { bot: b, matched, latestAt };
          })
          .filter((entry) => entry.matched.length > 0)
          .sort((a, b) => b.latestAt - a.latestAt);
        let budget = 60;
        const bots: {
          id: string;
          name: string;
          messages: {
            who: "user" | "other_bot" | "bot" | "routine";
            fromBot?: string;
            routine?: string;
            failed?: true;
            at: string;
            text: string;
          }[];
        }[] = [];
        for (const { bot: b, matched } of candidates) {
          if (budget <= 0) break;
          const recent = matched.slice(-Math.min(perBot, budget));
          budget -= recent.length;
          bots.push({
            id: b.id,
            name: b.name,
            messages: recent.map((m) => {
              const clean = redact(m.text.trim()).slice(0, 400);
              const at = new Date(m.at).toISOString();
              if (m.kind === "user") {
                if (m.from === "bot") {
                  const fromName = m.fromBot ? (nameById.get(m.fromBot) ?? m.fromBot) : undefined;
                  return {
                    who: "other_bot" as const,
                    ...(fromName ? { fromBot: fromName } : {}),
                    at,
                    text: clean,
                  };
                }
                return { who: "user" as const, at, text: clean };
              }
              if (m.routine) {
                return {
                  who: "routine" as const,
                  routine: m.routine.name,
                  ...(m.routine.failed ? { failed: true as const } : {}),
                  at,
                  text: clean,
                };
              }
              return { who: "bot" as const, at, text: clean };
            }),
          });
        }
        return { sinceHours, bots };
      }
      case "update_bot": {
        if (!me.main && !me.builder) {
          throw new Error("Seuls Hermes et Dr EggBot peuvent faire ça.");
        }
        const ref = text(input, "bot", 200, true)!;
        const found = this.named(ref);
        if (!found) throw new Error(`Aucun bot ne s'appelle « ${ref} » : regarde list_bots.`);
        if (found.main) {
          throw new Error(
            "Hermes se règle directement dans ses propres réglages (il vaut aussi pour Discord).",
          );
        }
        const target = await this.onceMade(found);
        if (target.setup?.state === "making") {
          throw new Error(
            `${target.name} est encore en cours de création : réessaie dans quelques secondes.`,
          );
        }
        const name = text(input, "name", BOT_NAME_MAX * 2)?.slice(0, BOT_NAME_MAX);
        const personality =
          input.personality !== undefined
            ? (text(input, "personality", BOT_PERSONALITY_MAX) ?? "")
            : undefined;
        const suggestion =
          input.suggestion !== undefined ? (text(input, "suggestion", 160) ?? "") : undefined;
        let accesses: BotAccess[] | undefined;
        if (input.accesses !== undefined) {
          if (!Array.isArray(input.accesses)) {
            throw new Error("« accesses » doit être une liste d'accès.");
          }
          const unknown = input.accesses.filter(
            (a) => typeof a !== "string" || !(BOT_ACCESSES as readonly string[]).includes(a),
          );
          if (unknown.length) {
            throw new Error(
              `Accès inconnu : ${unknown.join(", ")}. Valeurs possibles : ${BOT_ACCESSES.join(", ")}.`,
            );
          }
          accesses = [...new Set(input.accesses as BotAccess[])];
          if (target.id === me.id && me.builder && !accesses.includes("moonagentic")) {
            throw new Error(
              "Tu ne peux pas te retirer toi-même l'accès « moonagentic » : c'est l'utilisateur qui le règle dans tes paramètres.",
            );
          }
        }
        const shape = (BOT_SHAPES as readonly string[]).includes(input.shape as string)
          ? (input.shape as BotShape)
          : undefined;
        const color = (BOT_COLORS as readonly string[]).includes(input.color as string)
          ? (input.color as BotColor)
          : undefined;
        if (
          name === undefined &&
          personality === undefined &&
          suggestion === undefined &&
          accesses === undefined &&
          shape === undefined &&
          color === undefined
        ) {
          throw new Error(
            "Indique au moins un champ à modifier (personality, accesses, name, shape, color ou suggestion).",
          );
        }
        await this.update({
          botId: target.id,
          ...(name !== undefined ? { name } : {}),
          ...(personality !== undefined ? { personality } : {}),
          ...(suggestion !== undefined ? { suggestion } : {}),
          ...(accesses !== undefined ? { accesses } : {}),
          ...(shape !== undefined ? { shape } : {}),
          ...(color !== undefined ? { color } : {}),
        });
        const after = this.get(target.id) ?? target;
        return {
          updated: after.name,
          id: after.id,
          accesses: after.accesses,
          personalityChars: after.personality.length,
        };
      }
      case "write_bot_skill": {
        if (!me.main && !me.builder) {
          throw new Error("Seuls Hermes et Dr EggBot peuvent faire ça.");
        }
        const ref = text(input, "bot", 200);
        const found = ref ? this.named(ref) : me;
        if (!found) throw new Error(`Aucun bot ne s'appelle « ${ref} » : regarde list_bots.`);
        const target = await this.onceMade(found);
        if (target.setup?.state === "making") {
          throw new Error(
            `${target.name} est encore en cours de création : réessaie dans quelques secondes.`,
          );
        }
        if (target.setup?.state === "failed") {
          throw new Error(`${target.name} n'a pas pu être préparé : ${target.setup.error ?? ""}`);
        }
        const skillName = text(input, "name", 64, true)!.toLowerCase();
        const description = text(input, "description", 240);
        const content = text(input, "content", MAX_SKILL_CHARS, true)!;
        const home = await this.home(target.profile);
        const written = writeProfileSkill(home, {
          name: skillName,
          ...(description ? { description } : {}),
          content,
        });
        return {
          bot: target.name,
          skill: skillName,
          path: written.file,
          updated: written.updated,
        };
      }
      case "list_routines":
      case "create_routine":
      case "update_routine":
      case "delete_routine": {
        const ref = text(input, "bot", 200);
        let target = me;
        if (ref) {
          const found = this.named(ref);
          if (!found) throw new Error(`Aucun bot ne s'appelle « ${ref} » : regarde list_bots.`);
          if (found.id !== me.id && !me.main && !me.builder) {
            throw new Error("Seuls Hermes et Dr EggBot peuvent gérer les routines d'un autre bot.");
          }
          target = await this.onceMade(found);
        }
        if (tool === "list_routines") {
          return {
            ...(target.id !== me.id ? { bot: target.name } : {}),
            routines: (await this.routines(target.id)).map((r) => ({
              id: r.id,
              name: r.name,
              schedule: r.schedule,
              when: r.when,
              active: r.active,
              ...(r.next ? { next: new Date(r.next).toISOString() } : {}),
              instruction: r.instruction,
            })),
          };
        }
        if (target.id === me.id) {
          if (tool === "create_routine") await this.ready(threadId);
        } else if (target.setup?.state === "making") {
          throw new Error(
            `${target.name} est encore en cours de création : réessaie dans quelques secondes.`,
          );
        } else if (target.setup?.state === "failed") {
          throw new Error(`${target.name} n'a pas pu être préparé : ${target.setup.error ?? ""}`);
        }
        if (tool === "create_routine") {
          const routine = await this.createRoutine(target.id, {
            name: text(input, "name", 60, true)!,
            schedule: text(input, "schedule", 100, true)!,
            instruction: text(input, "instruction", 4000, true)!,
          });
          return {
            ...(target.id !== me.id ? { bot: target.name } : {}),
            created: routine.name,
            id: routine.id,
            when: routine.when,
            ...(routine.next ? { next: new Date(routine.next).toISOString() } : {}),
          };
        }
        if (tool === "update_routine") {
          const id = text(input, "id", 200, true)!;
          const active = input.active;
          if (active !== undefined && typeof active !== "boolean") {
            throw new Error("« active » doit être vrai ou faux.");
          }
          const routine = await this.updateRoutine(target.id, id, {
            ...(text(input, "name", 60) ? { name: text(input, "name", 60)! } : {}),
            ...(text(input, "schedule", 100) ? { schedule: text(input, "schedule", 100)! } : {}),
            ...(text(input, "instruction", 4000)
              ? { instruction: text(input, "instruction", 4000)! }
              : {}),
            ...(typeof active === "boolean" ? { active } : {}),
          });
          return {
            ...(target.id !== me.id ? { bot: target.name } : {}),
            updated: routine.name,
            when: routine.when,
            active: routine.active,
          };
        }
        await this.deleteRoutine(target.id, text(input, "id", 200, true)!);
        return {
          ...(target.id !== me.id ? { bot: target.name } : {}),
          deleted: true,
        };
      }
      default:
        throw new Error(`Outil inconnu : ${tool}`);
    }
  }

  /* ---------- Templates, library, what it runs on ---------- */

  templates(): BotTemplate[] {
    const mine = this.host.getSetting<BotTemplate[]>(TEMPLATES_SETTING, []);
    return [...BUILTIN_TEMPLATES, ...(Array.isArray(mine) ? mine : [])];
  }

  /** Keeps the bot as a template of the user's: its look, personality, accesses and routines. */
  async share(botId: string): Promise<BotTemplate> {
    const bot = this.get(botId);
    if (!bot) throw new Error("Ce bot n'existe plus.");
    let routines: BotTemplate["routines"] = [];
    try {
      routines = (await this.routines(botId)).map((r) => ({
        name: r.name,
        schedule: r.schedule,
        instruction: r.instruction,
      }));
    } catch {
      // Its routines could not be read: the template keeps the rest.
    }
    const template: BotTemplate = {
      id: randomUUID(),
      name: bot.name,
      shape: bot.shape,
      color: bot.color,
      description: firstSentence(bot.personality) || `Le modèle de ${bot.name}.`,
      personality: bot.personality,
      ...(bot.suggestion ? { suggestion: bot.suggestion } : {}),
      accesses: bot.main ? DEFAULT_ACCESSES : bot.accesses,
      ...(bot.builder ? { builder: true as const } : {}),
      ...(routines.length ? { routines } : {}),
    };
    const mine = this.host.getSetting<BotTemplate[]>(TEMPLATES_SETTING, []);
    this.host.setSetting(TEMPLATES_SETTING, [...(Array.isArray(mine) ? mine : []), template]);
    return template;
  }

  deleteTemplate(id: string): void {
    if (BUILTIN_TEMPLATES.some((t) => t.id === id)) {
      throw new Error("Ce modèle vient avec MoonAgentic : il reste.");
    }
    const mine = this.host.getSetting<BotTemplate[]>(TEMPLATES_SETTING, []);
    this.host.setSetting(
      TEMPLATES_SETTING,
      (Array.isArray(mine) ? mine : []).filter((t) => t.id !== id),
    );
  }

  files(botId: string): { folder: string; files: BotFile[] } {
    const bot = this.get(botId);
    if (!bot) throw new Error("Ce bot n'existe plus.");
    const folder = this.folder(bot);
    return { folder, files: listFiles(folder) };
  }

  /**
   * A file the user sends to a bot (« + » in its conversation): written first under a hidden
   * name in its folder's « Reçus », then given its own name there, beside the others, once
   * it is whole. The bot reads it from its folder, where its tools work.
   */
  incoming(
    botId: string,
    name: string,
  ): {
    temp: string;
    finish: () => { path: string; name: string; size: number };
    abort: () => void;
  } {
    const bot = this.get(botId);
    if (!bot) throw new Error("Ce bot n'existe plus.");
    const folder = this.folder(bot);
    const dir = path.join(folder, RECEIVED_FOLDER);
    mkdirSync(dir, { recursive: true });
    const temp = path.join(dir, `.envoi-${randomUUID()}`);
    return {
      temp,
      finish: () => {
        const final = freeFile(dir, receivedName(name));
        renameSync(temp, final);
        return {
          path: path.relative(folder, final).split(path.sep).join("/"),
          name: path.basename(final),
          size: statSync(final).size,
        };
      },
      abort: () => {
        try {
          rmSync(temp, { force: true, maxRetries: 3, retryDelay: 50 });
        } catch {
          // Best-effort cleanup: Windows may hold the file handle until the stream closes.
        }
      },
    };
  }

  /** A file of the bot's folder, by its path in its library. */
  file(botId: string, relative: string): string {
    const bot = this.get(botId);
    if (!bot) throw new Error("Ce bot n'existe plus.");
    const file = fileInside(this.folder(bot), relative);
    if (!file) throw new Error("Ce fichier n'est plus dans le dossier du bot.");
    return file;
  }

  /** What the bot runs on: this computer, its profile's folder, the model of its routines. */
  async settings(
    botId: string,
  ): Promise<{ host: string; home?: string; model?: string; error?: string }> {
    const bot = this.get(botId);
    if (!bot) throw new Error("Ce bot n'existe plus.");
    const host = os.hostname();
    if (bot.setup) return { host, ...(bot.setup.error ? { error: bot.setup.error } : {}) };
    let home: string;
    try {
      home = await this.home(bot.profile);
    } catch (error) {
      return { host, error: error instanceof Error ? error.message : String(error) };
    }
    try {
      const read = modelOf(
        (await this.hermes(bot.profile, ["config", "get", "model", "--json"])).out,
      );
      const model = read
        ? read.provider
          ? `${read.provider}:${read.model}`
          : read.model
        : undefined;
      return { host, home, ...(model ? { model } : {}) };
    } catch {
      // An older Hermes without `config get`: where it lives is still worth saying.
      return { host, home };
    }
  }
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

/** A shape no bot has yet, so a new bot looks like no other. */
const unusedShape = (bots: readonly Bot[]): BotShape =>
  BOT_SHAPES.find((s) => s !== "rond" && !bots.some((b) => b.shape === s)) ?? "trefle";
const unusedColor = (bots: readonly Bot[]): BotColor =>
  (["bleu", "violet", "menthe", "rose", "ambre", "jaune", "vert", "orange"] as const).find(
    (c) => !bots.some((b) => b.color === c),
  ) ?? "bleu";
