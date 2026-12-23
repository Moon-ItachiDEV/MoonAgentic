import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  AGENT_STOPPED,
  agentStopped,
  type ClientMessage,
  type Item,
  RESUME_TEXT,
  type ServerMessage,
  type Thread,
  queueRevision,
  recipientRevision,
} from "@moonagentic/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import { backupNow } from "../src/backups.ts";
import { historyBefore } from "../src/history.ts";
import { describeClientSource } from "../src/http.ts";
import { Hub, type HubOptions } from "../src/hub.ts";
import { cancelLogLine } from "../src/hub/helpers.ts";
import { LEGACY_MODE, modelOption, SettingTimeout } from "../src/session.ts";
import { Store } from "../src/store.ts";
import { TOOL_INLINE_CHARS } from "../src/timeline.ts";
import { setVideoBackendForTest } from "../src/video.ts";
import {
  createHubEnv,
  diskFullError,
  git,
  lastTurnSaid,
  TestClient,
  useCleanup,
  writeFiles,
} from "./helpers.ts";

const cleanup = useCleanup();
afterEach(() => vi.restoreAllMocks());

const setup = (hubOptions?: Partial<HubOptions>, disk = false) =>
  createHubEnv({ cleanup, disk, hubOptions });

type Env = ReturnType<typeof setup>;

const withEnv = (key: string, value: string) => {
  const prev = process.env[key];
  process.env[key] = value;
  cleanup.first(() => {
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  });
};

const demoModels = (
  style: "legacy" | "none" | "hang" | "fail" | "load" | "resume-fail" | "lost" | "auth",
) => withEnv("MOONAGENTIC_DEMO_MODELS", style);

const act = (env: Env, msg: ClientMessage, as: TestClient = env.client) => env.hub.handle(as, msg);
const mkThread = (
  env: Env,
  text: string,
  extra: Partial<Parameters<Hub["createThread"]>[0]> = {},
) =>
  env.hub.createThread({
    projectId: env.projectId,
    agentId: "demo",
    permissionMode: "full",
    text,
    ...extra,
  });

const restartHub = (store: Store, dir: string) => {
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(dir, ".worktrees"),
    homeDir: path.join(dir, ".home"),
    prWatchMs: 0,
  });
  cleanup.first(() => hub.close());
  return hub;
};

const openDiskHub = (dir: string, homeDir = path.join(dir, ".home"), seed?: (s: Store) => void) => {
  mkdirSync(homeDir, { recursive: true });
  const store = new Store(path.join(dir, "state.sqlite"));
  seed?.(store);
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(dir, ".worktrees"),
    homeDir,
    prWatchMs: 0,
  });
  const client = new TestClient();
  hub.connect(client);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await hub.close();
    store.close();
  };
  cleanup.first(close);
  return { store, hub, client, close };
};

