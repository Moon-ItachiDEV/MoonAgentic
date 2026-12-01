// The requests each device made, by the id it gave them, and what the server answered. A page
// whose connection died before the answer cannot tell whether the request got here: it asks
// again with the same id on its next connection, and is answered without the work being done
// twice (a conversation created twice, a pull request pushed twice).
import type { ServerMessage } from "@moonagentic/protocol";

/** How long an answer is kept: past the longest wait of the page (a clone, 16 minutes). */
export const KEEP_MS = 20 * 60_000;
/** What the answers kept for one device may weigh, as JSON. Past it, the oldest go. */
export const MOST_BYTES = 4 * 1024 * 1024;
/** How many requests are kept for one device at most. */
export const MOST_KEPT = 1000;

/**
 * Said of a request asked again whose answer had to go to make room: it was done, and doing it
 * again could make it twice.
 */
export const ANSWER_GONE =
  "Cette demande a déjà été faite, mais sa réponse n'est plus gardée : vérifie ce qu'elle a donné avant de recommencer.";

/** Whoever the answer is for: a connection of the device. */
export interface Asker {
  send(message: ServerMessage): void;
}

interface Asked {
  /** What was answered, in order. */
  answers: ServerMessage[];
  bytes: number;
  /** The connections that asked again while it was at work. */
  waiting: Set<Asker>;
  done: boolean;
  /** When it was done: it is forgotten `KEEP_MS` after. */
  at: number;
  /** The projects the original request touched: none of its answers is replayed once locked. */
  projects: readonly string[];
  /** Its answer weighed too much to be kept: asked again, it is done again. */
  dropped?: boolean;
  /**
   * Its answer went to make room for others: asked again, it is not done again (it may have
   * made something), and the device is told so.
   */
  gone?: boolean;
}

export class RequestMemory {
  private readonly byDevice = new Map<string, Map<string, Asked>>();
  private passing = false;

  private readonly keepMs: number;
  private readonly mostBytes: number;
  private readonly now: () => number;
  private readonly isLocked: (projectId: string) => boolean;

  constructor(
    keepMs = KEEP_MS,
    mostBytes = MOST_BYTES,
    now: () => number = Date.now,
    isLocked: (projectId: string) => boolean = () => false,
  ) {
    this.keepMs = keepMs;
    this.mostBytes = mostBytes;
    this.now = now;
    this.isLocked = isLocked;
  }

  /**
   * Whether to do a request now. Not when this device asked it already: what was answered
   * goes to `asker` again, or will once the request is done. If a project the original request
   * touched has been locked since, its cached answer is dropped so the hub checks `/lock`.
   */
  take(device: string, requestId: string, asker: Asker, projects: readonly string[] = []): boolean {
    const asked = this.forget(device);
    const known = asked.get(requestId);
    if (known && !known.dropped) {
      if (known.done && known.projects.some(this.isLocked)) {
        asked.delete(requestId);
      } else {
        if (!known.done) known.waiting.add(asker);
        else if (known.gone) asker.send({ type: "error", requestId, message: ANSWER_GONE });
        else for (const answer of known.answers) asker.send(answer);
        return false;
      }
    }
    asked.delete(requestId);
    asked.set(requestId, {
      answers: [],
      bytes: 0,
      waiting: new Set(),
      done: false,
      at: 0,
      projects,
    });
    return true;
  }

  /** Forgets every kept request of devices matching `match` (for example, a revoked device). */
  forgetWhere(match: (device: string) => boolean): void {
    for (const device of this.byDevice.keys()) {
      if (match(device)) this.byDevice.delete(device);
    }
  }

  /** A message leaves for the device: an answer to a request at work is kept, and passed on. */
  answered(device: string, message: ServerMessage): void {
    const requestId = "requestId" in message ? message.requestId : undefined;
    if (!requestId) return;
    const known = this.byDevice.get(device)?.get(requestId);
    // What is passed on to a connection that asked again comes back through here: kept once.
    if (!known || known.done || this.passing) return;
    this.passing = true;
    try {
      for (const asker of known.waiting) asker.send(message);
    } finally {
      this.passing = false;
    }
    if (known.dropped) return;
    known.bytes += JSON.stringify(message).length;
    if (known.bytes > this.mostBytes) {
      // Only reads answer so much: asked again, it is read again. What it weighed is let go
      // with it, and counts against the others' no more.
      known.answers = [];
      known.bytes = 0;
      known.dropped = true;
    } else known.answers.push(message);
  }

  /** The request is done: what it answered is kept a while, the oldest first to go. */
  done(device: string, requestId: string): void {
    const asked = this.byDevice.get(device);
    const known = asked?.get(requestId);
    if (!asked || !known) return;
    known.done = true;
    known.at = this.now();
    known.waiting.clear();
    let bytes = 0;
    for (const a of asked.values()) bytes += a.bytes;
    for (const [id, a] of asked) {
      if (bytes <= this.mostBytes && asked.size <= MOST_KEPT) break;
      if (!a.done) continue;
      bytes -= a.bytes;
      // Too many: the oldest is forgotten. Too heavy: its answer goes, but that it was done
      // stays for as long as it would have, so a page asking again never does it twice.
      if (asked.size > MOST_KEPT) asked.delete(id);
      else if (a.bytes) Object.assign(a, { answers: [], bytes: 0, gone: true });
    }
  }

  /** The requests of a device, without those done too long ago. */
  private forget(device: string): Map<string, Asked> {
    let asked = this.byDevice.get(device);
    if (!asked) {
      asked = new Map();
      this.byDevice.set(device, asked);
    }
    const before = this.now() - this.keepMs;
    for (const [id, a] of asked) if (a.done && a.at < before) asked.delete(id);
    return asked;
  }
}
