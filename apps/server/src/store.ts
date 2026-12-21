import { chmodSync, readdirSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { Checkpoints, SHRINK_PAGES } from "./checkpoints.ts";
import { backup, DatabaseSync, type StatementSync } from "node:sqlite";
import {
  type ActivityEntry,
  AGENT_STOPPED,
  MAX_PROJECT_MEMORY,
  utf8Bytes,
  type ActivityDay,
  type AgentSetting,
  type Item,
  type ModelChoice,
  type PermissionMode,
  type PlannerTask,
  type Project,
  type SearchHit,
  type Thread,
  type UsageRow,
  type ThreadStatus,
  type Workspace,
} from "@moonagentic/protocol";
import { isAgentSetting, isModelChoice, isRecord } from "./saved-shapes.ts";

export interface ProjectMemoryRecord {
  text: string;
  updatedAt?: number;
}

const PROJECT_MEMORY_PREFIX = "projectMemory:";
const GLOBAL_MEMORY = "globalMemory";
/** What MoonAgentic saw of each note of a shared memory: who wrote it, who it was given to. */
export const MEMORY_NOTES_PREFIX = "memoryNotes:";

export interface AgentModels {
  models: ModelChoice[];
  /** What the agent picks on its own for a new session. */
  current: string;
  /** Its other settings, with the value it picks on its own as `current`. */
  settings?: AgentSetting[];
  /** Settings observed per model id, when choices (such as reasoning effort) vary by model. */
  modelSettings?: Record<string, AgentSetting[]>;
  modelSettingsAt?: Record<string, number>;
  /** When this model list was last confirmed from a live session. */
  updatedAt?: number;
}

interface ThreadRow {
  id: string;
  project_id: string;
  title: string;
  agent_id: string;
  status: ThreadStatus;
  permission_mode: PermissionMode;
  error: string | null;
  model: string | null;
  workspace: string | null;
  /** JSON of the thread's optional state: settings, usage, canCompact, commands, pinned. */
  extra: string | null;
  acp_session_id: string | null;
  created_at: number;
  updated_at: number;
}

type ThreadExtra = Pick<
  Thread,
  | "suspension"
  | "variant"
  | "settings"
  | "settingsApplied"
  | "usage"
  | "canCompact"
  | "commands"
  | "pinned"
  | "unread"
  | "quietSince"
  | "inLine"
  | "archived"
  | "pr"
  | "summary"
  | "kind"
  | "openedBy"
  | "taskKey"
  | "verifies"
  | "pendingPlan"
  | "work"
  | "held"
  | "queue"
  | "prWatch"
  | "quota"
  | "parentId"
  | "role"
  | "worksIn"
  | "helper"
  | "prReview"
  | "plan"
  | "bot"
>;

/** Why a turn found at work on start is over: the server stopped under it. */
export const SERVER_STOPPED = "Le serveur s'est arrêté pendant ce tour.";

/** What says where a thread works. */
export type ThreadPlace = Pick<
  Thread,
  "id" | "projectId" | "title" | "workspace" | "worksIn" | "createdAt"
>;

const extraOf = (thread: ThreadExtra): string | null => {
  const extra: ThreadExtra = {
    ...(thread.variant ? { variant: thread.variant } : {}),
    ...(thread.settings ? { settings: thread.settings } : {}),
    ...(thread.settingsApplied !== undefined ? { settingsApplied: thread.settingsApplied } : {}),
    ...(thread.usage ? { usage: thread.usage } : {}),
    ...(thread.canCompact ? { canCompact: true } : {}),
    ...(thread.commands?.length ? { commands: thread.commands } : {}),
    ...(thread.pinned ? { pinned: true } : {}),
    ...(thread.unread ? { unread: true } : {}),
    ...(thread.quietSince ? { quietSince: thread.quietSince } : {}),
    ...(thread.inLine ? { inLine: true } : {}),
    ...(thread.archived ? { archived: true } : {}),
    ...(thread.pr ? { pr: thread.pr } : {}),
    ...(thread.summary ? { summary: thread.summary } : {}),
    ...(thread.kind ? { kind: thread.kind } : {}),
    ...(thread.openedBy ? { openedBy: thread.openedBy } : {}),
    ...(thread.taskKey ? { taskKey: thread.taskKey } : {}),
    ...(thread.verifies ? { verifies: thread.verifies } : {}),
    ...(thread.pendingPlan ? { pendingPlan: true } : {}),
    ...(thread.suspension ? { suspension: thread.suspension } : {}),
    ...(thread.work ? { work: thread.work } : {}),
    ...(thread.held ? { held: thread.held } : {}),
    ...(thread.queue?.length ? { queue: thread.queue } : {}),
    ...(thread.prWatch ? { prWatch: thread.prWatch } : {}),
    ...(thread.quota ? { quota: thread.quota } : {}),
    ...(thread.parentId ? { parentId: thread.parentId } : {}),
    ...(thread.role ? { role: thread.role } : {}),
    ...(thread.worksIn ? { worksIn: thread.worksIn } : {}),
    ...(thread.helper ? { helper: thread.helper } : {}),
    ...(thread.prReview ? { prReview: thread.prReview } : {}),
    ...(thread.plan?.entries.length ? { plan: thread.plan } : {}),
    ...(thread.bot ? { bot: thread.bot } : {}),
  };
  return Object.keys(extra).length ? JSON.stringify(extra) : null;
};

export { isRecord };

/** The JSON of a column that holds a record; anything else is a damaged row. */
function recordOf<T>(json: string): T {
  const value: unknown = JSON.parse(json);
  if (!isRecord(value)) throw new Error("ce n'est pas un objet JSON");
  return value as T;
}

const toThread = (row: ThreadRow): Thread => ({
  id: row.id,
  projectId: row.project_id,
  title: row.title,
  agentId: row.agent_id,
  status: row.status,
  permissionMode: row.permission_mode,
  ...(row.model ? { model: row.model } : {}),
  ...(row.workspace ? { workspace: recordOf<Workspace>(row.workspace) } : {}),
  ...(row.extra ? recordOf<ThreadExtra>(row.extra) : {}),
  ...(row.error ? { error: row.error } : {}),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const TEXT_ITEMS = new Set(["user", "agent", "thought"]);

/** An item of a timeline, as written: a record with an id and a kind, its text a text. */
function parseItem(data: string): Item {
  const item = recordOf<Record<string, unknown>>(data);
  if (typeof item.id !== "string" || typeof item.kind !== "string") {
    throw new Error("ce n'est pas un élément de fil");
  }
  if (TEXT_ITEMS.has(item.kind) && typeof item.text !== "string") {
    throw new Error("son texte n'est pas un texte");
  }
  return item as unknown as Item;
}

/** The broad kind of a saved value: what its reader relies on before it looks any closer. */
type SettingKind = "array" | "object" | "string" | "number" | "boolean";
const kindOf = (value: unknown): SettingKind | "null" | "other" =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? "array"
      : typeof value === "object" ||
          typeof value === "string" ||
          typeof value === "number" ||
          typeof value === "boolean"
        ? (typeof value as SettingKind)
        : "other";

/**
 * A write not even tried, because the database refuses writes for now and what waits must
 * be written first. Taken as the refusal itself wherever one is.
 */
export class StorageRefused extends Error {
  readonly trouble: string;
  constructor(trouble: string) {
    super(`${trouble} : rien n'a été enregistré.`);
    this.name = "StorageRefused";
    this.trouble = trouble;
  }
}

/** How long a write waits for another program to let go of the database before it fails. */
export const BUSY_TIMEOUT_MS = 2000;

/**
 * Why the database refused a write, in the user's words, when the cause is outside the
 * server: a full disk, another program holding the file, a disk that cannot be written.
 * Nothing for any other error.
 */
export function storageTrouble(error: unknown): string | undefined {
  if (error instanceof StorageRefused) return error.trouble;
  const failure = error as { code?: unknown; errcode?: unknown } | null;
  if (failure?.code !== "ERR_SQLITE_ERROR" || typeof failure.errcode !== "number") {
    return undefined;
  }
  // The low byte is the kind of failure; the rest only says where it happened.
  switch (failure.errcode & 0xff) {
    case 13:
      return "Disque plein";
    case 5:
    case 6:
      return "Base verrouillée par un autre programme";
    case 8:
    case 10:
    case 14:
      return "Écriture impossible sur le disque";
    default:
      return undefined;
  }
}

/** How many items of a timeline a screen gets at a time. */
export const PAGE_ITEMS = 120;
/** How far back a page may start to begin with the user's message of its first turn. */
const PAGE_TURN_REACH = 400;
/** How many items come with the one a page was asked to reach, before it. */
const PAGE_BEFORE_REACHED = 10;

/** Text kept before and after a match: little before, so the match shows on one line. */
const SNIPPET_BEFORE = 30;
const SNIPPET_AFTER = 90;

/** Text without case or accents, so « etat » finds « État ». */
export const fold = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The text around the first match, on one line. */
export function snippet(text: string, query: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const folded = fold(flat);
  // Folding keeps each letter in place, except in rare scripts: then the start will do.
  const found = folded.length === flat.length ? folded.indexOf(fold(query)) : -1;
  const at = found === -1 ? flat.toLowerCase().indexOf(query.toLowerCase()) : found;
  if (at === -1) return flat.slice(0, SNIPPET_BEFORE + SNIPPET_AFTER);
  const start = Math.max(0, at - SNIPPET_BEFORE);
  const end = Math.min(flat.length, at + query.length + SNIPPET_AFTER);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

/**
 * Predicate selecting open permission prompts and open question forms safely even when a row's
 * JSON is damaged. Shared between migration 11's partial index and `recoverAfterRestart()` so
 * SQLite uses `items_open_prompts` instead of scanning the whole `items` table on every start.
 */
const OPEN_PROMPTS_WHERE =
  "CASE WHEN json_valid(data) THEN (json_extract(data, '$.kind') = 'permission' AND json_extract(data, '$.outcome') IS NULL) OR (json_extract(data, '$.kind') = 'tool' AND json_extract(data, '$.form') = 'open') END";

/**
 * The schema's history, one step per version, kept in `PRAGMA user_version`. A step is
 * only ever added at the end: a database is brought up to date by the steps it has not run.
 */
export const MIGRATIONS: ((db: DatabaseSync) => void)[] = [
  // 1. The schema before it had a version (jalons 1 to 6a): written so that a database of
  // that time, which may lack the later columns, ends up the same.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        status TEXT NOT NULL,
        permission_mode TEXT NOT NULL,
        error TEXT,
        acp_session_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS items (
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (thread_id, id)
      );
      CREATE INDEX IF NOT EXISTS items_by_seq ON items(thread_id, seq);
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS agent_models (
        agent_id TEXT PRIMARY KEY,
        data TEXT NOT NULL
      );
    `);
    const threadColumns = db.prepare(`PRAGMA table_info(threads)`).all() as { name: string }[];
    for (const column of ["model", "workspace", "extra"]) {
      if (!threadColumns.some((c) => c.name === column)) {
        db.exec(`ALTER TABLE threads ADD COLUMN ${column} TEXT`);
      }
    }
  },
  // 2. The planner's cards (jalon 8a). A project's numbers go on from `plan_next`.
  (db) => {
    db.exec(`
      CREATE TABLE plan_tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        number INTEGER NOT NULL,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX plan_tasks_by_project ON plan_tasks(project_id, number);
      ALTER TABLE projects ADD COLUMN plan_next INTEGER NOT NULL DEFAULT 1;
    `);
  },
  // 3. The tasks planned for later (jalon 8c).
  (db) => {
    db.exec(`
      CREATE TABLE schedules (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
  },
  // 4. The search's own index (V2), so finding a message no longer reads every message.
  // `search_docs` numbers each message that can be found, in the order they were written,
  // and says whether the index has its latest text; `search_fts` holds that text, folded,
  // cut in groups of three letters so any part of a word is found. Which messages hold a
  // group is all it keeps (`detail = none`): half the size, and the text itself settles
  // the rest. The index is filled outside this step, a little at a time.
  (db) => {
    // Only what the user or an agent said; MoonAgentic's own messages to its agents are left out.
    const found = `json_extract(NEW.data, '$.kind') IN ('user', 'agent')
      AND json_extract(NEW.data, '$.byTeam') IS NOT 1`;
    // A message written again, as an answer that grows, is only marked: its text is
    // indexed later, once, instead of at each write.
    const mark = `
      UPDATE search_docs SET stale = 1
        WHERE thread_id = NEW.thread_id AND item_id = NEW.id AND stale = 0;
      INSERT INTO search_docs (thread_id, item_id) SELECT NEW.thread_id, NEW.id
        WHERE NOT EXISTS (
          SELECT 1 FROM search_docs WHERE thread_id = NEW.thread_id AND item_id = NEW.id
        );`;
    db.exec(`
      CREATE TABLE search_docs (
        n INTEGER PRIMARY KEY,
        thread_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        stale INTEGER NOT NULL DEFAULT 1,
        UNIQUE (thread_id, item_id)
      );
      CREATE INDEX search_docs_stale ON search_docs(n) WHERE stale = 1;
      CREATE VIRTUAL TABLE search_fts USING fts5(
        text, tokenize = 'trigram case_sensitive 1', detail = none
      );
      CREATE TRIGGER items_search_insert AFTER INSERT ON items WHEN ${found} BEGIN ${mark} END;
      CREATE TRIGGER items_search_update AFTER UPDATE OF data ON items WHEN ${found}
        BEGIN ${mark} END;
      -- Fires for a thread's or a project's messages too, deleted with it.
      CREATE TRIGGER items_search_delete AFTER DELETE ON items BEGIN
        DELETE FROM search_fts WHERE rowid = (
          SELECT n FROM search_docs WHERE thread_id = OLD.thread_id AND item_id = OLD.id
        );
        DELETE FROM search_docs WHERE thread_id = OLD.thread_id AND item_id = OLD.id;
      END;
      INSERT INTO search_docs (thread_id, item_id)
        SELECT thread_id, id FROM items
          WHERE json_extract(data, '$.kind') IN ('user', 'agent')
            AND json_extract(data, '$.byTeam') IS NOT 1
          ORDER BY json_extract(data, '$.at'), rowid;
    `);
  },
  // 5. The home page's activity map counts messages per day: an index of when each message
  // was written, holding only what the user or an agent said, so counting reads that index
  // alone, never the messages themselves.
  (db) => {
    db.exec(`
      CREATE INDEX items_activity_at ON items(json_extract(data, '$.at'))
        WHERE json_extract(data, '$.kind') IN ('user', 'agent')
          AND json_extract(data, '$.byTeam') IS NOT 1;
    `);
  },
  // 6. The devices paired with this MoonAgentic, each with a token of its own. Only a hash of
  // the token is kept: a copy of the database opens nothing.
  (db) => {
    db.exec(`
      CREATE TABLE devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        last_seen INTEGER
      );
    `);
  },
  // 7. Where Web Push reaches the devices that asked for it: the push service's address and
  // the keys the browser gave to encrypt for it. A revoked device's go with it.
  (db) => {
    db.exec(`
      CREATE TABLE push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        device_id TEXT,
        muted TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL
      );
    `);
  },
  // 8. The planner and planned tasks were removed.
  (db) => {
    db.exec(`
      DROP TABLE IF EXISTS plan_tasks;
      DROP TABLE IF EXISTS schedules;
    `);
  },
  // 9. What each agent turn used, as its agent counted it (Réglages › Utilisation). Kept
  // when its thread or project goes: what was used was used.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS turn_usage (
        at INTEGER NOT NULL,
        project_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        model TEXT,
        tokens INTEGER NOT NULL,
        input INTEGER NOT NULL,
        output INTEGER NOT NULL,
        cached INTEGER NOT NULL,
        cost REAL,
        currency TEXT
      );
      CREATE INDEX IF NOT EXISTS turn_usage_at ON turn_usage(at);
    `);
  },
  // 10. The history of what happened (Réglages › Activité): one line per fact, as it happened.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS activity (
        id TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        project_id TEXT,
        thread_id TEXT,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS activity_at ON activity (at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS activity_thread ON activity (thread_id);
    `);
  },
  // 11. Partial index for open permission prompts and question forms so startup recovery
  // does not scan the entire items history on every restart.
  (db) => {
    db.exec(`
      CREATE INDEX IF NOT EXISTS items_open_prompts
        ON items(thread_id)
        WHERE ${OPEN_PROMPTS_WHERE};
    `);
  },
  // 12. The Planner: what the user wants done later, each task as it stands. Kept when its
  // thread goes: the agenda still says what was done that day.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS planner_tasks (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        data TEXT NOT NULL
      );
    `);
  },
  // 13. Secondary indexes on `threads` for project lookups/cascades, recency ordering,
  // crash recovery (`status`), and `firstThreadAt()` (`created_at`).
  (db) => {
    db.exec(`
      CREATE INDEX IF NOT EXISTS threads_project_id ON threads(project_id);
      CREATE INDEX IF NOT EXISTS threads_updated_at ON threads(updated_at DESC);
      CREATE INDEX IF NOT EXISTS threads_status ON threads(status);
      CREATE INDEX IF NOT EXISTS threads_created_at ON threads(created_at);
    `);
  },
  // 14. Per-(thread, agent) native sessions with last-seen item watermarks so round-trips
  // A -> B -> A resume A's native session and send only the delta since A's last turn.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS thread_agent_sessions (
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        last_seen_item_id TEXT,
        PRIMARY KEY (thread_id, agent_id)
      );
      INSERT OR IGNORE INTO thread_agent_sessions (thread_id, agent_id, session_id, last_seen_item_id)
      SELECT
        t.id,
        t.agent_id,
        t.acp_session_id,
        (SELECT i.id FROM items i WHERE i.thread_id = t.id ORDER BY i.seq DESC LIMIT 1)
      FROM threads t
      WHERE t.acp_session_id IS NOT NULL;
    `);
  },
  (db) => {
    db.exec("ALTER TABLE devices ADD COLUMN expires_at INTEGER");
  },
  // Attempt ids are the actual prompt ids. A rewind/deletion removes their receipts too.
  (db) => {
    db.exec(`CREATE TABLE mission_attempts (
    thread_id TEXT NOT NULL, user_id TEXT NOT NULL, agent TEXT NOT NULL, model TEXT,
    ended INTEGER, state TEXT, error TEXT, helper_receipt TEXT,
    PRIMARY KEY (thread_id,user_id), FOREIGN KEY(thread_id,user_id) REFERENCES items(thread_id,id) ON DELETE CASCADE
   );
   CREATE TABLE mission_notes(
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    section TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(thread_id,section)
   );`);
  },
  (db) =>
    db.exec(
      "CREATE INDEX IF NOT EXISTS turn_usage_project_thread ON turn_usage(project_id,thread_id)",
    ),
];

