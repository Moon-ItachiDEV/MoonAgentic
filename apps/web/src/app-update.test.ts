import type { AppInfo, AppUpdate } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as U from "./app-update.ts";

const app = (update: AppUpdate, over: Partial<AppInfo> = {}): AppInfo => ({
  kind: "windows",
  version: "0.1.5",
  checks: true,
  notify: true,
  update,
  ...over,
});
const v6 = (over: Partial<AppUpdate> = {}, info: Partial<AppInfo> = {}) =>
  app({ state: "ready", version: "0.1.6", ...over }, info);
const idleInst = { when: "idle" as const, at: 1, by: "depuis iPhone" };

describe("update pill, steps, notice, and install watching", () => {
  it("handles updateShown, pillOf, workingLine, formatSize, and lookFailure", () => {
    const shown: [AppInfo | null, boolean][] = [
      [null, false],
      [app({ state: "none" }), false],
      [app({ state: "checking" }), false],
      [app({ state: "failed" }), false],
      [v6({ state: "failed" }), true],
      [v6(), true],
      [v6({}, { kind: "other" }), false],
    ];
    for (const [info, exp] of shown) expect(U.updateShown(info)).toBe(exp);

    expect(U.pillOf(v6())).toEqual({ text: "Mise à jour 0.1.6", tail: "Prête", tone: "ready" });
    expect(U.pillOf(v6({ state: "downloading", progress: 0.42 })).tail).toBe("42 %");
    expect(U.pillOf(v6({ install: idleInst, working: 2 }))).toMatchObject({
      tail: "Attend 2 fils",
      tone: "wait",
    });
    expect(U.pillOf(v6({ phase: "backup" })).tone).toBe("run");
    const git = app({ state: "available", version: "abc", behind: 1 }, { kind: "git" });
    expect(U.pillOf(git)).toEqual({ text: "Nouvelle version", tail: "1 commit", tone: "ready" });
    expect(U.pillOf(v6({ state: "available" }, { kind: "mac" })).tail).toBe("Sortie");
    expect([1, 3].map(U.workingLine)).toEqual(["1 fil au travail", "3 fils au travail"]);
    expect([88_000_000, 2 * 1024 ** 3, 10].map(U.formatSize)).toEqual(["84 Mo", "2,0 Go", "1 Ko"]);

    const errApp = app({ state: "failed", error: "GitHub a répondu 403." });
    expect(U.lookFailure(errApp)).toBe("Vérification impossible : GitHub a répondu 403.");
    expect(U.lookFailure(v6({ state: "failed", error: "x" }))).toBeUndefined();
    expect(U.lookFailure(app({ state: "none" }))).toBeUndefined();
    expect(U.lookFailure(app({ state: "failed", error: "x" }, { kind: "other" }))).toBeUndefined();
  });

  it("tracks installSteps, updateNotice, and watchInstall reload transitions", () => {
    const steps = (u: AppUpdate, conn = true) =>
      U.installSteps(u, conn)
        .map((s) => `${s.key}:${s.state}`)
        .join(",");
    const waiting: AppUpdate = { state: "ready", install: idleInst, working: 1 };
    expect(steps(waiting)).toBe("threads:now,backup:next,install:next,restart:next");
    expect(U.installSteps(waiting, true)[0]!.label).toBe("1 fil au travail");
    expect(steps({ state: "ready", phase: "backup" })).toBe(
      "threads:done,backup:now,install:next,restart:next",
    );
    expect(steps({ state: "ready", phase: "installing" })).toBe(
      "threads:done,backup:done,install:now,restart:next",
    );
    expect(steps({ state: "ready", phase: "installing" }, false)).toBe(
      "threads:done,backup:done,install:done,restart:now",
    );

    const ready = v6();
    expect(U.updateNotice(ready, null)).toMatchObject({
      tag: "app-update",
      threadId: "",
      title: "Mise à jour 0.1.6 prête",
    });
    expect(U.updateNotice(ready, "0.1.6")).toBeUndefined();
    expect(U.updateNotice({ ...ready, notify: false }, null)).toBeUndefined();
    expect(U.updateNotice(v6({ state: "downloading" }), null)).toBeUndefined();
    expect(U.updateNotice(v6({ state: "available" }), null)).toBeUndefined();
    const mac = v6({ state: "available" }, { kind: "mac" });
    expect(U.updateNotice(mac, null)).toMatchObject({ title: "Mise à jour 0.1.6 prête" });

    const follow = (spec: string) => {
      let w = { saw: false, lost: false };
      return spec
        .split(",")
        .map((tok) => {
          const [p, c] = tok.split(":");
          const n = U.watchInstall(w, p ? (p as AppUpdate["phase"]) : undefined, c === "1");
          w = n.watch;
          return n.reload ? "1" : "0";
        })
        .join("");
    };
    expect([
      follow(":1,backup:1,installing:1,installing:0,:1"),
      follow("backup:1,backup:0,:1"),
      follow("backup:1,:1,:0,:1"),
    ]).toEqual(["00001", "001", "0000"]);
  });
});

