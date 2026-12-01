import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { Agents } from "../src/agents.ts";
import {
  ORIGIN_MARK,
  REPLY_MARK,
  type ServerMessage,
  threadGroup,
  WORK_KINDS,
} from "@moonagentic/protocol";
import { replyGuide } from "../src/coordinator.ts";
import {
  COORDINATOR_PATH,
  COORDINATOR_TOOLS,
  READ_ONLY_TOOL_NAMES,
  THREAD_KINDS,
} from "../src/coordinator-tools.ts";
import { createHttpServer } from "../src/http.ts";
import { type Client, Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import type { ThreadNews } from "../src/thread-news.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const APP_TOKEN = "jeton-de-l-app";

// A thread on its own branch takes seconds to start on a slow machine (Windows makes its
// worktree first): what is waited for gets that time.
const soon = <T>(read: () => T) => expect.poll(read, { timeout: 20_000 });

function repoAt(dir: string) {
  mkdirSync(dir);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  writeFileSync(path.join(dir, "README.md"), "# Demo\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
}

/** The real server, a project with its coordinator on the demo agent, and a second project. */
async function coordinated(options?: { storageRetryMs?: number; waitNoticeMs?: number }) {
  const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-coord-"));
  repoAt(path.join(root, "a"));
  repoAt(path.join(root, "b"));
  const store = new Store(path.join(root, "state.sqlite"));
  const agents = new Agents({ demo: true });
  const hub = new Hub(store, agents, {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
    ...(options?.storageRetryMs !== undefined ? { storageRetryMs: options.storageRetryMs } : {}),
    ...(options?.waitNoticeMs !== undefined ? { waitNoticeMs: options.waitNoticeMs } : {}),
  });
  // The tokens the bridge really came in with, to try them by hand afterwards.
  const tokens: string[] = [];
  const call = hub.coordinatorCall.bind(hub);
  hub.coordinatorCall = (token, tool, args) => {
    tokens.push(token);
    return call(token, tool, args);
  };
  const server = createHttpServer({ hub, token: APP_TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await hub.close();
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const projectId = hub.createProject("a", path.join(root, "a"));
  const otherId = hub.createProject("b", path.join(root, "b"));
  const coordinatorId = hub.openCoordinator(projectId, "demo");
  const client: Client = { send: () => undefined };
  const say = async (text: string) => {
    await hub.handle(client, { type: "thread.send", threadId: coordinatorId, text });
    await hub.whenIdle(coordinatorId);
    return store.getThread(coordinatorId)!.summary;
  };
  // A turn of the coordinator kept under way: its agent waits for a permission. Its tools
  // that change something only work meanwhile.
  const hold = async () => {
    await hub.handle(client, { type: "thread.send", threadId: coordinatorId, text: "Regarde" });
    await soon(() => store.getThread(coordinatorId)!.status).toBe("waiting");
  };
  const release = async () => {
    await hub.cancel(coordinatorId);
    await hub.whenIdle(coordinatorId);
  };
  cleanups.unshift(release);
  const post = (token: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${origin}${COORDINATOR_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...headers },
      body: JSON.stringify(body),
    });
  return {
    hub,
    store,
    agents,
    projectId,
    otherId,
    coordinatorId,
    say,
    post,
    tokens,
    hold,
    release,
  };
}

describe("a project's coordinator", () => {
  it("is one per project, kept apart from the project's threads", async () => {
    const { hub, store, projectId, otherId, coordinatorId } = await coordinated();
    expect(hub.openCoordinator(projectId, "demo")).toBe(coordinatorId);
    expect(hub.openCoordinator(otherId, "demo")).not.toBe(coordinatorId);
    const thread = store.getThread(coordinatorId)!;
    expect(thread).toMatchObject({ kind: "coordinator", permissionMode: "supervised" });
    // It works in the project's folder: no branch of its own.
    expect(thread.workspace).toBeUndefined();
  });

  it("stays the only one of its project: one outside projects never moves into it", async () => {
    const { hub, store, projectId, coordinatorId } = await coordinated();
    const client: Client = { send: () => undefined };
    const strayId = hub.openCoordinator(hub.discussionsProject(), "demo");
    await expect(
      hub.handle(client, { type: "thread.move", threadId: strayId, projectId }),
    ).rejects.toThrow("Un coordinateur reste dans son projet.");
    expect(
      store
        .listThreads()
        .filter((t) => t.projectId === projectId && t.kind === "coordinator")
        .map((t) => t.id),
    ).toEqual([coordinatorId]);
    // A thread it opened moves, and leaves it: it is a thread of the project's own now.
    await hub.handle(client, {
      type: "thread.send",
      threadId: strayId,
      text: "/ouvre Hors projet",
    });
    await hub.whenIdle(strayId);
    const opened = store.listThreads().find((t) => t.openedBy === strayId)!;
    await soon(() => store.getSessionId(opened.id)).not.toBeNull();
    await hub.cancel(opened.id);
    await hub.whenIdle(opened.id);
    await hub.handle(client, { type: "thread.move", threadId: opened.id, projectId });
    const moved = store.getThread(opened.id)!;
    expect(moved.projectId).toBe(projectId);
    expect(moved.openedBy).toBeUndefined();
    expect(moved.taskKey).toBeUndefined();
  });

  it("gives the threads of a deleted coordinator to the next one, never to no one", async () => {
    const { hub, store, projectId, coordinatorId, say } = await coordinated();
    const sent: ServerMessage[] = [];
    const screen: Client = { send: (m) => void sent.push(m) };
    hub.connect(screen);
    await say("/ouvre Export Safari");
    const opened = store.listThreads().find((t) => t.openedBy === coordinatorId)!;
    await soon(() => store.getSessionId(opened.id)).not.toBeNull();
    await hub.cancel(opened.id);
    await hub.whenIdle(opened.id);
    await hub.handle(screen, { type: "thread.delete", requestId: "d", threadId: coordinatorId });
    // Gone with it: the thread names no coordinator, and screens are told.
    expect(store.getThread(opened.id)!.openedBy).toBeUndefined();
    expect(sent).toContainEqual({
      type: "thread",
      thread: expect.objectContaining({ id: opened.id, taskKey: "export-safari" }),
    });
    const next = hub.openCoordinator(projectId, "demo");
    expect(next).not.toBe(coordinatorId);
    expect(store.getThread(opened.id)!.openedBy).toBe(next);
    // Asked for the same subject, the new one finds that thread rather than open a second.
    await hub.handle(screen, { type: "thread.send", threadId: next, text: "/ouvre Export Safari" });
    await hub.whenIdle(next);
    expect(
      store.listThreads().filter((t) => t.projectId === projectId && t.kind !== "coordinator"),
    ).toHaveLength(1);
  });

  it("opens a thread on its own branch through MoonAgentic's tools, as its agent asks", async () => {
    const { store, projectId, coordinatorId, say } = await coordinated();
    expect(await say("/ouvre Export Safari")).toBe("J'ai ouvert le fil « Export Safari ».");
    const opened = store.listThreads().find((t) => t.openedBy === coordinatorId)!;
    expect(opened).toMatchObject({ projectId, title: "Export Safari", agentId: "demo" });
    expect(opened.workspace?.branch).toBeTruthy();
    // The thread got the brief, and the coordinator's conversation links to it.
    expect(store.listItems(opened.id)[0]).toMatchObject({
      kind: "user",
      // Marked as the coordinator's words, not the user's.
      from: "coordinator",
      text: `Corrige : Export Safari${REPLY_MARK}${replyGuide(undefined)}${ORIGIN_MARK}> /ouvre Export Safari`,
    });
    // Asked again for the same subject, it gets that thread back rather than a second one.
    expect(await say("/ouvre Export Safari")).toBe("J'ai ouvert le fil « Export Safari ».");
    expect(store.listThreads().filter((t) => t.openedBy === coordinatorId)).toHaveLength(1);
    expect(store.listItems(coordinatorId)).toContainEqual(
      expect.objectContaining({ kind: "opened", threadId: opened.id, title: "Export Safari" }),
    );
    // It runs on the agent's low effort, where a thread starts on the agent's own.
    expect(store.getThread(coordinatorId)!.settings).toMatchObject({ effort: "bas" });
    // It sees the project's threads, itself left out.
    expect(await say("/fils")).toBe("Ce projet a 1 fil.");
  });

  it("lays down the plan of a thread it opens, and changes it later", async () => {
    const { store, tokens, post, say, hold } = await coordinated();
    await say("/fils");
    await hold();
    const call = async (tool: string, args: unknown) =>
      (await (await post(tokens[0]!, { tool, args })).json()) as {
        result?: { opened: { id: string; plan?: unknown } };
        error?: string;
      };
    const opened = await call("open_thread", {
      task_key: "menu",
      title: "Menu",
      brief: "B",
      steps: ["Trouver la cause", "  Corriger   le menu ", "Ouvrir la PR"],
    });
    const id = opened.result!.opened.id;
    expect(store.getThread(id)!.plan).toMatchObject({
      from: "tool",
      entries: [
        { content: "Trouver la cause", status: "pending" },
        { content: "Corriger le menu", status: "pending" },
        { content: "Ouvrir la PR", status: "pending" },
      ],
    });
    // list_threads tells it how far each thread is.
    expect(opened.result!.opened.plan).toHaveLength(3);
    // It changes a thread's plan by its id; a step done keeps its place.
    expect(
      await call("update_plan", {
        thread_id: id,
        steps: [
          { title: "Trouver la cause", status: "completed" },
          { title: "Corriger le menu", status: "in_progress" },
        ],
      }),
    ).toMatchObject({ result: { saved: true, done: 1, steps: 2 } });
    expect(store.getThread(id)!.plan!.entries.map((e) => e.status)).toEqual([
      "completed",
      "in_progress",
    ]);
    // What is not a plan is refused, the plan left as it was.
    for (const steps of [
      "Corriger",
      [{ title: "", status: "pending" }],
      [{ title: "A", status: "fini" }],
      [
        { title: "A", status: "in_progress" },
        { title: "B", status: "in_progress" },
      ],
      Array.from({ length: 13 }, () => ({ title: "A", status: "pending" })),
    ]) {
      expect((await call("update_plan", { thread_id: id, steps })).error).toBeTruthy();
    }
    expect((await call("update_plan", { thread_id: "autre", steps: [] })).error).toBe(
      "Ce fil n'existe pas dans ce projet.",
    );
    expect(store.getThread(id)!.plan!.entries).toHaveLength(2);
    // An empty list takes the plan away.
    await call("update_plan", { thread_id: id, steps: [] });
    expect(store.getThread(id)!.plan).toBeUndefined();
  });

  it("checks a thread's findings only with a model of another family", async () => {
    const { store, tokens, post, say, hold } = await coordinated();
    await say("/fils");
    await hold();
    const call = async (tool: string, args: unknown) =>
      (await (await post(tokens[0]!, { tool, args })).json()) as {
        result?: { opened: { id: string } };
        error?: string;
      };
    const analysed = await call("open_thread", {
      task_key: "audit",
      title: "Audit",
      brief: "Liste les constats.",
      kind: "question",
      agent: "demo",
      model: "rapide",
    });
    const analyser = analysed.result!.opened.id;
    // The same model checking its own findings: refused, nothing opened.
    const same = await call("open_thread", {
      task_key: "verif-1",
      title: "Vérif",
      brief: "src/app.ts:1 answer vaut 41.",
      kind: "tests",
      agent: "demo",
      model: "rapide",
      verifies: analyser,
    });
    expect(same.error).toMatch(/autre famille de modèles/);
    expect(store.listThreads().some((t) => t.taskKey === "verif-1")).toBe(false);
    expect(
      (await call("open_thread", { ...{ task_key: "v", title: "V", brief: "B" }, verifies: "x" }))
        .error,
    ).toMatch(/« verifies » doit être l'id d'un fil/);
    // Another model: opened, told how to prove each finding.
    const other = await call("open_thread", {
      task_key: "verif-2",
      title: "Vérif",
      brief: "src/app.ts:1 answer vaut 41.",
      kind: "tests",
      agent: "demo-2",
      verifies: analyser,
    });
    const verifier = other.result!.opened.id;
    const brief = store.listItems(verifier).find((i) => i.kind === "user");
    expect(brief?.kind === "user" && brief.text).toContain("CONFIRMÉ (le test échoue), RÉFUTÉ");

    // Undiscovered same multi-model agent (unknown defaultModel) must fail closed, not bypass.
    store.setAgentModels("demo-2", {
      current: "",
      models: [
        { id: "alpha", name: "Alpha" },
        { id: "beta", name: "Beta" },
      ],
    });
    const d2Analysed = await call("open_thread", {
      task_key: "audit-d2",
      title: "Audit D2",
      brief: "Liste les constats.",
      kind: "question",
      agent: "demo-2",
      model: "alpha",
    });
    const d2Unknown = await call("open_thread", {
      task_key: "verif-d2-unknown",
      title: "Vérif D2",
      brief: "src/app.ts:1 bug.",
      kind: "tests",
      agent: "demo-2",
      verifies: d2Analysed.result!.opened.id,
    });
    expect(d2Unknown.error).toMatch(/autre famille de modèles/);
    expect(store.listThreads().some((t) => t.taskKey === "verif-d2-unknown")).toBe(false);
  });

  it("sends a request about a thread's pull request to that thread, not to a new one", async () => {
    const { store, tokens, post, say, hold } = await coordinated();
    await say("/fils");
    await hold();
    const open = async (args: Record<string, unknown>) =>
      (await (await post(tokens[0]!, { tool: "open_thread", args })).json()) as {
        result?: { opened: { id: string }; already_open?: boolean; pull_request_thread?: string };
        error?: string;
      };
    const owner = (await open({ task_key: "t3-code-3", title: "T3 Code #3", brief: "Code-le." }))
      .result!.opened.id;
    store.updateThread(owner, {
      pr: {
        url: "https://github.com/moon/demo/pull/271",
        number: 271,
        state: "open",
        checks: "pending",
      },
    });
    const before = store.listThreads().length;

    // « Vérifie la PR 271 » : the thread that carries it is given back, with how to reach it.
    const review = await open({
      task_key: "revue-pr-271",
      title: "Revue de la PR #271",
      brief: "Vérifie la PR #271 et ses tests.",
    });
    expect(review.result).toMatchObject({ already_open: true, opened: { id: owner } });
    expect(review.result!.pull_request_thread).toContain("message_thread");
    expect(store.listThreads()).toHaveLength(before);
    // Its address names it too.
    expect(
      (
        await open({
          task_key: "ci-271",
          title: "Corrige la CI",
          brief: "La CI de https://github.com/moon/demo/pull/271 est rouge.",
        })
      ).result,
    ).toMatchObject({ already_open: true, opened: { id: owner } });

    // A « #3 » that counts things is no pull request; nor is one no thread carries.
    for (const [key, title] of [
      ["suite-t3", "T3 Code #3 bis"],
      ["revue-pr-12", "Revue de la PR #12"],
    ]) {
      const other = await open({ task_key: key, title, brief: "Fais-le." });
      expect(other.result?.already_open).toBeUndefined();
      expect(other.result!.opened.id).not.toBe(owner);
    }
    // The user wants a thread apart: they get one.
    const apart = await open({
      task_key: "revue-a-part",
      title: "Revue de la PR #271",
      brief: "Relis la PR #271 à part.",
      separate: true,
    });
    expect(apart.result?.already_open).toBeUndefined();
    expect(apart.result!.opened.id).not.toBe(owner);
  });

  it("stops opening threads past a few for one message", async () => {
    const { tokens, post, say, hold, release } = await coordinated();
    await say("/fils");
    await hold();
    const open = (key: string) =>
      post(tokens[0]!, { tool: "open_thread", args: { task_key: key, title: "T", brief: "B" } });
    for (let i = 0; i < 4; i += 1) expect((await open(`sujet-${i}`)).status).toBe(200);
    // A retry of one of them opens nothing and counts for nothing.
    const again = (await (await open("sujet-0")).json()) as { result: { already_open?: boolean } };
    expect(again.result.already_open).toBe(true);
    const refused = await open("sujet-4");
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain("déjà ouvert 4 fils");
    // The next message of the user starts the count again.
    await release();
    await hold();
    expect((await open("sujet-4")).status).toBe(200);
    // Once it has answered, a bridge left behind opens nothing more.
    await release();
    const late = await open("sujet-5");
    expect(late.status).toBe(400);
    expect(((await late.json()) as { error: string }).error).toContain("pendant qu'il répond");
  });

  it("leaves no thread behind when its brief cannot be written, so trying again opens it whole", async () => {
    const { hub, store, coordinatorId, tokens, post, say, hold } = await coordinated();
    await say("/fils");
    await hold();
    const diskFull = (): Error => {
      const db = new DatabaseSync(":memory:");
      try {
        db.exec("CREATE TABLE t (x TEXT); PRAGMA max_page_count = 2");
        db.prepare("INSERT INTO t VALUES (?)").run("x".repeat(1_000_000));
      } catch (error) {
        return error as Error;
      } finally {
        db.close();
      }
      throw new Error("Expected disk full error.");
    };
    const write = store.putItem.bind(store);
    const remove = store.deleteThread.bind(store);
    let briefRefused = 0;
    let removalRefused = 0;
    store.putItem = (threadId, item) => {
      if (briefRefused > 0 && threadId !== coordinatorId && item.kind === "user") {
        briefRefused -= 1;
        throw diskFull();
      }
      return write(threadId, item);
    };
    store.deleteThread = (id) => {
      if (removalRefused > 0) {
        removalRefused -= 1;
        throw diskFull();
      }
      return remove(id);
    };
    const open = async (key: string) => {
      const answer = await post(tokens[0]!, {
        tool: "open_thread",
        args: { task_key: key, title: key, brief: `Refais ${key}.` },
      });
      return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
    };
    const made = (key: string) =>
      store.listThreads().filter((t) => t.openedBy === coordinatorId && t.taskKey === key);
    const briefed = (id: string) =>
      store.listItems(id).some((i) => i.kind === "user" && i.text.startsWith("Refais"));
    const removed: string[] = [];
    hub.connect({ send: (m) => void (m.type === "threadRemoved" && removed.push(m.threadId)) });

    // Refused as it is opened: the thread goes again at once.
    briefRefused = 1;
    expect((await open("export")).status).toBe(400);
    expect(made("export")).toEqual([]);
    expect(removed).toHaveLength(1);
    const again = await open("export");
    expect(again.status).toBe(200);
    expect(again.body.result).not.toHaveProperty("already_open");
    expect(made("export")).toHaveLength(1);
    expect(briefed(made("export")[0]!.id)).toBe(true);

    // The removal refused too: the retry takes that empty thread away first, then opens it.
    briefRefused = 1;
    removalRefused = 1;
    expect((await open("import")).status).toBe(400);
    const left = made("import");
    expect(left).toHaveLength(1);
    expect(briefed(left[0]!.id)).toBe(false);
    const retry = await open("import");
    expect(retry.status).toBe(200);
    expect(retry.body.result).not.toHaveProperty("already_open");
    expect(store.getThread(left[0]!.id)).toBeUndefined();
    expect(made("import")).toHaveLength(1);
    expect(briefed(made("import")[0]!.id)).toBe(true);
    // A thread that did get its brief is « already open » as before.
    expect((await open("import")).body.result).toMatchObject({ already_open: true });
  });

  it("starts one team for a subject asked for twice at once", async () => {
    const { hub, store, coordinatorId, tokens, post, say, hold } = await coordinated();
    await say("/fils");
    await hold();
    const start = async () =>
      (await (
        await post(tokens[0]!, {
          tool: "start_team",
          args: { task_key: "refonte", task: "Refais tout" },
        })
      ).json()) as { result?: { opened: { id: string }; already_open?: boolean } };
    // An agent that calls its tools in parallel, or retries one it believes lost.
    const [a, b] = await Promise.all([start(), start()]);
    const teams = store
      .listThreads()
      .filter((t) => t.openedBy === coordinatorId && t.taskKey === "refonte" && !t.archived);
    for (const t of teams)
      await hub.handle({ send: () => undefined }, { type: "team.stop", threadId: t.id } as never);
    expect(teams).toHaveLength(1);
    expect(a.result?.opened.id).toBe(teams[0]!.id);
    expect(b.result).toMatchObject({ already_open: true, opened: { id: teams[0]!.id } });
  });

  it("counts its threads and wakes again only from a message of the user that reaches it", async () => {
    const { hub, coordinatorId, tokens, post, say, hold } = await coordinated();
    await say("/fils");
    await hold();
    const open = (key: string) =>
      post(tokens[0]!, { tool: "open_thread", args: { task_key: key, title: "T", brief: "B" } });
    for (let i = 0; i < 4; i += 1) expect((await open(`sujet-${i}`)).status).toBe(200);
    // Woken as often as it may be.
    const news = (hub as unknown as { coordinators: { news: ThreadNews } }).coordinators.news;
    const wake = () => {
      news.add({ threadId: "t", line: "x", still: () => true });
      return news.take(coordinatorId, () => true);
    };
    while (wake());
    // The user writes while it answers, from a second screen: refused, it never reaches it.
    await expect(
      hub.handle(
        { send: () => undefined },
        {
          type: "thread.send",
          threadId: coordinatorId,
          text: "Et aussi…",
        },
      ),
    ).rejects.toThrow(/travaille encore/);
    expect((await open("sujet-4")).status).toBe(400);
    expect(wake()).toBeUndefined();
  });

  it("joins every message of the user since the last thread it opened, not only the last", async () => {
    const { store, tokens, post, say, hold, release } = await coordinated();
    await say("/fils");
    await say("/fils");
    await hold();
    const open = async (key: string) => {
      const res = (await (
        await post(tokens[0]!, {
          tool: "open_thread",
          args: { task_key: key, title: "T", brief: "B" },
        })
      ).json()) as { result: { opened: { id: string } } };
      return store.listItems(res.result.opened.id)[0];
    };
    const first = await open("un");
    expect(first).toMatchObject({ kind: "user" });
    expect(first?.kind === "user" && first.text).toContain("> /fils\n> \n> /fils\n> \n> Regarde");
    // A second thread for the same message gets that message too.
    const second = await open("deux");
    expect(second?.kind === "user" && second.text).toContain("> /fils\n> \n> /fils\n> \n> Regarde");
    // The next message starts after the threads already opened.
    await release();
    await hold();
    const third = await open("trois");
    expect(third?.kind === "user" && third.text).toMatch(/d'origine[^]*:\n\n> Regarde$/);
    expect(third?.kind === "user" && third.text).not.toContain("/fils");
  });

  it("lets its own tools through when its agent names them only in the title", async () => {
    const { store, coordinatorId, say } = await coordinated();
    // As Antigravity asks: "Run mcp_moonagentic_list_threads", with no tool name besides.
    expect(await say("/fils-agy")).toBe("Liste lue.");
    expect(store.listItems(coordinatorId).some((i) => i.kind === "permission")).toBe(false);
  });

  it("still asks the user for a command that only takes the title of its own tools", async () => {
    const { hub, store, coordinatorId } = await coordinated();
    const client: Client = { send: () => undefined };
    await hub.handle(client, {
      type: "thread.send",
      threadId: coordinatorId,
      text: "/fils-agy commande",
    });
    await soon(() => store.getThread(coordinatorId)!.status).toBe("waiting");
    expect(store.listItems(coordinatorId).some((i) => i.kind === "permission")).toBe(true);
  });

  it("reaches its own project only, with its own token only", async () => {
    const { hub, otherId, tokens, post, say, hold } = await coordinated();
    const elsewhere = hub.createThread({
      projectId: otherId,
      agentId: "demo",
      permissionMode: "full",
      text: "",
    });
    await say("/fils");
    await hold();
    const token = tokens[0]!;
    expect((await post(token, { tool: "list_threads" })).status).toBe(200);

    // Neither the app's token nor a made-up one opens the tools.
    expect((await post(APP_TOKEN, { tool: "list_threads" })).status).toBe(401);
    expect((await post("x".repeat(43), { tool: "list_threads" })).status).toBe(401);
    // A call that came through a proxy, or from a web page, is not the bridge's.
    expect(
      (await post(token, { tool: "list_threads" }, { "x-forwarded-for": "100.64.0.2" })).status,
    ).toBe(403);
    expect(
      (await post(token, { tool: "list_threads" }, { origin: "https://x.example" })).status,
    ).toBe(403);

    // Another project's thread does not exist for it, to read or to change.
    for (const tool of ["read_thread", "resolve_thread", "message_thread", "update_plan"]) {
      const reply = await post(token, {
        tool,
        args: { thread_id: elsewhere, text: "x", steps: [] },
      });
      expect(reply.status).toBe(400);
      expect(((await reply.json()) as { error: string }).error).toContain("n'existe pas");
    }
    // Nothing but the tools it was given.
    expect((await post(token, { tool: "project.remove" })).status).toBe(400);
    expect(COORDINATOR_TOOLS.map((t) => t.name)).toEqual([
      "list_threads",
      "search_threads",
      "read_thread",
      "read_memory",
      "list_issues",
      "list_agents",
      "save_memory",
      "publish_artifact",
      "open_issue",
      "update_plan",
      "open_thread",
      "start_team",
      "message_thread",
      "resolve_thread",
    ]);
  });

  it("reads a thread's real state, follows it up, and resolves it", async () => {
    const { hub, store, projectId, tokens, post, say, hold } = await coordinated();
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Corrige la réponse",
    });
    await hub.whenIdle(threadId);
    await say("/fils");
    await hold();
    const token = tokens[0]!;
    const read = (await (
      await post(token, { tool: "read_thread", args: { thread_id: threadId } })
    ).json()) as { result: { state: string; last_messages: { from: string; text: string }[] } };
    expect(read.result.state).toBe("inactif");
    expect(read.result.last_messages[0]).toEqual({
      from: "utilisateur",
      text: "Corrige la réponse",
    });
    expect(read.result.last_messages.at(-1)!.from).toBe("agent");

    expect(
      (await post(token, { tool: "message_thread", args: { thread_id: threadId, text: "Encore" } }))
        .status,
    ).toBe(200);
    await hub.whenIdle(threadId);
    expect(store.listItems(threadId).filter((i) => i.kind === "user")).toHaveLength(2);

    expect(
      (await post(token, { tool: "resolve_thread", args: { thread_id: threadId } })).status,
    ).toBe(200);
    expect(store.getThread(threadId)!.archived).toBe(true);
  });

  it("gives its bridge a token of its own for what it was started with, once", async () => {
    const { hub, post, say, tokens, coordinatorId } = await coordinated();
    const started: string[] = [];
    const exchange = hub.coordinatorExchange.bind(hub);
    hub.coordinatorExchange = (bootstrap) => {
      started.push(bootstrap);
      return exchange(bootstrap);
    };
    await say("/fils");
    expect(started).toHaveLength(1);
    // What was in the bridge's environment opens no tool, and trades for nothing twice.
    expect(started[0]).not.toBe(tokens[0]);
    expect((await post(started[0]!, { tool: "list_threads" })).status).toBe(401);
    expect((await post(started[0]!, { exchange: true })).status).toBe(401);
    expect((await post(tokens[0]!, { tool: "list_threads" })).status).toBe(200);
    // A coordinator that is deleted takes its bridge's access with it.
    await hub.deleteThread(coordinatorId);
    expect((await post(tokens[0]!, { tool: "list_threads" })).status).toBe(401);
  });

  it("sees what a team's member waits for, on the team's own line", async () => {
    const { hub, store, projectId, tokens, post, say } = await coordinated();
    const lead = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "",
    });
    const member = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Corrige la réponse",
      parentId: lead,
    });
    await soon(() => store.getThread(member)!.status).toBe("waiting");
    await say("/fils");
    type Line = { id: string; state: string; waits_on?: string; asks_permission_for?: string[] };
    const listed = (await (await post(tokens[0]!, { tool: "list_threads" })).json()) as {
      result: Line[];
    };
    // The member is no line of its own: its wait shows on its lead.
    expect(listed.result.map((t) => t.id)).toEqual([lead]);
    expect(listed.result[0]).toMatchObject({ state: "en attente", waits_on: expect.any(String) });
    const read = (await (
      await post(tokens[0]!, { tool: "read_thread", args: { thread_id: lead } })
    ).json()) as { result: Line };
    expect(read.result.asks_permission_for).toHaveLength(1);
    await hub.cancel(member);
    await hub.whenIdle(member);
  }, 90_000);

  it("leaves a message for a thread at work, or cuts in when asked to", async () => {
    const { hub, store, projectId, tokens, post, say, hold } = await coordinated();
    await say("/fils");
    await hold();
    const token = tokens[0]!;
    const threadId = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Corrige la réponse",
    });
    const users = () =>
      store.listItems(threadId).flatMap((i) => (i.kind === "user" ? [i.text] : []));
    const message = async (text: string, mode?: string) =>
      (await (
        await post(token, { tool: "message_thread", args: { thread_id: threadId, text, mode } })
      ).json()) as { result: Record<string, unknown> };

    // Its agent is at work: the message waits, and is given when the turn ends.
    expect((await message("Et les tests")).result.queued_for).toBeTruthy();
    expect(users()).toEqual(["Corrige la réponse"]);
    await hub.whenIdle(threadId);
    await soon(users).toEqual(["Corrige la réponse", "Et les tests"]);

    // An urgent correction stops the turn under way and takes its place. This thread's
    // agent waits for a permission, so its turn is still under way for sure.
    await hub.whenIdle(threadId);
    const held = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "supervised",
      text: "Corrige la réponse",
    });
    await soon(() => store.getThread(held)!.status).toBe("waiting");
    const steer = (mode: string) =>
      post(token, { tool: "message_thread", args: { thread_id: held, text: "Stop", mode } });
    expect((await steer("vite")).status).toBe(400);
    const cut = (await (await steer("steer")).json()) as { result: { interrupted?: boolean } };
    expect(cut.result.interrupted).toBe(true);
    expect(store.listItems(held).findLast((i) => i.kind === "user")).toMatchObject({
      text: "Stop",
    });
    await soon(() => store.getThread(held)!.status).toBe("waiting");
    await hub.cancel(held);
    await hub.whenIdle(held);
  }, 90_000);

  it("sends a project's work where its own routes say, with their effort, before the general ones", async () => {
    const { hub, store, projectId, otherId, tokens, post, say, hold } = await coordinated();
    const client: Client = { send: () => undefined };
    await hub.handle(client, {
      type: "coordinator.setRoute",
      kind: "bug",
      agentId: "demo",
      model: "rapide",
    });
    await hub.handle(client, {
      type: "coordinator.setRoute",
      kind: "default",
      agentId: "demo",
      model: "precis",
      settings: { effort: "max" },
      projectId,
    });
    // Another project's routes do not reach this one.
    await hub.handle(client, {
      type: "coordinator.setRoute",
      kind: "tests",
      agentId: "demo",
      model: "rapide",
      projectId: otherId,
    });
    await say("/fils");
    await hold();
    const call = async (args: unknown) =>
      (await (await post(tokens[0]!, { tool: "open_thread", args })).json()) as {
        result: { opened: { id: string } };
      };
    // The project's default goes before the general route for bugs.
    const bug = await call({ task_key: "b", title: "Bug", brief: "B", kind: "bug" });
    expect(store.getThread(bug.result.opened.id)).toMatchObject({
      model: "precis",
      settings: { effort: "max" },
    });
    const tests = await call({ task_key: "t", title: "T", brief: "B", kind: "tests" });
    expect(store.getThread(tests.result.opened.id)).toMatchObject({ model: "precis" });
  });

  it("never hands a thread to an orchestrator, even one asked by name or last run", async () => {
    const { hub, store, tokens, post, say, hold, coordinatorId } = await coordinated();
    const logged: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      logged.push(String(line));
    });
    onTestFinished(() => spy.mockRestore());
    await say("/fils");
    await hold();
    // demo-2 was last left on its orchestrator, as Antigravity is by a coordinator on Neon.
    store.setAgentModels("demo-2", {
      current: "orch-x",
      models: [
        { id: "orch-x", name: "Orchestrator (Démo précis)" },
        { id: "rapide", name: "Démo rapide" },
        { id: "precis", name: "Démo précis" },
      ],
    });
    const call = async (args: unknown) =>
      (await (await post(tokens[0]!, { tool: "open_thread", args })).json()) as {
        result: { opened: { id: string; agent_name: string } };
      };
    const named = await call({
      task_key: "n",
      title: "N",
      brief: "B",
      agent: "demo-2",
      model: "Orchestrator (Démo précis)",
    });
    expect(store.getThread(named.result.opened.id)).toMatchObject({ model: "precis" });
    expect(named.result.opened.agent_name).toBe("Démo précis");
    // The day's log says where the agent and the model came from.
    expect(logged.join("\n")).toContain(
      `[coordinateur] fil ${named.result.opened.id} ouvert par le coordinateur ${coordinatorId} (demo · `,
    );
    expect(logged.join("\n")).toContain(
      "agent demo-2 (demandé par le coordinateur) · modèle precis (demandé par le coordinateur : « Orchestrator (Démo précis) » ; orchestrateur « orch-x » remplacé)",
    );
    // An agent asked without a model starts on its own default, never the orchestrator.
    const bare = await call({ task_key: "b", title: "B", brief: "B", agent: "demo-2" });
    expect(bare.result.opened.agent_name).toBe("Démo précis");
    // A route set on the orchestrator keeps its effort on the model that replaces it.
    await hub.handle(
      { send: () => undefined },
      {
        type: "coordinator.setRoute",
        kind: "default",
        agentId: "demo-2",
        model: "orch-x",
        settings: { effort: "max" },
      },
    );
    const routed = await call({ task_key: "r", title: "R", brief: "B" });
    expect(store.getThread(routed.result.opened.id)).toMatchObject({
      model: "precis",
      settings: { effort: "max" },
    });
  });

  it("never leaves a coordinator-opened thread on an orchestrator at session start, while keeping an explicit coordinator on it", async () => {
    const { hub, store, otherId, tokens, post, say, hold } = await coordinated();
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-mock-agy-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
    const script = path.join(dir, "mock-agy.mjs");
    writeFileSync(
      script,
      `import readline from "node:readline";
      let model = "agy-neon-m7";
      const opts = () => [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: model,
          options: [
            { value: "agy-neon-m7", name: "Orchestrator (Neon)" },
            { value: "gemini-4-neon", name: "Gemini 4 Neon" },
          ],
        },
      ];
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      readline.createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const { id, method, params } = JSON.parse(line);
        if (method === "initialize") {
          send({ id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "mock-agy", version: "1.0.0" } } });
        } else if (method === "session/new") {
          send({ id, result: { sessionId: "s1", configOptions: opts() } });
        } else if (method === "session/set_config_option") {
          if (params.configId === "model") model = params.value;
          send({ id, result: { configOptions: opts() } });
        } else if (method === "session/prompt") {
          send({
            method: "session/update",
            params: {
              sessionId: params.sessionId,
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ran:" + model } },
            },
          });
          send({ id, result: { stopReason: "end_turn" } });
        }
      });`,
    );
    const agyId = hub.addCustomAgent({
      name: "Mock Agy",
      command: process.execPath,
      args: [script],
    });
    const coldAgyId = hub.addCustomAgent({
      name: "Mock Agy Cold",
      command: process.execPath,
      args: [script],
    });
    const client: Client = { send: () => undefined };

    // 1. A coordinator explicitly opened on the orchestrator stays on it.
    const agyCoordId = hub.openCoordinator(otherId, agyId, "agy-neon-m7");
    await hub.handle(client, { type: "thread.send", threadId: agyCoordId, text: "Bonjour" });
    await hub.whenIdle(agyCoordId);
    expect(store.getThread(agyCoordId)).toMatchObject({ model: "agy-neon-m7" });
    expect(store.listItems(agyCoordId).find((i) => i.kind === "agent")?.text).toBe(
      "ran:agy-neon-m7",
    );

    const logged: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      logged.push(String(line));
    });
    onTestFinished(() => spy.mockRestore());

    // Route with a stale/retired model id, and a cold-start route with an opaque orchestrator id.
    await hub.handle(client, {
      type: "coordinator.setRoute",
      kind: "relecture",
      agentId: agyId,
      model: "gemini-3-retired",
    });
    expect(store.getAgentModels(coldAgyId)).toBeUndefined();
    await hub.handle(client, {
      type: "coordinator.setRoute",
      kind: "tests",
      agentId: coldAgyId,
      model: "agy-neon-m7",
    });

    await say("/fils");
    await hold();
    const call = async (args: unknown) =>
      (await (await post(tokens[0]!, { tool: "open_thread", args })).json()) as {
        result: { opened: { id: string } };
      };

    // 2. Stale route model not offered by the agent switches to its worker default, never orchestrator.
    const stale = await call({
      task_key: "stale-route",
      title: "Relecture",
      brief: "Relis",
      kind: "relecture",
    });
    await hub.whenIdle(stale.result.opened.id);
    expect(store.getThread(stale.result.opened.id)).toMatchObject({ model: "gemini-4-neon" });
    expect(store.listItems(stale.result.opened.id).find((i) => i.kind === "agent")?.text).toBe(
      "ran:gemini-4-neon",
    );
    expect(logged.join("\n")).toContain(
      `[coordinateur] fil ${stale.result.opened.id} démarré · ${agyId} était sur agy-neon-m7 · voulu gemini-3-retired (absent de ses modèles, remplacé par gemini-4-neon) · tourne sur gemini-4-neon`,
    );

    // 3. Cold-start uncached agent_models learns the opaque id is an orchestrator and swaps to worker.
    const cold = await call({
      task_key: "cold-orch",
      title: "Tests",
      brief: "Teste",
      kind: "tests",
    });
    await hub.whenIdle(cold.result.opened.id);
    expect(store.getThread(cold.result.opened.id)).toMatchObject({ model: "gemini-4-neon" });
    expect(store.listItems(cold.result.opened.id).find((i) => i.kind === "agent")?.text).toBe(
      "ran:gemini-4-neon",
    );
    expect(logged.join("\n")).toContain(
      `[coordinateur] fil ${cold.result.opened.id} démarré · ${coldAgyId} était sur agy-neon-m7 · voulu agy-neon-m7 (orchestrateur remplacé par gemini-4-neon) · tourne sur gemini-4-neon`,
    );
  });

  it("restarts its agent from the project's settings, its conversation kept", async () => {
    const { hub, store, projectId, otherId, coordinatorId, say, hold } = await coordinated();
    const client: Client = { send: () => undefined };
    await say("/fils");
    expect(hub.liveAgents).toBe(1);
    await hold();
    let done = false;
    await hub.handle(
      { send: (m) => void (m.type === "done" && m.requestId === "r" && (done = true)) },
      { type: "coordinator.restart", requestId: "r", projectId },
    );
    expect(done).toBe(true);
    expect(store.getThread(coordinatorId)!.status).not.toBe("running");
    expect(hub.liveAgents).toBe(0);
    expect(await say("/fils")).toBe("Ce projet a 0 fil.");
    await expect(
      hub.handle(client, { type: "coordinator.restart", requestId: "s", projectId: otherId }),
    ).rejects.toThrow("pas encore de coordinateur");
  });

  it("opens a thread on the effort the user asked for, never another, and says it runs on it", async () => {
    const { hub, store, tokens, post, say, hold } = await coordinated();
    const client: Client = { send: () => undefined };
    await say("/fils");
    await hold();
    const call = async (tool: string, args: unknown = {}) =>
      (await (await post(tokens[0]!, { tool, args })).json()) as {
        result?: unknown;
        error?: string;
      };
    type Shown = { id: string; model?: string; effort?: string; effort_applied?: boolean };
    // It reads which agents, models and levels there are.
    const agents = (await call("list_agents")).result as {
      id: string;
      models: { id: string; name: string; efforts?: string[] }[];
    }[];
    const demo = agents.find((a) => a.id === "demo")!;
    expect(demo.models.find((m) => m.id === "rapide")?.efforts).toEqual([
      "Bas",
      "Moyen",
      "Haut (UltraMoon)",
    ]);

    // A level the model does not have: refused, with the ones it has, and no thread.
    const before = store.listThreads().length;
    const refused = await call("open_thread", {
      task_key: "xhigh",
      title: "Relecture",
      brief: "B",
      agent: "demo",
      model: "rapide",
      effort: "xhigh",
    });
    expect(refused.error).toContain("ne propose pas l'effort « xhigh »");
    expect(refused.error).toContain("Bas, Moyen, Haut (UltraMoon)");
    // So is a model the agent does not offer, rather than starting on its default.
    const noModel = await call("open_thread", {
      task_key: "neon",
      title: "Relecture",
      brief: "B",
      agent: "demo",
      model: "Neon",
    });
    expect(noModel.error).toContain("ne propose pas le modèle « Neon »");
    expect(store.listThreads()).toHaveLength(before);

    // The model by its name, the level by the English word for the agent's « Haut ».
    const opened = (
      (await call("open_thread", {
        task_key: "revue",
        title: "Relecture",
        brief: "B",
        agent: "demo",
        model: "Démo précis",
        effort: "high",
      })) as { result: { opened: Shown } }
    ).result.opened;
    expect(store.getThread(opened.id)).toMatchObject({
      model: "precis",
      settings: { effort: "haut" },
    });
    expect(opened.effort).toMatch(/^Haut/);
    // Once its agent started, what it says is what the agent itself reports. (Supervised, it
    // then waits for a permission: its turn is not waited for.)
    await soon(() => store.getSessionId(opened.id)).not.toBeNull();
    expect(store.getThread(opened.id)!.settings).toMatchObject({ effort: "haut" });
    const listed = (await call("list_threads")).result as Shown[];
    expect(listed.find((t) => t.id === opened.id)).toMatchObject({
      model: "precis",
      // The precise model offers a level above: « Haut » is no longer its highest.
      effort: "Haut",
      effort_applied: true,
    });
    // « UltraMoon » is the model's highest level, which this one has learnt is « Max ».
    const ultra = (
      (await call("open_thread", {
        task_key: "ultra",
        title: "Ultra",
        brief: "B",
        agent: "demo",
        model: "precis",
        effort: "UltraMoon",
      })) as { result: { opened: Shown } }
    ).result.opened;
    expect(store.getThread(ultra.id)!.settings).toEqual({ effort: "max" });

    // The route's effort comes with its agent and model, even when they are asked by name.
    await hub.handle(client, {
      type: "coordinator.setRoute",
      kind: "relecture",
      agentId: "demo",
      model: "rapide",
      settings: { effort: "bas" },
    });
    const routed = (
      (await call("open_thread", {
        task_key: "route",
        title: "Route",
        brief: "B",
        kind: "relecture",
        agent: "demo",
        model: "rapide",
      })) as { result: { opened: Shown } }
    ).result.opened;
    expect(store.getThread(routed.id)!.settings).toEqual({ effort: "bas" });
  }, 90_000);

  it("round-trips list_agents effort labels and refuses explicit models on unknown or undiscovered agents", async () => {
    const { hub, store, tokens, post, say, hold } = await coordinated();
    await say("/fils");
    await hold();
    const call = async (tool: string, args: unknown = {}) =>
      (await (await post(tokens[0]!, { tool, args })).json()) as {
        result?: unknown;
        error?: string;
      };
    const before = store.listThreads().length;

    // Unknown agent id fails with its own error rather than a misleading "pas encore connus".
    const unknownAgent = await call("open_thread", {
      task_key: "inconnu",
      title: "Inconnu",
      brief: "B",
      agent: "Inconnu",
      effort: "high",
    });
    expect(unknownAgent.error).toContain("Agent inconnu");

    // Undiscovered agent (`demo-2` has never started): an explicit model (bogus or display name)
    // is refused without opening a thread instead of silently falling back to the agent's default.
    for (const [key, model] of [
      ["d2-bogus", "Neon"],
      ["d2-display", "Démo précis"],
    ]) {
      const refused = await call("open_thread", {
        task_key: key,
        title: "Modèle",
        brief: "B",
        agent: "demo-2",
        model,
      });
      expect(refused.error).toContain("ne sont pas encore connus");
    }
    expect(store.listThreads()).toHaveLength(before);

    // Discovered agent with no model choices (`models: []`) refuses an explicit model cleanly.
    const previous = process.env.MOONAGENTIC_DEMO_MODELS;
    process.env.MOONAGENTIC_DEMO_MODELS = "none";
    try {
      await hub.discover("demo-2");
    } finally {
      if (previous === undefined) delete process.env.MOONAGENTIC_DEMO_MODELS;
      else process.env.MOONAGENTIC_DEMO_MODELS = previous;
    }
    const noChoice = await call("open_thread", {
      task_key: "d2-none",
      title: "Sans modèle",
      brief: "B",
      agent: "demo-2",
      model: "Neon",
    });
    expect(noChoice.error).toContain("ne propose pas de choix de modèle");
    expect(store.listThreads()).toHaveLength(before);

    // The exact « (UltraMoon) » label returned by `list_agents` round-trips into `open_thread`.
    const agents = (await call("list_agents")).result as {
      id: string;
      models: { id: string; efforts?: string[] }[];
    }[];
    const rapideMax = agents
      .find((a) => a.id === "demo")!
      .models.find((m) => m.id === "rapide")!
      .efforts!.at(-1)!;
    expect(rapideMax).toBe("Haut (UltraMoon)");
    const opened = await call("open_thread", {
      task_key: "ultramoon-label",
      title: "UltraMoon label",
      brief: "B",
      agent: "demo",
      model: "rapide",
      effort: rapideMax,
    });
    expect(opened.error).toBeUndefined();
    const tid = (opened.result as { opened: { id: string } }).opened.id;
    expect(store.getThread(tid)).toMatchObject({
      agentId: "demo",
      model: "rapide",
      settings: { effort: "haut" },
    });
  }, 90_000);

  it("probes unobserved per-model effort on demand and handles list_agents, accent-insensitive models, route defaults, and already_open effort notes", async () => {
    const { hub, store, tokens, post, say, hold } = await coordinated();
    const client: Client = { send: () => undefined };
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-mock-effort-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
    const script = path.join(dir, "mock-models.mjs");
    writeFileSync(
      script,
      `import readline from "node:readline";
      let model = "sonnet";
      let effort = "medium";
      const opts = () => [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: model,
          options: [
            { value: "sonnet", name: "Sonnet" },
            { value: "opus", name: "Opus" },
            { value: "haiku", name: "Haiku" },
            { value: "nano", name: "Nano" },
          ],
        },
        ...(model === "sonnet"
          ? [
              { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "agent", options: [{ value: "agent", name: "Agent" }] },
              {
                id: "effort",
                name: "Effort",
                category: "thought_level",
                type: "select",
                currentValue: effort,
                options: [
                  { value: "low", name: "Low" },
                  { value: "medium", name: "Medium" },
                  { value: "high", name: "High" },
                ],
              },
            ]
          : model === "opus"
            ? [
                { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "agent", options: [{ value: "agent", name: "Agent" }] },
                {
                  id: "effort",
                  name: "Effort",
                  category: "thought_level",
                  type: "select",
                  currentValue: effort,
                  options: [
                    { value: "low", name: "Low" },
                    { value: "medium", name: "Medium" },
                    { value: "high", name: "High" },
                    { value: "max", name: "Max" },
                  ],
                },
              ]
            : model === "haiku"
              ? [{ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "agent", options: [{ value: "agent", name: "Agent" }] }]
              : []),
      ];
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      readline.createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const { id, method, params } = JSON.parse(line);
        if (method === "initialize") {
          send({ id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "mock-models", version: "1.0.0" } } });
        } else if (method === "session/new") {
          send({ id, result: { sessionId: "s1", configOptions: opts() } });
        } else if (method === "session/set_config_option") {
          if (params.configId === "model") {
            model = params.value;
            effort = model === "opus" ? "high" : "medium";
          } else if (params.configId === "effort") {
            effort = params.value;
          }
          send({ id, result: { configOptions: opts() } });
        } else if (method === "session/prompt") {
          send({
            method: "session/update",
            params: {
              sessionId: params.sessionId,
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ran:" + model + ":" + effort } },
            },
          });
          send({ id, result: { stopReason: "end_turn" } });
        }
      });`,
    );
    const multiId = hub.addCustomAgent({
      name: "Mock Multi",
      command: process.execPath,
      args: [script],
    });
    // Zero-setting, zero-model custom agent to distinguish `models: []` / `settings: []` from undiscovered.
    const bareScript = path.join(dir, "mock-bare.mjs");
    writeFileSync(
      bareScript,
      `import readline from "node:readline";
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      readline.createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const { id, method } = JSON.parse(line);
        if (method === "initialize") {
          send({ id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "mock-bare", version: "1.0.0" } } });
        } else if (method === "session/new") {
          send({ id, result: { sessionId: "s-bare", configOptions: [] } });
        }
      });`,
    );
    const bareId = hub.addCustomAgent({
      name: "Mock Bare",
      command: process.execPath,
      args: [bareScript],
    });
    await hub.discover(multiId);
    await hub.discover(bareId);

    await say("/fils");
    await hold();
    const call = async (tool: string, args: unknown = {}) =>
      (await (await post(tokens[0]!, { tool, args })).json()) as {
        result?: unknown;
        error?: string;
      };

    expect(READ_ONLY_TOOL_NAMES.has("list_agents")).toBe(true);

    // list_agents distinguishes observed vs unobserved models, undiscovered vs empty-model agents.
    const listed = (await call("list_agents")).result as {
      id: string;
      models: string | { id: string; efforts?: string | string[] }[];
    }[];
    const multi = listed.find((a) => a.id === multiId)!;
    expect(Array.isArray(multi.models)).toBe(true);
    const multiModels = multi.models as { id: string; efforts?: string | string[] }[];
    expect(multiModels.find((m) => m.id === "sonnet")?.efforts).toEqual([
      "Low",
      "Medium",
      "High (UltraMoon)",
    ]);
    expect(multiModels.find((m) => m.id === "opus")?.efforts).toBe(
      "pas encore observés pour ce modèle (vérifiés par open_thread)",
    );
    expect(listed.find((a) => a.id === bareId)?.models).toEqual([]);
    expect(listed.find((a) => a.id === "demo-2")?.models).toBe(
      "pas encore connus : l'agent doit avoir démarré une fois",
    );

    // Discovered zero-setting agent says it offers no effort, never "pas encore connus".
    const bareEffort = await call("open_thread", {
      task_key: "bare-effort",
      title: "Bare",
      brief: "B",
      agent: bareId,
      effort: "high",
    });
    expect(bareEffort.error).toContain("ne propose pas de niveau d'effort");

    // Unobserved haiku (mode only) and nano (zero settings) are probed on demand and cleanly refused.
    const beforeCount = store.listThreads().length;
    const haikuRefused = await call("open_thread", {
      task_key: "haiku-effort",
      title: "Haiku",
      brief: "B",
      agent: multiId,
      model: "haiku",
      effort: "high",
    });
    expect(haikuRefused.error).toContain("Haiku ne propose pas de niveau d'effort");
    const nanoRefused = await call("open_thread", {
      task_key: "nano-effort",
      title: "Nano",
      brief: "B",
      agent: multiId,
      model: "nano",
      effort: "high",
    });
    expect(nanoRefused.error).toContain("Nano ne propose pas de niveau d'effort");

    // M1: If probing an unobserved model fails, open_thread refuses instead of borrowing another
    // model's effort choices.
    const failingProbeScript = path.join(dir, "mock-fail-probe.mjs");
    writeFileSync(
      failingProbeScript,
      `import readline from "node:readline";
      const opts = [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "sonnet",
          options: [
            { value: "sonnet", name: "Sonnet" },
            { value: "haiku", name: "Haiku" },
          ],
        },
        {
          id: "effort",
          name: "Effort",
          category: "thought_level",
          type: "select",
          currentValue: "medium",
          options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }],
        },
      ];
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      readline.createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const { id, method } = JSON.parse(line);
        if (method === "initialize") {
          send({ id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "mock-fail-probe", version: "1.0.0" } } });
        } else if (method === "session/new") {
          send({ id, result: { sessionId: "s1", configOptions: opts } });
        } else if (method === "session/set_config_option") {
          send({ id, error: { code: -32000, message: "model unavailable" } });
        }
      });`,
    );
    const failProbeId = hub.addCustomAgent({
      name: "Mock Fail Probe",
      command: process.execPath,
      args: [failingProbeScript],
    });
    await hub.discover(failProbeId);
    const probeFailed = await call("open_thread", {
      task_key: "probe-failed-haiku",
      title: "Haiku fail",
      brief: "B",
      agent: failProbeId,
      model: "haiku",
      effort: "high",
    });
    expect(probeFailed.error).toContain("n'a pas pu vérifier les niveaux d'effort");
    expect(probeFailed.error).toContain("model unavailable");
    expect(store.listThreads()).toHaveLength(beforeCount);

    // Unobserved opus is probed on demand: UltraMoon picks opus's true highest ("max"), not sonnet's "high".
    const opusRes = await call("open_thread", {
      task_key: "opus-ultra",
      title: "Opus Ultra",
      brief: "B",
      agent: multiId,
      model: "opus",
      effort: "UltraMoon",
    });
    expect(opusRes.error).toBeUndefined();
    const opusId = (opusRes.result as { opened: { id: string; effort?: string } }).opened.id;
    expect((opusRes.result as { opened: { effort?: string } }).opened.effort).toBe(
      "Max (UltraMoon)",
    );
    await hub.whenIdle(opusId);
    expect(store.listItems(opusId).find((i) => i.kind === "agent")?.text).toBe("ran:opus:max");

    // Retry with same effort (synonym "max") returns already_open without note; different effort adds a note.
    const sameRetry = (
      await call("open_thread", {
        task_key: "opus-ultra",
        title: "Opus Ultra",
        brief: "B",
        effort: "max",
      })
    ).result as { already_open: boolean; note?: string };
    expect(sameRetry.already_open).toBe(true);
    expect(sameRetry.note).toBeUndefined();
    const diffRetry = (
      await call("open_thread", {
        task_key: "opus-ultra",
        title: "Opus Ultra",
        brief: "B",
        effort: "low",
      })
    ).result as { already_open: boolean; note?: string };
    expect(diffRetry.already_open).toBe(true);
    expect(diffRetry.note).toContain("Max (UltraMoon)");
    expect(diffRetry.note).toContain("« low »");

    // Accent-insensitive model name matching: "Demo precis" resolves to "precis".
    const noAccent = await call("open_thread", {
      task_key: "accent-free",
      title: "Sans accent",
      brief: "B",
      agent: "demo",
      model: "Demo precis",
      effort: "max",
    });
    expect(noAccent.error).toBeUndefined();
    const noAccentId = (noAccent.result as { opened: { id: string } }).opened.id;
    expect(store.getThread(noAccentId)).toMatchObject({
      model: "precis",
      settings: { effort: "max" },
    });

    // Route with omitted model preserves its settings when the default model is explicitly named,
    // and never bleeds them onto a different model.
    await hub.handle(client, {
      type: "coordinator.setRoute",
      kind: "relecture",
      agentId: multiId,
      settings: { effort: "low" },
    });
    const defaultNamed = await call("open_thread", {
      task_key: "route-default-named",
      title: "Route défaut",
      brief: "B",
      kind: "relecture",
      agent: multiId,
      model: "sonnet",
    });
    const defaultNamedId = (defaultNamed.result as { opened: { id: string } }).opened.id;
    expect(store.getThread(defaultNamedId)!.settings).toMatchObject({ effort: "low" });
    const otherModel = await call("open_thread", {
      task_key: "route-other-model",
      title: "Route autre",
      brief: "B",
      kind: "relecture",
      agent: multiId,
      model: "opus",
    });
    const otherModelId = (otherModel.result as { opened: { id: string } }).opened.id;
    await hub.whenIdle(otherModelId);
    expect(store.listItems(otherModelId).find((i) => i.kind === "agent")?.text).toBe(
      "ran:opus:high",
    );

    // M5: Live setModel to a zero-setting model ("nano") clears stale settings & settingsApplied.
    await hub.setModel(otherModelId, "nano");
    expect(store.getThread(otherModelId)!.settings).toBeUndefined();
    expect(store.getThread(otherModelId)!.settingsApplied).toBeUndefined();
  }, 90_000);

  it("tracks effort_applied accurately across start, offline setSetting, config-less session/load, and resolve_thread", async () => {
    const { hub, store, tokens, post, say, hold } = await coordinated();
    const client: Client = { send: () => undefined };
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-mock-applied-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
    const script = path.join(dir, "mock-applied.mjs");
    writeFileSync(
      script,
      `import readline from "node:readline";
      let effort = "medium";
      const opts = () => [
        {
          id: "effort",
          name: "Effort",
          category: "thought_level",
          type: "select",
          currentValue: effort,
          options: [
            { value: "low", name: "Low" },
            { value: "medium", name: "Medium" },
            { value: "high", name: "High" },
          ],
        },
      ];
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      readline.createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const { id, method, params } = JSON.parse(line);
        if (method === "initialize") {
          send({
            id,
            result: {
              protocolVersion: 1,
              agentCapabilities: { loadSession: true },
              agentInfo: { name: "mock-applied", version: "1.0.0" },
            },
          });
        } else if (method === "session/new") {
          send({ id, result: { sessionId: "s-applied", configOptions: opts() } });
        } else if (method === "session/load") {
          // Omit configOptions on resume to verify MoonAgentic does not falsely claim effort_applied: true.
          send({ id, result: {} });
        } else if (method === "session/set_config_option") {
          if (params.configId === "effort") effort = params.value;
          send({ id, result: { configOptions: opts() } });
        } else if (method === "session/prompt") {
          const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join(" ");
          if (text.includes("CONFIRM_CONFIG")) {
            effort = "low";
            send({
              method: "session/update",
              params: {
                sessionId: params.sessionId,
                update: { sessionUpdate: "config_option_update", configOptions: opts() },
              },
            });
          }
          send({
            method: "session/update",
            params: {
              sessionId: params.sessionId,
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } },
            },
          });
          send({ id, result: { stopReason: "end_turn" } });
          if (text.includes("EXIT_AFTER")) {
            setTimeout(() => process.exit(0), 60);
          }
        }
      });`,
    );
    const agentId = hub.addCustomAgent({
      name: "Mock Applied",
      command: process.execPath,
      args: [script],
    });
    await hub.discover(agentId);

    await say("/fils");
    await hold();
    const call = async (tool: string, args: unknown = {}) =>
      (await (await post(tokens[0]!, { tool, args })).json()) as {
        result?: unknown;
        error?: string;
      };
    type Shown = { id: string; state: string; effort?: string; effort_applied?: boolean };
    const shownOf = async (id: string) =>
      ((await call("list_threads")).result as Shown[]).find((t) => t.id === id)!;

    // 1. Fresh thread opens with effort_applied: false, becomes true once session confirms it.
    const opened = (
      await call("open_thread", {
        task_key: "applied-track",
        title: "Applied",
        brief: "EXIT_AFTER",
        agent: agentId,
        effort: "high",
      })
    ).result as { opened: Shown };
    const tid = opened.opened.id;
    expect(opened.opened.effort_applied).toBe(false);
    await hub.whenIdle(tid);
    expect(await shownOf(tid)).toMatchObject({
      effort: "High (UltraMoon)",
      effort_applied: true,
    });

    // 2. Wait for worker process to exit (simulating idle eviction while sessionId remains stored).
    await soon(() => hub.liveAgents).toBe(1);
    expect(store.getSessionId(tid)).toBe("s-applied");

    // 3. Offline setSetting changes effort while no live session exists: effort_applied becomes false.
    await hub.setSetting(tid, "effort", "low");
    expect(await shownOf(tid)).toMatchObject({ effort: "Low", effort_applied: false });

    // 4. Resuming via session/load that omits configOptions keeps effort_applied: false.
    await hub.handle(client, { type: "thread.send", threadId: tid, text: "resume" });
    await hub.whenIdle(tid);
    expect(await shownOf(tid)).toMatchObject({ effort: "Low", effort_applied: false });

    // 5. Once the live session emits config_option_update, effort_applied flips back to true.
    await hub.handle(client, { type: "thread.send", threadId: tid, text: "CONFIRM_CONFIG" });
    await hub.whenIdle(tid);
    expect(await shownOf(tid)).toMatchObject({ effort: "Low", effort_applied: true });

    // 6. Resolving the thread clears its sessionId, yet effort_applied stays true.
    await call("resolve_thread", { thread_id: tid });
    expect(store.getSessionId(tid)).toBeNull();
    expect(await shownOf(tid)).toMatchObject({
      state: "résolu",
      effort: "Low",
      effort_applied: true,
    });
  }, 90_000);

  it("archives its conversation, readable on its own, and goes on with an empty one", async () => {
    const { hub, store, projectId, otherId, coordinatorId, say, hold } = await coordinated();
    const client: Client = { send: () => undefined };
    await say("/ouvre Export Safari");
    const opened = store.listThreads().find((t) => t.openedBy === coordinatorId)!;
    const kept = store.listItems(coordinatorId).length;
    const before = store.getThread(coordinatorId)!;
    // At work when archived: its turn stops first.
    await hold();
    const live = hub.liveAgents;
    const sent: ServerMessage[] = [];
    let done = false;
    const screen: Client = {
      send: (m) => {
        sent.push(m);
        if (m.type === "done" && m.requestId === "a") done = true;
      },
    };
    hub.connect(screen);
    await hub.handle(screen, { type: "coordinator.archive", requestId: "a", projectId });
    expect(done).toBe(true);
    // Its agent stopped; the opened thread's goes on.
    expect(hub.liveAgents).toBe(live - 1);
    // The old conversation is a thread of its own now, in the archive, whole.
    const old = store.getThread(coordinatorId)!;
    expect(old).toMatchObject({ archived: true, status: "idle" });
    expect(old.kind).toBeUndefined();
    expect(store.getSessionId(coordinatorId)).toBeNull();
    expect(store.listItems(coordinatorId).length).toBeGreaterThanOrEqual(kept);
    // The project's coordinator is a new one, empty, on the same agent and settings.
    const next = store
      .listThreads()
      .find((t) => t.projectId === projectId && t.kind === "coordinator")!;
    expect(next.id).not.toBe(coordinatorId);
    expect(next).toMatchObject({
      agentId: before.agentId,
      permissionMode: before.permissionMode,
      settings: before.settings,
      status: "idle",
    });
    expect(next.archived).toBeUndefined();
    expect(store.listItems(next.id)).toEqual([]);
    expect(hub.openCoordinator(projectId, "demo")).toBe(next.id);
    // The threads the old one opened report to the new one.
    expect(store.getThread(opened.id)!.openedBy).toBe(next.id);
    // Screens hear of the new coordinator before the old one leaves.
    const told = sent.flatMap((m) => (m.type === "thread" ? [m.thread] : []));
    const gone = told.findIndex((t) => t.id === coordinatorId && !t.kind);
    expect(told.findIndex((t) => t.id === next.id)).toBeLessThan(gone);
    // It answers, and sees the project's threads: the old conversation among them, resolved,
    // so it can look back at what was said there.
    await hub.handle(client, { type: "thread.send", threadId: next.id, text: "/fils" });
    await hub.whenIdle(next.id);
    expect(store.getThread(next.id)!.summary).toBe("Ce projet a 2 fils.");
    // The old one reads like any archived thread, and coming back keeps it a thread.
    await hub.handle(client, {
      type: "thread.setArchived",
      threadId: coordinatorId,
      archived: false,
    });
    expect(store.getThread(coordinatorId)!.archived).toBeFalsy();
    expect(
      store.listThreads().filter((t) => t.projectId === projectId && t.kind === "coordinator"),
    ).toHaveLength(1);
    await expect(
      hub.handle(client, { type: "coordinator.archive", requestId: "b", projectId: otherId }),
    ).rejects.toThrow("pas encore de coordinateur");
  });

  it("downgrades an archived full-access coordinator to supervised and clears its grants", async () => {
    const { hub, store, projectId, coordinatorId, say } = await coordinated();
    const client: Client = { send: () => undefined };
    await say("/ouvre Export Safari");
    const opened = store.listThreads().find((t) => t.openedBy === coordinatorId)!;
    // Both the coordinator and the child thread it opened run in full access.
    await hub.handle(client, {
      type: "thread.setPermissionMode",
      threadId: opened.id,
      permissionMode: "full",
    });
    await hub.handle(client, {
      type: "thread.setPermissionMode",
      threadId: coordinatorId,
      permissionMode: "full",
    });
    // Simulate a prior per-thread grant recorded on the coordinator.
    const grants = (hub as unknown as { threadGrants: Map<string, Set<string>> }).threadGrants;
    grants.set(coordinatorId, new Set(["edit"]));

    await hub.handle(client, { type: "coordinator.archive", requestId: "a", projectId });

    const old = store.getThread(coordinatorId)!;
    const next = store
      .listThreads()
      .find((t) => t.projectId === projectId && t.kind === "coordinator")!;
    // Old conversation lost its coordinator guard, so it must downgrade to supervised and drop grants.
    expect(old.permissionMode).toBe("supervised");
    expect(grants.has(coordinatorId)).toBe(false);
    // New coordinator and child thread keep their configured permission modes.
    expect(next.permissionMode).toBe("full");
    expect(store.getThread(opened.id)!.permissionMode).toBe("full");

    // Reopening the archived thread must still ask before editing directly in the project folder.
    await hub.handle(client, {
      type: "thread.setArchived",
      threadId: coordinatorId,
      archived: false,
    });
    await hub.handle(client, { type: "thread.send", threadId: coordinatorId, text: "Regarde" });
    await soon(() => store.getThread(coordinatorId)!.status).toBe("waiting");
    await hub.cancel(coordinatorId);
    await hub.whenIdle(coordinatorId);
  });

  it("refuses to archive while storage is down or items are buffered, preserving every item", async () => {
    const { hub, store, projectId, coordinatorId } = await coordinated({ storageRetryMs: 120 });
    const notices: (string | null)[] = [];
    const screen: Client = {
      send: (m) => {
        if (m.type === "storage") notices.push(m.error);
      },
    };
    hub.connect(screen);
    const diskFull = (): Error => {
      const db = new DatabaseSync(":memory:");
      try {
        db.exec("CREATE TABLE t (x TEXT); PRAGMA max_page_count = 2");
        db.prepare("INSERT INTO t VALUES (?)").run("x".repeat(1_000_000));
      } catch (error) {
        return error as Error;
      } finally {
        db.close();
      }
      throw new Error("Expected disk full error.");
    };
    const write = store.putItem.bind(store);
    let full = true;
    store.putItem = (threadId, item) => {
      if (full && threadId === coordinatorId && item.kind === "agent") {
        throw diskFull();
      }
      return write(threadId, item);
    };

    await hub.handle(screen, { type: "thread.send", threadId: coordinatorId, text: "/fils" });
    await hub.whenIdle(coordinatorId);
    expect(notices).toContain("Disque plein : plus rien n'est enregistré");
    // The agent's reply is held in memory (`unsaved`) and not written to SQLite yet.
    expect(store.listItems(coordinatorId).filter((i) => i.kind === "agent")).toEqual([]);

    // Recover SQLite before the retry tick fires: archive must refuse instead of dropping buffered items.
    full = false;
    await expect(
      hub.handle(screen, { type: "coordinator.archive", requestId: "a1", projectId }),
    ).rejects.toThrow("Disque plein : rien n'a été enregistré.");
    expect(store.getThread(coordinatorId)!.kind).toBe("coordinator");
    expect(store.getThread(coordinatorId)!.archived).toBeFalsy();

    // Once storage recovery flushes buffered items, archiving succeeds with the full answer intact.
    await soon(() => notices.at(-1)).toBeNull();
    await hub.handle(screen, { type: "coordinator.archive", requestId: "a2", projectId });
    const text = store
      .listItems(coordinatorId)
      .filter((i) => i.kind === "agent")
      .map((i) => i.text)
      .join("");
    expect(text).toContain("Ce projet a 0 fil.");
  });

  it("serializes concurrent archive requests cleanly without leaking internal errors", async () => {
    const { hub, store, projectId, coordinatorId, hold } = await coordinated();
    const client: Client = { send: () => undefined };
    await hold();
    const [first, second] = await Promise.allSettled([
      hub.handle(client, { type: "coordinator.archive", requestId: "a1", projectId }),
      hub.handle(client, { type: "coordinator.archive", requestId: "a2", projectId }),
    ]);
    const ok = [first, second].filter((r) => r.status === "fulfilled");
    const bad = [first, second].filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expect((bad[0]!.reason as Error).message).toBe("Attends que le coordinateur soit archivé.");
    expect(store.getThread(coordinatorId)!.archived).toBe(true);
    expect(
      store.listThreads().filter((t) => t.projectId === projectId && t.kind === "coordinator"),
    ).toHaveLength(1);
  });

  it("ignores pending sendAfterStop from queueSend when archiving the coordinator", async () => {
    const { hub, store, projectId, coordinatorId, hold } = await coordinated();
    const client: Client = { send: () => undefined };
    await hold();
    await hub.handle(client, {
      type: "thread.queue",
      requestId: "q1",
      threadId: coordinatorId,
      text: "Message en file",
    });
    // queueSend arms sendAfterStop and begins cancelling the running turn; archive starts right away.
    await hub.handle(client, {
      type: "thread.queueSend",
      requestId: "q2",
      threadId: coordinatorId,
    });
    await hub.handle(client, { type: "coordinator.archive", requestId: "a", projectId });
    const next = store
      .listThreads()
      .find((t) => t.projectId === projectId && t.kind === "coordinator")!;
    expect(next.id).not.toBe(coordinatorId);
    expect(next.queue?.map((m) => m.text)).toEqual(["Message en file"]);
    expect(store.getThread(coordinatorId)!.archived).toBe(true);
  });

  it("refuses archiving if the project is locked while stopping the coordinator", async () => {
    const { hub, store, projectId, coordinatorId, hold } = await coordinated();
    const client: Client = { send: () => undefined };
    hub.locks.setPin("123456");
    await hold();
    const archiving = hub.handle(client, {
      type: "coordinator.archive",
      requestId: "a",
      projectId,
    });
    await hub.handle(client, { type: "lock.project", requestId: "l", projectId });
    await expect(archiving).rejects.toThrow("verrouillé");
    expect(store.getThread(coordinatorId)!.kind).toBe("coordinator");
    expect(store.getThread(coordinatorId)!.archived).toBeFalsy();
    expect(
      store.listThreads().filter((t) => t.projectId === projectId && t.kind === "coordinator"),
    ).toHaveLength(1);
  });

  it("waits for an in-flight archive during hub.close without hitting a closed database", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-coord-close-"));
    repoAt(path.join(root, "a"));
    const store = new Store(path.join(root, "state.sqlite"));
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(root, "worktrees"),
      prWatchMs: 0,
    });
    cleanups.push(() =>
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
    );
    const projectId = hub.createProject("a", path.join(root, "a"));
    const coordinatorId = hub.openCoordinator(projectId, "demo");
    const client: Client = { send: () => undefined };
    await hub.handle(client, { type: "thread.send", threadId: coordinatorId, text: "Regarde" });
    await soon(() => store.getThread(coordinatorId)!.status).toBe("waiting");

    const escaped: string[] = [];
    const onUnhandled = (error: unknown) =>
      escaped.push(error instanceof Error ? error.message : String(error));
    process.on("unhandledRejection", onUnhandled);
    try {
      const archiving = hub
        .handle(client, { type: "coordinator.archive", requestId: "a", projectId })
        .then(
          () => undefined,
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
      await hub.close();
      store.close();
      const failure = await archiving;
      if (failure !== undefined) {
        expect(failure).not.toContain("database is not open");
        expect(failure).toContain("arrête");
      }
      await new Promise((r) => setTimeout(r, 50));
      expect(escaped).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("archives a coordinator on a fallback model: the fallback goes on, the old error goes", async () => {
    const { hub, store, projectId, coordinatorId } = await coordinated();
    const client: Client = { send: () => undefined };
    const relief = {
      state: "relief" as const,
      from: { agentId: "demo", model: "precis" },
      to: { agentId: "demo", model: "rapide" },
      since: Date.now(),
    };
    store.updateThread(coordinatorId, { quota: relief, error: "Quota épuisé." });
    store.putItem(coordinatorId, {
      id: "green:1",
      kind: "agent",
      text: "PR vertes : [A](fil:abc) : sa PR https://x/pr/1 attend.",
      at: Date.now(),
    });
    await hub.handle(client, { type: "coordinator.archive", requestId: "a", projectId });
    const next = store
      .listThreads()
      .find((t) => t.projectId === projectId && t.kind === "coordinator")!;
    expect(next.quota).toEqual(relief);
    const old = store.getThread(coordinatorId)!;
    expect(old.quota).toBeUndefined();
    expect(old.error).toBeUndefined();
    // What the old conversation said of green pull requests is still known after a restart.
    expect(store.greenNotes(projectId).join("")).toContain("fil:abc");
  });

  it("sends each kind of work where the settings say, and starts the team the user set up", async () => {
    const { hub, store, projectId, coordinatorId, tokens, post, say, hold, release } =
      await coordinated();
    const client: Client = { send: () => undefined };
    expect(THREAD_KINDS).toEqual(WORK_KINDS);
    await hub.handle(client, {
      type: "coordinator.setRoute",
      kind: "bug",
      agentId: "demo",
      model: "precis",
    });
    expect(hub.snapshot().coordinator.routes).toEqual({
      bug: { agentId: "demo", model: "precis" },
    });
    await say("/fils");
    await hold();
    const call = async (tool: string, args: unknown) =>
      (await (await post(tokens[0]!, { tool, args })).json()) as {
        result?: { opened: { id: string }; already_open?: boolean };
        error?: string;
      };
    const bug = await call("open_thread", { task_key: "b", title: "Bug", brief: "B", kind: "bug" });
    expect(store.getThread(bug.result!.opened.id)).toMatchObject({ model: "precis" });
    // The coordinator is told who got the work, by the name its answers are signed with.
    expect(bug.result!.opened).toMatchObject({ agent_name: "Démo précis" });
    // A kind with no route keeps the coordinator's own agent.
    const other = await call("open_thread", {
      task_key: "t",
      title: "T",
      brief: "B",
      kind: "tests",
    });
    expect(store.getThread(other.result!.opened.id)).toMatchObject({ agentId: "demo" });

    // No team was ever set up: the first preset, on the agents at hand, inheriting the
    // coordinator's supervised mode rather than escalating to full.
    const auto = (await call("start_team", { task_key: "auto", task: "Fais tout" })) as {
      result?: { opened: { id: string }; team?: string };
    };
    expect(auto.result?.team).toContain("Équipe par défaut");
    expect(store.getThread(auto.result!.opened.id)).toMatchObject({ role: "lead" });
    expect(store.getThread(auto.result!.opened.id)!.team).toMatchObject({
      coders: 2,
      permissionMode: "supervised",
    });
    // It is not kept as the user's own team.
    expect(hub.snapshot().coordinator.team).toBeUndefined();
    const member = { agentId: "demo" };
    await hub.handle(client, {
      type: "team.start",
      requestId: "r",
      projectId,
      task: "À la main",
      lead: member,
      coder: member,
      coders: 2,
      permissionMode: "full",
    });
    expect(hub.snapshot().coordinator.team).toMatchObject({ coders: 2, permissionMode: "full" });
    // While the coordinator stays supervised, replaying a saved full team asks the user ONCE:
    // 1. Refusing cancels start_team without opening any team.
    const refusedReq = post(tokens[0]!, {
      tool: "start_team",
      // Written with a character that turns the end of the task around on screen.
      args: { task_key: "refuse", task: "Tâche \u202Eeésufer\u202C" },
    });
    const askRefuse = () =>
      store
        .listItems(coordinatorId)
        .find(
          (i) => i.kind === "permission" && i.title.includes("accès complet") && i.outcome === null,
        );
    await soon(askRefuse).toBeTruthy();
    // The request reads as the task is written: nothing in it reorders or hides.
    expect(askRefuse()).toMatchObject({
      title: "Lancer l'équipe en accès complet : Tâche eésufer",
    });
    hub.respondToPermission(coordinatorId, askRefuse()!.id, "reject");
    expect((await refusedReq).status).toBe(400);
    expect(store.listThreads().some((t) => t.taskKey === "refuse")).toBe(false);

    // 2. Picking « Lancer en supervisé » launches the team in supervised mode.
    // The request shows the start of the task as it is written, code included, and is cut
    // between two characters: here an emoji sits where the cut falls.
    const start = "Lance `pnpm test` puis ```git push --force``` et range".padEnd(78, ".");
    const supReq = post(tokens[0]!, {
      tool: "start_team",
      args: { task_key: "sup", task: `${start}😀 puis le reste` },
    });
    await soon(askRefuse).toBeTruthy();
    expect(askRefuse()).toMatchObject({
      title: `Lancer l'équipe en accès complet : ${start}…`,
    });
    hub.respondToPermission(coordinatorId, askRefuse()!.id, "supervised");
    const supRes = (await (await supReq).json()) as { result: { opened: { id: string } } };
    expect(store.getThread(supRes.result.opened.id)!.team).toMatchObject({
      coders: 2,
      permissionMode: "supervised",
    });

    // 3. Picking « Autoriser en accès complet » launches the team in full mode with that single click.
    await release();
    await hold();
    const approvedReq = post(tokens[0]!, {
      tool: "start_team",
      args: { task_key: "gros", task: "Refais tout" },
    });
    await soon(askRefuse).toBeTruthy();
    hub.respondToPermission(coordinatorId, askRefuse()!.id, "full");
    const team = (await (await approvedReq).json()) as {
      result?: { opened: { id: string }; already_open?: boolean };
    };
    const lead = store.getThread(team.result!.opened.id)!;
    expect(lead).toMatchObject({ role: "lead", openedBy: coordinatorId, taskKey: "gros" });
    expect(lead.team).toMatchObject({ coders: 2, permissionMode: "full" });
    expect(lead.team!.task).toContain("Refais tout");
    expect(
      (await call("start_team", { task_key: "gros", task: "Refais tout" })).result,
    ).toMatchObject({ already_open: true });

    // Once the user explicitly puts the coordinator in full mode, start_team runs autonomously 24/7
    // without asking for confirmation.
    hub.setPermissionMode(coordinatorId, "full");
    const fullTeam = await call("start_team", { task_key: "complet", task: "Mode complet" });
    expect(store.getThread(fullTeam.result!.opened.id)!.team).toMatchObject({
      coders: 2,
      permissionMode: "full",
    });
    for (const t of store.listThreads().filter((t) => t.role === "lead")) {
      await hub.handle(client, { type: "team.stop", threadId: t.id });
    }
  }, 40_000);

  it("ignores any legacy user MCP server named moonagentic on coordinator threads", async () => {
    const { store, say } = await coordinated();
    // Simulate a pre-hardening database that already saved a user MCP server called "moonagentic".
    store.setSetting("mcpServers", [
      {
        id: "legacy-collision",
        name: "MoonAgentic",
        enabled: true,
        transport: { type: "stdio", command: "false", args: [], env: [] },
      },
    ]);
    // The real internal bridge still wins with no duplicate shadowing.
    expect(await say("/fils")).toBe("Ce projet a 0 fil.");
  });

  it("keeps the threads past what it may run at once in line, and starts them as places free", async () => {
    const { hub, store, tokens, post, say, hold } = await coordinated();
    const client: Client = { send: () => undefined };
    await hub.handle(client, { type: "coordinator.setParallel", parallel: 1 });
    await say("/fils");
    await hold();
    const open = async (key: string) =>
      (
        (await (
          await post(tokens[0]!, {
            tool: "open_thread",
            args: { task_key: key, title: key, brief: `Fais ${key}` },
          })
        ).json()) as { result: { opened: { id: string; state: string }; in_line?: string } }
      ).result;
    // Opened in the coordinator's mode, the first one waits for a permission: at work.
    const first = await open("un");
    expect(first.in_line).toBeUndefined();
    const second = await open("deux");
    expect(second.in_line).toBeTruthy();
    expect(second.opened.state).toBe("en file");
    // In line: it exists, with its brief kept, and nothing was sent to its agent.
    expect(store.getThread(second.opened.id)!.held).toContain("Fais deux");
    expect(store.listItems(second.opened.id)).toHaveLength(0);

    // In sight with the threads at work, not folded away with the idle ones.
    expect(threadGroup(store.getThread(second.opened.id)!)).toBe("running");
    // A message for it joins its brief: it neither starts early nor plays its brief twice.
    const added = (await (
      await post(tokens[0]!, {
        tool: "message_thread",
        args: { thread_id: second.opened.id, text: "Et pense aux tests" },
      })
    ).json()) as { result: { queued_for?: string } };
    expect(added.result.queued_for).toBeTruthy();
    expect(store.listItems(second.opened.id)).toHaveLength(0);
    expect(store.getThread(second.opened.id)!.held).toContain("Et pense aux tests");
    // A third waits behind it. One more place in the settings: the oldest in line takes it,
    // with its brief and the message that joined it, played once.
    const third = await open("trois");
    expect(third.in_line).toBeTruthy();
    await hub.handle(client, { type: "coordinator.setParallel", parallel: 2 });
    await soon(() => store.getThread(second.opened.id)!.held).toBeUndefined();
    expect(store.listItems(second.opened.id)[0]).toMatchObject({
      kind: "user",
      text: expect.stringContaining("Et pense aux tests"),
    });
    expect(store.getThread(third.opened.id)!.held).toBeTruthy();

    // The first one ends: the third starts by itself.
    await soon(() => store.getThread(first.opened.id)!.status).toBe("waiting");
    await hub.cancel(first.opened.id);
    await hub.whenIdle(first.opened.id);
    await soon(() => store.getThread(third.opened.id)!.held).toBeUndefined();
    await soon(() => store.getThread(second.opened.id)!.status).toBe("waiting");
    await hub.cancel(second.opened.id);
    await hub.whenIdle(second.opened.id);
    // Its brief was played once: nothing is left to play when its own turn ends.
    expect(store.listItems(second.opened.id).filter((i) => i.kind === "user")).toHaveLength(1);
    await soon(() => store.getThread(third.opened.id)!.status).toBe("waiting");
    await hub.cancel(third.opened.id);
    await hub.whenIdle(third.opened.id);
  }, 90_000);

  it("gives the place of a team that stops to the next thread in line", async () => {
    const { hub, store, projectId, tokens, post, say, hold } = await coordinated();
    const client: Client = { send: () => undefined };
    const member = { agentId: "demo" };
    // A team started by hand, to be the one a coordinator starts; then out of the way.
    await hub.handle(client, {
      type: "team.start",
      requestId: "r",
      projectId,
      task: "À la main",
      lead: member,
      coder: member,
      coders: 1,
      permissionMode: "supervised",
    });
    for (const t of store.listThreads().filter((t) => t.role === "lead")) {
      await hub.handle(client, { type: "team.stop", threadId: t.id });
    }
    await hub.handle(client, { type: "coordinator.setParallel", parallel: 1 });
    await say("/fils");
    await hold();
    const call = async (tool: string, args: unknown) =>
      (
        (await (await post(tokens[0]!, { tool, args })).json()) as {
          result: { opened: { id: string } };
        }
      ).result.opened.id;
    const lead = await call("start_team", { task_key: "gros", task: "Refais tout" });
    const next = await call("open_thread", { task_key: "petit", title: "Petit", brief: "Fais" });
    expect(store.getThread(next)!.held).toBeTruthy();
    // The team's last turn is a member's, or none: the line still moves when it stops.
    await hub.handle(client, { type: "team.stop", threadId: lead });
    await soon(() => store.getThread(next)!.held).toBeUndefined();
    await soon(() => store.getThread(next)!.status).toBe("waiting");
    await hub.cancel(next);
    await hub.whenIdle(next);
  }, 90_000);
});