/** How many messages the search's index takes in one write. */
const INDEX_BATCH = 100;
/** A search fills the index this long at most before it looks; the rest is filled after. */
const SEARCH_INDEX_MS = 30;
/** The fewest letters searched for: the index cuts text in groups of three. */
export const MIN_SEARCH_CHARS = 3;
/** FTS5 `MATCH` query intersecting unique 3-char trigrams so `*`, `?`, `[` still use the index. */
function trigramMatch(text: string): string | undefined {
  if (text.includes("\0")) return undefined;
  const chars = [...text];
  if (chars.length < MIN_SEARCH_CHARS) return undefined;
  const grams: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i <= chars.length - MIN_SEARCH_CHARS && grams.length < 32; i++) {
    const g = chars.slice(i, i + MIN_SEARCH_CHARS).join("");
    if (seen.has(g)) continue;
    seen.add(g);
    grams.push(`"${g.replace(/"/g, '""')}"`);
  }
  return grams.join(" AND ");
}

/**
 * Brings the database up to the schema this version knows, one step at a time, each in a
 * transaction. A database that holds data is copied first, next to it, so an update that
 * goes wrong loses nothing. A database from a newer MoonAgentic is left untouched.
 */
export function migrate(
  db: DatabaseSync,
  file: string,
  migrations: ((db: DatabaseSync) => void)[] = MIGRATIONS,
): void {
  const version = (db.prepare(`PRAGMA user_version`).get() as { user_version: number })
    .user_version;
  if (version > migrations.length) {
    throw new Error(
      `Cette base de données vient d'une version plus récente de MoonAgentic (schéma ${version}, celle-ci s'arrête au ${migrations.length}). Mets MoonAgentic à jour pour l'ouvrir.`,
    );
  }
  if (version === migrations.length) return;
  const tables = db
    .prepare(`SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'`)
    .get() as {
    n: number;
  };
  if (tables.n > 0 && file !== ":memory:") {
    const backup = `${file}.v${version}-${Date.now()}.bak`;
    db.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
    // Only its owner reads a database backup.
    if (process.platform !== "win32") chmodSync(backup, 0o600);
    dropOlderCopies(file, backup);
  }
  for (let step = version; step < migrations.length; step++) {
    db.exec("BEGIN IMMEDIATE");
    try {
      migrations[step]!(db);
      db.exec(`PRAGMA user_version = ${step + 1}`);
      db.exec("COMMIT");
    } catch (error) {
      // SQLite may have ended the transaction itself (a full disk): the error to report is
      // the one that stopped the step, not « no transaction is active ».
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }
}

/**
 * Removes the copies earlier migrations left next to the database: each is a whole copy of
 * it, one more at each update of the schema. Only `kept`, the one just made, or else the
 * latest, stays.
 */
export function dropOlderCopies(file: string, kept?: string): void {
  const dir = path.dirname(file);
  const name = path.basename(file);
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  const copies = entries.flatMap((entry) => {
    const found = /^\.v\d+-(\d+)\.bak$/.exec(entry.slice(name.length));
    if (!entry.startsWith(`${name}.v`) || !found) return [];
    const copy = path.join(dir, entry);
    try {
      return statSync(copy).isFile() ? [{ copy, at: Number(found[1]) }] : [];
    } catch {
      return [];
    }
  });
  // Without one just made, the latest stays: copies left by an earlier version go too.
  const keep = kept ?? copies.sort((a, b) => b.at - a.at)[0]?.copy;
  for (const { copy } of copies) {
    if (copy === keep) continue;
    try {
      unlinkSync(copy);
    } catch {
      // Held by another program for a moment: it goes at the next start.
    }
  }
}

/** How many pages of the database hold nothing. */
export function freePages(db: DatabaseSync): number {
  return (db.prepare("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count;
}

/**
 * Turns a database made before free pages could be given back into one where they can.
 * Done once, at the first start of this version: the whole file is written again. A disk
 * too full for that, or a file held by another program, leaves it as it was, for next time.
 */
function makeShrinkable(db: DatabaseSync): void {
  const mode = (db.prepare("PRAGMA auto_vacuum").get() as { auto_vacuum: number }).auto_vacuum;
  if (mode === 2) return;
  try {
    db.exec("PRAGMA auto_vacuum = INCREMENTAL; VACUUM");
    // VACUUM wrote the whole database to the log: it goes into the file at once.
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch (error) {
    console.error("La base n'a pas pu être compactée, ce sera fait au prochain démarrage :", error);
  }
}

/** A paired device as kept: never its token, only the token's hash. */
/** Where Web Push reaches one browser, as kept. */
export interface PushSubscriptionRow {
  endpoint: string;
  /** The browser's public key and secret, base64url, to encrypt for it. */
  p256dh: string;
  auth: string;
  /** The paired device it belongs to; none for the computer itself. */
  deviceId?: string;
  /** The projects it stays quiet about. */
  muted: string[];
  createdAt: number;
}

export interface DeviceRow {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: number;
  lastSeen?: number;
  expiresAt?: number;
}

/** Pages copied per step of a backup, between which the server's own queries run. */
const BACKUP_PAGES = 256;

/** Durable state: projects, threads and each thread's timeline items. */
export class Store {
  /** What this database already said it could not read, so each is said once. */
  private readonly saidUnreadable = new Set<string>();

  /**
   * What a row or a setting holds, or nothing when it cannot be read: it is left out and said
   * once in the log, instead of stopping the start or every screen that connects. The app
   * writes none of these itself: it takes a damaged file or an edit made by hand.
   */
  private readable<T>(what: string, read: () => T): T | undefined {
    try {
      return read();
    } catch (error) {
      if (!this.saidUnreadable.has(what)) {
        this.saidUnreadable.add(what);
        const why = error instanceof Error ? error.message : String(error);
        console.error(`Base de données : ${what} est illisible et laissé de côté (${why}).`);
      }
      return undefined;
    }
  }

  /** An item read from the database; nothing for a row that cannot be read, said once. */
  private readItem(data: string): Item | undefined {
    return this.readable("un élément de fil", () => parseItem(data));
  }

  readonly db: DatabaseSync;
  /** The path opened for this database, or `:memory:`. */
  readonly file: string;
  private readonly checkpoints?: Checkpoints;

  constructor(file: string) {
    this.file = file;
    this.db = new DatabaseSync(file);
    // Another program that holds the file for a moment (a copy, a look with an SQLite tool)
    // is waited for, instead of failing the write at once.
    this.db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    // Free pages can be given back to the disk: a new database takes it before WAL does.
    this.db.exec("PRAGMA auto_vacuum = INCREMENTAL");
    // Turning WAL on needs the file to itself, and SQLite does not wait for it there: a
    // database still in its older mode, held for a moment, is asked again for as long.
    const until = Date.now() + BUSY_TIMEOUT_MS;
    for (;;) {
      try {
        this.db.exec("PRAGMA journal_mode = WAL");
        break;
      } catch (error) {
        const held = storageTrouble(error) === "Base verrouillée par un autre programme";
        if (!held || Date.now() >= until) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      }
    }
    // In WAL mode, NORMAL syncs the disk at each checkpoint instead of at each write: a
    // streamed reply writes many times a second. A power cut can lose the last writes, never
    // the database.
    this.db.exec(`PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;`);
    migrate(this.db, file);
    if (file !== ":memory:") {
      dropOlderCopies(file);
      makeShrinkable(this.db);
      this.checkpoints = new Checkpoints(file, this.db);
    }
  }

  /**
   * Gives up to `pages` free pages back to the disk (bounded to `SHRINK_PAGES` by default);
   * true while some remain. Its copies, made page by page, shrink with it.
   */
  shrink(pages = SHRINK_PAGES): boolean {
    if (this.db.isTransaction) return false;
    const count = Math.max(1, Math.floor(pages));
    try {
      const before = freePages(this.db);
      if (before <= 0) {
        this.db.exec("PRAGMA shrink_memory");
        return false;
      }
      this.db.exec(`PRAGMA incremental_vacuum(${count})`);
      const after = freePages(this.db);
      this.db.exec("PRAGMA shrink_memory");
      // When auto_vacuum is not INCREMENTAL, incremental_vacuum is a no-op and `after` stays equal
      // to `before`: stop instead of looping forever in callers that drain `shrink()` in a while loop.
      return after > 0 && after < before;
    } catch {
      // Held by another program, or a full disk: it is given back with the next removal.
      return false;
    }
  }

  /**
   * Whether a write waits for another program to let go of the file. Not while the database
   * is known to be held: each write would freeze the server for the whole wait, one after
   * the other, and they are tried again anyway.
   */
  waitOnHold(wait: boolean): void {
    this.db.exec(`PRAGMA busy_timeout = ${wait ? BUSY_TIMEOUT_MS : 0}`);
  }

  /** Writes one row, to learn whether the database takes writes: throws while it does not. */
  tryWrite(): void {
    this.setSetting("lastWriteCheck", Date.now());
  }

  /**
   * Writes a consistent copy of the whole database to `file`, which must not exist yet. The
   * copy goes a few hundred pages at a time, off the main thread: the server keeps answering
   * while a large database is copied.
   */
  async backup(file: string): Promise<void> {
    await backup(this.db, file, { rate: BACKUP_PAGES });
    try {
      this.db.exec("PRAGMA shrink_memory");
    } catch {
      // Non-fatal: the copy already succeeded.
    }
  }

  private readonly statements = new Map<string, StatementSync>();

  /** Each query is prepared once, then reused: a streamed reply writes many times a second. */
  private sql(query: string): StatementSync {
    let statement = this.statements.get(query);
    if (!statement) {
      statement = this.db.prepare(query);
      this.statements.set(query, statement);
    }
    return statement;
  }

  /** Uses the prepared-statement cache for fixed SQL, or prepares ad-hoc SQL with dynamic clauses. */
  private query(sql: string, dynamic: boolean): StatementSync {
    return dynamic ? this.db.prepare(sql) : this.sql(sql);
  }

  /** Runs `work` as one write: all of it lands, or none of it. */
  transaction<T>(work: () => T): T {
    if (this.db.isTransaction) return work();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      // The failure that stopped the write is the one to report. SQLite has sometimes ended
      // the transaction itself by then (a full disk, a failed COMMIT), and a ROLLBACK that
      // fails in its turn would hide it behind « no transaction is active ».
      try {
        if (this.db.isTransaction) this.db.exec("ROLLBACK");
      } catch {
        // Nothing left to undo.
      }
      throw error;
    }
  }

  /** The paired devices, oldest first. */
  listDevices(): DeviceRow[] {
    return (
      this.sql(
        `SELECT id, name, token_hash, created_at, last_seen,expires_at FROM devices ORDER BY created_at, id`,
      ).all() as {
        id: string;
        name: string;
        token_hash: string;
        created_at: number;
        last_seen: number | null;
        expires_at: number | null;
      }[]
    ).map((r) => ({
      id: r.id,
      name: r.name,
      tokenHash: r.token_hash,
      createdAt: r.created_at,
      ...(r.last_seen !== null ? { lastSeen: r.last_seen } : {}),
      ...(r.expires_at !== null ? { expiresAt: r.expires_at } : {}),
    }));
  }

  addDevice(device: DeviceRow): void {
    this.sql(
      `INSERT INTO devices (id, name, token_hash, created_at, last_seen,expires_at) VALUES (?, ?, ?, ?, ?,?)`,
    ).run(
      device.id,
      device.name,
      device.tokenHash,
      device.createdAt,
      device.lastSeen ?? null,
      device.expiresAt ?? null,
    );
  }

  setDeviceExpiry(id: string, at: number | null): void {
    this.sql("UPDATE devices SET expires_at=? WHERE id=?").run(at, id);
  }
  touchDevice(id: string, at: number): void {
    this.sql(`UPDATE devices SET last_seen = ? WHERE id = ?`).run(at, id);
  }

  /** The Planner's tasks, oldest first; a damaged row is left out, never fatal. */
  listPlannerTasks(): PlannerTask[] {
    const rows = this.sql(`SELECT data FROM planner_tasks ORDER BY created_at, id`).all() as {
      data: string;
    }[];
    return rows.flatMap((row) => {
      try {
        return [JSON.parse(row.data) as PlannerTask];
      } catch {
        return [];
      }
    });
  }

  putPlannerTask(task: PlannerTask): void {
    this.sql(
      `INSERT INTO planner_tasks (id, created_at, data) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
    ).run(task.id, task.createdAt, JSON.stringify(task));
  }

  deletePlannerTask(id: string): void {
    this.sql(`DELETE FROM planner_tasks WHERE id = ?`).run(id);
  }

  /** Writes a line of the history; returns false when already written under its id. */
  addActivity(entry: ActivityEntry): boolean {
    const res = this.sql(
      `INSERT OR IGNORE INTO activity (id, at, project_id, thread_id, data) VALUES (?, ?, ?, ?, ?)`,
    ).run(
      entry.id,
      entry.at,
      entry.projectId ?? null,
      entry.threadId ?? null,
      JSON.stringify(entry),
    );
    return Number(res.changes) > 0;
  }

  /**
   * Lines of the history, newest first: those before `before` (its time and id) when given,
   * and none of the projects in `hidden`.
   */
  listActivity(options: {
    limit: number;
    before?: { at: number; id: string };
    hidden?: readonly string[];
  }): ActivityEntry[] {
    const hidden = options.hidden ?? [];
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (options.before) {
      where.push(`(at, id) < (?, ?)`);
      args.push(options.before.at, options.before.id);
    }
    if (hidden.length) {
      where.push(`(project_id IS NULL OR project_id NOT IN (${hidden.map(() => "?").join(", ")}))`);
      args.push(...hidden);
    }
    const rows = this.db
      .prepare(
        `SELECT data FROM activity ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY at DESC, id DESC LIMIT ?`,
      )
      .all(...args, options.limit) as { data: string }[];
    return rows.flatMap((r) => {
      try {
        return [JSON.parse(r.data) as ActivityEntry];
      } catch {
        return [];
      }
    });
  }

  /** Forgets the lines older than `before`, and past the `keep` newest. */
  pruneActivity(before: number, keep: number): void {
    this.transaction(() => {
      this.sql(`DELETE FROM activity WHERE at < ?`).run(before);
      this.sql(
        `DELETE FROM activity WHERE id IN (SELECT id FROM activity ORDER BY at DESC, id DESC LIMIT -1 OFFSET ?)`,
      ).run(keep);
    });
  }

  /** True when there was such a device. Where Web Push reached it goes with it. */
  removeDevice(id: string): boolean {
    return this.transaction(() => {
      this.sql(`DELETE FROM push_subscriptions WHERE device_id = ?`).run(id);
      return Number(this.sql(`DELETE FROM devices WHERE id = ?`).run(id).changes) > 0;
    });
  }

  listPushSubscriptions(): PushSubscriptionRow[] {
    return (
      this.sql(
        `SELECT endpoint, p256dh, auth, device_id, muted, created_at FROM push_subscriptions
         ORDER BY created_at, endpoint`,
      ).all() as {
        endpoint: string;
        p256dh: string;
        auth: string;
        device_id: string | null;
        muted: string;
        created_at: number;
      }[]
    ).map((r) => ({
      endpoint: r.endpoint,
      p256dh: r.p256dh,
      auth: r.auth,
      ...(r.device_id ? { deviceId: r.device_id } : {}),
      muted:
        this.readable(`un abonnement aux notifications`, () => {
          const muted: unknown = JSON.parse(r.muted);
          if (!Array.isArray(muted)) throw new Error("ce n'est pas une liste");
          return muted.filter((id): id is string => typeof id === "string");
        }) ?? [],
      createdAt: r.created_at,
    }));
  }

  /** Adds it, or replaces the one with the same address. */
  savePushSubscription(row: PushSubscriptionRow): void {
    this.sql(
      `INSERT OR REPLACE INTO push_subscriptions
         (endpoint, p256dh, auth, device_id, muted, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      row.endpoint,
      row.p256dh,
      row.auth,
      row.deviceId ?? null,
      JSON.stringify(row.muted),
      row.createdAt,
    );
  }

  /** True when there was one at that address. */
  removePushSubscription(endpoint: string): boolean {
    return (
      Number(this.sql(`DELETE FROM push_subscriptions WHERE endpoint = ?`).run(endpoint).changes) >
      0
    );
  }

  /**
   * A saved setting, or `fallback` when there is none or when what is saved is not of the kind
   * its reader relies on: the kind of `fallback` itself (a list, a record, a text…), or `kind`
   * when the fallback is null. A list read as a record, or the reverse, stopped the server at
   * its start or closed every screen as it connected.
   */
  getSetting<T>(key: string, fallback: T, kind?: SettingKind): T {
    const row = this.sql(`SELECT value FROM settings WHERE key = ?`).get(key) as
      { value: string } | undefined;
    if (!row) return fallback;
    const expected =
      kind ?? (fallback === null || fallback === undefined ? undefined : kindOf(fallback));
    const value = this.readable(`le réglage « ${key} »`, () => {
      const saved: unknown = JSON.parse(row.value);
      // A null saved where a value is optional is the absence of that value.
      if (saved === null && (fallback === null || fallback === undefined)) return saved;
      if (expected && kindOf(saved) !== expected) {
        throw new Error(`${kindOf(saved)} au lieu de ${expected}`);
      }
      return saved;
    });
    return value === undefined ? fallback : (value as T);
  }

  /** A saved list, without the entries `isItem` does not know: they are left out, and said. */
  listSetting<T>(key: string, isItem: (item: unknown) => item is T): T[] {
    const saved = this.getSetting<unknown[]>(key, []);
    const kept = saved.filter(isItem);
    if (kept.length < saved.length) {
      this.readable(`une entrée du réglage « ${key} »`, () => {
        throw new Error("forme inattendue");
      });
    }
    return kept;
  }

  /** A saved record, without the values `isValue` does not know: they are left out, and said. */
  recordSetting<T>(key: string, isValue: (value: unknown) => value is T): Record<string, T> {
    const saved = Object.entries(this.getSetting<Record<string, unknown>>(key, {}));
    const kept = saved.filter((entry): entry is [string, T] => isValue(entry[1]));
    if (kept.length < saved.length) {
      this.readable(`une entrée du réglage « ${key} »`, () => {
        throw new Error("forme inattendue");
      });
    }
    return Object.fromEntries(kept);
  }

  /** Whether anything is saved under this key, readable or not. */
  hasSetting(key: string): boolean {
    return !!this.sql(`SELECT 1 FROM settings WHERE key = ?`).get(key);
  }

  setSetting(key: string, value: unknown): void {
    // Written anew, it will be said again if it is damaged again.
    this.saidUnreadable.delete(`le réglage « ${key} »`);
    this.sql(
      `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run(key, JSON.stringify(value));
  }

  deleteSetting(key: string): void {
    this.sql(`DELETE FROM settings WHERE key = ?`).run(key);
  }

  /** Shared memory notes for one project, across every agent and git worktree. */
  getProjectMemory(projectId: string): ProjectMemoryRecord {
    return this.readMemory(`${PROJECT_MEMORY_PREFIX}${projectId}`);
  }

  /** Saves or clears (when empty) the shared memory notes for one project. */
  setProjectMemory(projectId: string, text: string): ProjectMemoryRecord {
    return this.writeMemory(`${PROJECT_MEMORY_PREFIX}${projectId}`, text, "du projet");
  }

  /** Shared memory notes for every project and every conversation, set in Réglages › Mémoire. */
  getGlobalMemory(): ProjectMemoryRecord {
    return this.readMemory(GLOBAL_MEMORY);
  }

  setGlobalMemory(text: string): ProjectMemoryRecord {
    return this.writeMemory(GLOBAL_MEMORY, text, "commune");
  }

  private readMemory(key: string): ProjectMemoryRecord {
    const saved = this.getSetting<ProjectMemoryRecord | null>(key, null, "object");
    return saved && typeof saved.text === "string"
      ? {
          text: saved.text,
          ...(typeof saved.updatedAt === "number" ? { updatedAt: saved.updatedAt } : {}),
        }
      : { text: "" };
  }

  private writeMemory(key: string, text: string, which: string): ProjectMemoryRecord {
    const normalized = text.replace(/\r\n/g, "\n").trim();
    if (!normalized) {
      this.deleteSetting(key);
      return { text: "" };
    }
    if (utf8Bytes(normalized) > MAX_PROJECT_MEMORY) {
      throw new Error(`La mémoire ${which} est trop longue (${MAX_PROJECT_MEMORY} octets max).`);
    }
    const record: ProjectMemoryRecord = { text: normalized, updatedAt: Date.now() };
    this.setSetting(key, record);
    return record;
  }

  getAgentModels(agentId: string): AgentModels | undefined {
    const row = this.sql(`SELECT data FROM agent_models WHERE agent_id = ?`).get(agentId) as
      { data: string } | undefined;
    return (
      row &&
      this.readable(`la liste des modèles de ${agentId}`, () => {
        const saved = recordOf<Record<string, unknown>>(row.data);
        if (!Array.isArray(saved.models)) throw new Error("pas de liste de modèles");
        if (typeof saved.current !== "string") throw new Error("pas de modèle courant");
        // A damaged entry is left out, the others kept.
        const settingsOf = (value: unknown): AgentSetting[] | undefined =>
          Array.isArray(value) ? value.filter(isAgentSetting) : undefined;
        const settings = settingsOf(saved.settings);
        const perModel = isRecord(saved.modelSettings)
          ? Object.fromEntries(
              Object.entries(saved.modelSettings).flatMap(([model, list]) => {
                const kept = settingsOf(list);
                return kept ? [[model, kept] as const] : [];
              }),
            )
          : undefined;
        return {
          models: saved.models.filter(isModelChoice),
          current: saved.current,
          ...(settings ? { settings } : {}),
          ...(perModel ? { modelSettings: perModel } : {}),
          ...(perModel && isRecord(saved.modelSettingsAt)
            ? {
                modelSettingsAt: Object.fromEntries(
                  Object.entries(saved.modelSettingsAt).filter(
                    ([id, at]) =>
                      Object.hasOwn(perModel, id) &&
                      typeof at === "number" &&
                      Number.isSafeInteger(at) &&
                      at > 0 &&
                      at <= 8.64e15,
                  ),
                ) as Record<string, number>,
              }
            : {}),
          ...(typeof saved.updatedAt === "number" && Number.isFinite(saved.updatedAt)
            ? { updatedAt: saved.updatedAt }
            : {}),
        };
      })
    );
  }

  setAgentModels(agentId: string, models: AgentModels): void {
    this.sql(
      `INSERT INTO agent_models (agent_id, data) VALUES (?, ?)
         ON CONFLICT (agent_id) DO UPDATE SET data = excluded.data`,
    ).run(agentId, JSON.stringify(models));
  }

  /**
   * Leaves out what removed features kept. The teams of agents (« /equipe »): a lead's team,
   * the roles of their threads and the lead they were under, the teams saved in the settings and the last one started, the
   * mascots of their roles. The goals (« /goal »): a thread's goal. Their threads stay as
   * plain ones, with all they said. Done at each start: past the first, it finds nothing to
   * change.
   */
  forgetRemoved(): void {
    // A row whose JSON is damaged is left as it is, as in `recoverAfterRestart`.
    this.db.exec(
      `UPDATE threads SET extra = NULLIF(json_remove(extra, '$.team', '$.goal'), '{}') WHERE CASE WHEN json_valid(extra) THEN json_extract(extra, '$.team') IS NOT NULL OR json_extract(extra, '$.goal') IS NOT NULL END`,
    );
    // A team's threads leave its lead, for their own line: under a thread, the app and the
    // server take them for a review's reviewers. Only a review keeps threads under it; one
    // under a damaged row stays there. Where they worked (`worksIn`) stays theirs.
    this.db.exec(
      `UPDATE threads SET extra = NULLIF(json_remove(extra, '$.parentId', '$.role'), '{}') WHERE CASE WHEN json_valid(extra) THEN json_extract(extra, '$.parentId') IS NOT NULL AND COALESCE(json_extract(extra, '$.role'), '') != 'helper' AND NOT EXISTS (SELECT 1 FROM threads AS above WHERE above.id = json_extract(threads.extra, '$.parentId') AND CASE WHEN above.extra IS NULL THEN 0 WHEN json_valid(above.extra) THEN json_extract(above.extra, '$.prReview') IS NOT NULL ELSE 1 END) END`,
    );
    // A review's reviewers keep theirs, and a thread's helpers theirs.
    this.db.exec(
      `UPDATE threads SET extra = NULLIF(json_remove(extra, '$.role'), '{}') WHERE CASE WHEN json_valid(extra) THEN json_extract(extra, '$.role') NOT IN ('reviewer', 'helper') END`,
    );
    this.deleteSetting("teamPresets");
    this.db.exec(
      `UPDATE settings SET value = json_remove(value, '$.team') WHERE key = 'coordinator' AND CASE WHEN json_valid(value) THEN json_extract(value, '$.team') IS NOT NULL END`,
    );
    this.db.exec(
      `UPDATE settings SET value = json_remove(value, '$.chef', '$.code', '$.relit', '$.tests', '$.fusion') WHERE key = 'roleMascots' AND CASE WHEN json_valid(value) THEN json_type(value) = 'object' AND (json_extract(value, '$.chef') IS NOT NULL OR json_extract(value, '$.code') IS NOT NULL OR json_extract(value, '$.relit') IS NOT NULL OR json_extract(value, '$.tests') IS NOT NULL OR json_extract(value, '$.fusion') IS NOT NULL) END`,
    );
  }

  /** Work that was in flight when the server stopped cannot resume, so settle it. */
  recoverAfterRestart(): void {
    // A turn the stop cut short says so, as after a clean stop, with « Reprendre » under it:
    // put back to rest without a word, the half-written answer looked finished.
    this.sql(
      `UPDATE threads SET status = 'error', error = ? WHERE status IN ('running', 'waiting')`,
    ).run(`${AGENT_STOPPED}\n${SERVER_STOPPED}`);
    // A turn cut short is not quiet any more, nor in line.
    this.db.exec(
      // A row whose JSON is damaged is left as it is: SQLite's JSON functions fail on it, and
      // the whole start with them. CASE is what guarantees they are not run on it.
      `UPDATE threads SET extra = NULLIF(json_remove(extra, '$.quietSince', '$.inLine'), '{}') WHERE CASE WHEN json_valid(extra) THEN json_extract(extra, '$.quietSince') IS NOT NULL OR json_extract(extra, '$.inLine') IS NOT NULL END`,
    );
    const pending = this.sql(
      `SELECT thread_id, data FROM items WHERE ${OPEN_PROMPTS_WHERE}`,
    ).all() as { thread_id: string; data: string }[];
    for (const row of pending) {
      const item = this.readItem(row.data);
      if (item?.kind === "permission" && item.outcome === null) {
        this.putItem(row.thread_id, { ...item, outcome: "cancelled" });
      }
      // A question the stop left unanswered is no longer asked: shown open, the screen would
      // look for it on a decision card that nothing holds any more.
      if (item?.kind === "tool" && item.form === "open") {
        this.putItem(row.thread_id, { ...item, form: "cancelled", status: "failed" });
      }
    }
  }

  listProjects(): Project[] {
    const rows = this.sql(
      `SELECT id, name, path, created_at FROM projects ORDER BY created_at`,
    ).all() as { id: string; name: string; path: string; created_at: number }[];
    return rows.map((r) => ({ id: r.id, name: r.name, path: r.path, createdAt: r.created_at }));
  }

  getProject(id: string): Project | undefined {
    const r = this.sql(`SELECT id, name, path, created_at FROM projects WHERE id = ?`).get(id) as
      { id: string; name: string; path: string; created_at: number } | undefined;
    return r && { id: r.id, name: r.name, path: r.path, createdAt: r.created_at };
  }

  renameProject(id: string, name: string): void {
    this.sql(`UPDATE projects SET name = ? WHERE id = ?`).run(name, id);
  }

  addProject(project: Project): void {
    this.sql(`INSERT INTO projects (id, name, path, created_at) VALUES (?, ?, ?, ?)`).run(
      project.id,
      project.name,
      project.path,
      project.createdAt,
    );
  }

  listThreads(): Thread[] {
    const rows = this.sql(
      `SELECT * FROM threads ORDER BY updated_at DESC`,
    ).all() as unknown as ThreadRow[];
    return rows.flatMap((row) => this.readable(`le fil ${row.id}`, () => toThread(row)) ?? []);
  }

  /** A change to the analyser must also keep its active verifiers independent. */
  verifiersOf(thread: Thread): Pick<Thread, "agentId" | "model">[] {
    const rows = this.sql(
      `SELECT agent_id, model FROM threads
         WHERE project_id = ? AND CASE WHEN json_valid(extra)
          THEN json_extract(extra, '$.verifies') = ?
           AND COALESCE(json_extract(extra, '$.archived'), 0) != 1 END`,
    ).all(thread.projectId, thread.id) as { agent_id: string; model: string | null }[];
    return rows.map(({ agent_id, model }) => ({ agentId: agent_id, model: model ?? undefined }));
  }

  /**
   * Unarchived threads with an open, draft or freshly opened pull request: avoids reading and
   * parsing every thread row on each PR-watch tick. `CASE` guards `json_extract` against damaged
   * JSON rows the same way `recoverAfterRestart` and `listThreadPlaces` do.
   */
  listWatchedPrThreads(): Thread[] {
    const rows = this.sql(
      `SELECT * FROM threads
         WHERE workspace IS NOT NULL
           AND CASE WHEN json_valid(extra)
                    THEN COALESCE(json_extract(extra, '$.archived'), 0) != 1
                    ELSE 1 END
           AND (
             CASE WHEN json_valid(extra)
                  THEN json_extract(extra, '$.pr.state') IN ('open', 'draft')
                  ELSE 0 END
             OR (
               CASE WHEN json_valid(workspace)
                    THEN json_extract(workspace, '$.prOpened') = 1
                    ELSE 0 END
               AND CASE WHEN json_valid(extra)
                        THEN json_extract(extra, '$.pr') IS NULL
                        ELSE 1 END
             )
           )
         ORDER BY updated_at DESC`,
    ).all() as unknown as ThreadRow[];
    return rows.flatMap((row) => this.readable(`le fil ${row.id}`, () => toThread(row)) ?? []);
  }

  /**
   * Where each thread works, without the rest: what a removal looks at, thread by thread.
   * Reading every thread whole held the server 40 ms with 2 000 of them.
   */
  listThreadPlaces(): ThreadPlace[] {
    const rows = this.sql(
      `SELECT id, project_id, title, workspace, created_at,
              CASE WHEN json_valid(extra) THEN json_extract(extra, '$.worksIn') END AS works_in
         FROM threads ORDER BY updated_at DESC`,
    ).all() as unknown as {
      id: string;
      project_id: string;
      title: string;
      workspace: string | null;
      created_at: number;
      works_in: unknown;
    }[];
    return rows.flatMap(
      (row) =>
        this.readable(`le fil ${row.id}`, (): ThreadPlace => ({
          id: row.id,
          projectId: row.project_id,
          title: row.title,
          ...(row.workspace ? { workspace: recordOf<Workspace>(row.workspace) } : {}),
          ...(typeof row.works_in === "string" ? { worksIn: row.works_in } : {}),
          createdAt: row.created_at,
        })) ?? [],
    );
  }

  /**
   * The folder of every thread that has one, read even where the rest of its row cannot be;
   * undefined when a row's folder itself cannot be read: no one can tell then which folders
   * are free.
   */
  threadFolders(): string[] | undefined {
    const rows = this.sql(`SELECT workspace FROM threads WHERE workspace IS NOT NULL`).all() as {
      workspace: string;
    }[];
    const folders: string[] = [];
    for (const row of rows) {
      let folder: unknown;
      try {
        folder = recordOf<Workspace>(row.workspace).path;
      } catch {
        return undefined;
      }
      if (typeof folder !== "string") return undefined;
      folders.push(folder);
    }
    return folders;
  }

  getThread(id: string): Thread | undefined {
    const row = this.sql(`SELECT * FROM threads WHERE id = ?`).get(id) as ThreadRow | undefined;
    return row && this.readable(`le fil ${row.id}`, () => toThread(row));
  }

  /**
   * The project the thread is in now. Its column alone is read: /lock asks for it with every
   * message about a thread, while a project is locked.
   */
  projectOfThread(id: string): string | undefined {
    const row = this.sql(`SELECT project_id FROM threads WHERE id = ?`).get(id) as
      { project_id: string } | undefined;
    return row?.project_id;
  }

  addThread(thread: Thread): void {
    this.sql(
      `INSERT INTO threads (id, project_id, title, agent_id, status, permission_mode, model, workspace, extra, error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    ).run(
      thread.id,
      thread.projectId,
      thread.title,
      thread.agentId,
      thread.status,
      thread.permissionMode,
      thread.model ?? null,
      thread.workspace ? JSON.stringify(thread.workspace) : null,
      extraOf(thread),
      thread.createdAt,
      thread.updatedAt,
    );
  }

  updateThread(
    id: string,
    patch: Partial<
      Pick<
        Thread,
        | "status"
        | "agentId"
        | "permissionMode"
        | "title"
        | "model"
        | "workspace"
        | "settings"
        | "settingsApplied"
        | "pendingPlan"
        | "suspension"
        | "usage"
        | "canCompact"
        | "commands"
        | "pinned"
        | "unread"
        | "archived"
        | "prReview"
        | "summary"
        | "plan"
      >
    > & {
      held?: string | null;
      /** The messages that wait, whole; an empty list clears them. */
      queue?: Thread["queue"];
      /** « Corriger tout seul » now; null turns it off. */
      prWatch?: Thread["prWatch"] | null;
      /** What it does about a quota that ran out; null: nothing any more. */
      quota?: Thread["quota"] | null;
      quietSince?: number | null;
      inLine?: true | null;
      error?: string | null;
      pr?: Thread["pr"] | null;
      /** The helper at work on one of its steps; null once it is done. */
      helper?: string | null;
    },
  ): Thread {
    const current = this.getThread(id);
    if (!current) throw new Error(`Unknown thread ${id}`);
    // Only activity moves a thread up the sidebar, not a settings change.
    const active = patch.status !== undefined || patch.title !== undefined;
    const {
      pr,
      held,
      queue,
      prWatch,
      quota,
      quietSince,
      inLine,
      helper,
      error: _error,
      ...rest
    } = patch;
    const next: Thread = {
      ...current,
      ...rest,
      updatedAt: active ? Date.now() : current.updatedAt,
    };
    if (held === null) delete next.held;
    else if (held) next.held = held;
    if (queue?.length) next.queue = queue;
    else if (queue) delete next.queue;
    if (prWatch === null) delete next.prWatch;
    else if (prWatch) next.prWatch = prWatch;
    if (quota === null) delete next.quota;
    else if (quota) next.quota = quota;
    if (inLine === null) delete next.inLine;
    else if (inLine) next.inLine = true;
    if (quietSince === null) delete next.quietSince;
    else if (quietSince) next.quietSince = quietSince;
    if (pr === null) delete next.pr;
    else if (pr) next.pr = pr;
    if (helper === null) delete next.helper;
    else if (helper) next.helper = helper;
    const error = patch.error === undefined ? (current.error ?? null) : patch.error;
    this.sql(
      `UPDATE threads SET status = ?, agent_id = ?, permission_mode = ?, title = ?, model = ?, workspace = ?, extra = ?, error = ?, updated_at = ? WHERE id = ?`,
    ).run(
      next.status,
      next.agentId,
      next.permissionMode,
      next.title,
      next.model ?? null,
      next.workspace ? JSON.stringify(next.workspace) : null,
      extraOf(next),
      error,
      next.updatedAt,
      id,
    );
    return this.getThread(id)!;
  }

  /**
   * Hands a project's coordinator over to `next`, a new and empty one: the old conversation
   * stays as an archived thread of its own, and the threads it opened, with what waited to
   * be sent to it, go to `next`. All together, or nothing. Returns every thread it changed.
   */
  handOverCoordinator(oldId: string, next: Thread): Thread[] {
    return this.transaction(() => {
      const old = this.getThread(oldId);
      if (old?.kind !== "coordinator") throw new Error(`Unknown coordinator ${oldId}`);
      const { kind: _kind, queue, quota, inLine: _inLine, quietSince: _quiet, ...kept } = old;
      // A fallback model goes on with the new one, and goes back as it would have: a wait for a
      // quota would only restart a turn of the old conversation.
      const relief = quota?.state === "relief" ? { quota } : {};
      this.addThread({ ...next, ...relief, ...(queue?.length ? { queue } : {}) });
      // Stripping `kind: "coordinator"` removes COORDINATOR_ALLOWED on the project's root
      // folder, so the archived thread downgrades to supervised while child threads keep theirs.
      this.sql(
        `UPDATE threads SET status = ?, permission_mode = ?, acp_session_id = NULL, error = NULL, extra = ? WHERE id = ?`,
      ).run("idle", "supervised", extraOf({ ...kept, archived: true }), oldId);
      this.sql(`DELETE FROM thread_agent_sessions WHERE thread_id = ?`).run(oldId);
      const reparent = this.sql(`UPDATE threads SET extra = ? WHERE id = ?`);
      const opened: string[] = [];
      for (const t of this.listThreads()) {
        if (t.openedBy !== oldId) continue;
        reparent.run(extraOf({ ...t, openedBy: next.id }), t.id);
        opened.push(t.id);
      }
      return [next.id, ...opened, oldId].map((id) => this.getThread(id)!);
    });
  }

  /**
   * The green pull requests the project's coordinators have said, as their messages hold
   * them: those of a conversation put in the archive count too.
   */
  greenNotes(projectId: string): string[] {
    const rows = this.sql(
      `SELECT i.data FROM items i JOIN threads t ON t.id = i.thread_id
         WHERE t.project_id = ? AND i.id >= 'green:' AND i.id < 'green;'`,
    ).all(projectId) as { data: string }[];
    return rows.flatMap((r) => {
      const item = this.readItem(r.data);
      return item?.kind === "agent" ? [item.text] : [];
    });
  }

  /** Puts the thread in another project: it then works in that project's folder. */
  /**
   * Takes the thread into another project. It leaves the coordinator that opened it, in the
   * same write: a coordinator only ever leads threads of its own project.
   */
  moveThread(id: string, projectId: string): Thread {
    return this.transaction(() => {
      const current = this.getThread(id);
      if (!current) throw new Error(`Unknown thread ${id}`);
      const { openedBy: _by, taskKey: _key, ...kept } = current;
      this.sql(`UPDATE threads SET project_id = ?, extra = ? WHERE id = ?`).run(
        projectId,
        extraOf(kept),
        id,
      );
      this.sql(
        `UPDATE activity SET project_id = ?, data = json_set(data, '$.projectId', ?) WHERE thread_id = ?`,
      ).run(projectId, projectId, id);
      return this.getThread(id)!;
    });
  }

  /**
   * Gives `coordinatorId`, new in its project, the threads a coordinator of that project opened
   * and that have none any more: its conversation was deleted. Returns them.
   */
  adoptOpened(coordinatorId: string): Thread[] {
    return this.transaction(() => {
      const coordinator = this.getThread(coordinatorId);
      if (coordinator?.kind !== "coordinator")
        throw new Error(`Unknown coordinator ${coordinatorId}`);
      const threads = this.listThreads();
      const ids = new Set(threads.map((t) => t.id));
      const reparent = this.sql(`UPDATE threads SET extra = ? WHERE id = ?`);
      const adopted: string[] = [];
      for (const t of threads) {
        if (t.projectId !== coordinator.projectId || t.id === coordinatorId) continue;
        // Only a coordinator gives a thread its subject (`task_key`).
        if (!t.taskKey || (t.openedBy && ids.has(t.openedBy))) continue;
        reparent.run(extraOf({ ...t, openedBy: coordinatorId }), t.id);
        adopted.push(t.id);
      }
      return adopted.map((id) => this.getThread(id)!);
    });
  }

  getSessionId(threadId: string): string | null {
    const row = this.sql(`SELECT acp_session_id FROM threads WHERE id = ?`).get(threadId) as
      { acp_session_id: string | null } | undefined;
    return row?.acp_session_id ?? null;
  }

  /** Null forgets the active agent's pointer; use `clearAgentSessions` to wipe parked ones too. */
  setSessionId(threadId: string, sessionId: string | null): void {
    this.sql(`UPDATE threads SET acp_session_id = ? WHERE id = ?`).run(sessionId, threadId);
  }

  /** Parked or active native session saved for `(threadId, agentId)`, with its last-seen item id. */
  getAgentSession(
    threadId: string,
    agentId: string,
  ): { sessionId: string; lastSeenItemId: string | null } | undefined {
    const row = this.sql(
      `SELECT session_id, last_seen_item_id FROM thread_agent_sessions WHERE thread_id = ? AND agent_id = ?`,
    ).get(threadId, agentId) as
      { session_id: string; last_seen_item_id: string | null } | undefined;
    return row ? { sessionId: row.session_id, lastSeenItemId: row.last_seen_item_id } : undefined;
  }

  /**
   * Saves the active session for `(threadId, agentId)` and syncs `threads.acp_session_id`.
   * A fresh session resets `last_seen_item_id` to null; a resumed session keeps its prior
   * watermark so the caller can deliver only the delta since that agent's last turn.
   */
  saveAgentSession(threadId: string, agentId: string, sessionId: string, fresh: boolean): void {
    this.transaction(() => {
      const updated = this.sql(
        `UPDATE threads SET acp_session_id = ? WHERE id = ? AND agent_id = ?`,
      ).run(sessionId, threadId, agentId);
      if (updated.changes === 0) return;
      if (fresh) {
        this.sql(
          `INSERT INTO thread_agent_sessions (thread_id, agent_id, session_id, last_seen_item_id)
           VALUES (?, ?, ?, NULL)
           ON CONFLICT(thread_id, agent_id) DO UPDATE SET
             session_id = excluded.session_id,
             last_seen_item_id = NULL`,
        ).run(threadId, agentId, sessionId);
      } else {
        this.sql(
          `INSERT INTO thread_agent_sessions (thread_id, agent_id, session_id, last_seen_item_id)
           VALUES (?, ?, ?, NULL)
           ON CONFLICT(thread_id, agent_id) DO UPDATE SET
             session_id = excluded.session_id`,
        ).run(threadId, agentId, sessionId);
      }
    });
  }

  /** Records the last timeline item id observed by `(threadId, agentId)` at the end of a turn. */
  markAgentSessionSeen(threadId: string, agentId: string, itemId: string): void {
    this.sql(
      `UPDATE thread_agent_sessions SET last_seen_item_id = ? WHERE thread_id = ? AND agent_id = ?`,
    ).run(itemId, threadId, agentId);
  }

  /** Drops every saved session (active and parked) for `threadId`: after rewind, archive or move. */
  clearAgentSessions(threadId: string): void {
    this.transaction(() => {
      this.sql(`DELETE FROM thread_agent_sessions WHERE thread_id = ?`).run(threadId);
      this.sql(`UPDATE threads SET acp_session_id = NULL WHERE id = ?`).run(threadId);
    });
  }

  /** Every session id associated with `threadId` (active plus parked across agent switches). */
  getAllSessionIds(threadId: string): string[] {
    const ids = new Set<string>();
    const current = this.getSessionId(threadId);
    if (current) ids.add(current);
    const rows = this.sql(`SELECT session_id FROM thread_agent_sessions WHERE thread_id = ?`).all(
      threadId,
    ) as { session_id: string }[];
    for (const row of rows) {
      if (row.session_id) ids.add(row.session_id);
    }
    return [...ids];
  }

  /** Whether an answer of the thread, as it is written down, holds this text. */
  answerHolds(threadId: string, text: string): boolean {
    // Looked for as JSON writes it, then checked in the answer itself.
    const rows = this.sql(
      `SELECT data FROM items WHERE thread_id = ? AND instr(data, ?) > 0 ORDER BY seq DESC`,
    ).all(threadId, JSON.stringify(text).slice(1, -1)) as { data: string }[];
    return rows.some((r) => {
      const item = this.readItem(r.data);
      return item?.kind === "agent" && item.text.includes(text);
    });
  }

  /** Whether a tool of this thread says it made this image, written exactly so. */
  toolMade(threadId: string, ref: string): boolean {
    const rows = this.sql(
      `SELECT data FROM items WHERE thread_id = ? AND instr(data, ?) > 0 ORDER BY seq DESC`,
    ).all(threadId, JSON.stringify(ref).slice(1, -1)) as { data: string }[];
    return rows.some((r) => {
      const item = this.readItem(r.data);
      return item?.kind === "tool" && Array.isArray(item.images) && item.images.includes(ref);
    });
  }

  /** Whether any message or tool output of this thread references a file by its basename. */
  referencesFile(threadId: string, name: string): boolean {
    if (!name) return false;
    const rows = this.sql(
      `SELECT data FROM items WHERE thread_id = ? AND instr(data, ?) > 0 ORDER BY seq DESC`,
    ).all(threadId, JSON.stringify(name).slice(1, -1)) as { data: string }[];
    return rows.some((r) => {
      const item = this.readItem(r.data);
      if (item?.kind === "agent" || item?.kind === "user") return item.text.includes(name);
      if (item?.kind === "tool") {
        if (item.title.includes(name)) return true;
        if (Array.isArray(item.images) && item.images.some((img) => img.includes(name))) {
          return true;
        }
        if (
          Array.isArray(item.content) &&
          item.content.some((part) =>
            part.type === "text"
              ? part.text.includes(name)
              : part.path.includes(name) ||
                (part.oldText?.includes(name) ?? false) ||
                part.newText.includes(name),
          )
        ) {
          return true;
        }
      }
      return false;
    });
  }

  /** Structured image refs produced by tools of this thread that contain `name`. */
  toolImageRefs(threadId: string, name: string): string[] {
    if (!name) return [];
    const rows = this.sql(
      `SELECT data FROM items WHERE thread_id = ? AND instr(data, ?) > 0 ORDER BY seq DESC`,
    ).all(threadId, JSON.stringify(name).slice(1, -1)) as { data: string }[];
    const refs: string[] = [];
    for (const r of rows) {
      const item = this.readItem(r.data);
      if (item?.kind !== "tool" || !Array.isArray(item.images)) continue;
      for (const img of item.images) {
        if (img.includes(name)) refs.push(img);
      }
    }
    return refs;
  }

  /** The thread's last message from the user and what came after it; all of it without one. */
  lastTurnItems(threadId: string): Item[] {
    const { seq } = this.sql(
      `SELECT MAX(seq) AS seq FROM items WHERE thread_id = ? AND json_extract(data, '$.kind') = 'user'`,
    ).get(threadId) as { seq: number | null };
    const rows = this.sql(
      `SELECT data FROM items WHERE thread_id = ? AND seq >= ? ORDER BY seq`,
    ).all(threadId, seq ?? 0) as { data: string }[];
    return rows.flatMap((r) => this.readItem(r.data) ?? []);
  }

  beginAttempt(t: Thread, userId: string, agent: string) {
    this.sql("INSERT INTO mission_attempts(thread_id,user_id,agent,model) VALUES (?,?,?,?)").run(
      t.id,
      userId,
      agent,
      t.model ?? null,
    );
  }
  endAttempt(t: Thread, userId: string, cancelled: boolean) {
    const state = cancelled
      ? "cancelled"
      : t.status === "error"
        ? "failed"
        : t.status === "idle"
          ? "idle"
          : "unknown";
    this.sql(
      "UPDATE mission_attempts SET ended=?,state=?,model=?,error=? WHERE thread_id=? AND user_id=?",
    ).run(
      Date.now(),
      state,
      t.model ?? null,
      state === "failed" ? (t.error?.slice(0, 400) ?? null) : null,
      t.id,
      userId,
    );
  }
  linkHelper(threadId: string, userId: string, receipt: string) {
    this.sql("UPDATE mission_attempts SET helper_receipt=? WHERE thread_id=? AND user_id=?").run(
      receipt,
      threadId,
      userId,
    );
  }

  listItems(threadId: string): Item[] {
    const rows = this.sql(`SELECT data FROM items WHERE thread_id = ? ORDER BY seq`).all(
      threadId,
    ) as { data: string }[];
    return rows.flatMap((r) => this.readItem(r.data) ?? []);
  }

  /**
   * The end of the timeline, or the stretch that ends just before the item numbered
   * `before`: about a page of items, starting where a turn starts when that is near, and
   * going back as far as the item `reach` when one is given. `earlier` counts what is
   * before it.
   */
  pageItems(
    threadId: string,
    before: number = Number.MAX_SAFE_INTEGER,
    reach?: string,
    size = PAGE_ITEMS,
  ): { items: Item[]; first: number; earlier: number } {
    const seqOf = (sql: string, ...params: (string | number)[]) =>
      (this.sql(sql).get(...params) as { seq: number | null } | undefined)?.seq ?? undefined;
    // The first item of a page of them; none when there is less than a page.
    let from =
      seqOf(
        `SELECT seq FROM items WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT 1 OFFSET ?`,
        threadId,
        before,
        size - 1,
      ) ?? 0;
    if (reach !== undefined) {
      const reached = seqOf(
        `SELECT seq FROM items WHERE thread_id = ? AND id = ?`,
        threadId,
        reach,
      );
      // With a little of what was said just before it.
      if (reached !== undefined) from = Math.min(from, reached - PAGE_BEFORE_REACHED);
    }
    // A page that starts with the user's message reads better than one cut inside a turn.
    from =
      seqOf(
        `SELECT MAX(seq) AS seq FROM items WHERE thread_id = ? AND seq <= ? AND seq > ?
           AND json_extract(data, '$.kind') = 'user'`,
        threadId,
        from,
        from - PAGE_TURN_REACH,
      ) ?? from;
    // A hit near the start can otherwise leave a couple of messages just beyond
    // the observer margin, depending on measured row heights. Include that short prefix.
    if (
      reach &&
      from > 0 &&
      seqOf(
        "SELECT seq FROM items WHERE thread_id=? AND seq<? ORDER BY seq LIMIT 1 OFFSET ?",
        threadId,
        from,
        PAGE_BEFORE_REACHED,
      ) === undefined
    )
      from = 0;
    const rows = this.sql(
      `SELECT seq, data FROM items WHERE thread_id = ? AND seq >= ? AND seq < ? ORDER BY seq`,
    ).all(threadId, from, before) as { seq: number; data: string }[];
    const first = rows[0]?.seq ?? (before === Number.MAX_SAFE_INTEGER ? 0 : before);
    const { n } = this.sql(`SELECT count(*) AS n FROM items WHERE thread_id = ? AND seq < ?`).get(
      threadId,
      first,
    ) as { n: number };
    return { items: rows.flatMap((r) => this.readItem(r.data) ?? []), first, earlier: n };
  }

  /** A bounded read even when the target is thousands of messages away.
   * Sequence numbers are opaque: imported histories can have holes. */
  excerptItems(
    threadId: string,
    before: number,
    section: { focus: string } | { after: number },
    requested = PAGE_ITEMS,
  ) {
    const size = Math.min(PAGE_ITEMS, Math.max(1, requested));
    let from: number;
    if ("focus" in section) {
      const target = this.getItemAt(threadId, section.focus);
      if (!target || target.seq >= before) throw new Error("Ce résultat n’est plus disponible.");
      from =
        (
          this.sql(
            `SELECT seq FROM items WHERE thread_id=? AND seq<=? ORDER BY seq DESC LIMIT 1 OFFSET ?`,
          ).get(threadId, target.seq, Math.floor(size / 2)) as { seq: number } | undefined
        )?.seq ?? 0;
    } else from = section.after + 1;
    const rows = this.sql(
      `SELECT seq,data FROM items WHERE thread_id=? AND seq>=? AND seq<? ORDER BY seq LIMIT ?`,
    ).all(threadId, from, before, size) as { seq: number; data: string }[];
    const first = rows[0]?.seq ?? before;
    const last = rows.at(-1)?.seq ?? before - 1;
    const { n: earlier } = this.sql(
      "SELECT count(*) AS n FROM items WHERE thread_id=? AND seq<?",
    ).get(threadId, first) as { n: number };
    const { n: missing } = this.sql(
      "SELECT count(*) AS n FROM items WHERE thread_id=? AND seq>? AND seq<?",
    ).get(threadId, last, before) as { n: number };
    return {
      first,
      earlier,
      items: rows.flatMap((row) => this.readItem(row.data) ?? []),
      excerpt: { last, missing },
    };
  }

  getItem(threadId: string, id: string): Item | undefined {
    return this.getItemAt(threadId, id)?.item;
  }

  /** The item and its number in the timeline. */
  getItemAt(threadId: string, id: string): { item: Item; seq: number } | undefined {
    const row = this.sql(`SELECT seq, data FROM items WHERE thread_id = ? AND id = ?`).get(
      threadId,
      id,
    ) as { seq: number; data: string } | undefined;
    const item = row && this.readItem(row.data);
    return item && row && { item, seq: row.seq };
  }

  lastItem(threadId: string): Item | undefined {
    const row = this.sql(
      `SELECT data FROM items WHERE thread_id = ? ORDER BY seq DESC LIMIT 1`,
    ).get(threadId) as { data: string } | undefined;
    return row && this.readItem(row.data);
  }

  /**
   * Inserts the item at the end of the timeline, or replaces it in place; returns its
   * number in the timeline.
   */
  putItem(threadId: string, item: Item): number {
    const row = this.sql(
      `INSERT INTO items (thread_id, id, seq, data)
         VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM items WHERE thread_id = ?), ?)
         ON CONFLICT (thread_id, id) DO UPDATE SET data = excluded.data
         RETURNING seq`,
    ).get(threadId, item.id, threadId, JSON.stringify(item)) as { seq: number };
    return row.seq;
  }

  /**
   * Brings the index up to date before a search, when the database takes writes: one it
   * refuses (a full disk, another program holding it) leaves the search to what is indexed.
   */
  private indexSearchIfWritable(): void {
    try {
      // The latest first, for a while only: the first time after an update, all of them
      // took 23 s. The rest is done in the background.
      this.indexSearch(SEARCH_INDEX_MS);
    } catch (error) {
      if (!storageTrouble(error)) throw error;
    }
  }

  hasUnindexedItems(): boolean {
    return !!this.sql("SELECT 1 FROM search_docs WHERE stale=1 LIMIT 1").get();
  }

  /**
   * Puts in the search's index the messages written since it was last brought up to date.
   * With a time allowance it stops once it is spent and returns true: there is more to do.
   */
  indexSearch(allowanceMs: number = Infinity): boolean {
    const until = performance.now() + allowanceMs;
    for (;;) {
      const stale = this.sql(
        `SELECT d.n, i.data FROM search_docs d
           JOIN items i ON i.thread_id = d.thread_id AND i.id = d.item_id
           WHERE d.stale = 1 ORDER BY d.n DESC LIMIT ?`,
      ).all(INDEX_BATCH) as { n: number; data: string }[];
      if (!stale.length) return false;
      this.transaction(() => {
        for (const row of stale) {
          const item = this.readItem(row.data);
          const text = item?.kind === "user" || item?.kind === "agent" ? fold(item.text) : "";
          this.sql(`DELETE FROM search_fts WHERE rowid = ?`).run(row.n);
          if (text) this.sql(`INSERT INTO search_fts (rowid, text) VALUES (?, ?)`).run(row.n, text);
          this.sql(`UPDATE search_docs SET stale = 0 WHERE n = ?`).run(row.n);
        }
      });
      if (stale.length < INDEX_BATCH) return false;
      if (performance.now() >= until) return true;
    }
  }

  /**
   * Messages from the user or an agent that contain `query`, the latest written first.
   * MoonAgentic's own messages to its agents are left out: they are long, and not the user's
   * words.
   * Projects in `hidden` (locked ones) are excluded before `LIMIT` so they neither leak nor
   * push visible hits out of the result set.
   */
  searchItems(query: string, limit = 30, hidden: string[] = [], threadId?: string): SearchHit[] {
    const folded = fold(query);
    // Shorter than 3 chars, the index names nothing and every message would be read.
    const match = trigramMatch(folded);
    if (!match) return [];
    // What was written since the index was last filled is found too.
    this.indexSearchIfWritable();
    // Every character is taken literally, `*`, `?` and `[` included: the trigram index
    // narrows candidates in descending order, and `instr` verifies the exact substring.
    const rows = (
      threadId !== undefined
        ? this.sql(
            `SELECT i.thread_id, i.id, i.data
               FROM search_fts
               JOIN search_docs d ON d.n = search_fts.rowid
               JOIN items i ON i.thread_id = d.thread_id AND i.id = d.item_id
              WHERE search_fts MATCH ?
                AND instr(search_fts.text, ?) > 0
                AND d.thread_id = ?
              ORDER BY search_fts.rowid DESC
              LIMIT ?`,
          ).all(match, folded, threadId, limit)
        : hidden.length
          ? this.db
              .prepare(
                `SELECT i.thread_id, i.id, i.data
                 FROM search_fts
                 JOIN search_docs d ON d.n = search_fts.rowid
                 JOIN threads t ON t.id = d.thread_id
                 JOIN items i ON i.thread_id = d.thread_id AND i.id = d.item_id
                WHERE search_fts MATCH ?
                  AND instr(search_fts.text, ?) > 0
                  AND t.project_id NOT IN (${hidden.map(() => "?").join(", ")})
                ORDER BY search_fts.rowid DESC
                LIMIT ?`,
              )
              .all(match, folded, ...hidden, limit)
          : this.sql(
              `SELECT i.thread_id, i.id, i.data FROM (
               SELECT rowid AS n FROM search_fts
                WHERE search_fts MATCH ? AND instr(text, ?) > 0
                ORDER BY rowid DESC LIMIT ?
             ) hit
             JOIN search_docs d ON d.n = hit.n
             JOIN items i ON i.thread_id = d.thread_id AND i.id = d.item_id
             ORDER BY hit.n DESC`,
            ).all(match, folded, limit)
    ) as { thread_id: string; id: string; data: string }[];
    return rows.flatMap((row): SearchHit[] => {
      const item = this.readItem(row.data);
      if (item?.kind !== "user" && item?.kind !== "agent") return [];
      return [
        {
          threadId: row.thread_id,
          itemId: row.id,
          kind: item.kind,
          snippet: snippet(item.text, query),
        },
      ];
    });
  }

  /**
   * Messages from the user or an agent inside one project's top-level threads that match all
   * space-separated terms in `query`: the latest `perThread` of each of the `threads` threads
   * that named them last. A thread that names them often takes no other thread's place.
   * Coordinator and review sub-threads are excluded, and no other project is ever touched.
   */
  searchProjectItems(
    projectId: string,
    query: string,
    threads = 10,
    perThread = 3,
    excludeThreadId?: string,
  ): SearchHit[] {
    const terms = [...new Set(fold(query).trim().split(/\s+/).filter(Boolean))].slice(0, 6);
    if (!terms.length) return [];
    // Drive the trigram index with the longest term (most selective), then require every other term.
    const ordered = [...terms].sort((a, b) => [...b].length - [...a].length);
    const primary = ordered[0]!;
    const match = trigramMatch(primary);
    if (!match) return [];
    const rest = ordered.slice(1);
    this.indexSearchIfWritable();
    const extraClauses = rest.map(() => `AND instr(search_fts.text, ?) > 0`).join("\n            ");
    const excludeClause = excludeThreadId ? `AND t.id != ?` : "";
    const params: (string | number)[] = [
      match,
      primary,
      ...rest,
      projectId,
      ...(excludeThreadId ? [excludeThreadId] : []),
      perThread,
      threads * perThread,
    ];
    // Each match is numbered within its thread, the latest first, and only the first few of
    // each thread are opened: at most `perThread` rows a thread, so `threads` threads fit.
    const rows = this.db
      .prepare(
        `SELECT i.thread_id, i.id, i.data
           FROM (
             SELECT d.thread_id AS thread_id, d.item_id AS item_id, search_fts.rowid AS n,
                    ROW_NUMBER() OVER (PARTITION BY d.thread_id ORDER BY search_fts.rowid DESC) AS nth,
                    MAX(search_fts.rowid) OVER (PARTITION BY d.thread_id) AS latest
               FROM search_fts
               JOIN search_docs d ON d.n = search_fts.rowid
               JOIN threads t ON t.id = d.thread_id
              WHERE search_fts MATCH ?
                AND instr(search_fts.text, ?) > 0
              ${extraClauses}
                AND t.project_id = ?
                ${excludeClause}
                AND CASE WHEN json_valid(t.extra) THEN json_extract(t.extra, '$.parentId') IS NULL
                         ELSE t.extra IS NULL END
                AND CASE WHEN json_valid(t.extra)
                         THEN COALESCE(json_extract(t.extra, '$.kind'), '') != 'coordinator'
                         ELSE t.extra IS NULL END
           ) hit
           JOIN items i ON i.thread_id = hit.thread_id AND i.id = hit.item_id
          WHERE hit.nth <= ?
          ORDER BY hit.latest DESC, hit.n DESC
          LIMIT ?`,
      )
      .all(...params) as { thread_id: string; id: string; data: string }[];
    const foldedQuery = fold(query).trim();
    return rows.flatMap((row): SearchHit[] => {
      const item = this.readItem(row.data);
      if (item?.kind !== "user" && item?.kind !== "agent") return [];
      const focus = fold(item.text).includes(foldedQuery) ? query : primary;
      return [
        {
          threadId: row.thread_id,
          itemId: row.id,
          kind: item.kind,
          snippet: snippet(item.text, focus),
        },
      ];
    });
  }

  /**
   * Messages from the user or an agent written on each day since `since`, counted by the day
   * they fall on once shifted by `offsetMs` (the client's time zone). MoonAgentic's own
   * briefs are left out, as in search.
   */
  /** Messages per day since `since`, read from `items_activity_at` (its conditions, word for word). */
  /** The threads of the projects in `hidden` (locked ones) are left out. */
  activityDays(since: number, offsetMs: number, hidden: string[] = []): ActivityDay[] {
    const rows = this.query(
      `SELECT CAST((json_extract(data, '$.at') - ?) / 86400000 AS INTEGER) AS day, COUNT(*) AS count
         FROM items
         WHERE json_extract(data, '$.kind') IN ('user', 'agent')
           AND json_extract(data, '$.byTeam') IS NOT 1
           AND json_extract(data, '$.at') >= ?${
             hidden.length
               ? ` AND thread_id NOT IN (SELECT id FROM threads WHERE project_id IN (${hidden
                   .map(() => "?")
                   .join(", ")}))`
               : ""
           }
         GROUP BY day
         ORDER BY day`,
      hidden.length > 0,
    ).all(offsetMs, since, ...hidden) as { day: number; count: number }[];
    return rows.map((row) => ({ day: Number(row.day), count: Number(row.count) }));
  }

  /** Keeps what one agent turn used. */
  recordUsage(turn: {
    at: number;
    projectId: string;
    threadId: string;
    agentId: string;
    model?: string | undefined;
    total: number;
    input: number;
    output: number;
    cached: number;
    cost?: { amount: number; currency: string } | undefined;
  }): void {
    this.sql(
      `INSERT INTO turn_usage
         (at, project_id, thread_id, agent_id, model, tokens, input, output, cached, cost, currency)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      turn.at,
      turn.projectId,
      turn.threadId,
      turn.agentId,
      turn.model ?? null,
      Math.round(turn.total),
      Math.round(turn.input),
      Math.round(turn.output),
      Math.round(turn.cached),
      turn.cost?.amount ?? null,
      turn.cost?.currency ?? null,
    );
  }

  /**
   * What the turns used since `since`, by day (in `timeZone` when valid, else shifted by
   * `offsetMs`), project, thread, agent and model. Locked projects and threads moved into them
   * are left out.
   */
  usageRows(since: number, offsetMs: number, hidden: string[] = [], timeZone?: string): UsageRow[] {
    let dayFormatter: Intl.DateTimeFormat | undefined;
    if (timeZone) {
      try {
        dayFormatter = new Intl.DateTimeFormat("en-CA", {
          timeZone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        });
      } catch {
        dayFormatter = undefined;
      }
    }
    const lockFilter = hidden.length
      ? ` AND project_id NOT IN (${hidden.map(() => "?").join(", ")})
          AND thread_id NOT IN (SELECT id FROM threads WHERE project_id IN (${hidden.map(() => "?").join(", ")}))`
      : "";
    const lockArgs = hidden.length ? [...hidden, ...hidden] : [];
    const merged = new Map<string, UsageRow>();
    const accumulate = (
      day: number,
      r: {
        project_id: string;
        thread_id: string;
        agent_id: string;
        model: string | null;
        currency: string | null;
        turns: number;
        tokens: number;
        input: number;
        output: number;
        cached: number;
        cost: number | null;
      },
    ) => {
      const key = `${day}\0${r.project_id}\0${r.thread_id}\0${r.agent_id}\0${r.model ?? ""}`;
      const row = merged.get(key) ?? {
        day,
        projectId: r.project_id,
        threadId: r.thread_id,
        agentId: r.agent_id,
        ...(r.model ? { model: r.model } : {}),
        turns: 0,
        tokens: 0,
        input: 0,
        output: 0,
        cached: 0,
      };
      row.turns += Number(r.turns);
      row.tokens += Number(r.tokens);
      row.input += Number(r.input);
      row.output += Number(r.output);
      row.cached += Number(r.cached);
      if (r.currency && r.cost !== null) {
        const prev = row.cost && Object.hasOwn(row.cost, r.currency) ? row.cost[r.currency]! : 0;
        const cost = Object.assign(Object.create(null) as Record<string, number>, row.cost);
        cost[r.currency] = prev + Number(r.cost);
        row.cost = { ...cost };
      }
      merged.set(key, row);
    };
    if (dayFormatter) {
      const raw = this.query(
        `SELECT at, project_id, thread_id, agent_id, model, currency,
                tokens, input, output, cached, cost
           FROM turn_usage
           WHERE at >= ?${lockFilter}
           ORDER BY at`,
        hidden.length > 0,
      ).all(since, ...lockArgs) as {
        at: number;
        project_id: string;
        thread_id: string;
        agent_id: string;
        model: string | null;
        currency: string | null;
        tokens: number;
        input: number;
        output: number;
        cached: number;
        cost: number | null;
      }[];
      for (const r of raw) {
        const [y, m, d] = dayFormatter
          .format(new Date(Number(r.at)))
          .split("-")
          .map(Number);
        const day = Math.floor(Date.UTC(y!, m! - 1, d!) / 86_400_000);
        accumulate(day, { ...r, turns: 1 });
      }
      return [...merged.values()].sort((a, b) => a.day - b.day);
    }
    const rows = this.query(
      `SELECT CAST(FLOOR((at - ?) / 86400000.0) AS INTEGER) AS day, project_id, thread_id, agent_id,
              model, currency, COUNT(*) AS turns, SUM(tokens) AS tokens, SUM(input) AS input,
              SUM(output) AS output, SUM(cached) AS cached, SUM(cost) AS cost
         FROM turn_usage
         WHERE at >= ?${lockFilter}
         GROUP BY day, project_id, thread_id, agent_id, model, currency
         ORDER BY day`,
      hidden.length > 0,
    ).all(offsetMs, since, ...lockArgs) as {
      day: number;
      project_id: string;
      thread_id: string;
      agent_id: string;
      model: string | null;
      currency: string | null;
      turns: number;
      tokens: number;
      input: number;
      output: number;
      cached: number;
      cost: number | null;
    }[];
    for (const r of rows) accumulate(Number(r.day), r);
    return [...merged.values()];
  }

  /** When the first turn was counted, leaving locked projects (and threads moved into them) out. */
  firstUsageAt(hidden: string[] = []): number | undefined {
    const row = this.query(
      `SELECT MIN(at) AS first FROM turn_usage${
        hidden.length
          ? ` WHERE project_id NOT IN (${hidden.map(() => "?").join(", ")})
              AND thread_id NOT IN (SELECT id FROM threads WHERE project_id IN (${hidden.map(() => "?").join(", ")}))`
          : ""
      }`,
      hidden.length > 0,
    ).get(...(hidden.length ? [...hidden, ...hidden] : [])) as { first: number | null } | undefined;
    return row?.first ?? undefined;
  }

  /** When the first thread still kept was started, if any. */
  firstThreadAt(hidden: string[] = []): number | undefined {
    const row = this.query(
      `SELECT MIN(created_at) AS first FROM threads${
        hidden.length ? ` WHERE project_id NOT IN (${hidden.map(() => "?").join(", ")})` : ""
      }`,
      hidden.length > 0,
    ).get(...hidden) as { first: number | null } | undefined;
    return row?.first ?? undefined;
  }

  /** Deletes the thread and its timeline, and gives the room they took back to the disk. */
  /**
   * Deletes the thread's row. A coordinator's threads lose their opener in the same write, so
   * none names a thread that is gone; the project's next coordinator takes them back
   * (`adoptOpened`). Returns the threads that changed.
   */
  deleteThread(id: string): Thread[] {
    const released = this.transaction(() => {
      const changed: string[] = [];
      if (this.getThread(id)?.kind === "coordinator") {
        const write = this.sql(`UPDATE threads SET extra = ? WHERE id = ?`);
        for (const t of this.listThreads()) {
          if (t.openedBy !== id) continue;
          const { openedBy: _by, ...kept } = t;
          write.run(extraOf(kept), t.id);
          changed.push(t.id);
        }
      }
      this.deleteSetting("recoveryPaths:" + id);
      this.deleteSetting("mission-order:" + id);
      this.sql(`DELETE FROM threads WHERE id = ?`).run(id);
      return changed;
    });
    this.shrink(SHRINK_PAGES);
    return released.map((thread) => this.getThread(thread)!);
  }

  /** Deletes up to `limit` of the thread's messages, the latest first; true while some remain. */
  deleteSomeItems(threadId: string, limit: number): boolean {
    const { changes } = this.sql(
      `DELETE FROM items WHERE thread_id = ? AND seq IN (
         SELECT seq FROM items WHERE thread_id = ? ORDER BY seq DESC LIMIT ?
       )`,
    ).run(threadId, threadId, limit);
    return Number(changes) >= limit;
  }

  /**
   * Deletes the project, its threads, their timelines, and its shared memory, and gives the
   * room they took back to the disk.
   */
  deleteProject(id: string): void {
    this.transaction(() => {
      this.sql(
        `DELETE FROM settings WHERE key IN (SELECT 'recoveryPaths:' || id FROM threads WHERE project_id = ?)`,
      ).run(id);
      this.sql(
        `DELETE FROM settings WHERE key IN (SELECT 'mission-order:' || id FROM threads WHERE project_id = ?)`,
      ).run(id);
      this.deleteSetting(`${PROJECT_MEMORY_PREFIX}${id}`);
      this.deleteSetting(`${MEMORY_NOTES_PREFIX}${id}`);
      this.sql(`DELETE FROM projects WHERE id = ?`).run(id);
    });
    this.shrink(SHRINK_PAGES);
  }

  /** Removes the item and every item after it; returns what was removed. */
  removeItemsFrom(threadId: string, id: string): Item[] {
    const from = `(SELECT seq FROM items WHERE thread_id = ? AND id = ?)`;
    const removed = this.sql(
      `SELECT data FROM items WHERE thread_id = ? AND seq >= ${from} ORDER BY seq`,
    ).all(threadId, threadId, id) as { data: string }[];
    this.sql(`DELETE FROM items WHERE thread_id = ? AND seq >= ${from}`).run(
      threadId,
      threadId,
      id,
    );
    return removed.flatMap((r) => this.readItem(r.data) ?? []);
  }

  close(): void {
    this.checkpoints?.close();
    this.db.close();
  }
}
