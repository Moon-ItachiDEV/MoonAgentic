import { tr, count as plural } from "../i18n/text.ts";
import { region } from "../i18n/locale.ts";
// What the bots' pages show, worked out from the server's state: pure, so it is easy to test.
import type { Bot, Item, QueuedMessage, Thread } from "@moonagentic/protocol";

/** Without accents nor capitals: « Éclair » and « eclair » are the same name. */
export const fold = (text: string): string =>
  text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** A bot and its conversation, as a line of the list shows them. */
export interface BotRow {
  bot: Bot;
  thread: Thread | undefined;
}

export interface BotList {
  /** Pinned: big, at the top, with their mascot alive. */
  pins: BotRow[];
  /** The others outside any section, the latest active first. */
  free: BotRow[];
  sections: { name: string; rows: BotRow[] }[];
  /** On their own page, « Discussions masquées ». */
  hidden: BotRow[];
}

const lastActive = (row: BotRow) => row.thread?.updatedAt ?? row.bot.createdAt;
const latestFirst = (a: BotRow, b: BotRow) => lastActive(b) - lastActive(a);

/**
 * The bots' home page: the pinned ones, then the others by their last activity, those of a
 * section under its name. A search shows every bot not hidden whose name has the words.
 */
export function botList(bots: readonly Bot[], threads: readonly Thread[], query = ""): BotList {
  const q = fold(query.trim());
  const byId = new Map(threads.map((t) => [t.id, t]));
  const rows = bots.map((bot) => ({ bot, thread: byId.get(bot.threadId) }));
  const listed = rows
    .filter((r) => !r.bot.hidden && (q ? fold(r.bot.name).includes(q) : !r.bot.pinned))
    .sort(latestFirst);
  const names = [...new Set(listed.flatMap((r) => (r.bot.section ? [r.bot.section] : [])))].sort(
    (a, b) => a.localeCompare(b, region()),
  );
  return {
    pins: q
      ? []
      : rows
          .filter((r) => r.bot.pinned && !r.bot.hidden)
          .sort((a, b) => (a.bot.main ? -1 : b.bot.main ? 1 : a.bot.createdAt - b.bot.createdAt)),
    free: listed.filter((r) => !r.bot.section),
    sections: names.map((name) => ({ name, rows: listed.filter((r) => r.bot.section === name) })),
    hidden: q ? [] : rows.filter((r) => r.bot.hidden).sort(latestFirst),
  };
}

/** What a line of the list says under the bot's name. */
export function rowLine(row: BotRow): { text: string; quiet?: boolean } {
  const { bot, thread } = row;
  if (bot.setup?.state === "making") return { text: tr("preparingOnPc"), quiet: true };
  if (bot.setup?.state === "failed") return { text: tr("notReady"), quiet: true };
  if (thread?.status === "running") return { text: tr("workingOnIt"), quiet: true };
  if (thread?.status === "waiting") return { text: tr("needsYou"), quiet: true };
  return { text: thread?.summary ?? "" };
}

/**
 * The few bots the phone's « Bots » tab shows above it: the pinned ones in the list's order,
 * then the others by their last activity, sections mixed in. Hidden bots stay out.
 */
export function tabBots(bots: readonly Bot[], threads: readonly Thread[], shown = 4): BotRow[] {
  const list = botList(bots, threads);
  const others = [...list.free, ...list.sections.flatMap((s) => s.rows)].sort(latestFirst);
  return [...list.pins, ...others].slice(0, shown);
}

/**
 * How many visible bots have unread messages: hidden bots stay out of the list and out of this
 * count, and a bot whose conversation is read, archived or missing counts for nothing.
 */
export function unreadBotsCount(bots: readonly Bot[], threads: readonly Thread[]): number {
  const byId = new Map(threads.map((t) => [t.id, t]));
  let count = 0;
  for (const bot of bots) {
    if (bot.hidden) continue;
    const thread = byId.get(bot.threadId);
    if (thread?.unread && !thread.archived) count += 1;
  }
  return count;
}

/** Accessible label for the unread bots badge in the sidebar. */
export const unreadBotsLabel = (count: number): string => plural("unread", count);

/** Midnight of the day `back` days before the one of `at`. */
const dayStart = (at: number, back = 0): number => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime();
};
const clock = (at: number) =>
  new Date(at).toLocaleTimeString(region(), { hour: "2-digit", minute: "2-digit" });