const idleThread = (id: string, projectId: string, extra: Partial<Thread> = {}): Thread => ({
  id,
  projectId,
  title: id,
  agentId: "demo",
  status: "idle",
  permissionMode: "full",
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

const agentOf = (hub: Hub, id = "demo") => hub.snapshot().agents.find((a) => a.id === id);
const isPermissionRequest = (m: ServerMessage) =>
  m.type === "item" && m.item.kind === "permission" && m.item.outcome === null;
const kinds = (items: Item[]) => items.map((i) => i.kind);
const userTexts = (store: Store, id: string) =>
  store.listItems(id).flatMap((i) => (i.kind === "user" ? [i.text] : []));
const agentTexts = (store: Store, id: string) =>
  store.listItems(id).flatMap((i) => (i.kind === "agent" ? [i.text] : []));
const openPerms = (store: Store, id: string) =>
  store.listItems(id).filter((i) => i.kind === "permission" && i.outcome === null);

type PermAnswer = { outcome: { outcome: string; optionId?: string } };
const askPerm = (
  hub: Hub,
  threadId: string,
  toolCall: Record<string, unknown>,
  opts?: {
    signal?: AbortSignal;
    folder?: string;
    options?: { optionId: string; name: string; kind: string }[];
  },
) =>
  (
    hub as unknown as {
      requestPermission: (
        id: string,
        req: unknown,
        signal: AbortSignal,
        folder?: string,
      ) => Promise<PermAnswer>;
    }
  ).requestPermission(
    threadId,
    {
      sessionId: "s",
      toolCall,
      options: opts?.options ?? [
        { optionId: "allow", name: "Autoriser", kind: "allow_once" },
        { optionId: "reject", name: "Refuser", kind: "reject_once" },
      ],
    },
    opts?.signal ?? new AbortController().signal,
    opts?.folder,
  );

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

describe("Hub with the demo agent", () => {
  it("keeps tool questions and handles form elicitation: validation, answers, previews, and cancel", async () => {
    const env = setup();
    const { hub, store, client } = env;

    // 1. Tool question ends turn with pending question card.
    const qTool = mkThread(env, "/question", { permissionMode: "supervised" });
    await hub.whenIdle(qTool);
    expect(store.getThread(qTool)?.status).toBe("idle");
    expect(store.listItems(qTool).find((i) => i.kind === "tool")).toMatchObject({
      status: "pending",
      questions: [
        {
          question: "Quelle couleur préfères-tu ?",
          options: ["(Recommandé) Bleu", "Vert", "Rouge"],
        },
      ],
    });

    // 2. Form question holds turn even in full mode, validates picks, answers, rejects double answer.
    let asked = client.next((m) => m.type === "questions" && m.questions.length > 0);
    const t1 = mkThread(env, "/choix");
    let waiting = await asked;
    if (waiting.type !== "questions") throw new Error("unreachable");
    const [question] = waiting.questions;
    expect(store.getThread(t1)?.status).toBe("waiting");
    expect(question).toMatchObject({
      threadId: t1,
      questions: [
        {
          question: "Quelle file de messages ?",
          options: ["Kafka (Recommandé)", "SQS", "File Postgres"],
          descriptions: [expect.any(String), expect.any(String), expect.any(String)],
        },
      ],
    });
    expect(hub.snapshot().questions).toHaveLength(1);
    expect(() => hub.respondToQuestion(t1, question!.itemId, [{ picks: ["Inconnu"] }])).toThrow(
      "Réponds à chaque question.",
    );
    hub.respondToQuestion(t1, question!.itemId, [{ picks: ["SQS"] }]);
    await hub.whenIdle(t1);
    const items = store.listItems(t1);
    expect(items.find((i) => i.kind === "tool")).toMatchObject({
      form: "answered",
      answers: ["SQS"],
      status: "completed",
    });
    expect(lastTurnSaid(items)).toBe("Compris : SQS.");
    expect(hub.snapshot().questions).toEqual([]);
    expect(() => hub.respondToQuestion(t1, question!.itemId, [{ picks: ["SQS"] }])).toThrow(
      "Cette question n'attend plus de réponse.",
    );

    // 3. Free-text answer with previews, then cancel drops open question.
    asked = client.next((m) => m.type === "questions" && m.questions.length > 0);
    const t2 = mkThread(env, "/apercus", { permissionMode: "supervised" });
    waiting = await asked;
    if (waiting.type !== "questions") throw new Error("unreachable");
    expect(waiting.questions[0]?.questions[0]?.previews?.[0]).toContain("await send(");
    hub.respondToQuestion(t2, waiting.questions[0]!.itemId, [{ picks: [], text: "Un flux" }]);
    await hub.whenIdle(t2);
    expect(lastTurnSaid(store.listItems(t2))).toBe("Compris : Un flux.");

    asked = client.next((m) => m.type === "questions" && m.questions.length > 0);
    hub.send(t2, "/choix");
    await asked;
    await hub.cancel(t2);
    await hub.whenIdle(t2);
    expect(hub.snapshot().questions).toEqual([]);
    expect(store.listItems(t2).findLast((i) => i.kind === "tool")).toMatchObject({
      form: "cancelled",
    });
    expect(store.getThread(t2)?.status).toBe("idle");
  });

  it("restricts full-mode reviewers to read-only commands and asks before edits or mutating commands", async () => {
    const env = setup();
    const { hub, store, client, dir } = env;
    const asked = client.next(isPermissionRequest);
    const rev = mkThread(env, "Relis", { role: "reviewer" });
    client.openThreadIds = new Set([rev]);
    await asked;
    expect(store.getThread(rev)?.status).toBe("waiting");
    await hub.cancel(rev);
    await hub.whenIdle(rev);

    const review = mkThread(env, "");
    const reviewer = mkThread(env, "", { parentId: review, role: "reviewer", worksIn: review });
    await hub.whenIdle(reviewer);
    const waits = async (command: string) => {
      const abort = new AbortController();
      const ans = askPerm(
        hub,
        reviewer,
        { toolCallId: command, title: command, kind: "execute", rawInput: { command } },
        { signal: abort.signal, folder: dir },
      );
      const first = await Promise.race([
        ans.then(() => false),
        new Promise<true>((r) => setTimeout(() => r(true), 80)),
      ]);
      abort.abort();
      await ans;
      return first;
    };
    expect(await waits("git diff --stat")).toBe(false);
    expect(await waits("rm -rf README.md .git")).toBe(true);
    expect(await waits("git push --force origin HEAD:main")).toBe(true);
    expect(store.listItems(reviewer).filter((i) => i.kind === "permission")).toHaveLength(2);
  });

  it("strips bidi/invisible characters from titles, renames, tool calls, and permission options", async () => {
    const env = setup();
    const { hub, store, client } = env;
    const asked = client.next(isPermissionRequest);
    const threadId = mkThread(env, "/trompeur", {
      permissionMode: "supervised",
      title: "Facture \u202Efdp.exe\u202C",
    });
    client.openThreadIds = new Set([threadId]);
    expect(store.getThread(threadId)?.title).toBe("Facture fdp.exe");

    const request = await asked;
    if (request.type !== "item" || request.item.kind !== "permission")
      throw new Error("unreachable");
    expect(request.item.title).toBe("Lire le fichier hs.tixe-lruc README.md");
    expect(request.item.options).toEqual([
      {
        optionId: "moon:thread",
        name: "Autoriser pour ce fil",
        kind: "allow_always",
        scope: "thread",
      },
      { optionId: "allow", name: "Autoriser", kind: "allow_once" },
      { optionId: "reject", name: "resufeR", kind: "reject_once" },
    ]);
    hub.respondToPermission(threadId, request.item.id, "reject");
    await hub.whenIdle(threadId);

    const items = store.listItems(threadId);
    expect(items.find((i) => i.kind === "tool")).toMatchObject({
      title: "Lire le fichier hs.tixe-lruc README.md",
    });
    expect(JSON.stringify(items)).not.toMatch(/[\u200B\u202A-\u202E\u2066-\u2069]/);
    expect(lastTurnSaid(items)).toContain("Réponse reçue : reject.");

    await act(env, { type: "thread.rename", threadId, title: "Facture \u202Efdp.exe\u202C" });
    expect(store.getThread(threadId)?.title).toBe("Facture fdp.exe");
  });

  it("streams a supervised turn, waits for permission, persists timeline, and auto-approves in full mode", async () => {
    const env = setup();
    const { hub, store, client } = env;
    const asked = client.next(isPermissionRequest);
    const threadId = mkThread(env, "Corrige la réponse", { permissionMode: "supervised" });
    client.openThreadIds = new Set([threadId]);
    const request = await asked;
    expect(store.getThread(threadId)?.status).toBe("waiting");
    if (request.type !== "item") throw new Error("unreachable");
    expect(() => hub.send(threadId, "Deux")).toThrow("L'agent travaille encore");
    hub.respondToPermission(threadId, request.item.id, "allow");
    await hub.whenIdle(threadId);

    const items = store.listItems(threadId);
    expect(kinds(items)).toEqual([
      "user",
      "thought",
      "plan",
      "tool",
      "agent",
      "tool",
      "permission",
      "agent",
    ]);
    expect(items[4]).toMatchObject({
      kind: "agent",
      text: "Tu m'as demandé : « Corrige la réponse » (modèle precis). ",
    });
    expect(items[5]).toMatchObject({
      kind: "tool",
      status: "completed",
      content: [{ type: "diff", path: "src/app.ts", newText: "export const answer = 42;" }],
    });
    expect(items[2]).toMatchObject({ entries: [{ status: "completed" }, { status: "completed" }] });
    expect(items[6]).toMatchObject({ outcome: "allow" });
    expect(store.getThread(threadId)).toMatchObject({
      status: "idle",
      title: "Corrige la réponse",
    });
    expect(client.messages.some((m) => m.type === "append")).toBe(true);

    // Full mode auto-approves without creating permission cards, keeps session and per-turn tool IDs.
    const fullId = mkThread(env, "Un");
    await hub.whenIdle(fullId);
    const firstSession = store.getSessionId(fullId);
    expect(firstSession).toBeTruthy();
    expect(kinds(store.listItems(fullId))).not.toContain("permission");
    expect(store.listItems(fullId).find((i) => i.id.endsWith(":edit-1"))).toMatchObject({
      status: "completed",
    });
    hub.send(fullId, "Deux");
    await hub.whenIdle(fullId);
    expect(store.getSessionId(fullId)).toBe(firstSession);
    expect(userTexts(store, fullId)).toHaveLength(2);
    const turns = store
      .listItems(fullId)
      .map((i) => i.kind)
      .join(" ")
      .split("user");
    expect(turns.filter((t) => t.split(" ").filter((k) => k === "tool").length === 2)).toHaveLength(
      2,
    );
  });

  it("answers a waiting permission on switch to full access, and queues refusal follow-up words", async () => {
    const env = setup();
    const { hub, store, client } = env;
    let asked = client.next(isPermissionRequest);
    const t1 = mkThread(env, "Corrige la réponse", { permissionMode: "supervised" });
    client.openThreadIds = new Set([t1]);
    let req = await asked;
    if (req.type !== "item") throw new Error("unreachable");
    const reqId = req.item.id;
    expect(store.getThread(t1)?.status).toBe("waiting");
    await act(env, { type: "thread.setPermissionMode", threadId: t1, permissionMode: "full" });
    await expect
      .poll(() => {
        const item = store.listItems(t1).find((i) => i.id === reqId);
        return item?.kind === "permission" ? item.outcome : undefined;
      })
      .toBe("allow");
    await hub.whenIdle(t1);
    expect(store.getThread(t1)?.status).toBe("idle");
    const lastReq = client.messages.findLast((m) => m.type === "requests");
    expect(lastReq?.type === "requests" && lastReq.requests).toEqual([]);

    // Refusal with follow-up text starts the next turn after the refusal settles.
    asked = client.next(isPermissionRequest);
    const t2 = mkThread(env, "Corrige la réponse", { permissionMode: "supervised" });
    client.openThreadIds = new Set([t2]);
    req = await asked;
    if (req.type !== "item") throw new Error("unreachable");
    expect(() => hub.send(t2, "Pas ce fichier")).toThrow("L'agent travaille encore");
    hub.respondToPermission(t2, req.item.id, "reject", "Pas ce fichier");
    await expect.poll(() => userTexts(store, t2)).toEqual(["Corrige la réponse", "Pas ce fichier"]);
    expect(agentTexts(store, t2).some((t) => t.includes("je ne touche à rien"))).toBe(true);
    await expect.poll(() => openPerms(store, t2)[0]).toBeTruthy();
    hub.respondToPermission(t2, openPerms(store, t2)[0]!.id, "allow");
    await hub.whenIdle(t2);
    expect(store.getThread(t2)).toMatchObject({ status: "idle" });
  });

  it("compares actual access checks on 120 operations without making the comparison an authorization", async () => {
    const env = setup();
    const { hub, store, client } = env;
    const cases = [
      { kind: "read", rawInput: { path: "README.md" } },
      { kind: "edit", rawInput: { path: "README.md" } },
      { kind: "edit", rawInput: { path: "../notes.md" } },
      { kind: "execute", rawInput: { command: "git log" } },
      { kind: "execute", rawInput: { command: "pnpm test" } },
    ];
    const projects = [env.projectId, "test-second"];
    const other = path.join(env.dir, "second");
    mkdirSync(other);
    store.addProject({ id: "test-second", name: "Second", path: other, createdAt: Date.now() });
    let count = 0;
    for (const projectId of projects)
      for (const job of ["normal", "reviewer", "coordinator", "plan"] as const)
        for (const mode of ["supervised", "edits", "full"] as const) {
          const review = job === "reviewer";
          const id = `comparison-${count}`;
          store.addThread({
            id,
            projectId,
            title: "Comparatif",
            createdAt: Date.now(),
            updatedAt: Date.now(),
            status: "idle",
            agentId: review ? "review-model" : "demo",
            permissionMode: mode,
            ...(job === "coordinator" ? { kind: "coordinator" as const } : {}),
            ...(job === "plan" ? { settings: { mode: "plan" } } : {}),
            ...(review ? { role: "reviewer" as const } : {}),
          });
          expect(store.getThread(id)?.role).toBe(review ? "reviewer" : undefined);
          await act(env, {
            type: "thread.compareAccess",
            threadId: id,
            requestId: `compare-${count}`,
          });
          const comparison = client.last("accessComparison").agents[0]!;
          expect(comparison.planning).toBe(job === "plan");
          expect(comparison.actions.map((a) => a.example)).toEqual([
            "read",
            "edit",
            "outside",
            "history",
            "tests",
            "connector",
          ]);
          expect(openPerms(store, id)).toEqual([]);
          expect(comparison.actions.at(-1)?.result[mode]).toBe("unknown");
          for (const [i, sample] of cases.entries()) {
            const answer = askPerm(hub, id, {
              ...sample,
              toolCallId: `run-${count}`,
              title: [
                "Lire README.md",
                "Modifier README.md",
                "Modifier un fichier hors projet",
                "Consulter le journal Git",
                "Exécuter les tests du projet",
              ][i]!,
            });
            const ask = openPerms(store, id)[0];
            expect(comparison.actions[i]!.result[mode]).toBe(ask ? "ask" : "automatic");
            if (ask) hub.respondToPermission(id, ask.id, "reject");
            expect((await answer).outcome).toEqual({
              outcome: "selected",
              optionId: ask ? "reject" : "allow",
            });
            count++;
          }
        }
    expect(count).toBe(120);
  });

  it("rejects a stale access comparison before a newly arrived request can be auto-approved", async () => {
    const env = setup();
    const { hub, store, client } = env;
    const threadId = mkThread(env, "", { permissionMode: "supervised" });
    let n = 0;
    const read = async () => {
      await act(env, { type: "thread.compareAccess", threadId, requestId: "access-" + ++n });
      return client.last("accessComparison");
    };
    const ask = () =>
      askPerm(hub, threadId, {
        toolCallId: "demo",
        kind: "edit",
        title: "Écrire",
        rawInput: { path: "app.ts" },
      });
    const apply = (revision: string) =>
      act(env, { type: "thread.setPermissionMode", threadId, permissionMode: "full", revision });
    const initial = await read();
    const first = ask();
    await expect(apply(initial.revision)).rejects.toThrow(/comparaison/);
    expect(store.getThread(threadId)?.permissionMode).toBe("supervised");
    const entry = openPerms(store, threadId)[0]!;
    const seen = await read();
    hub.respondToPermission(threadId, entry.id, "reject");
    await first;
    const second = ask();
    const next = await read();
    expect(next.agents).toEqual(seen.agents);
    expect(next.revision).not.toEqual(seen.revision);
    await expect(apply(seen.revision)).rejects.toThrow(/comparaison/);
    expect(openPerms(store, threadId)).toHaveLength(1);
    expect(store.getThread(threadId)?.permissionMode).toBe("supervised");
    await apply(next.revision);
    expect((await second).outcome).toEqual({ outcome: "selected", optionId: "allow" });
    expect(store.getThread(threadId)?.permissionMode).toBe("full");
    await expect(apply(next.revision)).rejects.toThrow(/comparaison/);
  });

  it("never converts a thread-only choice into a provider-wide permission and rejects stale answers", async () => {
    const env = setup();
    const { hub, store } = env;
    const threadId = mkThread(env, "", { permissionMode: "supervised" });
    const answer = askPerm(
      hub,
      threadId,
      { toolCallId: "demo", kind: "edit", title: "Écrire", rawInput: { path: "app.ts" } },
      {
        options: [
          { optionId: "all", name: "Toujours", kind: "allow_always" },
          { optionId: "no", name: "Refuser", kind: "reject_once" },
        ],
      },
    );
    const item = openPerms(store, threadId)[0];
    if (item?.kind !== "permission") throw new Error("Missing request");
    expect(item.options.map((o) => o.optionId)).toEqual(["all", "no"]);
    hub.respondToPermission(threadId, item.id, "no");
    expect(() => hub.respondToPermission(threadId, item.id, "all")).toThrow("plus de réponse");
    expect((await answer).outcome).toEqual({ outcome: "selected", optionId: "no" });
  });

  it("handles supervised reads, « Autoriser pour ce fil » grants, option-id collision, and « Éditions auto » mode", async () => {
    const env = setup();
    const { hub, store, client, dir } = env;
    const asked = client.next(isPermissionRequest);
    const t1 = mkThread(env, "/autorisations", { permissionMode: "supervised" });
    client.openThreadIds = new Set([t1]);
    const first = await asked;
    if (first.type !== "item" || first.item.kind !== "permission") throw new Error("unreachable");
    expect(first.item.title).toBe("npm test");
    hub.respondToPermission(t1, first.item.id, "moon:thread");

    for (const [title, checkNoGrant] of [
      ["npm test && rm -rf dist", true],
      ["npm test > out.txt", true],
      ["rm -rf dist", false],
    ] as const) {
      await expect
        .poll(() => openPerms(store, t1).map((i) => i.kind === "permission" && i.title))
        .toEqual([title]);
      const card = openPerms(store, t1)[0]!;
      if (card.kind !== "permission") throw new Error("unreachable");
      if (checkNoGrant) expect(card.options.some((o) => o.optionId === "moon:thread")).toBe(false);
      hub.respondToPermission(t1, card.id, "reject");
    }
    await hub.whenIdle(t1);
    expect(lastTurnSaid(store.listItems(t1))).toContain(
      "Réponses : allow, allow, allow, allow, reject, reject, reject.",
    );
    expect(store.listItems(t1).filter((i) => i.kind === "permission")).toHaveLength(4);

    // Agent's own option spelled "moon:thread" is never treated as a grant.
    const t2 = mkThread(env, "", { permissionMode: "supervised" });
    const opts = [
      { optionId: "allow", name: "Autoriser", kind: "allow_once" },
      { optionId: "moon:thread", name: "Refuser", kind: "reject_once" },
    ];
    const p1 = askPerm(
      hub,
      t2,
      {
        toolCallId: "t1",
        title: "rm -rf build",
        kind: "execute",
        rawInput: { command: "rm -rf build" },
      },
      { options: opts },
    );
    const card = openPerms(store, t2)[0];
    if (card?.kind !== "permission") throw new Error("no card");
    expect(card.options.map((o) => [o.optionId, o.name])).toEqual([
      ["allow", "Autoriser"],
      ["moon:thread", "Refuser"],
    ]);
    hub.respondToPermission(t2, card.id, "moon:thread");
    expect((await p1).outcome).toEqual({ outcome: "selected", optionId: "moon:thread" });
    const again = await Promise.race([
      askPerm(
        hub,
        t2,
        {
          toolCallId: "t2",
          title: "rm -rf src",
          kind: "execute",
          rawInput: { command: "rm -rf src" },
        },
        { options: opts },
      ),
      new Promise<"waits">((r) => setTimeout(() => r("waits"), 50)),
    ]);
    expect(again).toBe("waits");

    // « Éditions auto » approves in-folder edits and asks for outside paths and commands.
    const t3 = mkThread(env, "Bonjour", { permissionMode: "edits" });
    await hub.whenIdle(t3);
    expect(
      await askPerm(
        hub,
        t3,
        {
          toolCallId: "t1",
          title: "Modifier README.md",
          kind: "edit",
          locations: [{ path: path.join(dir, "README.md") }],
        },
        { folder: dir },
      ),
    ).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(store.listItems(t3).filter((i) => i.kind === "permission")).toHaveLength(0);
    for (const tc of [
      {
        toolCallId: "t2",
        title: "Modifier ../dehors.txt",
        kind: "edit",
        rawInput: { file_path: "../dehors.txt" },
      },
      { toolCallId: "t3", title: "npm test", kind: "execute", rawInput: { command: "npm test" } },
    ]) {
      const abort = new AbortController();
      const pending = askPerm(hub, t3, tc, { signal: abort.signal, folder: dir });
      await expect.poll(() => openPerms(store, t3)).toHaveLength(1);
      abort.abort();
      expect(await pending).toEqual({ outcome: { outcome: "cancelled" } });
    }
  });

  it("keeps role mascots across devices until reset", async () => {
    const env = setup();
    await act(env, { type: "roleMascots.set", job: "rev", look: { phase: "star", color: "rose" } });
    expect(env.client.messages.at(-1)).toEqual({
      type: "roleMascots",
      mascots: { rev: { phase: "star", color: "rose" } },
    });
    const other = new TestClient();
    env.hub.connect(other);
    expect(other.last("snapshot").snapshot.roleMascots).toEqual({
      rev: { phase: "star", color: "rose" },
    });
    await act(env, { type: "roleMascots.set", job: "rev", look: null });
    expect(env.client.messages.at(-1)).toEqual({ type: "roleMascots", mascots: {} });
  });

  it("cancels starting turns, open permissions, and force-kills unresponsive agents", async () => {
    const env = setup({ forceStopMs: 200 });
    const { hub, store, client } = env;

    // 1. Cancel while starting leaves clean idle thread usable afterwards.
    const t1 = mkThread(env, "Stop", { permissionMode: "supervised" });
    await hub.cancel(t1);
    await hub.whenIdle(t1);
    expect(store.getThread(t1)).toMatchObject({ status: "idle" });
    expect(store.getThread(t1)?.error).toBeUndefined();
    expect(kinds(store.listItems(t1))).toEqual(["user"]);

    hub.send(t1, "Encore");
    client.openThreadIds = new Set([t1]);
    await client.next(isPermissionRequest);
    await hub.cancel(t1);
    await hub.whenIdle(t1);
    expect(store.listItems(t1).find((i) => i.kind === "permission")).toMatchObject({
      outcome: "cancelled",
    });
    expect(store.getThread(t1)?.status).toBe("idle");

    // 2. Force-kill an agent ignoring cancel, then thread remains usable.
    await hub.deleteThread(t1);
    const t2 = mkThread(env, "/fige");
    await expect
      .poll(() => lastTurnSaid(store.listItems(t2)), { timeout: 10_000 })
      .toContain("Je réfléchis");
    const asked = Date.now();
    await hub.cancel(t2);
    await hub.whenIdle(t2);
    expect(Date.now() - asked).toBeGreaterThanOrEqual(150);
    expect(store.getThread(t2)).toMatchObject({ status: "idle" });
    expect(store.getThread(t2)?.error).toBeUndefined();
    await expect.poll(() => hub.liveAgents).toBe(0);
    hub.send(t2, "/compact");
    await hub.whenIdle(t2);
    expect(lastTurnSaid(store.listItems(t2))).toContain("Contexte compacté.");
  });

  const writeCancelAgent = (dir: string, mode: "crossing" | "slow") => {
    const file = path.join(dir, `${mode}-agent.mjs`);
    const qReq = `{ id: 77, method: "elicitation/create", params: { mode: "form", sessionId: "s1", message: "Quelle file de messages ?", requestedSchema: { type: "object", properties: { question_0: { type: "string", oneOf: [{ const: "Kafka", title: "Kafka" }, { const: "SQS", title: "SQS" }] } } } } }`;
    const pReq = `{ id: 77, method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId: "edit", title: "Modifier src/app.ts", kind: "edit", status: "pending" }, options: [{ optionId: "allow", name: "Autoriser", kind: "allow_once" }, { optionId: "deny", name: "Refuser", kind: "reject_once" }] } }`;
    writeFileSync(
      file,
      `import { createInterface } from "node:readline";
const send = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
let prompt = null, asks = "";
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (${mode === "crossing"} && m.id === 77 && !m.method) {
    const stopped = m.result?.outcome?.outcome === "cancelled" || m.result?.action === "cancel";
    return send({ id: prompt, result: { stopReason: stopped ? "cancelled" : "end_turn" } });
  }
  if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "s1" } });
  else if (m.method === "session/prompt") {
    prompt = m.id; asks = m.params.prompt.at(-1)?.text ?? "";
    if (${mode === "crossing"}) send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Je commence" } } } });
    else send(asks === "question" ? ${qReq} : ${pReq});
  } else if (m.method === "session/cancel") {
    if (${mode === "crossing"}) send(asks === "question" ? ${qReq} : ${pReq});
    else setTimeout(() => send({ id: prompt, result: { stopReason: "cancelled" } }), 250);
  }
});`,
    );
    return file;
  };

  it.each([
    ["permission request", "permission"],
    ["question", "question"],
  ])("handles crossing and slow cancel cleanly for %s", async (_name, kind) => {
    const env = setup({ forceStopMs: 20_000 });
    const { dir, hub, store, client } = env;
    const crossId = hub.addCustomAgent({
      name: "Crossing",
      command: process.execPath,
      args: [writeCancelAgent(dir, "crossing")],
    });
    const t1 = mkThread(env, kind, { agentId: crossId, permissionMode: "supervised" });
    await expect
      .poll(() => lastTurnSaid(store.listItems(t1)), { timeout: 10_000 })
      .toContain("Je commence");
    const askedAt = Date.now();
    await hub.cancel(t1);
    await hub.whenIdle(t1);
    expect(Date.now() - askedAt).toBeLessThan(5_000);
    expect(store.getThread(t1)?.status).toBe("idle");
    expect(
      store
        .listItems(t1)
        .filter(
          (i) =>
            (i.kind === "permission" && i.outcome === null) ||
            (i.kind === "tool" && i.form === "open"),
        ),
    ).toEqual([]);

    // COEUR-16: cancelling a waiting request clears waiting state immediately while agent stops slowly.
    const slowId = hub.addCustomAgent({
      name: "Slow",
      command: process.execPath,
      args: [writeCancelAgent(dir, "slow")],
    });
    const asked = client.next((m) =>
      kind === "question"
        ? m.type === "questions" && m.questions.length > 0
        : m.type === "requests" && m.requests.length > 0,
    );
    const t2 = mkThread(env, kind, { agentId: slowId, permissionMode: "supervised" });
    await asked;
    expect(store.getThread(t2)?.status).toBe("waiting");
    await hub.cancel(t2);
    expect([
      hub.snapshot().requests,
      hub.snapshot().questions,
      store.getThread(t2)?.status,
    ]).toEqual([[], [], "running"]);
    await hub.whenIdle(t2);
    expect(store.getThread(t2)?.status).toBe("idle");
  });

  it("keeps a bot's mission card with its queued message and sends it on queueSendNow", async () => {
    const env = setup();
    const { hub, store, client } = env;
    const asked = client.next(isPermissionRequest);
    const threadId = mkThread(env, "Un", { permissionMode: "supervised" });
    client.openThreadIds = new Set([threadId]);
    await asked;
    hub.queueMessage(threadId, "Relis ma note.", "bot", "nova", "delegated:carte");
    expect(store.getThread(threadId)?.queue).toEqual([
      expect.objectContaining({ from: "bot", fromBot: "nova", mission: "delegated:carte" }),
    ]);
    hub.sendQueuedNow(threadId);
    await expect
      .poll(() => store.listItems(threadId).findLast((i) => i.kind === "user"), { timeout: 10_000 })
      .toMatchObject({
        text: "Relis ma note.",
        from: "bot",
        fromBot: "nova",
        mission: "delegated:carte",
      });
  }, 20_000);

  it("marks errors, handles mid-turn crash with resume, drains queued messages first, and switches models", async () => {
    const env = setup();
    const { hub, store } = env;

    // 1. Agent error.
    const errId = mkThread(env, "boom");
    await hub.whenIdle(errId);
    expect(store.getThread(errId)?.status).toBe("error");
    expect(store.getThread(errId)?.error).toContain("Le démo a planté exprès.");

    // 2. Default model remembered & explicit model switch between turns.
    const defId = mkThread(env, "Un");
    await hub.whenIdle(defId);
    expect(store.getThread(defId)?.model).toBe("precis");
    expect(hub.snapshot().agents.find((a) => a.id === "demo")).toMatchObject({
      defaultModel: "precis",
      models: [{ id: "rapide" }, { id: "precis" }],
    });
    const swId = mkThread(env, "Un", { model: "rapide" });
    await hub.whenIdle(swId);
    await hub.setModel(swId, "precis");
    hub.send(swId, "Deux");
    await hub.whenIdle(swId);
    expect(agentTexts(store, swId).some((t) => t.includes("« Un » (modèle rapide)"))).toBe(true);
    expect(agentTexts(store, swId).some((t) => t.includes("« Deux » (modèle precis)"))).toBe(true);
    expect(store.getThread(swId)?.model).toBe("precis");
    const models = store
      .listItems(swId)
      .filter((i) => i.kind === "agent")
      .map((i) => i.model);
    expect(models[0]).toBe("rapide");
    expect(models.at(-1)).toBe("precis");

    // 3. Mid-turn crash keeps partial work, allows offline model change, and resumes cleanly.
    const crashId = mkThread(env, "/crash", { model: "rapide" });
    await hub.whenIdle(crashId);
    const crashed = store.getThread(crashId)!;
    expect(crashed.status).toBe("error");
    expect(crashed.error?.split("\n")[0]).toBe(AGENT_STOPPED);
    expect(agentStopped(crashed.error)).toBe(true);
    expect(crashed.error).toContain("connection closed");
    expect(agentTexts(store, crashId)).toContain("Je commence le travail…");

    await hub.setModel(crashId, "precis");
    expect(store.getThread(crashId)?.model).toBe("precis");
    await hub.handle(new TestClient(), { type: "thread.resume", threadId: crashId });
    await hub.whenIdle(crashId);
    expect(store.getThread(crashId)).toMatchObject({ status: "idle", model: "precis" });
    expect(store.getThread(crashId)?.error).toBeUndefined();
    expect(userTexts(store, crashId)).toEqual(["/crash", RESUME_TEXT]);
    expect(agentTexts(store, crashId)[0]).toBe("Je commence le travail…");
    expect(agentTexts(store, crashId).length).toBeGreaterThan(1);

    // 4. Resume drains queued message first and refuses while running.
    const qCrash = mkThread(env, "/crash");
    expect(() => hub.resume(qCrash)).toThrow("L'agent travaille encore");
    hub.queueMessage(qCrash, "Ensuite, lance les tests");
    await hub.whenIdle(qCrash);
    expect(store.getThread(qCrash)?.queue).toHaveLength(1);
    hub.resume(qCrash);
    await hub.whenIdle(qCrash);
    expect(userTexts(store, qCrash)).toEqual(["/crash", "Ensuite, lance les tests"]);
    expect(store.getThread(qCrash)?.queue).toBeUndefined();
    expect(store.getThread(qCrash)?.status).toBe("idle");
  });

  it("keeps offline model pick and reads reloaded context usage across session replay", async () => {
    demoModels("load");
    const env = setup();
    const { dir, hub, store } = env;
    const t1 = mkThread(env, "Un", { model: "rapide" });
    const t2 = mkThread(env, "Un");
    await Promise.all([hub.whenIdle(t1), hub.whenIdle(t2)]);
    expect(store.getThread(t2)?.usage?.used).toBe(24_000);
    await hub.close();

    const restarted = restartHub(store, dir);
    await restarted.setModel(t1, "precis");
    restarted.send(t1, "Deux");
    restarted.send(t2, "boom");
    await Promise.all([restarted.whenIdle(t1), restarted.whenIdle(t2)]);
    expect(lastTurnSaid(store.listItems(t1))).toContain("(modèle precis)");
    expect(store.getThread(t1)?.model).toBe("precis");
    expect(store.getThread(t2)?.usage?.used).toBe(99_000);
  });

  it("refuses unknown model, mid-turn model switch, and discovers models (normal, empty, failing/retry, legacy)", async () => {
    const env = setup();
    const { hub, store, client, projectId } = env;
    expect(agentOf(hub)?.models).toBeUndefined();
    await hub.discover("demo", projectId);
    expect(agentOf(hub)?.models).toHaveLength(2);

    const asked = client.next(isPermissionRequest);
    const t1 = mkThread(env, "Un", { permissionMode: "supervised" });
    client.openThreadIds = new Set([t1]);
    await asked;
    await expect(hub.setModel(t1, "rapide")).rejects.toThrow("fin de la réponse");
    await hub.cancel(t1);
    await hub.whenIdle(t1);
    await expect(hub.setModel(t1, "inexistant")).rejects.toThrow("Modèle inconnu");
    expect(store.getThread(t1)?.model).toBe("precis");

    // Empty model catalog ("none") fills settings: [].
    demoModels("none");
    const eNone = setup();
    eNone.store.setAgentModels("demo", { models: [], current: "" });
    expect(agentOf(eNone.hub)).not.toHaveProperty("settings");
    await eNone.hub.discover("demo", eNone.projectId);
    expect(agentOf(eNone.hub)).toMatchObject({ models: [], settings: [] });

    // Failing discover reports modelsError until retry succeeds.
    demoModels("fail");
    const eFail = setup();
    await eFail.hub.discover("demo", eFail.projectId);
    expect(agentOf(eFail.hub)?.modelsError).toContain("Connecte-toi d'abord.");
    delete process.env.MOONAGENTIC_DEMO_MODELS;
    await eFail.hub.discover("demo", eFail.projectId);
    expect(agentOf(eFail.hub)?.modelsError).toBeUndefined();
    expect(agentOf(eFail.hub)?.models).toHaveLength(2);

    // Legacy set_model / set_mode agents.
    demoModels("legacy");
    const eLeg = setup();
    const legId = mkThread(eLeg, "Un", { settings: { [LEGACY_MODE]: "plan" } });
    await eLeg.hub.whenIdle(legId);
    expect(eLeg.store.getThread(legId)).toMatchObject({
      model: "precis",
      settings: { [LEGACY_MODE]: "plan" },
    });
    expect(agentTexts(eLeg.store, legId).join()).toContain("Mode plan (modèle precis");
  });

  it("runs a thread in the mode and effort it was given, and follows its context use", async () => {
    const env = setup();
    const { hub, store, projectId } = env;
    await hub.discover("demo", projectId);
    const settings = () => agentOf(hub)?.settings;
    expect(settings()).toMatchObject([
      { id: "mode", kind: "mode", current: "agent", choices: [{ id: "agent" }, { id: "plan" }] },
      { id: "effort", kind: "effort", current: "moyen" },
    ]);
    expect(agentOf(hub)?.modelSettings?.rapide?.[1]?.choices.map((c) => c.id)).toEqual([
      "bas",
      "moyen",
      "haut",
    ]);
    expect(agentOf(hub)?.modelSettings?.precis?.[1]?.choices.map((c) => c.id)).toEqual([
      "bas",
      "moyen",
      "haut",
      "max",
    ]);

    const threadId = mkThread(env, "Un", { settings: { mode: "plan", effort: "haut" } });
    await hub.whenIdle(threadId);
    expect(agentTexts(store, threadId).at(-1)).toContain("Mode plan (modèle precis, effort haut)");
    expect(store.listItems(threadId).some((i) => i.kind === "tool")).toBe(false);
    expect(store.getThread(threadId)).toMatchObject({
      settings: { mode: "plan", effort: "haut" },
      usage: { used: 24_000, size: 200_000 },
      canCompact: true,
    });
    expect(settings()?.map((s) => s.current)).toEqual(["agent", "moyen"]);
    expect(settings()?.[1]?.choices.map((c) => c.id)).toEqual(["bas", "moyen", "haut", "max"]);

    await hub.setModel(threadId, "rapide");
    expect(settings()?.[1]?.choices).toHaveLength(3);
    expect(agentOf(hub)?.modelSettings?.precis?.[1]?.choices).toHaveLength(4);
    await hub.setModel(threadId, "precis");
    await hub.setSetting(threadId, "mode", "agent");
    await expect(hub.setSetting(threadId, "mode", "yolo")).rejects.toThrow("Réglage inconnu");
    hub.send(threadId, "Deux");
    await hub.whenIdle(threadId);
    expect(agentTexts(store, threadId).at(-1)).toContain("C'est fait");
    expect(store.getThread(threadId)?.usage?.used).toBe(48_000);

    hub.send(threadId, "/compact");
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)?.usage?.used).toBe(3_000);

    store.addThread(
      idleThread("idle-precis", projectId, { title: "Idle précis", model: "precis" }),
    );
    await hub.setSetting("idle-precis", "effort", "max");
    expect(store.getThread("idle-precis")?.settings?.effort).toBe("max");
    await hub.setModel("idle-precis", "rapide");
    await expect(hub.setSetting("idle-precis", "effort", "max")).rejects.toThrow("Réglage inconnu");
  });

  it("hands a thread to another agent between turns, with truncated history only on the first turn", async () => {
    const env = setup();
    const { hub, store, client } = env;
    const asked = client.next(isPermissionRequest);
    const threadId = mkThread(env, "Un", {
      permissionMode: "supervised",
      settings: { mode: "agent" },
    });
    client.openThreadIds = new Set([threadId]);
    await asked;
    await expect(hub.switchAgent(threadId, "demo-2")).rejects.toThrow("fin de la réponse");
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);
    const firstSession = store.getSessionId(threadId);
    await expect(hub.switchAgent(threadId, "inconnu")).rejects.toThrow("Agent inconnu");

    await hub.switchAgent(threadId, "demo-2");
    expect(store.getThread(threadId)).toMatchObject({ agentId: "demo-2" });
    expect(store.getThread(threadId)).not.toHaveProperty("settings");
    expect(store.listItems(threadId).at(-1)).toMatchObject({
      kind: "handoff",
      from: "demo",
      to: "demo-2",
    });
    await hub.switchAgent(threadId, "demo");
    expect(store.listItems(threadId).some((i) => i.kind === "handoff")).toBe(false);
    await hub.switchAgent(threadId, "demo-2");
    expect(store.listItems(threadId).filter((i) => i.kind === "handoff")).toHaveLength(1);

    hub.setPermissionMode(threadId, "full");
    hub.send(threadId, "Deux");
    await hub.whenIdle(threadId);
    expect(store.getSessionId(threadId)).not.toBe(firstSession);
    expect(lastTurnSaid(store.listItems(threadId))).toContain(
      "« Deux » (modèle precis). J'ai reçu l'historique, qui commence par « Un ».",
    );
    hub.send(threadId, "Trois");
    await hub.whenIdle(threadId);
    expect(agentTexts(store, threadId).at(-1)).not.toContain("historique");

    // Truncates long history keeping newest entries.
    const items: Item[] = Array.from({ length: 60 }, (_, n) => ({
      id: `agent:${n}`,
      kind: "agent",
      text: `${n} ${"x".repeat(3_000)}`,
      at: n,
    }));
    const history = historyBefore(
      [...items, { id: "user:now", kind: "user", text: "?", at: 60 }],
      "user:now",
      (x) => x,
    )!;
    expect(history).toContain("(Le début de la conversation est coupé.)");
    expect(history).toContain("Agent : 59 ");
    expect(history).not.toContain("Agent : 0 ");
    expect(history.length).toBeLessThan(45_000);
    expect(historyBefore(items.slice(0, 1), "agent:0", (x) => x)).toBeUndefined();
  });

  it("resumes parked per-agent sessions on round-trip switches with delta-only context and clears them on archive", async () => {
    const env = setup();
    const { hub, store, dir } = env;
    const logFile = path.join(dir, "resumable-prompts.jsonl");
    const makeResumable = (label: string, fixedSessionId: string) => {
      const script = path.join(dir, `resumable-${label}.mjs`);
      writeFileSync(
        script,
        `import { appendFileSync } from "node:fs";
import readline from "node:readline";
let sid = ""; let loaded = false;
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: ${JSON.stringify(label)}, version: "1.0.0" } } });
  else if (method === "session/new") { sid = ${JSON.stringify(fixedSessionId)}; loaded = false; send({ id, result: { sessionId: sid } }); }
  else if (method === "session/load") { sid = params.sessionId; loaded = true; send({ id, result: {} }); }
  else if (method === "session/prompt") {
    const blocks = params.prompt.map((b) => (b.type === "text" ? b.text : b.type));
    appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ agent: ${JSON.stringify(label)}, sid, loaded, blocks }) + "\\n");
    send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Fait par " + ${JSON.stringify(label)} } } } });
    send({ id, result: { stopReason: "end_turn" } });
  }
});`,
      );
      return hub.addCustomAgent({ name: label, command: process.execPath, args: [script] });
    };
    const agentA = makeResumable("AgentA", "sess-a-1");
    const agentB = makeResumable("AgentB", "sess-b-1");
    const readPayloads = () =>
      readFileSync(logFile, "utf8")
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as { agent: string; sid: string; loaded: boolean; blocks: string[] },
        );

    // Turn 1 on Agent A (fresh session).
    const tid = mkThread(env, "Brief initial unique", { agentId: agentA, permissionMode: "full" });
    await hub.whenIdle(tid);
    const [t1] = readPayloads();
    expect(t1).toMatchObject({ agent: "AgentA", sid: "sess-a-1", loaded: false });
    expect(store.getAgentSession(tid, agentA)?.sessionId).toBe("sess-a-1");
    expect(store.getAgentSession(tid, agentA)?.lastSeenItemId).toBeTruthy();

    // Switch A -> B: Turn 2 on Agent B starts fresh and gets full history including Turn 1.
    await hub.switchAgent(tid, agentB);
    expect(store.getSessionId(tid)).toBeNull();
    hub.send(tid, "/review Ajoute les tests unitaires");
    await hub.whenIdle(tid);
    const t2 = readPayloads().at(-1)!;
    expect(t2).toMatchObject({ agent: "AgentB", sid: "sess-b-1", loaded: false });
    expect(t2.blocks[0]).toContain("Brief initial unique");

    // Switch BACK B -> A: A's parked session is restored and resumed via session/load with ONLY the delta!
    await hub.switchAgent(tid, agentA);
    expect(store.getSessionId(tid)).toBe("sess-a-1");
    hub.send(tid, "Vérifie le travail de B");
    await hub.whenIdle(tid);
    const t3 = readPayloads().at(-1)!;
    expect(t3).toMatchObject({ agent: "AgentA", sid: "sess-a-1", loaded: true });
    expect(t3.blocks).toHaveLength(2);
    expect(t3.blocks[0]).toContain("Tu reprends ta session précédente");
    expect(t3.blocks[0]).toContain("Utilisateur : /\u2060review Ajoute les tests unitaires");
    expect(t3.blocks[0]).toContain("Agent : Fait par AgentB");
    expect(t3.blocks[0]).not.toContain("Brief initial unique");
    expect(t3.blocks[1]).toBe("Vérifie le travail de B");

    // Stop A's live process without switching agents: resuming A next turn sends ZERO delta.
    await (hub as unknown as { pool: { stop(id: string): Promise<void> } }).pool.stop(tid);
    hub.send(tid, "Suite directe sur A");
    await hub.whenIdle(tid);
    const t4 = readPayloads().at(-1)!;
    expect(t4).toMatchObject({ agent: "AgentA", sid: "sess-a-1", loaded: true });
    expect(t4.blocks).toEqual(["Suite directe sur A"]);

    // Switch BACK A -> B: B also resumes its parked session and gets ONLY Turns 3 & 4 as delta!
    await hub.switchAgent(tid, agentB);
    expect(store.getSessionId(tid)).toBe("sess-b-1");
    hub.send(tid, "Dernière passe sur B");
    await hub.whenIdle(tid);
    const t5 = readPayloads().at(-1)!;
    expect(t5).toMatchObject({ agent: "AgentB", sid: "sess-b-1", loaded: true });
    expect(t5.blocks).toHaveLength(2);
    expect(t5.blocks[0]).toContain("Vérifie le travail de B");
    expect(t5.blocks[0]).toContain("Suite directe sur A");
    expect(t5.blocks[0]).toContain("Agent : Fait par AgentA");
    expect(t5.blocks[0]).not.toContain("Brief initial unique");
    expect(t5.blocks[0]).not.toContain("Ajoute les tests unitaires");

    // Both parked sessions are tracked for lock isolation, and archiving clears all of them.
    expect(store.getAllSessionIds(tid).sort()).toEqual(["sess-a-1", "sess-b-1"]);
    await hub.setArchived(tid, true);
    expect(store.getAllSessionIds(tid)).toEqual([]);
  }, 30_000);

  it("recovers context when a session fails on turn 1 before prompt completion, fails on resumed turn while staying alive, or loses its watermark item", async () => {
    const env = setup();
    const { hub, store, dir } = env;
    const logFile = path.join(dir, "resumable-fail-prompts.jsonl");
    const makeAgent = (label: string, fixedSessionId: string) => {
      const script = path.join(dir, `resumable-fail-${label}.mjs`);
      writeFileSync(
        script,
        `import { appendFileSync } from "node:fs";
import readline from "node:readline";
let sid = ""; let loaded = false;
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: ${JSON.stringify(label)}, version: "1.0.0" } } });
  else if (method === "session/new") { sid = ${JSON.stringify(fixedSessionId)}; loaded = false; send({ id, result: { sessionId: sid } }); }
  else if (method === "session/load") { sid = params.sessionId; loaded = true; send({ id, result: {} }); }
  else if (method === "session/prompt") {
    const blocks = params.prompt.map((b) => (b.type === "text" ? b.text : b.type));
    appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ agent: ${JSON.stringify(label)}, sid, loaded, blocks }) + "\\n");
    if (blocks.at(-1)?.includes("FAIL_RPC")) {
      send({ id, error: { code: -32000, message: "Rate limit exceeded" } });
      return;
    }
    send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK:" + ${JSON.stringify(label)} } } } });
    send({ id, result: { stopReason: "end_turn" } });
  }
});`,
      );
      return hub.addCustomAgent({ name: label, command: process.execPath, args: [script] });
    };
    const agentA = makeAgent("AgentA", "sess-fail-a");
    const agentB = makeAgent("AgentB", "sess-fail-b");
    const readPayloads = () =>
      readFileSync(logFile, "utf8")
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as { agent: string; sid: string; loaded: boolean; blocks: string[] },
        );

    // 1. Bug #1: Turn 1 on A fails with RPC error -> lastSeenItemId stays null -> A -> B -> B works -> B -> A.
    // Even though A resumes sess-fail-a (loaded: true), it must get full history (Turn 1 + B's Turn 2).
    const tid1 = mkThread(env, "Brief initial FAIL_RPC", {
      agentId: agentA,
      permissionMode: "full",
    });
    await hub.whenIdle(tid1);
    expect(store.getThread(tid1)?.status).toBe("error");
    expect(store.getAgentSession(tid1, agentA)).toEqual({
      sessionId: "sess-fail-a",
      lastSeenItemId: null,
    });
    await hub.switchAgent(tid1, agentB);
    hub.send(tid1, "Tour 2 fait par B");
    await hub.whenIdle(tid1);
    await hub.switchAgent(tid1, agentA);
    hub.send(tid1, "Tour 3 retour sur A");
    await hub.whenIdle(tid1);
    const backAfterFail = readPayloads().at(-1)!;
    expect(backAfterFail).toMatchObject({ agent: "AgentA", sid: "sess-fail-a", loaded: true });
    expect(backAfterFail.blocks).toHaveLength(2);
    expect(backAfterFail.blocks[0]).toContain("Brief initial FAIL_RPC");
    expect(backAfterFail.blocks[0]).toContain("Tour 2 fait par B");
    expect(backAfterFail.blocks[0]).toContain("Agent : OK:AgentB");

    // 2. Bug #2: A completes Turn 3 -> switch A -> B -> B completes Turn 4 -> switch B -> A.
    // Turn 5 on A resumes sess-fail-a into the live pool, then fails with a non-closing RPC error.
    // Turn 6 on A (`continuing === true`) MUST still deliver B's Turn 4 delta!
    await hub.switchAgent(tid1, agentB);
    hub.send(tid1, "Travail critique de B");
    await hub.whenIdle(tid1);
    await hub.switchAgent(tid1, agentA);
    hub.send(tid1, "FAIL_RPC sur retour A");
    await hub.whenIdle(tid1);
    expect(store.getThread(tid1)?.status).toBe("error");
    // Session stays alive in pool (`continuing === true`) on Turn 6:
    hub.send(tid1, "Relance sur A vivant");
    await hub.whenIdle(tid1);
    const retryLive = readPayloads().at(-1)!;
    expect(retryLive).toMatchObject({ agent: "AgentA", sid: "sess-fail-a", loaded: true });
    expect(retryLive.blocks).toHaveLength(2);
    expect(retryLive.blocks[0]).toContain("Tu reprends ta session précédente");
    expect(retryLive.blocks[0]).toContain("Travail critique de B");
    expect(retryLive.blocks[0]).toContain("FAIL_RPC sur retour A");
    expect(retryLive.blocks[1]).toBe("Relance sur A vivant");

    // 3. Bug #1b: If the stored watermark item id is missing from the timeline, fall back to historyBefore.
    store.markAgentSessionSeen(tid1, agentA, "deleted-item-id");
    hub.send(tid1, "Tour après repère absent");
    await hub.whenIdle(tid1);
    const fallback = readPayloads().at(-1)!;
    expect(fallback.blocks).toHaveLength(2);
    expect(fallback.blocks[0]).toContain("Brief initial FAIL_RPC");
    expect(fallback.blocks[0]).toContain("Relance sur A vivant");
  }, 30_000);

  it("stops hanging discovery and starting turns when hub closes", async () => {
    demoModels("hang");
    const e1 = setup();
    const discovery = e1.hub.discover("demo", e1.projectId);
    await e1.hub.close();
    await discovery;
    expect(agentOf(e1.hub)).not.toHaveProperty("models");

    const e2 = setup();
    const tid = mkThread(e2, "Bonjour", { permissionMode: "supervised" });
    await e2.hub.close();
    expect(e2.store.getThread(tid)).toMatchObject({ status: "idle" });
    expect(e2.store.getThread(tid)?.error).toBeUndefined();
  });

  it("manages favorites, favorite order, Hermes mascots, MCP servers, project creation/clone, and modelOption", async () => {
    const env = setup();
    const { hub, store, client, dir, projectId } = env;

    // Favorites & ordering.
    hub.toggleFavorite("demo", "precis", true);
    hub.toggleFavorite("demo", "rapide", true);
    hub.toggleFavorite("demo", "precis", false);
    expect(hub.snapshot().favorites).toEqual({ demo: ["rapide"] });
    expect(client.messages.at(-1)).toEqual({
      type: "favorites",
      favorites: { demo: ["rapide"] },
      order: [{ agentId: "demo", model: "rapide" }],
    });
    expect(() => hub.toggleFavorite("__proto__", "x", true)).toThrow("Agent inconnu");

    hub.toggleFavorite("hermes", "h4", true);
    hub.toggleFavorite("demo", "precis", true);
    expect(hub.snapshot().favoriteOrder).toEqual([
      { agentId: "demo", model: "rapide" },
      { agentId: "hermes", model: "h4" },
      { agentId: "demo", model: "precis" },
    ]);
    hub.reorderFavorites([
      { agentId: "demo", model: "precis" },
      { agentId: "demo", model: "inconnu" },
    ]);
    const order = [
      { agentId: "demo", model: "precis" },
      { agentId: "demo", model: "rapide" },
      { agentId: "hermes", model: "h4" },
    ];
    expect(hub.snapshot().favoriteOrder).toEqual(order);
    expect(client.messages.at(-1)).toMatchObject({ type: "favorites", order });
    hub.toggleFavorite("demo", "precis", false);
    hub.toggleFavorite("demo", "precis", true);
    expect(hub.snapshot().favoriteOrder?.at(-1)).toEqual({ agentId: "demo", model: "precis" });

    // Project manual ordering: deduplicates, ignores unknown IDs, preserves unlisted saved order,
    // plays nicely with pinning, and cleans up on project removal.
    const d1 = cleanup.dir("moon-ord-1-");
    const d2 = cleanup.dir("moon-ord-2-");
    const d3 = cleanup.dir("moon-ord-3-");
    const p1 = hub.createProject("Un", d1);
    const p2 = hub.createProject("Deux", d2);
    const p3 = hub.createProject("Trois", d3);
    expect(hub.snapshot().projectOrder).toEqual([]);
    await act(env, { type: "project.reorder", order: ["fantome", p3, p1, p3, p2] });
    expect(hub.snapshot().projectOrder).toEqual([p3, p1, p2]);
    expect(client.messages.at(-1)).toEqual({ type: "projectOrder", order: [p3, p1, p2] });
    // Archiving p2 and reordering active [p1, p3] keeps p2's saved place at the end.
    await act(env, { type: "project.setArchived", projectId: p2, archived: true });
    await act(env, { type: "project.reorder", order: [p1, p3] });
    expect(hub.snapshot().projectOrder).toEqual([p1, p3, p2]);
    // Pinning p3 moves it to the top of the manual order.
    await act(env, { type: "project.setPinned", projectId: p3, pinned: true });
    expect(hub.snapshot().projectOrder).toEqual([p3, p1, p2]);
    // Removing p1 drops it from saved order.
    await act(env, { type: "project.remove", requestId: "rm-p1", projectId: p1 });
    expect(hub.snapshot().projectOrder).toEqual([p3, p2]);
    // Empty order resets to default.
    await act(env, { type: "project.reorder", order: [] });
    expect(hub.snapshot().projectOrder).toEqual([]);

    // Hermes mascots.
    const mascotOf = (id: string) => agentOf(hub, id)?.mascot;
    expect(mascotOf("hermes")).toEqual({ shape: "crescent", color: "ice" });
    expect(mascotOf("demo")).toBeUndefined();
    expect(() => hub.setMascot("demo", { shape: "full", color: "pink" })).toThrow("Hermes");
    const bot = hub.addCustomAgent({
      name: "Nova",
      command: "C:\\Tools\\hermes.exe",
      args: ["-p", "nova", "acp"],
    });
    expect(agentOf(hub, bot)?.mascotAllowed).toBe(true);
    expect(mascotOf(bot)).toBeUndefined();
    hub.setMascot(bot, { shape: "full", color: "pink" });
    expect(mascotOf(bot)).toEqual({ shape: "full", color: "pink" });
    const sent = client.messages.at(-1);
    expect(sent?.type === "agents" && sent.agents.find((a) => a.id === bot)?.mascot).toEqual({
      shape: "full",
      color: "pink",
    });
    hub.setMascot("hermes", null);
    expect(mascotOf("hermes")).toBeUndefined();
    expect(() => hub.setMascot("__proto__", null)).toThrow("Agent inconnu");

    // MCP servers: hands enabled stdio servers to agents, hides secrets, guards duplicates/unknowns.
    await hub.addMcpServer({
      name: "fichiers",
      transport: {
        type: "stdio",
        command: "npx",
        args: ["-y", "mcp fichiers", "ARGUMENT-LOCAL-MCP"],
        env: [{ name: "TOKEN", value: "s3cret" }],
      },
    });
    await hub.addMcpServer({
      name: "web",
      transport: {
        type: "http",
        url: "https://mcp.example.com",
        headers: [{ name: "Authorization", value: "Bearer s3cret" }],
      },
    });
    const off = await hub.addMcpServer({
      name: "coupé",
      transport: { type: "stdio", command: "off", args: [], env: [] },
    });
    await act(env, { type: "mcp.setEnabled", id: off, enabled: false });
    await expect(
      hub.addMcpServer({
        name: "Web",
        transport: { type: "stdio", command: "x", args: [], env: [] },
      }),
    ).rejects.toThrow("déjà");
    const tid = mkThread(env, "Un");
    await hub.whenIdle(tid);
    expect(agentTexts(store, tid)[0]).toContain("Serveurs MCP reçus : fichiers.");
    expect(hub.snapshot().mcpServers).toMatchObject([
      { name: "fichiers", enabled: true, target: "••••", secretNames: ["TOKEN"] },
      { name: "web", transport: "http", target: "••••", secretNames: ["Authorization"] },
      { name: "coupé", enabled: false },
    ]);
    expect(JSON.stringify([hub.snapshot(), client.messages])).not.toContain("s3cret");
    expect(JSON.stringify([hub.snapshot(), client.messages])).not.toContain("ARGUMENT-LOCAL-MCP");
    expect(JSON.stringify([hub.snapshot(), client.messages])).not.toContain("mcp.example.com");
    await act(env, { type: "mcp.remove", id: off });
    expect(hub.snapshot().mcpServers.map((m) => m.name)).toEqual(["fichiers", "web"]);
    const count = client.messages.length;
    await act(env, { type: "mcp.remove", id: off });
    await act(env, { type: "mcp.setEnabled", id: "inconnu", enabled: false });
    expect(client.messages.length).toBe(count);

    // Project validation & clone dedupe.
    expect(() => hub.createProject("x", path.join(dir, "missing"))).toThrow("n'existe pas");
    expect(hub.createProject("b", path.join(dir, "."))).toBe(projectId);
    git(dir, "init", "-q");
    git(dir, "remote", "add", "origin", "https://github.com/Moon/App.git");
    await act(env, {
      type: "project.clone",
      requestId: "r1",
      repo: "moon/app",
      parent: path.join(dir, "elsewhere"),
    });
    expect(client.messages.at(-1)).toEqual({ type: "created", requestId: "r1", id: projectId });
    expect(existsSync(path.join(dir, "elsewhere"))).toBe(false);

    // modelOption flattens grouped choices.
    expect(
      modelOption([
        {
          id: "model",
          name: "Model",
          type: "select",
          currentValue: "b",
          options: [
            { group: "g1", name: "G1", options: [{ value: "a", name: "A" }] },
            { group: "g2", name: "G2", options: [{ value: "b", name: "B", description: "Bee" }] },
          ],
        },
      ]),
    ).toEqual({
      configId: "model",
      current: "b",
      choices: [
        { id: "a", name: "A" },
        { id: "b", name: "B", description: "Bee" },
      ],
    });
  });
});

