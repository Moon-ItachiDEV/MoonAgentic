import type { ServerMessage } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { ANSWER_GONE, KEEP_MS, RequestMemory } from "../src/requests.ts";

const created = (requestId: string, id = "t-1"): ServerMessage => ({
  type: "created",
  requestId,
  id,
});

function asker() {
  const got: ServerMessage[] = [];
  return { got, send: (message: ServerMessage) => void got.push(message) };
}

describe("the requests a device made", () => {
  it("does each once per device, and answers it again as it was", () => {
    const memory = new RequestMemory();
    const a = asker();
    expect(memory.take("phone", "r1", a)).toBe(true);
    memory.answered("phone", created("r1"));
    memory.done("phone", "r1");
    const b = asker();
    expect(memory.take("phone", "r1", b)).toBe(false);
    expect(b.got).toEqual([created("r1")]);
    // Another device's request of the same id is its own.
    expect(memory.take("owner", "r1", b)).toBe(true);
    // A message for no request at work is not kept.
    memory.answered("phone", created("r9"));
    expect(memory.take("phone", "r9", b)).toBe(true);
  });

  it("forgets an answer past the longest wait of a page", () => {
    let now = 0;
    const memory = new RequestMemory(KEEP_MS, 1024 * 1024, () => now);
    memory.take("phone", "r1", asker());
    memory.done("phone", "r1");
    now = KEEP_MS;
    expect(memory.take("phone", "r1", asker())).toBe(false);
    now = KEEP_MS + 1;
    expect(memory.take("phone", "r1", asker())).toBe(true);
  });

  it("keeps a device's answers within their weight, the oldest going first", () => {
    const size = JSON.stringify(created("r1")).length;
    const memory = new RequestMemory(KEEP_MS, 2 * size + 1);
    for (const id of ["r1", "r2", "r3"]) {
      memory.take("phone", id, asker());
      memory.answered("phone", created(id));
      memory.done("phone", id);
    }
    // Its answer is gone, not that it was done: asked again, it is not done twice.
    const first = asker();
    expect(memory.take("phone", "r1", first)).toBe(false);
    expect(first.got).toEqual([{ type: "error", requestId: "r1", message: ANSWER_GONE }]);
    const again = asker();
    expect(memory.take("phone", "r3", again)).toBe(false);
    expect(again.got).toEqual([created("r3")]);
  });

  // Review of PR #281: a read too heavy to keep still counted, and pushed out the conversation
  // made just before, which a page asking again then made a second time.
  it("never does a request twice because a read weighed too much", () => {
    const memory = new RequestMemory();
    memory.take("phone", "r1", asker());
    memory.answered("phone", created("r1"));
    memory.done("phone", "r1");
    memory.take("phone", "lecture", asker());
    memory.answered("phone", {
      type: "error",
      requestId: "lecture",
      message: "x".repeat(5 * 1024 * 1024),
    });
    memory.done("phone", "lecture");
    const again = asker();
    expect(memory.take("phone", "r1", again)).toBe(false);
    expect(again.got).toEqual([created("r1")]);
  });

  it("does again a read whose answer weighs too much to keep, still passing it on", () => {
    const memory = new RequestMemory(KEEP_MS, 10);
    memory.take("phone", "big", asker());
    const waiting = asker();
    expect(memory.take("phone", "big", waiting)).toBe(false);
    memory.answered("phone", created("big"));
    expect(waiting.got).toEqual([created("big")]);
    memory.done("phone", "big");
    expect(memory.take("phone", "big", asker())).toBe(true);
  });

  it("never replays a cached answer whose project has been locked since", () => {
    const locked = new Set<string>();
    const memory = new RequestMemory(KEEP_MS, 1024 * 1024, Date.now, (id) => locked.has(id));
    memory.take("phone", "r-secret", asker(), ["p-secret"]);
    memory.answered("phone", { type: "files", requestId: "r-secret", files: ["secret.txt"] });
    memory.done("phone", "r-secret");

    locked.add("p-secret");
    const replay = asker();
    expect(memory.take("phone", "r-secret", replay, ["p-open"])).toBe(true);
    expect(replay.got).toEqual([]);
  });

  it("forgets kept requests for devices matched by forgetWhere", () => {
    const memory = new RequestMemory();
    memory.take("phone-1", "r1", asker());
    memory.answered("phone-1", created("r1"));
    memory.done("phone-1", "r1");
    memory.take("phone-2", "r1", asker());
    memory.answered("phone-2", created("r1", "t-2"));
    memory.done("phone-2", "r1");

    memory.forgetWhere((device) => device === "phone-1");
    expect(memory.take("phone-1", "r1", asker())).toBe(true);
    const kept = asker();
    expect(memory.take("phone-2", "r1", kept)).toBe(false);
    expect(kept.got).toEqual([created("r1", "t-2")]);
  });
});
