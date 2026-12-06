import { describe, expect, it } from "vitest";
import { readNotice, readNotificationPrefs } from "../src/notices.ts";

describe("desktop notices and prefs", () => {
  it("validates, truncates, and rejects notices and notification prefs", () => {
    const notice = { title: "Un fil t'attend", body: "Choisis", tag: "t1:wait", threadId: "t1" };
    expect(readNotice(notice)).toEqual(notice);
    expect(readNotice({ ...notice, threadId: "" })).toEqual({ ...notice, threadId: "" });
    const n = (over = {}) => readNotice({ title: "a", body: "", tag: "a", threadId: "", ...over });
    for (const v of [readNotice(null), readNotice("x"), n({ title: "" }), n({ body: 3 })])
      expect(v).toBeUndefined();
    expect(n({ title: "a".repeat(500) })?.title).toHaveLength(200);

    const ok = readNotificationPrefs({ enabled: true, mutedProjects: ["p1", "p1", "", 42] });
    expect(ok).toEqual({ enabled: true, mutedProjects: ["p1"] });
    const p1 = { enabled: "yes", mutedProjects: [] };
    const p2 = { enabled: false, mutedProjects: "p1" };
    for (const v of [null, p1, p2]) expect(readNotificationPrefs(v)).toBeUndefined();
  });
});
