import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Item } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { MIGRATIONS, migrate, Store } from "../src/store.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const is = (a: unknown, b: unknown) => expect(a).toBe(b);
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b);
const one = <T>(db: DatabaseSync, sql: string, ...args: (string | number)[]) =>
  db.prepare(sql).get(...args) as T;
const all = <T>(db: DatabaseSync, sql: string) => db.prepare(sql).all() as T[];
const version = (db: DatabaseSync) =>
  one<{ user_version: number }>(db, `PRAGMA user_version`).user_version;
const sqlDir = () => {
  const dir = cleanup.dir("moonagentic-store-");
  return { dir, file: path.join(dir, "state.sqlite") };
};

function openStore(file = ":memory:"): Store {
  const store = new Store(file);
  // Close before temp dir removal (Windows).
  cleanup.first(() => {
    try {
      store.close();
    } catch {
      /* already closed */
    }
  });
  return store;
}

const th0 = { projectId: "p", agentId: "demo", status: "idle" } as const;
const addThread = (s: Store, id: string, n = 1, permissionMode: "full" | "supervised" = "full") =>
  s.addThread({ ...th0, id, title: id, permissionMode, createdAt: n, updatedAt: n });

function withThreads(file = ":memory:"): Store {
  const store = openStore(file);
  if (!store.getProject("p")) {
    store.addProject({ id: "p", name: "Projet", path: "/tmp/projet", createdAt: 1 });
    addThread(store, "t1", 0);
    addThread(store, "t2", 1);
  }
  return store;
}

const user = (id: string, text: string, m = {}): Item => ({ id, kind: "user", text, at: 1, ...m });
const agent = (id: string, text: string): Item => ({ id, kind: "agent", text, at: 1 });
const found = (s: Store, q: string, limit?: number) => s.searchItems(q, limit).map((h) => h.itemId);
const stale = (s: Store) =>
  one<{ n: number }>(s.db, `SELECT count(*) AS n FROM search_docs WHERE stale = 1`).n;

