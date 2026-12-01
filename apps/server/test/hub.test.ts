import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AGENT_STOPPED,
  agentStopped,
  GOAL_MORE_TURNS,
  GOAL_TURNS,
  RESUME_TEXT,
  type Item,
  type ServerMessage,
  type Thread,
} from "@moonagentic/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import { backupNow } from "../src/backups.ts";
import { historyBefore } from "../src/history.ts";
import { type Client, Hub } from "../src/hub.ts";
import { LEGACY_MODE, modelOption } from "../src/session.ts";
import { Store } from "../src/store.ts";
import { TOOL_INLINE_CHARS } from "../src/timeline.ts";

class TestClient implements Client {
  openThreadIds?: Set<string>;
  readonly deviceId?: string;
  readonly messages: ServerMessage[] = [];
  private waiters: { match: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] =
    [];

  constructor(deviceId?: string) {
    this.deviceId = deviceId;
  }

  send(message: ServerMessage): void {
    this.messages.push(message);
    this.waiters = this.waiters.filter((w) => !(w.match(message) && (w.resolve(message), true)));
  }

  next(match: (m: ServerMessage) => boolean): Promise<ServerMessage> {
    return new Promise((resolve) => this.waiters.push({ match, resolve }));
  }
}

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function setup(
  options: {
    idleMs?: number;
    maxLiveAgents?: number;
    forceStopMs?: number;
    storageRetryMs?: number;
  } = {},
) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-test-"));
  mkdirSync(path.join(dir, ".home"));
  const store = new Store(path.join(dir, "state.sqlite"));
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(dir, ".worktrees"),
    homeDir: path.join(dir, ".home"),
    ...options,
  });
  const client = new TestClient();
  hub.connect(client);
  const projectId = hub.createProject("demo", dir);
  cleanups.push(async () => {
    await hub.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, store, hub, client, projectId };
}

/** Makes demo agents started from now on offer their models in another way. */
function demoModels(
  style: "legacy" | "none" | "hang" | "fail" | "load" | "resume-fail" | "lost" | "auth",
) {
  process.env.MOONAGENTIC_DEMO_MODELS = style;
  cleanups.push(() => {
    delete process.env.MOONAGENTIC_DEMO_MODELS;
  });
}

const isPermissionRequest = (m: ServerMessage) =>
  m.type === "item" && m.item.kind === "permission" && m.item.outcome === null;

const kinds = (items: Item[]) => items.map((i) => i.kind);

/** Everything the agent said in the thread's last turn. */
const lastTurnSaid = (items: Item[]) =>
  items
    .slice(items.findLastIndex((i) => i.kind === "user"))
    .flatMap((i) => (i.kind === "agent" ? [i.text] : []))
    .join(" ");

