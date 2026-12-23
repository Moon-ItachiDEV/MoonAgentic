import { activityText } from "./i18n/messages/server.ts";
import { usageText } from "./i18n/messages/usage.ts";
import { tr } from "./i18n/text.ts";
import { region } from "./i18n/locale.ts";
// How Réglages › Activité reads the server's history: its filters, its days, its lines.
import type { ActivityBy, ActivityEntry, ActivityKind } from "@moonagentic/protocol";
import type { IconName } from "./v2/sprite.ts";

export const ACTIVITY_FILTERS = [
  {
    id: "all",
    get label() {
      return tr("all");
    },
  },
  {
    id: "seul",
    get label() {
      return usageText("alone");
    },
  },
  {
    id: "toi",
    get label() {
      return usageText("approved");
    },
  },
  {
    id: "undone",
    get label() {
      return tr("cancelled");
    },
  },
] as const;
export type ActivityFilter = (typeof ACTIVITY_FILTERS)[number]["id"];

/** Whether the line is one the filter keeps. */
export function keeps(filter: ActivityFilter, entry: ActivityEntry): boolean {
  switch (filter) {
    case "all":
      return true;
    case "seul":
      return entry.by === "seul" && !entry.undone;
    case "toi":
      return (entry.by === "toi" || entry.by === "approuve") && !entry.undone;
    case "undone":
      return !!entry.undone;
  }
}

/** How many lines each filter keeps. */
export function counts(entries: readonly ActivityEntry[]): Record<ActivityFilter, number> {
  const n = { all: 0, seul: 0, toi: 0, undone: 0 };
  for (const entry of entries) {
    for (const f of ACTIVITY_FILTERS) if (keeps(f.id, entry)) n[f.id] += 1;
  }
  return n;
}

export const BY_LABEL: Record<ActivityBy, string> = {
  get seul() {
    return usageText("alone");
  },
  get toi() {
    return tr("byYou");
  },
  get approuve() {
    return usageText("approved");
  },
  get github() {
    return usageText("github");
  },
};

/** The grey icon of a line. */
export function iconOf(entry: ActivityEntry): IconName {
  const icons: Record<ActivityKind, IconName> = {
    thread: "bubble",
    run: "play",
    pr: entry.title.includes("fusionnée") ? "merge" : "pr",
    permission: "shield",
    release: "refresh",
    github: "gh",
    device: "wifi",
  };
  if (entry.kind === "run" && entry.undone) return entry.by === "toi" ? "stop" : "warn";
  return icons[entry.kind];
}

/** The line's sentence: what happened, and to what. */
export function sentence(entry: ActivityEntry): string {
  const title = activityText(entry.title);
  if (entry.kind === "permission" && entry.text) return tr("labelled", title, entry.text);
  if (entry.threadTitle && entry.kind !== "permission") return `${title} – ${entry.threadTitle}`;
  return title;
}

/** What the grey line under it says: who, then where. */
export function metaOf(entry: ActivityEntry, projectName: string | undefined): string[] {
  return [
    BY_LABEL[entry.by],
    ...(entry.kind === "permission" && entry.threadTitle
      ? [entry.threadTitle]
      : projectName
        ? [projectName]
        : []),
  ];
}

/** Whether the line matches what was typed: its sentence, its text, its project. */
export function matches(entry: ActivityEntry, query: string, projectName?: string): boolean {
  const q = fold(query.trim());
  if (!q) return true;
  return [
    activityText(entry.title),
    entry.threadTitle,
    entry.text,
    projectName,
    BY_LABEL[entry.by],
  ].some((s) => !!s && fold(s).includes(q));
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

const pad = (n: number) => String(n).padStart(2, "0");

/** « 18:44 ». */
export const timeOf = (at: number) => {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const dayKey = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** « Aujourd'hui », « Hier », « Lundi 30 novembre », with its year when it is not this one. */
export function dayLabel(at: number, now: number): string {
  if (dayKey(at) === dayKey(now)) return tr("today");
  const n = new Date(now);
  if (dayKey(at) === dayKey(new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1, 12).getTime()))
    return usageText("yesterday");
  const d = new Date(at);
  const label = d.toLocaleDateString(region(), {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(d.getFullYear() !== n.getFullYear() ? { year: "numeric" } : {}),
  });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** The lines by day, newest first, as the server gave them. */
export function byDay(
  entries: readonly ActivityEntry[],
  now: number,
): { key: string; label: string; entries: ActivityEntry[] }[] {
  const days: { key: string; label: string; entries: ActivityEntry[] }[] = [];
  for (const entry of entries) {
    const key = dayKey(entry.at);
    const last = days.at(-1);
    if (last?.key === key) last.entries.push(entry);
    else days.push({ key, label: dayLabel(entry.at, now), entries: [entry] });
  }
  return days;
}

/** « il y a 12 min », « il y a 3 h », « il y a 2 j ». */
export function ago(at: number, now: number): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return tr("justNow");
  if (min < 60) return tr("minutesAgo", min);
  const h = Math.floor(min / 60);
  if (h < 24) return tr("hoursAgo", h);
  return tr("daysAgo", Math.floor(h / 24));
}

/** The thread's access, as the composer names it. */
export const ACCESS_LABEL = {
  get supervised() {
    return tr("askFirst");
  },
  get edits() {
    return tr("autoEdits");
  },
  get full() {
    return tr("fullAccess");
  },
} as const;

/** Why it could happen, for a line an agent did; undefined when it says nothing more. */
export function whyItCould(entry: ActivityEntry): string | undefined {
  if (entry.by === "approuve") return usageText("approved");
  if (entry.by === "seul" && entry.access && (entry.kind === "pr" || entry.kind === "permission"))
    return entry.kind === "permission"
      ? usageText("threadAccessWidened")
      : ACCESS_LABEL[entry.access];
  return undefined;
}
