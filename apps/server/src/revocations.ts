import { randomBytes } from "node:crypto";
import type { Revocation } from "@moonagentic/protocol";

// A one-use receipt is sent to each live window after the credential was
// removed. It can only acknowledge cleanup, never authenticate a session.
export class Revocations {
  private readonly recent: { report: Revocation; pending: Set<string> }[] = [];
  private readonly clock: () => number;
  constructor(clock: () => number = Date.now) {
    this.clock = clock;
  }
  private trim() {
    const cut = this.clock() - 600_000;
    while (this.recent.length > 50 || (this.recent.length && this.recent.at(-1)!.report.at <= cut))
      this.recent.pop();
  }
  start(name: string, expired: boolean, sessions: number) {
    const report = { name, expired, sessions, cleared: 0, at: this.clock() };
    const receipts = Array.from({ length: sessions }, () => randomBytes(32).toString("base64url"));
    this.recent.unshift({ report, pending: new Set(receipts) });
    this.trim();
    return receipts;
  }
  confirm(receipt: string) {
    this.trim();
    for (const event of this.recent) {
      if (event.pending.delete(receipt)) {
        event.report.cleared++;
        break;
      }
    }
  }
  report() {
    this.trim();
    return this.recent.map((event) => ({ ...event.report }));
  }
}