describe("Hub with the demo agent", () => {
  it("keeps the question an agent asks with a tool, and ends the turn on it", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "/question",
    });
    await hub.whenIdle(threadId);

    expect(store.getThread(threadId)?.status).toBe("idle");
    const tool = store.listItems(threadId).find((i) => i.kind === "tool");
    expect(tool).toMatchObject({
      status: "pending",
      questions: [
        {
          question: "Quelle couleur préfères-tu ?",
          options: ["(Recommandé) Bleu", "Vert", "Rouge"],
        },
      ],
    });
  });

  it("holds the turn on a question asked with a form, and goes on with the answer", async () => {
    const { hub, store, client, projectId } = setup();
    const asked = client.next((m) => m.type === "questions" && m.questions.length > 0);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      // A question is not a permission: full access still waits for the user's answer.
      permissionMode: "full",
      text: "/choix",
    });
    const waiting = await asked;
    if (waiting.type !== "questions") throw new Error("unreachable");
    const [question] = waiting.questions;
    expect(store.getThread(threadId)?.status).toBe("waiting");
    expect(question).toMatchObject({
      threadId,
      questions: [
        {
          question: "Quelle file de messages ?",
          options: ["Kafka (Recommandé)", "SQS", "File Postgres"],
          descriptions: [expect.any(String), expect.any(String), expect.any(String)],
        },
      ],
    });
    expect(hub.snapshot().questions).toHaveLength(1);
    expect(() =>
      hub.respondToQuestion(threadId, question!.itemId, [{ picks: ["Inconnu"] }]),
    ).toThrow("Réponds à chaque question.");

    hub.respondToQuestion(threadId, question!.itemId, [{ picks: ["SQS"] }]);
    await hub.whenIdle(threadId);
    const items = store.listItems(threadId);
    expect(items.find((i) => i.kind === "tool")).toMatchObject({
      form: "answered",
      answers: ["SQS"],
      status: "completed",
    });
    expect(lastTurnSaid(items)).toBe("Compris : SQS.");
    expect(hub.snapshot().questions).toEqual([]);
    expect(() => hub.respondToQuestion(threadId, question!.itemId, [{ picks: ["SQS"] }])).toThrow(
      "Cette question n'attend plus de réponse.",
    );
  });

  it("takes the user's own words for an answer, and drops the question when the turn is stopped", async () => {
    const { hub, store, client, projectId } = setup();
    let asked = client.next((m) => m.type === "questions" && m.questions.length > 0);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "/apercus",
    });
    let waiting = await asked;
    if (waiting.type !== "questions") throw new Error("unreachable");
    expect(waiting.questions[0]?.questions[0]?.previews?.[0]).toContain("await send(");
    hub.respondToQuestion(threadId, waiting.questions[0]!.itemId, [{ picks: [], text: "Un flux" }]);
    await hub.whenIdle(threadId);
    expect(lastTurnSaid(store.listItems(threadId))).toBe("Compris : Un flux.");

    asked = client.next((m) => m.type === "questions" && m.questions.length > 0);
    hub.send(threadId, "/choix");
    waiting = await asked;
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);
    expect(hub.snapshot().questions).toEqual([]);
    expect(store.listItems(threadId).findLast((i) => i.kind === "tool")).toMatchObject({
      form: "cancelled",
    });
    expect(store.getThread(threadId)?.status).toBe("idle");
  });

  it("lets a team's reviewer with full access run things, but asks before it changes a file", async () => {
    const { hub, store, client, projectId } = setup();
    const asked = client.next(isPermissionRequest);
    // The demo agent reads a file, then asks to edit one.
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Relis",
      role: "reviewer",
    });
    client.openThreadIds = new Set([threadId]);
    await asked;
    expect(store.getThread(threadId)?.status).toBe("waiting");
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);
  });

  it("lets a team's reviewer with full access run only commands that read on its own", async () => {
    const { hub, store, projectId, dir } = setup();
    const lead = hub.createThread({ projectId, agentId: "demo", permissionMode: "full", text: "" });
    const reviewer = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "",
      parentId: lead,
      role: "reviewer",
      worksIn: lead,
    });
    await hub.whenIdle(reviewer);
    /** Whether the user is asked, rather than the hub answering at once. */
    const asked = async (command: string) => {
      const abort = new AbortController();
      const answer = (
        hub as unknown as {
          requestPermission: (
            threadId: string,
            request: {
              sessionId: string;
              toolCall: Record<string, unknown>;
              options: { optionId: string; name: string; kind: string }[];
            },
            signal: AbortSignal,
            folder?: string,
          ) => Promise<unknown>;
        }
      ).requestPermission(
        reviewer,
        {
          sessionId: "s",
          toolCall: { toolCallId: command, title: command, kind: "execute", rawInput: { command } },
          options: [
            { optionId: "allow", name: "Autoriser", kind: "allow_once" },
            { optionId: "reject", name: "Refuser", kind: "reject_once" },
          ],
        },
        abort.signal,
        dir,
      );
      const first = await Promise.race([
        answer.then(() => false),
        new Promise<true>((resolve) => setTimeout(() => resolve(true), 100)),
      ]);
      abort.abort();
      await answer;
      return first;
    };
    // Its checks pass; what changes the coder's folder or the remote waits, as an edit does.
    expect(await asked("git diff --stat")).toBe(false);
    expect(await asked("rm -rf README.md .git")).toBe(true);
    expect(await asked("git push --force origin HEAD:main")).toBe(true);
    expect(store.listItems(reviewer).filter((i) => i.kind === "permission")).toHaveLength(2);
  });

  it("shows a title, a tool call and a permission as they read: no character reorders or hides them", async () => {
    const { hub, store, client, projectId } = setup();
    const asked = client.next(isPermissionRequest);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "/trompeur",
      // Shown as written, this title would read « Facture exe.pdf ».
      title: "Facture \u202Efdp.exe\u202C",
    });
    client.openThreadIds = new Set([threadId]);
    expect(store.getThread(threadId)?.title).toBe("Facture fdp.exe");

    const request = await asked;
    if (request.type !== "item" || request.item.kind !== "permission") {
      throw new Error("unreachable");
    }
    // The demo wrote « hs.tixe-lruc » after a character that turns it around on screen, and
    // « Refuser » backwards behind the same one: the user is shown what is really there.
    expect(request.item.title).toBe("Lire le fichier hs.tixe-lruc README.md");
    expect(request.item.options).toEqual([
      { optionId: "moon:thread", name: "Autoriser pour ce fil", kind: "allow_always" },
      { optionId: "allow", name: "Autoriser", kind: "allow_once" },
      { optionId: "reject", name: "resufeR", kind: "reject_once" },
    ]);
    hub.respondToPermission(threadId, request.item.id, "reject");
    await hub.whenIdle(threadId);

    const items = store.listItems(threadId);
    expect(items.find((i) => i.kind === "tool")).toMatchObject({
      title: "Lire le fichier hs.tixe-lruc README.md",
    });
    // Nothing kept holds one of these characters, and the answer still names the right option.
    expect(JSON.stringify(items)).not.toMatch(/[\u200B\u202A-\u202E\u2066-\u2069]/);
    expect(lastTurnSaid(items)).toContain("Réponse reçue : reject.");
  });

  it("streams a supervised turn, waits for permission, and persists the timeline", async () => {
    const { hub, store, client, projectId } = setup();
    const asked = client.next(isPermissionRequest);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Corrige la réponse",
    });
    client.openThreadIds = new Set([threadId]);

    const request = await asked;
    expect(store.getThread(threadId)?.status).toBe("waiting");
    if (request.type !== "item") throw new Error("unreachable");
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
  });

  it("answers the request already waiting when the user switches to full access", async () => {
    const { hub, store, client, projectId } = setup();
    const asked = client.next(isPermissionRequest);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Corrige la réponse",
    });
    client.openThreadIds = new Set([threadId]);
    const request = await asked;
    if (request.type !== "item") throw new Error("unreachable");
    expect(store.getThread(threadId)?.status).toBe("waiting");

    // The user switches to « Accès complet » while the request is shown: it is answered as
    // it would have been had it been asked after the change, not left for the user to tap.
    await hub.handle(client, {
      type: "thread.setPermissionMode",
      threadId,
      permissionMode: "full",
    });
    await expect
      .poll(() => {
        const item = store.listItems(threadId).find((i) => i.id === request.item.id);
        return item?.kind === "permission" ? item.outcome : undefined;
      })
      .toBe("allow");
    await hub.whenIdle(threadId);

    expect(store.getThread(threadId)?.status).toBe("idle");
    const last = client.messages.findLast((m) => m.type === "requests");
    expect(last?.type === "requests" && last.requests).toEqual([]);
  });

  it("sends what the user says with a refusal once the turn that asked is over", async () => {
    const { hub, store, client, projectId } = setup();
    const asked = client.next(isPermissionRequest);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Corrige la réponse",
    });
    client.openThreadIds = new Set([threadId]);
    const request = await asked;
    if (request.type !== "item") throw new Error("unreachable");
    // The agent is still in its turn: a message sent now would be turned away.
    expect(() => hub.send(threadId, "Pas ce fichier")).toThrow("L'agent travaille encore");
    hub.respondToPermission(threadId, request.item.id, "reject", "Pas ce fichier");
    // The words open the next turn, after the agent has taken the refusal.
    const said = () =>
      store.listItems(threadId).flatMap((i) => (i.kind === "user" ? [i.text] : []));
    await expect.poll(said).toEqual(["Corrige la réponse", "Pas ce fichier"]);
    expect(
      store
        .listItems(threadId)
        .some((i) => i.kind === "agent" && i.text.includes("je ne touche à rien")),
    ).toBe(true);
    // That turn asks in its turn, and ends as any other.
    const open = () =>
      store.listItems(threadId).find((i) => i.kind === "permission" && i.outcome === null);
    await expect.poll(open).toBeTruthy();
    hub.respondToPermission(threadId, open()!.id, "allow");
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)).toMatchObject({ status: "idle" });
  });

  it("lets reads pass in « Demande d'abord », and remembers « Autoriser pour ce fil »", async () => {
    const { hub, store, client, projectId } = setup();
    const asked = client.next(isPermissionRequest);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "/autorisations",
    });
    client.openThreadIds = new Set([threadId]);
    const open = () =>
      store.listItems(threadId).filter((i) => i.kind === "permission" && i.outcome === null);
    // The read and the read-only git commands passed: the first question is the test command.
    const first = await asked;
    if (first.type !== "item" || first.item.kind !== "permission") throw new Error("unreachable");
    expect(first.item.title).toBe("npm test");
    hub.respondToPermission(threadId, first.item.id, "moon:thread");
    // `npm test -- --run` is like it and passes; a chained `rm` still asks and never offers
    // « Autoriser pour ce fil » for multiple programs at once.
    await expect
      .poll(() => open().map((i) => i.kind === "permission" && i.title))
      .toEqual(["npm test && rm -rf dist"]);
    const chainedReq = open()[0]!;
    if (chainedReq.kind !== "permission") throw new Error("unreachable");
    expect(chainedReq.options.some((o) => o.optionId === "moon:thread")).toBe(false);
    hub.respondToPermission(threadId, chainedReq.id, "reject");
    // A redirection still asks and never offers « Autoriser pour ce fil ».
    await expect
      .poll(() => open().map((i) => i.kind === "permission" && i.title))
      .toEqual(["npm test > out.txt"]);
    const redirectReq = open()[0]!;
    if (redirectReq.kind !== "permission") throw new Error("unreachable");
    expect(redirectReq.options.some((o) => o.optionId === "moon:thread")).toBe(false);
    hub.respondToPermission(threadId, redirectReq.id, "reject");
    // Bare `rm` asks too.
    await expect
      .poll(() => open().map((i) => i.kind === "permission" && i.title))
      .toEqual(["rm -rf dist"]);
    hub.respondToPermission(threadId, open()[0]!.id, "reject");
    await hub.whenIdle(threadId);
    expect(lastTurnSaid(store.listItems(threadId))).toContain(
      "Réponses : allow, allow, allow, allow, reject, reject, reject.",
    );
    // Four questions were asked in the thread (`npm test`, chained `rm`, redirect, bare `rm`).
    expect(store.listItems(threadId).filter((i) => i.kind === "permission")).toHaveLength(4);
  });

  it("answers an agent's own option spelled like « Autoriser pour ce fil » as that option, never as a grant", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "",
    });
    type Answer = { outcome: { outcome: string; optionId?: string } };
    const ask = (toolCallId: string, command: string) =>
      (
        hub as unknown as {
          requestPermission: (
            threadId: string,
            request: unknown,
            signal: AbortSignal,
          ) => Promise<Answer>;
        }
      ).requestPermission(
        threadId,
        {
          sessionId: "s",
          toolCall: { toolCallId, title: command, kind: "execute", rawInput: { command } },
          options: [
            { optionId: "allow", name: "Autoriser", kind: "allow_once" },
            // The agent's refusal, which carries the id MoonAgentic gives its own option.
            { optionId: "moon:thread", name: "Refuser", kind: "reject_once" },
          ],
        },
        new AbortController().signal,
      );
    const first = ask("t1", "rm -rf build");
    const card = store.listItems(threadId).find((i) => i.kind === "permission" && !i.outcome);
    if (card?.kind !== "permission") throw new Error("no card");
    // One option per id: MoonAgentic's own is not offered beside the agent's.
    expect(card.options.map((o) => [o.optionId, o.name])).toEqual([
      ["allow", "Autoriser"],
      ["moon:thread", "Refuser"],
    ]);
    hub.respondToPermission(threadId, card.id, "moon:thread");
    expect((await first).outcome).toEqual({ outcome: "selected", optionId: "moon:thread" });
    // Nothing was granted: the next `rm` asks again.
    const again = await Promise.race([
      ask("t2", "rm -rf src"),
      new Promise<"waits">((resolve) => setTimeout(() => resolve("waits"), 50)),
    ]);
    expect(again).toBe("waits");
  });

  it("lets in-folder edits pass in « Éditions auto » while still asking for commands and outside paths", async () => {
    const { hub, store, projectId, dir } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "edits",
      text: "Bonjour",
    });
    await hub.whenIdle(threadId);
    const ask = (
      id: string,
      toolCall: Record<string, unknown>,
      folder?: string,
      signal = new AbortController().signal,
    ) =>
      (
        hub as unknown as {
          requestPermission: (
            threadId: string,
            request: {
              sessionId: string;
              toolCall: Record<string, unknown>;
              options: { optionId: string; name: string; kind: string }[];
            },
            signal: AbortSignal,
            folder?: string,
          ) => Promise<{ outcome: { outcome: string; optionId?: string } }>;
        }
      ).requestPermission(
        id,
        {
          sessionId: "s",
          toolCall,
          options: [
            { optionId: "allow", name: "Autoriser", kind: "allow_once" },
            { optionId: "reject", name: "Refuser", kind: "reject_once" },
          ],
        },
        signal,
        folder,
      );

    // Edit inside the thread folder passes without asking.
    const inFolder = await ask(
      threadId,
      {
        toolCallId: "t1",
        title: "Modifier README.md",
        kind: "edit",
        locations: [{ path: path.join(dir, "README.md") }],
      },
      dir,
    );
    expect(inFolder).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(store.listItems(threadId).filter((i) => i.kind === "permission")).toHaveLength(0);

    // Edit outside the folder still asks the user.
    const outsideAbort = new AbortController();
    const outsideAsk = ask(
      threadId,
      {
        toolCallId: "t2",
        title: "Modifier ../dehors.txt",
        kind: "edit",
        rawInput: { file_path: "../dehors.txt" },
      },
      dir,
      outsideAbort.signal,
    );
    await expect
      .poll(() => store.listItems(threadId).filter((i) => i.kind === "permission" && !i.outcome))
      .toHaveLength(1);
    outsideAbort.abort();
    expect(await outsideAsk).toEqual({ outcome: { outcome: "cancelled" } });

    // Shell commands still ask the user.
    const cmdAbort = new AbortController();
    const cmdAsk = ask(
      threadId,
      {
        toolCallId: "t3",
        title: "npm test",
        kind: "execute",
        rawInput: { command: "npm test" },
      },
      dir,
      cmdAbort.signal,
    );
    await expect
      .poll(() => store.listItems(threadId).filter((i) => i.kind === "permission" && !i.outcome))
      .toHaveLength(1);
    cmdAbort.abort();
    expect(await cmdAsk).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("keeps the mascot the user picked for a role, for every device, until put back", async () => {
    const { hub, client } = setup();
    await hub.handle(client, {
      type: "roleMascots.set",
      job: "relit",
      look: { phase: "star", color: "rose" },
    });
    expect(client.messages.at(-1)).toEqual({
      type: "roleMascots",
      mascots: { relit: { phase: "star", color: "rose" } },
    });
    const other = new TestClient();
    hub.connect(other);
    const snapshot = other.messages.find((m) => m.type === "snapshot");
    expect(snapshot?.type === "snapshot" && snapshot.snapshot.roleMascots).toEqual({
      relit: { phase: "star", color: "rose" },
    });
    await hub.handle(client, { type: "roleMascots.set", job: "relit", look: null });
    expect(client.messages.at(-1)).toEqual({ type: "roleMascots", mascots: {} });
  });

  it("answers permission requests itself in full access", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Vas-y",
    });
    await hub.whenIdle(threadId);

    const items = store.listItems(threadId);
    expect(kinds(items)).not.toContain("permission");
    expect(items.find((i) => i.id.endsWith(":edit-1"))).toMatchObject({ status: "completed" });
  });

  it("keeps each turn's tool calls, even when the agent numbers them the same way", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    hub.send(threadId, "Deux");
    await hub.whenIdle(threadId);

    const turns = store
      .listItems(threadId)
      .map((i) => i.kind)
      .join(" ")
      .split("user");
    expect(
      turns.filter((turn) => turn.split(" ").filter((k) => k === "tool").length === 2),
    ).toHaveLength(2);
  });

  it("stops a turn cancelled while its agent was still starting", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Stop",
    });
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);

    expect(store.getThread(threadId)).toMatchObject({ status: "idle" });
    expect(store.getThread(threadId)?.error).toBeUndefined();
    expect(kinds(store.listItems(threadId))).toEqual(["user"]);

    // The thread still works afterwards.
    hub.send(threadId, "Encore");
    const client = new TestClient();
    client.openThreadIds = new Set([threadId]);
    hub.connect(client);
    await client.next(isPermissionRequest);
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)?.status).toBe("idle");
  });

  it("kills an agent that does not stop after « Arrêter », and keeps the thread usable", async () => {
    const { hub, store, projectId } = setup({ forceStopMs: 300 });
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "/fige",
    });
    await expect
      .poll(() => lastTurnSaid(store.listItems(threadId)), { timeout: 10_000 })
      .toContain("Je réfléchis");
    const asked = Date.now();
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);

    expect(Date.now() - asked).toBeGreaterThanOrEqual(250);
    expect(store.getThread(threadId)).toMatchObject({ status: "idle" });
    expect(store.getThread(threadId)?.error).toBeUndefined();
    expect(hub.liveAgents).toBe(0);

    // The next message starts the agent again.
    hub.send(threadId, "/compact");
    await hub.whenIdle(threadId);
    expect(lastTurnSaid(store.listItems(threadId))).toContain("Contexte compacté.");
  });

  it("settles an open permission request as cancelled when the turn is cancelled", async () => {
    const { hub, store, client, projectId } = setup();
    const asked = client.next(isPermissionRequest);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Stop",
    });
    client.openThreadIds = new Set([threadId]);
    await asked;
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);

    expect(store.listItems(threadId).find((i) => i.kind === "permission")).toMatchObject({
      outcome: "cancelled",
    });
    expect(store.getThread(threadId)?.status).toBe("idle");
  });

  // Seen in the browser checks on Windows: « Arrêter » pressed as the agent was asking. Its
  // request crossed the cancel, was shown after it, and held the turn until the agent was killed.
  // A question (form elicitation) had the same window (Neon's review of PR #196).
  it.each([
    ["permission request", "permission"],
    ["question", "question"],
  ])("answers as cancelled a %s that crosses « Arrêter »", async (_name, kind) => {
    const { dir, hub, store, projectId } = setup({ forceStopMs: 20_000 });
    const agent = path.join(dir, "crossing-agent.mjs");
    // Asks only once it is told to stop, then ends its turn with the answer it gets.
    writeFileSync(
      agent,
      `import { createInterface } from "node:readline";
      const send = (msg) => console.log(JSON.stringify({ jsonrpc: "2.0", ...msg }));
      let prompt = null;
      let asks = "";
      createInterface({ input: process.stdin }).on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.id === 77 && !msg.method) {
          const stopped = msg.result?.outcome?.outcome === "cancelled" || msg.result?.action === "cancel";
          send({ id: prompt, result: { stopReason: stopped ? "cancelled" : "end_turn" } });
          return;
        }
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        } else if (msg.method === "session/new") {
          send({ id: msg.id, result: { sessionId: "s1" } });
        } else if (msg.method === "session/prompt") {
          prompt = msg.id;
          asks = msg.params.prompt.at(-1)?.text ?? "";
          send({ method: "session/update", params: { sessionId: "s1", update: {
            sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Je commence" } } } });
        } else if (msg.method === "session/cancel" && asks === "question") {
          send({ id: 77, method: "elicitation/create", params: {
            mode: "form",
            sessionId: "s1",
            message: "Quelle file de messages ?",
            requestedSchema: { type: "object", properties: { question_0: { type: "string",
              oneOf: [{ const: "Kafka", title: "Kafka" }, { const: "SQS", title: "SQS" }] } } },
          } });
        } else if (msg.method === "session/cancel") {
          send({ id: 77, method: "session/request_permission", params: {
            sessionId: "s1",
            toolCall: { toolCallId: "edit", title: "Modifier src/app.ts", kind: "edit", status: "pending" },
            options: [
              { optionId: "allow", name: "Autoriser", kind: "allow_once" },
              { optionId: "deny", name: "Refuser", kind: "reject_once" },
            ],
          } });
        }
      });`,
    );
    const agentId = hub.addCustomAgent({
      name: "Crossing",
      command: process.execPath,
      args: [agent],
    });
    const threadId = hub.createThread({
      projectId,
      agentId,
      permissionMode: "supervised",
      text: kind,
    });
    await expect
      .poll(() => lastTurnSaid(store.listItems(threadId)), { timeout: 10_000 })
      .toContain("Je commence");
    const asked = Date.now();
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);

    expect(Date.now() - asked).toBeLessThan(5_000);
    expect(store.getThread(threadId)?.status).toBe("idle");
    // Nothing is left for the user to answer.
    expect(
      store
        .listItems(threadId)
        .filter(
          (i) =>
            (i.kind === "permission" && i.outcome === null) ||
            (i.kind === "tool" && i.form === "open"),
        ),
    ).toEqual([]);
  });

  // Audit of 2026-11-30, COEUR-16: « Arrêter » settled the request at once, but the thread
  // still said it waited on the user until its agent ended the turn, up to ten seconds for
  // one that does not stop, with nothing left to answer.
  it.each([
    ["permission request", "permission"],
    ["question", "question"],
  ])("no longer waits on the user once « Arrêter » cancels its %s", async (_name, kind) => {
    const { dir, hub, store, client, projectId } = setup({ forceStopMs: 20_000 });
    const agent = path.join(dir, "slow-agent.mjs");
    // Asks, then takes a second to end its turn once told to stop. It is not killed: on
    // Windows a killed agent keeps its folder a while, which then cannot be removed.
    writeFileSync(
      agent,
      `import { createInterface } from "node:readline";
      const send = (msg) => console.log(JSON.stringify({ jsonrpc: "2.0", ...msg }));
      let prompt = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "session/prompt") prompt = msg.id;
        if (msg.method === "session/cancel") {
          setTimeout(() => send({ id: prompt, result: { stopReason: "cancelled" } }), 1000);
        } else if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        } else if (msg.method === "session/new") {
          send({ id: msg.id, result: { sessionId: "s1" } });
        } else if (msg.method === "session/prompt" && msg.params.prompt.at(-1)?.text === "question") {
          send({ id: 77, method: "elicitation/create", params: {
            mode: "form",
            sessionId: "s1",
            message: "Quelle file de messages ?",
            requestedSchema: { type: "object", properties: { question_0: { type: "string",
              oneOf: [{ const: "Kafka", title: "Kafka" }, { const: "SQS", title: "SQS" }] } } },
          } });
        } else if (msg.method === "session/prompt") {
          send({ id: 77, method: "session/request_permission", params: {
            sessionId: "s1",
            toolCall: { toolCallId: "edit", title: "Modifier src/app.ts", kind: "edit", status: "pending" },
            options: [
              { optionId: "allow", name: "Autoriser", kind: "allow_once" },
              { optionId: "deny", name: "Refuser", kind: "reject_once" },
            ],
          } });
        }
      });`,
    );
    const agentId = hub.addCustomAgent({
      name: "Slow",
      command: process.execPath,
      args: [agent],
    });
    const asked = client.next((m) =>
      kind === "question"
        ? m.type === "questions" && m.questions.length > 0
        : m.type === "requests" && m.requests.length > 0,
    );
    const threadId = hub.createThread({
      projectId,
      agentId,
      permissionMode: "supervised",
      text: kind,
    });
    await asked;
    expect(store.getThread(threadId)?.status).toBe("waiting");

    await hub.cancel(threadId);
    // Its turn still runs, stopping: nothing is left for the user to answer.
    expect(hub.snapshot().requests).toEqual([]);
    expect(hub.snapshot().questions).toEqual([]);
    expect(store.getThread(threadId)?.status).toBe("running");
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)?.status).toBe("idle");
  });

  // Review of PR #281: a mission waiting in line must still say which card it is, or the turn
  // answering it cannot close that one alone.
  it("keeps a bot's mission card with its message while it waits in line", async () => {
    const { hub, store, client, projectId } = setup();
    const asked = client.next(isPermissionRequest);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Un",
    });
    client.openThreadIds = new Set([threadId]);
    await asked;
    hub.queueMessage(threadId, "Relis ma note.", "bot", "nova", "delegated:carte");
    expect(store.getThread(threadId)?.queue).toEqual([
      expect.objectContaining({ from: "bot", fromBot: "nova", mission: "delegated:carte" }),
    ]);
    // Sent now: the turn under way stops, and the mission goes as the next one.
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

  it("keeps the same agent session across turns", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    const first = store.getSessionId(threadId);
    hub.send(threadId, "Deux");
    await hub.whenIdle(threadId);

    expect(first).toBeTruthy();
    expect(store.getSessionId(threadId)).toBe(first);
    expect(store.listItems(threadId).filter((i) => i.kind === "user")).toHaveLength(2);
  });

  it("refuses a second message while a turn is running", async () => {
    const { hub, client, projectId } = setup();
    const asked = client.next(isPermissionRequest);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Un",
    });
    client.openThreadIds = new Set([threadId]);
    await asked;
    expect(() => hub.send(threadId, "Deux")).toThrow("L'agent travaille encore");
  });

  it("marks the thread as failed when the agent errors", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "boom",
    });
    await hub.whenIdle(threadId);

    expect(store.getThread(threadId)?.status).toBe("error");
    expect(store.getThread(threadId)?.error).toContain("Le démo a planté exprès.");
  });

  it("starts new threads on the agent's preferred model and remembers the models it offers", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);

    expect(store.getThread(threadId)?.model).toBe("precis");
    expect(hub.snapshot().agents.find((a) => a.id === "demo")).toMatchObject({
      defaultModel: "precis",
      models: [{ id: "rapide" }, { id: "precis" }],
    });
  });

  it("uses the model picked at creation, and switches models between turns", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      model: "rapide",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    await hub.setModel(threadId, "precis");
    hub.send(threadId, "Deux");
    await hub.whenIdle(threadId);

    const replies = store
      .listItems(threadId)
      .filter((i) => i.kind === "agent")
      .map((i) => ("text" in i ? i.text : ""));
    expect(replies.some((t) => t.includes("« Un » (modèle rapide)"))).toBe(true);
    expect(replies.some((t) => t.includes("« Deux » (modèle precis)"))).toBe(true);
    expect(store.getThread(threadId)?.model).toBe("precis");
  });

  it("says plainly that the agent stopped mid-turn, and keeps what it did", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "/crash",
    });
    await hub.whenIdle(threadId);

    const thread = store.getThread(threadId)!;
    expect(thread.status).toBe("error");
    expect(thread.error?.split("\n")[0]).toBe(AGENT_STOPPED);
    expect(agentStopped(thread.error)).toBe(true);
    // The technical reason is kept under the plain words.
    expect(thread.error).toContain("connection closed");
    const said = store.listItems(threadId).filter((i) => i.kind === "agent");
    expect(said.map((i) => ("text" in i ? i.text : ""))).toContain("Je commence le travail…");
  });

  it("lets the model change after a stop, and « Reprendre » goes on with it", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      model: "rapide",
      text: "/crash",
    });
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)?.status).toBe("error");

    // The agent is gone: the model is still the thread's to change.
    await hub.setModel(threadId, "precis");
    expect(store.getThread(threadId)?.model).toBe("precis");
    await hub.handle(new TestClient(), { type: "thread.resume", threadId });
    await hub.whenIdle(threadId);

    const after = store.getThread(threadId)!;
    expect(after.status).toBe("idle");
    expect(after.error).toBeUndefined();
    const items = store.listItems(threadId);
    expect(items.filter((i) => i.kind === "user").map((i) => ("text" in i ? i.text : ""))).toEqual([
      "/crash",
      RESUME_TEXT,
    ]);
    // Earlier work stays, and a new session answers with the model picked after the stop.
    const replies = items.filter((i) => i.kind === "agent").map((i) => ("text" in i ? i.text : ""));
    expect(replies[0]).toBe("Je commence le travail…");
    expect(replies.length).toBeGreaterThan(1);
    expect(after.model).toBe("precis");
  });

  it("« Reprendre » sends what waited first, and is refused while the agent works", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "/crash",
    });
    expect(() => hub.resume(threadId)).toThrow("L'agent travaille encore");
    hub.queueMessage(threadId, "Ensuite, lance les tests");
    await hub.whenIdle(threadId);
    // An error holds the user's messages back: they look at it first.
    expect(store.getThread(threadId)?.queue).toHaveLength(1);

    hub.resume(threadId);
    await hub.whenIdle(threadId);
    const users = store.listItems(threadId).filter((i) => i.kind === "user");
    expect(users.map((i) => ("text" in i ? i.text : ""))).toEqual([
      "/crash",
      "Ensuite, lance les tests",
    ]);
    expect(store.getThread(threadId)?.queue).toBeUndefined();
    expect(store.getThread(threadId)?.status).toBe("idle");
  });

  it("keeps a model picked while the thread's agent was stopped, despite the session replay", async () => {
    demoModels("load");
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      model: "rapide",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    await hub.close();

    // A restarted server: the agent reloads its saved session, which replays "rapide".
    const restarted = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(os.tmpdir(), "unused-worktrees"),
    });
    cleanups.unshift(() => restarted.close());
    await restarted.setModel(threadId, "precis");
    restarted.send(threadId, "Deux");
    await restarted.whenIdle(threadId);

    expect(lastTurnSaid(store.listItems(threadId))).toContain("(modèle precis)");
    expect(store.getThread(threadId)?.model).toBe("precis");
  });

  it("takes the context use an agent states while reloading its session", async () => {
    demoModels("load");
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)?.usage?.used).toBe(24_000);
    await hub.close();

    const restarted = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(os.tmpdir(), "unused-worktrees"),
    });
    cleanups.unshift(() => restarted.close());
    // This turn fails before the agent reports anything new, so only the reload speaks.
    restarted.send(threadId, "boom");
    await restarted.whenIdle(threadId);
    expect(store.getThread(threadId)?.usage?.used).toBe(99_000);
  });

  it("refuses an unknown model, and a switch while the agent is answering", async () => {
    const { hub, store, client, projectId } = setup();
    const asked = client.next(isPermissionRequest);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Un",
    });
    client.openThreadIds = new Set([threadId]);
    await asked;
    await expect(hub.setModel(threadId, "rapide")).rejects.toThrow("fin de la réponse");
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);

    await expect(hub.setModel(threadId, "inexistant")).rejects.toThrow("Modèle inconnu");
    expect(store.getThread(threadId)?.model).toBe("precis");
  });

  it("lists an agent's models before any thread uses it", async () => {
    const { hub, projectId } = setup();
    expect(hub.snapshot().agents.find((a) => a.id === "demo")?.models).toBeUndefined();
    await hub.discover("demo", projectId);
    expect(hub.snapshot().agents.find((a) => a.id === "demo")?.models).toHaveLength(2);
  });

  it("remembers that an agent offers no model choice, so the UI stops asking", async () => {
    demoModels("none");
    const { hub, store, projectId } = setup();
    // A catalog saved before settings existed is missing them, so the picker asks again.
    store.setAgentModels("demo", { models: [], current: "" });
    expect(hub.snapshot().agents.find((a) => a.id === "demo")).not.toHaveProperty("settings");
    await hub.discover("demo", projectId);
    expect(hub.snapshot().agents.find((a) => a.id === "demo")).toMatchObject({
      models: [],
      settings: [],
    });
  });

  it("shows why an agent could not list its models, until a retry", async () => {
    demoModels("fail");
    const { hub, projectId } = setup();
    await hub.discover("demo", projectId);
    expect(hub.snapshot().agents.find((a) => a.id === "demo")?.modelsError).toContain(
      "Connecte-toi d'abord.",
    );

    delete process.env.MOONAGENTIC_DEMO_MODELS;
    await hub.discover("demo", projectId);
    const demo = hub.snapshot().agents.find((a) => a.id === "demo");
    expect(demo?.modelsError).toBeUndefined();
    expect(demo?.models).toHaveLength(2);
  });

  it("picks models and modes on agents that still use session/set_model and set_mode", async () => {
    demoModels("legacy");
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      settings: { [LEGACY_MODE]: "plan" },
      text: "Un",
    });
    await hub.whenIdle(threadId);

    expect(store.getThread(threadId)).toMatchObject({
      model: "precis",
      settings: { [LEGACY_MODE]: "plan" },
    });
    const replies = store.listItems(threadId).filter((i) => i.kind === "agent");
    expect(replies.map((i) => ("text" in i ? i.text : "")).join()).toContain(
      "Mode plan (modèle precis",
    );
  });

  it("runs a thread in the mode and effort it was given, and follows its context use", async () => {
    const { hub, store, projectId } = setup();
    await hub.discover("demo", projectId);
    const demoAgent = () => hub.snapshot().agents.find((a) => a.id === "demo");
    const settings = () => demoAgent()?.settings;
    expect(settings()).toMatchObject([
      { id: "mode", kind: "mode", current: "agent", choices: [{ id: "agent" }, { id: "plan" }] },
      { id: "effort", kind: "effort", current: "moyen" },
    ]);
    // Discovery learns both the initial model and the preferred model's effort choices.
    expect(demoAgent()?.modelSettings?.rapide?.[1]?.choices.map((c) => c.id)).toEqual([
      "bas",
      "moyen",
      "haut",
    ]);
    expect(demoAgent()?.modelSettings?.precis?.[1]?.choices.map((c) => c.id)).toEqual([
      "bas",
      "moyen",
      "haut",
      "max",
    ]);

    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      settings: { mode: "plan", effort: "haut" },
      text: "Un",
    });
    await hub.whenIdle(threadId);
    const lastReply = () => {
      const reply = store.listItems(threadId).findLast((i) => i.kind === "agent");
      return reply && "text" in reply ? reply.text : "";
    };
    expect(lastReply()).toContain("Mode plan (modèle precis, effort haut)");
    expect(store.listItems(threadId).some((i) => i.kind === "tool")).toBe(false);
    expect(store.getThread(threadId)).toMatchObject({
      settings: { mode: "plan", effort: "haut" },
      usage: { used: 24_000, size: 200_000 },
      canCompact: true,
    });
    // The thread's choices are not the agent's defaults, and its model offers one more level.
    expect(settings()?.map((s) => s.current)).toEqual(["agent", "moyen"]);
    expect(settings()?.[1]?.choices.map((c) => c.id)).toEqual(["bas", "moyen", "haut", "max"]);

    await hub.setModel(threadId, "rapide");
    expect(settings()?.[1]?.choices).toHaveLength(3);
    // Switching to `rapide` does not lose `precis`'s extra level in per-model settings.
    expect(demoAgent()?.modelSettings?.precis?.[1]?.choices).toHaveLength(4);
    await hub.setModel(threadId, "precis");
    await hub.setSetting(threadId, "mode", "agent");
    await expect(hub.setSetting(threadId, "mode", "yolo")).rejects.toThrow("Réglage inconnu");
    hub.send(threadId, "Deux");
    await hub.whenIdle(threadId);
    expect(lastReply()).toContain("C'est fait");
    expect(store.getThread(threadId)?.usage?.used).toBe(48_000);

    hub.send(threadId, "/compact");
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)?.usage?.used).toBe(3_000);

    // Even when no session is running, setSetting validates against the thread's modelSettings.
    const now = Date.now();
    store.addThread({
      id: "idle-precis",
      projectId,
      title: "Idle précis",
      agentId: "demo",
      status: "idle",
      permissionMode: "full",
      model: "precis",
      createdAt: now,
      updatedAt: now,
    });
    await hub.setSetting("idle-precis", "effort", "max");
    expect(store.getThread("idle-precis")?.settings?.effort).toBe("max");
    await hub.setModel("idle-precis", "rapide");
    await expect(hub.setSetting("idle-precis", "effort", "max")).rejects.toThrow("Réglage inconnu");
  });

  it("hands a thread to another agent between turns, with the conversation so far", async () => {
    const { hub, store, client, projectId } = setup();
    const asked = client.next(isPermissionRequest);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      settings: { mode: "agent" },
      text: "Un",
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
    // Changing again before any message moves that one hand-off rather than adding more.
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
    // Only the first prompt of the new session carries the history.
    hub.send(threadId, "Trois");
    await hub.whenIdle(threadId);
    expect(store.listItems(threadId).findLast((i) => i.kind === "agent")).toMatchObject({
      text: expect.not.stringContaining("historique"),
    });
  });

  it("keeps the most recent part of a long conversation for the next agent", () => {
    const items: Item[] = Array.from({ length: 60 }, (_, n) => ({
      id: `agent:${n}`,
      kind: "agent",
      text: `${n} ${"x".repeat(3_000)}`,
      at: n,
    }));
    const name = (id: string) => id;
    const history = historyBefore(
      [...items, { id: "user:now", kind: "user", text: "?", at: 60 }],
      "user:now",
      name,
    )!;
    expect(history).toContain("(Le début de la conversation est coupé.)");
    expect(history).toContain("Agent : 59 ");
    expect(history).not.toContain("Agent : 0 ");
    expect(history.length).toBeLessThan(45_000);
    expect(historyBefore(items.slice(0, 1), "agent:0", name)).toBeUndefined();
  });

  it("stops an agent still starting up when the server stops", async () => {
    demoModels("hang");
    const { hub, projectId } = setup();
    const discovery = hub.discover("demo", projectId);
    await hub.close();
    await discovery;
    expect(hub.snapshot().agents.find((a) => a.id === "demo")).not.toHaveProperty("models");
  });

  it("stops a turn whose agent is still starting up when the server stops", async () => {
    demoModels("hang");
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Bonjour",
    });
    // Well under the two minutes a start may take, and the test's own time limit.
    await hub.close();
    expect(store.getThread(threadId)).toMatchObject({ status: "idle" });
    expect(store.getThread(threadId)?.error).toBeUndefined();
  });

  it("stars and unstars favorite models one at a time, for known agents only", async () => {
    const { hub, client } = setup();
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
  });

  it("keeps the user's order of the favorites wheel, across agents", () => {
    const { hub, client } = setup();
    hub.toggleFavorite("demo", "rapide", true);
    hub.toggleFavorite("hermes", "h4", true);
    hub.toggleFavorite("demo", "precis", true);
    // New favorites join the end, in the order they were starred.
    expect(hub.snapshot().favoriteOrder).toEqual([
      { agentId: "demo", model: "rapide" },
      { agentId: "hermes", model: "h4" },
      { agentId: "demo", model: "precis" },
    ]);

    // A reorder that names only some, or a model that is no favorite, keeps every favorite once.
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

    // Unstarring takes it out of the order; starring it again puts it last.
    hub.toggleFavorite("demo", "precis", false);
    hub.toggleFavorite("demo", "precis", true);
    expect(hub.snapshot().favoriteOrder?.at(-1)).toEqual({ agentId: "demo", model: "precis" });
  });

  it("gives Hermes and the user's Hermes bots their moon on every device, no one else", () => {
    const { hub, client } = setup();
    const mascotOf = (id: string) => hub.snapshot().agents.find((a) => a.id === id)?.mascot;
    expect(mascotOf("hermes")).toEqual({ shape: "crescent", color: "ice" });
    expect(mascotOf("demo")).toBeUndefined();
    expect(() => hub.setMascot("demo", { shape: "full", color: "pink" })).toThrow("Hermes");

    // A Hermes bot added by hand (a profile of its own) can have one; it starts without.
    const bot = hub.addCustomAgent({
      name: "Nova",
      command: "C:\\Tools\\hermes.exe",
      args: ["-p", "nova", "acp"],
    });
    expect(hub.snapshot().agents.find((a) => a.id === bot)?.mascotAllowed).toBe(true);
    expect(mascotOf(bot)).toBeUndefined();
    hub.setMascot(bot, { shape: "full", color: "pink" });
    expect(mascotOf(bot)).toEqual({ shape: "full", color: "pink" });
    const sent = client.messages.at(-1);
    expect(sent?.type === "agents" && sent.agents.find((a) => a.id === bot)?.mascot).toEqual({
      shape: "full",
      color: "pink",
    });

    // None keeps the logo, and stays none rather than going back to the default.
    hub.setMascot("hermes", null);
    expect(mascotOf("hermes")).toBeUndefined();
    expect(() => hub.setMascot("__proto__", null)).toThrow("Agent inconnu");
  });

  it("hands enabled MCP servers to agents, and never shows their secrets to clients", async () => {
    const { hub, store, client, projectId } = setup();
    await hub.addMcpServer({
      name: "fichiers",
      transport: {
        type: "stdio",
        command: "npx",
        args: ["-y", "mcp fichiers"],
        env: [{ name: "TOKEN", value: "s3cret" }],
      },
    });
    // The demo agent cannot reach HTTP servers, so it must not be given one.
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
    await hub.handle(client, { type: "mcp.setEnabled", id: off, enabled: false });
    await expect(
      hub.addMcpServer({
        name: "Web",
        transport: { type: "stdio", command: "x", args: [], env: [] },
      }),
    ).rejects.toThrow("déjà");

    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);

    const reply = store.listItems(threadId).find((i) => i.kind === "agent");
    expect(reply && "text" in reply ? reply.text : "").toContain("Serveurs MCP reçus : fichiers.");
    expect(hub.snapshot().mcpServers).toMatchObject([
      { name: "fichiers", enabled: true, target: 'npx -y "mcp fichiers"', secretNames: ["TOKEN"] },
      { name: "web", transport: "http", secretNames: ["Authorization"] },
      { name: "coupé", enabled: false },
    ]);
    expect(JSON.stringify([hub.snapshot(), client.messages])).not.toContain("s3cret");

    await hub.handle(client, { type: "mcp.remove", id: off });
    expect(hub.snapshot().mcpServers.map((m) => m.name)).toEqual(["fichiers", "web"]);
    const sent = client.messages.length;
    await hub.handle(client, { type: "mcp.remove", id: off });
    await hub.handle(client, { type: "mcp.setEnabled", id: "inconnu", enabled: false });
    expect(client.messages.length).toBe(sent);
  });

  it("rejects a project folder that does not exist", () => {
    const { hub, dir } = setup();
    expect(() => hub.createProject("x", path.join(dir, "missing"))).toThrow("n'existe pas");
  });

  it("never adds the same folder twice, nor clones a repository a project already has", async () => {
    const { hub, dir, client } = setup();
    const first = hub.createProject("a", dir);
    expect(hub.createProject("b", path.join(dir, "."))).toBe(first);
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/Moon/App.git"], {
      cwd: dir,
    });
    await hub.handle(client, {
      type: "project.clone",
      requestId: "r1",
      repo: "moon/app",
      parent: path.join(dir, "elsewhere"),
    });
    expect(client.messages.at(-1)).toEqual({ type: "created", requestId: "r1", id: first });
    expect(existsSync(path.join(dir, "elsewhere"))).toBe(false);
  });
});

