// Réglages › Mémoire: what the agents keep from one conversation to the next, read where each
// keeps it, as Claude Code, Hermes and MoonAgentic do:
// - MoonAgentic's shared memory, one for every project (`global`) and one per project, which
//   every agent is given when a session starts and reads with `read_memory`. Its notes are
//   the bullets and paragraphs of its text; what MoonAgentic sees of each (who wrote it, from
//   which words of the user, which threads it was given to) is kept beside it.
// - Claude Code's own notes of each project (auto memory): one file per note, with front
//   matter, in `~/.claude/projects/<the project's folder, made a name>/memory/`, beside the
//   `MEMORY.md` index it reads at the start of each session.
// - Hermes's, for him and each bot: entries separated by a line `§` in `memories/USER.md`
//   (about the user) and `memories/MEMORY.md` (his own notes) of the profile's folder.
// Nothing is made up: a note older than this page has no author, a file no use count.
import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  MEMORY_GLOBAL,
  type MemoryEntry,
  type MemoryGroup,
  type MemoryOverview,
  type MemoryReview,
  type MemoryWriter,
  type Project,
} from "@moonagentic/protocol";
import { MEMORY_NOTES_PREFIX, type Store } from "./store.ts";

/** How many of the threads a note was given to it keeps, newest first. */
export const KEPT_USES = 5;
/** At most this many characters of the user's words kept with a note. */
const MAX_WORDS = 400;
/** At most this many of Claude Code's notes read for one project. */
const MAX_CLAUDE_NOTES = 200;
/** A note's file read whole up to this size. */
const MAX_NOTE_FILE = 64 * 1024;
/** Claude Code shortens a folder's name past this length, and adds a hash of it. */
const CLAUDE_NAME_MAX = 200;

/** One note of a shared memory: its text on one line, and the lines it takes in the memory. */
export interface MemoryBlock {
  text: string;
  start: number;
  end: number;
  key: string;
}

const BULLET = /^\s{0,3}(?:[-*+•]|\d{1,3}[.)])\s+/;
const HEADING = /^\s{0,3}#{1,6}(?:\s|$)/;

/** The same key for the same words, wherever they are. */
export const keyOf = (text: string) => createHash("sha1").update(text).digest("hex").slice(0, 16);

/**
 * The notes of a shared memory: each bullet with the lines under it, and each paragraph.
 * Titles and blank lines only separate them.
 */
export function memoryBlocks(text: string): MemoryBlock[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: MemoryBlock[] = [];
  let open: { start: number; parts: string[] } | undefined;
  const close = (end: number) => {
    if (!open) return;
    const shown = open.parts.join(" ").replace(/\s+/g, " ").trim();
    if (shown) blocks.push({ text: shown, start: open.start, end, key: keyOf(shown) });
    open = undefined;
  };
  lines.forEach((line, i) => {
    if (!line.trim() || HEADING.test(line)) return close(i);
    if (BULLET.test(line)) {
      close(i);
      open = { start: i, parts: [line.replace(BULLET, "")] };
      return;
    }
    if (open) open.parts.push(line.trim());
    else open = { start: i, parts: [line.trim()] };
  });
  close(lines.length);
  return blocks;
}

