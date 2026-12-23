import type { Sample, Scenario } from "./metrics.ts";

interface Watch {
  key: Scenario;
  receiver: boolean;
  marker: string;
  hold: number;
}
interface Reading {
  input?: number;
  requested?: number;
  sent?: number;
  received?: number;
  dom?: number;
  frame?: number;
  nodes?: number;
  items?: number;
  htmlBytes?: number;
  tasks: { start: number; duration: number }[];
}
declare global {
  interface Window {
    bench: {
      arm: (watch: Watch) => void;
      finish: () => Promise<Reading>;
    };
  }
}

// Serialized by Playwright and installed only in the two disposable demo clients.
// This function must not close over Node or module state.
export function installProbe() {
  const now = () => performance.timeOrigin + performance.now();
  let watch: Watch | undefined;
  let result: Reading = { tasks: [] };
  let requestId: string | undefined;
  let painted: Promise<void>;
  let end: () => void;
  const longTasks = new PerformanceObserver((events) => {
    if (!watch) return;
    for (const entry of events.getEntries())
      result.tasks.push({
        start: performance.timeOrigin + entry.startTime,
        duration: entry.duration,
      });
  });
  longTasks.observe({ entryTypes: ["longtask"] });
  function action(event: Event) {
    if (!watch || watch.receiver || result.input !== undefined) return;
    if (watch.key === "relay") {
      if (event.type !== "keydown" || (event as KeyboardEvent).key !== "Enter") return;
    } else if (event.type !== (watch.key === "jump" ? "click" : "input")) return;
    result.input = now();
  }
  for (const name of ["input", "keydown", "click"]) window.addEventListener(name, action, true);

  window.WebSocket = class extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      this.addEventListener("message", (e) => {
        if (!watch || result.received !== undefined || typeof e.data !== "string") return;
        const at = now();
        const frame = JSON.parse(e.data);
        if (
          watch.receiver
            ? frame.type === "item" &&
              frame.item?.kind === "user" &&
              frame.item.text === watch.marker
            : requestId &&
              frame.requestId === requestId &&
              frame.type === (watch.key === "jump" ? "page" : "searched")
        ) {
          result.received = at;
        }
      });
    }
    override send(data: Parameters<WebSocket["send"]>[0]) {
      if (
        watch &&
        !watch.receiver &&
        result.input !== undefined &&
        result.requested === undefined &&
        typeof data === "string"
      ) {
        const frame = JSON.parse(data);
        if (
          (watch.key === "search" && frame.type === "search" && frame.query === watch.marker) ||
          (watch.key === "jump" && frame.type === "thread.page") ||
          (watch.key === "relay" && frame.type === "thread.send" && frame.text === watch.marker)
        ) {
          requestId = frame.requestId;
          result.requested = now();
          const send = () => {
            result.sent = now();
            super.send(data);
          };
          if (watch.hold > 0) window.setTimeout(send, watch.hold);
          else send();
          return;
        }
      }
      super.send(data);
    }
  };
  function matches({ key, marker }: Watch) {
    if (key === "jump") return !!document.querySelector('[data-item="q7"]');
    const query = {
      search: "#ds-list [role=option]",
      relay: ".uw",
      commands: "#composer-suggest [role=option]",
      projects: ".pjc",
    }[key];
    const elements = document.querySelectorAll(query);
    return (
      (key !== "projects" || elements.length === 1) &&
      Array.from(elements).some((el) => el.textContent?.includes(marker))
    );
  }
  const mutations = new MutationObserver(() => {
    if (
      !watch ||
      result.dom !== undefined ||
      (!watch.receiver && result.input === undefined) ||
      !matches(watch)
    )
      return;
    result.dom = now();
    mutations.disconnect();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        result.frame = now();
        end();
      }),
    );
  });
  window.bench = {
    arm(next) {
      requestId = undefined;
      watch = next;
      result = { tasks: [] };
      painted = new Promise<void>((resolve) => {
        end = resolve;
      });
      if (next.receiver || next.key !== "relay") {
        if (matches(next)) throw new Error("Résultat déjà présent avant la mesure");
        mutations.observe(document.body, { subtree: true, childList: true, characterData: true });
      }
    },
    async finish() {
      if (watch?.receiver || watch?.key !== "relay") {
        await painted;
        result.nodes = document.getElementsByTagName("*").length;
        result.items = document.querySelectorAll("[data-item]").length;
        result.htmlBytes = new TextEncoder().encode(document.documentElement.outerHTML).length;
      }
      watch = undefined;
      return result;
    },
  };
}

export function sample(
  key: Scenario,
  driverStart: number,
  driverFound: number,
  source: Reading,
  destination: Reading = source,
): Sample {
  const { input, requested, sent } = source;
  const { dom, frame, received, nodes, items, htmlBytes } = destination;
  if (
    input === undefined ||
    dom === undefined ||
    frame === undefined ||
    !nodes ||
    items === undefined ||
    !htmlBytes ||
    dom < input ||
    frame < dom
  )
    throw new Error(`Mesure DOM incomplète (${key})`);
  const remote = key === "relay" || key === "search" || key === "jump";
  const stages: Partial<Sample> = {};
  if (remote) {
    if (
      requested === undefined ||
      sent === undefined ||
      received === undefined ||
      received < sent ||
      received > dom ||
      sent < requested ||
      requested < input
    )
      throw new Error(`Mesure de transport incomplète (${key})`);
    stages.inputToSocket = requested - input;
    stages.hold = sent - requested;
    stages.roundTrip = received - sent;
    stages.receiveToDom = dom - received;
  }
  const tasks = (
    source === destination ? source.tasks : [...source.tasks, ...destination.tasks]
  ).filter((task) => task.start <= frame && task.start + task.duration >= input);
  return {
    dom: dom - input,
    nextFrame: frame - dom,
    driverBefore: input - driverStart,
    driverAfter: driverFound - dom,
    ...stages,
    longCount: tasks.length,
    longMs: tasks.reduce((sum, t) => sum + t.duration, 0),
    nodes,
    items,
    htmlBytes,
  };
}