describe("Hub: turn cap, restart recovery, between-turn events, and review groups", () => {
  const said = (store: Store, id: string) => lastTurnSaid(store.listItems(id));

  it("enforces server maxTurns for auto turns while letting user turns and waiting turns pass", async () => {
    const env = setup({ forceStopMs: 200 });
    const { hub, store } = env;
    await act(env, { type: "server.setMaxTurns", maxTurns: 1 });
    expect(hub.coordinatorSettings().maxTurns).toBe(1);

    const frozen = mkThread(env, "/fige");
    await expect.poll(() => said(store, frozen), { timeout: 10_000 }).toContain("Je réfléchis");
    const first = mkThread(env, "/compact", { auto: true });
    const second = mkThread(env, "/compact", { auto: true });
    expect(store.getThread(first)).toMatchObject({ status: "running", inLine: true });
    expect(store.getThread(second)).toMatchObject({ status: "running", inLine: true });
    expect(hub.liveAgents).toBe(1);

    const mine = mkThread(env, "/compact");
    await hub.whenIdle(mine);
    expect(said(store, mine)).toContain("Contexte compacté.");
    expect(store.getThread(first)?.inLine).toBe(true);

    await hub.cancel(second);
    await hub.whenIdle(second);
    expect(store.getThread(second)).toMatchObject({ status: "idle" });
    expect([store.getThread(second)?.inLine, said(store, second)]).toEqual([undefined, ""]);

    await hub.cancel(frozen);
    await hub.whenIdle(frozen);
    await hub.whenIdle(first);
    expect(store.getThread(first)?.inLine).toBeUndefined();
    expect(said(store, first)).toContain("Contexte compacté.");

    // Raising the cap starts queued turns; a waiting turn takes no slot so the next starts too.
    const frozen2 = mkThread(env, "/fige");
    await expect.poll(() => said(store, frozen2), { timeout: 10_000 }).toContain("Je réfléchis");
    const waits = mkThread(env, "Modifie", { permissionMode: "supervised", auto: true });
    const then = mkThread(env, "/compact", { auto: true });
    expect(store.getThread(waits)?.inLine).toBe(true);
    await act(env, { type: "server.setMaxTurns", maxTurns: 2 });
    await expect.poll(() => store.getThread(waits)?.status, { timeout: 10_000 }).toBe("waiting");
    await hub.whenIdle(then);
    expect(said(store, then)).toContain("Contexte compacté.");
    await hub.cancel(waits);
    await hub.cancel(frozen2);
  });

  it("drains coordinator-held threads after restart and settles open state in recoverAfterRestart", async () => {
    const dir = cleanup.dir("moonagentic-restart-");
    mkdirSync(path.join(dir, ".home"));
    const store = new Store(":memory:");
    cleanup.first(() => store.close());
    store.addProject({ id: "p", name: "p", path: dir, createdAt: 1 });
    store.addThread(idleThread("t", "p", { status: "waiting", permissionMode: "supervised" }));
    store.putItem("t", {
      id: "perm",
      kind: "permission",
      title: "Edit",
      options: [],
      outcome: null,
      at: 1,
    });
    const q = (id: string, form: "open" | "answered") => ({
      id,
      kind: "tool" as const,
      title: "Question",
      toolKind: "other",
      status: form === "open" ? ("pending" as const) : ("completed" as const),
      content: [],
      questions: [{ question: "Laquelle ?", options: ["A", "B"] }],
      form,
      at: 2,
    });
    store.putItem("t", q("asked", "open"));
    store.putItem("t", { ...q("answered", "answered"), answers: ["A"] });
    store.addThread(idleThread("quiet", "p", { status: "running", quietSince: 5, pinned: true }));
    store.addThread(idleThread("in-line", "p", { status: "running", inLine: true }));
    store.addThread(idleThread("only-quiet", "p", { status: "running", quietSince: 5 }));
    store.recoverAfterRestart();

    expect(store.getThread("t")).toMatchObject({
      status: "error",
      error: `${AGENT_STOPPED}\nLe serveur s'est arrêté pendant ce tour.`,
    });
    expect(store.getItem("t", "perm")).toMatchObject({ outcome: "cancelled" });
    expect(store.getItem("t", "asked")).toMatchObject({ form: "cancelled", status: "failed" });
    expect(store.getItem("t", "answered")).toMatchObject({ form: "answered", answers: ["A"] });
    expect(store.getThread("quiet")).toMatchObject({ status: "error", pinned: true });
    expect([
      store.getThread("quiet")?.quietSince,
      store.getThread("only-quiet")?.quietSince,
      store.getThread("in-line")?.inLine,
    ]).toEqual([undefined, undefined, undefined]);

    store.addThread(idleThread("coord", "p", { kind: "coordinator" }));
    store.addThread(idleThread("waits", "p", { openedBy: "coord", held: "/compact" }));
    const hub = restartHub(store, dir);
    await expect.poll(() => store.getThread("waits")?.held, { timeout: 10_000 }).toBeUndefined();
    await hub.whenIdle("waits");
    const items = store.listItems("waits");
    expect(items.find((i) => i.kind === "user")).toMatchObject({
      text: "/compact",
      from: "coordinator",
    });
    expect(lastTurnSaid(items)).not.toBe("");
  });

  it("tells a thread after a restart what its helper did, or that it was cut short", async () => {
    const dir = cleanup.dir("moonagentic-helper-restart-");
    mkdirSync(path.join(dir, ".home"));
    const store = new Store(":memory:");
    cleanup.first(() => store.close());
    store.addProject({ id: "p", name: "p", path: dir, createdAt: 1 });
    const helper = { role: "helper" as const, byTeam: true };
    // Its turn ended, the stop came before its report went.
    store.addThread(idleThread("done", "p", { helper: "h1" }));
    store.addThread(idleThread("h1", "p", { ...helper, parentId: "done", worksIn: "done" }));
    store.putItem("h1", { id: "u", kind: "user", text: "Teste", at: 1 });
    store.putItem("h1", { id: "a", kind: "agent", text: "Tests verts.", at: 2 });
    // Cut short in the middle of its turn.
    store.addThread(idleThread("cut", "p", { helper: "h2" }));
    store.addThread(
      idleThread("h2", "p", { ...helper, parentId: "cut", worksIn: "cut", status: "running" }),
    );
    // Its helper is gone: nothing to wait for.
    store.addThread(idleThread("gone", "p", { helper: "nobody" }));
    const hub = restartHub(store, dir);
    const said = (id: string) =>
      store
        .listItems(id)
        .flatMap((i) => (i.kind === "user" && i.from === "threads" ? [i.text] : []))[0];
    await expect.poll(() => said("done"), { timeout: 10_000 }).toContain("Tests verts.");
    await expect.poll(() => said("cut"), { timeout: 10_000 }).toContain("erreur");
    for (const id of ["done", "cut", "gone"]) expect(store.getThread(id)?.helper).toBeUndefined();
    expect([store.getThread("h1")?.archived, store.getThread("h2")?.archived]).toEqual([
      true,
      true,
    ]);
    expect(said("gone")).toBeUndefined();
    for (const id of ["done", "cut"]) await hub.cancel(id);
  });

  it("handles between-turn permissions/forms, post-turn tool updates, and whole-review delete/archive", async () => {
    const env = setup();
    const { hub, store } = env;
    const tid = mkThread(env, "Bonjour");
    await hub.whenIdle(tid);

    // 1. Between-turn permission and form request keep thread status idle.
    hub.setPermissionMode(tid, "supervised");
    const asked = askPerm(hub, tid, {
      toolCallId: "late-1",
      title: "rm -rf dist",
      kind: "execute",
    });
    const req = openPerms(store, tid).at(-1)!;
    expect(hub.snapshot().requests.map((r) => r.itemId)).toContain(req.id);
    expect(store.getThread(tid)?.status).toBe("idle");
    hub.respondToPermission(tid, req.id, "allow");
    expect(await asked).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(store.getThread(tid)?.status).toBe("idle");

    const question = (
      hub as unknown as {
        requestForm(id: string, r: unknown, s: AbortSignal): Promise<{ action: string }>;
      }
    ).requestForm(
      tid,
      {
        mode: "form",
        sessionId: "s",
        message: "Quelle file de messages ?",
        requestedSchema: {
          type: "object",
          properties: {
            question_0: {
              type: "string",
              oneOf: [
                { const: "Kafka", title: "Kafka" },
                { const: "SQS", title: "SQS" },
              ],
            },
          },
        },
      },
      new AbortController().signal,
    );
    const form = store.listItems(tid).findLast((i) => i.kind === "tool" && i.form === "open")!;
    expect(store.getThread(tid)?.status).toBe("idle");
    hub.respondToQuestion(tid, form.id, [{ picks: ["Kafka"] }]);
    expect(await question).toMatchObject({ action: "accept" });
    expect(store.getThread(tid)?.status).toBe("idle");

    // 2. Post-turn tool_call_update targets latest turn's tool card, never an earlier turn's.
    hub.setPermissionMode(tid, "full");
    const cards = () =>
      store.listItems(tid).flatMap((i) => (i.kind === "tool" ? [[i.id, i.status]] : []));
    const first = cards().find(([id]) => String(id).endsWith(":edit-1"))!;
    hub.send(tid, "Encore");
    await hub.whenIdle(tid);
    const second = cards().filter(([id]) => String(id).endsWith(":edit-1"))[1]!;
    expect(second[0]).not.toBe(first[0]);
    const before = cards();
    const inner = hub as unknown as { applyUpdate(id: string, u: unknown): void; flushAll(): void };
    inner.applyUpdate(tid, {
      sessionUpdate: "tool_call_update",
      toolCallId: "edit-1",
      status: "failed",
    });
    inner.flushAll();
    expect(cards()).toEqual(before.map(([id, st]) => [id, id === second[0] ? "failed" : st]));

    // 3. Review group refuses send while archiving/deleting and acts on parent+reviewer together.
    const mkGroup = () => {
      const review = mkThread(env, "", { title: "Revue" });
      const reviewer = mkThread(env, "", {
        title: "Relecteur",
        parentId: review,
        role: "reviewer",
      });
      return { review, reviewer };
    };
    const g1 = mkGroup();
    const archived = hub.setArchived(g1.review, true);
    expect(() => hub.send(g1.review, "Encore une chose")).toThrow(/ces fils soient rangés/);
    await archived;
    expect([g1.review, g1.reviewer].map((id) => store.getThread(id)?.archived)).toEqual([
      true,
      true,
    ]);
    await hub.setArchived(g1.review, false);
    expect([g1.review, g1.reviewer].map((id) => store.getThread(id)?.archived ?? false)).toEqual([
      false,
      false,
    ]);
    hub.send(g1.review, "Encore une chose");
    await hub.whenIdle(g1.review);

    const g2 = mkGroup();
    const deleted = hub.deleteThread(g2.review);
    expect(() => hub.send(g2.review, "Encore une chose")).toThrow(/suppression de ces fils/);
    await deleted;
    expect([store.getThread(g2.review), store.getThread(g2.reviewer)]).toEqual([
      undefined,
      undefined,
    ]);
  });
});

