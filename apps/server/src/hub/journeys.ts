import { randomBytes } from "node:crypto";
import type {
  ClientMessage,
  JourneyEvent,
  JourneyStage,
  JourneyUpdate,
  ServerMessage,
  Thread,
} from "@moonagentic/protocol";
import { sentItemId, type Client } from "./helpers.ts";

type Control = Extract<ClientMessage, { type: "journey" }>;
type Peer = { client?: Client; deviceId?: string; nonce: string };
type Receipt = {
  itemId: string;
  generation: number;
  offered?: boolean;
  received?: boolean;
  shown?: boolean;
};
interface Session {
  listener: Peer;
  code: string;
  expiry: ReturnType<typeof setTimeout>;
  source?: Peer;
  action?: string;
  threadId?: string;
  itemId?: string;
  start?: number;
  events: JourneyEvent[];
  user?: Receipt;
  answer?: Receipt;
  done?: boolean;
  waiting?: boolean;
  helper?: string;
  closed?: boolean;
}
const duration = 10 * 60_000;
const capacity = 16;
function notify(peer: Peer, update: JourneyUpdate, threadId?: string) {
  // Diagnostic delivery must never affect the original user action.
  try {
    peer.client?.send({
      type: "journey",
      nonce: peer.nonce,
      update,
      ...(threadId ? { threadId } : {}),
    });
  } catch {
    /* The session can resume on the next socket. */
  }
}
function track(session: Session) {
  if (session.source)
    notify(session.source, { kind: "track", events: session.events.slice() }, session.threadId);
}
function record(s: Session, stage: JourneyStage, renderMs?: number) {
  if (s.start === undefined || s.events.length >= 64) return;
  s.events.push({
    stage: s.events.length === 63 ? "cut" : stage,
    ms: Math.max(0, Math.round(performance.now() - s.start)),
    ...(renderMs !== undefined ? { renderMs } : {}),
  });
  track(s);
}
function ended(s: Session, stage: "failed" | "cancelled" | "done" | "rejected") {
  s.done = true;
  record(s, stage);
}

/** The observer keeps only transient references to the two authorized sockets,
 * opaque correlation keys, stage names and timings. There is no message log. */
export class Journeys {
  private readonly sessions = new Set<Session>();
  private end(s: Session, reason: Extract<JourneyUpdate, { kind: "end" }>["reason"]) {
    clearTimeout(s.expiry);
    this.sessions.delete(s);
    notify(s.listener, { kind: "end", reason });
    if (s.source) notify(s.source, { kind: "end", reason });
  }
  removeHidden(blocked: (threadId: string) => boolean) {
    for (const s of this.sessions)
      if (s.threadId && blocked(s.threadId)) this.end(s, "unavailable");
  }
  close() {
    for (const s of this.sessions) this.end(s, "stopped");
  }
  disconnect(client: Client) {
    for (const s of this.sessions) {
      if (s.source?.client === client) s.source.client = undefined;
      if (s.listener.client === client) {
        s.listener.client = undefined;
        record(s, "detached");
      }
    }
  }
  control(client: Client, { operation: op, nonce }: Control) {
    const peer = { nonce, client, deviceId: client.deviceId };
    const fail = (reason: "invalid" | "full" | "unavailable") =>
      notify(peer, { kind: "end", reason });
    const sessions = [...this.sessions];
    const bound = sessions.find((s) => s.listener.client === client || s.source?.client === client);
    const session = sessions.find((s) => s.listener.nonce === nonce || s.source?.nonce === nonce);
    if (op.kind === "listen" || op.kind === "pair") {
      if (bound || session) return fail("invalid");
      if (op.kind === "listen") {
        if (this.sessions.size >= capacity) return fail("full");
        let code: string;
        do {
          code = randomBytes(6).toString("hex").toUpperCase();
        } while (sessions.some((s) => s.code === code));
        const entry: Session = {
          listener: peer,
          code,
          events: [],
          expiry: setTimeout(() => this.end(entry, "expired"), duration),
        };
        entry.expiry.unref();
        this.sessions.add(entry);
        notify(peer, { kind: "listen", code });
      } else {
        const s = sessions.find((r) => r.code === op.code && r.listener.client && !r.source);
        if (!s) return fail("invalid");
        s.code = "";
        s.source = peer;
        s.action = op.action;
        notify(s.listener, { kind: "paired" });
        track(s);
      }
      return;
    }
    if (!session) return fail("unavailable");
    const who = session.listener.nonce === nonce ? session.listener : session.source;
    if (!who || who.deviceId !== client.deviceId || (bound && bound !== session))
      return fail("unavailable");
    const listener = who === session.listener;
    if (op.kind === "resume") {
      if (who.client === client) return;
      who.client = client;
      if (listener) {
        notify(who, session.source ? { kind: "paired" } : { kind: "listen", code: session.code });
        record(session, "attached");
      } else track(session);
      return;
    }
    if (who.client !== client) return fail("unavailable");
    if (op.kind === "stop") return this.end(session, "stopped");
    if (!listener) return;
    const receipt = session[op.target];
    if (!receipt?.offered || receipt.generation !== op.generation) return;
    if (op.kind === "received" && !receipt.received) {
      receipt.received = true;
      record(session, op.target === "user" ? "receivedUser" : "receivedAnswer");
    } else if (op.kind === "shown" && receipt.received && !receipt.shown) {
      receipt.shown = true;
      record(session, op.target === "user" ? "shownUser" : "shownAnswer", op.renderMs);
    }
  }