/** The memory without the notes saying these words, and without the blank lines they leave. */
export function withoutNote(text: string, key: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const gone = new Set<number>();
  for (const block of memoryBlocks(text)) {
    if (block.key !== key) continue;
    for (let i = block.start; i < block.end; i += 1) gone.add(i);
  }
  return lines
    .filter((_, i) => !gone.has(i))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** What MoonAgentic saw of one note. Short names: one is kept for each note of each memory. */
interface Note {
  /** When it was written, by whom, in which thread, after which words of the user. */
  at?: number;
  by?: MemoryWriter;
  thread?: string;
  agent?: string;
  words?: { text: string; at: number };
  uses?: number;
  last?: number;
  used?: { thread: string; at: number; how: "start" | "read" }[];
}
type Notes = Record<string, Note>;

/** Who writes a shared memory, as `written` records it. */
export interface MemoryAuthor {
  by: MemoryWriter;
  threadId?: string;
  agent?: string;
  words?: { text: string; at: number };
}

/** The user's words as kept with a note: one paragraph, not too long. */
export function wordsOf(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return chars.length > MAX_WORDS
    ? `${chars
        .slice(0, MAX_WORDS - 1)
        .join("")
        .trimEnd()}…`
    : flat;
}

/** Where Claude Code keeps its own notes for a project's folder. */
export function claudeMemoryDir(claudeHome: string, folder: string): string | undefined {
  const name = folder.replace(/[^a-zA-Z0-9]/g, "-");
  const projects = path.join(claudeHome, "projects");
  if (name.length <= CLAUDE_NAME_MAX) return path.join(projects, name, "memory");
  // A long name ends with a hash of the folder: the one that starts the same.
  const start = `${name.slice(0, CLAUDE_NAME_MAX)}-`;
  try {
    const found = readdirSync(projects).find((d) => d.startsWith(start));
    return found ? path.join(projects, found, "memory") : undefined;
  } catch {
    return undefined;
  }
}

/** One of Claude Code's notes, read from its file. */
export interface ClaudeNote {
  file: string;
  name: string;
  text: string;
  body: string;
  type?: string;
  modifiedAt: number;
}

/** The note files Claude Code keeps in this folder, newest first; not its `MEMORY.md` index. */
export function readClaudeNotes(dir: string): ClaudeNote[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter(
      (n) =>
        n.toLowerCase().endsWith(".md") && n.toLowerCase() !== "memory.md" && !n.startsWith("."),
    );
  } catch {
    return [];
  }
  const notes: ClaudeNote[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    let source: string;
    let modifiedAt: number;
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.size > MAX_NOTE_FILE) continue;
      modifiedAt = stat.mtimeMs;
      source = readFileSync(file, "utf8").replace(/^﻿/, "");
    } catch {
      continue;
    }
    const head = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
    const fields = head?.[1] ?? "";
    const field = (key: string) =>
      new RegExp(`^\\s*${key}:[ \\t]*(.+)$`, "m")
        .exec(fields)?.[1]
        ?.trim()
        .replace(/^(["'])(.*)\1$/, "$2");
    const body = (head ? source.slice(head[0].length) : source).trim();
    const firstLine = body
      .split(/\r?\n/)
      .map((l) => l.replace(/^#+\s*/, "").trim())
      .find(Boolean);
    const text = field("description") || firstLine || field("name") || name.replace(/\.md$/i, "");
    const type = field("type");
    notes.push({
      file,
      name,
      text: text.replace(/\s+/g, " "),
      body,
      ...(type ? { type } : {}),
      modifiedAt,
    });
  }
  return notes.sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, MAX_CLAUDE_NOTES);
}

/** Forgets one of Claude Code's notes: its file, and the lines of its index that point to it. */
export function forgetClaudeNote(dir: string, name: string): void {
  if (
    !/^[^/\\:]+\.md$/i.test(name) ||
    /[\p{Cc}]/u.test(name) ||
    path.basename(name) !== name ||
    name.toLowerCase() === "memory.md" ||
    name.startsWith(".")
  ) {
    throw new Error("Note introuvable.");
  }
  const file = path.join(dir, name);
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new Error("Cette note n'y est plus.");
    }
    throw error;
  }
  if (!stat.isFile()) throw new Error("Note introuvable.");
  try {
    unlinkSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new Error("Cette note n'y est plus.");
    }
    throw error;
  }
  const index = path.join(dir, "MEMORY.md");
  let text: string;
  try {
    const indexStat = lstatSync(index);
    if (!indexStat.isFile() || indexStat.size > MAX_NOTE_FILE) return;
    text = readFileSync(index, "utf8");
  } catch {
    return;
  }
  const kept = text.split(/(?<=\n)/).filter((line) => !line.includes(`(${name})`));
  if (kept.join("") !== text) writeWhole(index, kept.join(""));
}

/** Hermes's line between two entries of a memory file. */
const HERMES_DELIMITER = "\n§\n";

/** The entries of one of Hermes's memory files, as Hermes reads them. */
export function hermesEntries(text: string): string[] {
  const seen = new Set<string>();
  return text
    .replace(/^﻿/, "")
    .split(/\r?\n§\r?\n/)
    .map((e) => e.trim())
    .filter((e) => e && !seen.has(e) && seen.add(e));
}

/** Forgets one entry of one of Hermes's memory files; the others are written as Hermes does. */
export function forgetHermesEntry(file: string, key: string): void {
  let text: string;
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > MAX_NOTE_FILE) throw new Error("Note introuvable.");
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new Error("Cette note n'y est plus.");
    }
    throw error;
  }
  const entries = hermesEntries(text);
  const kept = entries.filter((e) => keyOf(e.replace(/\s+/g, " ")) !== key);
  if (kept.length === entries.length) throw new Error("Cette note n'y est plus.");
  writeWhole(file, kept.join(HERMES_DELIMITER));
}

