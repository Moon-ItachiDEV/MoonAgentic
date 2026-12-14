import { it, expect, vi } from "vitest";
import { ClientMessage } from "../../../packages/protocol/src/schemas.ts";
import type { JourneyUpdate, ServerMessage } from "@moonagentic/protocol";
import { sentItemId, type Client } from "../src/hub/helpers.ts";
import { Journeys } from "../src/hub/journeys.ts";

function screen(deviceId?: string) {
  const updates: JourneyUpdate[] = [];
  const client: Client = {
    deviceId,
    openThreadIds: new Set(["thread"]),
    send(message) {
      if (message.type === "journey") updates.push(message.update);
    },
  };
  const stages = () => {
    const entry = updates.findLast((u) => u.kind === "track");
    return entry?.events.map((e) => e.stage) ?? [];
  };
  return { client, updates, stages };
}
const targetKey = "a".repeat(32);
const sourceKey = "b".repeat(32);
const action = "send-1";
const op = (
  nonce: string,
  operation: Extract<ClientMessage, { type: "journey" }>["operation"],
) => ({ type: "journey" as const, nonce, operation });
function paired() {
  const monitor = new Journeys();
  const receiver = screen("paired-device"),
    sender = screen();
  monitor.control(receiver.client, op(targetKey, { kind: "listen" }));
  const first = receiver.updates.at(-1);
  if (first?.kind !== "listen") throw new Error();
  const code = first.code;
  monitor.control(sender.client, op(sourceKey, { kind: "pair", action, code }));
  const itemId = sentItemId(sender.client, action);
  const packet: ServerMessage = {
    type: "item",
    threadId: "thread",
    item: { kind: "user", id: itemId, text: "TEXT MUST STAY PRIVATE", at: 1 },
    seq: 2,
    rev: 1,
  };
  return { monitor, receiver, sender, code, itemId, packet };
}

