/**
 * What happened in MoonAgentic, one line per fact, as the server wrote it down at the time:
 * Réglages › Activité lists them, newest first, over `POST /api/activity`.
 */

/** What a line is about. */
export const ACTIVITY_KINDS = [
  "thread",
  "run",
  "pr",
  "permission",
  "release",
  "github",
  "device",
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/**
 * Who it came from: an agent, the coordinator or MoonAgentic on its own (`seul`), the user
 * (`toi`), an agent the user allowed (`approuve`), or someone on GitHub, outside the app
 * (`github`).
 */
export const ACTIVITY_BY = ["seul", "toi", "approuve", "github"] as const;
export type ActivityBy = (typeof ACTIVITY_BY)[number];

export interface ActivityEntry {
  id: string;
  at: number;
  kind: ActivityKind;
  by: ActivityBy;
  /** Stopped, refused or closed without being merged: it did not happen as asked. */
  undone?: true;
  /** What happened, as a sentence: « Fil ouvert : … », « PR #12 fusionnée ». */
  title: string;
  projectId?: string;
  threadId?: string;
  /** The thread's title when it happened, for a thread since removed. */
  threadTitle?: string;
  agentId?: string;
  model?: string;
  /** The pull request on GitHub. */
  url?: string;
  /** More about it: the error, the command allowed, why a sign-in was lost. */
  text?: string;
  /** How long it took: an agent's turn. */
  ms?: number;
  /** The thread's access when an agent did it: why it could. */
  access?: "supervised" | "edits" | "full";
}

/** One page of the history: newest first, `more` when older lines are left. */
export interface ActivityPage {
  entries: ActivityEntry[];
  more: boolean;
}

/** Lines of the history a page holds at most. */
export const ACTIVITY_PAGE = 80;
