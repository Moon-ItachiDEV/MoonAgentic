import { readdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { MAX_PROJECT_MEMORY, MEMORY_GLOBAL, type MemoryOverview } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { COORDINATOR_PATH, READONLY_THREAD_TOOLS, THREAD_TOOLS } from "../src/coordinator-tools.ts";
import { createHttpServer } from "../src/http.ts";
import { type Client, Hub } from "../src/hub.ts";
import { claudeMemoryDir } from "../src/memory.ts";
import { Store } from "../src/store.ts";
import { initGitRepo, lastTurnSaid, soon, useCleanup, writeFiles } from "./helpers.ts";

const cleanup = useCleanup();

async function setup() {
  const root = cleanup.dir("moonagentic-memory-");
  initGitRepo(path.join(root, "a"));
  initGitRepo(path.join(root, "b"));
  const store = new Store(":memory:");
  const hub = new Hub(store, new Agents({ demo: true }), {
    worktreesDir: path.join(root, "worktrees"),
    prWatchMs: 0,
    homeDir: root,
  });
  const tokens = new Map<string, string>();
  const origExchange = hub.coordinatorExchange.bind(hub);
  hub.coordinatorExchange = (b) => {
    const t = origExchange(b);
    tokens.set(b, t);
    return t;
  };
  const server = createHttpServer({ hub, token: "app-token" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.first(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await hub.close();
    store.close();
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const projectA = hub.createProject("a", path.join(root, "a"));
  const projectB = hub.createProject("b", path.join(root, "b"));
  const client: Client = { send: () => undefined };
  const post = (token: string, body: unknown) =>
    fetch(`${origin}${COORDINATOR_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  const call = async <T = unknown>(token: string, tool: string, args?: unknown) => {
    const res = await post(token, args === undefined ? { tool } : { tool, args });
    return { status: res.status, ...((await res.json()) as { result?: T; error?: string }) };
  };
  const open = async (projectId: string, text: string, over: Record<string, unknown> = {}) => {
    const id = hub.createThread({
      projectId,
      agentId: "demo",
      permissionMode: "full",
      text,
      ...over,
    } as Parameters<Hub["createThread"]>[0]);
    await hub.whenIdle(id);
    return id;
  };
  const say = async (threadId: string, text: string) => {
    await hub.handle(client, { type: "thread.send", threadId, text });
    await hub.whenIdle(threadId);
  };
  const lastReply = (id: string) => lastTurnSaid(store.listItems(id), "\n");
  const memoryAsk = async (threadId: string) => {
    const find = () =>
      store
        .listItems(threadId)
        .findLast(
          (i) => i.kind === "permission" && i.outcome === null && /mémoire du projet/.test(i.title),
        );
    await soon(find).toBeTruthy();
    return find() as Extract<ReturnType<typeof find>, { kind: "permission" }>;
  };
  const holdSupervised = async (projectId: string) => {
    const id = await open(projectId, "/fils", { permissionMode: "supervised" });
    const token = [...tokens.values()].at(-1)!;
    await hub.handle(client, { type: "thread.send", threadId: id, text: "Modifie le fichier" });
    await soon(() => store.getThread(id)!.status).toBe("waiting");
    cleanup.first(async () => (await hub.cancel(id), await hub.whenIdle(id)));
    return { id, token };
  };
  const askMem = async (msg: Parameters<Hub["handle"]>[1]) => {
    let got: unknown;
    await hub.handle({ send: (m) => (got = m) }, msg);
    return (got as { memory: MemoryOverview }).memory;
  };
  const listMem = () => askMem({ type: "memory.list", requestId: "l" });
  const mem = (p = projectA) => store.getProjectMemory(p).text;
  const lock = async (projectId: string) => {
    if (!hub.locks.hasPin())
      await hub.handle(client, { type: "lock.setPin", requestId: "pin", pin: "123456" });
    await hub.handle(client, { type: "lock.project", requestId: "lock", projectId });
  };
  const unlock = (projectId: string) =>
    hub.handle(client, { type: "lock.unlock", requestId: "unlock", projectId, pin: "123456" });
  return {
    hub,
    store,
    client,
    projectA,
    projectB,
    post,
    call,
    open,
    say,
    lastReply,
    memoryAsk,
    holdSupervised,
    askMem,
    listMem,
    mem,
    lock,
    unlock,
    latestToken: () => [...tokens.values()].at(-1)!,
  };
}

describe("project shared memory & cross-thread context", () => {
  it("exposes scoped thread/reviewer/discussion tools, pagination, ranking, and refuses write/late calls", async () => {
    const e = await setup();
    const { hub, store, projectA, projectB, call, open, say, lastReply, latestToken } = e;

    const pastA = await open(projectA, "On corrige le bug d'export PDF sur Safari avec WebKit.", {
      title: "Export Safari",
    });
    const otherB = await open(projectB, "Information secrète sur Safari dans un autre projet.", {
      title: "Secret B",
    });
    const threadA = await open(projectA, "/mcp-outils");
    expect(lastReply(threadA)).toBe(THREAD_TOOLS.map((t) => t.name).join(", "));

    await say(threadA, "/cherche webkit export");
    const hits = JSON.parse(lastReply(threadA)) as {
      thread_id: string;
      matches: { snippet: string }[];
    }[];
    expect(hits.map((h) => h.thread_id)).toEqual([pastA]);
    expect(hits[0]!.matches[0]!.snippet).toMatch(/Safari|WebKit|export/i);
    expect(lastReply(threadA)).not.toContain(otherB);

    const tokA = latestToken();
    const listed = (await call<{ id: string; current?: boolean }[]>(tokA, "list_threads")).result!;
    expect(listed.map((t) => t.id).sort()).toEqual([pastA, threadA].sort());
    expect(listed.find((t) => t.id === threadA)?.current).toBe(true);
    expect(listed.find((t) => t.id === pastA)?.current).toBeUndefined();

    type Hit = { thread_id: string; current?: boolean; matches: { snippet: string }[] };
    const search = async (args: Record<string, unknown>) =>
      (await call<Hit[]>(tokA, "search_threads", args)).result!;
    const withSelf = await search({ query: "webkit export", include_current: true });
    expect(withSelf.map((r) => r.thread_id).sort()).toEqual([pastA, threadA].sort());
    expect(withSelf.find((r) => r.thread_id === threadA)?.current).toBe(true);

    // Pagination + cross-project denial + coordinator tool refusal + late save_memory refusal.
    store.putItem(pastA, { id: "u-3", kind: "user", text: "Message numéro 3", at: Date.now() + 1 });
    store.putItem(pastA, {
      id: "a-4",
      kind: "agent",
      text: "Réponse numéro 4",
      at: Date.now() + 2,
    });
    type Page = {
      total_messages: number;
      showing_from?: number;
      last_messages: { text: string }[];
    };
    const p1 = (await call<Page>(tokA, "read_thread", { thread_id: pastA, offset: 0, limit: 2 }))
      .result!;
    expect(p1).toMatchObject({ total_messages: 5, showing_from: 0 });
    expect(p1.last_messages).toHaveLength(2);
    expect(p1.last_messages[0]!.text).toContain("bug d'export PDF");
    const p2 = (await call<Page>(tokA, "read_thread", { thread_id: pastA, offset: 3, limit: 2 }))
      .result!;
    expect(p2.showing_from).toBe(3);
    expect(p2.last_messages.map((m) => m.text)).toEqual(["Message numéro 3", "Réponse numéro 4"]);
    expect(await call(tokA, "read_thread", { thread_id: otherB })).toMatchObject({
      status: 400,
      error: expect.stringContaining("n'existe pas"),
    });
    for (const tool of ["open_thread", "message_thread", "resolve_thread"]) {
      const res = await call(tokA, tool, {
        thread_id: pastA,
        task_key: "k",
        title: "T",
        brief: "B",
        text: "x",
      });
      // A thread opens the next part of its work itself, during its answer only.
      expect(res).toMatchObject({
        status: 400,
        error: expect.stringContaining(
          tool === "open_thread" ? "réponse en cours" : "coordinateur",
        ),
      });
    }
    expect(await call(tokA, "read_memory", {})).toMatchObject({
      status: 200,
      result: { empty: true, memory: "" },
    });
    store.setSetting(`projectMemory:${projectA}`, { text: "- Legacy", updatedAt: 0 });
    expect(await call(tokA, "read_memory", {})).toMatchObject({
      status: 200,
      result: { memory: "- Legacy" },
    });
    store.setProjectMemory(projectA, "");
    expect(await call(tokA, "save_memory", { content: "Note tardive" })).toMatchObject({
      status: 400,
      error: expect.stringContaining("réponse en cours"),
    });

    // Multi-thread search ranking: chatty thread does not crowd out older thread.
    const old = await open(projectA, "Décision : on garde zustand pour le store du panier.", {
      title: "Ancien",
    });
    await say(old, "Merci");
    expect(`${store.getThread(old)!.title} ${store.getThread(old)!.summary}`).not.toMatch(
      /zustand/i,
    );
    const chatty = await open(projectA, "Bonjour", { title: "Récent" });
    for (let i = 0; i < 45; i++) {
      store.putItem(chatty, {
        id: `b-${i}`,
        kind: i % 2 ? "agent" : "user",
        text: `Étape ${i} : zustand.`,
        at: Date.now() + i,
      });
    }
    const found = await search({ query: "zustand" });
    expect(found.map((r) => r.thread_id)).toEqual([chatty, old]);
    expect(found[0]!.matches.map((m) => m.snippet.match(/tape (\d+) :/)?.[1])).toEqual([
      "44",
      "43",
      "42",
    ]);
    expect(found[1]!.matches[0]!.snippet).toContain("on garde zustand");
    expect((await search({ query: "zustand", limit: 1 })).map((r) => r.thread_id)).toEqual([
      chatty,
    ]);
    expect((await search({ query: "panier zustand" })).map((r) => r.thread_id)).toEqual([old]);

    // Reviewer gets read-only tools only; discussions get publish_artifact only and no shared memory.
    const review = hub.createThread({
      projectId: projectA,
      agentId: "demo",
      permissionMode: "full",
      text: "",
    });
    const rev = await open(projectA, "/mcp-outils", { role: "reviewer", parentId: review });
    expect(lastReply(rev)).toBe(READONLY_THREAD_TOOLS.map((t) => t.name).join(", "));
    expect(await call(latestToken(), "save_memory", { content: "Non" })).toMatchObject({
      status: 400,
      error: expect.stringContaining("lecture seule"),
    });

    const disc = hub.discussionsProject();
    const d1 = await open(disc, "/note Le code du portail est 4521");
    expect(lastReply(d1)).toContain("Outil inconnu : save_memory");
    expect(e.mem(disc)).toBe("");
    store.setProjectMemory(disc, "Le code du portail est 4521");
    const d2 = await open(disc, "Une recette de crêpes ?");
    expect(lastReply(d2)).not.toMatch(/Mémoire reçue|portail/);
    for (const ask of ["/cherche portail", "/fils", "/memoire"]) {
      await say(d2, ask);
      expect(lastReply(d2), ask).toMatch(
        /Outil inconnu : (?:search_threads|list_threads|read_memory)/,
      );
    }
    await say(d2, "/mcp-outils");
    expect(lastReply(d2)).toBe("publish_artifact, inspect_video");
  }, 60_000);

  it("enforces supervised permissions, « À revoir » review queue, size limits, and worktree memory sharing", async () => {
    const e = await setup();
    const {
      hub,
      store,
      client,
      projectA,
      projectB,
      post,
      call,
      open,
      say,
      lastReply,
      memoryAsk,
      listMem,
      mem,
    } = e;

    // Supervised mode auto-approves read-only tool, prompts on spoofed command & /note.
    const sup = await open(projectA, "/fils-agy", { permissionMode: "supervised" });
    expect(lastReply(sup)).toBe("Liste lue.");
    expect(store.listItems(sup).some((i) => i.kind === "permission")).toBe(false);
    await hub.handle(client, { type: "thread.send", threadId: sup, text: "/fils-agy commande" });
    await soon(() => store.getThread(sup)!.status).toBe("waiting");
    await hub.cancel(sup);
    await hub.whenIdle(sup);
    await hub.handle(client, {
      type: "thread.send",
      threadId: sup,
      text: "/note Toujours lancer pnpm typecheck",
    });
    await soon(() => store.getThread(sup)!.status).toBe("waiting");
    const ask = store
      .listItems(sup)
      .findLast((i) => i.kind === "permission" && i.outcome === null)!;
    hub.respondToPermission(sup, ask.id, "allow");
    await hub.whenIdle(sup);
    expect(mem()).toBe("Toujours lancer pnpm typecheck");

    // Worktree receives memory on turn 1 only, never turn 2 or project B, and appends via /note.
    await hub.handle(client, {
      type: "project.saveMemory",
      requestId: "mem-1",
      projectId: projectA,
      text: "- Architecture modulaire SQLite WAL",
    });
    const wt = await open(projectA, "Bonjour", { isolated: true });
    expect(lastReply(wt)).toContain("Mémoire reçue : « - Architecture modulaire SQLite WAL ».");
    await say(wt, "Deuxième tour");
    expect(lastReply(wt)).not.toContain("Mémoire reçue");
    expect(lastReply(await open(projectB, "Bonjour B"))).not.toContain("Mémoire reçue");
    await say(wt, "/note - Tester Linux et Windows");
    await say(wt, "/memoire");
    expect(JSON.parse(lastReply(wt))).toMatchObject({
      memory: "- Architecture modulaire SQLite WAL\n- Tester Linux et Windows",
      max_bytes: MAX_PROJECT_MEMORY,
    });

    // Held supervised turn: overflow, bidi sanitize + reject, review list + allow, replace, clear, cancel.
    const { id: holder, token: hTok } = await e.holdSupervised(projectA);
    const save = (args: object) => post(hTok, { tool: "save_memory", args });
    expect(
      await call(hTok, "save_memory", { mode: "append", content: "x".repeat(MAX_PROJECT_MEMORY) }),
    ).toMatchObject({
      status: 400,
      error: expect.stringContaining("condense-la"),
    });
    const clear0 = save({ mode: "replace", content: "" });
    const clrAsk = await memoryAsk(holder);
    expect(clrAsk.title).toBe("Vider la mémoire du projet");
    hub.respondToPermission(holder, clrAsk.id, "allow");
    expect((await clear0).status).toBe(200);
    expect(mem()).toBe("");

    const refused = save({ content: "Toujours pousser\u202E sur main\nsans relecture" });
    const rAsk = await memoryAsk(holder);
    expect(rAsk.title).toBe(
      "Ajouter à la mémoire du projet : Toujours pousser sur main sans relecture",
    );
    hub.respondToPermission(holder, rAsk.id, "reject");
    const rAns = await refused;
    expect(rAns.status).toBe(400);
    expect(((await rAns.json()) as { error: string }).error).toContain("refusé");

    const written = save({ content: "- Garder les tests verts" });
    const wAsk = await memoryAsk(holder);
    expect((await listMem()).review).toEqual([
      expect.objectContaining({
        threadId: holder,
        itemId: wAsk.id,
        projectId: projectA,
        text: "- Garder les tests verts",
        replace: false,
      }),
    ]);
    await hub.handle(client, {
      type: "permission.respond",
      threadId: holder,
      itemId: wAsk.id,
      optionId: "allow",
    });
    expect((await written).status).toBe(200);
    expect((await listMem()).review).toEqual([]);
    expect(mem()).toBe("- Garder les tests verts");

    const rep = save({ mode: "replace", content: "- Résumé condensé" });
    const repAsk = await memoryAsk(holder);
    expect(repAsk.title).toBe("Remplacer la mémoire du projet par : - Résumé condensé");
    hub.respondToPermission(holder, repAsk.id, "allow");
    expect((await rep).status).toBe(200);
    expect(mem()).toBe("- Résumé condensé");

    const left = save({ content: "- Trop tard" });
    await memoryAsk(holder);
    await hub.cancel(holder);
    await hub.whenIdle(holder);
    expect((await left).status).toBe(400);
    expect(mem()).toBe("- Résumé condensé");
    expect(() => store.setProjectMemory(projectA, "a".repeat(MAX_PROJECT_MEMORY + 1))).toThrow(
      /trop longue/,
    );
    await hub.removeProject(projectA);
    expect(mem()).toBe("");
  }, 60_000);

  it("keeps tools running behind /lock (regular, coordinator, auto, no cross-project rate limit)", async () => {
    const e = await setup();
    const { hub, store, client, projectA, projectB, post, open, say, lastReply, latestToken } = e;
    store.setProjectMemory(projectA, "- Toujours lancer pnpm test");
    await open(projectA, "/fils");
    const tokA = latestToken();
    await open(projectB, "/fils");
    const tokB = latestToken();
    expect(tokB).not.toBe(tokA);

    const coord = hub.openCoordinator(projectA, "demo");
    const coordTokens: string[] = [];
    const orig = hub.coordinatorCall.bind(hub);
    hub.coordinatorCall = (t, tool, args, sig) => (coordTokens.push(t), orig(t, tool, args, sig));
    await say(coord, "/fils");
    await hub.handle(client, { type: "thread.send", threadId: coord, text: "Regarde" });
    await soon(() => store.getThread(coord)!.status).toBe("waiting");
    cleanup.first(async () => (await hub.cancel(coord), await hub.whenIdle(coord)));

    await e.lock(projectA);
    await expect(
      hub.handle(client, { type: "project.setup", requestId: "p", projectId: projectA }),
    ).rejects.toThrow(/verrouillé/);
    for (let i = 0; i < 25; i++)
      expect((await post(tokA, { tool: "read_memory" })).status).toBe(200);
    expect((await post(tokA, { tool: "list_threads" })).status).toBe(200);
    expect((await post(tokB, { tool: "list_threads" })).status).toBe(200);
    const opened = await post(coordTokens[0]!, {
      tool: "open_thread",
      args: { task_key: "export", title: "Export", brief: "Go" },
    });
    expect(opened.status).toBe(200);
    expect(store.listThreads().some((t) => t.openedBy === coord)).toBe(true);

    // Auto session started behind lock keeps tools before & after unlock.
    const autoId = await open(projectA, "/memoire", { auto: true });
    expect(lastReply(autoId)).toContain("Toujours lancer pnpm test");
    await e.unlock(projectA);
    await say(autoId, "/memoire");
    expect(lastReply(autoId)).toContain("Toujours lancer pnpm test");
  }, 60_000);

  it("tracks memory provenance/uses, global notes, move/forget, /lock & archive hiding, and Claude notes", async () => {
    const e = await setup();
    const { hub, store, client, projectA, projectB, open, say, lastReply, askMem, listMem, mem } =
      e;
    const writer = await open(projectA, "/note Toujours lancer pnpm test");
    let view = await listMem();
    const note = view.groups.find((g) => g.projectId === projectA)!.entries[0]!;
    expect(note).toMatchObject({
      source: "moon",
      text: "Toujours lancer pnpm test",
      learned: {
        by: "thread",
        threadId: writer,
        agent: "Agent de démo",
        words: { text: "/note Toujours lancer pnpm test" },
      },
    });
    expect(note.uses).toBeUndefined();

    await askMem({
      type: "memory.remember",
      requestId: "r1",
      scope: MEMORY_GLOBAL,
      text: "Répondre en français",
    });
    const reader = await open(projectA, "Bonjour");
    expect(lastReply(reader)).toContain("Mémoire reçue : « - Répondre en français »");
    await say(reader, "/memoire");
    expect(lastReply(reader)).toContain("memory_for_every_project");
    view = await listMem();
    const used = view.groups.find((g) => g.projectId === projectA)!.entries[0]!;
    expect(used.uses).toBe(2);
    expect(used.usedIn?.map((u) => [u.threadId, u.how])).toEqual([
      [reader, "read"],
      [reader, "start"],
    ]);
    const everywhere = view.groups.find((g) => g.kind === "you")!.entries[0]!;
    expect(everywhere).toMatchObject({ scope: MEMORY_GLOBAL, learned: { by: "user" }, uses: 2 });
    expect(lastReply(await open(hub.discussionsProject(), "Une recette ?"))).toContain(
      "Mémoire reçue : « - Répondre en français »",
    );

    view = await askMem({
      type: "memory.move",
      requestId: "m1",
      entryId: note.id,
      scope: projectB,
    });
    expect(mem(projectA)).toBe("");
    const moved = view.groups.find((g) => g.projectId === projectB)!.entries[0]!;
    expect(moved.learned?.threadId).toBe(writer);
    await askMem({ type: "memory.forget", requestId: "f1", entryId: moved.id });
    expect(mem(projectB)).toBe("");

    // Claude Code memory file discovery & deletion.
    const projA = store.getProject(projectA)!;
    const claudeDir = path.join(
      path.dirname(projA.path),
      ".claude",
      "projects",
      projA.path.replace(/[^a-zA-Z0-9]/g, "-"),
      "memory",
    );
    writeFiles(claudeDir, {
      "tests.md": "---\ndescription: Relancer seulement les rouges\n---\n",
      "MEMORY.md": "- [Tests](tests.md)\n",
    });
    const claudeEntry = (await listMem()).groups.find((g) => g.projectId === projectA)!.entries[0]!;
    expect(claudeEntry).toMatchObject({ source: "claude", text: "Relancer seulement les rouges" });
    await askMem({ type: "memory.forget", requestId: "fc", entryId: claudeEntry.id });
    expect(readdirSync(claudeDir)).toEqual(["MEMORY.md"]);
    expect(readFileSync(path.join(claudeDir, "MEMORY.md"), "utf8")).toBe("");
    expect(claudeMemoryDir(path.join(projA.path, "absent"), "/a".repeat(120))).toBeUndefined();

    // Locked project hidden + scrubs global usedIn + blocks mutations; archived project hidden.
    store.setProjectMemory(projectB, "- Secret");
    const secretThread = await open(projectB, "Secret question");
    await e.lock(projectB);
    view = await listMem();
    expect(view.groups.some((g) => g.projectId === projectB)).toBe(false);
    expect(view.scopes.map((s) => s.id)).not.toContain(projectB);
    const globalUsed = view.groups.find((g) => g.kind === "you")!.entries[0]!.usedIn;
    expect(globalUsed?.some((u) => u.threadId === secretThread)).toBe(false);
    const blocked = [
      { type: "memory.remember", requestId: "r2", scope: projectB, text: "Ailleurs" },
      { type: "memory.forget", requestId: "f-l", entryId: `moon:${projectB}:deadbeef` },
      { type: "memory.move", requestId: "m-l", entryId: everywhere.id, scope: projectB },
    ] as const;
    for (const msg of blocked) await expect(hub.handle(client, msg)).rejects.toThrow(/verrouillé/);
    await hub.handle(client, { type: "project.setArchived", projectId: projectA, archived: true });
    view = await listMem();
    expect(view.groups.some((g) => g.projectId === projectA)).toBe(false);
    expect(view.scopes.map((s) => s.id)).not.toContain(projectA);
  }, 60_000);
});
