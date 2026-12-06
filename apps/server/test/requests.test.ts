import type { ServerMessage } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { ANSWER_GONE, KEEP_MS, RequestMemory } from "../src/requests.ts";

const created = (requestId: string, id = "t-1"): ServerMessage => ({
  type: "created",
  requestId,
  id,
});
const asker = () => {
  const got: ServerMessage[] = [];
  return { got, send: (message: ServerMessage) => void got.push(message) };
};

describe("RequestMemory", () => {
  it("deduplicates per device, replays answers, expires after KEEP_MS, and forgets revoked devices", () => {
    let now = 0;
    const memory = new RequestMemory(KEEP_MS, 1024 * 1024, () => now);
    expect(memory.take("phone", "r1", asker())).toBe(true);
    memory.answered("phone", created("r1"));
    memory.done("phone", "r1");
    const replay = asker();
    expect(memory.take("phone", "r1", replay)).toBe(false);
    expect(replay.got).toEqual([created("r1")]);
    expect(memory.take("owner", "r1", replay)).toBe(true);
    memory.answered("owner", created("r1", "t-2"));
    memory.done("owner", "r1");
    memory.answered("phone", created("r9"));
    expect(memory.take("phone", "r9", replay)).toBe(true);

    now = KEEP_MS;
    expect(memory.take("phone", "r1", asker())).toBe(false);
    now = KEEP_MS + 1;
    expect(memory.take("phone", "r1", asker())).toBe(true);

    memory.take("phone-1", "k", asker());
    memory.answered("phone-1", created("k"));
    memory.done("phone-1", "k");
    memory.take("phone-2", "k", asker());
    memory.answered("phone-2", created("k", "t-2"));
    memory.done("phone-2", "k");
    memory.forgetWhere((device) => device === "phone-1");
    expect(memory.take("phone-1", "k", asker())).toBe(true);
    const kept = asker();
    expect(memory.take("phone-2", "k", kept)).toBe(false);
    expect(kept.got).toEqual([created("k", "t-2")]);
  });

  it("evicts oldest answers by weight, ignores oversized reads, streams in-flight joins, and drops locked projects", () => {
    const size = JSON.stringify(created("r1")).length;
    const bounded = new RequestMemory(KEEP_MS, 2 * size + 1);
    for (const id of ["r1", "r2", "r3"]) {
      bounded.take("phone", id, asker());
      bounded.answered("phone", created(id));
      bounded.done("phone", id);
    }
    const evicted = asker();
    expect(bounded.take("phone", "r1", evicted)).toBe(false);
    expect(evicted.got).toEqual([{ type: "error", requestId: "r1", message: ANSWER_GONE }]);
    const newest = asker();
    expect(bounded.take("phone", "r3", newest)).toBe(false);
    expect(newest.got).toEqual([created("r3")]);

    // An oversized answer never evicts prior cached write results.
    const bigRead = new RequestMemory();
    bigRead.take("phone", "r1", asker());
    bigRead.answered("phone", created("r1"));
    bigRead.done("phone", "r1");
    bigRead.take("phone", "lecture", asker());
    bigRead.answered("phone", {
      type: "error",
      requestId: "lecture",
      message: "x".repeat(5 * 1024 * 1024),
    });
    bigRead.done("phone", "lecture");
    const stillThere = asker();
    expect(bigRead.take("phone", "r1", stillThere)).toBe(false);
    expect(stillThere.got).toEqual([created("r1")]);

    // Uncacheable oversized answer still forwards to concurrent waiters, then allows retry.
    const tiny = new RequestMemory(KEEP_MS, 10);
    tiny.take("phone", "big", asker());
    const waiting = asker();
    expect(tiny.take("phone", "big", waiting)).toBe(false);
    tiny.answered("phone", created("big"));
    expect(waiting.got).toEqual([created("big")]);
    tiny.done("phone", "big");
    expect(tiny.take("phone", "big", asker())).toBe(true);

    // Locked project invalidates cached replay.
    const locked = new Set<string>();
    const guarded = new RequestMemory(KEEP_MS, 1024 * 1024, Date.now, (id) => locked.has(id));
    guarded.take("phone", "r-secret", asker(), ["p-secret"]);
    guarded.answered("phone", { type: "files", requestId: "r-secret", files: ["secret.txt"] });
    guarded.done("phone", "r-secret");
    locked.add("p-secret");
    const replay = asker();
    expect(guarded.take("phone", "r-secret", replay, ["p-open"])).toBe(true);
    expect(replay.got).toEqual([]);
  });
});
