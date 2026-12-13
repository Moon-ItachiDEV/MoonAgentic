import { region } from "./i18n/locale.ts";
// Réglages › Utilisation: what the agents' turns used, as the server counted them. Kept apart
// from the view, so it is easy to test.
import type { UsageRow } from "@moonagentic/protocol";

const DAY_MS = 86_400_000;

/** Days since 1 January 1970 in this device's time zone, as the server counts them. */
export const localDay = (at: number, tzOffset = new Date(at).getTimezoneOffset()): number =>
  Math.floor((at - tzOffset * 60_000) / DAY_MS);

/** The day a day number stands for, at noon so no time zone moves it to another date. */
export const dateOfDay = (day: number): Date => {
  const utc = new Date(day * DAY_MS);
  return new Date(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate(), 12);
};

/** The month a page shows: its first and last days, today, and the month before. */
export interface MonthSpan {
  start: number;
  end: number;
  today: number;
  prevStart: number;
  prevEnd: number;
}

export function monthSpan(now = Date.now()): MonthSpan {
  const today = localDay(now);
  const date = dateOfDay(today);
  const dayOf = (d: Date) => localDay(d.getTime(), d.getTimezoneOffset());
  const first = new Date(date.getFullYear(), date.getMonth(), 1, 12);
  const next = new Date(date.getFullYear(), date.getMonth() + 1, 1, 12);
  const prev = new Date(date.getFullYear(), date.getMonth() - 1, 1, 12);
  const start = dayOf(first);
  return { start, end: dayOf(next) - 1, today, prevStart: dayOf(prev), prevEnd: start - 1 };
}

/** How many days to ask the server for: this month and the one before. */
export const daysAsked = (span: MonthSpan): number => span.today - span.prevStart + 1;

/** A group of the month's use: a project, or a model. */
export interface Slice {
  key: string;
  tokens: number;
  turns: number;
  /** Its share of the month, 0 to 1. */
  share: number;
  /** The change on the same days of the month before, when that month was counted then. */
  change?: number;
  cost: Record<string, number>;
}

export type SliceBy = "projects" | "models";

/** The key of a row's model: its agent and the model it ran. */
export const modelKey = (row: Pick<UsageRow, "agentId" | "model">): string =>
  `${row.agentId}\u0000${row.model ?? ""}`;

export const keyOf = (row: UsageRow, by: SliceBy) =>
  by === "projects" ? row.projectId : modelKey(row);

const addCost = (into: Record<string, number>, cost: UsageRow["cost"]) => {
  for (const [currency, amount] of Object.entries(cost ?? {})) {
    into[currency] = (Object.hasOwn(into, currency) ? into[currency]! : 0) + amount;
  }
};

/** Whether counting had started by the first day of the month before. */
const prevCounted = (span: MonthSpan, since: number | undefined) =>
  since !== undefined && localDay(since) <= span.prevStart;

/** The same days of the month before as have passed this month: what a change compares to. */
const sameDaysBefore = (span: MonthSpan) =>
  Math.min(span.prevEnd, span.prevStart + (span.today - span.start));

export interface MonthUsage {
  tokens: number;
  turns: number;
  threads: number;
  cost: Record<string, number>;
  /** Tokens each day of the month, from its first day to today. */
  daily: number[];
  /** The first day of the month counted: later than its first day when counting began after. */
  from: number;
  /** The change on the same days of the month before, when that month was counted then. */
  change?: number;
  /** The month's tokens at the pace so far, once three days were counted. */
  forecast?: number;
}

/** The month's use, as a whole, from the rows the server sent. */
export function monthUsage(
  rows: UsageRow[],
  span: MonthSpan,
  since: number | undefined,
  only?: { by: SliceBy; key: string },
): MonthUsage {
  const mine = only ? rows.filter((r) => keyOf(r, only.by) === only.key) : rows;
  const daily = Array.from({ length: span.today - span.start + 1 }, () => 0);
  const threads = new Set<string>();
  const cost: Record<string, number> = {};
  let turns = 0;
  let before = 0;
  const upTo = sameDaysBefore(span);
  for (const row of mine) {
    if (row.day >= span.start && row.day <= span.today) {
      daily[row.day - span.start]! += row.tokens;
      turns += row.turns;
      threads.add(row.threadId);
      addCost(cost, row.cost);
    } else if (row.day >= span.prevStart && row.day <= upTo) {
      before += row.tokens;
    }
  }
  const tokens = daily.reduce((a, b) => a + b, 0);
  const from = since === undefined ? span.today : Math.max(span.start, localDay(since));
  const counted = span.today - from + 1;
  const forecast =
    counted >= 3 && tokens > 0 && span.today < span.end
      ? Math.round((tokens / counted) * (span.end - from + 1))
      : undefined;
  return {
    tokens,
    turns,
    threads: threads.size,
    cost,
    daily,
    from,
    ...(prevCounted(span, since) && before > 0 ? { change: tokens / before - 1 } : {}),
    ...(forecast !== undefined ? { forecast } : {}),
  };
}

