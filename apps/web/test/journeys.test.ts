import type { ClientMessage, JourneyStage } from "@moonagentic/protocol";
import { expect, it } from "vitest";
import { conclusion, excerpt, type Trace } from "../src/journey/analysis.ts";
import { JourneyClient } from "../src/journey/client.ts";

function trace(...stages: JourneyStage[]): Trace {
  return {
    local: [{ stage: "submit", ms: 15 }],
    server: stages.map((stage, i) => ({ stage, ms: 10 * i, noticed: 20 + i * 10 })),
  };
}
it("does not mistake an earlier rendering for the current response, or transport for display", () => {
  const initial: JourneyStage[] = [
    "accepted",
    "saved",
    "shownUser",
    "prompt",
    "answer",
    "shownAnswer",
    "answer",
  ];
  expect(conclusion(trace(...initial, "done"))).toBe("pathNoDispatch");
  expect(conclusion(trace(...initial, "sentAnswer", "done"))).toBe("pathNoReceipt");
  expect(conclusion(trace(...initial, "sentAnswer", "receivedAnswer", "done"))).toBe(
    "pathNoDisplay",
  );
  expect(conclusion(trace(...initial, "sentAnswer", "receivedAnswer", "shownAnswer", "done"))).toBe(
    "pathComplete",
  );
  expect(conclusion(trace(...initial, "failed"))).toBe("pathAgentFailed");
  expect(conclusion(trace(...initial, "cut"))).toBe("pathTruncated");
});
it("distinguishes no measurement, not sent, rejected and queued", () => {
  expect(conclusion(trace())).toBe("pathNoServer");
  expect(conclusion({ local: [{ stage: "notSent", ms: 0 }], server: [] })).toBe("pathNoSocket");
  expect(conclusion(trace("accepted", "rejected"))).toBe("pathWasRefused");
  expect(conclusion(trace("accepted", "queued"))).toBe("pathInQueue");
});
it("constructs an export from a closed list of labels and numeric intervals", () => {
  const input = {
    device: "secret1",
    nonce: "secret2",
    local: [
      { stage: "input", ms: 0, body: "secret3" },
      { stage: "constructor", ms: 4 },
      { stage: "input", ms: -1 },
    ],
    server: [
      { stage: "shownUser", ms: 50, noticed: 55, renderMs: 10, args: ["secret4"] },
      { stage: "__proto__", ms: 90, noticed: 111 },
      { stage: "saved", ms: 50, noticed: Infinity },
      { stage: "secret5", ms: 10, noticed: 15 },
      { stage: "waiting", ms: 60, noticed: 70, renderMs: "secret6" },
    ],
  };
  const exported = excerpt(input as unknown as Trace);
  expect(exported).not.toMatch(/secret|nonce|body|args|__proto__|constructor/);
  expect(JSON.parse(exported)).toMatchObject({
    version: 1,
    local: [{ stage: "input", ms: 0 }],
    server: [
      { stage: "shownUser", ms: 50, noticed: 55, renderMs: 10 },
      { stage: "waiting", ms: 60, noticed: 70 },
    ],
  });
});
it("never observes normal sends, consumes one opt-in only, and keeps no raw identifier in the view", () => {
  const sent: Extract<ClientMessage, { type: "journey" }>[] = [];
  const client = new JourneyClient((f) => {
    sent.push(f);
    return true;
  });
  client.typing("private");
  expect(client.submit("private")).toBeUndefined();
  expect(sent).toHaveLength(0);
  client.enable("DEADBEEF1234");
  try {
    const { nonce } = sent[0]!;
    client.receive({ type: "journey", nonce: "wrong", update: { kind: "track", events: [] } });
    expect(client.get().mode).toBe("pending");
    client.receive({ type: "journey", nonce, update: { kind: "track", events: [] } });
    client.typing("private");
    const id = client.submit("private")!;
    expect(id).toHaveLength(32);
    client.socket(id);
    client.disconnect();
    client.resume();
    expect(sent.at(-1)?.operation.kind).toBe("resume");
    client.socket(id, true);
    client.acknowledged(id, true);
    expect(client.submit("private")).toBeUndefined();
    for (const key of [nonce, id, "DEADBEEF1234", "private"])
      expect(JSON.stringify(client.get())).not.toContain(key);
    expect(client.get().local.map((e) => e.stage)).toEqual([
      "input",
      "submit",
      "socket",
      "disconnected",
      "reconnected",
      "replayed",
      "confirmed",
    ]);
  } finally {
    client.clear();
  }
  expect(client.get()).toEqual({ mode: "off", local: [], server: [] });
});