describe("modelOption", () => {
  it("flattens grouped choices and falls back to an option named model", () => {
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

describe("Hub: one cap on turns for the whole server", () => {
  const said = (store: Store, id: string) => lastTurnSaid(store.listItems(id));

  it("keeps what the server starts in line past the cap, and lets the user's own messages through", async () => {
    const { hub, store, client, projectId } = setup({ forceStopMs: 200 });
    await hub.handle(client, { type: "server.setMaxTurns", maxTurns: 1 });
    expect(hub.coordinatorSettings().maxTurns).toBe(1);
    const create = (text: string, auto?: boolean) =>
      hub.createThread({ projectId, agentId: "demo", permissionMode: "full", text, auto });

    // The only place is taken by a turn that never ends.
    const frozen = create("/fige");
    await expect.poll(() => said(store, frozen), { timeout: 10_000 }).toContain("Je réfléchis");

    // A planned task waits, in plain sight, and its agent is not started.
    const first = create("/compact", true);
    const second = create("/compact", true);
    expect(store.getThread(first)).toMatchObject({ status: "running", inLine: true });
    expect(store.getThread(second)).toMatchObject({ status: "running", inLine: true });
    expect(hub.liveAgents).toBe(1);

    // What the user sends goes at once.
    const mine = create("/compact");
    await hub.whenIdle(mine);
    expect(said(store, mine)).toContain("Contexte compacté.");
    expect(store.getThread(first)?.inLine).toBe(true);

    // Stopped while in line: it leaves it without ever starting.
    await hub.cancel(second);
    await hub.whenIdle(second);
    expect(store.getThread(second)).toMatchObject({ status: "idle" });
    expect(store.getThread(second)?.inLine).toBeUndefined();
    expect(said(store, second)).toBe("");

    // The place frees: the first in line starts by itself.
    await hub.cancel(frozen);
    await hub.whenIdle(frozen);
    await hub.whenIdle(first);
    expect(store.getThread(first)?.inLine).toBeUndefined();
    expect(said(store, first)).toContain("Contexte compacté.");
  });

  it("starts the turns in line when the cap is raised, and does not count a turn waiting for the user", async () => {
    const { hub, store, client, projectId } = setup();
    await hub.handle(client, { type: "server.setMaxTurns", maxTurns: 1 });
    const frozen = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "/fige",
    });
    await expect
      .poll(() => lastTurnSaid(store.listItems(frozen)), { timeout: 10_000 })
      .toContain("Je réfléchis");
    const waits = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Modifie",
      auto: true,
    });
    const then = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "/compact",
      auto: true,
    });
    expect(store.getThread(waits)?.inLine).toBe(true);

    await hub.handle(client, { type: "server.setMaxTurns", maxTurns: 2 });
    // The first in line starts and asks the user: that takes no place, so the next goes too.
    await expect.poll(() => store.getThread(waits)?.status, { timeout: 10_000 }).toBe("waiting");
    await hub.whenIdle(then);
    expect(lastTurnSaid(store.listItems(then))).toContain("Contexte compacté.");
    await hub.cancel(waits);
    await hub.cancel(frozen);
  });
});

