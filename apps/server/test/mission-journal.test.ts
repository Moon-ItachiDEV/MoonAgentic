import type { Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { Store } from "../src/store.ts";
import { missionJournal } from "../src/hub/mission-journal.ts";

const mission = (id: string): Thread => ({
  id,
  title: "Le même titre",
  agentId: "demo",
  projectId: "p",
  openedBy: "owner",
  status: "idle",
  permissionMode: "supervised",
  createdAt: 0,
  updatedAt: 10,
});
function setup() {
  const s = new Store(":memory:");
  s.addProject({ id: "p", name: "Projet", path: ".", createdAt: 1 });
  s.addThread({ ...mission("owner"), openedBy: undefined, kind: "coordinator" });
  s.addThread(mission("t"));
  return s;
}
describe("the delegation journal", () => {
  it.each(Array.from({ length: 15 }, (_, i) => i))(
    "links only exact receipts after retries and simultaneous events %i",
    (i) => {
      const s = setup();
      try {
        for (let j = 0; j < 3; j++) {
          const id = "user:" + i + ":" + j;
          s.putItem("t", {
            id,
            kind: "user",
            at: 100,
            text: "identical secret prompt",
            from: "coordinator",
          });
          s.beginAttempt(mission("t"), id, "Nom " + j);
          s.putItem("t", {
            kind: "permission",
            id: "choice" + j,
            title: "Lecture",
            options: [],
            at: 102,
            outcome: "yes",
          });
          if (j === 1) s.putItem("t", { kind: "cancelled", id: "stop", at: 103 });
          s.endAttempt(
            {
              ...mission("t"),
              status: j ? "idle" : "error",
              error: j ? undefined : "Échec attendu",
            },
            id,
            j === 1,
          );
        }
        for (const n of [2, 0, 9]) {
          const key = "user:" + i + ":" + n;
          s.putItem("owner", {
            id: n === 9 ? "no-key" : "result:t:" + key,
            kind: "result",
            threadId: "t",
            title: "Le même titre",
            summary: "n" + n,
            files: [],
            at: 103,
            failed: n === 0,
            ...(n !== 9 && i % 2 === 0 ? { attemptId: key } : {}),
          });
        }
        s.putItem("owner", {
          id: "result:t:user:" + i + ":1",
          attemptId: "user:" + i + ":0",
          kind: "result",
          threadId: "t",
          title: "Le même titre",
          summary: "contradiction",
          files: [],
          at: 103,
        });
        const journal = missionJournal(s, "t");
        expect(
          journal.attempts.map((t) => [t.agent, t.state, t.reports.map((r) => r.summary)]),
        ).toEqual([
          ["Nom 2", "idle", ["n2"]],
          ["Nom 1", "cancelled", []],
          ["Nom 0", "failed", ["n0"]],
        ]);
        expect(journal.attempts.at(-1)?.error).toBe("Échec attendu");
        expect(journal.unlinked.map((r) => r.summary)).toEqual(["contradiction", "n9"]);
        expect(JSON.stringify(journal)).not.toContain("secret prompt");
        s.removeItemsFrom("t", "user:" + i + ":2");
        expect(missionJournal(s, "t").unlinked.some((r) => r.summary === "n2")).toBe(true);
        expect(s.db.prepare("select * from mission_attempts").all()).toHaveLength(2);
      } finally {
        s.close();
      }
    },
  );
  it("paginates without duplicating equal timestamps, labels old incomplete attempts and never crosses projects", () => {
    const s = setup();
    try {
      s.addProject({ id: "q", name: "Other", path: "other", createdAt: 1 });
      s.addThread({ ...mission("other"), projectId: "q" });
      s.addThread({ ...mission("u"), openedBy: "other" });
      s.putItem("other", {
        kind: "result",
        id: "missing",
        title: "!",
        files: [],
        threadId: "u",
        summary: "private",
        at: 2,
      });
      for (let n = 0; n < 83; n++)
        s.putItem("u", { id: "user:" + n, kind: "user", at: 1, text: "text" });
      const first = missionJournal(s, "u"),
        next = missionJournal(s, "u", first.before),
        last = missionJournal(s, "u", next.before);
      expect(new Set([first, next, last].flatMap((j) => j.attempts.map((a) => a.id))).size).toBe(
        83,
      );
      expect(last.before).toBeUndefined();
      expect(last.attempts[0]?.state).toBe("unknown");
      expect(first.unlinked).toHaveLength(0);
    } finally {
      s.close();
    }
  });
});