/** Writes a file at once: who reads it never sees half of it. */
function writeWhole(file: string, text: string): void {
  let mode: number | undefined;
  try {
    mode = lstatSync(file).mode & 0o777;
  } catch {
    // New file: default permissions.
  }
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  writeFileSync(temp, text, mode !== undefined ? { mode } : undefined);
  try {
    renameSync(temp, file);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Already gone.
    }
    throw error;
  }
}

/** A Hermes profile whose memory the page shows: Hermes himself, or one of his bots. */
export interface HermesProfile {
  profile: string;
  name: string;
  botId: string;
  main: boolean;
  home: () => Promise<string>;
}

/** What the page needs from the rest of the server. */
export interface MemoryContext {
  /** The projects shown: not locked, not put away, not Discussions. */
  projects: Project[];
  threadTitle: (threadId: string) => string | undefined;
  /** True when a thread belongs to a locked project and must not appear in global notes. */
  threadHidden?: (threadId: string) => boolean;
  review: MemoryReview[];
  hermes: HermesProfile[];
  claudeHome: string;
}

/** What changed in memory, so callers can suppress notifications for locked scopes/threads. */
export interface MemoryChange {
  scopes?: string[];
  threadId?: string;
}

export class MemoryBook {
  private readonly store: Store;
  private readonly changed: (info?: MemoryChange) => void;

  constructor(store: Store, changed: (info?: MemoryChange) => void) {
    this.store = store;
    this.changed = changed;
  }

  text(scope: string): string {
    return (
      scope === MEMORY_GLOBAL ? this.store.getGlobalMemory() : this.store.getProjectMemory(scope)
    ).text;
  }

  private write(scope: string, text: string): void {
    if (scope === MEMORY_GLOBAL) this.store.setGlobalMemory(text);
    else this.store.setProjectMemory(scope, text);
  }

  private notes(scope: string): Notes {
    const saved = this.store.getSetting<Notes>(`${MEMORY_NOTES_PREFIX}${scope}`, {}, "object");
    return saved && typeof saved === "object" ? saved : {};
  }

  private saveNotes(scope: string, notes: Notes): void {
    if (Object.keys(notes).length) this.store.setSetting(`${MEMORY_NOTES_PREFIX}${scope}`, notes);
    else this.store.deleteSetting(`${MEMORY_NOTES_PREFIX}${scope}`);
  }

  /**
   * A shared memory was just written: the notes that were not in it before are the author's,
   * those taken out are no longer followed. A note already there before MoonAgentic followed
   * them stays without an author.
   */
  written(scope: string, before: string, after: string, author?: MemoryAuthor): void {
    this.syncNotes(scope, before, after, author);
    this.changed({ scopes: [scope], ...(author?.threadId ? { threadId: author.threadId } : {}) });
  }

  private syncNotes(scope: string, before: string, after: string, author?: MemoryAuthor): void {
    const notes = this.notes(scope);
    const had = new Set(memoryBlocks(before).map((b) => b.key));
    const now = Date.now();
    const kept: Notes = {};
    for (const block of memoryBlocks(after)) {
      if (kept[block.key]) continue;
      kept[block.key] =
        notes[block.key] ??
        (had.has(block.key) || !author
          ? {}
          : {
              at: now,
              by: author.by,
              ...(author.threadId ? { thread: author.threadId } : {}),
              ...(author.agent ? { agent: author.agent } : {}),
              ...(author.words ? { words: author.words } : {}),
            });
    }
    this.saveNotes(scope, kept);
  }

  /** The notes of these memories were given to a thread's agent: at its start, or on asking. */
  read(scopes: string[], threadId: string, how: "start" | "read"): void {
    const now = Date.now();
    const touched: string[] = [];
    for (const scope of scopes) {
      const blocks = memoryBlocks(this.text(scope));
      if (!blocks.length) continue;
      const notes = this.notes(scope);
      for (const key of new Set(blocks.map((b) => b.key))) {
        const note = (notes[key] ??= {});
        note.uses = (note.uses ?? 0) + 1;
        note.last = now;
        note.used = [{ thread: threadId, at: now, how }, ...(note.used ?? [])].slice(0, KEPT_USES);
      }
      this.saveNotes(scope, notes);
      touched.push(scope);
    }
    if (touched.length) this.changed({ scopes: touched, threadId });
  }

