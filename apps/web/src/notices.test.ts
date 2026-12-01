import type { Bot, Team, Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { botTitle, noticesFor, settledTags } from "@moonagentic/protocol";

const thread = (over: Partial<Thread> = {}): Thread => ({
  id: "t1",
  projectId: "p1",
  title: "Corrige le README",
  agentId: "demo",
  status: "running",
  permissionMode: "supervised",
  createdAt: 1,
  updatedAt: 1,
  ...over,
});
const team = (phase: Team["phase"]) => ({ phase, task: "x", tasks: [] }) as unknown as Team;

describe("what is worth a notification", () => {
  it("tells when a thread starts waiting for an answer, once", () => {
    const waiting = thread({ status: "waiting" });
    expect(noticesFor([thread()], [waiting])).toEqual([
      { tag: "t1:waiting", threadId: "t1", title: "Attend ta réponse", body: "Corrige le README" },
    ]);
    expect(noticesFor([waiting], [{ ...waiting, updatedAt: 2 }])).toEqual([]);
    expect(noticesFor([waiting], [thread({ status: "idle" })])).toEqual([]);
  });

  it("says nothing of a thread seen for the first time, nor of an archived one", () => {
    expect(noticesFor([], [thread({ status: "waiting" })])).toEqual([]);
    expect(noticesFor([thread()], [thread({ status: "waiting", archived: true })])).toEqual([]);
  });

  it("tells when a team finishes, fails or is stuck, not each step on the way", () => {
    const of = (from: Team["phase"], to: Team["phase"]) =>
      noticesFor([thread({ team: team(from) })], [thread({ team: team(to) })]).map((n) => n.title);
    expect(of("planning", "coding")).toEqual([]);
    expect(of("coding", "merging")).toEqual([]);
    expect(of("merging", "done")).toEqual(["Équipe terminée"]);
    expect(of("coding", "failed")).toEqual(["Équipe en échec"]);
    expect(of("coding", "blocked")).toEqual(["Équipe bloquée : à toi de décider"]);
    expect(of("done", "done")).toEqual([]);
    expect(of("coding", "stopped")).toEqual([]);
  });

  it("tells both when a team's lead waits as its team ends", () => {
    const tags = noticesFor(
      [thread({ team: team("coding") })],
      [thread({ status: "waiting", team: team("failed") })],
    ).map((n) => n.tag);
    expect(tags).toEqual(["t1:waiting", "t1:team"]);
  });

  it("takes the notice back once the thread no longer waits", () => {
    const waiting = thread({ status: "waiting" });
    expect(settledTags([waiting], [thread({ status: "running" })])).toEqual(["t1:waiting"]);
    expect(settledTags([waiting], [thread({ status: "waiting", archived: true })])).toEqual([
      "t1:waiting",
    ]);
    expect(settledTags([waiting], [])).toEqual(["t1:waiting"]);
    expect(settledTags([waiting], [waiting])).toEqual([]);
    expect(settledTags([thread()], [thread({ status: "idle" })])).toEqual([]);
  });

  it("tells when a pull request's checks all passed and only the merge is missing, once", () => {
    const pr = (over: Partial<NonNullable<Thread["pr"]>> = {}): NonNullable<Thread["pr"]> => ({
      url: "https://github.com/o/r/pull/7",
      number: 7,
      state: "open",
      checks: "pending",
      ...over,
    });
    const ready = thread({ status: "idle", pr: pr({ checks: "passed" }) });
    expect(noticesFor([thread({ status: "idle", pr: pr() })], [ready])).toEqual([
      { tag: "t1:pr", threadId: "t1", title: "PR #7 prête à fusionner", body: "Corrige le README" },
    ]);
    expect(noticesFor([ready], [{ ...ready, updatedAt: 2 }])).toEqual([]);
    // Red, in conflict, held by the repository's rules, or without any check: not ready.
    for (const over of [
      { checks: "failed" as const },
      { checks: "passed" as const, conflicts: true as const },
      { checks: "passed" as const, blocked: true as const },
      { checks: "none" as const },
    ]) {
      expect(noticesFor([thread({ pr: pr() })], [thread({ pr: pr(over) })])).toEqual([]);
    }
    // New commits ran the checks again: said again once they pass.
    const again = thread({ status: "idle", pr: pr() });
    expect(noticesFor([again], [ready]).map((n) => n.tag)).toEqual(["t1:pr"]);
    expect(settledTags([ready], [again])).toEqual(["t1:pr"]);
    expect(
      settledTags([ready], [thread({ pr: pr({ state: "merged", checks: "passed" }) })]),
    ).toEqual(["t1:pr"]);
    expect(settledTags([ready], [ready])).toEqual([]);
  });
});

describe("what a bot's conversation is worth a notification for", () => {
  const nova: Bot = {
    id: "b1",
    name: "Nova",
    shape: "rond",
    color: "bleu",
    profile: "nova",
    threadId: "t1",
    personality: "",
    accesses: [],
    notify: true,
    createdAt: 1,
  };
  const chat = (over: Partial<Thread> = {}) =>
    thread({ bot: "b1", status: "idle", summary: "Le prix a baissé", ...over });

  it("tells, in the bot's name, that it waits for an answer or said something new", () => {
    expect(
      noticesFor([chat({ status: "running" })], [chat({ status: "waiting" })], [nova]),
    ).toEqual([{ tag: "t1:waiting", threadId: "t1", title: "🔵 Nova", body: "Attend ta réponse" }]);
    expect(noticesFor([chat({ status: "running" })], [chat({ unread: true })], [nova])).toEqual([
      { tag: "t1:done", threadId: "t1", title: "🔵 Nova", body: "Le prix a baissé" },
    ]);
    // Still unread, nothing new said: told once.
    expect(noticesFor([chat({ unread: true })], [chat({ unread: true })], [nova])).toEqual([]);
    // Unread still, and a routine said something else since.
    const later = chat({ unread: true, summary: "Encore moins cher" });
    expect(noticesFor([chat({ unread: true })], [later], [nova]).map((n) => n.body)).toEqual([
      "Encore moins cher",
    ]);
  });

  it("puts the bot's shape and colour before its name, as an emoji, and nothing for Hermes", () => {
    expect(botTitle({ name: "Nova", shape: "rond", color: "orange" })).toBe("🟠 Nova");
    expect(botTitle({ name: "Cube", shape: "carre", color: "vert" })).toBe("🟩 Cube");
    expect(botTitle({ name: "Coeur", shape: "galet", color: "violet" })).toBe("💜 Coeur");
    // A shape with no emoji of its own: a round of its colour.
    expect(botTitle({ name: "Pixel", shape: "hexa", color: "vert" })).toBe("🟢 Pixel");
    expect(botTitle({ name: "Hermes", shape: "rond", color: "noir", main: true })).toBe("Hermes");
  });

  it("says nothing for a bot that keeps quiet, nor for one gone", () => {
    const was = chat({ status: "running" });
    expect(noticesFor([was], [chat({ unread: true })], [{ ...nova, notify: false }])).toEqual([]);
    expect(noticesFor([was], [chat({ unread: true })], [])).toEqual([]);
  });

  it("takes back the notice once its words are read", () => {
    expect(settledTags([chat({ unread: true })], [chat()])).toEqual(["t1:done"]);
    expect(settledTags([chat({ unread: true })], [chat({ unread: true })])).toEqual([]);
  });
});
