import { clockLabel, date as calendarDate, english } from "../i18n/locale.ts";
import { tr, count as plural } from "../i18n/text.ts";
// What the Planner shows, worked out from what the app already holds: the planned tasks as the
// server follows them, their threads and pull requests, and the bots' routines.
import {
  type Bot,
  type BotRoutine,
  PLANNER_ON_TIME_MS,
  type PlannerPriority,
  type PlannerRepeat,
  type PlannerTask,
  plannerTitle,
  prReady,
  plannerForecast,
  type Thread,
} from "@moonagentic/protocol";

/** Where a line of the Planner stands, as the page draws it. */
export type PnState =
  "todo" | "next" | "pause" | "work" | "wait" | "fail" | "miss" | "done" | "merged";

/** How the checks of a task's pull request stand. */
export type PnChecks = "ok" | "run" | "fail" | "merged" | "verify";

export interface PnItem {
  /** Its own name on the page: a task, a later day of a repeated task, a run of a routine. */
  key: string;
  /** The planned task behind it; none for a bot's routine. */
  task?: PlannerTask;
  /** A later day of a repeated task: it stands for the task that repeats. */
  later?: true;
  estimated?: boolean;
  botId?: string;
  routineId?: string;
  projectId?: string;
  threadId?: string;
  title: string;
  /** Days from today; null while it has no date. */
  day: number | null;
  /** Minutes into its day, with the hour as written; none while it waits for another task. */
  min?: number;
  time?: string;
  st: PnState;
  /** A task on its way: written to the coordinator, then in its hands. */
  phase?: "send" | "coordinator";
  repeat?: PlannerRepeat | "routine";
  priority?: PlannerPriority;
  ask?: PlannerTask["ask"];
  why?: string;
  result?: string;
  /** The task it waits for, or the one it followed. */
  afterTitle?: string;
  waitsAfter?: boolean;
  /** Left later than planned, at this hour. */
  late?: string;
  startedAt?: number;
  endedAt?: number;
  pr?: { number: number; checks: PnChecks; head?: string };
}

export const DAY_MS = 86_400_000;
const two = (n: number): string => String(n).padStart(2, "0");

/** Midnight of the day `offset` days from `now`'s, by the clock of this device. */
export function dayStart(now: number, offset = 0): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return d.getTime();
}
/** How many days from today `at` falls (clock changes included). */
export const dayOf = (at: number, now: number): number =>
  Math.round((dayStart(at) - dayStart(now)) / DAY_MS);
export const clock = (at: number): string => {
  const d = new Date(at);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};
export const minOf = (at: number): number => {
  const d = new Date(at);
  return d.getHours() * 60 + d.getMinutes();
};
export const clockOfMin = (m: number): string => `${two(Math.floor(m / 60) % 24)}:${two(m % 60)}`;
/** « 4 min », « 1 h 05 ». */
export function lasted(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${two(m % 60)}` : ""}`;
}

export const cap = (s: string): string => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

export const shortDay = (d: Date) => calendarDate(d, { weekday: "short" });
export const fullDay = (d: Date, year = false) =>
  cap(
    calendarDate(d, {
      weekday: "long",
      month: "long",
      day: "numeric",
      ...(year ? { year: "numeric" } : {}),
    }),
  );
// A weekday is embedded in a sentence in the interface language.
function weekdayName(d: Date) {
  return d.toLocaleDateString(english() ? "en" : "fr", { weekday: "long" });
}

export const STATE_LABEL: Record<PnState, string> = {
  get done() {
    return tr("done");
  },
  get merged() {
    return tr("merged");
  },
  get fail() {
    return tr("failed");
  },
  get miss() {
    return tr("notStarted");
  },
  get wait() {
    return tr("needsYou");
  },
  get work() {
    return tr("atWork");
  },
  get next() {
    return tr("upcoming");
  },
  get pause() {
    return tr("paused");
  },
  get todo() {
    return tr("todo");
  },
};
export const PRIORITY_LABEL: Record<PlannerPriority, string> = {
  get high() {
    return tr("high");
  },
  get medium() {
    return tr("medium");
  },
  get low() {
    return tr("low");
  },
};
const PRIORITY_RANK: Record<PlannerPriority, number> = { high: 0, medium: 1, low: 2 };
export const REPEAT_LABEL: Record<PlannerRepeat | "routine", string> = {
  get daily() {
    return tr("everyDay");
  },
  get weekdays() {
    return tr("weekdays");
  },
  get weekly() {
    return tr("weekly");
  },
  get routine() {
    return tr("routine");
  },
};