  /** Adds the user's note at the end of a shared memory. */
  remember(scope: string, text: string): void {
    const line = text.replace(/\s+/g, " ").trim();
    if (!line) throw new Error("Écris d'abord la note.");
    const before = this.text(scope);
    if (memoryBlocks(before).some((b) => b.key === keyOf(line))) {
      throw new Error("Cette note y est déjà.");
    }
    const after = before ? `${before}\n- ${line}` : `- ${line}`;
    this.write(scope, after);
    this.written(scope, before, after, { by: "user" });
  }

  /** Takes a note out of a shared memory. */
  forget(scope: string, key: string): void {
    this.removeNote(scope, key);
    this.changed({ scopes: [scope] });
  }

  private removeNote(scope: string, key: string): void {
    const before = this.text(scope);
    if (!memoryBlocks(before).some((b) => b.key === key))
      throw new Error("Cette note n'y est plus.");
    const after = withoutNote(before, key);
    this.write(scope, after);
    this.syncNotes(scope, before, after);
  }

  /** Moves a note to another shared memory, with what MoonAgentic saw of it. */
  move(from: string, key: string, to: string): void {
    if (from === to) return;
    const source = this.text(from);
    const block = memoryBlocks(source).find((b) => b.key === key);
    if (!block) throw new Error("Cette note n'y est plus.");
    const before = this.text(to);
    const there = memoryBlocks(before).some((b) => b.key === key);
    const after = there ? before : before ? `${before}\n- ${block.text}` : `- ${block.text}`;
    // Written there first: a memory too full to take it leaves the note where it was.
    if (!there) this.write(to, after);
    const note = this.notes(from)[key];
    if (note) {
      const notes = this.notes(to);
      notes[key] = { ...note, ...notes[key] };
      this.saveNotes(to, notes);
    }
    this.syncNotes(to, before, after);
    this.removeNote(from, key);
    this.changed({ scopes: [from, to] });
  }

  /** The notes of one shared memory, as the page shows them. */
  private moonEntries(scope: string, label: string, ctx: MemoryContext): MemoryEntry[] {
    const notes = this.notes(scope);
    const seen = new Set<string>();
    const hidden = (threadId: string) => !!ctx.threadHidden?.(threadId);
    return memoryBlocks(this.text(scope)).flatMap((block): MemoryEntry[] => {
      if (seen.has(block.key)) return [];
      seen.add(block.key);
      const note = notes[block.key] ?? {};
      const title = (id: string) => ctx.threadTitle(id) ?? "";
      const hiddenOrigin = !!note.thread && hidden(note.thread);
      const visibleUsed = (note.used ?? []).filter((u) => !hidden(u.thread));
      const lastUsed = note.used?.length ? visibleUsed[0]?.at : note.last;
      return [
        {
          id: `moon:${scope}:${block.key}`,
          source: "moon",
          text: block.text,
          scope,
          scopeLabel: label,
          ...(note.by
            ? {
                learned: {
                  by: note.by,
                  ...(note.at ? { at: note.at } : {}),
                  ...(note.thread && !hiddenOrigin
                    ? { threadId: note.thread, threadTitle: title(note.thread) }
                    : {}),
                  ...(note.agent ? { agent: note.agent } : {}),
                  ...(note.words && !hiddenOrigin ? { words: note.words } : {}),
                },
              }
            : {}),
          ...(note.uses ? { uses: note.uses } : {}),
          ...(lastUsed ? { lastUsed } : {}),
          ...(visibleUsed.length
            ? {
                usedIn: visibleUsed.map((u) => ({
                  threadId: u.thread,
                  title: title(u.thread),
                  at: u.at,
                  how: u.how,
                })),
              }
            : {}),
          forget: true,
          move: true,
        },
      ];
    });
  }

