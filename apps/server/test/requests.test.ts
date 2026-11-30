import type { ServerMessage } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { KEEP_MS, RequestMemory } from "../src/requests.ts";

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
    expect(memory.take("phone", "r1", asker())).toBe(true);
    const again = asker();
    expect(memory.take("phone", "r3", again)).toBe(false);
    expect(again.got).toEqual([created("r3")]);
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
});