export const isDone = (x: PnItem): boolean => x.st === "done" || x.st === "merged";
/** A task that asks for a look: it holds a footer on its card. */
export const isLive = (x: PnItem): boolean =>
  x.st === "work" || x.st === "wait" || x.st === "fail" || x.st === "miss" || x.st === "pause";

const STATE: Record<PlannerTask["state"], PnState> = {
  todo: "todo",
  next: "next",
  paused: "pause",
  sending: "work",
  coordinator: "work",
  work: "work",
  wait: "wait",
  fail: "fail",
  miss: "miss",
  done: "done",
};

function checksOf(thread: Thread | undefined): PnItem["pr"] {
  const pr = thread?.pr;
  if (!pr) return undefined;
  const checks: PnChecks =
    pr.state === "merged"
      ? "merged"
      : pr.checks === "failed" || pr.conflicts
        ? "fail"
        : pr.checks === "pending"
          ? "run"
          : prReady(pr)
            ? "ok"
            : "verify";
  return { number: pr.number, checks, ...(pr.checkedHead ? { head: pr.checkedHead } : {}) };
}

/** How far the Planner looks ahead and behind, in days. */
export const SPAN_DAYS = 35;

export interface PnSource {
  tasks: readonly PlannerTask[];
  threads: readonly Thread[];
  bots: readonly Bot[];
  /** Each bot's routines, once read. */
  routines: Readonly<Record<string, readonly BotRoutine[] | undefined>>;
  now: number;
}

/** Every line the Planner can show. */
export function plannerItems(source: PnSource): PnItem[] {
  const { tasks, now } = source;
  const threads = new Map(source.threads.map((t) => [t.id, t]));
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const items: PnItem[] = [];
  for (const task of tasks) {
    const st0 = STATE[task.state];
    const thread = task.threadId ? threads.get(task.threadId) : undefined;
    const st: PnState = st0 === "done" && task.merged ? "merged" : st0;
    const waitsAfter = !!task.after && (st === "next" || st === "pause");
    const at = waitsAfter ? undefined : task.at;
    const first = task.after ? byId.get(task.after) : undefined;
    const item: PnItem = {
      key: task.id,
      task,
      projectId: task.projectId,
      title: plannerTitle(task.text),
      day: st === "todo" ? null : at !== undefined ? dayOf(at, now) : 0,
      st,
      ...(task.threadId && thread ? { threadId: task.threadId } : {}),
      ...(at !== undefined ? { min: minOf(at), time: clock(at) } : {}),
      ...(task.state === "sending" ? { phase: "send" as const } : {}),
      ...(task.state === "coordinator" ? { phase: "coordinator" as const } : {}),
      ...(task.repeat ? { repeat: task.repeat } : {}),
      ...(task.of && byId.get(task.of)?.repeat ? { repeat: byId.get(task.of)?.repeat } : {}),
      ...(st === "todo" ? { priority: task.priority ?? "medium" } : {}),
      ...(task.ask ? { ask: task.ask } : {}),
      ...(task.why ? { why: task.why } : {}),
      ...(task.result ? { result: task.result } : {}),
      ...(waitsAfter ? { waitsAfter, afterTitle: first ? plannerTitle(first.text) : "" } : {}),
      ...(!waitsAfter && task.afterTitle ? { afterTitle: task.afterTitle } : {}),
      ...(task.startedAt !== undefined ? { startedAt: task.startedAt } : {}),
      // Done but still followed (its thread may take up again): its thread says when.
      ...(task.endedAt !== undefined
        ? { endedAt: task.endedAt }
        : st === "done" && thread
          ? { endedAt: thread.updatedAt }
          : {}),
      ...(task.startedAt !== undefined &&
      task.at !== undefined &&
      !task.manual &&
      task.startedAt - task.at > PLANNER_ON_TIME_MS
        ? { late: clock(task.startedAt) }
        : {}),
      ...(checksOf(thread) ? { pr: checksOf(thread) } : {}),
    };
    items.push(item);
    // A repeated task is planned once, for its next hour: the days after show it too.
    if (task.repeat && task.at !== undefined && (st === "next" || st === "pause")) {
      const times = task.calendar?.times ?? plannerForecast(task, now) ?? [];
      const seen = new Set<number>([dayOf(task.at, now)]);
      for (const value of times.slice(1)) {
        const day = dayOf(value, now);
        if (day < 0 || day > SPAN_DAYS) continue;
        const key = seen.has(day) ? `${task.id}@${day}-${value}` : `${task.id}@${day}`;
        seen.add(day);
        items.push({
          ...item,
          key,
          later: true,
          day,
          time: clock(value),
          min: minOf(value),
          estimated: !task.calendar || st === "pause",
        });
      }
    }
  }
  for (const bot of source.bots) {
    if (bot.hidden) continue;
    for (const routine of source.routines[bot.id] ?? []) {
      const base = { botId: bot.id, routineId: routine.id, title: routine.name };
      for (const run of routine.runs) {
        const day = dayOf(run.at, now);
        if (day < -SPAN_DAYS) continue;
        items.push({
          ...base,
          key: `rt:${bot.id}:${routine.id}:${run.at}`,
          day,
          min: minOf(run.at),
          time: clock(run.at),
          st: run.failed ? "fail" : "done",
          repeat: "routine",
          ...(run.summary ? (run.failed ? { why: run.summary } : { result: run.summary }) : {}),
        });
      }
      if (routine.active && routine.next !== undefined && routine.next > now) {
        items.push({
          ...base,
          key: `rt:${bot.id}:${routine.id}:next`,
          day: dayOf(routine.next, now),
          min: minOf(routine.next),
          time: clock(routine.next),
          st: "next",
          repeat: "routine",
        });
      }
    }
  }
  return items;
}