describe("Composer: files, skills, images, commands, pins, move, and sessions", () => {
  it("attaches files, skills, and images (embedded or linked) and handles missing attachments", async () => {
    const env = setup();
    const { dir, hub, store, projectId } = env;
    writeFiles(dir, {
      "src/app.ts": "export const answer = 41;\n",
      ".claude/skills/revue/SKILL.md": "---\nname: revue\ndescription: Relit\n---\nRelis.\n",
    });
    const tFiles = mkThread(env, "Lis @src/app.ts avec $revue, et @../hors.txt");
    await hub.whenIdle(tFiles);
    expect(lastTurnSaid(store.listItems(tFiles))).toContain(
      "Pièces jointes : app.ts (texte), SKILL.md (texte).",
    );

    const first = hub.attachments.add(PNG, "capture.png");
    const count = store.listThreads().length;
    vi.spyOn(store, "putItem").mockImplementationOnce(() => {
      throw new Error("Échec momentané");
    });
    expect(() => mkThread(env, "", { attachments: [first.id] })).toThrow("Échec momentané");
    expect(store.listThreads()).toHaveLength(count);
    const tImg = mkThread(env, "", { attachments: [first.id] });
    await hub.whenIdle(tImg);
    expect(store.getThread(tImg)?.title).toBe("Image");
    expect(store.listItems(tImg)[0]).toMatchObject({ kind: "user", text: "", images: [first] });
    expect(lastTurnSaid(store.listItems(tImg))).toContain("regarde l'image jointe");
    expect(lastTurnSaid(store.listItems(tImg))).toContain(
      "Pièces jointes : image/png, 12 octets (image).",
    );
    expect(hub.attachments.find(tImg, first.id)?.image).toEqual(first);

    const beforeItems = store.listItems(tImg).length;
    const second = hub.attachments.add(PNG, "autre.png");
    vi.spyOn(store, "updateThread").mockImplementationOnce(() => {
      throw new Error("Échec du statut");
    });
    const retry = () =>
      hub.send(tImg, "Encore", undefined, undefined, undefined, undefined, [second.id]);
    expect(retry).toThrow("Échec du statut");
    expect(store.listItems(tImg)).toHaveLength(beforeItems);
    expect(hub.attachments.find(tImg, second.id)).toBeUndefined();
    retry();
    await hub.whenIdle(tImg);
    expect(hub.attachments.find(tImg, second.id)?.image).toEqual(second);
    const afterRetry = store.listItems(tImg).length;
    expect(() =>
      hub.send(tImg, "Et celle-ci ?", undefined, undefined, undefined, undefined, ["absente"]),
    ).toThrow("n'est plus là");
    expect(store.listItems(tImg)).toHaveLength(afterRetry);
    expect(store.getThread(tImg)?.status).toBe("idle");
    const beforeThreads = store.listThreads().length;
    expect(() => mkThread(env, "Regarde", { attachments: ["absente"] })).toThrow("n'est plus là");
    expect(store.listThreads()).toHaveLength(beforeThreads);
    await hub.deleteThread(tImg);
    expect(existsSync(path.join(dir, "attachments", tImg))).toBe(false);

    // Non-image & non-embed agents receive file links and history paths.
    withEnv("MOONAGENTIC_DEMO_IMAGES", "0");
    withEnv("MOONAGENTIC_DEMO_EMBED", "0");
    const eLink = setup();
    writeFiles(eLink.dir, { "src/app.ts": "x" });
    const img = eLink.hub.attachments.add(PNG, "maquette.png");
    const tLink = mkThread(eLink, "Regarde la maquette et @src/app.ts", { attachments: [img.id] });
    await eLink.hub.whenIdle(tLink);
    expect(lastTurnSaid(eLink.store.listItems(tLink))).toContain("maquette.png (lien)");
    expect(lastTurnSaid(eLink.store.listItems(tLink))).toContain("src/app.ts (lien)");
    const imgFile = eLink.hub.attachments.find(tLink, img.id)!.file;
    expect(
      historyBefore(
        eLink.store.listItems(tLink),
        "none",
        (x) => x,
        (id) => eLink.hub.attachments.find(tLink, id)?.file,
      ),
    ).toContain(`[image jointe : ${imgFile}]`);
    expect(projectId).toBeTruthy();
  });

  it("tracks commands, searches files/catalog/messages, omits large tool output, pins and renames threads", async () => {
    const env = setup();
    const { dir, hub, store, client, projectId } = env;
    writeFiles(dir, {
      "src/app.ts": "",
      "src/other.ts": "",
      ".agents/skills/tests/SKILL.md": "# Écrit des tests\n",
      ".moonagentic/commands/deploy.md": "Déploie $ARGUMENTS",
    });

    await hub.discover("demo-2", projectId);
    expect(agentOf(hub, "demo-2")?.commands?.length).toBe(3);

    await act(env, { type: "files.search", requestId: "f1", projectId, query: "app" });
    expect(client.messages.at(-1)).toEqual({
      type: "files",
      requestId: "f1",
      files: ["src/app.ts"],
    });
    await act(env, { type: "files.search", requestId: "f2", projectId, query: "", limit: 1 });
    expect((client.messages.at(-1) as { files: string[] }).files).toHaveLength(1);

    await act(env, { type: "composer.catalog", requestId: "c1", projectId });
    const catalog = client.messages.at(-1);
    expect(catalog).toMatchObject({
      type: "catalog",
      skills: [{ name: "tests", description: "Écrit des tests", scope: "project" }],
      commands: [{ name: "deploy", template: "Déploie $ARGUMENTS" }],
    });
    expect(JSON.stringify(catalog)).not.toContain(dir);

    // Commands, large tool omission + item.get, pin, rename, and search.
    const prompt = "Où est le gros fichier 100% fiable ?";
    const tid = mkThread(env, prompt);
    await act(env, { type: "thread.open", threadId: tid });
    await hub.whenIdle(tid);
    expect(store.getThread(tid)).toMatchObject({
      canCompact: true,
      commands: [
        { name: "compact" },
        { name: "init" },
        { name: "explique", hint: "fichier à expliquer" },
      ],
    });
    expect(agentOf(hub)?.commands?.map((c) => c.name)).toEqual(["compact", "init", "explique"]);

    const stored = store
      .listItems(tid)
      .find((i) => i.kind === "tool" && i.title === "Lire src/app.ts");
    if (stored?.kind !== "tool" || stored.content[0]?.type !== "text") throw new Error("no read");
    const chars = stored.content[0].text.length;
    expect(chars).toBeGreaterThan(TOOL_INLINE_CHARS);
    const light = { id: stored.id, kind: "tool", content: [], omitted: chars };
    expect(
      client.messages.filter((m) => m.type === "item" && m.item.id === stored.id).at(-1),
    ).toMatchObject({ item: light });
    await act(env, { type: "thread.open", threadId: tid });
    const opened = client.last("items");
    expect(opened.items.find((i) => i.id === stored.id)).toMatchObject(light);
    const edit = opened.items.find((i) => i.kind === "tool" && i.toolKind === "edit");
    expect(edit).toMatchObject({ content: [{ type: "diff", path: "src/app.ts" }] });
    expect(edit).not.toHaveProperty("omitted");
    expect(JSON.stringify(opened).length).toBeLessThan(chars);

    await act(env, { type: "item.get", requestId: "g1", threadId: tid, itemId: stored.id });
    expect(client.messages.at(-1)).toEqual({
      type: "fullItem",
      requestId: "g1",
      threadId: tid,
      item: stored,
    });
    await expect(
      act(env, { type: "item.get", requestId: "g2", threadId: tid, itemId: "inconnu" }),
    ).rejects.toThrow("n'est plus dans le fil");

    const beforeAt = store.getThread(tid)!.updatedAt;
    await act(env, { type: "thread.setPinned", threadId: tid, pinned: true });
    expect(store.getThread(tid)).toMatchObject({ pinned: true, updatedAt: beforeAt });
    expect(client.messages.at(-1)).toMatchObject({ type: "thread", thread: { pinned: true } });
    await act(env, { type: "thread.setPinned", threadId: tid, pinned: false });
    expect(store.getThread(tid)?.pinned).toBeUndefined();

    await act(env, { type: "thread.rename", threadId: tid, title: "  Nouveautés IA  " });
    expect(store.getThread(tid)?.title).toBe("Nouveautés IA");
    expect(client.messages.at(-1)).toMatchObject({
      type: "thread",
      thread: { title: "Nouveautés IA" },
    });

    // Send blocked while switching model/setting; handoff clears commands.
    const switching = hub.setModel(tid, "rapide");
    expect(() => hub.send(tid, "Deux")).toThrow("changement de modèle");
    await switching;
    const setting = hub.setSetting(tid, "mode", "plan");
    expect(() => hub.send(tid, "Deux")).toThrow("changement de réglage");
    await setting;

    // Search: exact %, _, accents, and byTeam exclusion.
    await expect
      .poll(
        () =>
          (
            store.db.prepare(`SELECT count(*) AS n FROM search_docs WHERE stale = 1`).get() as {
              n: number;
            }
          ).n,
      )
      .toBe(0);
    await act(env, { type: "search", requestId: "s1", query: "100%" });
    expect(client.messages.at(-1)).toMatchObject({
      type: "searched",
      hits: [
        { threadId: tid, kind: "agent" },
        { threadId: tid, kind: "user", snippet: prompt },
      ],
    });
    await act(env, { type: "search", requestId: "s2", query: "1_0" });
    expect(client.messages.at(-1)).toMatchObject({ type: "searched", hits: [] });
    await act(env, { type: "search", requestId: "s3", query: "OU EST" });
    expect(client.messages.at(-1)).toMatchObject({
      type: "searched",
      hits: [{ kind: "agent" }, { kind: "user", snippet: prompt }],
    });
    const briefed = mkThread(env, "Consigne interne zorglub", { byTeam: true });
    await hub.whenIdle(briefed);
    expect(store.listItems(briefed)[0]).toMatchObject({ kind: "user", byTeam: true });
    await act(env, { type: "search", requestId: "s4", query: "zorglub" });
    expect(client.messages.at(-1)).toMatchObject({
      type: "searched",
      hits: [{ threadId: briefed, kind: "agent" }],
    });

    await hub.switchAgent(tid, "demo-2");
    expect(store.getThread(tid)?.commands).toBeUndefined();
  });

  it("moves Discussions threads into projects, clears grants, and rejects locked/removed targets", async () => {
    const env = setup();
    const { hub, store, client, dir, projectId } = env;
    mkdirSync(path.join(dir, "Discussions"));
    const discussions = hub.createProject("Discussions", path.join(dir, "Discussions"));

    // 1. Standard move + moved item bundled in items + cannot move again out of project.
    const t1 = mkThread(env, "Une question", { projectId: discussions });
    await hub.whenIdle(t1);
    client.openThreadIds = new Set([t1]);
    await expect(
      act(env, { type: "thread.move", threadId: t1, projectId: discussions }),
    ).resolves.toBeUndefined();
    await act(env, { type: "thread.move", threadId: t1, projectId });
    expect(store.getThread(t1)).toMatchObject({ projectId, status: "idle" });
    expect(store.getSessionId(t1)).toBeNull();
    expect(store.getThread(t1)?.workspace).toBeUndefined();
    expect(store.listItems(t1).filter((i) => i.kind === "user" && i.checkpoint)).toEqual([]);
    expect(store.listItems(t1).at(-1)).toMatchObject({ kind: "moved", projectId });
    expect(
      client.messages.filter((m) => m.type === "items" && m.threadId === t1).at(-1),
    ).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ kind: "moved" })]),
    });
    expect(client.messages.filter((m) => m.type === "item" && m.item.kind === "moved")).toEqual([]);
    await expect(
      act(env, { type: "thread.move", threadId: t1, projectId: discussions }),
    ).rejects.toThrow("Seule une discussion hors projet");
    hub.send(t1, "Et ensuite ?");
    await hub.whenIdle(t1);
    expect(store.getThread(t1)?.status).toBe("idle");

    // 2. PR #167: move clears per-thread grants.
    const answerAll = async (id: string, first: string) => {
      await expect.poll(() => openPerms(store, id).length, { timeout: 10_000 }).toBe(1);
      hub.respondToPermission(id, openPerms(store, id)[0]!.id, first);
      for (;;) {
        await Promise.race([
          hub.whenIdle(id),
          expect.poll(() => openPerms(store, id).length).toBe(1),
        ]);
        if (!openPerms(store, id).length) break;
        hub.respondToPermission(id, openPerms(store, id)[0]!.id, "reject");
      }
      await hub.whenIdle(id);
    };
    const t2 = mkThread(env, "/autorisations", {
      projectId: discussions,
      permissionMode: "supervised",
    });
    client.openThreadIds = new Set([t2]);
    await expect
      .poll(() => openPerms(store, t2).map((i) => i.kind === "permission" && i.title), {
        timeout: 10_000,
      })
      .toEqual(["npm test"]);
    await answerAll(t2, "moon:thread");
    await act(env, { type: "thread.move", threadId: t2, projectId });
    hub.send(t2, "/autorisations");
    await expect
      .poll(() => openPerms(store, t2).map((i) => i.kind === "permission" && i.title), {
        timeout: 10_000,
      })
      .toEqual(["npm test"]);
    await answerAll(t2, "reject");

    // 3. Concurrent removeProject or lock rejects the move.
    const other = path.join(dir, "autre");
    mkdirSync(other);
    const target = hub.createProject("autre", other);
    const t3 = mkThread(env, "Une question", { projectId: discussions });
    const t4 = mkThread(env, "Une question", { projectId: discussions });
    await Promise.all([hub.whenIdle(t3), hub.whenIdle(t4)]);
    const moving1 = act(env, { type: "thread.move", threadId: t3, projectId: target });
    const removing = hub.removeProject(target);
    await expect(moving1).rejects.toThrow("Projet introuvable");
    await removing;
    expect(store.getThread(t3)?.projectId).toBe(discussions);

    hub["locks"].setPin("123456");
    const moving2 = act(env, { type: "thread.move", threadId: t4, projectId });
    hub["locks"].lock(projectId);
    await expect(moving2).rejects.toThrow("verrouillé");
    expect(store.getThread(t4)?.projectId).toBe(discussions);
  });

  it.each([
    ["resume-fail", true, 99_000 + 24_000, 0],
    ["lost", false, undefined, 1],
    [undefined, false, undefined, 0],
  ] as const)(
    "handles restart session continuation for mode=%s",
    async (mode, keepsId, expectedUsed, restartedCount) => {
      if (mode) demoModels(mode);
      const env = setup();
      const tid = mkThread(env, "Un");
      await env.hub.whenIdle(tid);
      const firstId = env.store.getSessionId(tid);
      expect(kinds(env.store.listItems(tid))).not.toContain("restarted");
      await env.hub.close();

      const restarted = restartHub(env.store, env.dir);
      restarted.send(tid, "Deux");
      await restarted.whenIdle(tid);
      if (keepsId) expect(env.store.getSessionId(tid)).toBe(firstId);
      else expect(env.store.getSessionId(tid)).not.toBe(firstId);
      if (expectedUsed !== undefined)
        expect(env.store.getThread(tid)?.usage?.used).toBe(expectedUsed);
      const items = env.store.listItems(tid);
      expect(kinds(items).filter((k) => k === "restarted")).toHaveLength(restartedCount);
      if (restartedCount === 1) {
        const idx = items.findIndex((i) => i.kind === "restarted");
        expect(items[idx - 1]).toMatchObject({ kind: "user", text: "Deux" });
        restarted.send(tid, "Trois");
        await restarted.whenIdle(tid);
        expect(kinds(env.store.listItems(tid)).filter((k) => k === "restarted")).toHaveLength(1);
      }
    },
  );
});