describe("a project", () => {
  it("is pinned for every window, and forgotten once removed", async () => {
    const { hub, projectId, otherId } = await coordinated();
    const sent: unknown[] = [];
    const client: Client = { send: (m) => sent.push(m) };
    await hub.handle(client, { type: "project.setPinned", projectId: otherId, pinned: true });
    const pinned = () =>
      hub
        .snapshot()
        .projects.filter((p) => p.pinned)
        .map((p) => p.id);
    expect(pinned()).toEqual([otherId]);
    await hub.handle(client, { type: "project.setPinned", projectId, pinned: true });
    await hub.handle(client, { type: "project.setPinned", projectId: otherId, pinned: false });
    expect(pinned()).toEqual([projectId]);
  });

  it("marks a thread unread when its agent answers with no window on it", async () => {
    const { hub, store, projectId } = await coordinated();
    const client: Client = { send: () => undefined };
    hub.connect(client);
    const start = (text: string) =>
      hub.createThread({ projectId, agentId: "demo", permissionMode: "full", text });
    const away = start("Dis bonjour");
    await hub.whenIdle(away);
    expect(store.getThread(away)!.unread).toBe(true);
    // Opened, it is read; answered while a window shows it, it stays read.
    await hub.handle(client, { type: "thread.open", threadId: away });
    expect(store.getThread(away)!.unread).toBeFalsy();
    await hub.handle(client, { type: "thread.send", threadId: away, text: "Encore" });
    await hub.whenIdle(away);
    expect(store.getThread(away)!.unread).toBeFalsy();
    // Left, then answered again: unread once more.
    await hub.handle(client, { type: "thread.leave", threadId: away });
    await hub.handle(client, { type: "thread.send", threadId: away, text: "Et encore" });
    await hub.whenIdle(away);
    expect(store.getThread(away)!.unread).toBe(true);

    // By hand, one thread or the whole project.
    const other = start("Dis au revoir");
    await hub.whenIdle(other);
    await hub.handle(client, { type: "project.markRead", projectId });
    expect(store.listThreads().some((t) => t.unread)).toBe(false);
    await hub.handle(client, { type: "thread.setUnread", threadId: other, unread: true });
    expect(store.getThread(other)!.unread).toBe(true);
  });

  it("tells in its conversation what a thread it opened has finished, in the thread's own words", async () => {
    const { hub, store, coordinatorId, say } = await coordinated();
    await say("/ouvre Export Safari");
    const opened = store.listThreads().find((t) => t.openedBy === coordinatorId)!;
    const results = () => store.listItems(coordinatorId).filter((i) => i.kind === "result");
    // It waits on the user: nothing is finished, nothing is told.
    await soon(() => store.getThread(opened.id)!.status).toBe("waiting");
    expect(results()).toHaveLength(0);
    const asked = store.listItems(opened.id).findLast((i) => i.kind === "permission")!;
    hub.respondToPermission(opened.id, asked.id, "allow");
    await soon(() => results().length).toBe(1);
    const told = results()[0]!;
    if (told.kind !== "result") throw new Error("unreachable");
    expect(told).toMatchObject({ threadId: opened.id, title: "Export Safari" });
    const answers = store.listItems(opened.id).filter((i) => i.kind === "agent");
    const last = answers.at(-1)!;
    if (last.kind !== "agent") throw new Error("unreachable");
    expect(last.text.replace(/\s+/g, " ")).toContain(told.summary.replace(/…$/, "").slice(0, 40));
    // The whole answer comes with it when it says more than its first sentences.
    if (told.report !== undefined) expect(told.report).toBe(last.text.trim());
    expect(told.files).toEqual((await hub.review(opened.id)).files.map((f) => f.path));
    // And its coordinator is woken with it, by a message that is not the user's, to answer.
    await soon(() => wakes().length).toBe(1);
    const wake = wakes()[0]!;
    if (wake.kind !== "user") throw new Error("unreachable");
    expect(wake.text).toContain("pas de l'utilisateur");
    expect(wake.text).toContain(`[Export Safari](fil:${opened.id}) a fini son tour.`);
    expect(wake.text).toContain("> C'est fait, la réponse vaut 42.");
    await hub.whenIdle(coordinatorId);
    expect(store.getThread(coordinatorId)!.summary).toBe("Bien reçu : 1 nouvelle.");

    // What the user asks the thread themselves is answered there: it is not told again.
    await hub.whenIdle(opened.id);
    hub.send(opened.id, "Dis bonjour");
    await soon(() => store.getThread(opened.id)!.status).not.toBe("running");
    await hub.cancel(opened.id);
    await hub.whenIdle(opened.id);
    await new Promise((r) => setTimeout(r, 200));
    expect(results()).toHaveLength(1);
    expect(wakes()).toHaveLength(1);

    function wakes() {
      return store
        .listItems(coordinatorId)
        .filter((i) => i.kind === "user" && i.from === "threads");
    }
  }, 90_000);

  it("keeps what its threads did while it is busy, and tells it once its turn is over", async () => {
    const { hub, store, coordinatorId, say, hold } = await coordinated();
    await say("/ouvre Export Safari");
    const opened = store.listThreads().find((t) => t.openedBy === coordinatorId)!;
    await soon(() => store.getThread(opened.id)!.status).toBe("waiting");
    // The coordinator waits on the user in a turn of its own.
    await hold();
    const own = store.listItems(coordinatorId).findLast((i) => i.kind === "permission")!;
    const asked = store.listItems(opened.id).findLast((i) => i.kind === "permission")!;
    hub.respondToPermission(opened.id, asked.id, "allow");
    const wakes = () =>
      store.listItems(coordinatorId).filter((i) => i.kind === "user" && i.from === "threads");
    await soon(() => store.listItems(coordinatorId).some((i) => i.kind === "result")).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect(wakes()).toHaveLength(0);
    // Its turn over, it hears it.
    hub.respondToPermission(coordinatorId, own.id, "reject");
    await soon(() => wakes().length).toBe(1);
    await hub.whenIdle(coordinatorId);
    expect(store.getThread(coordinatorId)!.summary).toBe("Bien reçu : 1 nouvelle.");
  }, 90_000);

  it("hears of a thread whose turn ended on a tool, without a word after it", async () => {
    const { hub, store, agents, coordinatorId, say, tokens, hold, release } = await coordinated();
    const silent = fileURLToPath(new URL("./silent-agent.ts", import.meta.url));
    agents.setCustom([{ id: "muet", name: "Muet", command: process.execPath, args: [silent] }]);
    await say("/fils");
    // It opens threads while it answers the user.
    await hold();
    const { opened } = (await hub.coordinatorCall(tokens[0]!, "open_thread", {
      task_key: "muet",
      title: "Lecture",
      brief: "Lis le README.",
      agent: "muet",
    })) as { opened: { id: string } };
    await soon(() => store.getThread(opened.id)!.status).toBe("idle");
    await hub.whenIdle(opened.id);
    expect(store.listItems(opened.id).map((i) => i.kind)).toEqual(["user", "tool"]);
    // Told not to watch its threads, the coordinator still hears that this one is done.
    await soon(() => store.listItems(coordinatorId).find((i) => i.kind === "result")?.summary).toBe(
      "Tour fini sans réponse écrite.",
    );
    // Its next turn over, it hears it, as it does of any other.
    await release();
    await say("/fils");
    await soon(() =>
      store.listItems(coordinatorId).some((i) => i.kind === "user" && i.from === "threads"),
    ).toBe(true);
  }, 90_000);

  // Review of PR #281: words before the tool only announced the work, and were taken for
  // its conclusion; words after it are, even with the plan kept up to date after them.
  it.each([
    [
      "announced its work before the tool",
      "[annonce] Lis le README.",
      "Tour fini sans réponse écrite.",
    ],
    [
      "concluded after the tool, then kept its plan",
      "[conclus] Lis le README.",
      "README lu : rien à changer.",
    ],
  ])(
    "hears of a thread that %s with what it said after its last tool",
    async (_name, brief, summary) => {
      const { hub, store, agents, coordinatorId, say, tokens, hold } = await coordinated();
      const silent = fileURLToPath(new URL("./silent-agent.ts", import.meta.url));
      agents.setCustom([{ id: "muet", name: "Muet", command: process.execPath, args: [silent] }]);
      await say("/fils");
      await hold();
      const { opened } = (await hub.coordinatorCall(tokens[0]!, "open_thread", {
        task_key: "muet",
        title: "Lecture",
        brief,
        agent: "muet",
      })) as { opened: { id: string } };
      await soon(() => store.getThread(opened.id)!.status).toBe("idle");
      await hub.whenIdle(opened.id);
      expect(store.listItems(opened.id).map((i) => i.kind)).toContain("agent");
      await soon(
        () => store.listItems(coordinatorId).find((i) => i.kind === "result")?.summary,
      ).toBe(summary);
    },
    90_000,
  );

  it("hears of a thread that stopped on an error, with the error", async () => {
    const { store, coordinatorId, say, hub } = await coordinated();
    await say("/ouvre Plante = /plante");
    const opened = store.listThreads().find((t) => t.openedBy === coordinatorId)!;
    await soon(() => store.getThread(opened.id)!.status).toBe("error");
    await soon(
      () => store.listItems(coordinatorId).find((i) => i.kind === "result" && i.failed)?.id,
    ).toBeTruthy();
    const wake = () => {
      const item = store
        .listItems(coordinatorId)
        .find((i) => i.kind === "user" && i.from === "threads");
      return item?.kind === "user" ? item.text : "";
    };
    await soon(wake).toContain(`[Plante](fil:${opened.id}) s'est arrêté sur une erreur :`);
    expect(wake()).toContain("Le fil a planté exprès");
    await hub.whenIdle(coordinatorId);
    expect(store.getThread(coordinatorId)!.summary).toBe("Bien reçu : 1 nouvelle.");
  }, 90_000);

  it("answers itself a question a thread holds its turn on, once it has waited a while", async () => {
    const { hub, store, coordinatorId, say } = await coordinated({ waitNoticeMs: 100 });
    await say("/ouvre Choix = /choix");
    const opened = store.listThreads().find((t) => t.openedBy === coordinatorId)!;
    const wakes = () =>
      store.listItems(coordinatorId).filter((i) => i.kind === "user" && i.from === "threads");
    await soon(() => wakes().length).toBe(1);
    const wake = wakes()[0]!;
    if (wake.kind !== "user") throw new Error("unreachable");
    expect(wake.text).toContain(
      `[Choix](fil:${opened.id}) attend, son tour retenu, une réponse à sa question : « Quelle file de messages ? »`,
    );
    // The coordinator answered in the thread, as its own words.
    await soon(() =>
      store
        .listItems(opened.id)
        .some(
          (i) =>
            i.kind === "user" &&
            i.from === "coordinator" &&
            i.text === "Prends la file en mémoire.",
        ),
    ).toBe(true);
    await hub.whenIdle(coordinatorId);
    expect(store.getThread(coordinatorId)!.summary).toBe("J'ai répondu à sa question à sa place.");
    // A permission it asks next is the user's, already shown on the coordinator's page.
    await soon(() => store.getThread(opened.id)!.status).toBe("waiting");
    await new Promise((r) => setTimeout(r, 400));
    expect(wakes()).toHaveLength(1);
  }, 90_000);

  it("opens its next threads with the agent and model the user last gave one by hand", async () => {
    const { hub, store, coordinatorId, say } = await coordinated();
    const client: Client = { send: () => undefined };
    await say("/ouvre Export Safari");
    const first = store.listThreads().find((t) => t.openedBy === coordinatorId)!;
    await soon(() => store.getThread(first.id)!.status).toBe("waiting");
    await hub.cancel(first.id);
    await hub.whenIdle(first.id);
    const back = store.getThread(first.id)!.model ?? "";
    const other = hub
      .snapshot()
      .agents.find((a) => a.id === "demo")!
      .models!.find((m) => m.id !== store.getThread(first.id)!.model)!;
    await hub.handle(client, { type: "thread.setModel", threadId: first.id, model: other.id });
    expect(hub.snapshot().coordinator.routes.default).toEqual({ agentId: "demo", model: other.id });

    await say("/ouvre Import CSV");
    const second = store
      .listThreads()
      .find((t) => t.openedBy === coordinatorId && t.id !== first.id)!;
    expect(second.model).toBe(other.id);
    // A thread the user opened themselves is no word on what coordinators should use.
    const own = hub.createThread({
      projectId: second.projectId,
      agentId: "demo",
      permissionMode: "full",
      text: "Dis bonjour",
    });
    await hub.whenIdle(own);
    await hub.handle(client, { type: "thread.setModel", threadId: own, model: back || other.id });
    expect(hub.snapshot().coordinator.routes.default?.model).toBe(other.id);
  }, 90_000);
});
