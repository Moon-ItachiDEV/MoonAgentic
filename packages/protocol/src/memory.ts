// Réglages › Mémoire: what the agents keep from one conversation to the next, read where each
// keeps it. MoonAgentic's shared memory (for every project, or one), the notes Claude Code
// writes itself in each project, and what Hermes and each bot keep about the user and their
// work. Only what is really there: a note nobody has read yet shows no use.

/** The scope of the notes every agent of every project reads. */
export const MEMORY_GLOBAL = "global";

/** Where a note is kept: MoonAgentic's shared memory, Claude Code's own, or Hermes's. */
export type MemorySource = "moon" | "claude" | "hermes";

/** Who wrote a note: the user, an agent in a thread, a coordinator, an agent on its own. */
export type MemoryWriter = "user" | "thread" | "coordinator" | "agent";

/** A thread that was given a note: when it started, or when its agent read the memory again. */
export interface MemoryUse {
  threadId: string;
  /** The thread's title, or empty once it is gone. */
  title: string;
  at: number;
  how: "start" | "read";
}

export interface MemoryEntry {
  /** Stable while the note says the same thing: what `memory.forget` and `memory.move` name. */
  id: string;
  source: MemorySource;
  /** The note on one line. */
  text: string;
  /** The whole note when it says more than its line: a Claude Code note's text. */
  body?: string;
  /** `global`, a project's id, or `hermes:<profile>` for Hermes and his bots. */
  scope: string;
  /** Where it applies, as the page says it. */
  scopeLabel: string;
  /** How it was learned, when that was seen: notes older than this page have none. */
  learned?: {
    by: MemoryWriter;
    at?: number;
    threadId?: string;
    threadTitle?: string;
    /** The agent that keeps it, for notes agents keep themselves. */
    agent?: string;
    /** The user's last words in that thread before it was written. */
    words?: { text: string; at: number };
  };
  /** The file it is kept in, for notes an agent keeps in its own files. */
  file?: { name: string; path: string; modifiedAt: number };
  /** Times it was given to an agent, since MoonAgentic counts them. */
  uses?: number;
  lastUsed?: number;
  /** The last threads it was given to, newest first. */
  usedIn?: MemoryUse[];
  /** What Claude Code says the note is about: user, feedback, project, reference. */
  claudeType?: string;
  /** Hermes keeps it about the user (USER.md) rather than about his work (MEMORY.md). */
  aboutUser?: true;
  forget: boolean;
  /** Can go to another scope of MoonAgentic's shared memory. */
  move: boolean;
}

export interface MemoryGroup {
  id: string;
  title: string;
  /** `you`: what applies everywhere; then each project; then Hermes and each bot. */
  kind: "you" | "project" | "hermes";
  projectId?: string;
  botId?: string;
  entries: MemoryEntry[];
}

/** A note an agent asks to write in a project's shared memory, waiting on the user. */
export interface MemoryReview {
  threadId: string;
  /** The permission request to answer with `permission.respond` (allow / reject). */
  itemId: string;
  threadTitle: string;
  projectId: string;
  projectName: string;
  text: string;
  /** Replaces the whole memory rather than adding to it. */
  replace: boolean;
  at: number;
}

export interface MemoryOverview {
  groups: MemoryGroup[];
  review: MemoryReview[];
  /** Where a note of MoonAgentic's shared memory can apply: everywhere, then each project. */
  scopes: { id: string; label: string }[];
}