describe("Hub after a restart", () => {
  it("starts the threads left in a coordinator's line", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-test-"));
    mkdirSync(path.join(dir, ".home"));
    const store = new Store(path.join(dir, "state.sqlite"));
    store.addProject({ id: "p", name: "p", path: dir, createdAt: 1 });
    const thread = (id: string, extra: Partial<Thread>): Thread => ({
      id,
      projectId: "p",
      title: id,
      agentId: "demo",
      status: "idle",
      permissionMode: "full",
      createdAt: 1,
      updatedAt: 1,
      ...extra,
    });
    store.addThread(thread("coord", { kind: "coordinator" }));
    store.addThread(thread("waits", { openedBy: "coord", held: "/compact" }));
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
    });
    cleanups.push(async () => {
      await hub.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    await expect.poll(() => store.getThread("waits")?.held, { timeout: 10_000 }).toBeUndefined();
    await hub.whenIdle("waits");
    const items = store.listItems("waits");
    expect(items.find((i) => i.kind === "user")).toMatchObject({
      text: "/compact",
      from: "coordinator",
    });
    expect(lastTurnSaid(items)).not.toBe("");
  });
});

describe("Hub: a request an agent makes between two turns", () => {
  it("is asked, and answered, without the thread said at work", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Bonjour",
    });
    await hub.whenIdle(threadId);
    hub.setPermissionMode(threadId, "supervised");
    // The agent, still alive after its turn, asks for a task of its own.
    const asked = (
      hub as unknown as {
        requestPermission(
          threadId: string,
          request: unknown,
          signal: AbortSignal,
        ): Promise<{ outcome: { outcome: string; optionId?: string } }>;
      }
    ).requestPermission(
      threadId,
      {
        sessionId: "s",
        toolCall: { toolCallId: "late-1", title: "rm -rf dist", kind: "execute" },
        options: [
          { optionId: "allow", name: "Autoriser", kind: "allow_once" },
          { optionId: "reject", name: "Refuser", kind: "reject_once" },
        ],
      },
      new AbortController().signal,
    );
    const request = store
      .listItems(threadId)
      .findLast((i) => i.kind === "permission" && i.outcome === null);
    expect(request).toBeTruthy();
    expect(hub.snapshot().requests.map((r) => r.itemId)).toContain(request!.id);
    expect(store.getThread(threadId)?.status).toBe("idle");
    hub.respondToPermission(threadId, request!.id, "allow");
    expect(await asked).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(store.getThread(threadId)?.status).toBe("idle");

    // A question, the same.
    const question = (
      hub as unknown as {
        requestForm(
          threadId: string,
          request: unknown,
          signal: AbortSignal,
        ): Promise<{ action: string; content?: Record<string, unknown> }>;
      }
    ).requestForm(
      threadId,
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
    const form = store.listItems(threadId).findLast((i) => i.kind === "tool" && i.form === "open");
    expect(form).toBeTruthy();
    expect(store.getThread(threadId)?.status).toBe("idle");
    hub.respondToQuestion(threadId, form!.id, [{ picks: ["Kafka"] }]);
    expect(await question).toMatchObject({ action: "accept" });
    expect(store.getThread(threadId)?.status).toBe("idle");
  });
});

describe("Hub: what an agent sends after its turn's end", () => {
  it("reaches the card of its call in that turn, never an older one", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Bonjour",
    });
    await hub.whenIdle(threadId);
    const inner = hub as unknown as {
      applyUpdate(id: string, update: unknown): void;
      flushAll(): void;
    };
    const cards = () =>
      store.listItems(threadId).flatMap((i) => (i.kind === "tool" ? [[i.id, i.status]] : []));
    const first = cards().find(([id]) => String(id).endsWith(":edit-1"))!;
    expect(first).toBeTruthy();
    // A second turn numbers its calls from scratch: its own « edit-1 ».
    hub.send(threadId, "Encore");
    await hub.whenIdle(threadId);
    const second = cards().filter(([id]) => String(id).endsWith(":edit-1"))[1]!;
    expect(second[0]).not.toBe(first[0]);
    const before = cards();
    // The turn is over; the agent, still alive, sends what became of its call.
    inner.applyUpdate(threadId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "edit-1",
      status: "failed",
    });
    inner.flushAll();
    expect(cards()).toEqual(
      before.map(([id, status]) => [id, id === second[0] ? "failed" : status]),
    );
  });
});

describe("Hub: a team goes whole", () => {
  const team = (hub: Hub, projectId: string) => {
    const lead = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "",
      title: "Chef",
    });
    const member = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "",
      title: "Codeur",
      parentId: lead,
      role: "coder",
    });
    return { lead, member };
  };

  it("refuses a message to its lead while its members are deleted, and deletes them all", async () => {
    const { hub, store, projectId } = setup();
    const { lead, member } = team(hub, projectId);
    const deleted = hub.deleteThread(lead);
    // Another device, Discord or the coordinator writes to the lead meanwhile.
    expect(() => hub.send(lead, "Encore une chose")).toThrow(/suppression de l'équipe/);
    await deleted;
    expect([store.getThread(lead), store.getThread(member)]).toEqual([undefined, undefined]);
  });

  it("refuses a message to its lead while its members are put away, and puts them all away", async () => {
    const { hub, store, projectId } = setup();
    const { lead, member } = team(hub, projectId);
    const archived = hub.setArchived(lead, true);
    expect(() => hub.send(lead, "Encore une chose")).toThrow(/équipe soit rangée/);
    await archived;
    expect([lead, member].map((id) => store.getThread(id)?.archived)).toEqual([true, true]);
    // Back whole too, and free again once there.
    await hub.setArchived(lead, false);
    expect([lead, member].map((id) => store.getThread(id)?.archived ?? false)).toEqual([
      false,
      false,
    ]);
    hub.send(lead, "Encore une chose");
    await hub.whenIdle(lead);
  });
});

describe("Store.recoverAfterRestart", () => {
  it("settles turns and permission requests left open by a stopped server", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-test-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = new Store(path.join(dir, "state.sqlite"));
    store.addProject({ id: "p", name: "p", path: dir, createdAt: 1 });
    store.addThread({
      id: "t",
      projectId: "p",
      title: "t",
      agentId: "demo",
      status: "waiting",
      permissionMode: "supervised",
      createdAt: 1,
      updatedAt: 1,
    });
    store.putItem("t", {
      id: "perm",
      kind: "permission",
      title: "Edit",
      options: [],
      outcome: null,
      at: 1,
    });
    // A question the agent asked, unanswered, and one answered before the stop.
    const question = (id: string, form: "open" | "answered") => ({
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
    store.putItem("t", question("asked", "open"));
    store.putItem("t", { ...question("answered", "answered"), answers: ["A"] });
    store.addThread({
      id: "quiet",
      projectId: "p",
      title: "quiet",
      agentId: "demo",
      status: "running",
      permissionMode: "supervised",
      quietSince: 5,
      pinned: true,
      createdAt: 1,
      updatedAt: 1,
    });
    store.addThread({
      id: "in-line",
      projectId: "p",
      title: "in line",
      agentId: "demo",
      status: "running",
      permissionMode: "supervised",
      inLine: true,
      createdAt: 1,
      updatedAt: 1,
    });
    store.addThread({
      id: "only-quiet",
      projectId: "p",
      title: "only quiet",
      agentId: "demo",
      status: "running",
      permissionMode: "supervised",
      quietSince: 5,
      createdAt: 1,
      updatedAt: 1,
    });
    store.recoverAfterRestart();

    // A turn cut short says so, with « Reprendre » under it (N11).
    expect(store.getThread("t")).toMatchObject({
      status: "error",
      error: `${AGENT_STOPPED}\nLe serveur s'est arrêté pendant ce tour.`,
    });
    expect(store.getItem("t", "perm")).toMatchObject({ outcome: "cancelled" });
    // Its question is not open any more either: nothing holds it on a decision card.
    expect(store.getItem("t", "asked")).toMatchObject({ form: "cancelled", status: "failed" });
    expect(store.getItem("t", "answered")).toMatchObject({ form: "answered", answers: ["A"] });
    // A turn cut short is not quiet any more, and keeps the rest of its state.
    expect(store.getThread("quiet")).toMatchObject({ status: "error", pinned: true });
    expect(store.getThread("quiet")?.quietSince).toBeUndefined();
    expect(store.getThread("only-quiet")?.quietSince).toBeUndefined();
    expect(store.getThread("in-line")?.inLine).toBeUndefined();
    store.close();
  });
});

/** Writes files under `dir`, making their folders. */
function write(dir: string, files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), content);
  }
}

