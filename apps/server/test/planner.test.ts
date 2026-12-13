import { describe, expect, it } from "vitest";
import {
  nextRepeat,
  PLANNER_LATE_MS,
  plannerRevision,
  repeatsOn,
  RESUME_TEXT,
  type Item,
  type PlannerTask,
  type Project,
  type Thread,
} from "@moonagentic/protocol";
import { Planner, type PlannerHost } from "../src/planner.ts";
import { createCoordinatedEnv, soon, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const MIN = 60_000;
const HOUR = 60 * MIN;
/** A Wednesday, 21:00 local time. */
const T0 = new Date(2026, 11, 2, 21, 0, 0, 0).getTime();

/** The hub as the Planner sees it, with everything in the test's hands. */
function world(initial: PlannerTask[] = []) {
  const rows = new Map<string, PlannerTask>(initial.map((t) => [t.id, structuredClone(t)]));
  const threads = new Map<string, Thread>();
  const items = new Map<string, Item[]>();
  const running = new Set<string>();
  const asks = new Map<string, "permission" | "question">();
  const sent: { threadId: string; text: string; itemId: string; note: string }[] = [];
  const told: PlannerTask[][] = [];
  const state = { now: T0, closed: undefined as string | undefined, refuse: false };
  const project = { id: "p", name: "moonagentic", path: "/p" } as unknown as Project;
  const thread = (id: string, more: Partial<Thread> = {}): Thread => {
    const t = {
      id,
      projectId: "p",
      title: id,
      agentId: "demo",
      status: "idle",
      permissionMode: "supervised",
      createdAt: T0,
      updatedAt: T0,
      ...more,
    } as Thread;
    threads.set(id, t);
    return t;
  };
  thread("coord", { kind: "coordinator" });
  const host: PlannerHost = {
    tasks: () => [...rows.values()],
    put: (task) => void rows.set(task.id, structuredClone(task)),
    putPlan: (tasks) => {
      for (const t of tasks) rows.set(t.id, structuredClone(t));
    },
    drop: (id) => void rows.delete(id),
    project: (id) => (id === "p" ? project : undefined),
    closed: () => state.closed,
    thread: (id) => threads.get(id),
    coordinator: () => [...threads.values()].find((t) => t.kind === "coordinator"),
    running: (id) => running.has(id),
    free: (id) => !running.has(id),
    send: (threadId, text, itemId, note) => {
      if (state.refuse) throw new Error("Le disque est plein");
      sent.push({ threadId, text, itemId, note });
      items.set(threadId, [
        ...(items.get(threadId) ?? []),
        { id: itemId, kind: "user", text, from: "planner", at: state.now },
      ]);
      running.add(threadId);
    },
    items: (id) => items.get(id) ?? [],
    asks: (id) => asks.get(id),
    changed: (tasks) => void told.push(tasks),
    now: () => state.now,
  };
  const planner = new Planner(host);
  /** The coordinator opens a thread for the message it has, and its turn goes on. */
  const opens = (threadId: string, more: Partial<Thread> = {}) => {
    thread(threadId, { status: "running", openedBy: "coord", ...more });
    items.set("coord", [
      ...(items.get("coord") ?? []),
      { id: `opened:${threadId}`, kind: "opened", threadId, title: threadId, at: state.now },
    ]);
    planner.opened("coord", threadId);
  };
  const answers = (text: string) => {
    items.set("coord", [
      ...(items.get("coord") ?? []),
      { id: `a:${text}`, kind: "agent", text, at: state.now },
    ]);
  };
  const ends = (id: string, more: Partial<Thread> = {}) => {
    running.delete(id);
    threads.set(id, { ...threads.get(id)!, status: "idle", ...more });
    planner.onThread(id);
  };
  const set = (id: string, more: Partial<Thread>) => {
    threads.set(id, { ...threads.get(id)!, ...more });
    planner.onThread(id);
  };
  const at = (ms: number) => {
    state.now = ms;
    planner.tick();
  };
  const one = (id: string) => planner.get(id)!;
  return {
    planner,
    host,
    state,
    rows,
    threads,
    items,
    running,
    asks,
    sent,
    told,
    opens,
    answers,
    ends,
    set,
    at,
    one,
    thread,
  };
}

const plan = (w: ReturnType<typeof world>, more: Partial<Parameters<Planner["add"]>[0]> = {}) =>
  w.planner.add({ text: "Vérifie les quotas", projectId: "p", access: "full", ...more });

describe("Planner : l'heure arrive", () => {
  it("rejects stale move and dependency previews including edits that keep the same hour", () => {
    const w = world();
    const t = plan(w, { at: T0 + HOUR });
    const next = plan(w, { at: T0 + 2 * HOUR });
    const read = () => w.one(t.id);
    for (const patch of [
      { text: "Consigne revue" },
      { at: T0 + 3 * HOUR },
      { paused: true },
      { paused: false },
      { after: next.id },
    ]) {
      const expected = plannerRevision(read());
      expect(expected).not.toContain(read().text);
      w.planner.update(t.id, { ...patch, expected });
      const changed = read();
      expect(() => w.planner.update(t.id, { expected, at: T0 + 4 * HOUR })).toThrow("a changé");
      expect(() => w.planner.update(t.id, { expected, after: null })).toThrow("a changé");
      expect(read()).toEqual(changed);
      expect(w.sent).toEqual([]);
    }
  });
  it("écrit la tâche au coordinateur à son heure, puis suit le fil qu'il ouvre", () => {
    const w = world();
    const task = plan(w, { at: T0 + HOUR });
    expect(task.state).toBe("next");
    w.at(T0 + HOUR - MIN);
    expect(w.sent).toHaveLength(0);
    w.at(T0 + HOUR);
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]).toMatchObject({ threadId: "coord", text: "Vérifie les quotas" });
    expect(w.sent[0]!.note).toContain("22:00");
    expect(w.one(task.id)).toMatchObject({ state: "coordinator", coordinatorId: "coord" });
    // The thread the coordinator opens gets the access chosen for the task.
    expect(w.planner.accessFor("coord")).toBe("full");
    w.opens("fil");
    expect(w.one(task.id)).toMatchObject({ state: "work", threadId: "fil" });
    w.ends("coord");
    expect(w.planner.accessFor("coord")).toBeUndefined();
    w.ends("fil", { summary: "Quotas lus : 62 % de la semaine utilisés." });
    expect(w.one(task.id)).toMatchObject({
      state: "done",
      result: "Quotas lus : 62 % de la semaine utilisés.",
    });
    expect(w.told.at(-1)!.find((t) => t.id === task.id)!.state).toBe("done");
  });

  it("« Me demander d'abord » ouvre le fil en mode surveillé", () => {
    const w = world();
    plan(w, { at: T0, access: "ask" });
    expect(w.planner.accessFor("coord")).toBe("supervised");
  });

  it("attend que le coordinateur soit libre, sans rien perdre", () => {
    const w = world();
    w.running.add("coord");
    const task = plan(w, { at: T0 });
    expect(w.one(task.id).state).toBe("sending");
    expect(w.sent).toHaveLength(0);
    w.ends("coord");
    expect(w.sent).toHaveLength(1);
    expect(w.one(task.id).state).toBe("coordinator");
  });

  it("abandonne après une heure d'un coordinateur occupé", () => {
    const w = world();
    w.running.add("coord");
    const task = plan(w, { at: T0 });
    w.at(T0 + PLANNER_LATE_MS + MIN);
    expect(w.one(task.id)).toMatchObject({ state: "fail", endedAt: T0 + PLANNER_LATE_MS + MIN });
    expect(w.one(task.id).why).toContain("occupé");
  });

  it("réessaie un envoi refusé un instant", () => {
    const w = world();
    w.state.refuse = true;
    const task = plan(w, { at: T0 });
    expect(w.one(task.id).state).toBe("sending");
    w.state.refuse = false;
    w.at(T0 + MIN);
    expect(w.one(task.id).state).toBe("coordinator");
  });

  it("dit pourquoi une tâche ne part pas : projet verrouillé", () => {
    const w = world();
    w.state.closed = "Ce projet est verrouillé";
    const task = plan(w, { at: T0 });
    expect(w.one(task.id)).toMatchObject({ state: "fail", why: "Ce projet est verrouillé" });
    expect(w.sent).toHaveLength(0);
  });

  it("garde la réponse d'un coordinateur qui n'ouvre pas de fil", () => {
    const w = world();
    const task = plan(w, { at: T0 });
    w.answers("Les quotas sont à 62 %.\n\nRien d'autre à signaler.");
    w.ends("coord");
    expect(w.one(task.id)).toMatchObject({
      state: "done",
      result: "Les quotas sont à 62 %. Rien d'autre à signaler.",
    });
    expect(w.one(task.id).endedAt).toBe(T0);
  });

  it("échoue quand le coordinateur s'arrête sur une erreur sans rien dire", () => {
    const w = world();
    const task = plan(w, { at: T0 });
    w.ends("coord", { status: "error", error: "Quota épuisé" });
    expect(w.one(task.id)).toMatchObject({ state: "fail", why: "Quota épuisé" });
  });

  it("montre que le coordinateur attend une autorisation", () => {
    const w = world();
    const task = plan(w, { at: T0 });
    w.asks.set("coord", "permission");
    w.planner.onThread("coord");
    expect(w.one(task.id)).toMatchObject({ state: "wait", ask: "permission" });
    w.asks.delete("coord");
    w.opens("fil");
    expect(w.one(task.id)).toMatchObject({ state: "work", threadId: "fil" });
    expect(w.one(task.id).ask).toBeUndefined();
  });
});