  // The action id is issued before the next direct send. A normal send or a
  // resend by any other connection cannot bind a trace to another conversation.
  begin(client: Client, threadId: string, sendId: string) {
    for (const s of this.sessions) {
      if (s.source?.client !== client || s.action !== sendId) continue;
      if (s.start !== undefined) {
        if (s.threadId === threadId) record(s, "duplicate");
        return;
      }
      s.threadId = threadId;
      s.itemId = sentItemId(client, sendId);
      s.start = performance.now();
      record(s, "accepted");
      if (!s.listener.client) record(s, "detached");
      return;
    }
  }
  complete(client: Client, threadId: string, sendId: string, rejected: boolean) {
    for (const s of this.sessions) {
      if (
        s.source?.client !== client ||
        s.threadId !== threadId ||
        s.action !== sendId ||
        s.done ||
        s.user
      )
        continue;
      if (rejected) ended(s, "rejected");
      else record(s, "queued");
    }
  }
  item(threadId: string, id: string, kind: string) {
    for (const s of this.sessions) {
      if (s.threadId !== threadId || s.done || s.events.length >= 64) continue;
      if (kind === "user" && id === s.itemId && !s.user) {
        s.user = { itemId: id, generation: 1 };
        record(s, "saved");
      } else if (kind === "agent" && s.user && s.answer?.itemId !== id) {
        // Interim replies can be folded away before a disconnected viewer returns.
        // Never let an acknowledgement for one block stand in for the next one.
        s.answer = { itemId: id, generation: (s.answer?.generation ?? 0) + 1 };
        record(s, "answer");
      } else continue;
      if (s.listener.client && !s.listener.client.openThreadIds?.has(threadId) && !s.closed) {
        s.closed = true;
        record(s, "closedThread");
      }
    }
  }
  // This hook runs only *after* visibility filtering, and only on a packet
  // already destined for this receiver. Never use a database lookup here.
  forwarding(client: Client, message: ServerMessage) {
    if (
      !this.sessions.size ||
      !(
        message.type === "item" ||
        message.type === "items" ||
        message.type === "changes" ||
        (message.type === "page" && !message.apart)
      )
    )
      return;
    for (const s of this.sessions) {
      if (
        s.listener.client !== client ||
        s.threadId !== message.threadId ||
        !client.openThreadIds?.has(message.threadId)
      )
        continue;
      for (const target of ["user", "answer"] as const) {
        const receipt = s[target];
        if (!receipt || receipt.shown) continue;
        const id = receipt.itemId;
        const has =
          message.type === "item"
            ? message.item.id === id
            : message.type === "changes"
              ? message.items.some((i) => i.item.id === id)
              : message.items.some((i) => i.id === id);
        if (!has) continue;
        if (s.closed) {
          s.closed = false;
          record(s, "reopened");
        }
        if (!receipt.offered) record(s, target === "user" ? "sentUser" : "sentAnswer");
        receipt.offered = true;
        notify(
          s.listener,
          { kind: "expect", target, itemId: id, generation: receipt.generation },
          s.threadId,
        );
      }
    }
  }
  prompt(threadId: string, itemId: string) {
    for (const s of this.sessions)
      if (!s.done && s.threadId === threadId && s.itemId === itemId) record(s, "prompt");
  }
  status(thread: Pick<Thread, "id" | "status" | "helper">) {
    for (const s of this.sessions) {
      if (s.done || s.threadId !== thread.id || !s.user) continue;
      if (thread.status === "waiting" && !s.waiting) {
        s.waiting = true;
        record(s, "waiting");
      } else if (s.waiting && thread.status === "running") {
        s.waiting = false;
        record(s, "resumed");
      }
      if (thread.helper && !s.helper) {
        s.helper = thread.helper;
        record(s, "delegate");
      }
    }
  }
  helperEnded(parent: string, helper: string, done: boolean) {
    for (const s of this.sessions)
      if (s.threadId === parent && s.helper === helper) {
        s.helper = undefined;
        record(s, done ? "delegatedDone" : "delegatedStopped");
      }
  }
  settled(threadId: string, failed: boolean, cancelled: boolean) {
    for (const s of this.sessions)
      if (!s.done && s.threadId === threadId && s.user)
        ended(s, failed ? "failed" : cancelled ? "cancelled" : "done");
  }
}