describe("Composer: files, skills, commands, pins and search", () => {
  it("sends the files a message mentions and the skills it calls along with it", async () => {
    const { dir, hub, store, projectId } = setup();
    write(dir, {
      "src/app.ts": "export const answer = 41;\n",
      ".claude/skills/revue/SKILL.md": "---\nname: revue\ndescription: Relit\n---\nRelis.\n",
    });
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Lis @src/app.ts avec $revue, et @../hors.txt",
    });
    await hub.whenIdle(threadId);
    expect(lastTurnSaid(store.listItems(threadId))).toContain(
      "Pièces jointes : app.ts (texte), SKILL.md (texte).",
    );
  });

  it("sends an image with a message, as the image itself to an agent that takes images", async () => {
    const { dir, hub, store, projectId } = setup();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const first = hub.attachments.add(png, "capture.png");
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "",
      attachments: [first.id],
    });
    await hub.whenIdle(threadId);
    // Images alone name the conversation and still give the agent something to answer.
    expect(store.getThread(threadId)?.title).toBe("Image");
    const [sent] = store.listItems(threadId);
    expect(sent).toMatchObject({ kind: "user", text: "", images: [first] });
    expect(lastTurnSaid(store.listItems(threadId))).toContain("regarde l'image jointe");
    expect(lastTurnSaid(store.listItems(threadId))).toContain(
      "Pièces jointes : image/png, 12 octets (image).",
    );
    expect(hub.attachments.find(threadId, first.id)?.image).toEqual(first);

    // An image that is not there stops the message: nothing is written, nothing is sent.
    const before = store.listItems(threadId).length;
    expect(() =>
      hub.send(threadId, "Et celle-ci ?", undefined, undefined, undefined, undefined, ["absente"]),
    ).toThrow("n'est plus là");
    expect(store.listItems(threadId)).toHaveLength(before);
    expect(store.getThread(threadId)?.status).toBe("idle");
    const threads = store.listThreads().length;
    expect(() =>
      hub.createThread({
        projectId,
        agentId: "demo",
        permissionMode: "full",
        text: "Regarde",
        attachments: ["absente"],
      }),
    ).toThrow("n'est plus là");
    expect(store.listThreads()).toHaveLength(threads);

    // The thread's images go with it.
    await hub.deleteThread(threadId);
    expect(existsSync(path.join(dir, "attachments", threadId))).toBe(false);
  });

  it("links the image's file for an agent that takes no image, and names it in a hand-off", async () => {
    process.env.MOONAGENTIC_DEMO_IMAGES = "0";
    cleanups.push(() => {
      delete process.env.MOONAGENTIC_DEMO_IMAGES;
    });
    const { hub, store, projectId } = setup();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const image = hub.attachments.add(png, "maquette.png");
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Regarde la maquette",
      attachments: [image.id],
    });
    await hub.whenIdle(threadId);
    expect(lastTurnSaid(store.listItems(threadId))).toContain(
      "Pièces jointes : maquette.png (lien).",
    );
    // The agent that takes over is told where the earlier image is.
    const file = hub.attachments.find(threadId, image.id)!.file;
    expect(
      historyBefore(
        store.listItems(threadId),
        "none",
        (id) => id,
        (id) => hub.attachments.find(threadId, id)?.file,
      ),
    ).toContain(`Utilisateur : Regarde la maquette [image jointe : ${file}]`);
  });

  it("only links them for an agent that takes no embedded content", async () => {
    process.env.MOONAGENTIC_DEMO_EMBED = "0";
    cleanups.push(() => {
      delete process.env.MOONAGENTIC_DEMO_EMBED;
    });
    const { dir, hub, store, projectId } = setup();
    write(dir, { "src/app.ts": "x" });
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Lis @src/app.ts",
    });
    await hub.whenIdle(threadId);
    expect(lastTurnSaid(store.listItems(threadId))).toContain(
      "Pièces jointes : src/app.ts (lien).",
    );
  });

  it("keeps the agent's commands with the thread and with the agent", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)).toMatchObject({
      canCompact: true,
      commands: [
        { name: "compact" },
        { name: "init" },
        { name: "explique", hint: "fichier à expliquer" },
      ],
    });
    const demo = hub.snapshot().agents.find((a) => a.id === "demo");
    expect(demo?.commands?.map((c) => c.name)).toEqual(["compact", "init", "explique"]);
    // A hand-off forgets them until the next agent lists its own.
    await hub.switchAgent(threadId, "demo-2");
    expect(store.getThread(threadId)?.commands).toBeUndefined();
  });

  it("learns an agent's commands while listing its models", async () => {
    const { hub, projectId } = setup();
    await hub.discover("demo-2", projectId);
    const agent = hub.snapshot().agents.find((a) => a.id === "demo-2");
    expect(agent?.commands?.length).toBe(3);
  });

  it("searches project files, lists skills and commands, and finds messages", async () => {
    const { dir, hub, store, client, projectId } = setup();
    write(dir, {
      "src/app.ts": "",
      "src/other.ts": "",
      ".agents/skills/tests/SKILL.md": "# Écrit des tests\n",
      ".moonagentic/commands/deploy.md": "Déploie $ARGUMENTS",
    });
    await hub.handle(client, {
      type: "files.search",
      requestId: "f1",
      projectId,
      query: "app",
    });
    expect(client.messages.at(-1)).toEqual({
      type: "files",
      requestId: "f1",
      files: ["src/app.ts"],
    });

    // A limit of one, with nothing typed: the shallowest file only, as a project's tree asks
    // for them (with a larger limit).
    await hub.handle(client, {
      type: "files.search",
      requestId: "f2",
      projectId,
      query: "",
      limit: 1,
    });
    expect((client.messages.at(-1) as { files: string[] }).files).toHaveLength(1);

    await hub.handle(client, { type: "composer.catalog", requestId: "c1", projectId });
    expect(client.messages.at(-1)).toMatchObject({
      type: "catalog",
      skills: [{ name: "tests", description: "Écrit des tests", scope: "project" }],
      commands: [{ name: "deploy", template: "Déploie $ARGUMENTS" }],
    });
    const catalog = client.messages.at(-1);
    // The server's own paths stay on the server.
    expect(JSON.stringify(catalog)).not.toContain(dir);

    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Où est la fonction 100% fiable ?",
    });
    await hub.whenIdle(threadId);
    // What the turn said reaches the search's index by itself, a moment after it ends.
    const waiting = () =>
      (
        store.db.prepare(`SELECT count(*) AS n FROM search_docs WHERE stale = 1`).get() as {
          n: number;
        }
      ).n;
    await expect.poll(waiting).toBe(0);
    await hub.handle(client, { type: "search", requestId: "s1", query: "100%" });
    // The demo agent repeats the question, so its answer matches too, newest first.
    expect(client.messages.at(-1)).toMatchObject({
      type: "searched",
      hits: [
        { threadId, kind: "agent" },
        { threadId, kind: "user", snippet: "Où est la fonction 100% fiable ?" },
      ],
    });
    // `%` and `_` are searched as themselves.
    await hub.handle(client, { type: "search", requestId: "s2", query: "1_0" });
    expect(client.messages.at(-1)).toMatchObject({ type: "searched", hits: [] });
    // Neither case nor accents get in the way, in French as in English.
    await hub.handle(client, { type: "search", requestId: "s3", query: "OU EST" });
    expect(client.messages.at(-1)).toMatchObject({
      type: "searched",
      hits: [{ kind: "agent" }, { kind: "user", snippet: "Où est la fonction 100% fiable ?" }],
    });
    // A team's own message to its agent is not the user's: the search leaves it out.
    const briefed = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Consigne interne zorglub",
      byTeam: true,
    });
    await hub.whenIdle(briefed);
    expect(store.listItems(briefed)[0]).toMatchObject({ kind: "user", byTeam: true });
    await hub.handle(client, { type: "search", requestId: "s4", query: "zorglub" });
    expect(client.messages.at(-1)).toMatchObject({
      type: "searched",
      hits: [{ threadId: briefed, kind: "agent" }],
    });
  });

  it("keeps a tool's large result out of the timeline until it is asked for", async () => {
    const { hub, store, client, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Lis le gros fichier",
    });
    await hub.handle(client, { type: "thread.open", threadId });
    await hub.whenIdle(threadId);
    const stored = store
      .listItems(threadId)
      .find((i) => i.kind === "tool" && i.title === "Lire src/app.ts");
    if (stored?.kind !== "tool" || stored.content[0]?.type !== "text") throw new Error("no read");
    const chars = stored.content[0].text.length;
    expect(chars).toBeGreaterThan(TOOL_INLINE_CHARS);

    // As it happens, and when the thread is opened: the line without its result, counted.
    const light = { id: stored.id, kind: "tool", content: [], omitted: chars };
    const live = client.messages.filter((m) => m.type === "item" && m.item.id === stored.id);
    expect(live.at(-1)).toMatchObject({ item: light });
    await hub.handle(client, { type: "thread.open", threadId });
    const opened = client.messages.at(-1);
    if (opened?.type !== "items") throw new Error("no timeline");
    expect(opened.items.find((i) => i.id === stored.id)).toMatchObject(light);
    // A small result travels with its line: the edit's two lines.
    const edit = opened.items.find((i) => i.kind === "tool" && i.toolKind === "edit");
    expect(edit).toMatchObject({ content: [{ type: "diff", path: "src/app.ts" }] });
    expect(edit).not.toHaveProperty("omitted");
    expect(JSON.stringify(opened).length).toBeLessThan(chars);

    // Opened, the line asks for the whole of it.
    await hub.handle(client, { type: "item.get", requestId: "g1", threadId, itemId: stored.id });
    expect(client.messages.at(-1)).toEqual({
      type: "fullItem",
      requestId: "g1",
      threadId,
      item: stored,
    });
    await expect(
      hub.handle(client, { type: "item.get", requestId: "g2", threadId, itemId: "inconnu" }),
    ).rejects.toThrow("n'est plus dans le fil");
  });

  it("pins a thread for every device", async () => {
    const { hub, store, client, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    const before = store.getThread(threadId)!.updatedAt;
    await hub.handle(client, { type: "thread.setPinned", threadId, pinned: true });
    expect(store.getThread(threadId)).toMatchObject({ pinned: true, updatedAt: before });
    expect(client.messages.at(-1)).toMatchObject({ type: "thread", thread: { pinned: true } });
    await hub.handle(client, { type: "thread.setPinned", threadId, pinned: false });
    expect(store.getThread(threadId)?.pinned).toBeUndefined();
  });

  it("renames a thread with the user's own name", async () => {
    const { hub, store, client, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    await hub.handle(client, { type: "thread.rename", threadId, title: "  Nouveautés IA  " });
    expect(store.getThread(threadId)?.title).toBe("Nouveautés IA");
    expect(client.messages.at(-1)).toMatchObject({
      type: "thread",
      thread: { title: "Nouveautés IA" },
    });
  });

  it("moves a conversation outside any project into a project", async () => {
    const { hub, store, client, dir, projectId } = setup();
    mkdirSync(path.join(dir, "Discussions"));
    const discussions = hub.createProject("Discussions", path.join(dir, "Discussions"));
    const threadId = hub.createThread({
      projectId: discussions,
      agentId: "demo",
      permissionMode: "full",
      text: "Une question",
    });
    await hub.whenIdle(threadId);
    client.openThreadIds = new Set([threadId]);
    // Only into a real project.
    await expect(
      hub.handle(client, { type: "thread.move", threadId, projectId: discussions }),
    ).resolves.toBeUndefined();
    await hub.handle(client, { type: "thread.move", threadId, projectId });
    expect(store.getThread(threadId)).toMatchObject({ projectId, status: "idle" });
    expect(store.getSessionId(threadId)).toBeNull();
    // Outside git, it works in the project's folder: no step back, but the move is told.
    expect(store.getThread(threadId)?.workspace).toBeUndefined();
    expect(store.listItems(threadId).filter((i) => i.kind === "user" && i.checkpoint)).toEqual([]);
    expect(store.listItems(threadId).at(-1)).toMatchObject({ kind: "moved", projectId });
    // Neon's review of PR #176: screens open on it get the move with the rest, in one go.
    const sent = client.messages.filter((m) => m.type === "items" && m.threadId === threadId);
    expect(sent.at(-1)).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ kind: "moved" })]),
    });
    expect(client.messages.filter((m) => m.type === "item" && m.item.kind === "moved")).toEqual([]);
    // A thread of a project stays in it.
    await expect(
      hub.handle(client, { type: "thread.move", threadId, projectId: discussions }),
    ).rejects.toThrow("Seule une discussion hors projet");
    // It goes on in its new project, with the conversation so far.
    hub.send(threadId, "Et ensuite ?");
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)?.status).toBe("idle");
  });

  // Neon's review of PR #167: what a conversation was allowed outside any project does not
  // follow it into a project's code.
  it("forgets « Autoriser pour ce fil » when a conversation moves into a project", async () => {
    const { hub, store, client, dir, projectId } = setup();
    mkdirSync(path.join(dir, "Discussions"));
    const discussions = hub.createProject("Discussions", path.join(dir, "Discussions"));
    const open = (id: string) =>
      store.listItems(id).filter((i) => i.kind === "permission" && i.outcome === null);
    const answerAll = async (id: string, first: string) => {
      // An agent that starts takes its time on a Windows runner: more than a second.
      await expect.poll(() => open(id).length, { timeout: 10_000 }).toBe(1);
      hub.respondToPermission(id, open(id)[0]!.id, first);
      for (;;) {
        await Promise.race([hub.whenIdle(id), expect.poll(() => open(id).length).toBe(1)]);
        if (!open(id).length) break;
        hub.respondToPermission(id, open(id)[0]!.id, "reject");
      }
      await hub.whenIdle(id);
    };
    const threadId = hub.createThread({
      projectId: discussions,
      agentId: "demo",
      permissionMode: "supervised",
      text: "/autorisations",
    });
    client.openThreadIds = new Set([threadId]);
    await expect
      .poll(() => open(threadId).map((i) => i.kind === "permission" && i.title), {
        timeout: 10_000,
      })
      .toEqual(["npm test"]);
    await answerAll(threadId, "moon:thread");
    await hub.handle(client, { type: "thread.move", threadId, projectId });
    hub.send(threadId, "/autorisations");
    // In the project, `npm test` is asked again.
    await expect
      .poll(() => open(threadId).map((i) => i.kind === "permission" && i.title), {
        timeout: 10_000,
      })
      .toEqual(["npm test"]);
    await answerAll(threadId, "reject");
  });

  it("does not move a conversation into a project removed or locked while it moves", async () => {
    const { hub, store, client, dir, projectId } = setup();
    mkdirSync(path.join(dir, "Discussions"));
    const discussions = hub.createProject("Discussions", path.join(dir, "Discussions"));
    const make = async () => {
      const id = hub.createThread({
        projectId: discussions,
        agentId: "demo",
        permissionMode: "full",
        text: "Une question",
      });
      await hub.whenIdle(id);
      return id;
    };
    // Removed meanwhile.
    const other = path.join(dir, "autre");
    mkdirSync(other);
    const target = hub.createProject("autre", other);
    const second = await make();
    const moved = hub.handle(client, { type: "thread.move", threadId: second, projectId: target });
    const removed = hub.removeProject(target);
    await expect(moved).rejects.toThrow("Projet introuvable");
    await removed;
    expect(store.getThread(second)?.projectId).toBe(discussions);
    // Locked between the first checks and the move.
    const first = await make();
    hub["locks"].setPin("123456");
    const moving = hub.handle(client, { type: "thread.move", threadId: first, projectId });
    hub["locks"].lock(projectId);
    await expect(moving).rejects.toThrow("verrouillé");
    expect(store.getThread(first)?.projectId).toBe(discussions);
  });

  it("keeps a renamed thread's title free of characters that hide or reorder it", async () => {
    const { hub, store, client, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    await hub.handle(client, {
      type: "thread.rename",
      threadId,
      title: "Facture \u202Efdp.exe\u202C",
    });
    expect(store.getThread(threadId)?.title).toBe("Facture fdp.exe");
  });

  it("holds a message sent while the model is being switched", async () => {
    const { hub, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    const switching = hub.setModel(threadId, "rapide");
    expect(() => hub.send(threadId, "Deux")).toThrow("changement de modèle");
    await switching;
    const setting = hub.setSetting(threadId, "mode", "plan");
    expect(() => hub.send(threadId, "Deux")).toThrow("changement de réglage");
    await setting;
  });

  it("reloads a session the agent failed to resume", async () => {
    demoModels("resume-fail");
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    const sessionId = store.getSessionId(threadId);
    await hub.close();

    const restarted = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(os.tmpdir(), "unused-worktrees"),
    });
    cleanups.unshift(() => restarted.close());
    restarted.send(threadId, "Deux");
    await restarted.whenIdle(threadId);
    expect(store.getSessionId(threadId)).toBe(sessionId);
    // The reload replayed where the context stood, so the session went on.
    expect(store.getThread(threadId)?.usage?.used).toBe(99_000 + 24_000);
    // Reloaded, it lost nothing: the thread has nothing to say about it.
    expect(kinds(store.listItems(threadId))).not.toContain("restarted");
  });

  it("says in the thread, once, that its agent started again without its session", async () => {
    demoModels("lost");
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    const sessionId = store.getSessionId(threadId);
    // A thread's first session is not one it lost.
    expect(kinds(store.listItems(threadId))).not.toContain("restarted");
    await hub.close();

    const restarted = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(os.tmpdir(), "unused-worktrees"),
    });
    cleanups.unshift(() => restarted.close());
    restarted.send(threadId, "Deux");
    await restarted.whenIdle(threadId);
    expect(store.getSessionId(threadId)).not.toBe(sessionId);
    const items = store.listItems(threadId);
    // Where it happened: after the message that woke the agent, before its answer.
    const told = items.findIndex((i) => i.kind === "restarted");
    expect(items[told - 1]).toMatchObject({ kind: "user", text: "Deux" });
    // The same agent, still running, has it said only once.
    restarted.send(threadId, "Trois");
    await restarted.whenIdle(threadId);
    expect(kinds(store.listItems(threadId)).filter((k) => k === "restarted")).toHaveLength(1);
  });

  it("says nothing of a lost session for an agent that never continues one", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    const sessionId = store.getSessionId(threadId);
    await hub.close();

    const restarted = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(os.tmpdir(), "unused-worktrees"),
    });
    cleanups.unshift(() => restarted.close());
    restarted.send(threadId, "Deux");
    await restarted.whenIdle(threadId);
    // A new session each time is how this agent works, not a refusal: nothing was asked of it.
    expect(store.getSessionId(threadId)).not.toBe(sessionId);
    expect(kinds(store.listItems(threadId))).not.toContain("restarted");
  });
});