describe("Connexions, idle eviction, streaming, quotas, and Discussions project", () => {
  it("records agent checks, manages custom agents across restarts, lists requests, keeps cost, and hands off removed agents", async () => {
    const env = setup();
    const { dir, hub, store, client, projectId } = env;

    // 1. Agent discover checks version then sign-in needed.
    await act(env, { type: "agent.discover", agentId: "demo" });
    expect(agentOf(hub)?.check).toMatchObject({ ok: true, version: "moonagentic-demo 0.1.0" });
    expect(agentOf(hub)?.command).toBe("agent de démo intégré à MoonAgentic");
    const firstAt = agentOf(hub)?.check?.at ?? 0;
    demoModels("auth");
    await new Promise((r) => setTimeout(r, 5));
    await act(env, { type: "agent.discover", agentId: "demo" });
    expect(agentOf(hub)?.check).toMatchObject({ ok: false, signInNeeded: true });
    expect(agentOf(hub)?.check?.at).toBeGreaterThan(firstAt);
    delete process.env.MOONAGENTIC_DEMO_MODELS;

    // 2. Custom agents add/duplicate/missing/disappeared/remove & persist.
    const created = client.next((m) => m.type === "created");
    await act(env, {
      type: "agent.addCustom",
      requestId: "r1",
      agent: { name: "Mon agent", command: process.execPath, args: ["agent.js"] },
    });
    const reply = await created;
    if (reply.type !== "created") throw new Error("unreachable");
    expect(agentOf(hub, reply.id)).toMatchObject({
      name: "Mon agent",
      short: "Ma",
      custom: true,
      available: true,
      command: `${process.execPath} agent.js`,
    });
    expect(() => hub.addCustomAgent({ name: "mon AGENT", command: "x", args: [] })).toThrow(
      "s'appelle déjà",
    );
    expect(() => hub.removeCustomAgent("demo")).toThrow("pas été ajouté");

    const missing = hub.addCustomAgent({
      name: "Absent",
      command: "pas-une-commande-xyz",
      args: [],
    });
    expect(agentOf(hub, missing)).toMatchObject({
      available: false,
      hint: expect.stringContaining("pas-une-commande-xyz"),
    });
    const fragile = hub.addCustomAgent({ name: "Fragile", command: process.execPath, args: [] });
    (hub as unknown as { agents: Agents }).agents.setCustom([
      { id: fragile, name: "Fragile", command: "plus-la-xyz", args: [] },
    ]);
    await act(env, { type: "agent.discover", agentId: fragile });
    expect(agentOf(hub, fragile)?.check).toMatchObject({
      ok: false,
      error: expect.stringContaining("plus-la-xyz"),
    });
    await act(env, { type: "agent.removeCustom", agentId: reply.id });
    expect(agentOf(hub, reply.id)).toBeUndefined();

    // 3. Handoff from a removed custom agent.
    const gone = hub.addCustomAgent({ name: "Parti", command: process.execPath, args: [] });
    store.addThread(idleThread("ancien-fil", projectId, { agentId: gone, title: "Ancien fil" }));
    hub.removeCustomAgent(gone);
    await hub.switchAgent("ancien-fil", "demo");
    hub.send("ancien-fil", "Reprends");
    await hub.whenIdle("ancien-fil");
    expect(store.getThread("ancien-fil")).toMatchObject({ agentId: "demo", status: "idle" });

    // 4. Requests broadcast + usage cost kept across /compact.
    const listed = client.next((m) => m.type === "requests" && m.requests.length > 0);
    const reqThread = mkThread(env, "Corrige la réponse", { permissionMode: "supervised" });
    const msg = await listed;
    if (msg.type !== "requests") throw new Error("unreachable");
    expect(msg.requests[0]).toMatchObject({ threadId: reqThread, options: expect.any(Array) });
    expect(hub.snapshot().requests).toHaveLength(1);
    const emptied = client.next((m) => m.type === "requests" && m.requests.length === 0);
    await act(env, {
      type: "permission.respond",
      threadId: reqThread,
      itemId: msg.requests[0]!.itemId,
      optionId: "allow",
    });
    await emptied;
    await hub.whenIdle(reqThread);
    expect(hub.snapshot().requests).toEqual([]);
    expect(store.getThread(reqThread)?.usage).toEqual({
      used: 24_000,
      size: 200_000,
      cost: { amount: 0.24, currency: "USD" },
    });
    hub.send(reqThread, "/compact");
    await hub.whenIdle(reqThread);
    expect(store.getThread(reqThread)?.usage).toEqual({
      used: 3_000,
      size: 200_000,
      cost: { amount: 0.24, currency: "USD" },
    });

    // 5. Custom agents persist across Hub restart.
    const kept = hub.addCustomAgent({ name: "Gardé", command: process.execPath, args: [] });
    await hub.close();
    expect(agentOf(restartHub(store, dir), kept)?.name).toBe("Gardé");
  });

  it("evicts idle agents, enforces maxLiveAgents LRU, and batches streamed text writes", async () => {
    // 1. idleMs eviction + resume.
    const e1 = setup({ idleMs: 30 });
    const t1 = mkThread(e1, "Un");
    await e1.hub.whenIdle(t1);
    await expect.poll(() => e1.hub.liveAgents).toBe(0);
    expect(e1.store.getSessionId(t1)).not.toBeNull();
    e1.hub.send(t1, "Deux");
    await e1.hub.whenIdle(t1);
    expect(e1.store.getThread(t1)).toMatchObject({ status: "idle" });
    expect(lastTurnSaid(e1.store.listItems(t1))).not.toBe("");

    // 2. maxLiveAgents LRU + batched writes.
    const e2 = setup({ maxLiveAgents: 2 });
    let writes = 0;
    const putItem = e2.store.putItem.bind(e2.store);
    e2.store.putItem = (tid, item) => {
      if (item.kind === "agent") writes += 1;
      return putItem(tid, item);
    };
    await act(e2, {
      type: "thread.create",
      requestId: "r1",
      projectId: e2.projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Corrige la réponse",
    });
    const first = [...e2.client.openThreadIds!][0]!;
    await e2.hub.whenIdle(first);
    const appends = e2.client.messages.filter((m) => m.type === "append").length;
    expect(appends).toBeGreaterThan(10);
    expect(writes).toBeLessThan(appends / 2);
    expect(agentTexts(e2.store, first).join("")).toContain("42");

    const second = mkThread(e2, "Deux");
    await e2.hub.whenIdle(second);
    expect(e2.hub.liveAgents).toBe(2);
    const third = mkThread(e2, "Trois");
    await e2.hub.whenIdle(third);
    await expect.poll(() => e2.hub.liveAgents).toBe(2);
    e2.hub.send(first, "Encore");
    await e2.hub.whenIdle(first);
    expect(e2.store.getThread(first)).toMatchObject({ status: "idle" });
    await expect.poll(() => e2.hub.liveAgents).toBe(2);
    for (const id of [second, third]) expect(e2.store.getThread(id)?.status).toBe("idle");
  });

  it("lazy-reads quotas on first client connect and creates/reuses Discussions under home", async () => {
    const dir = cleanup.dir("moonagentic-q-");
    const home = path.join(dir, ".home");
    mkdirSync(home);
    const store = new Store(":memory:");
    let reads = 0;
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: home,
      prWatchMs: 0,
      quotaReaders: {
        demo: async () => {
          reads++;
          return {
            state: "ok",
            windows: [{ label: "Session de 5 h", short: "5 h", usedPercent: 12 }],
            extras: [],
          };
        },
      },
    });
    cleanup.first(async () => {
      await hub.close();
      store.close();
    });

    expect(reads).toBe(0);
    const client = new TestClient();
    const updated = client.next((m) => m.type === "quotas");
    hub.connect(client);
    expect(client.last("snapshot").snapshot.quotas[0]?.state).toBe("loading");
    await updated;
    expect(reads).toBe(1);
    await hub.handle(client, { type: "quotas.refresh", requestId: "q1", agentId: "demo" });
    expect(client.messages).toContainEqual({ type: "done", requestId: "q1" });
    expect(reads).toBe(1);

    const created = client.next((m) => m.type === "created");
    await hub.handle(client, { type: "project.discussions", requestId: "r1" });
    const id = ((await created) as { id: string }).id;
    const project = store.listProjects().find((p) => p.id === id);
    expect(project?.name).toBe("Discussions");
    expect(project?.path).toBe(path.join(home, "Projets", "Discussions"));
    expect(existsSync(project!.path)).toBe(true);
    const other = path.join(dir, "ailleurs", "app");
    mkdirSync(other, { recursive: true });
    hub.createProject("app", other);
    expect(hub.discussionsProject()).toBe(id);
    expect(store.listProjects()).toHaveLength(2);
    const setSpy = vi.spyOn(store, "setSetting");
    for (let i = 0; i < 5; i++) expect(hub.discussionsProject()).toBe(id);
    expect(setSpy).not.toHaveBeenCalled();
    setSpy.mockImplementation(() => {
      throw diskFullError();
    });
    expect(hub.discussionsProject()).toBe(id);
  });
});