/** Where the month's tokens went, by project or by model, the most first. */
export function slices(
  rows: UsageRow[],
  span: MonthSpan,
  since: number | undefined,
  by: SliceBy,
): Slice[] {
  const now = new Map<string, Slice>();
  const before = new Map<string, number>();
  const upTo = sameDaysBefore(span);
  let total = 0;
  for (const row of rows) {
    const key = keyOf(row, by);
    if (row.day >= span.start && row.day <= span.today) {
      const slice = now.get(key) ?? { key, tokens: 0, turns: 0, share: 0, cost: {} };
      slice.tokens += row.tokens;
      slice.turns += row.turns;
      addCost(slice.cost, row.cost);
      now.set(key, slice);
      total += row.tokens;
    } else if (row.day >= span.prevStart && row.day <= upTo) {
      before.set(key, (before.get(key) ?? 0) + row.tokens);
    }
  }
  const counted = prevCounted(span, since);
  return [...now.values()]
    .map((s) => {
      const was = before.get(s.key);
      return {
        ...s,
        share: total ? s.tokens / total : 0,
        ...(counted && was ? { change: s.tokens / was - 1 } : {}),
      };
    })
    .sort((a, b) => b.tokens - a.tokens || b.turns - a.turns);
}

/** One thread of the month, for « Ce qui a le plus consommé ». */
export interface ThreadUse {
  threadId: string;
  projectId: string;
  tokens: number;
  turns: number;
  cost: Record<string, number>;
  /** The models it ran on (`modelKey`), the one it used most first. */
  models: string[];
}

/** The threads that used the most this month, within one project or model when given. */
export function topThreads(
  rows: UsageRow[],
  span: MonthSpan,
  only?: { by: SliceBy; key: string },
  count = 5,
): ThreadUse[] {
  const threads = new Map<string, Omit<ThreadUse, "models"> & { byModel: Map<string, number> }>();
  for (const row of rows) {
    if (row.day < span.start || row.day > span.today) continue;
    if (only && keyOf(row, only.by) !== only.key) continue;
    const use = threads.get(row.threadId) ?? {
      threadId: row.threadId,
      projectId: row.projectId,
      tokens: 0,
      turns: 0,
      cost: {},
      byModel: new Map<string, number>(),
    };
    use.tokens += row.tokens;
    use.turns += row.turns;
    addCost(use.cost, row.cost);
    const model = modelKey(row);
    use.byModel.set(model, (use.byModel.get(model) ?? 0) + row.tokens);
    threads.set(row.threadId, use);
  }
  return [...threads.values()]
    .sort((a, b) => b.tokens - a.tokens || b.turns - a.turns)
    .slice(0, count)
    .map(({ byModel, ...use }) => ({
      ...use,
      models: [...byModel].sort((a, b) => b[1] - a[1]).map(([key]) => key),
    }));
}

const decimal = (n: number) =>
  n.toLocaleString(region(), { maximumFractionDigits: n < 100 ? 1 : 0 });

/** Tokens as « 950 », « 8,1 k », « 812 k », « 48,2 M », « 1,2 Md ». */
export function tokensText(n: number): string {
  if (n < 999.5) return String(Math.round(n));
  if (n < 999_500) return `${decimal(n / 1e3)} k`;
  if (n < 999_500_000) return `${decimal(n / 1e6)} M`;
  return `${decimal(n / 1e9)} Md`;
}

/** An amount per currency, as « 12,40 $ » (several joined with « + »). */
export function costText(cost: Record<string, number>): string | undefined {
  const parts = Object.entries(cost)
    .filter(([, amount]) => amount > 0)
    .map(([currency, amount]) => {
      try {
        return amount.toLocaleString(region(), {
          style: "currency",
          currency,
          currencyDisplay: "narrowSymbol",
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
      } catch {
        return `${amount.toFixed(2)} ${currency}`;
      }
    });
  return parts.length ? parts.join(" + ") : undefined;
}

/** A change as « ↑23 % » or « ↓7 % ». */
export function changeText(change: number): string {
  const pct = Math.round(change * 100);
  return `${pct >= 0 ? "↑" : "↓"}${Math.min(999, Math.abs(pct))} %`;
}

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
const SHORT = [
  "janv.",
  "févr.",
  "mars",
  "avr.",
  "mai",
  "juin",
  "juil.",
  "août",
  "sept.",
  "oct.",
  "nov.",
  "déc.",
];

/** « décembre ». */
export const monthName = (day: number): string => MONTHS[dateOfDay(day).getMonth()]!;

/** « 2 déc. ». */
export const dayText = (day: number): string => {
  const date = dateOfDay(day);
  return `${date.getDate()} ${SHORT[date.getMonth()]}`;
};