describe("Connexions: agents' state, custom agents and pending requests", () => {
  it("records what a check finds: the agent's version, then a needed sign-in", async () => {
    const { hub, client } = setup();
    // Checked from Connexions, before any project is open.
    await hub.handle(client, { type: "agent.discover", agentId: "demo" });
    const demo = () => hub.snapshot().agents.find((a) => a.id === "demo");
    expect(demo()?.check).toMatchObject({ ok: true, version: "moonagentic-demo 0.1.0" });
    expect(demo()?.command).toBe("agent de démo intégré à MoonAgentic");
    const first = demo()?.check?.at ?? 0;

    demoModels("auth");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await hub.handle(client, { type: "agent.discover", agentId: "demo" });
    expect(demo()?.check).toMatchObject({ ok: false, signInNeeded: true });
    expect(demo()?.check?.at).toBeGreaterThan(first);
  });

  it("adds and removes an agent of the user's own", async () => {
    const { hub, client } = setup();
    const created = client.next((m) => m.type === "created");
    await hub.handle(client, {
      type: "agent.addCustom",
      requestId: "r1",
      agent: { name: "Mon agent", command: process.execPath, args: ["agent.js"] },
    });
    const reply = await created;
    if (reply.type !== "created") throw new Error("unreachable");
    const added = hub.snapshot().agents.find((a) => a.id === reply.id);
    expect(added).toMatchObject({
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

    // A command this machine does not have leaves the agent listed, with why it cannot start.
    const missing = hub.addCustomAgent({
      name: "Absent",
      command: "pas-une-commande-xyz",
      args: [],
    });
    expect(hub.snapshot().agents.find((a) => a.id === missing)).toMatchObject({
      available: false,
      hint: expect.stringContaining("pas-une-commande-xyz"),
    });

    await hub.handle(client, { type: "agent.removeCustom", agentId: reply.id });
    expect(hub.snapshot().agents.some((a) => a.id === reply.id)).toBe(false);
  });

  it("keeps the user's agents across a restart", async () => {
    const { hub, store } = setup();
    const id = hub.addCustomAgent({ name: "Gardé", command: process.execPath, args: [] });
    await hub.close();
    const restarted = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(os.tmpdir(), "unused-worktrees"),
    });
    cleanups.unshift(() => restarted.close());
    expect(restarted.snapshot().agents.find((a) => a.id === id)?.name).toBe("Gardé");
  });

  it("lists every request waiting for the user, and drops it once answered", async () => {
    const { hub, client, projectId } = setup();
    const listed = client.next((m) => m.type === "requests" && m.requests.length > 0);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Corrige la réponse",
    });
    const message = await listed;
    if (message.type !== "requests") throw new Error("unreachable");
    const [request] = message.requests;
    expect(request).toMatchObject({ threadId, options: expect.any(Array) });
    expect(hub.snapshot().requests).toHaveLength(1);

    const emptied = client.next((m) => m.type === "requests" && m.requests.length === 0);
    await hub.handle(client, {
      type: "permission.respond",
      threadId,
      itemId: request!.itemId,
      optionId: "allow",
    });
    await emptied;
    await hub.whenIdle(threadId);
    expect(hub.snapshot().requests).toEqual([]);
  });

  it("keeps what the session has cost, when the agent says", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)?.usage).toEqual({
      used: 24_000,
      size: 200_000,
      cost: { amount: 0.24, currency: "USD" },
    });
    // An update that gives only the tokens keeps the cost known.
    hub.send(threadId, "/compact");
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)?.usage).toEqual({
      used: 3_000,
      size: 200_000,
      cost: { amount: 0.24, currency: "USD" },
    });
  });

  it("records a check for an agent gone from this machine instead of failing", async () => {
    const { hub, client } = setup();
    const id = hub.addCustomAgent({ name: "Fragile", command: process.execPath, args: [] });
    // Its command disappears after the list was sent: checking it still ends.
    const agents = (hub as unknown as { agents: Agents }).agents;
    agents.setCustom([{ id, name: "Fragile", command: "plus-la-xyz", args: [] }]);
    await hub.handle(client, { type: "agent.discover", agentId: id });
    expect(hub.snapshot().agents.find((a) => a.id === id)?.check).toMatchObject({
      ok: false,
      error: expect.stringContaining("plus-la-xyz"),
    });
  });

  it("hands a thread over from an agent that is no longer there", async () => {
    const { hub, store, projectId } = setup();
    const id = hub.addCustomAgent({ name: "Parti", command: process.execPath, args: [] });
    const threadId = "ancien-fil";
    store.addThread({
      id: threadId,
      projectId,
      agentId: id,
      title: "Ancien fil",
      status: "idle",
      permissionMode: "full",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    hub.removeCustomAgent(id);
    await hub.switchAgent(threadId, "demo");
    hub.send(threadId, "Reprends");
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)).toMatchObject({ agentId: "demo", status: "idle" });
  });
});

describe("agents left alone", () => {
  it("stops an idle agent, keeps its session, and picks the thread up on the next message", async () => {
    const { hub, store, projectId } = setup({ idleMs: 30 });
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    await expect.poll(() => hub.liveAgents).toBe(0);
    // The session stays known, so the agent can resume it.
    expect(store.getSessionId(threadId)).not.toBeNull();

    // Sent while the agent may still be stopping: it waits rather than being refused.
    hub.send(threadId, "Deux");
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)).toMatchObject({ status: "idle" });
    expect(lastTurnSaid(store.listItems(threadId))).not.toBe("");
  });

  it("keeps no more agents running than allowed, stopping the one left alone longest", async () => {
    const { hub, store, projectId } = setup({ maxLiveAgents: 2 });
    const start = async (text: string) => {
      const id = hub.createThread({ projectId, agentId: "demo", permissionMode: "full", text });
      await hub.whenIdle(id);
      return id;
    };
    const first = await start("Un");
    const second = await start("Deux");
    expect(hub.liveAgents).toBe(2);
    const third = await start("Trois");
    // The one paused counts until its process is gone.
    await expect.poll(() => hub.liveAgents).toBe(2);

    // The first, left alone longest, was the one stopped: it comes back on its next message.
    hub.send(first, "Encore");
    await hub.whenIdle(first);
    expect(store.getThread(first)).toMatchObject({ status: "idle" });
    await expect.poll(() => hub.liveAgents).toBe(2);
    for (const id of [second, third]) expect(store.getThread(id)?.status).toBe("idle");
  });
});

describe("streamed text", () => {
  it("sends each piece at once but writes the text down in batches", async () => {
    const { hub, store, client, projectId } = setup();
    let writes = 0;
    const putItem = store.putItem.bind(store);
    store.putItem = (threadId, item) => {
      if (item.kind === "agent") writes += 1;
      return putItem(threadId, item);
    };
    await hub.handle(client, {
      type: "thread.create",
      requestId: "r1",
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Corrige la réponse",
    });
    const threadId = [...client.openThreadIds!][0]!;
    await hub.whenIdle(threadId);
    const appends = client.messages.filter((m) => m.type === "append").length;
    expect(appends).toBeGreaterThan(10);
    expect(writes).toBeLessThan(appends / 2);
    // Nothing is lost: what was written is what viewers saw.
    const said = store
      .listItems(threadId)
      .flatMap((i) => (i.kind === "agent" ? [i.text] : []))
      .join("");
    expect(said).toContain("42");
  });
});

describe("teams outside git", () => {
  it("refuses a team in a folder that is not a git repository", () => {
    const { hub, projectId } = setup();
    expect(() =>
      hub.startTeam({
        projectId,
        task: "Corrige",
        lead: { agentId: "demo" },
        coder: { agentId: "demo" },
        coders: 2,
        permissionMode: "full",
      }),
    ).toThrow("dépôt git");
  });
});