describe("Planner : en retard, manquée, répétée", () => {
  it("part en retard si l'app revient dans l'heure", () => {
    const w = world();
    const task = plan(w, { at: T0 + HOUR });
    w.at(T0 + HOUR + 12 * MIN);
    expect(w.sent).toHaveLength(1);
    expect(w.one(task.id)).toMatchObject({ at: T0 + HOUR, startedAt: T0 + HOUR + 12 * MIN });
  });

  it("est dite non lancée passé une heure, et se relance à la main", () => {
    const w = world();
    const task = plan(w, { at: T0 + HOUR });
    w.at(T0 + 3 * HOUR);
    expect(w.sent).toHaveLength(0);
    expect(w.one(task.id)).toMatchObject({ state: "miss", why: "L'app était éteinte à 22:00" });
    const again = w.planner.run(task.id);
    expect(again.id).not.toBe(task.id);
    expect(again).toMatchObject({ state: "coordinator", manual: true, at: T0 + 3 * HOUR });
    expect(w.sent[0]!.note).toContain("vient de le lancer");
    expect(w.one(task.id).state).toBe("miss");
  });

  it("répète chaque jour : un départ par jour, la tâche garde son heure", () => {
    const w = world();
    const task = plan(w, { at: T0 + HOUR, repeat: "daily" });
    w.at(T0 + HOUR);
    const day = 24 * HOUR;
    expect(w.one(task.id)).toMatchObject({ state: "next", at: T0 + HOUR + day, repeat: "daily" });
    const run = w.planner.list().find((t) => t.of === task.id)!;
    expect(run).toMatchObject({ state: "coordinator", at: T0 + HOUR });
    expect(run.repeat).toBeUndefined();
    w.ends("coord");
    // Missed for two days: one line says so, and the next hour is the one to come.
    w.at(T0 + HOUR + 2 * day + 2 * HOUR);
    const missed = w.planner.list().filter((t) => t.of === task.id && t.state === "miss");
    expect(missed).toHaveLength(1);
    expect(w.one(task.id).at).toBe(T0 + HOUR + 3 * day);
  });

  it("en semaine saute le week-end, chaque semaine garde son jour", () => {
    // T0 is a Wednesday: Thursday, Friday, then Monday.
    const friday = nextRepeat(T0, "weekdays", T0 + 24 * HOUR);
    expect(new Date(friday).getDay()).toBe(5);
    const monday = nextRepeat(T0, "weekdays", friday);
    expect(new Date(monday).getDay()).toBe(1);
    expect(new Date(monday).getHours()).toBe(21);
    const week = nextRepeat(T0, "weekly", T0);
    expect(new Date(week).getDay()).toBe(3);
    expect(week - T0).toBeGreaterThan(6 * 24 * HOUR);
    const task = { repeat: "weekdays", at: T0 } as PlannerTask;
    const midnight = (offset: number) => new Date(2026, 11, 2 + offset).getTime();
    expect([0, 1, 2, 3, 4, 5].map((d) => repeatsOn(task, midnight(d)))).toEqual([
      true,
      true,
      true,
      false,
      false,
      true,
    ]);
    expect(repeatsOn(task, midnight(-1))).toBe(false);
  });

  it("une tâche en pause ne part pas ; reprise, elle repart", () => {
    const w = world();
    const task = plan(w, { at: T0 + HOUR });
    w.planner.update(task.id, { paused: true });
    w.at(T0 + HOUR + MIN);
    expect(w.sent).toHaveLength(0);
    expect(w.one(task.id).state).toBe("paused");
    w.planner.update(task.id, { paused: false });
    expect(w.sent).toHaveLength(1);
  });
});