  /** Every note the agents keep, by where it applies; and those waiting on the user. */
  async overview(ctx: MemoryContext): Promise<MemoryOverview> {
    const you: MemoryEntry[] = this.moonEntries(MEMORY_GLOBAL, "Partout", ctx);
    const groups: MemoryGroup[] = [];
    for (const project of ctx.projects) {
      const entries = this.moonEntries(project.id, project.name, ctx);
      const dir = claudeMemoryDir(ctx.claudeHome, project.path);
      for (const note of dir ? readClaudeNotes(dir) : []) {
        entries.push({
          id: `claude:${project.id}:${note.name}`,
          source: "claude",
          text: note.text,
          ...(note.body && note.body !== note.text ? { body: note.body } : {}),
          scope: project.id,
          scopeLabel: project.name,
          learned: { by: "agent", agent: "Claude Code", at: note.modifiedAt },
          file: { name: note.name, path: note.file, modifiedAt: note.modifiedAt },
          ...(note.type ? { claudeType: note.type } : {}),
          forget: true,
          move: false,
        });
      }
      if (entries.length) {
        groups.push({
          id: `project:${project.id}`,
          title: project.name,
          kind: "project",
          projectId: project.id,
          entries,
        });
      }
    }
    for (const bot of ctx.hermes) {
      let home: string;
      try {
        home = await bot.home();
      } catch {
        continue;
      }
      const scope = `hermes:${bot.profile}`;
      const own: MemoryEntry[] = [];
      for (const [target, fileName] of [
        ["user", "USER.md"],
        ["memory", "MEMORY.md"],
      ] as const) {
        const file = path.join(home, "memories", fileName);
        let text: string;
        let modifiedAt: number;
        try {
          const stat = lstatSync(file);
          if (!stat.isFile() || stat.size > MAX_NOTE_FILE) continue;
          modifiedAt = stat.mtimeMs;
          text = readFileSync(file, "utf8");
        } catch {
          continue;
        }
        const seenKeys = new Set<string>();
        for (const entry of hermesEntries(text)) {
          const line = entry.replace(/\s+/g, " ");
          const key = keyOf(line);
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          const shown: MemoryEntry = {
            id: `hermes:${bot.profile}:${target}:${key}`,
            source: "hermes",
            text: line,
            ...(entry.includes("\n") ? { body: entry } : {}),
            scope,
            scopeLabel: bot.name,
            learned: { by: "agent", agent: bot.name },
            file: { name: fileName, path: file, modifiedAt },
            ...(target === "user" ? { aboutUser: true as const } : {}),
            forget: true,
            move: false,
          };
          // What Hermes himself knows of the user is about the user, as the notes for everywhere.
          if (bot.main && target === "user") you.push(shown);
          else own.push(shown);
        }
      }
      if (own.length) {
        groups.push({
          id: scope,
          title: bot.name,
          kind: "hermes",
          botId: bot.botId,
          entries: own,
        });
      }
    }
    if (you.length)
      groups.unshift({ id: "you", title: "À propos de toi", kind: "you", entries: you });
    return {
      groups,
      review: ctx.review,
      scopes: [
        { id: MEMORY_GLOBAL, label: "Partout" },
        ...ctx.projects.map((p) => ({ id: p.id, label: p.name })),
      ],
    };
  }

  /** Forgets a note where it is kept, by the id the page gave it. */
  async forgetEntry(entryId: string, ctx: MemoryContext): Promise<void> {
    const [source, ...rest] = entryId.split(":");
    if (source === "moon") {
      const [scope, key] = rest;
      if (!scope || !key || !this.knownScope(scope, ctx)) throw new Error("Note introuvable.");
      this.forget(scope, key);
      return;
    }
    if (source === "claude") {
      const [projectId, ...name] = rest;
      const project = ctx.projects.find((p) => p.id === projectId);
      const dir = project && claudeMemoryDir(ctx.claudeHome, project.path);
      if (!dir) throw new Error("Note introuvable.");
      forgetClaudeNote(dir, name.join(":"));
      this.changed({ scopes: [project.id] });
      return;
    }
    if (source === "hermes") {
      const [profile, target, key] = rest;
      const bot = ctx.hermes.find((b) => b.profile === profile);
      const fileName = target === "user" ? "USER.md" : target === "memory" ? "MEMORY.md" : "";
      if (!bot || !fileName || !key) throw new Error("Note introuvable.");
      forgetHermesEntry(path.join(await bot.home(), "memories", fileName), key);
      this.changed();
      return;
    }
    throw new Error("Note introuvable.");
  }

  /** Moves a note of a shared memory, by the id the page gave it, to another scope. */
  moveEntry(entryId: string, to: string, ctx: MemoryContext): void {
    const [source, scope, key] = entryId.split(":");
    if (source !== "moon" || !scope || !key)
      throw new Error("Seule la mémoire de MoonAgentic se déplace.");
    if (!this.knownScope(scope, ctx) || !this.knownScope(to, ctx))
      throw new Error("Projet introuvable.");
    this.move(scope, key, to);
  }

  /** `global`, or a project the page shows. */
  knownScope(scope: string, ctx: MemoryContext): boolean {
    return scope === MEMORY_GLOBAL || ctx.projects.some((p) => p.id === scope);
  }
}