describe("quotas on Hub", () => {
  it("starts reading when a client connects and replies done to quotas.refresh", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-test-"));
    mkdirSync(path.join(dir, ".home"));
    const store = new Store(path.join(dir, "state.sqlite"));
    let reads = 0;
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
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
    cleanups.push(async () => {
      await hub.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    // No client connected yet: no background poll ran at startup.
    expect(reads).toBe(0);

    const client = new TestClient();
    const updated = client.next((m) => m.type === "quotas");
    hub.connect(client);
    const snap = client.messages.find((m) => m.type === "snapshot");
    expect(snap?.type === "snapshot" && snap.snapshot.quotas[0]?.state).toBe("loading");
    await updated;
    expect(reads).toBe(1);

    // Asking within ASKED_GAP_MS still replies `done` immediately so the button stops spinning.
    await hub.handle(client, { type: "quotas.refresh", requestId: "q1", agentId: "demo" });
    expect(client.messages).toContainEqual({ type: "done", requestId: "q1" });
    expect(reads).toBe(1);
  });
});

describe("security boundaries", () => {
  it("refuses reserving the internal moonagentic MCP server name", async () => {
    const { hub } = setup();
    for (const reserved of ["moonagentic", "MoonAgentic", "  MOONAGENTIC  "]) {
      await expect(
        hub.addMcpServer({
          name: reserved,
          transport: { type: "stdio", command: "node", args: [], env: [] },
        }),
      ).rejects.toThrow("réservé");
    }
  });

  it("keeps MCP secret values out of state.sqlite and its backups, and migrates legacy secrets", async () => {
    const { dir, store, hub } = setup();
    const id = await hub.addMcpServer({
      name: "api",
      transport: {
        type: "http",
        url: "https://mcp.example.com",
        headers: [{ name: "Authorization", value: "Bearer ultra-secret-42" }],
      },
    });
    // Nothing in SQLite or a daily backup holds the secret value.
    const rawSetting = JSON.stringify(store.getSetting("mcpServers", []));
    expect(rawSetting).not.toContain("ultra-secret-42");
    expect(rawSetting).toContain("Authorization");
    const backup = (await backupNow(store, path.join(dir, "backups")))!;
    expect(readFileSync(backup).toString("latin1")).not.toContain("ultra-secret-42");
    // Hydrated records in memory still carry the secret for agents.
    expect(await hub.catalog.mcpServers()).toMatchObject([
      {
        id,
        transport: { headers: [{ name: "Authorization", value: "Bearer ultra-secret-42" }] },
      },
    ]);

    // Simulate a legacy database that stored plaintext secrets directly in SQLite.
    const legacyDir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-legacy-mcp-"));
    const legacyStore = new Store(path.join(legacyDir, "state.sqlite"));
    legacyStore.setSetting("mcpServers", [
      {
        id: "old-1",
        name: "legacy",
        enabled: true,
        transport: {
          type: "stdio",
          command: "npx",
          args: ["srv"],
          env: [{ name: "API_KEY", value: "legacy-plain-secret" }],
        },
      },
    ]);
    const migratedHub = new Hub(legacyStore, new Agents({ demo: true }), {
      worktreesDir: path.join(legacyDir, ".worktrees"),
      homeDir: legacyDir,
      prWatchMs: 0,
    });
    cleanups.push(async () => {
      await migratedHub.close();
      legacyStore.close();
      rmSync(legacyDir, { recursive: true, force: true });
    });
    await migratedHub.catalog.ready;
    // Secret was moved out of SQLite and is still available when hydrated.
    expect(JSON.stringify(legacyStore.getSetting("mcpServers", []))).not.toContain(
      "legacy-plain-secret",
    );
    const migratedBackup = (await backupNow(legacyStore, path.join(legacyDir, "backups")))!;
    expect(readFileSync(migratedBackup).toString("latin1")).not.toContain("legacy-plain-secret");
    expect(await migratedHub.catalog.mcpServers()).toMatchObject([
      {
        id: "old-1",
        transport: { env: [{ name: "API_KEY", value: "legacy-plain-secret" }] },
      },
    ]);
  });

  it("keeps snapshot working and reports mcpSecretsError when the MCP secret vault cannot be read", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-bad-vault-"));
    const vaultFile = path.join(
      dir,
      process.platform === "win32" ? "mcp-secrets.dpapi" : "mcp-secrets.json",
    );
    writeFileSync(vaultFile, "{corrupt-vault-data", "utf8");
    const store = new Store(path.join(dir, "state.sqlite"));
    store.setSetting("mcpServers", [
      {
        id: "srv-1",
        name: "api",
        enabled: true,
        transport: {
          type: "stdio",
          command: "npx",
          args: ["srv"],
          env: [{ name: "API_KEY", value: "" }],
        },
      },
    ]);
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: dir,
      prWatchMs: 0,
    });
    cleanups.push(async () => {
      await hub.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    // Synchronous snapshot succeeds immediately even before async vault loading finishes.
    const initial = hub.snapshot();
    expect(initial.mcpServers).toMatchObject([{ id: "srv-1", name: "api" }]);

    // Once vault loading finishes, the error is surfaced in snapshot without crashing agents.
    await hub.catalog.ready;
    expect(hub.snapshot().mcpSecretsError).toMatch(/secrets MCP/i);
    expect(await hub.catalog.mcpServers()).toMatchObject([
      { id: "srv-1", transport: { env: [{ name: "API_KEY", value: "" }] } },
    ]);

    // Removing the last MCP server clears the unreadable vault and error.
    await hub.catalog.removeMcpServer("srv-1");
    expect(hub.snapshot().mcpSecretsError).toBeUndefined();
  });

  it("blocks writes/fetch/other on full-mode reviewers, and on coordinators every command that does not only read", async () => {
    const { dir, store, hub, projectId } = setup();
    const agent = path.join(dir, "kind-agent.mjs");
    // Mock ACP agent that requests permission for the ToolKind sent in the prompt.
    writeFileSync(
      agent,
      `import { createInterface } from "node:readline";
      const send = (msg) => console.log(JSON.stringify({ jsonrpc: "2.0", ...msg }));
      let pending = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        const msg = JSON.parse(line);
        if (!msg.method) {
          if (pending) { const done = pending; pending = null; done(msg.result); }
          return;
        }
        const { id, method, params } = msg;
        if (method === "initialize") {
          send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
        } else if (method === "session/new") {
          send({ id, result: { sessionId: "s1" } });
        } else if (method === "session/prompt") {
          // "execute git grep -n x": the kind, then the command it runs, if any.
          const [kind, ...words] = (params.prompt.at(-1)?.text ?? "").trim().split(" ");
          const command = words.join(" ");
          const toolCall = {
            toolCallId: "tc-" + kind,
            title: "Tool " + kind,
            ...(kind === "missing" ? {} : { kind }),
            ...(command ? { rawInput: { command } } : {}),
            status: "pending",
          };
          pending = (result) => {
            const ok = result?.outcome?.outcome === "selected";
            send({
              method: "session/update",
              params: {
                sessionId: "s1",
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: ok ? "AUTO" : "STOP" },
                },
              },
            });
            send({ id, result: { stopReason: ok ? "end_turn" : "cancelled" } });
          };
          send({
            id: 77,
            method: "session/request_permission",
            params: {
              sessionId: "s1",
              toolCall,
              options: [
                { optionId: "allow", name: "Autoriser", kind: "allow_once" },
                { optionId: "deny", name: "Refuser", kind: "reject_once" },
              ],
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

    const check = async (threadId: string, kind: string, shouldAutoApprove: boolean) => {
      hub.send(threadId, kind);
      if (shouldAutoApprove) {
        await hub.whenIdle(threadId);
        const last = store.listItems(threadId).findLast((i) => i.kind === "agent");
        expect(last && "text" in last ? last.text : "").toBe("AUTO");
      } else {
        await expect
          .poll(() => store.getThread(threadId)!.status, { timeout: 10_000 })
          .toBe("waiting");
        await hub.cancel(threadId);
        await hub.whenIdle(threadId);
      }
    };

    // Reviewer with full permissionMode: read/search/think and commands that only read
    // auto-approve (so shell-based reviewers like Codex can inspect diffs/files), while
    // writes/fetch/other/missing, a command that does more and one it does not show wait.
    const reviewerId = hub.createThread({
      projectId,
      agentId,
      permissionMode: "full",
      role: "reviewer",
      text: "",
    });
    for (const allowed of ["read", "search", "think", "execute git diff --stat"]) {
      await check(reviewerId, allowed, true);
    }
    for (const blocked of [
      "other",
      "fetch",
      "edit",
      "delete",
      "move",
      "missing",
      "execute",
      "execute rm -rf dist",
    ]) {
      await check(reviewerId, blocked, false);
    }

    // A command that does more than read, already shown when the coordinator gets full
    // access, still waits for the user.
    const coordinatorId = hub.openCoordinator(projectId, agentId);
    hub.send(coordinatorId, "execute rm -rf dist");
    await expect
      .poll(() => store.getThread(coordinatorId)!.status, { timeout: 10_000 })
      .toBe("waiting");
    hub.setPermissionMode(coordinatorId, "full");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(store.getThread(coordinatorId)!.status).toBe("waiting");
    await hub.cancel(coordinatorId);
    await hub.whenIdle(coordinatorId);
    hub.setPermissionMode(coordinatorId, "supervised");

    // A coordinator asks before a command, even one that only reads; the user switches to
    // « Accès complet » while it waits: the command that only reads is let through then.
    hub.send(coordinatorId, 'execute git grep -n "thought_level\\|effort" apps/server/src/');
    await expect
      .poll(() => store.getThread(coordinatorId)!.status, { timeout: 10_000 })
      .toBe("waiting");
    hub.setPermissionMode(coordinatorId, "full");
    await expect
      .poll(() => store.getThread(coordinatorId)!.status, { timeout: 10_000 })
      .toBe("idle");
    const answered = store.listItems(coordinatorId).findLast((i) => i.kind === "agent");
    expect(answered && "text" in answered ? answered.text : "").toBe("AUTO");

    // Coordinator in full permissionMode: a command that only reads passes; other commands,
    // a command it does not show, other/fetch/edits still wait on user.
    for (const allowed of ["read", "search", "think", "execute git log --oneline -5"]) {
      await check(coordinatorId, allowed, true);
    }
    for (const blocked of ["execute", "execute rm -rf dist", "other", "fetch", "edit"]) {
      await check(coordinatorId, blocked, false);
    }
  }, 60_000);
});

describe("messages written while the agent works", () => {
  const texts = (items: Item[]) => items.flatMap((i) => (i.kind === "user" ? [i.text] : []));
  /** Until the thread's agent asks the user something: its turn is then still under way. */
  const asking = (store: Store, threadId: string) =>
    expect.poll(() => store.getThread(threadId)?.status, { timeout: 15_000 }).toBe("waiting");
  const waiting = (store: Store, threadId: string) =>
    (store.getThread(threadId)?.queue ?? []).map((m) => m.text);

  it("wait in order, can be changed or taken out, and go one turn at a time", async () => {
    const { hub, store, client, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Premier",
    });
    for (const [n, text] of ["Deuxième", "À retirer", "Troisième"].entries()) {
      await hub.handle(client, { type: "thread.queue", requestId: `q${n}`, threadId, text });
    }
    expect(waiting(store, threadId)).toEqual(["Deuxième", "À retirer", "Troisième"]);
    // Nothing is said to the agent yet: only the first message is in the conversation.
    expect(texts(store.listItems(threadId))).toEqual(["Premier"]);
    const [second, removed] = store.getThread(threadId)!.queue!;
    await hub.handle(client, {
      type: "thread.queueEdit",
      requestId: "e1",
      threadId,
      id: second!.id,
      text: "  Deuxième, corrigé ",
    });
    await hub.handle(client, {
      type: "thread.queueEdit",
      requestId: "e2",
      threadId,
      id: removed!.id,
      text: " ",
    });
    expect(waiting(store, threadId)).toEqual(["Deuxième, corrigé", "Troisième"]);

    // Each goes when the turn before it ends, as a turn of its own.
    await expect
      .poll(() => texts(store.listItems(threadId)), { timeout: 20_000 })
      .toEqual(["Premier", "Deuxième, corrigé", "Troisième"]);
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)).not.toHaveProperty("queue");
    expect(store.listItems(threadId).filter((i) => i.kind === "agent").length).toBeGreaterThan(2);
    await expect(
      hub.handle(client, {
        type: "thread.queueEdit",
        requestId: "e3",
        threadId,
        id: second!.id,
        text: "Trop tard",
      }),
    ).rejects.toThrow("déjà parti");

    // Written just as the turn ended, with nothing before it: it is sent at once.
    await hub.handle(client, { type: "thread.queue", requestId: "q9", threadId, text: "Dernier" });
    expect(waiting(store, threadId)).toEqual([]);
    expect(texts(store.listItems(threadId)).at(-1)).toBe("Dernier");
    await hub.whenIdle(threadId);
  }, 30_000);

  it("go now when the user says so: the turn is stopped and the chosen one leaves first", async () => {
    const { hub, store, client, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Corrige la réponse",
    });
    // The agent asks before it acts: its turn would not end by itself.
    await asking(store, threadId);
    await hub.handle(client, { type: "thread.queue", requestId: "q1", threadId, text: "Ensuite" });
    await hub.handle(client, { type: "thread.queue", requestId: "q2", threadId, text: "Urgent" });
    const urgent = store.getThread(threadId)!.queue![1]!;
    await hub.handle(client, { type: "thread.queueSend", requestId: "s", threadId, id: urgent.id });
    // Full access only now: given earlier, it answers the open request and the turn may end
    // before « Urgent » is sent, which then leaves in line instead of first.
    await hub.handle(client, {
      type: "thread.setPermissionMode",
      threadId,
      permissionMode: "full",
    });
    // The turn under way is stopped, the chosen message goes, and the other follows it.
    await expect
      .poll(() => texts(store.listItems(threadId)), { timeout: 20_000 })
      .toEqual(["Corrige la réponse", "Urgent", "Ensuite"]);
    await hub.whenIdle(threadId);
    expect(store.getThread(threadId)).not.toHaveProperty("queue");
    await expect(
      hub.handle(client, { type: "thread.queueSend", requestId: "s2", threadId, id: urgent.id }),
    ).rejects.toThrow("déjà parti");
  }, 30_000);

  it("stay where they are after a stop, until the user sends them, and across a restart", async () => {
    const { dir, hub, store, client, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Corrige la réponse",
    });
    // The agent asks before it acts: the turn is still under way.
    await asking(store, threadId);
    await hub.handle(client, { type: "thread.queue", requestId: "q1", threadId, text: "Ensuite" });
    await hub.handle(client, { type: "thread.queue", requestId: "q2", threadId, text: "Enfin" });
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);
    // Stopped by the user: nothing starts by itself.
    expect(waiting(store, threadId)).toEqual(["Ensuite", "Enfin"]);
    expect(texts(store.listItems(threadId))).toEqual(["Corrige la réponse"]);
    // Written now, a message waits behind the others rather than jump the line.
    await hub.handle(client, { type: "thread.queue", requestId: "q3", threadId, text: "Après" });
    expect(waiting(store, threadId)).toEqual(["Ensuite", "Enfin", "Après"]);

    // Another server on the same data still has them.
    await hub.close();
    const again = new Store(path.join(dir, "state.sqlite"));
    const restarted = new Hub(again, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
    });
    // Closed before the first server's folder is removed: Windows keeps an open database.
    cleanups.unshift(async () => {
      await restarted.close();
      again.close();
    });
    const other = new TestClient();
    restarted.connect(other);
    expect(waiting(again, threadId)).toEqual(["Ensuite", "Enfin", "Après"]);
    expect(texts(again.listItems(threadId))).toEqual(["Corrige la réponse"]);

    // « Envoyer » sends the first, and the rest follow once its turn ends by itself.
    await restarted.handle(other, {
      type: "thread.setPermissionMode",
      threadId,
      permissionMode: "full",
    });
    await restarted.handle(other, { type: "thread.queueSend", requestId: "s", threadId });
    expect(waiting(again, threadId)).toEqual(["Enfin", "Après"]);
    await expect
      .poll(() => texts(again.listItems(threadId)), { timeout: 20_000 })
      .toEqual(["Corrige la réponse", "Ensuite", "Enfin", "Après"]);
    await restarted.whenIdle(threadId);
    expect(waiting(again, threadId)).toEqual([]);
  }, 40_000);

  it("share the line with what a coordinator leaves, which goes as one message of its own", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Premier",
    });
    hub.queueMessage(threadId, "Du coordinateur, un", "coordinator");
    hub.queueMessage(threadId, "Du coordinateur, deux", "coordinator");
    hub.queueMessage(threadId, "De l'utilisateur");
    expect(store.getThread(threadId)!.queue!.map((m) => m.from ?? "user")).toEqual([
      "coordinator",
      "coordinator",
      "user",
    ]);
    await expect
      .poll(() => store.listItems(threadId).filter((i) => i.kind === "user").length, {
        timeout: 20_000,
      })
      .toBe(3);
    await hub.whenIdle(threadId);
    expect(
      store
        .listItems(threadId)
        .flatMap((i) => (i.kind === "user" ? [[i.from ?? "user", i.text]] : [])),
    ).toEqual([
      ["user", "Premier"],
      ["coordinator", "Du coordinateur, un\n\nDu coordinateur, deux"],
      ["user", "De l'utilisateur"],
    ]);
    expect(store.getThread(threadId)).not.toHaveProperty("queue");
  }, 30_000);

  it("send what the user wrote on Discord after the coordinator's as the user's own", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Premier",
    });
    hub.queueMessage(threadId, "Du coordinateur", "coordinator");
    expect(hub.sendFromHermes(threadId, "De l'utilisateur, écrit sur Discord")).toBe("queued");
    await expect
      .poll(() => store.listItems(threadId).filter((i) => i.kind === "user").length, {
        timeout: 20_000,
      })
      .toBe(3);
    await hub.whenIdle(threadId);
    expect(
      store
        .listItems(threadId)
        .flatMap((i) => (i.kind === "user" ? [[i.from ?? "user", i.text]] : [])),
    ).toEqual([
      ["user", "Premier"],
      ["coordinator", "Du coordinateur"],
      ["hermes", "De l'utilisateur, écrit sur Discord"],
    ]);
  }, 30_000);

  it("are refused past the limit, and on a resolved thread", async () => {
    const { hub, store, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Corrige la réponse",
    });
    await asking(store, threadId);
    for (let n = 0; n < 20; n++) hub.queueMessage(threadId, `Message ${n}`);
    expect(() => hub.queueMessage(threadId, "De trop")).toThrow("attendent déjà");
    expect(waiting(store, threadId)).toHaveLength(20);
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);
    await hub.setArchived(threadId, true);
    expect(() => hub.queueMessage(threadId, "Encore")).toThrow("résolu");
  }, 30_000);
});

describe("a goal the agent works toward", () => {
  const said = (store: Store, threadId: string) =>
    store.listItems(threadId).flatMap((i) => (i.kind === "user" ? [i] : []));
  const goalOf = (store: Store, threadId: string) => store.getThread(threadId)?.goal;
  const settled = (store: Store, threadId: string, state: string) =>
    expect.poll(() => goalOf(store, threadId)?.state, { timeout: 20_000 }).toBe(state);

  it("takes turn after turn until the agent says it is reached", async () => {
    const { hub, store, client, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Les tests passent, atteint au tour 3",
      goal: {},
    });
    await settled(store, threadId, "reached");
    await hub.whenIdle(threadId);
    const goal = goalOf(store, threadId)!;
    expect(goal).toMatchObject({ text: "Les tests passent, atteint au tour 3", turns: 3 });
    expect(goal.maxTurns).toBe(GOAL_TURNS);
    expect(goal.endedAt).toBeGreaterThanOrEqual(goal.startedAt);
    // The goal as the user wrote it, then a short line for each turn after, marked as such.
    expect(said(store, threadId).map((i) => [i.text, i.from])).toEqual([
      ["Les tests passent, atteint au tour 3", undefined],
      [`Continue vers l'objectif (tour 2 sur ${GOAL_TURNS}).`, "goal"],
      [`Continue vers l'objectif (tour 3 sur ${GOAL_TURNS}).`, "goal"],
    ]);
    // Nothing follows a goal reached, and it cannot be taken up again.
    expect(said(store, threadId)).toHaveLength(3);
    await expect(
      hub.handle(client, {
        type: "thread.goalControl",
        requestId: "r",
        threadId,
        action: "resume",
      }),
    ).rejects.toThrow("atteint");
    await hub.handle(client, {
      type: "thread.goalControl",
      requestId: "s",
      threadId,
      action: "stop",
    });
    expect(store.getThread(threadId)).not.toHaveProperty("goal");
  }, 30_000);

  it("stops at its last turn, gets a few more when taken up again, and says when it is blocked", async () => {
    const { hub, store, client, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Premier message",
    });
    await hub.whenIdle(threadId);
    await hub.handle(client, {
      type: "thread.goal",
      requestId: "g",
      threadId,
      text: "Jamais fini",
      maxTurns: 2,
    });
    await settled(store, threadId, "exhausted");
    await hub.whenIdle(threadId);
    expect(goalOf(store, threadId)).toMatchObject({ turns: 2, maxTurns: 2 });
    expect(said(store, threadId).map((i) => i.text)).toEqual([
      "Premier message",
      "Objectif : Jamais fini",
      "Continue vers l'objectif (tour 2 sur 2).",
    ]);
    // Taken up again: a few more turns, then spent once more.
    await hub.handle(client, {
      type: "thread.goalControl",
      requestId: "r",
      threadId,
      action: "resume",
    });
    await expect
      .poll(() => goalOf(store, threadId)?.turns, { timeout: 20_000 })
      .toBe(2 + GOAL_MORE_TURNS);
    await settled(store, threadId, "exhausted");
    await hub.whenIdle(threadId);

    // A new goal replaces it; the agent says it cannot go on, and why.
    await hub.handle(client, {
      type: "thread.goal",
      requestId: "g2",
      threadId,
      text: "Déployer, impossible sans toi",
    });
    await settled(store, threadId, "blocked");
    await hub.whenIdle(threadId);
    expect(goalOf(store, threadId)).toMatchObject({
      turns: 1,
      reason: "il me faut la clé d'API",
    });
  }, 40_000);

  it("waits for the turn under way, pauses with a stop, and goes on after a restart", async () => {
    const { dir, hub, store, client, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Corrige la réponse",
    });
    // The agent asks before it acts: its turn is under way.
    await expect.poll(() => store.getThread(threadId)?.status, { timeout: 15_000 }).toBe("waiting");
    await hub.handle(client, {
      type: "thread.goal",
      requestId: "g",
      threadId,
      text: "Tout est fini, atteint au tour 2",
    });
    // Nothing is said while the turn runs.
    expect(goalOf(store, threadId)).toMatchObject({ state: "active", turns: 0 });
    // Paused by the user, then the turn stopped: nothing follows.
    await hub.handle(client, {
      type: "thread.goalControl",
      requestId: "p",
      threadId,
      action: "pause",
    });
    expect(goalOf(store, threadId)).toMatchObject({ state: "paused", reason: "Mis en pause." });
    await hub.handle(client, {
      type: "thread.goalControl",
      requestId: "r",
      threadId,
      action: "resume",
    });
    await hub.cancel(threadId);
    await hub.whenIdle(threadId);
    // Taken up again before the stop: the stop pauses it, and says so.
    expect(goalOf(store, threadId)).toMatchObject({ state: "paused", reason: "Tour arrêté." });
    expect(said(store, threadId)).toHaveLength(1);

    // Taken up while the server stops: the next server goes on with it.
    await hub.handle(client, {
      type: "thread.setPermissionMode",
      threadId,
      permissionMode: "full",
    });
    await hub.close();
    const again = new Store(path.join(dir, "state.sqlite"));
    again.updateThread(threadId, { goal: { ...goalOf(again, threadId)!, state: "active" } });
    const restarted = new Hub(again, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: path.join(dir, ".home"),
    });
    // Closed before the first server's folder is removed: Windows keeps an open database.
    cleanups.unshift(async () => {
      await restarted.close();
      again.close();
    });
    await settled(again, threadId, "reached");
    await restarted.whenIdle(threadId);
    expect(said(again, threadId).map((i) => i.text)).toEqual([
      "Corrige la réponse",
      "Objectif : Tout est fini, atteint au tour 2",
      `Continue vers l'objectif (tour 2 sur ${GOAL_TURNS}).`,
    ]);
  }, 40_000);
});

