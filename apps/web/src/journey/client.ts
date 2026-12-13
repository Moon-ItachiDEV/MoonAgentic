import type { ClientMessage, JourneyUpdate, ServerMessage } from "@moonagentic/protocol";
import { cleanEvent, type Trace, type OriginEvent } from "./analysis.ts";

type Control = Extract<ClientMessage, { type: "journey" }>;
type Target = "user" | "answer";
type Receiver = {
  generation: number;
  threadId: string;
  itemId: string;
  received?: number;
  renderMs?: number;
};
type PathState = Trace & {
  mode: "off" | "pending" | "listening" | "paired" | "armed" | "tracking" | "ended";
  code?: string;
  reason?: Extract<JourneyUpdate, { kind: "end" }>["reason"] | "offline";
};
const initial: PathState = { mode: "off", local: [], server: [] };
const random = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
const duration = 10 * 60_000;
const elapsed = (from: number) =>
  Math.min(duration, Math.max(0, Math.round(performance.now() - from)));

// One opt-in, one direct message, one receiving page. No browser storage.
// Keep internal keys separate from the model available to the diagnostics UI.
export class JourneyClient {
  private send: (frame: Control) => boolean;
  private state = initial;
  private listeners = new Set<() => void>();
  private key?: string;
  private action?: string;
  private first?: { threadId: string; time: number };
  private start?: number;
  private expiry?: ReturnType<typeof setTimeout>;
  private targets: Partial<Record<Target, Receiver>> = {};
  private observer?: MutationObserver;
  private pending = 0;
  constructor(send: (frame: Control) => boolean) {
    this.send = send;
  }
  get = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(next: PathState) {
    this.state = next;
    for (const listener of this.listeners) listener();
  }
  private emit(operation: Control["operation"]) {
    if (!this.key) return false;
    try {
      return this.send({ type: "journey", nonce: this.key, operation });
    } catch {
      return false;
    }
  }
  enable = (code?: string) => {
    this.clear();
    this.key = random();
    this.action = code ? random() : undefined;
    this.update({ ...initial, mode: "pending" });
    this.expiry = setTimeout(() => this.clear("expired"), duration);
    if (
      !this.emit(
        this.action && code ? { kind: "pair", action: this.action, code } : { kind: "listen" },
      )
    )
      this.clear("offline");
  };
  clear = (reason?: PathState["reason"], tell = true) => {
    if (tell && this.key) this.emit({ kind: "stop" });
    this.key = undefined;
    this.action = undefined;
    this.first = undefined;
    this.start = undefined;
    this.targets = {};
    clearTimeout(this.expiry);
    this.stopDrawing();
    this.update(reason ? { ...initial, mode: "ended", reason } : initial);
  };
  private note(stage: OriginEvent["stage"]) {
    if (this.start === undefined || this.state.local.length >= 64) return;
    this.update({
      ...this.state,
      local: [...this.state.local, { stage, ms: elapsed(this.start) }],
    });
  }
  typing(threadId: string) {
    if (this.state.mode === "armed" && this.first?.threadId !== threadId)
      this.first = { threadId, time: performance.now() };
  }
  submit(threadId: string) {
    if (!this.action || this.state.mode !== "armed") return;
    const typed = this.first?.threadId === threadId;
    this.start = typed ? this.first!.time : performance.now();
    this.first = undefined;
    this.update({
      ...this.state,
      mode: "tracking",
      local: typed ? [{ stage: "input", ms: 0 }] : [],
    });
    this.note("submit");
    return this.action;
  }
  socket(id: string, again = false) {
    if (this.action === id) this.note(again ? "replayed" : "socket");
  }
  acknowledged(id: string, ok: boolean) {
    if (this.action === id)
      this.note(
        ok
          ? "confirmed"
          : this.state.local.some((s) => s.stage === "socket")
            ? "uncertain"
            : "notSent",
      );
  }
  disconnect() {
    if (this.key) this.note("disconnected");
  }
  resume() {
    if (!this.key) return;
    this.note("reconnected");
    this.emit({ kind: "resume" });
  }
  receive(message: ServerMessage) {
    if (!this.key) return;
    if (message.type === "journey") {
      if (message.nonce !== this.key) return;
      const u = message.update;
      switch (u.kind) {
        case "end":
          this.clear(u.reason, false);
          return;
        case "listen":
          this.update({ ...initial, mode: "listening", code: u.code });
          return;
        case "paired":
          this.update({ ...initial, mode: "paired" });
          for (const target of ["user", "answer"] as const) {
            const seen = this.targets[target];
            if (seen?.received !== undefined)
              this.emit({ kind: "received", target, generation: seen.generation });
            if (seen?.renderMs !== undefined)
              this.emit({
                kind: "shown",
                target,
                generation: seen.generation,
                renderMs: seen.renderMs,
              });
          }
          return;
        case "track": {
          const server = u.events.slice(0, 64).flatMap((step, i) => {
            const event = cleanEvent(step);
            if (!event || this.start === undefined) return [];
            return [{ ...event, noticed: this.state.server[i]?.noticed ?? elapsed(this.start) }];
          });
          this.update({
            ...this.state,
            mode: this.start === undefined ? "armed" : "tracking",
            server,
          });
          return;
        }
        case "expect":
          if (
            this.state.mode === "paired" &&
            message.threadId &&
            (this.targets[u.target]?.generation ?? 0) < u.generation
          )
            this.targets[u.target] = {
              generation: u.generation,
              threadId: message.threadId,
              itemId: u.itemId,
            };
          return;
      }
    }
    if (
      this.state.mode !== "paired" ||
      !(
        message.type === "item" ||
        message.type === "items" ||
        message.type === "changes" ||
        (message.type === "page" && !message.apart)
      )
    )
      return;
    for (const target of ["user", "answer"] as const) {
      const seen = this.targets[target];
      if (!seen || seen.received !== undefined || seen.threadId !== message.threadId) continue;
      const id = seen.itemId;
      if (
        message.type === "item"
          ? message.item.id !== id
          : message.type === "changes"
            ? !message.items.some((i) => i.item.id === id)
            : !message.items.some((i) => i.id === id)
      )
        continue;
      seen.received = performance.now();
      this.emit({ kind: "received", target, generation: seen.generation });
      if (!this.observer) {
        this.observer = new MutationObserver(this.check);
        this.observer.observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
        });
        document.addEventListener("visibilitychange", this.check);
      }
      this.check();
    }
  }
  private stopDrawing() {
    if (!this.observer) return;
    this.observer.disconnect();
    this.observer = undefined;
    document.removeEventListener("visibilitychange", this.check);
    cancelAnimationFrame(this.pending);
    this.pending = 0;
  }
  private check = () => {
    if (this.pending || document.visibilityState !== "visible") return;
    this.pending = requestAnimationFrame(() => {
      this.pending = 0;
      if (document.visibilityState !== "visible") return;
      let missing = false;
      for (const target of ["user", "answer"] as const) {
        const seen = this.targets[target];
        if (!seen || seen.received === undefined || seen.renderMs !== undefined) continue;
        const node = document.querySelector(
          `[data-journey-thread="${CSS.escape(seen.threadId)}"] [data-item="${CSS.escape(seen.itemId)}"]`,
        );
        if (!node?.getClientRects().length) {
          missing = true;
          continue;
        }
        seen.renderMs = elapsed(seen.received);
        this.emit({ kind: "shown", target, generation: seen.generation, renderMs: seen.renderMs });
      }
      if (!missing) this.stopDrawing();
    });
  };
}
