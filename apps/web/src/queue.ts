// What the composer and the queue above it say of the messages that wait: pure, so it
// is easy to test.
import type { Thread } from "@moonagentic/protocol";
import { q } from "./i18n/messages/queue.ts";

/**
 * True while the thread's turn is under way, or another agent does one of its steps: what is
 * written then waits for its end.
 */
export const turnUnderWay = (thread: Pick<Thread, "status" | "helper">): boolean =>
  thread.status === "running" || thread.status === "waiting" || !!thread.helper;

/**
 * How many messages wait, and whether they will go by themselves. While a turn is under way
 * they go at its end; after a stop or an error nothing does, until the user says so.
 */
export function queueState(thread: Pick<Thread, "status" | "queue" | "helper" | "suspension">): {
  /** None waits: nothing is shown. */
  count: number;
  label: string;
  /** Nothing will send them: « Envoyer » is offered. */
  paused: boolean;
} {
  const count = thread.queue?.length ?? 0;
  if (thread.suspension) return { count, label: q("suspended", count), paused: true };
  if (turnUnderWay(thread)) return { count, label: q("file", count), paused: false };
  return {
    count,
    label: q(thread.status === "error" ? "error" : "paused", count),
    paused: true,
  };
}