export const byHour = (a: PnItem, b: PnItem): number =>
  (a.min ?? 1e4) - (b.min ?? 1e4) || a.key.localeCompare(b.key);
export const dayItems = (items: readonly PnItem[], day: number): PnItem[] =>
  items.filter((x) => x.day === day).sort(byHour);

/** Monday of the week `weeks` from this one, in days from today. */
export function weekStart(now: number, weeks = 0): number {
  const w = new Date(now).getDay();
  return -((w + 6) % 7) + weeks * 7;
}
export const weekOf = (day: number, now: number): number => Math.floor((day - weekStart(now)) / 7);

/** « 2 au travail », « 1 t'attend », « 1 en échec »: what a day asks for, in that order. */
export function summary(list: readonly PnItem[]): string[] {
  const count = (st: PnState) => list.filter((x) => x.st === st).length;
  const work = count("work");
  const wait = count("wait");
  const fail = count("fail");
  return [
    work ? tr("workingCount", work) : "",
    wait ? plural("wait", wait) : "",
    fail ? tr("failedCount", fail) : "",
  ].filter(Boolean);
}

export type PnKind = "all" | "task" | "pr" | "routine";
export interface PnFilter {
  query: string;
  kind: PnKind;
  /** Only this project's tasks. */
  projectId?: string | undefined;
}
const fold = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Whether a line passes the search and the filter; `who` is its project's or bot's name. */
export function matches(x: PnItem, filter: PnFilter, who: string): boolean {
  if (filter.kind === "routine" && !x.botId) return false;
  if (filter.kind === "task" && x.botId) return false;
  if (filter.kind === "pr" && !x.pr) return false;
  if (filter.projectId !== undefined && x.projectId !== filter.projectId) return false;
  const q = fold(filter.query.trim());
  if (!q) return true;
  return fold(
    [x.title, who, x.pr ? `#${x.pr.number} pr ${x.pr.number}` : "", STATE_LABEL[x.st]].join(" "),
  ).includes(q);
}

