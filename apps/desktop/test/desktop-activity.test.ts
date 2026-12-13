import type { PlannerTask, Thread } from "../../../packages/protocol/src/index.ts";
import { it, expect, vi } from "vitest";
import { DesktopActivity, type TrayData } from "../../server/src/desktop-activity.ts";
import { trayRows, activityOf } from "../src/tray-state.ts";
import { parseServerIpcMessage } from "../src/ipc-guards.ts";
import { shouldStayAwake, SleepLease, sleepReason } from "../src/keep-awake.ts";

const t = (id: string, status: Thread["status"], projectId = "p") =>
  ({ id, projectId, status, updatedAt: 10, title: "Nom privé" }) as Thread;
it("tracks twenty renderer-free transitions with the closest deadline, excluding locked projects", async () => {
  const received: TrayData[] = [];
  const tasks = [
    { id: "a", projectId: "closed", state: "next", at: 500 },
    { id: "b", projectId: "p", state: "next", at: 700 },
    { id: "c", projectId: "p", state: "done", at: 300 },
  ] as PlannerTask[];
  const channel = new DesktopActivity(
    (p) => p === "closed",
    () => [
      { threadId: "first", itemId: "id1", at: 55 },
      { threadId: "first", itemId: "id2", at: 66 },
    ],
    (m) => received.push(m),
  );
  channel.reset([t("hidden", "running", "closed")], tasks);
  await Promise.resolve();
  expect(received[0]).toEqual({
    moon: "activity",
    working: 0,
    active: true,
    pending: 0,
    next: 700,
  });
  for (let i = 0; i < 20; i++) {
    const wait = i % 2 === 0;
    channel.update({ type: "thread", thread: t("first", wait ? "waiting" : "running") });
    channel.update({ type: "thread", thread: t("second", wait ? "running" : "waiting") });
    await Promise.resolve();
    const status = received.at(-1)!;
    expect(status).toMatchObject({
      pending: wait ? 2 : 1,
      working: 1,
      next: 700,
      decision: wait ? "first" : "second",
      work: wait ? "second" : "first",
    });
    expect(parseServerIpcMessage(status)).toEqual(status);
    expect(trayRows(status, false)[0]?.target).toBe(status.decision);
    expect(JSON.stringify(status)).not.toMatch(/Nom privé|closed|hidden/);
    expect(trayRows(status, true)).toEqual([{ label: "Session verrouillée", target: undefined }]);
  }
  expect(received).toHaveLength(21);
  channel.close();
  channel.update({ type: "thread", thread: t("after", "running") });
  await Promise.resolve();
  expect(received).toHaveLength(21);
  expect(activityOf({ working: NaN, active: true, pending: 8 })).toBeUndefined();
  expect(
    activityOf({ working: 0, active: true, pending: 1, decision: "/foo?x=3" })?.decision,
  ).toBeUndefined();
});
it.each(["win32", "darwin", "linux"] as const)(
  "releases the last active lease after overlap, power change, stop and restart on %s",
  (platform) => {
    const driver = { start: vi.fn(() => 42), stop: vi.fn() };
    const lease = new SleepLease();
    const update = (jobs: number, battery = false) =>
      lease.update(shouldStayAwake(true, "work-ac", jobs > 0, battery), driver, platform);
    update(0);
    update(1);
    update(2);
    update(1);
    expect(driver.start).toHaveBeenCalledTimes(1);
    expect(driver.stop).not.toHaveBeenCalled();
    update(0);
    expect(driver.stop).toHaveBeenCalledWith(42);
    update(1);
    update(1, true);
    update(1, true);
    update(1, false);
    expect(driver.start).toHaveBeenCalledTimes(3);
    expect(driver.stop).toHaveBeenCalledTimes(2);
    lease.update(false, driver, platform);
    update(0);
    update(1);
    update(0);
    expect(driver.start).toHaveBeenCalledTimes(4);
    expect(driver.stop).toHaveBeenCalledTimes(4);
    expect(shouldStayAwake(true, "ac", false, undefined)).toBe(false);
    expect(shouldStayAwake(true, "work", true, true)).toBe(true);
    expect(shouldStayAwake(true, undefined, false, true)).toBe(true);
    expect(shouldStayAwake(false, "always", true, false)).toBe(false);
  },
);
it("explains every policy and honours the manual override even while plugged in", () => {
  for (const policy of ["always", "work", "ac", "work-ac"] as const)
    for (const enabled of [true, false])
      for (const active of [true, false])
        for (const battery of [true, false, undefined]) {
          expect(
            sleepReason(enabled, policy, active, battery).startsWith("Anti-veille active"),
          ).toBe(shouldStayAwake(enabled, policy, active, battery));
          if (!enabled) expect(sleepReason(enabled, policy, active, battery)).toMatch(/manuel/);
        }
});