describe("Planner : après une autre, sans date", () => {
  it("lance la suivante quand la première est prête, avec ce qu'elle a donné", () => {
    const w = world();
    const first = plan(w, { at: T0 });
    const second = plan(w, { text: "Écris les tests", after: first.id });
    expect(w.one(second.id)).toMatchObject({ state: "next", after: first.id });
    w.opens("fil");
    w.ends("coord");
    expect(w.sent).toHaveLength(1);
    w.ends("fil", {
      summary: "PR ouverte.",
      pr: { url: "u", number: 146, state: "open", checks: "none" },
    });
    for (const pr of [
      { checks: "none" as const },
      { checks: "passed" as const },
      { checks: "passed" as const, checkedHead: "a".repeat(40), blocked: true as const },
    ]) {
      w.set("fil", { pr: { url: "u", number: 146, state: "open", ...pr } });
      expect(w.one(first.id)).toMatchObject({ state: "wait", ask: "checks" });
      expect(w.one(second.id).state).toBe("next");
      expect(w.sent).toHaveLength(1);
    }
    w.set("fil", {
      pr: { url: "u", number: 146, state: "open", checks: "passed", checkedHead: "a".repeat(40) },
    });
    expect(w.one(first.id)).toMatchObject({ state: "wait", ask: "merge" });
    expect(w.sent).toHaveLength(2);
    expect(w.sent[1]!.text).toBe("Écris les tests");
    expect(w.sent[1]!.note).toContain("attendait la fin de « Vérifie les quotas »");
    expect(w.sent[1]!.note).toContain("PR ouverte.");
    expect(w.one(second.id).after).toBeUndefined();
    expect(w.one(second.id).afterTitle).toBe("Vérifie les quotas");
  });

  it("refuse d'attendre une tâche finie ou soi-même", () => {
    const w = world();
    const a = plan(w, { at: T0 + HOUR });
    const b = plan(w, { after: a.id });
    expect(() => w.planner.update(a.id, { after: b.id })).toThrow(/s'attendre/);
    const done = plan(w, { at: T0 });
    w.answers("Fait.");
    w.ends("coord");
    expect(() => plan(w, { after: done.id })).toThrow(/n'est plus en cours/);
  });

  it("garde sans date ce qui attendait une tâche supprimée", () => {
    const w = world();
    const a = plan(w, { at: T0 + HOUR });
    const b = plan(w, { after: a.id });
    w.planner.remove(a.id);
    expect(w.planner.get(a.id)).toBeUndefined();
    expect(w.one(b.id)).toMatchObject({ state: "todo", priority: "medium" });
    expect(w.one(b.id).after).toBeUndefined();
  });

  it("une tâche sans date attend qu'on lui donne une date ou qu'on la lance", () => {
    const w = world();
    const task = plan(w, { priority: "high" });
    expect(task).toMatchObject({ state: "todo", priority: "high" });
    w.at(T0 + 48 * HOUR);
    expect(w.sent).toHaveLength(0);
    w.planner.update(task.id, { priority: "low" });
    expect(w.one(task.id).priority).toBe("low");
    w.planner.update(task.id, { at: w.state.now + HOUR });
    expect(w.one(task.id)).toMatchObject({ state: "next" });
    expect(w.one(task.id).priority).toBeUndefined();
    w.planner.update(task.id, { at: null });
    expect(w.one(task.id)).toMatchObject({ state: "todo", priority: "medium" });
    const run = w.planner.run(task.id);
    expect(run.id).toBe(task.id);
    expect(run.state).toBe("coordinator");
    expect(() => w.planner.update(task.id, { text: "Autre" })).toThrow(/déjà partie/);
  });
});

describe("Planner : ce que fait le fil", () => {
  const working = () => {
    const w = world();
    const task = plan(w, { at: T0 });
    w.opens("fil");
    w.ends("coord");
    return { w, id: task.id };
  };

  it("t'attend sur une autorisation, puis reprend", () => {
    const { w, id } = working();
    w.asks.set("fil", "permission");
    w.set("fil", { status: "waiting" });
    expect(w.one(id)).toMatchObject({ state: "wait", ask: "permission" });
    w.asks.delete("fil");
    w.set("fil", { status: "running" });
    expect(w.one(id).state).toBe("work");
    expect(w.one(id).ask).toBeUndefined();
  });

  it("reste au travail tant que les vérifications de sa PR tournent", () => {
    const { w, id } = working();
    w.ends("fil", { pr: { url: "u", number: 7, state: "open", checks: "pending" } });
    expect(w.one(id).state).toBe("work");
    w.set("fil", { pr: { url: "u", number: 7, state: "open", checks: "failed" } });
    expect(w.one(id)).toMatchObject({
      state: "fail",
      why: "Les vérifications de la PR #7 ont échoué",
    });
    w.set("fil", {
      pr: { url: "u", number: 7, state: "open", checks: "passed", checkedHead: "a".repeat(40) },
    });
    expect(w.one(id)).toMatchObject({ state: "wait", ask: "merge" });
    expect(w.one(id).why).toBeUndefined();
    w.set("fil", { pr: { url: "u", number: 7, state: "merged", checks: "passed" } });
    expect(w.one(id)).toMatchObject({ state: "done", merged: true });
    expect(w.one(id).endedAt).toBeDefined();
  });

  it("échoue avec la raison du fil, et « Relancer » repart d'un nouvel essai", () => {
    const { w, id } = working();
    w.ends("fil", { status: "error", error: "ACP connection closed" });
    expect(w.one(id)).toMatchObject({ state: "fail", why: "ACP connection closed" });
    const again = w.planner.run(id);
    expect(again.id).not.toBe(id);
    expect(again.threadId).toBeUndefined();
    expect(w.one(id)).toMatchObject({ state: "fail", endedAt: T0 });
    expect(w.sent).toHaveLength(2);
  });

  it("garde le résultat quand le fil est résolu ou supprimé", () => {
    const { w, id } = working();
    w.ends("fil", { summary: "Tout est rangé." });
    w.set("fil", { archived: true });
    expect(w.one(id)).toMatchObject({ state: "done", result: "Tout est rangé." });
    expect(w.one(id).endedAt).toBeDefined();
    const other = working();
    other.w.threads.delete("fil");
    other.w.planner.tick();
    expect(other.w.one(other.id)).toMatchObject({ state: "done" });
  });

  it("reprend après un redémarrage là où le coordinateur en était", () => {
    const w = world();
    const task = plan(w, { at: T0 });
    // The server stops: the turn is gone, the thread it opened is in the conversation.
    w.thread("fil", { status: "idle", openedBy: "coord", summary: "Fait." });
    w.items.set("coord", [
      ...w.items.get("coord")!,
      { id: "opened:fil", kind: "opened", threadId: "fil", title: "fil", at: T0 },
    ]);
    w.running.clear();
    const again = new Planner(w.host);
    again.tick();
    expect(again.get(task.id)).toMatchObject({ state: "done", threadId: "fil", result: "Fait." });
  });
});

describe("Planner dans le serveur", () => {
  it("le coordinateur reçoit la tâche signée Planner et ouvre le fil en accès complet", async () => {
    const env = await createCoordinatedEnv({ cleanup, hubOptions: { plannerTickMs: 3_600_000 } });
    const sent: { type: string; id?: string }[] = [];
    await env.hub.handle(
      { send: (m) => void sent.push(m as { type: string; id?: string }) },
      {
        type: "planner.add",
        requestId: "r1",
        text: "/ouvre Menu des modèles",
        projectId: env.projectId,
        at: Date.now() - 1000,
        access: "full",
      },
    );
    const id = sent.find((m) => m.type === "created")!.id!;
    const task = () => env.hub.planner.get(id)!;
    await soon(() => task().threadId).toBeDefined();
    const said = env.store.listItems(env.coordinatorId).find((i) => i.kind === "user");
    expect(said).toMatchObject({ text: "/ouvre Menu des modèles", from: "planner" });
    const thread = env.store.getThread(task().threadId!)!;
    expect(thread).toMatchObject({ openedBy: env.coordinatorId, permissionMode: "full" });
    // The coordinator's own access is unchanged: only the task's thread got the task's.
    expect(env.store.getThread(env.coordinatorId)!.permissionMode).toBe("supervised");
    await env.hub.whenIdle(env.coordinatorId);
    await env.hub.whenIdle(thread.id);
    await soon(() => task().state).toBe("done");
    expect(env.hub.snapshot().planner).toEqual([task()]);
    expect(env.seen.some((m) => m.type === "planner")).toBe(true);
    // Deleting the task leaves its thread.
    await env.hub.handle(env.client, { type: "planner.delete", requestId: "r2", id });
    expect(env.hub.snapshot().planner).toBeUndefined();
    expect(env.store.getThread(thread.id)).toBeDefined();
  });

  it("garde les tâches d'un redémarrage à l'autre et les cache d'un projet verrouillé", async () => {
    const env = await createCoordinatedEnv({
      cleanup,
      disk: true,
      hubOptions: { plannerTickMs: 3_600_000 },
    });
    const task = env.hub.planner.add({
      text: "Plus tard",
      projectId: env.projectId,
      at: Date.now() + 3_600_000,
      repeat: "daily",
      access: "ask",
    });
    expect(env.store.listPlannerTasks()).toEqual([task]);
    await env.hub.handle(env.client, { type: "lock.setPin", requestId: "l1", pin: "123456" });
    await env.hub.handle(env.client, {
      type: "lock.project",
      requestId: "l2",
      projectId: env.projectId,
    });
    const seen: { type: string }[] = [];
    env.hub.connect({ send: (m) => void seen.push(m) });
    const snapshot = seen.find((m) => m.type === "snapshot") as unknown as {
      snapshot: { planner?: PlannerTask[] };
    };
    expect(snapshot.snapshot.planner ?? []).toEqual([]);

    // Locked tasks cannot be modified, run, deleted, or chained from an unlocked project.
    const openDir = cleanup.dir("moonagentic-planner-open-");
    const openProj: Project = {
      id: "proj-open",
      name: "ouvert",
      path: openDir,
      createdAt: Date.now(),
    };
    env.store.addProject(openProj);
    const openCoord: Thread = {
      id: "coord-open",
      projectId: openProj.id,
      title: "Coordinateur",
      agentId: "demo",
      kind: "coordinator",
      status: "idle",
      permissionMode: "supervised",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    env.store.addThread(openCoord);
    const openTask = env.hub.planner.add({
      text: "Ouverte",
      projectId: openProj.id,
      at: Date.now() + 7_200_000,
      access: "ask",
    });
    await expect(
      env.hub.handle(env.client, {
        type: "planner.update",
        requestId: "u1",
        id: task.id,
        text: "Modifiée",
      }),
    ).rejects.toThrow(/verrouillé/);
    await expect(
      env.hub.handle(env.client, { type: "planner.run", requestId: "u2", id: task.id }),
    ).rejects.toThrow(/verrouillé/);
    await expect(
      env.hub.handle(env.client, { type: "planner.delete", requestId: "u3", id: task.id }),
    ).rejects.toThrow(/verrouillé/);
    await expect(
      env.hub.handle(env.client, {
        type: "planner.add",
        requestId: "u4",
        text: "Chaîne secrète",
        projectId: openProj.id,
        after: task.id,
        access: "ask",
      }),
    ).rejects.toThrow(/verrouillé/);
    await expect(
      env.hub.handle(env.client, {
        type: "planner.update",
        requestId: "u5",
        id: openTask.id,
        after: task.id,
      }),
    ).rejects.toThrow(/verrouillé/);
    expect(env.hub.planner.get(task.id)).toMatchObject({ text: "Plus tard", state: "next" });

    // A project without an active coordinator (or Discussions) is refused on creation.
    env.store.updateThread(openCoord.id, { archived: true });
    await expect(
      env.hub.handle(env.client, {
        type: "planner.add",
        requestId: "c1",
        text: "Sans coord",
        projectId: openProj.id,
        access: "ask",
      }),
    ).rejects.toThrow(/coordinateur/);
    await expect(
      env.hub.handle(env.client, {
        type: "planner.add",
        requestId: "c2",
        text: "Hors projet",
        projectId: env.hub.discussionsProject(),
        access: "ask",
      }),
    ).rejects.toThrow(/coordinateur/);
  });

  it("relance une tâche terminée sans archiver son fil, et isole le résultat d'un enchaînement", () => {
    const w = world();
    // An older finished task with the exact same title and an old result.
    const old = plan(w, { text: "Vérifie les tests", at: T0 });
    w.opens("fil-old");
    w.ends("coord");
    w.ends("fil-old", { summary: "Ancien résultat d'hier." });
    expect(w.one(old.id)).toMatchObject({ state: "done", result: "Ancien résultat d'hier." });
    expect(w.one(old.id).endedAt).toBeUndefined();
    // Cannot chain onto an already-done task even while its thread stays open.
    expect(() => plan(w, { text: "Trop tard", after: old.id })).toThrow(/n'est plus en cours/);

    // « Relancer » on a done task succeeds and creates a fresh copy while keeping the done one.
    const retry = w.planner.run(old.id);
    expect(retry.id).not.toBe(old.id);
    expect(retry.state).toBe("coordinator");
    expect(w.one(old.id).endedAt).toBeUndefined();
    // While running, a second run is still refused.
    expect(() => w.planner.run(retry.id)).toThrow(/déjà partie/);

    // Chain onto the new run and verify note() receives its exact result, never the older one.
    const next = plan(w, { text: "Déploie", after: retry.id });
    w.opens("fil-new");
    w.ends("coord");
    w.ends("fil-new", { summary: "Nouveau résultat vert." });
    expect(w.one(next.id).afterResult).toBe("Nouveau résultat vert.");
    const sentNext = w.sent.at(-1)!;
    expect(sentNext.text).toBe("Déploie");
    expect(sentNext.note).toContain("Nouveau résultat vert.");
    expect(sentNext.note).not.toContain("Ancien résultat");
  });

  it("keeps the task access mode for every thread opened in the same coordinator turn (#359/#374)", () => {
    const w = world();
    // 1. Escalation check: task is "ask", coordinator runs in full access -> 1st AND 2nd thread stay "supervised".
    const askTask = plan(w, { text: "Deux petits fixes", at: T0, access: "ask" });
    w.planner.tick();
    expect(w.planner.accessFor("coord")).toBe("supervised");
    w.opens("fil-1");
    expect(w.one(askTask.id).threadId).toBe("fil-1");
    // Even after the 1st thread is opened (and even if it already ended), 2nd open_thread in the same turn stays "supervised".
    expect(w.planner.accessFor("coord")).toBe("supervised");
    w.opens("fil-2");
    expect(w.one(askTask.id).threadId).toBe("fil-1");
    w.ends("coord");
    w.ends("fil-1");
    expect(w.planner.accessFor("coord")).toBeUndefined();

    // 2. Full access check: task is "full" -> 1st AND 2nd thread both receive "full".
    const fullTask = plan(w, { text: "Refacto complet", at: T0, access: "full" });
    w.planner.tick();
    expect(w.planner.accessFor("coord")).toBe("full");
    w.opens("fil-3");
    expect(w.planner.accessFor("coord")).toBe("full");
    expect(w.one(fullTask.id).threadId).toBe("fil-3");
    w.ends("coord");
  });

  it("ignores thread-delegated opened cards (byThread) inserted during a Planner coordinator turn (#371)", () => {
    const w = world();
    const task = plan(w, { text: "Analyse l'architecture", at: T0, access: "ask" });
    w.planner.tick();
    // Another thread delegates via open_thread, inserting an opened card with byThread: true into the coordinator.
    w.items.set("coord", [
      ...(w.items.get("coord") ?? []),
      {
        id: "opened:foreign-thread",
        kind: "opened",
        threadId: "foreign-thread",
        title: "Fil tiers",
        byThread: true,
        at: w.state.now,
      },
    ]);
    w.planner.onThread("coord");
    expect(w.one(task.id).threadId).toBeUndefined();
    expect(w.one(task.id).state).toBe("coordinator");

    // Coordinator answers directly without opening its own thread -> task finishes with coordinator's answer.
    w.answers("Architecture vérifiée.");
    w.ends("coord");
    expect(w.one(task.id)).toMatchObject({ state: "done", result: "Architecture vérifiée." });
    expect(w.one(task.id).threadId).toBeUndefined();
  });

  it("re-points chained after tasks (including paused ones) when a failed task is retried via run() (#372)", () => {
    const w = world();
    const first = plan(w, { text: "Étape 1", at: T0 });
    w.planner.tick();
    const chained = plan(w, { text: "Étape 2", after: first.id });
    const pausedChained = plan(w, { text: "Étape 2 en pause", after: first.id });
    w.planner.update(pausedChained.id, { paused: true });
    expect(w.one(chained.id)).toMatchObject({ state: "next", after: first.id });
    expect(w.one(pausedChained.id)).toMatchObject({ state: "paused", after: first.id });

    // First task fails.
    w.opens("fil-fail");
    w.ends("coord");
    w.ends("fil-fail", { status: "error", error: "Compilation KO" });
    expect(w.one(first.id).state).toBe("fail");
    expect(w.one(chained.id).state).toBe("next");

    // User retries the failed task -> both active and paused chained tasks follow the new retry copy.
    const retry = w.planner.run(first.id);
    expect(retry.id).not.toBe(first.id);
    expect(w.one(chained.id)).toMatchObject({ state: "next", after: retry.id });
    expect(w.one(pausedChained.id)).toMatchObject({ state: "paused", after: retry.id });

    // Once retry finishes cleanly, chained task launches automatically with retry's result.
    w.opens("fil-ok");
    w.ends("coord");
    w.ends("fil-ok", { summary: "Compilation OK." });
    expect(w.one(chained.id).state).toBe("coordinator");
    expect(w.one(chained.id).afterResult).toBe("Compilation OK.");
    expect(w.sent.at(-1)?.text).toBe("Étape 2");
  });

  it("refuses chaining after a repeating task or turning a waited-on task into a repeating one (#378)", () => {
    const w = world();
    const daily = w.planner.add({
      text: "Veille quotidienne",
      projectId: "p",
      at: T0 + HOUR,
      repeat: "daily",
      access: "ask",
    });
    expect(() =>
      w.planner.add({
        text: "Après la veille",
        projectId: "p",
        after: daily.id,
        access: "ask",
      }),
    ).toThrow(/répétée/);

    const once = w.planner.add({
      text: "Tâche unique",
      projectId: "p",
      at: T0 + HOUR,
      access: "ask",
    });
    w.planner.add({
      text: "Suit la tâche unique",
      projectId: "p",
      after: once.id,
      access: "ask",
    });
    expect(() => w.planner.update(once.id, { repeat: "daily" })).toThrow(/répétée/);
  });

  it("never recurses when host.send synchronously fires onThread while waiting tasks leave (#353)", () => {
    const w = world();
    // Coordinator is busy when two tasks become due: both wait with coordinatorId set and no itemId.
    w.running.add("coord");
    const task1 = w.planner.add({
      text: "Relance propre 1",
      projectId: "p",
      at: T0,
      access: "ask",
    });
    const task2 = w.planner.add({
      text: "Relance propre 2",
      projectId: "p",
      at: T0,
      access: "ask",
    });
    w.planner.tick();
    expect(w.one(task1.id)).toMatchObject({ state: "sending", coordinatorId: "coord" });
    expect(w.one(task2.id)).toMatchObject({ state: "sending", coordinatorId: "coord" });

    // Simulate Hub.send calling updateThread -> planner.onThread BEFORE marking the thread busy.
    const origSend = w.host.send;
    w.host.send = (threadId, text, itemId, note) => {
      w.sent.push({ threadId, text, itemId, note });
      w.items.set(threadId, [
        ...(w.items.get(threadId) ?? []),
        { id: itemId, kind: "user", text, from: "planner", at: w.state.now },
      ]);
      w.planner.onThread(threadId);
      w.running.add(threadId);
    };
    w.running.delete("coord");
    w.planner.onThread("coord");
    w.host.send = origSend;

    expect(w.sent).toHaveLength(1);
    expect(w.one(task1.id).state).toBe("coordinator");
    expect(w.one(task1.id).itemId).toBe(w.sent[0]!.itemId);
    expect(w.one(task2.id).state).toBe("sending");
  });

  it("sends a waiting Planner task once in a real Hub when the coordinator finishes its turn (#353/#363)", async () => {
    const env = await createCoordinatedEnv({ cleanup, hubOptions: { plannerTickMs: 3_600_000 } });
    await env.hold();
    const task = env.hub.planner.add({
      text: "/fils",
      projectId: env.projectId,
      at: Date.now() - 1000,
      access: "ask",
    });
    env.hub.planner.tick();
    expect(env.hub.planner.get(task.id)).toMatchObject({
      state: "sending",
      coordinatorId: env.coordinatorId,
    });

    await env.release();
    await soon(() => env.hub.planner.get(task.id)?.state).toBe("done");
    await env.hub.whenIdle(env.coordinatorId);

    const plannerMessages = env.store
      .listItems(env.coordinatorId)
      .filter(
        (i): i is Extract<Item, { kind: "user" }> => i.kind === "user" && i.from === "planner",
      );
    expect(plannerMessages).toHaveLength(1);
    expect(plannerMessages[0]!.text).toBe("/fils");
  });

  it("records coordinatorId when sending guard defers a chained task so onThread wakes it without waiting for tick (#353)", async () => {
    const env = await createCoordinatedEnv({ cleanup, hubOptions: { plannerTickMs: 3_600_000 } });
    await env.hold();
    const a = env.hub.planner.add({
      text: "/fils",
      projectId: env.projectId,
      at: Date.now() - 2000,
      access: "ask",
    });
    const c = env.hub.planner.add({
      text: "/fils",
      projectId: env.projectId,
      at: Date.now() - 1000,
      access: "ask",
    });
    const b = env.hub.planner.add({
      text: "/fils",
      projectId: env.projectId,
      after: a.id,
      access: "ask",
    });
    env.hub.planner.tick();
    await env.release();

    await soon(() => env.hub.planner.get(a.id)?.state).toBe("done");
    await soon(() => env.hub.planner.get(c.id)?.state).toBe("done");
    await soon(() => env.hub.planner.get(b.id)?.state).toBe("done");
    await env.hub.whenIdle(env.coordinatorId);
  });

  it("reads coordinator items only once in turnOf, preserves access/tracking across quota resume, and unblocks legacy chains behind repeating tasks", () => {
    const w = world();
    // 1. Seed 100 finished tasks on the same coordinator: turnOf/accessFor must call host.items once.
    for (let i = 0; i < 100; i++) {
      const doneTask = plan(w, { text: `Passée ${i}`, at: T0 });
      w.planner.tick();
      w.answers(`Fait ${i}`);
      w.ends("coord");
      expect(w.one(doneTask.id).state).toBe("done");
    }
    const active = plan(w, { text: "Tâche active", at: T0, access: "ask" });
    w.planner.tick();
    let reads = 0;
    const origItems = w.host.items;
    w.host.items = (id) => {
      reads++;
      return origItems(id);
    };
    expect(w.planner.accessFor("coord")).toBe("supervised");
    expect(reads).toBe(1);
    w.host.items = origItems;

    // 2. Coordinator hits a quota error, then resumes via RESUME_TEXT: accessFor stays "supervised"
    //    and opened() re-attaches the resumed turn's opened thread to the Planner task.
    w.ends("coord", { status: "error", error: "You've hit your usage limit." });
    expect(w.one(active.id).state).toBe("fail");
    w.running.add("coord");
    w.threads.get("coord")!.status = "running";
    w.items.set("coord", [
      ...(w.items.get("coord") ?? []),
      { id: "user:auto-resume", kind: "user", text: RESUME_TEXT, at: w.state.now },
    ]);
    expect(w.planner.accessFor("coord")).toBe("supervised");
    w.opens("fil-resumed");
    expect(w.one(active.id)).toMatchObject({ state: "work", threadId: "fil-resumed" });
    expect(w.one(active.id).endedAt).toBeUndefined();
    w.ends("coord");
    w.ends("fil-resumed", { summary: "Terminé après reprise." });
    expect(w.one(active.id)).toMatchObject({ state: "done", result: "Terminé après reprise." });

    // 3. A legacy task persisted with `after` pointing to a repeating task unblocks cleanly on tick().
    const daily = w.planner.add({
      text: "Veille quotidienne",
      projectId: "p",
      at: T0 + HOUR,
      repeat: "daily",
      access: "ask",
    });
    const legacy = {
      id: "legacy-after-repeat",
      text: "Attends la veille",
      projectId: "p",
      state: "next" as const,
      after: daily.id,
      access: "ask" as const,
      createdAt: T0,
    };
    const w2 = world([daily, legacy]);
    w2.planner.tick();
    expect(w2.one(legacy.id)).toMatchObject({
      state: "todo",
      priority: "medium",
      afterTitle: "Veille quotidienne",
      why: expect.stringContaining("répétée"),
    });
    expect(w2.one(legacy.id).after).toBeUndefined();
  });
});

it("rejects links back to a distant descendant and pre-existing loops without writing", () => {
  for (const size of [2, 49, 50, 51, 52, 200, 400]) {
    const tasks = Array.from({ length: size }, (_, i): PlannerTask => ({
      id: String(i),
      text: "Étape " + i,
      projectId: "p",
      state: "next",
      access: "ask",
      createdAt: T0,
      ...(i ? { after: String(i - 1) } : { at: T0 + HOUR }),
    }));
    const w = world(tasks);
    expect(() => w.planner.update("0", { after: String(size - 1) })).toThrow(/attendre/);
    expect(w.planner.get("0")?.at).toBe(T0 + HOUR);
    w.at(T0 + HOUR);
    expect(w.sent).toHaveLength(1);
    const legacy = world([
      { ...tasks[0]!, at: undefined, after: String(size - 1) },
      ...tasks.slice(1),
    ]);
    expect(() =>
      legacy.planner.add({ projectId: "p", text: "Fin", access: "ask", after: "0" }),
    ).toThrow();
  }
});

describe("planner procedures", () => {
  const stages = Array.from({ length: 7 }, (_, i) => ({
    text: `Step ${i + 1}`,
    pause: i === 2 || i === 6,
    ...(i ? { after: i - 1 } : {}),
  }));
  it("uses fresh private edges, pauses and supervised access in all three projects", () => {
    const w = world();
    w.host.project = (id) => ({ id, name: id }) as Project;
    for (const projectId of ["a", "b", "c"]) {
      const tasks = w.planner.procedure({ at: T0 + MIN, projectId, stages });
      expect(tasks.map((t) => t.state)).toEqual([
        "next",
        "next",
        "paused",
        "next",
        "next",
        "next",
        "paused",
      ]);
      tasks.forEach((t, i) => {
        expect(t.projectId).toBe(projectId);
        expect(t.after).toBe(tasks[i - 1]?.id);
        expect(t.access).toBe("ask");
        expect(t.threadId).toBeUndefined();
      });
    }
    expect(w.rows.size).toBe(21);
    expect(w.told).toHaveLength(3);
    expect(w.sent).toEqual([]);
  });
  it("validates the last binding before writing anything and only publishes committed work", () => {
    const w = world();
    const plan = { at: T0 + MIN, projectId: "p", stages };
    expect(() =>
      w.planner.procedure({
        ...plan,
        stages: [...stages, { text: "cycle", after: 7, pause: true }],
      }),
    ).toThrow("précédente");
    expect(() => w.planner.procedure({ ...plan, at: T0 })).toThrow("venir");
    w.host.putPlan = () => {
      throw new Error("storage");
    };
    expect(() => w.planner.procedure(plan)).toThrow("storage");
    expect(w.rows.size).toBe(0);
    expect(w.told).toEqual([]);
    expect(w.planner.list()).toEqual([]);
  });
});

it("pauses a selection of two overdue dates atomically and resumes only the chosen one", () => {
  const w = world();
  const first = plan(w, { at: T0 + MIN, text: "premier" }),
    second = plan(w, { at: T0 + MIN, text: "second" });
  w.state.now = T0 + MIN;
  expect(() => w.planner.pauseSelection("p", [first.id, "gone"], true)).toThrow();
  expect(w.one(first.id).state).toBe("next");
  w.planner.pauseSelection("p", [first.id, second.id], true);
  w.at(T0 + 2 * MIN);
  expect(w.sent).toHaveLength(0);
  w.planner.pauseSelection("p", [second.id], false);
  expect(w.sent.map((t) => t.text)).toEqual(["second"]);
  expect(w.one(first.id).state).toBe("paused");
});