const RANK: Record<PnState, number> = {
  wait: 0,
  work: 1,
  fail: 2,
  miss: 2,
  next: 3,
  pause: 4,
  done: 5,
  merged: 5,
  todo: 6,
};
/** Today as the home page lists it: what asks for him first, the finished ones last. */
export const todayOrder = (a: PnItem, b: PnItem): number =>
  RANK[a.st] - RANK[b.st] || (isDone(a) ? byHour(b, a) : byHour(a, b));

/** The tasks without a date, by priority. */
export const todoOrder = (a: PnItem, b: PnItem): number =>
  PRIORITY_RANK[a.priority ?? "medium"] - PRIORITY_RANK[b.priority ?? "medium"] ||
  (a.task?.createdAt ?? 0) - (b.task?.createdAt ?? 0);

/** What a search finds: the nearest days first, one line per repeated task. */
export function found(items: readonly PnItem[], max = 24): PnItem[] {
  const seen = new Set<string>();
  return [...items]
    .sort(
      (a, b) =>
        Number(a.day === null) - Number(b.day === null) ||
        Math.abs(a.day ?? 0) - Math.abs(b.day ?? 0) ||
        (b.day ?? 0) - (a.day ?? 0) ||
        byHour(a, b),
    )
    .filter((x) => {
      const k = x.routineId
        ? `rt:${x.botId}:${x.routineId}`
        : x.later
          ? (x.task?.id ?? x.key)
          : (x.task?.of ?? x.key);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, max);
}

/** The project or the bot a line belongs to: lines of one of them stack on the home page. */
export const groupKey = (x: PnItem): string => (x.botId ? `b:${x.botId}` : `p:${x.projectId}`);
export function stacks(list: readonly PnItem[]): { key: string; items: PnItem[] }[] {
  const groups: { key: string; items: PnItem[] }[] = [];
  const by = new Map<string, { key: string; items: PnItem[] }>();
  for (const x of list) {
    const key = groupKey(x);
    let g = by.get(key);
    if (!g) {
      g = { key, items: [] };
      by.set(key, g);
      groups.push(g);
    }
    g.items.push(x);
  }
  return groups;
}

/** The phone's tab: up to four of today's lines, what waits for him first. */
export function tabItems(items: readonly PnItem[], shown = 4): PnItem[] {
  const rank: Partial<Record<PnState, number>> = { wait: 0, fail: 1, work: 2, next: 3 };
  return dayItems(items, 0)
    .filter((x) => rank[x.st] !== undefined)
    .sort((a, b) => (rank[a.st] ?? 9) - (rank[b.st] ?? 9) || byHour(a, b))
    .slice(0, shown);
}
/** Whether something of today waits for him or failed: the dot on the tab and the bell. */
export const needsHim = (items: readonly PnItem[]): boolean =>
  items.some((x) => x.day === 0 && (x.st === "wait" || x.st === "fail"));
export const plannerWaitsLabel = (n: number): string => plural("need", n);
/** The planned tasks alone, for where the bots' routines are not read (the tab, the menu). */
export const taskItems = (
  tasks: readonly PlannerTask[],
  threads: readonly Thread[],
  now: number,
): PnItem[] => plannerItems({ tasks, threads, bots: [], routines: {}, now });

/** The kind of work a line is, read in its words: its one tag on a row. */
export const CATEGORY = {
  get design() {
    return [tr("design"), "violet"] as const;
  },
  get serveur() {
    return [tr("server"), "sky"] as const;
  },
  get perf() {
    return [tr("performance"), "coral"] as const;
  },
  get tests() {
    return [tr("tests"), "sun"] as const;
  },
  get revue() {
    return [tr("reviewing"), "mint"] as const;
  },
  get routine() {
    return [tr("routine"), "rose"] as const;
  },
  get version() {
    return [tr("version"), "moon"] as const;
  },
  get textes() {
    return [tr("copywriting"), "slate"] as const;
  },
  get autre() {
    return [tr("task"), "slate"] as const;
  },
} as const;
export type Category = keyof typeof CATEGORY;
export function categoryOf(x: Pick<PnItem, "title" | "botId">): Category {
  if (x.botId) return "routine";
  const s = fold(x.title);
  if (/test/.test(s)) return "tests";
  if (/\bpr\b|relis|revue|review/.test(s)) return "revue";
  if (/perf|lent|rapide|quota|memoire/.test(s)) return "perf";
  if (/serveur|sauvegarde|config|mini-pc|branche/.test(s)) return "serveur";
  if (/design|maquette|ecran|menu|bouton|couleur/.test(s)) return "design";
  if (/version|release/.test(s)) return "version";
  if (/tradui|texte|message/.test(s)) return "textes";
  return "autre";
}

/* ---------- Planifier: the draft of a new task ---------- */

export interface Draft {
  text: string;
  /** Days from today. */
  day: number;
  /** Without a date: a thing to do, ordered by its priority. */
  undated: boolean;
  /** « HH:MM ». */
  hour: string;
  repeat?: PlannerRepeat | undefined;
  /** The task it leaves after. */
  after?: string | undefined;
  priority: PlannerPriority;
  projectId: string;
  agentId?: string | undefined;
  model?: string | undefined;
  access: "full" | "ask";
  /** The undated task it gives a date to. */
  from?: string | undefined;
}

const minOfHour = (hour: string): number => Number(hour.slice(0, 2)) * 60 + Number(hour.slice(3));
/** The day a draft really leaves: an hour already past today slides to tomorrow. */
export const draftDay = (draft: Draft, now: number): number =>
  draft.day === 0 && minOfHour(draft.hour) <= minOf(now) ? 1 : draft.day;
/** The moment a draft leaves, by the clock of this device. */
export function draftAt(draft: Draft, now: number): number {
  const d = new Date(dayStart(now, draftDay(draft, now)));
  d.setHours(Number(draft.hour.slice(0, 2)), Number(draft.hour.slice(3)), 0, 0);
  return d.getTime();
}
export function dayName(day: number, now: number): string {
  if (day === 0) return tr("today");
  if (day === 1) return tr("tomorrow");
  const d = new Date(dayStart(now, day));
  return `${cap(shortDay(d))} ${d.getDate()}`;
}
/** The day of a line met in a search, « hier », « demain », « ven. 11 »; nothing for today. */
export function foundDay(day: number | null, now: number): string {
  if (day === null) return tr("todoLower");
  if (day === 0) return "";
  if (day === -1) return tr("yesterday");
  if (day === 1) return tr("tomorrow").toLowerCase();
  const d = new Date(dayStart(now, day));
  return `${shortDay(d)} ${d.getDate()}`;
}
export function repeatChoices(draft: Draft, now: number): [PlannerRepeat | undefined, string][] {
  const weekday = weekdayName(new Date(dayStart(now, draftDay(draft, now))));
  return [
    [undefined, tr("never")],
    ["daily", tr("daily")],
    ["weekdays", tr("weekdays")],
    ["weekly", tr("everyWeekday", weekday)],
  ];
}
/** « ce soir à 22:00 », « demain matin à 09:00 », « chaque jour à 07:00 ». */
export function draftSays(draft: Draft, now: number, afterTitle?: string): string {
  if (draft.after) return tr("rightAfter", afterTitle ?? "");
  const localHour = clockLabel(draft.hour);
  if (draft.repeat === "daily") return tr("everyAt", localHour);
  if (draft.repeat === "weekdays") return tr("weekdaysAt", localHour);
  const day = draftDay(draft, now);
  const date = new Date(dayStart(now, day));
  const weekday = weekdayName(date);
  if (draft.repeat === "weekly") return tr("weeklyAt", weekday, localHour);
  const h = Number(draft.hour.slice(0, 2));
  const part =
    h < 5
      ? "thisNight"
      : h < 12
        ? day === 0
          ? "thisMorning"
          : "tomorrowMorning"
        : h < 14
          ? day === 0
            ? "thisNoon"
            : "tomorrowNoon"
          : h < 18
            ? day === 0
              ? "thisAfternoon"
              : "tomorrowAfternoon"
            : day === 0
              ? "thisEvening"
              : "tomorrowEvening";
  const when = day === 0 || day === 1 ? tr(part) : `${weekday} ${date.getDate()}`;
  return tr("when", when, localHour);
}
