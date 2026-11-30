// An ACP agent for the tests that ends each turn on a tool call, without a word after it, as
// real agents sometimes do (a commit, a note to themselves). Not a test file.
import { randomUUID } from "node:crypto";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";

const app = acp
  .agent({ name: "silent" })
  .onRequest("initialize", async () => ({
    protocolVersion: acp.PROTOCOL_VERSION,
    agentCapabilities: {
      loadSession: false,
      mcpCapabilities: { http: false, sse: false },
      promptCapabilities: { embeddedContext: true, image: false },
    },
    agentInfo: { name: "silent", version: "0.0.1" },
  }))
  .onRequest("session/new", () => ({ sessionId: randomUUID() }))
  .onRequest("session/prompt", async ({ params, client }) => {
    await client.notify("session/update", {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: "tool_call",
        toolCallId: `read-${randomUUID()}`,
        title: "Lire README.md",
        kind: "read",
        status: "completed",
      },
    });
    return { stopReason: "end_turn" };
  });

const connection = app.connect(
  acp.ndJsonStream(
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
  ),
);
await connection.closed;
process.exit(0);
