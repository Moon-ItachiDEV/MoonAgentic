import { time } from "./i18n/locale.ts";
import { tr } from "./i18n/text.ts";
// What Réglages › Mémoire says of a note, apart from the page: pure, for its tests.
import type { MemoryEntry, MemoryGroup, MemoryOverview } from "@moonagentic/protocol";
import type { IconName } from "./v2/sprite.ts";

/** « maintenant », « 5 min », « 3 h », « 2 j »: the end of a line. */
export function shortWhen(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return tr("now");
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? tr("hoursShort", hours) : tr("daysShort", Math.floor(hours / 24));
}

/** « à l'instant », « il y a 5 min », « il y a 3 h », « il y a 2 j ». */
export function longWhen(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return tr("justNow");
  if (minutes < 60) return tr("minutesAgo", minutes);
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? tr("hoursAgo", hours) : tr("daysAgo", Math.floor(hours / 24));
}

/** The icon of a note's line: who wrote it, or the file it is kept in. */
export function entryIcon(entry: MemoryEntry): IconName {
  if (entry.file) return "file";
  switch (entry.learned?.by) {
    case "user":
      return "person";
    case "thread":
      return "bubble";
    case "coordinator":
      return "branch";
    default:
      return "book";
  }
}

/** What the line says of where the note comes from, on its right. */
export function entrySource(entry: MemoryEntry): string {
  if (entry.file) return entry.file.name;
  switch (entry.learned?.by) {
    case "user":
      return tr("you");
    case "thread":
      return tr("termThread");
    case "coordinator":
      return tr("coordinator");
    default:
      return "";
  }
}

/** « Par toi », « Dans le fil « … » », « Par Claude Code ». */
export function learnedText(entry: MemoryEntry): string | undefined {
  const learned = entry.learned;
  if (!learned) return undefined;
  switch (learned.by) {
    case "user":
      return tr("byYou");
    case "coordinator":
      return tr("byCoordinator");
    case "thread":
      return learned.threadTitle ? tr("learnedIn", learned.threadTitle) : tr("inDeleted");
    case "agent":
      return tr("byAuthor", learned.agent ?? tr("anAgent"));
  }
}

/** Letters without accents, in lower case: « Équipe » is found by « equipe ». */
const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** The groups with only the notes that say what is searched. */
export function searchGroups(groups: MemoryGroup[], query: string): MemoryGroup[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return groups;
  return groups.flatMap((g) => {
    const entries = g.entries.filter((e) => {
      const hay = fold(`${e.text} ${e.body ?? ""} ${e.scopeLabel} ${e.file?.name ?? ""}`);
      return words.every((w) => hay.includes(w));
    });
    return entries.length ? [{ ...g, entries }] : [];
  });
}

/** The notes given to an agent since the page last read them: their line flashes once. */
export function freshlyUsed(before: MemoryOverview | undefined, after: MemoryOverview): string[] {
  if (!before) return [];
  const uses = new Map(before.groups.flatMap((g) => g.entries.map((e) => [e.id, e.uses ?? 0])));
  return after.groups.flatMap((g) =>
    g.entries.filter((e) => (e.uses ?? 0) > (uses.get(e.id) ?? 0)).map((e) => e.id),
  );
}

/** When the note itself was last written: by MoonAgentic, or its file on disk. */
export function writtenAt(entry: MemoryEntry): number | undefined {
  return entry.learned?.at ?? entry.file?.modifiedAt;
}

/** Written since midnight, where the page is read. */
export function writtenToday(entry: MemoryEntry, now = Date.now()): boolean {
  const at = writtenAt(entry);
  if (at === undefined) return false;
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  return at >= midnight.getTime();
}

/** « Ajoutée à 11:40 », « Modifiée à 14:02 » (a file), « Ajoutée à l'instant »: the dot of the day. */
export function todayLabel(entry: MemoryEntry, now = Date.now()): string {
  const at = writtenAt(entry) ?? now;
  const verb = entry.file ? tr("updated") : tr("added");
  if (now - at < 60_000) return tr("nowLabel", verb);
  return tr("when", verb, time(at));
}

/** The notes that appeared or changed words since the page last read them: their line comes in. */
export function freshlyWritten(
  before: MemoryOverview | undefined,
  after: MemoryOverview,
): string[] {
  if (!before) return [];
  const texts = new Map(before.groups.flatMap((g) => g.entries.map((e) => [e.id, e.text])));
  return after.groups.flatMap((g) =>
    g.entries.filter((e) => texts.get(e.id) !== e.text).map((e) => e.id),
  );
}
