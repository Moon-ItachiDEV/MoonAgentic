/** What « /log » gets from the server's journal, over `POST /api/log`. */
export interface ServerJournal {
  generatedAt: number;
  version?: string;
  /** Lines naming the thread asked for or the coordinator that opened it, oldest first. */
  about: string[];
  /** The end of today's file, oldest first; empty while a project is locked. */
  recent: string[];
  /** The GitHub sign-in's lines from yesterday and today, oldest first: kept even when locked. */
  github?: string[];
  /** A project is locked: the end of the file is not given. */
  masked: boolean;
  /** The model the thread's agent runs on right now, when it runs. */
  running?: string;
}
