import type { Bot, Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import {
  botTitle,
  DEFAULT_NOTIFICATION_SETTINGS,
  digestNotice,
  inQuietHours,
  localTime,
  noticesFor,
  onComputer,
  onPhone,
  quietNow,
  readNotificationSettings,
  settledTags,
} from "@moonagentic/protocol";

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

describe("what is worth a notification", () => {
  it("tells when a thread starts waiting for an answer, once", () => {
    const waiting = thread({ status: "waiting" });
    expect(noticesFor([thread()], [waiting])).toEqual([
      {
        tag: "t1:waiting",
        threadId: "t1",
        title: "Attend ta réponse",
        body: "Corrige le README",
        kind: "waiting",
      },
    ]);
    expect(noticesFor([waiting], [{ ...waiting, updatedAt: 2 }])).toEqual([]);
    expect(noticesFor([waiting], [thread({ status: "idle" })])).toEqual([]);
  });

  it("says nothing of a thread seen for the first time, nor of an archived one", () => {
    expect(noticesFor([], [thread({ status: "waiting" })])).toEqual([]);
    expect(noticesFor([thread()], [thread({ status: "waiting", archived: true })])).toEqual([]);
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
      {
        tag: "t1:pr",
        threadId: "t1",
        title: "PR #7 prête à fusionner",
        body: "Corrige le README",
        kind: "prReady",
      },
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
    ).toEqual([
      {
        tag: "t1:waiting",
        threadId: "t1",
        title: "🔵 Nova",
        body: "Attend ta réponse",
        kind: "bots",
      },
    ]);
    expect(noticesFor([chat({ status: "running" })], [chat({ unread: true })], [nova])).toEqual([
      { tag: "t1:done", threadId: "t1", title: "🔵 Nova", body: "Le prix a baissé", kind: "bots" },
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

describe("a turn that ended", () => {
  it("tells of a failure once, with its error, and takes it back once set right", () => {
    const failed = thread({ status: "error", error: "Quota épuisé" });
    expect(noticesFor([thread()], [failed])).toEqual([
      {
        tag: "t1:failed",
        threadId: "t1",
        title: "Fil en échec",
        body: "Corrige le README · Quota épuisé",
        kind: "failed",
      },
    ]);
    expect(noticesFor([failed], [{ ...failed, updatedAt: 2 }])).toEqual([]);
    expect(settledTags([failed], [thread()])).toEqual(["t1:failed"]);
    expect(settledTags([failed], [])).toEqual(["t1:failed"]);
    expect(settledTags([failed], [failed])).toEqual([]);
  });

  it("tells of a turn that ended well, not of a review's reviewers, nor of an answered wait", () => {
    const done = thread({ status: "idle", unread: true });
    expect(noticesFor([thread()], [done])).toEqual([
      {
        tag: "t1:finished",
        threadId: "t1",
        title: "Fil terminé",
        body: "Corrige le README",
        kind: "finished",
      },
    ]);
    expect(noticesFor([thread({ parentId: "r" })], [{ ...done, parentId: "r" }])).toEqual([]);
    expect(noticesFor([thread({ status: "waiting" })], [done])).toEqual([]);
    // Read, or at work again: the notice has nothing left to say.
    expect(settledTags([done], [{ ...done, unread: false }])).toEqual(["t1:finished"]);
    expect(settledTags([done], [thread()])).toEqual(["t1:finished"]);
    expect(settledTags([thread({ status: "idle" })], [thread()])).toEqual([]);
    expect(settledTags([done], [done])).toEqual([]);
  });
});

describe("the summary of the day", () => {
  it("counts what waits for the user, leaving out archived, bots' and hidden projects' threads", () => {
    const threads = [
      thread({ id: "a", status: "waiting" }),
      thread({ id: "b", status: "waiting", unread: true }),
      thread({ id: "c", status: "error" }),
      thread({ id: "d", status: "waiting", archived: true }),
      thread({ id: "e", status: "waiting", bot: "nova" }),
      thread({ id: "f", status: "waiting", projectId: "secret" }),
      thread({
        id: "g",
        status: "idle",
        pr: { url: "https://github.com/o/r/pull/7", number: 7, state: "open", checks: "passed" },
      }),
    ];
    expect(digestNotice(threads, (p) => p === "secret")).toEqual({
      tag: "digest",
      threadId: "",
      title: "Résumé du jour",
      body: "2 fils t'attendent · 1 PR prête à fusionner · 1 en échec · 1 non lu",
      kind: "digest",
    });
    expect(digestNotice([thread({ status: "idle" })])).toBeUndefined();
    expect(digestNotice([thread({ parentId: "p", status: "error" })])).toBeUndefined();
    expect(
      noticesFor(
        [thread({ id: "r1", parentId: "p", status: "running" })],
        [thread({ id: "r1", parentId: "p", status: "error", error: "boom" })],
      ),
    ).toEqual([]);
  });
});

describe("where each kind of notice goes", () => {
  it("reads the channels, and falls back on the defaults for what cannot be read", () => {
    const s = readNotificationSettings({
      channels: { waiting: "phone", failed: "nowhere" },
      quiet: { on: true, from: "23:00", to: "07:00" },
      digest: { on: true, at: "25:00" },
      timeZone: "Pas/UnFuseau",
    });
    expect(s.channels.waiting).toBe("phone");
    expect(s.channels.failed).toBe(DEFAULT_NOTIFICATION_SETTINGS.channels.failed);
    expect(s.quiet).toEqual({ on: true, from: "23:00", to: "07:00" });
    expect(s.digest).toEqual(DEFAULT_NOTIFICATION_SETTINGS.digest);
    expect(s.timeZone).toBe(DEFAULT_NOTIFICATION_SETTINGS.timeZone);
    expect(readNotificationSettings("abîmé")).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    expect([onComputer(s, "waiting"), onPhone(s, "waiting")]).toEqual([false, true]);
    expect([onComputer(s, "finished"), onPhone(s, "finished")]).toEqual([false, false]);
    expect([onComputer(s, "prReady"), onPhone(s, "prReady")]).toEqual([true, true]);
  });

  it("tells the quiet hours, across midnight too, in the user's time zone", () => {
    expect(inQuietHours("23:30", "22:00", "08:00")).toBe(true);
    expect(inQuietHours("07:59", "22:00", "08:00")).toBe(true);
    expect(inQuietHours("08:00", "22:00", "08:00")).toBe(false);
    expect(inQuietHours("13:00", "12:00", "14:00")).toBe(true);
    expect(inQuietHours("14:00", "12:00", "14:00")).toBe(false);
    expect(inQuietHours("03:00", "08:00", "08:00")).toBe(false);
    // 2026-12-02 22:30 UTC is 23:30 in Paris.
    const at = Date.UTC(2026, 11, 2, 22, 30);
    expect(localTime(at, "Europe/Paris")).toEqual({ day: "2026-12-02", time: "23:30" });
    expect(localTime(at, "Asia/Tokyo")).toEqual({ day: "2026-12-03", time: "07:30" });
    const quiet = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      quiet: { on: true, from: "22:00", to: "08:00" },
      timeZone: "Europe/Paris",
    };
    expect(quietNow(quiet, at)).toBe(true);
    expect(quietNow({ ...quiet, timeZone: "America/New_York" }, at)).toBe(false);
    expect(quietNow({ ...quiet, quiet: { ...quiet.quiet, on: false } }, at)).toBe(false);
  });
});