/** When a line of the list last moved: « 16:35 », « hier », « lun. », « 12 nov. ». */
export function rowTime(at: number, now = Date.now()): string {
  if (at >= dayStart(now)) return clock(at);
  if (at >= dayStart(now, 1)) return tr("yesterday");
  if (at >= dayStart(now, 6))
    return new Date(at).toLocaleDateString(region(), { weekday: "short" });
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Date(at).toLocaleDateString(
    region(),
    sameYear
      ? { day: "numeric", month: "short" }
      : { day: "numeric", month: "short", year: "numeric" },
  );
}

/** Over the messages of a new day: « Aujourd'hui 16:30 », « Hier 22:00 », « Lundi 09:12 ». */
export function dayLabel(at: number, now = Date.now()): string {
  const time = clock(at);
  if (at >= dayStart(now)) return tr("todayTime", time);
  if (at >= dayStart(now, 1)) return tr("yesterdayTime", time);
  const d = new Date(at);
  if (at >= dayStart(now, 6)) {
    const day = d.toLocaleDateString(region(), { weekday: "long" });
    return `${day.charAt(0).toUpperCase()}${day.slice(1)} ${time}`;
  }
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  const date = d.toLocaleDateString(region(), {
    day: "numeric",
    month: "long",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  return `${date} ${time}`;
}

type UserItem = Extract<Item, { kind: "user" }>;

/** One thing the conversation with a bot shows, in order. */
export type ChatEntry =
  | { k: "day"; key: string; label: string }
  /** The user's message. */
  | { k: "me"; key: string; item: UserItem }
  /** A message another bot wrote to this one: « Message de … », folded. */
  | { k: "from"; key: string; item: UserItem; botId: string }
  /** What the bot said, its consecutive answers as one. */
  | {
      k: "bot";
      key: string;
      text: string;
      /** It went to the bot that asked (« Envoyé à … »). */
      sentTo?: string;
      /** Written by one of its routines. */
      routine?: { id: string; name: string; failed?: true };
      /** The answers after the first one, joined in this bubble: where a search finds them. */
      also?: string[];
    }
  | { k: "delegated"; key: string; item: Extract<Item, { kind: "delegated" }> }
  | { k: "made"; key: string; botId: string }
  | { k: "routine"; key: string; item: Extract<Item, { kind: "routine" }> }
  | { k: "artifact"; key: string; item: Extract<Item, { kind: "artifact" }> }
  /** A question or an access the bot asked for, and what the user said. */
  | { k: "asked"; key: string; text: string };

/** A day apart, or an hour of silence, starts a new day line. */
const GAP_MS = 60 * 60 * 1000;

const atOf = (item: Item): number => item.at;

/** What an answered permission says, in a few words. */
function permissionNote(item: Extract<Item, { kind: "permission" }>): string | undefined {
  if (!item.outcome) return undefined;
  if (item.outcome === "cancelled") return tr("requestCancelled", item.title);
  const option = item.options.find((o) => o.optionId === item.outcome);
  const allowed = !option || option.kind.startsWith("allow");
  return tr("labelled", allowed ? tr("allowed") : tr("denied"), item.title);
}

/**
 * The conversation as the bot's page shows it: the user's messages, the other bots', the bot's
 * answers (its steps and tools left out), its cards, and a day line when the day changes or
 * after an hour of silence.
 */
export function chatEntries(items: readonly Item[], now = Date.now()): ChatEntry[] {
  const out: ChatEntry[] = [];
  let last: number | undefined;
  const stamp = (item: Item) => {
    const at = atOf(item);
    if (last === undefined || dayStart(at) !== dayStart(last) || at - last > GAP_MS) {
      out.push({ k: "day", key: `day:${item.id}`, label: dayLabel(at, now) });
    }
    last = at;
  };
  for (const item of items) {
    switch (item.kind) {
      case "user": {
        if (item.byTeam) break;
        stamp(item);
        if (item.from === "bot" && item.fromBot) {
          out.push({ k: "from", key: item.id, item, botId: item.fromBot });
        } else out.push({ k: "me", key: item.id, item });
        break;
      }
      case "agent": {
        if (!item.text.trim()) break;
        const prev = out.at(-1);
        // One turn's words are one bubble, unless a routine wrote them or they went elsewhere.
        if (
          prev?.k === "bot" &&
          prev.sentTo === item.sentTo &&
          prev.routine?.id === item.routine?.id &&
          last !== undefined &&
          item.at - last <= GAP_MS
        ) {
          prev.text = `${prev.text.trimEnd()}\n\n${item.text.trimStart()}`;
          prev.also = [...(prev.also ?? []), item.id];
          last = item.at;
          break;
        }
        stamp(item);
        out.push({
          k: "bot",
          key: item.id,
          text: item.text,
          ...(item.sentTo ? { sentTo: item.sentTo } : {}),
          ...(item.routine ? { routine: item.routine } : {}),
        });
        break;
      }
      case "delegated":
        stamp(item);
        out.push({ k: "delegated", key: item.id, item });
        break;
      case "botMade":
        stamp(item);
        out.push({ k: "made", key: item.id, botId: item.botId });
        break;
      case "routine":
        stamp(item);
        out.push({ k: "routine", key: item.id, item });
        break;
      case "artifact":
        stamp(item);
        out.push({ k: "artifact", key: item.id, item });
        break;
      case "permission": {
        const note = permissionNote(item);
        if (!note) break;
        stamp(item);
        out.push({ k: "asked", key: item.id, text: note });
        break;
      }
      case "tool": {
        // A question it asked and the answer, in one line; its other tools are left out.
        if (item.form !== "answered" || !item.answers?.length) break;
        stamp(item);
        out.push({ k: "asked", key: item.id, text: tr("yourReply", item.answers.join(" · ")) });
        break;
      }
      case "cancelled":
        stamp(item);
        out.push({ k: "asked", key: item.id, text: tr("turnStopped") });
        break;
      default:
        break;
    }
  }
  return out;
}

/** The `from` lines open by themselves: the latest message another bot wrote, after any of the user's. */
export function openedFrom(entries: readonly ChatEntry[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (e.k === "from") return e.key;
    if (e.k === "me") return undefined;
  }
  return undefined;
}

/** The messages that wait for the bot's turn to end, as its page shows them. */
export const queuedOf = (thread: Thread | undefined): QueuedMessage[] => thread?.queue ?? [];

/** Its routines' line on the profile: « 2 actives », « En pause », « Aucune ». */
export function routinesLine(routines: readonly { active: boolean }[] | undefined): string {
  if (!routines) return "";
  const on = routines.filter((r) => r.active).length;
  if (on) return plural("activeRoutines", on);
  return routines.length ? tr("paused") : tr("noneFeminine");
}

/** When a routine runs next, as its page says it: « aujourd'hui à 18:00 », « demain à 07:00 ». */
export function nextRun(at: number | undefined, now = Date.now()): string {
  if (!at) return "—";
  const time = clock(at);
  if (at < dayStart(now, -1)) return tr("todayAt", time);
  if (at < dayStart(now, -2)) return tr("tomorrowAt", time);
  if (at < dayStart(now, -7)) {
    return tr("when", new Date(at).toLocaleDateString(region(), { weekday: "long" }), time);
  }
  return tr(
    "dateAt",
    new Date(at).toLocaleDateString(region(), { day: "numeric", month: "long" }),
    time,
  );
}

/** A run of a routine, in its history: « Aujourd'hui 17:00 ». */
export const runLabel = (at: number, now = Date.now()): string => dayLabel(at, now);

/** A bot's name made unique among the others: « Nova », else « Nova 2 ». */
export function uniqueName(name: string, bots: readonly Bot[], except?: string): string {
  const taken = new Set(bots.filter((b) => b.id !== except).map((b) => fold(b.name)));
  if (!taken.has(fold(name))) return name;
  for (let n = 2; ; n++) {
    const next = `${name} ${n}`;
    if (!taken.has(fold(next))) return next;
  }
}

/** The first sentence of a personality, under a bot's name on its cards. */
export function firstLine(text: string): string {
  const line = text.trim().split(/(?<=[.!?])\s|\n/)[0] ?? "";
  return line.replace(/[.!?]$/, "");
}

/** How big a file is, in the library: « 12 ko », « 3,4 Mo ». */
export function fileSize(bytes: number): string {
  if (bytes < 1000) return tr("byteSize", bytes);
  if (bytes < 1_000_000) return tr("kilobytes", Math.round(bytes / 1000));
  return tr(
    "megabytes",
    (bytes / 1_000_000).toLocaleString(region(), { maximumFractionDigits: 1 }),
  );
}