describe("security boundaries", () => {
  it("refuses reserving moonagentic MCP name, keeps secrets out of SQLite/backups, migrates legacy, and survives corrupt vault", async () => {
    const { dir, store, hub } = setup(undefined, true);
    for (const reserved of ["moonagentic", "MoonAgentic", "  MOONAGENTIC  "]) {
      await expect(
        hub.addMcpServer({
          name: reserved,
          transport: { type: "stdio", command: "node", args: [], env: [] },
        }),
      ).rejects.toThrow("réservé");
    }

    const id = await hub.addMcpServer({
      name: "api",
      transport: {
        type: "http",
        url: "https://mcp.example.com",
        headers: [{ name: "Authorization", value: "Bearer ultra-secret-42" }],
      },
    });
    const rawSetting = JSON.stringify(store.getSetting("mcpServers", []));
    expect(rawSetting).not.toContain("ultra-secret-42");
    expect(rawSetting).toContain("Authorization");
    const backup = (await backupNow(store, path.join(dir, "backups")))!;
    expect(readFileSync(backup).toString("latin1")).not.toContain("ultra-secret-42");
    expect(await hub.catalog.mcpServers()).toMatchObject([
      { id, transport: { headers: [{ name: "Authorization", value: "Bearer ultra-secret-42" }] } },
    ]);

    // Legacy plaintext migration.
    const legDir = cleanup.dir("moonagentic-legacy-mcp-");
    const stdio = (id: string, name: string, value: string) => [
      {
        id,
        name,
        enabled: true,
        transport: {
          type: "stdio",
          command: "npx",
          args: ["srv"],
          env: [{ name: "API_KEY", value }],
        },
      },
    ];
    const { store: legStore, hub: legHub } = openDiskHub(legDir, legDir, (s) =>
      s.setSetting("mcpServers", stdio("old-1", "legacy", "legacy-plain-secret")),
    );
    await legHub.catalog.ready;
    expect(JSON.stringify(legStore.getSetting("mcpServers", []))).not.toContain(
      "legacy-plain-secret",
    );
    const legBackup = (await backupNow(legStore, path.join(legDir, "backups")))!;
    expect(readFileSync(legBackup).toString("latin1")).not.toContain("legacy-plain-secret");
    expect(await legHub.catalog.mcpServers()).toMatchObject([
      { id: "old-1", transport: { env: [{ name: "API_KEY", value: "legacy-plain-secret" }] } },
    ]);

    // Corrupt vault reports mcpSecretsError without breaking snapshot, clears on last server removal.
    const badDir = cleanup.dir("moonagentic-bad-vault-");
    writeFileSync(
      path.join(badDir, process.platform === "win32" ? "mcp-secrets.dpapi" : "mcp-secrets.json"),
      "{corrupt-vault-data",
      "utf8",
    );
    const { hub: badHub } = openDiskHub(badDir, badDir, (s) =>
      s.setSetting("mcpServers", stdio("srv-1", "api", "")),
    );
    expect(badHub.snapshot().mcpServers).toMatchObject([{ id: "srv-1", name: "api" }]);
    await badHub.catalog.ready;
    expect(badHub.snapshot().mcpSecretsError).toMatch(/secrets MCP/i);
    expect(await badHub.catalog.mcpServers()).toMatchObject([
      { id: "srv-1", transport: { env: [{ name: "API_KEY", value: "" }] } },
    ]);
    await badHub.catalog.removeMcpServer("srv-1");
    expect(badHub.snapshot().mcpSecretsError).toBeUndefined();
  });

  it("blocks writes/fetch/other on full-mode reviewers, and on coordinators every command that does not only read", async () => {
    const env = setup();
    const { dir, store, hub, projectId } = env;
    const agent = path.join(dir, "kind-agent.mjs");
    writeFileSync(
      agent,
      `import { createInterface } from "node:readline";
const send = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
let pending = null;
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (!m.method) { if (pending) { const done = pending; pending = null; done(m.result); } return; }
  const { id, method, params } = m;
  if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (method === "session/new") send({ id, result: { sessionId: "s1" } });
  else if (method === "session/prompt") {
    const [kind, ...words] = (params.prompt.at(-1)?.text ?? "").trim().split(" ");
    const cmd = words.join(" ");
    pending = (res) => {
      const ok = res?.outcome?.outcome === "selected";
      send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: ok ? "AUTO" : "STOP" } } } });
      send({ id, result: { stopReason: ok ? "end_turn" : "cancelled" } });
    };
    send({
      id: 77, method: "session/request_permission",
      params: {
        sessionId: "s1",
        toolCall: { toolCallId: "tc-" + kind, title: "Tool " + kind, ...(kind === "missing" ? {} : { kind }), ...(cmd ? { rawInput: { command: cmd } } : {}), status: "pending" },
        options: [{ optionId: "allow", name: "Autoriser", kind: "allow_once" }, { optionId: "deny", name: "Refuser", kind: "reject_once" }],
      },
    });
  }
});`,
    );
    const agentId = hub.addCustomAgent({
      name: "KindProbe",
      command: process.execPath,
      args: [agent],
    });
    const check = async (threadId: string, kind: string, autoApprove: boolean) => {
      hub.send(threadId, kind);
      if (autoApprove) {
        await hub.whenIdle(threadId);
        expect(agentTexts(store, threadId).at(-1)).toBe("AUTO");
      } else {
        await expect
          .poll(() => store.getThread(threadId)!.status, { timeout: 10_000 })
          .toBe("waiting");
        await hub.cancel(threadId);
        await hub.whenIdle(threadId);
      }
    };

    const reviewerId = mkThread(env, "", { agentId, role: "reviewer" });
    for (const ok of ["read", "search", "think", "execute git diff --stat"])
      await check(reviewerId, ok, true);
    for (const no of [
      "other",
      "fetch",
      "edit",
      "delete",
      "move",
      "missing",
      "execute",
      "execute rm -rf dist",
    ]) {
      await check(reviewerId, no, false);
    }

    const coordId = hub.openCoordinator(projectId, agentId);
    hub.send(coordId, "execute rm -rf dist");
    await expect.poll(() => store.getThread(coordId)!.status, { timeout: 10_000 }).toBe("waiting");
    hub.setPermissionMode(coordId, "full");
    await new Promise((r) => setTimeout(r, 120));
    expect(store.getThread(coordId)!.status).toBe("waiting");
    await hub.cancel(coordId);
    await hub.whenIdle(coordId);
    hub.setPermissionMode(coordId, "supervised");

    hub.send(coordId, 'execute git grep -n "thought_level\\|effort" apps/server/src/');
    await expect.poll(() => store.getThread(coordId)!.status, { timeout: 10_000 }).toBe("waiting");
    hub.setPermissionMode(coordId, "full");
    await expect.poll(() => store.getThread(coordId)!.status, { timeout: 10_000 }).toBe("idle");
    expect(agentTexts(store, coordId).at(-1)).toBe("AUTO");

    for (const ok of [
      "read",
      "search",
      "think",
      "execute git log --oneline -5",
      // What a Windows agent writes to look for words in the project: it only reads.
      "execute Get-ChildItem -Recurse -Include *.ts,*.js -Exclude node_modules | Where-Object { $_.FullName -notmatch 'node_modules|dist|build' } | Select-String -Pattern 'open_thread|effort_applied|UltraMoon' | Select-Object -First 40 Path, LineNumber, Line",
    ])
      await check(coordId, ok, true);
    for (const no of [
      "execute",
      "execute rm -rf dist",
      "execute Get-ChildItem | Where-Object { Remove-Item $_.FullName }",
      "other",
      "fetch",
      "edit",
    ])
      await check(coordId, no, false);
  }, 60_000);
});

