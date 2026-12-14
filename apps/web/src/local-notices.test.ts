import { it, expect } from "vitest";
import { localNotices } from "./local-notices.ts";
import { DEFAULT_NOTIFICATION_SETTINGS, noticesFor } from "@moonagentic/protocol";
import { makeThread, makeProject, makeBot } from "./test-helpers.ts";

const night = Date.UTC(2026, 1, 1, 23, 0);
const day = Date.UTC(2026, 1, 2, 7, 0);
const muted = () => false;
const state = {
  ready: true,
  status: "open" as const,
  pairedDevice: true,
  threads: [makeThread({ status: "waiting", title: "Dossier privé" })],
  projects: [makeProject()],
  bots: [],
  notifications: {
    ...DEFAULT_NOTIFICATION_SETTINGS,
    quiet: { on: true, from: "22:00", to: "08:00" },
    timeZone: "Europe/Paris",
  },
};
const alert = noticesFor([makeThread()], state.threads)[0]!;
it("keeps a single pointer overnight only on a paired phone, rechecks label and current state at dawn", () => {
  const queue = localNotices();
  expect(queue.check(alert, { ...state, pairedDevice: false }, muted, night)).toEqual(alert);
  for (let i = 0; i < 30; i++) expect(queue.check(alert, state, muted, night)).toBeUndefined();
  expect(queue.pending(state, night)).toEqual([]);
  expect(queue.pending({ ...state, status: "closed" }, day)).toEqual([]);
  const list = queue.pending(state, day);
  expect(list).toHaveLength(1);
  expect(JSON.stringify(list)).not.toContain("Dossier privé");
  expect(queue.pending(state, day)).toEqual([]);
  const next = queue.check(
    list[0]!,
    { ...state, threads: [makeThread({ status: "waiting", title: "Actuel" })] },
    muted,
    day,
  );
  expect(next).toMatchObject({ body: "Actuel", tag: alert.tag });
  expect(queue.check(alert, { ...state, threads: [makeThread()] }, muted, day)).toBeUndefined();
});
it("rechecks project, channel, session and bot preferences after a delayed response", () => {
  const queue = localNotices();
  for (const patch of [
    { threads: [] },
    { projects: [] },
    { projects: [makeProject({ locked: true })] },
    { projects: [makeProject({ archived: true })] },
    { threads: [makeThread({ status: "waiting", archived: true })] },
    { ready: false },
    {
      notifications: {
        ...state.notifications,
        channels: { ...state.notifications.channels, waiting: "app" as const },
      },
    },
  ]) {
    expect(queue.check(alert, { ...state, ...patch }, muted, day)).toBeUndefined();
  }
  expect(queue.check(alert, state, () => true, day)).toBeUndefined();
  const thread = makeThread({ status: "waiting", bot: "b" });
  const bot = makeBot({ id: "b", notify: true });
  const notice = noticesFor([makeThread({ bot: "b" })], [thread], [bot])[0]!;
  expect(
    queue.check(
      notice,
      { ...state, threads: [thread], bots: [{ ...bot, notify: false }] },
      muted,
      day,
    ),
  ).toBeUndefined();
  expect(
    queue.check(notice, { ...state, threads: [thread], bots: [bot] }, () => true, day),
  ).toEqual(notice);
  queue.check(alert, state, muted, night);
  queue.forget(alert.tag);
  expect(queue.waiting()).toBe(false);
  queue.check(alert, state, muted, night);
  queue.clear();
  expect(queue.pending(state, day)).toHaveLength(0);
});

it("keeps a single interrupted pointer across disconnection, checks the new title and suppresses resolved alerts", () => {
  const queue = localNotices();
  const computer = { ...state, pairedDevice: false };
  for (let i = 0; i < 5; i++) queue.interrupted(alert);
  expect(queue.pending({ ...computer, status: "closed" }, day)).toEqual([]);
  const list = queue.pending(computer, night);
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({ tag: alert.tag, body: "", title: "" });
  expect(
    queue.check(
      list[0]!,
      { ...computer, threads: [makeThread({ status: "waiting", title: "Nouveau" })] },
      muted,
      night,
    )?.body,
  ).toBe("Nouveau");
  expect(
    queue.check(list[0]!, { ...computer, threads: [makeThread({ status: "idle" })] }, muted, night),
  ).toBeUndefined();
  expect(
    queue.check(list[0]!, { ...computer, projects: [makeProject({ locked: true })] }, muted, night),
  ).toBeUndefined();
  expect(queue.check(list[0]!, computer, () => true, night)).toBeUndefined();
  queue.interrupted(alert);
  expect(queue.pending(state, night)).toEqual([]);
  queue.clear();
  expect(queue.pending(state, day)).toEqual([]);
  queue.interrupted({ ...alert, threadId: "", kind: "update" });
  expect(queue.waiting()).toBe(false);
});