it("binds two consenting sockets and the exact message, never another thread or another device", () => {
  const { monitor, receiver, sender, code, itemId, packet } = paired();
  const other = screen("other");
  monitor.control(other.client, op("c".repeat(32), { kind: "pair", action, code }));
  expect(other.updates.at(-1)).toMatchObject({ kind: "end", reason: "invalid" });
  monitor.control(other.client, op(targetKey, { kind: "resume" }));
  expect(other.updates.at(-1)).toMatchObject({ kind: "end", reason: "unavailable" });
  monitor.begin(other.client, "thread", action);
  monitor.begin(sender.client, "thread", "wrong");
  expect(sender.stages()).toEqual([]);
  monitor.begin(sender.client, "thread", action);
  monitor.item("other", itemId, "user");
  monitor.item("thread", "another", "user");
  monitor.item("thread", "ignored", "agent");
  expect(sender.stages()).toEqual(["accepted"]);
  monitor.item("thread", itemId, "user");
  monitor.forwarding(other.client, packet);
  monitor.control(
    receiver.client,
    op(targetKey, { kind: "received", target: "user", generation: 1 }),
  );
  expect(sender.stages()).toEqual(["accepted", "saved"]);
  monitor.forwarding(receiver.client, packet);
  expect(receiver.updates.at(-1)).toEqual({
    kind: "expect",
    itemId,
    target: "user",
    generation: 1,
  });
  monitor.control(receiver.client, op(targetKey, { kind: "shown", target: "user", generation: 1 }));
  expect(sender.stages().at(-1)).toBe("sentUser");
  for (let i = 0; i < 2; i++) {
    monitor.control(
      receiver.client,
      op(targetKey, { kind: "received", target: "user", generation: 1 }),
    );
    monitor.control(
      receiver.client,
      op(targetKey, { kind: "shown", target: "user", generation: 1, renderMs: 30 }),
    );
  }
  expect(sender.stages()).toEqual(["accepted", "saved", "sentUser", "receivedUser", "shownUser"]);
  expect(JSON.stringify([...sender.updates, ...other.updates])).not.toMatch(
    /PRIVATE|user:sent|paired-device|send-1/,
  );
  monitor.close();
});
it("tracks queue, prompt, decision, resumption and delegation only during the selected turn", () => {
  const { monitor, sender, itemId } = paired();
  monitor.begin(sender.client, "thread", action);
  monitor.complete(sender.client, "thread", action, false);
  monitor.item("thread", itemId, "user");
  monitor.prompt("thread", "other");
  monitor.prompt("thread", itemId);
  monitor.status({ id: "thread", status: "waiting" });
  monitor.status({ id: "thread", status: "waiting" });
  monitor.status({ id: "thread", status: "running", helper: "private-helper" });
  monitor.item("thread", "abc", "agent");
  monitor.settled("thread", false, false);
  monitor.item("thread", "next", "agent");
  monitor.status({ id: "thread", status: "waiting" });
  monitor.settled("thread", true, false);
  expect(sender.stages()).toEqual([
    "accepted",
    "queued",
    "saved",
    "prompt",
    "waiting",
    "resumed",
    "delegate",
    "answer",
    "done",
  ]);
  monitor.removeHidden((id) => id === "thread");
  expect(sender.updates.at(-1)).toEqual({ kind: "end", reason: "unavailable" });
  monitor.control(sender.client, op(sourceKey, { kind: "resume" }));
  expect(sender.updates.at(-1)).toEqual({ kind: "end", reason: "unavailable" });
});
it("bounds the event stream and expires both sides independently of new activity", () => {
  vi.useFakeTimers();
  try {
    const { monitor, receiver, sender } = paired();
    monitor.begin(sender.client, "thread", action);
    for (let n = 0; n < 100; n++) monitor.begin(sender.client, "thread", action);
    expect(sender.stages()).toHaveLength(64);
    expect(sender.stages().at(-1)).toBe("cut");
    vi.advanceTimersByTime(600000);
    for (const s of [receiver, sender])
      expect(s.updates.at(-1)).toEqual({ kind: "end", reason: "expired" });
  } finally {
    vi.useRealTimers();
  }
});
it("rejects content and malformed timings in diagnostic frames", () => {
  const ack = op(targetKey, { kind: "shown", target: "answer", generation: 1, renderMs: 30 });
  expect(ClientMessage.safeParse(ack).success).toBe(true);
  for (const value of [null, -1, 600001, 0.5, "30"]) {
    expect(
      ClientMessage.safeParse({ ...ack, operation: { ...ack.operation, renderMs: value } }).success,
    ).toBe(false);
  }
  expect(ClientMessage.safeParse({ ...ack, body: "not telemetry" }).success).toBe(false);
  expect(
    ClientMessage.safeParse({ ...ack, operation: { ...ack.operation, args: ["unexpected"] } })
      .success,
  ).toBe(false);
});

it("ignores stale confirmations when the next block supersedes an interim result", () => {
  const { monitor, sender, receiver, itemId } = paired();
  monitor.begin(sender.client, "thread", action);
  monitor.item("thread", itemId, "user");
  for (const [index, id] of ["interim", "last"].entries()) {
    monitor.item("thread", id, "agent");
    monitor.forwarding(receiver.client, {
      type: "item",
      threadId: "thread",
      seq: 3 + index,
      rev: 2 + index,
      item: { kind: "agent", text: "private", at: 2, id },
    });
    expect(receiver.updates.at(-1)).toMatchObject({
      kind: "expect",
      target: "answer",
      generation: index + 1,
    });
  }
  for (const generation of [1, 2]) {
    monitor.control(
      receiver.client,
      op(targetKey, { kind: "received", target: "answer", generation }),
    );
    monitor.control(
      receiver.client,
      op(targetKey, { kind: "shown", target: "answer", generation }),
    );
    expect(sender.stages().at(-1)).toBe(generation === 1 ? "sentAnswer" : "shownAnswer");
  }
  monitor.status({ id: "thread", status: "running", helper: "child" });
  monitor.settled("thread", false, false);
  monitor.helperEnded("thread", "other", true);
  expect(sender.stages().at(-1)).toBe("done");
  monitor.helperEnded("thread", "child", true);
  expect(sender.stages().at(-1)).toBe("delegatedDone");
  monitor.close();
});