describe("messages written while the agent works", () => {
  const asking = (store: Store, id: string) =>
    expect.poll(() => store.getThread(id)?.status, { timeout: 15_000 }).toBe("waiting");
  const waiting = (store: Store, id: string) =>
    (store.getThread(id)?.queue ?? []).map((m) => m.text);

  it("wait in order, can be edited/removed, and send immediately when idle", async () => {
    const env = setup();
    const { hub, store } = env;
    const tid = mkThread(env, "Premier");
    for (const [n, text] of ["Deuxième", "À retirer", "Troisième"].entries()) {
      await act(env, { type: "thread.queue", requestId: `q${n}`, threadId: tid, text });
    }
    expect(waiting(store, tid)).toEqual(["Deuxième", "À retirer", "Troisième"]);
    expect(userTexts(store, tid)).toEqual(["Premier"]);
    const [second, removed] = store.getThread(tid)!.queue!;
    await act(env, {
      type: "thread.queueEdit",
      requestId: "e1",
      threadId: tid,
      id: second!.id,
      text: "  Deuxième, corrigé ",
    });
    await act(env, {
      type: "thread.queueEdit",
      requestId: "e2",
      threadId: tid,
      id: removed!.id,
      text: " ",
    });
    expect(waiting(store, tid)).toEqual(["Deuxième, corrigé", "Troisième"]);

    await expect
      .poll(() => userTexts(store, tid), { timeout: 20_000 })
      .toEqual(["Premier", "Deuxième, corrigé", "Troisième"]);
    await hub.whenIdle(tid);
    expect(store.getThread(tid)).not.toHaveProperty("queue");
    expect(agentTexts(store, tid).length).toBeGreaterThan(2);
    await expect(
      act(env, {
        type: "thread.queueEdit",
        requestId: "e3",
        threadId: tid,
        id: second!.id,
        text: "Trop tard",
      }),
    ).rejects.toThrow("déjà parti");

    await act(env, { type: "thread.queue", requestId: "q9", threadId: tid, text: "Dernier" });
    expect(waiting(store, tid)).toEqual([]);
    expect(userTexts(store, tid).at(-1)).toBe("Dernier");
    await hub.whenIdle(tid);
  }, 30_000);

  it("guards both sending and enqueuing against a different recipient or a revised queue", async () => {
    const env = setup();
    const id = mkThread(env, "Corrige la réponse", { permissionMode: "supervised" });
    await asking(env.store, id);
    const t = env.store.getThread(id)!;
    for (const type of ["thread.send", "thread.queue"] as const) {
      for (const change of [
        { id: "other" },
        { projectId: "elsewhere" },
        { agentId: "other" },
        { model: "another" },
        { status: "idle" as const },
        { settings: { effort: "high" } },
      ]) {
        const expected = recipientRevision({ ...t, ...change });
        await expect(
          act(env, { type, expected, threadId: id, text: "never", requestId: "s" }),
        ).rejects.toThrow("destinataire");
      }
    }
    const expected = recipientRevision(t);
    await act(env, {
      type: "thread.queue",
      expected,
      threadId: id,
      text: "approved",
      requestId: "ok",
    });
    await expect(
      act(env, { type: "thread.queue", expected, threadId: id, text: "never", requestId: "bad" }),
    ).rejects.toThrow("a changé");
    expect(waiting(env.store, id)).toEqual(["approved"]);
    expect(userTexts(env.store, id)).not.toContain("never");
  });
  it("keeps the other device’s queue changes and rejects outdated sends and reorders", async () => {
    const env = setup();
    const { store, hub } = env;
    const tid = mkThread(env, "Premier");
    hub.queueMessage(tid, "Alpha");
    hub.queueMessage(tid, "Bravo");
    const start = store.getThread(tid)!;
    const [a, b] = start.queue!;
    const expected = queueRevision(start);
    await act(env, {
      type: "thread.queueEdit",
      threadId: tid,
      requestId: "B",
      expected,
      id: a!.id,
      text: "Modifié sur B",
    });
    await expect(
      act(env, {
        type: "thread.queueEdit",
        threadId: tid,
        requestId: "stale",
        id: a!.id,
        text: "Modifié sur A",
        expected,
      }),
    ).rejects.toThrow("a changé");
    expect(() => hub.editQueued(tid, b!.id, "Bravo", expected, 0)).toThrow("a changé");
    await expect(
      act(env, {
        type: "thread.queueSend",
        threadId: tid,
        requestId: "early",
        id: a!.id,
        expected,
      }),
    ).rejects.toThrow("a changé");
    expect(waiting(store, tid)).toEqual(["Modifié sur B", "Bravo"]);
    const revised = queueRevision(store.getThread(tid)!);
    await act(env, {
      type: "thread.queueEdit",
      threadId: tid,
      requestId: "move",
      expected: revised,
      id: b!.id,
      text: "Bravo",
      position: 0,
    });
    expect(waiting(store, tid)).toEqual(["Bravo", "Modifié sur B"]);
    expect(() => hub.editQueued(tid, b!.id, "", revised)).toThrow("a changé");
    await expect
      .poll(() => userTexts(store, tid), { timeout: 20_000 })
      .toEqual(["Premier", "Bravo", "Modifié sur B"]);
    await hub.whenIdle(tid);
  }, 30000);
  it("cuts in on queueSend, persists queue across stop and disk restart, and enforces queue cap/archived", async () => {
    // 1. queueSend urgent cuts in before earlier queued message.
    const e1 = setup();
    const t1 = mkThread(e1, "Corrige la réponse", { permissionMode: "supervised" });
    await asking(e1.store, t1);
    await act(e1, { type: "thread.queue", requestId: "q1", threadId: t1, text: "Ensuite" });
    await act(e1, { type: "thread.queue", requestId: "q2", threadId: t1, text: "Urgent" });
    const urgent = e1.store.getThread(t1)!.queue![1]!;
    await act(e1, { type: "thread.queueSend", requestId: "s", threadId: t1, id: urgent.id });
    await act(e1, { type: "thread.setPermissionMode", threadId: t1, permissionMode: "full" });
    await expect
      .poll(() => userTexts(e1.store, t1), { timeout: 20_000 })
      .toEqual(["Corrige la réponse", "Urgent", "Ensuite"]);
    await e1.hub.whenIdle(t1);
    expect(e1.store.getThread(t1)).not.toHaveProperty("queue");
    await expect(
      act(e1, { type: "thread.queueSend", requestId: "s2", threadId: t1, id: urgent.id }),
    ).rejects.toThrow("déjà parti");

    // 2. Queue persists across cancel and full disk restart; drains on queueSend.
    const e2 = setup(undefined, true);
    const t2 = mkThread(e2, "Corrige la réponse", { permissionMode: "supervised" });
    await asking(e2.store, t2);
    await act(e2, { type: "thread.queue", requestId: "q1", threadId: t2, text: "Ensuite" });
    await act(e2, { type: "thread.queue", requestId: "q2", threadId: t2, text: "Enfin" });
    await e2.hub.cancel(t2);
    await e2.hub.whenIdle(t2);
    expect(waiting(e2.store, t2)).toEqual(["Ensuite", "Enfin"]);
    expect(userTexts(e2.store, t2)).toEqual(["Corrige la réponse"]);
    await act(e2, { type: "thread.queue", requestId: "q3", threadId: t2, text: "Après" });
    expect(waiting(e2.store, t2)).toEqual(["Ensuite", "Enfin", "Après"]);

    await e2.hub.close();
    const { store: again, hub: restarted, client: other } = openDiskHub(e2.dir);
    expect(waiting(again, t2)).toEqual(["Ensuite", "Enfin", "Après"]);
    expect(userTexts(again, t2)).toEqual(["Corrige la réponse"]);
    await restarted.handle(other, {
      type: "thread.setPermissionMode",
      threadId: t2,
      permissionMode: "full",
    });
    await restarted.handle(other, { type: "thread.queueSend", requestId: "s", threadId: t2 });
    expect(waiting(again, t2)).toEqual(["Enfin", "Après"]);
    await expect
      .poll(() => userTexts(again, t2), { timeout: 20_000 })
      .toEqual(["Corrige la réponse", "Ensuite", "Enfin", "Après"]);
    await restarted.whenIdle(t2);
    expect(waiting(again, t2)).toEqual([]);

    // 3. Refused past 20 limit and on resolved thread.
    const e3 = setup();
    const t3 = mkThread(e3, "Corrige la réponse", { permissionMode: "supervised" });
    await asking(e3.store, t3);
    for (let n = 0; n < 20; n++) e3.hub.queueMessage(t3, `Message ${n}`);
    expect(() => e3.hub.queueMessage(t3, "De trop")).toThrow("attendent déjà");
    expect(waiting(e3.store, t3)).toHaveLength(20);
    await e3.hub.cancel(t3);
    await e3.hub.whenIdle(t3);
    await e3.hub.setArchived(t3, true);
    expect(() => e3.hub.queueMessage(t3, "Encore")).toThrow("résolu");
  }, 40_000);

  it("merges consecutive coordinator messages while keeping user and Hermes messages separate", async () => {
    const env = setup();
    const t1 = mkThread(env, "Premier");
    env.hub.queueMessage(t1, "Du coordinateur, un", "coordinator");
    env.hub.queueMessage(t1, "Du coordinateur, deux", "coordinator");
    env.hub.queueMessage(t1, "De l'utilisateur");
    expect(env.store.getThread(t1)!.queue!.map((m) => m.from ?? "user")).toEqual([
      "coordinator",
      "coordinator",
      "user",
    ]);
    const userPairs = (id: string) =>
      env.store
        .listItems(id)
        .flatMap((i) => (i.kind === "user" ? [[i.from ?? "user", i.text]] : []));
    await expect.poll(() => userTexts(env.store, t1).length, { timeout: 20_000 }).toBe(3);
    await env.hub.whenIdle(t1);
    expect(userPairs(t1)).toEqual([
      ["user", "Premier"],
      ["coordinator", "Du coordinateur, un\n\nDu coordinateur, deux"],
      ["user", "De l'utilisateur"],
    ]);
    expect(env.store.getThread(t1)).not.toHaveProperty("queue");

    const t2 = mkThread(env, "Premier");
    env.hub.queueMessage(t2, "Du coordinateur", "coordinator");
    expect(env.hub.sendFromHermes(t2, "De l'utilisateur, écrit sur Discord")).toBe("queued");
    await expect.poll(() => userTexts(env.store, t2).length, { timeout: 20_000 }).toBe(3);
    await env.hub.whenIdle(t2);
    expect(userPairs(t2)).toEqual([
      ["user", "Premier"],
      ["coordinator", "Du coordinateur"],
      ["hermes", "De l'utilisateur, écrit sur Discord"],
    ]);
  }, 30_000);
});

