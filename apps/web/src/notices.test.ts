import * as P from "@moonagentic/protocol";
import type { Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { makeBot, makeThread } from "./test-helpers.ts";

const thr = (over: Partial<Thread> = {}) =>
  makeThread({ title: "Corrige le README", status: "running", ...over });
const pr = (over: Partial<NonNullable<Thread["pr"]>> = {}): NonNullable<Thread["pr"]> => ({
  url: "https://github.com/o/r/pull/7",
  number: 7,
  state: "open",
  checkedHead: "a".repeat(40),
  checks: "pending",
  ...over,
});
const notice = (tag: string, title: string, body: string, kind: string, threadId = "t1") => ({
  tag,
  threadId,
  title,
  body,
  kind,
});

describe("thread, PR, and bot notifications", () => {
  it("notifies and settles waiting, PR ready, failed, and finished thread transitions", () => {
    const waiting = thr({ status: "waiting" });
    expect(P.noticesFor([thr()], [waiting])).toEqual([
      notice("t1:waiting", "Attend ta réponse", "Corrige le README", "waiting"),
    ]);
    expect(P.noticesFor([waiting], [{ ...waiting, updatedAt: 2 }])).toEqual([]);
    expect(P.noticesFor([waiting], [thr({ status: "idle" })])).toEqual([]);
    expect(P.noticesFor([], [waiting])).toEqual([]);
    expect(P.noticesFor([thr()], [thr({ status: "waiting", archived: true })])).toEqual([]);
    expect(P.settledTags([waiting], [thr({ status: "running" })])).toEqual(["t1:waiting"]);
    expect(P.settledTags([waiting], [thr({ status: "waiting", archived: true })])).toEqual([
      "t1:waiting",
    ]);
    expect(P.settledTags([waiting], [])).toEqual(["t1:waiting"]);
    expect(P.settledTags([waiting], [waiting])).toEqual([]);
    expect(P.settledTags([thr()], [thr({ status: "idle" })])).toEqual([]);

    const ready = thr({ status: "idle", pr: pr({ checks: "passed" }) });
    const pending = thr({ status: "idle", pr: pr() });
    expect(P.noticesFor([pending], [ready])).toEqual([
      notice("t1:pr", "PR #7 prête à fusionner", "Corrige le README", "prReady"),
    ]);
    expect(P.noticesFor([ready], [{ ...ready, updatedAt: 2 }])).toEqual([]);
    for (const over of [
      { checks: "failed" as const },
      { checks: "passed" as const, conflicts: true as const },
      { checks: "passed" as const, blocked: true as const },
      { checks: "none" as const },
      { checks: "passed" as const, checkedHead: "" },
    ]) {
      expect(P.noticesFor([thr({ pr: pr() })], [thr({ pr: pr(over) })])).toEqual([]);
    }
    expect(P.noticesFor([pending], [ready]).map((n) => n.tag)).toEqual(["t1:pr"]);
    expect(P.settledTags([ready], [pending])).toEqual(["t1:pr"]);
    expect(
      P.settledTags([ready], [thr({ pr: pr({ state: "merged", checks: "passed" }) })]),
    ).toEqual(["t1:pr"]);
    expect(P.settledTags([ready], [ready])).toEqual([]);

    const failed = thr({ status: "error", error: "Quota épuisé" });
    expect(P.noticesFor([thr()], [failed])).toEqual([
      notice("t1:failed", "Fil en échec", "Corrige le README · Quota épuisé", "failed"),
    ]);
    expect(P.noticesFor([failed], [{ ...failed, updatedAt: 2 }])).toEqual([]);
    expect(P.settledTags([failed], [thr()])).toEqual(["t1:failed"]);
    expect(P.settledTags([failed], [])).toEqual(["t1:failed"]);
    expect(P.settledTags([failed], [failed])).toEqual([]);

    const done = thr({ status: "idle", unread: true });
    expect(P.noticesFor([thr()], [done])).toEqual([
      notice("t1:finished", "Fil terminé", "Corrige le README", "finished"),
    ]);
    expect(P.noticesFor([thr({ parentId: "r" })], [{ ...done, parentId: "r" }])).toEqual([]);
    expect(P.noticesFor([thr({ status: "waiting" })], [done])).toEqual([]);
    expect(P.settledTags([done], [{ ...done, unread: false }])).toEqual(["t1:finished"]);
    expect(P.settledTags([done], [thr()])).toEqual(["t1:finished"]);
    expect(P.settledTags([thr({ status: "idle" })], [thr()])).toEqual([]);
    expect(P.settledTags([done], [done])).toEqual([]);
  });

  it("round trips only explicit notification privacy preferences", () => {
    const initial = P.DEFAULT_NOTIFICATION_SETTINGS;
    expect(P.readNotificationSettings({ ...initial, hideContent: true }).hideContent).toBe(true);
    expect(
      P.readNotificationSettings({ ...initial, hideContent: "false" }).hideContent,
    ).toBeFalsy();
    expect(P.readNotificationSettings(initial)).toEqual(initial);
  });
  it("handles bot notifications/titles, daily digest, settings routing, and quiet hours", () => {
    const nova = makeBot({ id: "b1", name: "Nova", profile: "nova", threadId: "t1" });
    const chat = (over: Partial<Thread> = {}) =>
      thr({ bot: "b1", status: "idle", summary: "Le prix a baissé", ...over });
    const run = chat({ status: "running" });
    const unread = chat({ unread: true });
    expect(P.noticesFor([run], [chat({ status: "waiting" })], [nova])).toEqual([
      notice("t1:waiting", "🔵 Nova", "Attend ta réponse", "bots"),
    ]);
    expect(P.noticesFor([run], [unread], [nova])).toEqual([
      notice("t1:done", "🔵 Nova", "Le prix a baissé", "bots"),
    ]);
    expect(P.noticesFor([unread], [unread], [nova])).toEqual([]);
    const updated = chat({ unread: true, summary: "Encore moins cher" });
    expect(P.noticesFor([unread], [updated], [nova]).map((n) => n.body)).toEqual([
      "Encore moins cher",
    ]);
    expect(P.noticesFor([run], [unread], [{ ...nova, notify: false }])).toEqual([]);
    expect(P.noticesFor([run], [unread], [])).toEqual([]);
    expect(P.settledTags([unread], [chat()])).toEqual(["t1:done"]);
    expect(P.settledTags([unread], [unread])).toEqual([]);

    const bots = [
      { name: "Nova", shape: "rond", color: "orange" },
      { name: "Cube", shape: "carre", color: "vert" },
      { name: "Coeur", shape: "galet", color: "violet" },
      { name: "Pixel", shape: "hexa", color: "vert" },
      { name: "Hermes", shape: "rond", color: "noir", main: true },
    ] as const;
    expect(bots.map(P.botTitle)).toEqual(["🟠 Nova", "🟩 Cube", "💜 Coeur", "🟢 Pixel", "Hermes"]);

    const threads = [
      thr({ id: "a", status: "waiting" }),
      thr({ id: "b", status: "waiting", unread: true }),
      thr({ id: "c", status: "error" }),
      thr({ id: "d", status: "waiting", archived: true }),
      thr({ id: "e", status: "waiting", bot: "nova" }),
      thr({ id: "f", status: "waiting", projectId: "secret" }),
      thr({ id: "g", status: "idle", pr: pr({ checks: "passed" }) }),
    ];
    const digestBody = "2 fils t'attendent · 1 PR prête à fusionner · 1 en échec · 1 non lu";
    expect(P.digestNotice(threads, (p) => p === "secret")).toEqual(
      notice("digest", "Résumé du jour", digestBody, "digest", ""),
    );
    expect(P.digestNotice([thr({ status: "idle" })])).toBeUndefined();
    expect(P.digestNotice([thr({ parentId: "p", status: "error" })])).toBeUndefined();
    const revErr = thr({ id: "r1", parentId: "p", status: "error", error: "boom" });
    expect(P.noticesFor([thr({ id: "r1", parentId: "p" })], [revErr])).toEqual([]);

    const s = P.readNotificationSettings({
      channels: { waiting: "phone", failed: "nowhere" },
      quiet: { on: true, from: "23:00", to: "07:00" },
      digest: { on: true, at: "25:00" },
      timeZone: "Pas/UnFuseau",
    });
    const def = P.DEFAULT_NOTIFICATION_SETTINGS;
    expect(s.channels.waiting).toBe("phone");
    expect(s.channels.failed).toBe(def.channels.failed);
    expect(s.quiet).toEqual({ on: true, from: "23:00", to: "07:00" });
    expect(s.digest).toEqual(def.digest);
    expect(s.timeZone).toBe(def.timeZone);
    expect(P.readNotificationSettings("abîmé")).toEqual(def);
    expect([P.onComputer(s, "waiting"), P.onPhone(s, "waiting")]).toEqual([false, true]);
    expect([P.onComputer(s, "finished"), P.onPhone(s, "finished")]).toEqual([false, false]);
    expect([P.onComputer(s, "prReady"), P.onPhone(s, "prReady")]).toEqual([true, true]);

    const qCases: [string, string, string, boolean][] = [
      ["23:30", "22:00", "08:00", true],
      ["07:59", "22:00", "08:00", true],
      ["08:00", "22:00", "08:00", false],
      ["13:00", "12:00", "14:00", true],
      ["14:00", "12:00", "14:00", false],
      ["03:00", "08:00", "08:00", false],
    ];
    for (const [t, from, to, exp] of qCases) expect(P.inQuietHours(t, from, to)).toBe(exp);
    const at = Date.UTC(2026, 11, 2, 22, 30);
    expect(P.localTime(at, "Europe/Paris")).toEqual({ day: "2026-12-02", time: "23:30" });
    expect(P.localTime(at, "Asia/Tokyo")).toEqual({ day: "2026-12-03", time: "07:30" });
    const quiet = {
      ...def,
      quiet: { on: true, from: "22:00", to: "08:00" },
      timeZone: "Europe/Paris",
    };
    expect(P.quietNow(quiet, at)).toBe(true);
    expect(P.quietNow({ ...quiet, timeZone: "America/New_York" }, at)).toBe(false);
    expect(P.quietNow({ ...quiet, quiet: { ...quiet.quiet, on: false } }, at)).toBe(false);
  });
});