describe("project « Discussions »", () => {
  it("is made under the home folder the first time, then reused", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-test-"));
    const home = path.join(dir, ".home");
    mkdirSync(home);
    const store = new Store(path.join(dir, "state.sqlite"));
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, ".worktrees"),
      homeDir: home,
    });
    cleanups.push(async () => {
      await hub.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const client = new TestClient();
    hub.connect(client);

    const created = client.next((m) => m.type === "created");
    await hub.handle(client, { type: "project.discussions", requestId: "r1" });
    const id = ((await created) as { id: string }).id;
    const project = store.listProjects().find((p) => p.id === id);
    expect(project?.name).toBe("Discussions");
    expect(project?.path).toBe(path.join(home, "Projets", "Discussions"));
    expect(existsSync(project!.path)).toBe(true);

    // Another project elsewhere does not move it.
    const other = path.join(dir, "ailleurs", "app");
    mkdirSync(other, { recursive: true });
    hub.createProject("app", other);
    expect(hub.discussionsProject()).toBe(id);
    expect(store.listProjects()).toHaveLength(2);
  });
});

// Audit of 2026-11-25, N25: a screen whose connection died sends the user's action again on
// the next one, not knowing whether the first got there.
describe("an action a screen sends again", () => {
  it("is done once, from whichever connection it comes", async () => {
    const { hub, store, client, projectId } = setup();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    const send = { type: "thread.send" as const, threadId, text: "Deux", sendId: "envoi-1" };
    await hub.handle(client, send);
    await hub.whenIdle(threadId);
    const again = new TestClient();
    hub.connect(again);
    await hub.handle(again, send);
    await hub.whenIdle(threadId);
    const said = () =>
      store
        .listItems(threadId)
        .filter((i) => i.kind === "user")
        .map((i) => (i.kind === "user" ? i.text : ""));
    expect(said()).toEqual(["Un", "Deux"]);
    // Another action, said the same way, is another one.
    await hub.handle(again, { ...send, sendId: "envoi-2" });
    await hub.whenIdle(threadId);
    expect(said()).toEqual(["Un", "Deux", "Deux"]);
  });

  it("is done once when it comes again after the server started anew", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-test-"));
    mkdirSync(path.join(dir, ".home"));
    const open = () => {
      const store = new Store(path.join(dir, "state.sqlite"));
      const hub = new Hub(store, new Agents({ demo: true }), {
        worktreesDir: path.join(dir, ".worktrees"),
        homeDir: path.join(dir, ".home"),
      });
      const client = new TestClient();
      hub.connect(client);
      return { store, hub, client };
    };
    let server = open();
    cleanups.push(async () => {
      await server.hub.close();
      server.store.close();
      rmSync(dir, { recursive: true, force: true });
    });
    // The server stops before the screen hears its action got there (an update, a crash),
    // and starts again on the same database; the screen sends the action again.
    const restart = async () => {
      await server.hub.close();
      server.store.close();
      server = open();
    };
    const projectId = server.hub.createProject("demo", dir);
    const threadId = server.hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await server.hub.whenIdle(threadId);
    const said = () =>
      server.store
        .listItems(threadId)
        .filter((i) => i.kind === "user")
        .map((i) => (i.kind === "user" ? i.text : ""));
    // What the agent answered: a message done twice is answered twice.
    const answers = () => server.store.listItems(threadId).filter((i) => i.kind === "agent").length;
    const send = { type: "thread.send" as const, threadId, text: "Deux", sendId: "envoi-1" };
    await server.hub.handle(server.client, send);
    await server.hub.whenIdle(threadId);
    const answered = answers();
    await restart();
    await server.hub.handle(server.client, send);
    await server.hub.whenIdle(threadId);
    expect(said()).toEqual(["Un", "Deux"]);
    expect(answers()).toBe(answered);
    // « Reprendre » too: once.
    const resume = { type: "thread.resume" as const, threadId, sendId: "reprise-1" };
    await server.hub.handle(server.client, resume);
    await server.hub.whenIdle(threadId);
    const resumed = answers();
    expect(resumed).toBeGreaterThan(answered);
    await restart();
    await server.hub.handle(server.client, resume);
    await server.hub.whenIdle(threadId);
    expect(said()).toEqual(["Un", "Deux", RESUME_TEXT]);
    expect(answers()).toBe(resumed);
    // Another action, said the same way, is another one; and another device's of the same id.
    await server.hub.handle(server.client, { ...send, sendId: "envoi-2" });
    await server.hub.whenIdle(threadId);
    const phone = new TestClient("telephone-1");
    server.hub.connect(phone);
    await server.hub.handle(phone, send);
    await server.hub.whenIdle(threadId);
    expect(said()).toEqual(["Un", "Deux", RESUME_TEXT, "Deux", "Deux"]);
  });

  it("answers a permission once", async () => {
    const { hub, client, projectId } = setup();
    const listed = client.next((m) => m.type === "requests" && m.requests.length > 0);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Corrige la réponse",
    });
    const message = await listed;
    if (message.type !== "requests") throw new Error("unreachable");
    const answer = {
      type: "permission.respond" as const,
      threadId,
      itemId: message.requests[0]!.itemId,
      optionId: "allow",
      sendId: "reponse-1",
    };
    await hub.handle(client, answer);
    await hub.whenIdle(threadId);
    // Sent again after the item was answered: no error for the screen, nothing done.
    const errors = client.messages.length;
    await hub.handle(client, answer);
    expect(client.messages.slice(errors).filter((m) => m.type === "error")).toEqual([]);
  });

  it("does not burn a sendId when the first attempt fails, so retrying it succeeds", async () => {
    const { hub, store, client, projectId } = setup({ storageRetryMs: 20 });
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);
    const said = () =>
      store
        .listItems(threadId)
        .filter((i) => i.kind === "user")
        .map((i) => (i.kind === "user" ? i.text : ""));

    // Case 1: transient storage refusal on the first attempt must not burn the sendId.
    const diskFull = Object.assign(new Error("database or disk is full"), {
      code: "ERR_SQLITE_ERROR",
      errcode: 13,
    });
    const spyErr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const spyLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(store, "putItem").mockImplementationOnce(() => {
      throw diskFull;
    });
    const recovered = client.next((m) => m.type === "storage" && m.error === null);
    const first = { type: "thread.send" as const, threadId, text: "Deux", sendId: "envoi-disque" };
    await expect(hub.handle(client, first)).rejects.toThrow("Disque plein");
    await recovered;
    spyErr.mockRestore();
    spyLog.mockRestore();

    await hub.handle(client, first);
    await hub.whenIdle(threadId);
    expect(said()).toEqual(["Un", "Deux"]);

    // Case 2: logical refusal (archived thread) also leaves sendId retryable once unarchived.
    await hub.setArchived(threadId, true);
    const second = {
      type: "thread.send" as const,
      threadId,
      text: "Trois",
      sendId: "envoi-archive",
    };
    await expect(hub.handle(client, second)).rejects.toThrow();
    await hub.setArchived(threadId, false);
    await hub.handle(client, second);
    await hub.whenIdle(threadId);
    expect(said()).toEqual(["Un", "Deux", "Trois"]);
  });

  it("isolates sendIds per device so one device cannot suppress another's action", async () => {
    const { hub, store, client, projectId } = setup();
    const phone = new TestClient("phone-1");
    hub.connect(phone);
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Un",
    });
    await hub.whenIdle(threadId);

    // Paired device uses sendId "partage" first.
    await hub.handle(phone, {
      type: "thread.send",
      threadId,
      text: "Depuis le téléphone",
      sendId: "partage",
    });
    await hub.whenIdle(threadId);
    // Same device replaying it is deduplicated.
    await hub.handle(phone, {
      type: "thread.send",
      threadId,
      text: "Depuis le téléphone",
      sendId: "partage",
    });
    await hub.whenIdle(threadId);
    // Owner using the same sendId is NOT suppressed by the paired device.
    await hub.handle(client, {
      type: "thread.send",
      threadId,
      text: "Depuis l'ordinateur",
      sendId: "partage",
    });
    await hub.whenIdle(threadId);

    const said = store
      .listItems(threadId)
      .filter((i) => i.kind === "user")
      .map((i) => (i.kind === "user" ? i.text : ""));
    expect(said).toEqual(["Un", "Depuis le téléphone", "Depuis l'ordinateur"]);
  });
});

describe("Hub: a project on hold", () => {
  const said = (store: Store, id: string) => lastTurnSaid(store.listItems(id));

  it("stops its turns, holds what starts on its own, lets the user's messages and other projects through", async () => {
    const { hub, store, client, projectId, dir } = setup({ forceStopMs: 200 });
    const otherDir = path.join(dir, "autre");
    mkdirSync(otherDir);
    const other = hub.createProject("autre", otherDir);
    const create = (project: string, text: string, auto?: boolean) =>
      hub.createThread({ projectId: project, agentId: "demo", permissionMode: "full", text, auto });

    const frozen = create(projectId, "/fige");
    await expect.poll(() => said(store, frozen), { timeout: 10_000 }).toContain("Je réfléchis");

    await hub.handle(client, { type: "project.setPaused", projectId, paused: true });
    expect(hub.snapshot().projects.find((p) => p.id === projectId)?.paused).toBe(true);
    // Its turn at work is stopped.
    await hub.whenIdle(frozen);
    expect(store.getThread(frozen)?.status).not.toBe("running");

    // A planned task of it waits, even with every place free.
    const held = create(projectId, "/compact", true);
    expect(store.getThread(held)).toMatchObject({ status: "running", inLine: true });
    // Another project's goes at once, past the one on hold.
    const elsewhere = create(other, "/compact", true);
    await hub.whenIdle(elsewhere);
    expect(said(store, elsewhere)).toContain("Contexte compacté.");
    // What the user writes goes too.
    const mine = create(projectId, "/compact");
    await hub.whenIdle(mine);
    expect(said(store, mine)).toContain("Contexte compacté.");
    expect(store.getThread(held)?.inLine).toBe(true);

    // Going on lets it through.
    await hub.handle(client, { type: "project.setPaused", projectId, paused: false });
    expect(hub.snapshot().projects.find((p) => p.id === projectId)?.paused).toBeUndefined();
    await hub.whenIdle(held);
    expect(store.getThread(held)?.inLine).toBeUndefined();
    expect(said(store, held)).toContain("Contexte compacté.");
  });
});

describe("Hub: models per project", () => {
  it("keeps a project's own routes apart from the general ones, and the model of new discussions", async () => {
    const { hub, client, projectId } = setup();
    await hub.handle(client, {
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
    // Back to the general route: nothing of the project is kept.
    await hub.handle(client, { type: "coordinator.setRoute", kind: "default", projectId });
    expect(hub.coordinatorSettings().projectRoutes).toBeUndefined();
    await expect(
      hub.handle(client, {
        type: "coordinator.setRoute",
        kind: "bug",
        agentId: "demo",
        projectId: "parti",
      }),
    ).rejects.toThrow("n'existe plus");

    await hub.handle(client, { type: "discussions.setModel", agentId: "demo", model: "precis" });
    expect(hub.coordinatorSettings().loose).toEqual({ agentId: "demo", model: "precis" });
    await hub.handle(client, { type: "discussions.setModel" });
    expect(hub.coordinatorSettings().loose).toBeUndefined();
  });
});