describe("update card, capsule, memo, pace smoothing, and timing", () => {
  it("maps cardState, capsuleOf, announceDue, versionRoll, litPath, etaLabel, and stopwatch", () => {
    const ready = v6();
    const dl = v6({ state: "downloading", progress: 0.42 });
    const wait = v6({ install: idleInst, working: 2 });
    const git = app({ state: "available", version: "abc", behind: 1 }, { kind: "git" });
    const mac = v6({ state: "available" }, { kind: "mac" });
    const inst = v6({ install: idleInst, phase: "backup" });
    const fail = v6({ state: "failed", error: "coupé" });
    expect([ready, dl, wait, inst, fail, git, mac].map(U.cardState).join(",")).toBe(
      "ready,downloading,waiting,installing,failed,git,mac",
    );
    expect(U.capsuleOf(ready)).toEqual({ title: "Version 0.1.6", sub: "Prête", tone: "ready" });
    expect(U.capsuleOf(dl)).toEqual({ title: "Téléchargement", sub: "42 %", tone: "run" });
    expect(U.capsuleOf(wait)).toEqual({
      title: "0.1.6 en attente",
      sub: "2 fils au travail",
      tone: "wait",
    });
    expect(U.capsuleOf(v6({ state: "failed" })).tone).toBe("fail");
    expect(U.capsuleOf(git)).toEqual({ title: "Nouvelle version", sub: "1 commit", tone: "ready" });
    expect(U.capsuleOf(mac).sub).toBe("Sortie");

    const due: [AppInfo | null, string | null, string | undefined][] = [
      [ready, null, "0.1.6"],
      [ready, "0.1.5", "0.1.6"],
      [ready, "0.1.6", undefined],
      [null, null, undefined],
      [v6({ state: "downloading", progress: 0.9 }), null, undefined],
      [v6({ install: idleInst }), null, undefined],
      [v6({ install: idleInst, phase: "installing" }), null, undefined],
      [git, null, "abc"],
      [mac, null, "0.1.6"],
      [v6({ state: "available" }), null, undefined],
      [v6({}, { kind: "other" }), null, undefined],
    ];
    for (const [info, seen, exp] of due) expect(U.announceDue(info, seen)).toBe(exp);

    expect(U.versionRoll("0.1.15", "0.1.16")).toEqual({
      head: "0.1.",
      was: "15",
      now: "16",
      tail: "",
    });
    expect(U.versionRoll("0.1.15", "0.2.0")).toEqual({
      head: "0.",
      was: "1",
      now: "2",
      tail: ".0",
    });
    expect(U.versionRoll("0.9.3", "1.0.0")).toEqual({ head: "", was: "0", now: "1", tail: ".0.0" });
    const noRoll = [
      ["0.1.16", "0.1.16"],
      ["0.1.15", "a1b2c3d"],
      ["0.1", "0.1.16"],
      ["0.1.x", "0.1.16"],
    ] as const;
    for (const [a, b] of noRoll) expect(U.versionRoll(a, b)).toBeUndefined();

    expect([U.litPath(0), U.litPath(-1)]).toEqual(["", ""]);
    expect(U.litPath(0.5)).toMatch(/^M24 9A15 15 0 0 1 24 39A0\.00 15 0 0 [01] 24 9Z$/);
    expect(U.litPath(0.25)).toBe("M24 9A15 15 0 0 1 24 39A7.50 15 0 0 0 24 9Z");
    expect(U.litPath(0.75)).toBe("M24 9A15 15 0 0 1 24 39A7.50 15 0 0 1 24 9Z");
    expect(U.litPath(1)).toBe("M24 9A15 15 0 1 1 24 39A15 15 0 1 1 24 9Z");
    expect(U.litPath(3)).toBe(U.litPath(1));

    const etas: [number, number, string][] = [
      [0.5, 0, ""],
      [0.5, Number.NaN, ""],
      [1, 0.1, ""],
      [0.5, 0.025, "≈ 20 s"],
      [0.99, 0.5, "≈ 1 s"],
      [0.1, 0.005, "≈ 3 min"],
    ];
    for (const [p, pace, exp] of etas) expect(U.etaLabel(p, pace)).toBe(exp);
    expect([0, 7_400, 83_000, -5].map(U.stopwatch)).toEqual(["0:00", "0:07", "1:23", "0:00"]);
  });

  it("handles installMemo, readMemo, memoFate, downloadPace, glideStep, and announceDelay", () => {
    const install = { when: "now" as const, at: 1, by: "sur cet ordinateur" };
    const notes = [{ title: "Une carte", number: 12 }, { title: "Sans numéro" }];
    const memo = { version: "0.1.6", from: "0.1.5", notes };
    expect(U.installMemo(v6({ notes, install }))).toBeUndefined();
    expect(U.installMemo(v6({ notes, install, phase: "backup" }))).toEqual(memo);
    expect(U.readMemo(JSON.stringify(memo))).toEqual(memo);
    for (const raw of [null, "", "{", JSON.stringify({ version: "0.1.6" })])
      expect(U.readMemo(raw)).toBeUndefined();
    const rawNotes = JSON.stringify({ ...memo, notes: [null, { title: 3 }, { title: "Gardée" }] });
    expect(U.readMemo(rawNotes)?.notes).toEqual([{ title: "Gardée" }]);

    const before = v6({ install, phase: "installing" });
    const after = app({ state: "none" }, { version: "0.1.6" });
    const fates: [typeof memo | undefined, AppInfo | null, boolean, string][] = [
      [undefined, after, true, "none"],
      [memo, before, true, "keep"],
      [memo, null, false, "keep"],
      [memo, after, false, "keep"],
      [memo, after, true, "show"],
      [memo, v6(), true, "drop"],
    ];
    for (const [m, info, ok, exp] of fates) expect(U.memoFate(m, info, ok)).toBe(exp);

    const first = U.downloadPace({ at: 0, progress: 0, pace: 0 }, 0.1, 1000);
    expect(first).toEqual({ at: 1000, progress: 0.1, pace: 0.1 });
    const second = U.downloadPace(first, 0.5, 2000);
    expect(second.pace).toBeCloseTo(0.1 * 0.6 + 0.4 * 0.4);
    expect(U.downloadPace(second, 0.5, 2500)).toBe(second);
    const again = U.downloadPace(second, 0.02, 3000);
    expect(again).toEqual({ at: 3000, progress: 0.02, pace: 0 });
    expect(U.etaLabel(0.02, again.pace)).toBe("");
    const then = U.downloadPace(again, 0.12, 5000);
    expect(then.pace).toBeCloseTo(0.05);
    expect(U.etaLabel(0.12, then.pace)).toBe("≈ 18 s");

    expect([U.glideStep(1, 1), U.glideStep(0.4, 0.4), U.glideStep(0.3995, 0.4)]).toEqual([
      1, 0.4, 0.4,
    ]);
    expect(U.glideStep(0, 1)).toBeCloseTo(0.09);
    expect(U.glideStep(1, 0)).toBeCloseTo(0.91);
    let [shown, frames] = [0, 0];
    while (shown !== 0.42 && frames < 200) {
      shown = U.glideStep(shown, 0.42);
      expect(shown).toBeLessThanOrEqual(0.42);
      frames++;
    }
    expect(shown).toBe(0.42);
    expect(frames).toBeLessThan(80);

    const delays: [boolean, number, number][] = [
      [true, 0, 1400],
      [true, 900, 500],
      [true, 1300, 100],
      [false, 0, 500],
      [true, 1400, 500],
      [true, 60_000, 500],
    ];
    for (const [rise, elapsed, exp] of delays) expect(U.announceDelay(rise, elapsed)).toBe(exp);
  });
});