describe("database schema versions", () => {
  const baks = (d: string) => readdirSync(d).filter((f) => f.endsWith(".bak"));
  const projNames = (s: Store) => s.listProjects().map((p) => p.name);

  it("starts fresh at latest version without backup, and upgrades schema 7 dropping old tables", () => {
    const fresh = sqlDir();
    const s1 = openStore(fresh.file);
    is(version(s1.db), MIGRATIONS.length);
    s1.close();
    eq(baks(fresh.dir), []);

    const v7 = sqlDir();
    const old = new DatabaseSync(v7.file);
    migrate(old, v7.file, MIGRATIONS.slice(0, 7));
    old.exec(`INSERT INTO projects (id, name, path, created_at) VALUES ('p1', 'demo', '/tmp/demo', 1);
      INSERT INTO plan_tasks (id, project_id, number, data, created_at) VALUES ('c1', 'p1', 1, '{}', 1);
      INSERT INTO schedules (id, project_id, data, created_at) VALUES ('s1', 'p1', '{}', 1);`);
    old.close();
    const s2 = openStore(v7.file);
    is(version(s2.db), MIGRATIONS.length);
    const q = `SELECT name FROM sqlite_master WHERE type = 'table'`;
    const names = all<{ name: string }>(s2.db, q).map((r) => r.name);
    expect([names.includes("plan_tasks"), names.includes("schedules")]).toEqual([false, false]);
    eq(projNames(s2), ["demo"]);
  });

  it("migrates unversioned schema with a 0600 backup, rolls back failures, rejects newer versions", () => {
    const { dir, file } = sqlDir();
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE threads (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
        agent_id TEXT NOT NULL, status TEXT NOT NULL, permission_mode TEXT NOT NULL,
        error TEXT, acp_session_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO projects VALUES ('p1', 'ancien', '/tmp/ancien', 1);`);
    old.close();
    const store = openStore(file);
    is(version(store.db), MIGRATIONS.length);
    eq(projNames(store), ["ancien"]);
    const cols = all<{ name: string }>(store.db, `PRAGMA table_info(threads)`).map((c) => c.name);
    eq(cols, expect.arrayContaining(["model", "extra"]));
    store.close();
    const backups = baks(dir);
    expect(backups).toHaveLength(1);
    const bakPath = path.join(dir, backups[0]!);
    if (process.platform !== "win32") is(statSync(bakPath).mode & 0o777, 0o600);
    const backup = new DatabaseSync(bakPath);
    is(version(backup), 0);
    eq(all(backup, `SELECT name FROM projects`), [{ name: "ancien" }]);
    backup.close();

    const db = new DatabaseSync(":memory:");
    const ran: number[] = [];
    const steps = [
      () => ran.push(1),
      (d: DatabaseSync) => {
        ran.push(2);
        d.exec(`CREATE TABLE half (id TEXT)`);
        throw new Error("étape cassée");
      },
    ];
    expect(() => migrate(db, ":memory:", steps)).toThrow("étape cassée");
    is(version(db), 1);
    is(one(db, `SELECT name FROM sqlite_master WHERE name = 'half'`), undefined);
    migrate(db, ":memory:", steps.slice(0, 1));
    eq(ran, [1, 2]);
    const newer = new DatabaseSync(":memory:");
    newer.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    expect(() => migrate(newer, ":memory:")).toThrow("version plus récente");
  });
});

describe("what removed features left", () => {
  it("cleans legacy team/goal metadata while preserving review children and damaged rows", () => {
    const store = openStore();
    store.addProject({ id: "p", name: "p", path: "/tmp/p", createdAt: 1 });
    const g1 = { text: "t", state: "active", turns: 1, maxTurns: 10, startedAt: 1 };
    const g2 = { text: "t", state: "reached", turns: 2, maxTurns: 10 };
    const tm = { phase: "coding", task: "t", tasks: [] };
    const tr = { parentId: "lead", role: "reviewer", worksIn: "coder" };
    const rev = { parentId: "review", role: "reviewer", worksIn: "review" };
    const dmg = { parentId: "plain", role: "reviewer" };
    const cases: [string, unknown, object | null | undefined][] = [
      ["lead", { role: "lead", team: tm, pinned: true }, { pinned: true }],
      ["coder", { parentId: "lead", role: "coder" }, null],
      ["only", { role: "merger" }, null],
      ["teamReviewer", tr, { worksIn: "coder" }],
      ["review", { prReview: { number: 42, phase: "reviewing" } }, undefined],
      ["reviewer", rev, rev],
      ["orphan", { parentId: "gone", role: "tester" }, null],
      ["underDamaged", dmg, dmg],
      ["goal", { goal: g1, pinned: true }, { pinned: true }],
      ["onlyGoal", { goal: g2 }, null],
      ["plain", { pinned: true }, undefined],
    ];
    for (const [id, extra] of cases) {
      addThread(store, id, 1, "supervised");
      store.db.prepare(`UPDATE threads SET extra = ? WHERE id = ?`).run(JSON.stringify(extra), id);
    }
    store.db.prepare(`UPDATE threads SET extra = 'pas du json' WHERE id = 'plain'`).run();
    store.setSetting("teamPresets", [{ id: "a", label: "A", roles: {} }]);
    const team = { lead: { agentId: "demo" }, coder: { agentId: "demo" }, coders: 2 };
    store.setSetting("coordinator", { routes: {}, parallel: 2, team });
    const chef = { phase: "chef", color: "gold" };
    store.setSetting("roleMascots", { chef, rev: { phase: "star", color: "rose" } });

    store.forgetRemoved();
    const extra = (id: string) =>
      one<{ extra: string | null }>(store.db, `SELECT extra FROM threads WHERE id = ?`, id).extra;
    for (const [id, , want] of cases)
      if (want !== undefined)
        expect(want === null ? extra(id) : JSON.parse(extra(id)!), id).toEqual(want);
    is(extra("plain"), "pas du json");
    is(store.hasSetting("teamPresets"), false);
    eq(store.getSetting("coordinator", {}), { routes: {}, parallel: 2 });
    eq(store.getSetting("roleMascots", {}), { rev: { phase: "star", color: "rose" } });
    const changes = () => one<{ n: number }>(store.db, `SELECT total_changes() AS n`).n;
    const before = changes();
    store.forgetRemoved();
    is(changes(), before);
  });
});

describe("activity per day", () => {
  it("counts user/agent messages by client day using the activity index", () => {
    const store = openStore();
    store.addProject({ id: "p", name: "p", path: "/tmp/p", createdAt: 1 });
    const at = (d: number, h: number, m = 0) => Date.UTC(2026, 10, d, h, m);
    addThread(store, "t", at(21, 8), "supervised");
    const list: Item[] = [
      { id: "1", kind: "user", text: "a", at: at(21, 9) },
      { id: "2", kind: "agent", text: "b", at: at(21, 10) },
      { id: "3", kind: "user", text: "brief", byTeam: true, at: at(21, 11) },
      { id: "4", kind: "thought", text: "c", at: at(21, 12) },
      { id: "5", kind: "agent", text: "d", at: at(22, 23, 30) },
    ];
    for (const item of list) store.putItem("t", item);
    const d = (n: number, count: number) => ({ day: Math.floor(at(n, 0) / 86_400_000), count });
    eq(store.activityDays(0, 0), [d(21, 2), d(22, 1)]);
    eq(store.activityDays(0, -60 * 60_000), [d(21, 2), d(23, 1)]);
    eq(store.activityDays(at(22, 0), 0), [d(22, 1)]);
    is(store.firstThreadAt(), at(21, 8));
    const sql = `EXPLAIN QUERY PLAN SELECT CAST((json_extract(data, '$.at') - 0) / 86400000 AS INTEGER) AS day, COUNT(*)
      FROM items WHERE json_extract(data, '$.kind') IN ('user', 'agent')
      AND json_extract(data, '$.byTeam') IS NOT 1 AND json_extract(data, '$.at') >= 0 GROUP BY day`;
    const rows = all<{ detail: string }>(store.db, sql);
    expect(rows.map((r) => r.detail).join(" | ")).toContain("items_activity_at");
  });
});

describe("searching messages", () => {
  it("matches case/accent-insensitively, scopes to a thread, escapes specials, ignores non-chat", () => {
    const store = withThreads();
    store.putItem("t1", user("u1", "Où est l'État du système ?"));
    store.putItem("t2", agent("a1", "L'etat du systeme est dans src/state.ts."));
    store.putItem("t1", agent("a2", "Rien à voir."));
    eq(found(store, "ETAT DU SYST"), ["a1", "u1"]);
    eq(found(store, "ystèm"), ["a1", "u1"]);
    const hit = {
      threadId: "t1",
      itemId: "u1",
      kind: "user",
      snippet: "Où est l'État du système ?",
    };
    eq(store.searchItems("état")[1], hit);
    for (const q of ["où", "ts", "introuvable"]) eq(found(store, q), []);
    eq(found(store, "syst", 1), ["a1"]);

    store.putItem("t1", user("v1", "La veille du matin"));
    store.putItem("t2", agent("v2", "Ta veille est prête"));
    const inThread = (tid: string) => store.searchItems("veille", 30, [], tid).map((h) => h.itemId);
    eq([inThread("t2"), inThread("t1"), found(store, "veille")], [["v2"], ["v1"], ["v2", "v1"]]);

    store.putItem("t1", user("s1", 'Fiable à 100% : tab[0] vaut a_b, x*y?z et « "oui" ».'));
    store.putItem("t1", user("s2", "Fiable à 1000 : tabX0] vaut aXb, xAAy.z"));
    for (const q of ["100%", "a_b", "tab[0]", "b[0", "x*y", "y?z", '"oui"', "[0]", "*y?"])
      expect(found(store, q), q).toEqual(["s1"]);
    eq([found(store, "1_0"), found(store, "x*z")], [[], []]);

    store.putItem("t1", user("z1", "Consigne zorglub", { byTeam: true }));
    store.putItem("t1", { id: "th", kind: "thought", text: "Je pense à zorglub", at: 1 });
    store.putItem("t1", user("z2", "", { images: [] }));
    store.putItem("t1", agent("z3", "Réponse sur zorglub"));
    eq(found(store, "zorglub"), ["z3"]);
  });

  it("tracks rewritten messages, cleans up deletions, skips short queries, handles NUL safely", () => {
    const store = withThreads();
    store.putItem("t1", user("fresh", "Un message tout frais sur le projet"));
    is(stale(store), 1);
    eq(store.searchProjectItems("p", "le"), []);
    is(stale(store), 1);
    eq([store.searchItems("a\0b"), store.searchProjectItems("p", "a\0b")], [[], []]);

    store.putItem("t1", agent("a1", "Je regarde le fichier"));
    eq(found(store, "regarde"), ["a1"]);
    store.putItem("t1", agent("a1", "Je regarde le fichier, puis je corrige la fonction"));
    store.putItem("t1", agent("a1", "J'ai corrigé la fonction"));
    is(stale(store), 1);
    eq(found(store, "corrige la fonction"), ["a1"]);
    eq([found(store, "regarde"), stale(store)], [[], 0]);

    store.putItem("t1", user("u2", "Et la fonction suivante ?"));
    store.putItem("t1", agent("a2", "La fonction suivante est bonne."));
    store.putItem("t2", user("u3", "Autre fil, même fonction"));
    eq(found(store, "fonction"), ["u3", "a2", "u2", "a1"]);
    store.removeItemsFrom("t1", "u2");
    eq(found(store, "fonction"), ["u3", "a1"]);
    store.deleteThread("t2");
    eq(found(store, "fonction"), ["a1"]);
    store.deleteProject("p");
    eq(found(store, "fonction"), []);
    const left = (t: string) => one<{ n: number }>(store.db, `SELECT count(*) AS n FROM ${t}`).n;
    eq([left("search_docs"), left("search_fts")], [0, 0]);
  });

  it("backfills pre-index messages incrementally and on demand", () => {
    const { file } = sqlDir();
    const old = new DatabaseSync(file);
    old.exec(`PRAGMA foreign_keys = ON`);
    migrate(old, file, MIGRATIONS.slice(0, 3));
    old.exec(`INSERT INTO projects (id, name, path, created_at) VALUES ('p', 'Projet', '/tmp/projet', 1);
      INSERT INTO threads (id, project_id, title, agent_id, status, permission_mode, created_at, updated_at)
        VALUES ('t1', 'p', 't1', 'demo', 'idle', 'full', 1, 1);`);
    const ins = old.prepare(`INSERT INTO items (thread_id, id, seq, data) VALUES ('t1', ?, ?, ?)`);
    old.exec("BEGIN");
    for (const n of [250, ...Array.from({ length: 249 }, (_, i) => i + 1)]) {
      const item: Item = { id: `m${n}`, kind: "user", text: `Ancien message numéro ${n}`, at: n };
      ins.run(item.id, n, JSON.stringify(item));
    }
    old.exec("COMMIT");
    old.close();
    const store = withThreads(file);
    eq([version(store.db), stale(store)], [MIGRATIONS.length, 250]);
    eq([store.indexSearch(0), stale(store)], [true, 150]);
    eq(found(store, "ancien message", 3), ["m250", "m249", "m248"]);
    expect(stale(store)).toBeLessThan(150);
    eq([store.indexSearch(), stale(store), store.indexSearch(0)], [false, 0, false]);
    eq(found(store, "numero 17"), [..."9876543210"].map((d) => `m17${d}`).concat("m17"));
  });

  it("uses the items_open_prompts partial index during restart recovery even with damaged rows", () => {
    const store = withThreads();
    const p0 = { kind: "permission" as const, options: [] };
    const perm = (id: string, title: string, outcome: "allowed" | null, at: number) =>
      ({ ...p0, id, title, outcome, at }) as Item;
    const q0 = { id: "q1", kind: "tool", title: "Question", toolKind: "other", status: "pending" };
    const qs = [{ question: "Choix ?", options: ["A"] }];
    const q1 = { ...q0, content: [], questions: qs, form: "open", at: 3 } as Item;
    store.putItem("t1", user("u1", "Bonjour"));
    store.putItem("t1", perm("p1", "Run", null, 2));
    store.putItem("t1", q1);
    store.putItem("t1", perm("p-done", "Already allowed", "allowed", 4));
    const odd = `INSERT INTO items (thread_id, id, seq, data) VALUES ('t1', 'odd', 99, '[1, 2]')`;
    store.db.prepare(odd).run();

    const sql = `EXPLAIN QUERY PLAN SELECT thread_id, data FROM items WHERE CASE WHEN json_valid(data) THEN (json_extract(data, '$.kind') = 'permission' AND json_extract(data, '$.outcome') IS NULL) OR (json_extract(data, '$.kind') = 'tool' AND json_extract(data, '$.form') = 'open') END`;
    const plan = all<{ detail: string }>(store.db, sql);
    const usesIdx = plan.some((r) => r.detail.includes("items_open_prompts"));
    is(usesIdx, true);
    store.recoverAfterRestart();
    expect(store.getItem("t1", "p1")).toMatchObject({ outcome: "cancelled" });
    expect(store.getItem("t1", "p-done")).toMatchObject({ outcome: "allowed" });
    expect(store.getItem("t1", "q1")).toMatchObject({ form: "cancelled", status: "failed" });
  });

  it("creates thread indexes (migration 13), avoids caching dynamic IN queries, range-seeks green notes, and wraps multi-statement deletes in transactions", () => {
    const store = withThreads();
    const indexes = all<{ name: string }>(
      store.db,
      `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'threads'`,
    ).map((r) => r.name);
    for (const idx of [
      "threads_project_id",
      "threads_updated_at",
      "threads_status",
      "threads_created_at",
    ]) {
      expect(indexes, idx).toContain(idx);
    }
    const plan = all<{ detail: string }>(
      store.db,
      `EXPLAIN QUERY PLAN SELECT id FROM threads WHERE project_id = 'p'`,
    );
    expect(plan.some((r) => r.detail.includes("threads_project_id"))).toBe(true);

    // Dynamic IN (...) queries must not pollute the prepared statement cache.
    store.putItem("t1", user("m1", "Recherche dynamique alpha"));
    store.searchItems("alpha");
    store.activityDays(0, 0);
    store.usageRows(0, 10);
    store.firstUsageAt();
    store.firstThreadAt();
    const cache = (store as unknown as { statements: Map<string, unknown> }).statements;
    const sizeBefore = cache.size;
    for (const hidden of [["h1"], ["h1", "h2"], ["h1", "h2", "h3"], ["h1", "h2", "h3", "h4"]]) {
      store.searchItems("alpha", 10, hidden);
      store.activityDays(0, 0, hidden);
      store.usageRows(0, 10, hidden);
      store.firstUsageAt(hidden);
      store.firstThreadAt(hidden);
    }
    is(cache.size, sizeBefore);

    // greenNotes uses exact range seek (case-sensitive prefix 'green:') instead of LIKE.
    store.putItem("t1", { id: "green:42", kind: "agent", text: "Prête à fusionner", at: 10 });
    store.putItem("t1", { id: "GREEN:99", kind: "agent", text: "Casse majuscule", at: 11 });
    store.putItem("t1", { id: "other:green:1", kind: "agent", text: "Autre", at: 12 });
    eq(store.greenNotes("p"), ["Prête à fusionner"]);

    // Multi-statement cleanup helpers run atomically (deleteProject, removeDevice, pruneActivity).
    store.setProjectMemory("p", "Mémoire du projet");
    store.addDevice({ id: "d1", name: "iPhone", tokenHash: "h1", createdAt: 1, lastSeen: 1 });
    store.savePushSubscription({
      endpoint: "https://push.example/1",
      p256dh: "k",
      auth: "a",
      deviceId: "d1",
      muted: [],
      createdAt: 1,
    });
    store.removeDevice("d1");
    eq(store.listDevices(), []);
    eq(store.listPushSubscriptions(), []);

    for (let i = 0; i < 5; i++) {
      store.addActivity({ id: `act-${i}`, kind: "thread", by: "toi", title: `A${i}`, at: i + 1 });
    }
    store.pruneActivity(0, 2);
    eq(
      store.listActivity({ limit: 10 }).map((a) => a.id),
      ["act-4", "act-3"],
    );

    store.deleteProject("p");
    is(store.getProject("p"), undefined);
    is(store.getProjectMemory("p").text, "");
  });

  it("backfills migration 14 and tracks per-(thread, agent) native sessions and watermarks", () => {
    const { file } = sqlDir();
    const old = new DatabaseSync(file);
    old.exec(`PRAGMA foreign_keys = ON`);
    migrate(old, file, MIGRATIONS.slice(0, 13));
    old.exec(`
      INSERT INTO projects (id, name, path, created_at) VALUES ('p', 'Projet', '/tmp/p', 1);
      INSERT INTO threads (id, project_id, title, agent_id, status, permission_mode, acp_session_id, created_at, updated_at)
        VALUES ('t1', 'p', 'Fil', 'claude', 'idle', 'full', 'sess-legacy', 1, 1);
      INSERT INTO items (thread_id, id, seq, data) VALUES ('t1', 'u1', 1, '{"id":"u1","kind":"user","text":"Hi","at":1}');
      INSERT INTO items (thread_id, id, seq, data) VALUES ('t1', 'a1', 2, '{"id":"a1","kind":"agent","text":"Hello","at":2}');
    `);
    old.close();

    const store = new Store(file);
    cleanup.add(() => store.close());
    is(version(store.db), MIGRATIONS.length);
    eq(store.getAgentSession("t1", "claude"), {
      sessionId: "sess-legacy",
      lastSeenItemId: "a1",
    });

    // Resumed session preserves lastSeenItemId; mismatched agentId is ignored without polluting the table.
    store.saveAgentSession("t1", "claude", "sess-legacy", false);
    eq(store.getAgentSession("t1", "claude"), {
      sessionId: "sess-legacy",
      lastSeenItemId: "a1",
    });
    store.saveAgentSession("t1", "gemini", "sess-stale-wrong-agent", true);
    is(store.getAgentSession("t1", "gemini"), undefined);

    // Switching the thread's active agent lets gemini save its own session while claude stays parked.
    store.updateThread("t1", { agentId: "gemini" });
    store.saveAgentSession("t1", "gemini", "sess-gem", true);
    eq(store.getAgentSession("t1", "gemini"), { sessionId: "sess-gem", lastSeenItemId: null });
    store.markAgentSessionSeen("t1", "gemini", "a2");
    eq(store.getAgentSession("t1", "gemini"), { sessionId: "sess-gem", lastSeenItemId: "a2" });
    expect(store.getAllSessionIds("t1").sort()).toEqual(["sess-gem", "sess-legacy"]);

    // Fresh start on claude (once active again) resets watermark; clearAgentSessions wipes all parked sessions.
    store.updateThread("t1", { agentId: "claude" });
    store.saveAgentSession("t1", "claude", "sess-claude-2", true);
    eq(store.getAgentSession("t1", "claude"), { sessionId: "sess-claude-2", lastSeenItemId: null });
    store.clearAgentSessions("t1");
    is(store.getSessionId("t1"), null);
    is(store.getAgentSession("t1", "claude"), undefined);
    is(store.getAgentSession("t1", "gemini"), undefined);
    eq(store.getAllSessionIds("t1"), []);

    // Cascade delete cleans up thread_agent_sessions too.
    store.saveAgentSession("t1", "claude", "sess-3", true);
    store.deleteThread("t1");
    eq(store.getAllSessionIds("t1"), []);
  });

  it("stops shrinking immediately when auto_vacuum is not INCREMENTAL so callers never spin forever (#356)", () => {
    const store = openStore(":memory:");
    // Simulate a legacy DB whose auto_vacuum stayed NONE (0) with freed pages on disk.
    store.db.exec("PRAGMA auto_vacuum = NONE; VACUUM;");
    is(one<{ auto_vacuum: number }>(store.db, "PRAGMA auto_vacuum").auto_vacuum, 0);
    store.db.exec("CREATE TABLE junk (id INTEGER PRIMARY KEY, blob TEXT)");
    const ins = store.db.prepare("INSERT INTO junk (blob) VALUES (?)");
    const big = "x".repeat(4_000);
    for (let i = 0; i < 40; i++) ins.run(big);
    store.db.exec("DELETE FROM junk");
    const freedBefore = one<{ freelist_count: number }>(
      store.db,
      "PRAGMA freelist_count",
    ).freelist_count;
    expect(freedBefore).toBeGreaterThan(0);
    // PRAGMA incremental_vacuum is a no-op under auto_vacuum=NONE; shrink() must return false.
    is(store.shrink(4), false);
  });
});