describe("sendId deduplication, project pause, and project routes", () => {
  it("drains a direct submission with its files exactly once after a handoff", async () => {
    const env = setup();
    const { hub, store } = env;
    const id = mkThread(env, "Un");
    await hub.whenIdle(id);
    const image = hub.attachments.add(PNG);
    const next = hub.switchAgent(id, "demo-2");
    const msg = {
      type: "thread.send" as const,
      threadId: id,
      text: "Deux",
      attachments: [image.id],
      sendId: "durable",
    };
    await act(env, msg);
    await act(env, msg);
    await next;
    await expect.poll(() => userTexts(store, id)).toEqual(["Un", "Deux"]);
    await hub.whenIdle(id);
    expect(store.getThread(id)?.queue).toBeUndefined();
    expect(store.listItems(id).findLast((i) => i.kind === "user")).toMatchObject({
      images: [image],
    });
    expect(hub.attachments.find(id, image.id)?.image).toEqual(image);
  });

  it("transfers queued attachment files to the successor coordinator during archiveCoordinator", async () => {
    const env = setup();
    const { hub, store, projectId } = env;
    const oldId = hub.openCoordinator(projectId, "demo");
    const image = hub.attachments.add(PNG, "coord-queue.png");
    await act(env, { type: "project.setPaused", projectId, paused: true });
    hub.attachments.bindForMessage(oldId, [image.id], (images) =>
      store.updateThread(oldId, {
        queue: [{ id: "q-img", text: "Dis bonjour avec capture", images, at: Date.now() }],
      }),
    );
    expect(hub.attachments.find(oldId, image.id)?.image).toEqual(image);
    await act(env, {
      type: "coordinator.archive",
      requestId: "req-coord-img",
      projectId,
    });
    const nextId = store
      .listThreads()
      .find((t) => t.projectId === projectId && t.kind === "coordinator" && !t.archived)!.id;
    expect(nextId).not.toBe(oldId);
    expect(hub.attachments.find(nextId, image.id)?.image).toEqual(image);
    expect(hub.attachments.find(oldId, image.id)).toBeUndefined();
    await act(env, { type: "project.setPaused", projectId, paused: false });
    await expect.poll(() => userTexts(store, nextId)).toContain("Dis bonjour avec capture");
    expect(store.listItems(nextId).findLast((i) => i.kind === "user")).toMatchObject({
      images: [image],
    });
    expect(hub.attachments.blocks(nextId, [image], true).length).toBeGreaterThan(0);
    await hub.cancel(nextId);
    await hub.whenIdle(nextId);
  });

  it("deduplicates sendIds per device, does not burn failed sendIds, and makes permission.respond idempotent", async () => {
    const env = setup({ storageRetryMs: 20 });
    const { hub, store, client } = env;
    const tid = mkThread(env, "Un");
    await hub.whenIdle(tid);

    // Same device across connections deduplicates; new sendId or different device does not.
    const send = { type: "thread.send" as const, threadId: tid, text: "Deux", sendId: "envoi-1" };
    const sendWait = async (msg: ClientMessage, as: TestClient = client) => {
      await act(env, msg, as);
      await hub.whenIdle(tid);
    };
    await sendWait(send);
    const again = new TestClient();
    hub.connect(again);
    await sendWait(send, again);
    expect(userTexts(store, tid)).toEqual(["Un", "Deux"]);

    const phone = new TestClient("phone-1");
    hub.connect(phone);
    await sendWait({ ...send, text: "Depuis le téléphone" }, phone);
    await sendWait({ ...send, text: "Depuis le téléphone" }, phone);
    await sendWait({ ...send, sendId: "envoi-2" }, again);
    expect(userTexts(store, tid)).toEqual(["Un", "Deux", "Depuis le téléphone", "Deux"]);

    // Transient disk failure & archived thread do not burn sendId.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(store, "putItem").mockImplementationOnce(() => {
      throw diskFullError();
    });
    const recovered = client.next((m) => m.type === "storage" && m.error === null);
    const image = hub.attachments.add(PNG, "capture.png");
    const retry1 = { ...send, text: "Disque", sendId: "envoi-disque", attachments: [image.id] };
    await expect(act(env, retry1)).rejects.toThrow("Disque plein");
    await recovered;
    expect(hub.attachments.find(tid, image.id)).toBeUndefined();
    await sendWait(retry1);
    expect(hub.attachments.find(tid, image.id)?.image).toEqual(image);

    await hub.setArchived(tid, true);
    const retry2 = { ...send, text: "Archivé", sendId: "envoi-archive" };
    await expect(act(env, retry2)).rejects.toThrow();
    await hub.setArchived(tid, false);
    await sendWait(retry2);
    expect(userTexts(store, tid).slice(-2)).toEqual(["Disque", "Archivé"]);

    // permission.respond replay is a silent no-op.
    const listed = client.next((m) => m.type === "requests" && m.requests.length > 0);
    const pTid = mkThread(env, "Corrige la réponse", { permissionMode: "supervised" });
    const msg = await listed;
    if (msg.type !== "requests") throw new Error("unreachable");
    const answer = {
      type: "permission.respond" as const,
      threadId: pTid,
      itemId: msg.requests[0]!.itemId,
      optionId: "allow",
      sendId: "reponse-1",
    };
    await act(env, answer);
    await hub.whenIdle(pTid);
    const count = client.messages.length;
    await act(env, answer);
    expect(client.messages.slice(count).filter((m) => m.type === "error")).toEqual([]);
  });

  it("deduplicates send and resume across a full disk restart while isolating devices", async () => {
    const dir = cleanup.dir("moonagentic-sendid-");
    let server = openDiskHub(dir);
    const restart = async () => {
      await server.close();
      server = openDiskHub(dir);
    };
    const projectId = server.hub.createProject("demo", dir);
    const tid = server.hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await server.hub.whenIdle(tid);
    const answers = () => agentTexts(server.store, tid).length;
    const run = async (msg: ClientMessage, as: TestClient = server.client) => {
      await server.hub.handle(as, msg);
      await server.hub.whenIdle(tid);
    };

    const send = { type: "thread.send" as const, threadId: tid, text: "Deux", sendId: "envoi-1" };
    await run(send);
    const answered = answers();
    await restart();
    await run(send);
    expect(userTexts(server.store, tid)).toEqual(["Un", "Deux"]);
    expect(answers()).toBe(answered);

    const resume = { type: "thread.resume" as const, threadId: tid, sendId: "reprise-1" };
    await run(resume);
    const resumed = answers();
    expect(resumed).toBeGreaterThan(answered);
    await restart();
    await run(resume);
    expect(userTexts(server.store, tid)).toEqual(["Un", "Deux", RESUME_TEXT]);
    expect(answers()).toBe(resumed);

    await run({ ...send, sendId: "envoi-2" });
    const phone = new TestClient("telephone-1");
    server.hub.connect(phone);
    await run(send, phone);
    expect(userTexts(server.store, tid)).toEqual(["Un", "Deux", RESUME_TEXT, "Deux", "Deux"]);
  });

  it("pauses a project's turns and auto tasks while letting user turns and other projects through, and stores project/discussions routes", async () => {
    const env = setup({ forceStopMs: 200 });
    const { hub, store, dir, projectId } = env;
    const otherDir = path.join(dir, "autre");
    mkdirSync(otherDir);
    const other = hub.createProject("autre", otherDir);
    const said = (id: string) => lastTurnSaid(store.listItems(id));

    const frozen = mkThread(env, "/fige");
    await expect.poll(() => said(frozen), { timeout: 10_000 }).toContain("Je réfléchis");

    await act(env, { type: "project.setPaused", projectId, paused: true });
    expect(hub.snapshot().projects.find((p) => p.id === projectId)?.paused).toBe(true);
    await hub.whenIdle(frozen);
    expect(store.getThread(frozen)?.status).not.toBe("running");

    const held = mkThread(env, "/compact", { auto: true });
    expect(store.getThread(held)).toMatchObject({ status: "running", inLine: true });
    const elsewhere = mkThread(env, "/compact", { projectId: other, auto: true });
    await hub.whenIdle(elsewhere);
    expect(said(elsewhere)).toContain("Contexte compacté.");
    const mine = mkThread(env, "/compact");
    await hub.whenIdle(mine);
    expect(said(mine)).toContain("Contexte compacté.");
    expect(store.getThread(held)?.inLine).toBe(true);

    await act(env, { type: "project.setPaused", projectId, paused: false });
    expect(hub.snapshot().projects.find((p) => p.id === projectId)?.paused).toBeUndefined();
    await hub.whenIdle(held);
    expect(store.getThread(held)?.inLine).toBeUndefined();
    expect(said(held)).toContain("Contexte compacté.");

    // Project routes & Discussions default model.
    await act(env, {
      type: "coordinator.setRoute",
      kind: "default",
      agentId: "demo",
      model: "precis",
      settings: { effort: "high" },
      projectId,
    });
    expect(hub.coordinatorSettings().routes).toEqual({});
    expect(hub.coordinatorSettings().projectRoutes).toEqual({
      [projectId]: { default: { agentId: "demo", model: "precis", settings: { effort: "high" } } },
    });
    await act(env, { type: "coordinator.setRoute", kind: "default", projectId });
    expect(hub.coordinatorSettings().projectRoutes).toBeUndefined();
    await expect(
      act(env, { type: "coordinator.setRoute", kind: "bug", agentId: "demo", projectId: "parti" }),
    ).rejects.toThrow("n'existe plus");

    await act(env, { type: "discussions.setModel", agentId: "demo", model: "precis" });
    expect(hub.coordinatorSettings().loose).toEqual({ agentId: "demo", model: "precis" });
    await act(env, { type: "discussions.setModel" });
    expect(hub.coordinatorSettings().loose).toBeUndefined();

    // Scheduled PR watcher tick and frozeOnSetting recovery (connection closed & timeout).
    const watched = setup({ prWatchMs: 15 });
    const watchSpy = vi.spyOn(watched.hub, "watchPullRequests").mockResolvedValue(undefined);
    await expect.poll(() => watchSpy.mock.calls.length, { timeout: 2_000 }).toBeGreaterThan(0);
    watchSpy.mockRestore();

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      for (const err of [new Error("Connection closed"), new SettingTimeout()]) {
        const tid = mkThread(env, "/compact");
        await hub.whenIdle(tid);
        const pool = (
          hub as unknown as {
            pool: { get(id: string): Promise<{ setSetting: () => Promise<void> }> };
          }
        ).pool;
        const sess = await pool.get(tid);
        vi.spyOn(sess, "setSetting").mockRejectedValueOnce(err);
        await hub.setSetting(tid, "mode", "plan");
        expect(store.getThread(tid)?.settings?.mode).toBe("plan");
      }
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("logs user thread.cancel with client source and records one cancelled marker only for active user stops", async () => {
    expect(describeClientSource({ owner: true }, undefined)).toBe("ordinateur");
    expect(
      describeClientSource({ owner: true }, "Mozilla/5.0 MoonAgentic/0.1.35 Electron/35.0.0"),
    ).toBe("app de bureau");
    expect(
      describeClientSource({ owner: true }, "Mozilla/5.0 Chrome/134.0.0.0 Safari/537.36"),
    ).toBe("navigateur local");
    expect(
      describeClientSource({ owner: false, deviceId: "dev-1234567890" }, undefined, "iPhone"),
    ).toBe("iPhone (appareil jumelé dev-1234)");
    expect(
      describeClientSource(
        { owner: false, deviceId: "dev-1234567890" },
        undefined,
        "iPhone\n[github] \u202Eforged",
      ),
    ).toBe("iPhone [github] forged (appareil jumelé dev-1234)");
    expect(describeClientSource({ owner: false, deviceId: "dev-1234567890" }, undefined)).toBe(
      "appareil jumelé (dev-1234)",
    );
    expect(
      cancelLogLine("fil-1", "app de bureau", {
        status: "running",
        agentId: "demo",
        model: "rapide",
      }),
    ).toBe(
      "[fil] fil-1 arrêté par l'utilisateur · source : app de bureau · était running (demo/rapide)",
    );
    expect(cancelLogLine("EADDRINUSE\n[github] forged", "app\nde bureau")).toBe(
      "[fil] fil-inconnu arrêté par l'utilisateur · source : app de bureau · introuvable",
    );
    expect(
      cancelLogLine("fil-2", "app de bureau", {
        status: "running",
        agentId: "demo\n[github] bad",
        model: "rapide\nMoonAgentic ne peut pas démarrer : faux",
      }),
    ).toBe(
      "[fil] fil-2 arrêté par l'utilisateur · source : app de bureau · était running (demo [github] bad/rapide MoonAgentic ne peut pas démarrer : faux)",
    );

    const env = setup();
    const { hub, store } = env;
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    try {
      // Supervised turn stays waiting on permission until cancelled.
      const tid = mkThread(env, "Corrige la réponse", { permissionMode: "supervised" });
      await expect.poll(() => store.getThread(tid)?.status, { timeout: 10_000 }).toBe("waiting");
      const desktopClient = new TestClient(undefined, () => "app de bureau");
      // Double cancel from the user still logs both attempts and appends only one timeline marker.
      await Promise.all([
        act(env, { type: "thread.cancel", threadId: tid }, desktopClient),
        act(env, { type: "thread.cancel", threadId: tid }, desktopClient),
      ]);
      await hub.whenIdle(tid);
      expect(
        logs.some((l) =>
          l.includes(`[fil] ${tid} arrêté par l'utilisateur · source : app de bureau · était `),
        ),
      ).toBe(true);
      expect(store.listItems(tid).filter((i) => i.kind === "cancelled")).toHaveLength(1);
      expect(store.listItems(tid).at(-1)?.kind).toBe("cancelled");

      // Cancelling an already-idle thread still logs the source but adds no extra marker.
      const phoneClient = new TestClient(
        "phone-abcdef12",
        () => "iPhone (appareil jumelé phone-ab)",
      );
      await act(env, { type: "thread.cancel", threadId: tid }, phoneClient);
      expect(
        logs.some((l) =>
          l.includes(
            `[fil] ${tid} arrêté par l'utilisateur · source : iPhone (appareil jumelé phone-ab) · était idle`,
          ),
        ),
      ).toBe(true);
      expect(store.listItems(tid).filter((i) => i.kind === "cancelled")).toHaveLength(1);

      // Internal hub.cancel() (e.g. coordinator steer) does not insert a user-cancel marker.
      const tid2 = mkThread(env, "Autre tâche", { permissionMode: "supervised" });
      await expect.poll(() => store.getThread(tid2)?.status, { timeout: 10_000 }).toBe("waiting");
      await hub.cancel(tid2);
      await hub.whenIdle(tid2);
      expect(store.listItems(tid2).filter((i) => i.kind === "cancelled")).toHaveLength(0);

      // Existing thread whose stored model contains a newline must still log on a single [fil] line.
      const tid3 = mkThread(env, "Test modèle", {
        permissionMode: "supervised",
        model: "rapide\n[github] forged",
      });
      const beforeCount = logs.length;
      await act(env, { type: "thread.cancel", threadId: tid3 }, desktopClient);
      await hub.whenIdle(tid3);
      const cancelLines = logs.slice(beforeCount).filter((l) => l.includes(tid3));
      expect(cancelLines).toHaveLength(1);
      expect(cancelLines[0]).not.toMatch(/[\r\n]/);
      expect(cancelLines[0]).toContain("(demo/rapide [github] forged)");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("refreshes hermes and threadClock after crash recovery so restarted threads do not emit bogus Discord or widget error events", async () => {
    const dir = cleanup.dir("moonagentic-hub-");
    const store = new Store(":memory:");
    store.addProject({ id: "p1", name: "Projet", path: dir, createdAt: 1 });
    store.addThread({
      id: "crashed",
      projectId: "p1",
      title: "Fil interrompu",
      agentId: "hermes",
      status: "running",
      permissionMode: "full",
      createdAt: 1,
      updatedAt: 1,
    });
    store.setSetting("hermes", {
      webhook: "https://discord.example/webhook",
      notify: { waiting: true, error: true, done: true, pr: true },
    });
    const posted: string[] = [];
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      webhookSend: async (_url, init) => {
        posted.push(String(init.body ?? ""));
        return { status: 204 };
      },
    });
    cleanup.first(async () => {
      await hub.close();
      store.close();
    });

    // Crash recovery marked the running thread as error silently at startup.
    expect(store.getThread("crashed")?.status).toBe("error");
    // A subsequent metadata update on that recovered thread must NOT look like a new
    // running -> error transition to Hermes Discord notices or ThreadClock.
    await hub.handle(new TestClient(), {
      type: "thread.rename",
      threadId: "crashed",
      title: "Fil renommé",
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(posted).toEqual([]);
    const clock = (hub as unknown as { threadClock: { lastEnded: (id: string) => unknown } })
      .threadClock;
    expect(clock.lastEnded("hermes")).toBeUndefined();
  });

  it("evaluates failed status before dispatching refusal follow-ups in afterTurn", async () => {
    const env = setup();
    const { hub, store, projectId } = env;
    store.addThread(
      idleThread("t-err", projectId, {
        status: "error",
        error: "Échec du tour",
        quota: {
          state: "relief",
          from: { agentId: "demo", model: "rapide" },
          to: { agentId: "demo", model: "precis" },
          since: Date.now(),
        },
      }),
    );
    const inner = hub as unknown as {
      followUps: Map<string, string>;
      afterTurn: (id: string, userId: string) => Promise<void>;
    };
    inner.followUps.set("t-err", "Essaie autrement");
    await inner.afterTurn("t-err", "u-err");
    // The follow-up started immediately (turning status to running), yet `failed` was captured
    // beforehand so the failed turn did NOT settle/clear the fallback quota relief.
    expect(store.getThread("t-err")?.quota?.state).toBe("relief");
    await hub.whenIdle("t-err");
  });

  it("aborts server-side video frame extraction on hub.cancel and skips session.prompt (#368)", async () => {
    const env = setup();
    const { hub, store } = env;
    const tid = mkThread(env, "Bonjour");
    await hub.whenIdle(tid);
    const mp4 = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02,
      0x00, 0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
    ]);
    const ref = hub.attachments.add(mp4, "capture.mp4");
    const agentBefore = agentTexts(store, tid).length;

    let probeStarted!: () => void;
    const probing = new Promise<void>((r) => (probeStarted = r));
    let aborted = false;
    const extractFrame = vi.fn(async () => undefined);
    setVideoBackendForTest({
      hasFfmpeg: async () => true,
      probe: (_file, signal) =>
        new Promise((resolve) => {
          probeStarted();
          signal?.addEventListener(
            "abort",
            () => {
              aborted = true;
              resolve(undefined);
            },
            { once: true },
          );
        }),
      extractFrame,
    });
    try {
      hub.send(tid, "Regarde cette vidéo", undefined, undefined, undefined, undefined, [ref.id]);
      await probing;
      await hub.cancel(tid);
      await hub.whenIdle(tid);
      expect(aborted).toBe(true);
      expect(extractFrame).not.toHaveBeenCalled();
      expect(store.getThread(tid)?.status).toBe("idle");
      expect(agentTexts(store, tid).length).toBe(agentBefore);
    } finally {
      setVideoBackendForTest(null);
    }
  });

  it("preserves pendingHelperReports across parent turn cancel and delivers it after the next turn (#381)", async () => {
    const env = setup();
    const { hub, store } = env;
    const tid = mkThread(env, "Bonjour");
    await hub.whenIdle(tid);

    const inner = hub as unknown as {
      pendingHelperReports: Map<string, string>;
      goOn: (threadId: string, cancelled: boolean, failed: boolean, atOnce: boolean) => void;
    };
    const report = "Rapport complet de l'agent d'appoint.";
    inner.pendingHelperReports.set(tid, report);

    // 1. Cancelling the parent turn (and running goOn with cancelled=true) must NOT drop the report.
    await hub.cancel(tid);
    inner.goOn(tid, true, false, false);
    expect(inner.pendingHelperReports.get(tid)).toBe(report);
    expect(
      store
        .listItems(tid)
        .some((i) => i.kind === "user" && i.from === "threads" && i.text === report),
    ).toBe(false);

    // 2. If a new helper is active on the parent, goOn() must NOT launch the parent alongside it;
    //    when the second helper finishes, tellHelped() concatenates both reports cleanly.
    const helper2 = hub.createThread({
      projectId: env.projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Étape 2",
      parentId: tid,
      role: "helper",
    });
    store.updateThread(tid, { helper: helper2 });
    inner.goOn(tid, false, false, false);
    expect(inner.pendingHelperReports.get(tid)).toBe(report);
    expect(store.getThread(tid)?.status).toBe("idle");

    const tellHelped = (
      hub as unknown as { tellHelped: (threadId: string, text: string) => void }
    ).tellHelped.bind(hub);
    const report2 = "Rapport du second agent d'appoint.";
    // Calling tellHelped while helper2 is still active appends instead of overwriting.
    tellHelped(tid, report2);
    expect(inner.pendingHelperReports.get(tid)).toBe(`${report}\n\n${report2}`);

    await hub.whenIdle(helper2);
    // 3. When helper2 finishes, helperEnded clears helper and tellHelped delivers all kept reports together.
    await hub.whenIdle(tid);
    expect(inner.pendingHelperReports.has(tid)).toBe(false);
    expect(
      store
        .listItems(tid)
        .some(
          (i) =>
            i.kind === "user" &&
            i.from === "threads" &&
            i.text.includes(report) &&
            i.text.includes(report2),
        ),
    ).toBe(true);
  });

  it("clears archived helper suspension and drains pendingHelperReports before sendAutoResume on releaseMission", async () => {
    const env = setup();
    const { hub, store } = env;
    const tid = mkThread(env, "Bonjour");
    await hub.whenIdle(tid);
    const helper = hub.createThread({
      projectId: env.projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Sous-tâche",
      parentId: tid,
      role: "helper",
    });
    await hub.whenIdle(helper);
    const marker = {
      id: "hold-1",
      at: Date.now(),
      state: "confirmed" as const,
      resume: "turn" as const,
    };
    store.updateThread(tid, { suspension: marker });
    store.updateThread(helper, { archived: true, suspension: marker });

    const inner = hub as unknown as {
      pendingHelperReports: Map<string, string>;
      releaseMission: (t: ReturnType<Store["getThread"]>) => void;
    };
    const report = "Rapport en attente avant reprise.";
    inner.pendingHelperReports.set(tid, report);

    inner.releaseMission(store.getThread(tid)!);
    await hub.whenIdle(tid);

    expect(store.getThread(tid)?.suspension).toBeUndefined();
    expect(store.getThread(helper)?.suspension).toBeUndefined();
    expect(inner.pendingHelperReports.has(tid)).toBe(false);
    expect(
      store
        .listItems(tid)
        .some((i) => i.kind === "user" && i.from === "threads" && i.text.includes(report)),
    ).toBe(true);
    expect(store.listItems(tid).some((i) => i.kind === "user" && i.text.includes("reprends"))).toBe(
      false,
    );
  });

  it("auto-allows confirmWithUser on switch to full mode and clears waiting status when permission/form signals abort (#393)", async () => {
    const env = setup();
    const { hub, store } = env;
    const tid = mkThread(env, "Bonjour");
    await hub.whenIdle(tid);
    hub.setPermissionMode(tid, "supervised");

    const perms = (
      hub as unknown as {
        permissions: {
          confirmWithUser: (
            threadId: string,
            title: string,
            signal?: AbortSignal,
          ) => Promise<boolean>;
          requestPermission: (
            threadId: string,
            request: unknown,
            signal: AbortSignal,
          ) => Promise<unknown>;
          requestForm: (
            threadId: string,
            request: unknown,
            signal: AbortSignal,
          ) => Promise<unknown>;
        };
        turns: Map<string, Promise<void>>;
      }
    ).permissions;

    // 1. confirmWithUser auto-approves when switching the thread to full access.
    const confirmed = perms.confirmWithUser(tid, "Ouvrir la PR test");
    expect(store.getThread(tid)?.status).toBe("waiting");
    hub.setPermissionMode(tid, "full");
    expect(await confirmed).toBe(true);
    expect(store.getThread(tid)?.status).toBe("idle");

    // 2. requestPermission with already-aborted signal returns cancelled immediately.
    hub.setPermissionMode(tid, "supervised");
    const preAborted = new AbortController();
    preAborted.abort();
    expect(
      await perms.requestPermission(
        tid,
        {
          sessionId: "s1",
          toolCall: { toolCallId: "tc-0", title: "Already aborted", kind: "execute" },
          options: [{ optionId: "allow", name: "Autoriser", kind: "allow_once" }],
        },
        preAborted.signal,
      ),
    ).toEqual({ outcome: { outcome: "cancelled" } });
    expect(store.getThread(tid)?.status).toBe("idle");

    // 3. requestPermission aborted via signal (e.g. $/cancel_request) leaves waiting status.
    const turns = (hub as unknown as { turns: Map<string, Promise<void>> }).turns;
    const fakeTurn = new Promise<void>(() => undefined);
    turns.set(tid, fakeTurn);
    try {
      const permAc = new AbortController();
      const permPromise = perms.requestPermission(
        tid,
        {
          sessionId: "s1",
          toolCall: { toolCallId: "tc-1", title: "Run shell", kind: "execute" },
          options: [
            { optionId: "allow", name: "Autoriser", kind: "allow_once" },
            { optionId: "reject", name: "Refuser", kind: "reject_once" },
          ],
        },
        permAc.signal,
      );
      expect(store.getThread(tid)?.status).toBe("waiting");
      permAc.abort();
      await permPromise;
      expect(store.getThread(tid)?.status).toBe("running");

      // 4. requestForm aborted via signal also leaves waiting status.
      const formAc = new AbortController();
      const formPromise = perms.requestForm(
        tid,
        {
          mode: "form",
          message: "Choisis une option",
          requestedSchema: {
            type: "object",
            properties: {
              q: {
                type: "string",
                oneOf: [
                  { const: "A", title: "Option A" },
                  { const: "B", title: "Option B" },
                ],
              },
            },
          },
        },
        formAc.signal,
      );
      expect(store.getThread(tid)?.status).toBe("waiting");
      formAc.abort();
      await formPromise;
      expect(store.getThread(tid)?.status).toBe("running");
    } finally {
      turns.delete(tid);
      store.updateThread(tid, { status: "idle" });
    }
  });

  it("acknowledges thread.send/setArchived requestIds, relays uncorrelated setArchived failures to other clients, and drains coordinator queues after archive (#365, #379, #387)", async () => {
    const env = setup();
    const { hub, store, projectId, client } = env;

    // 1. thread.send with requestId replies `done` on success and on duplicate sendId (#365).
    const tid = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Premier tour",
    });
    await hub.whenIdle(tid);
    await hub.handle(client, {
      type: "thread.send",
      requestId: "req-send-1",
      threadId: tid,
      text: "Deuxième tour",
      sendId: "dup-send-1",
    });
    expect(client.messages.some((m) => m.type === "done" && m.requestId === "req-send-1")).toBe(
      true,
    );
    await hub.whenIdle(tid);
    // Replaying the same sendId with a requestId still replies `done` without duplicating the item.
    await hub.handle(client, {
      type: "thread.send",
      requestId: "req-send-dup",
      threadId: tid,
      text: "Deuxième tour",
      sendId: "dup-send-1",
    });
    expect(client.messages.some((m) => m.type === "done" && m.requestId === "req-send-dup")).toBe(
      true,
    );
    expect(
      store.listItems(tid).filter((i) => i.kind === "user" && i.text === "Deuxième tour"),
    ).toHaveLength(1);

    // 2. Uncorrelated thread.setArchived failure relays ONLY when the requesting socket disconnected
    //    and ONLY to another socket of the same device (#379).
    const coordId = hub.openCoordinator(projectId, "demo");
    const disconnected = new TestClient();
    const sameDevice = new TestClient();
    const otherDevice = new TestClient("phone-2");
    const dropSame = hub.connect(sameDevice);
    const dropOther = hub.connect(otherDevice);
    try {
      await expect(
        hub.handle(disconnected, {
          type: "thread.setArchived",
          threadId: coordId,
          archived: true,
        }),
      ).rejects.toThrow("Le coordinateur ne se résout pas");
      expect(
        sameDevice.messages.some(
          (m) => m.type === "error" && m.message.includes("Le coordinateur ne se résout pas"),
        ),
      ).toBe(true);
      expect(otherDevice.messages.some((m) => m.type === "error")).toBe(false);
    } finally {
      dropSame();
      dropOther();
    }

    // 3. Correlated thread.setArchived replies `done` on success (#379).
    await hub.handle(client, {
      type: "thread.setArchived",
      requestId: "req-arch-1",
      threadId: tid,
      archived: true,
    });
    expect(client.messages.some((m) => m.type === "done" && m.requestId === "req-arch-1")).toBe(
      true,
    );
    expect(store.getThread(tid)?.archived).toBe(true);

    // 4. Archiving a coordinator with a queued message while the project is PAUSED keeps the queue
    //    until unpaused, then drains it on unpause; unpaused archive drains immediately (#387).
    await hub.handle(client, { type: "project.setPaused", projectId, paused: true });
    store.updateThread(coordId, {
      queue: [{ id: "q-paused", text: "Après pause", at: Date.now() }],
    });
    await hub.handle(client, {
      type: "coordinator.archive",
      requestId: "req-coord-arch-paused",
      projectId,
    });
    const pausedCoord = store
      .listThreads()
      .find((t) => t.projectId === projectId && t.kind === "coordinator")!;
    expect(pausedCoord.id).not.toBe(coordId);
    expect(store.getThread(pausedCoord.id)?.queue?.map((m) => m.text)).toEqual(["Après pause"]);
    expect(store.listItems(pausedCoord.id)).toEqual([]);

    // Unpausing immediately drains the inherited queue onto the new coordinator.
    await hub.handle(client, { type: "project.setPaused", projectId, paused: false });
    expect(store.getThread(pausedCoord.id)?.queue ?? []).toEqual([]);
    expect(
      store.listItems(pausedCoord.id).some((i) => i.kind === "user" && i.text === "Après pause"),
    ).toBe(true);
    await hub.cancel(pausedCoord.id);

    // Archiving an unpaused coordinator drains its inherited queue immediately.
    store.updateThread(pausedCoord.id, {
      queue: [{ id: "q1", text: "Message en attente", at: Date.now() }],
    });
    await hub.handle(client, {
      type: "coordinator.archive",
      requestId: "req-coord-arch",
      projectId,
    });
    const nextCoord = store
      .listThreads()
      .find((t) => t.projectId === projectId && t.kind === "coordinator")!;
    expect(nextCoord.id).not.toBe(pausedCoord.id);
    expect(store.getThread(nextCoord.id)?.queue ?? []).toEqual([]);
    expect(
      store
        .listItems(nextCoord.id)
        .some((i) => i.kind === "user" && i.text === "Message en attente"),
    ).toBe(true);
    await hub.cancel(nextCoord.id);
  });
});
