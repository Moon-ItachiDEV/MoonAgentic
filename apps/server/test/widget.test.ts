// The iPhone widgets' reading: quotas, threads, Hermes state, locked project redaction, and HTTP auth.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type {
  AgentInfo,
  AgentQuota,
  HermesStatus,
  PendingRequest,
  Project,
  Thread,
} from "@moonagentic/protocol";
import { DEFAULT_HERMES_ALLOW, DEFAULT_HERMES_NOTIFY } from "@moonagentic/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Devices } from "../src/devices.ts";
import { createHttpServer } from "../src/http.ts";
import type { Hub } from "../src/hub.ts";
import {
  RECENT_MS,
  ThreadClock,
  WIDGET_PATH,
  type WidgetData,
  type WidgetInput,
  widgetData,
} from "../src/widget.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

const agent = (id: string, name: string) =>
  ({ id, name, short: name.slice(0, 2), available: true }) as AgentInfo;
const project = (id: string, name: string) => ({ id, name, path: `/p/${id}` }) as Project;
const thread = (id: string, patch: Partial<Thread> = {}): Thread =>
  ({
    id,
    projectId: "p1",
    title: `Fil ${id}`,
    agentId: "claude",
    status: "idle",
    permissionMode: "supervised",
    ...patch,
  }) as Thread;
const hermes = (patch: Partial<HermesStatus> = {}): HermesStatus => ({
  connected: true,
  allow: DEFAULT_HERMES_ALLOW,
  notify: DEFAULT_HERMES_NOTIFY,
  webhook: false,
  config: "",
  log: [],
  ...patch,
});
const read = (patch: Partial<WidgetInput> = {}) =>
  widgetData({
    now: NOW,
    agents: [agent("claude", "Claude Code"), agent("hermes", "Hermes")],
    quotas: [],
    projects: [project("p1", "MoonAgentic"), project("p2", "Secret")],
    threads: [],
    requests: [],
    questions: [],
    hermes: hermes(),
    clock: new ThreadClock(() => NOW),
    locked: () => false,
    modelName: () => undefined,
    ...patch,
  });

describe("widgetData", () => {
  it("orders session before week, zeroes expired quota windows, and skips non-ok agents", () => {
    const quota: AgentQuota = {
      agentId: "claude",
      state: "ok",
      extras: [],
      windows: [
        {
          label: "Semaine, tous modèles",
          short: "semaine",
          usedPercent: 31.4,
          resetsAt: NOW + 80 * HOUR,
        },
        { label: "Session de 5 h", short: "5 h", usedPercent: 86, resetsAt: NOW + 2 * HOUR },
      ],
    };
    expect(read({ quotas: [quota] }).quotas[0]).toEqual({
      id: "claude",
      name: "Claude Code",
      tight: 0,
      windows: [
        { label: "Session de 5 h", short: "5 h", used: 86, resetsAt: NOW + 2 * HOUR },
        { label: "Semaine, tous modèles", short: "semaine", used: 31, resetsAt: NOW + 80 * HOUR },
      ],
    });
    expect(
      read({
        quotas: [
          {
            ...quota,
            windows: [
              { label: "Session de 5 h", short: "5 h", usedPercent: 100, resetsAt: NOW - 1 },
            ],
          },
        ],
      }).quotas[0]!.windows,
    ).toEqual([{ label: "Session de 5 h", short: "5 h", used: 0 }]);
    expect(
      read({
        quotas: (["unreadable", "none", "loading"] as const).map((state, i) => ({
          agentId: ["cursor", "hermes", "claude"][i]!,
          state,
          windows: [],
          extras: [],
        })),
      }).quotas,
    ).toEqual([]);
  });

  it("lists waiting before running threads and omits locked/archived/held/inLine entries", () => {
    const clock = new ThreadClock(() => NOW - 12 * 60_000);
    const [t1, t2] = [thread("t1"), thread("t2", { agentId: "hermes" })];
    clock.know([t1, t2]);
    clock.threadChanged({ ...t1, status: "running" });
    const data = read({
      clock,
      locked: (id) => id === "p2",
      requests: [
        { threadId: "t2", itemId: "i", title: "git push", options: [], at: NOW - 4 * 60_000 },
      ] as PendingRequest[],
      threads: [
        { ...t1, status: "running", model: "opus" },
        { ...t2, status: "waiting" },
        thread("t3"),
        thread("a", { projectId: "p2", status: "waiting", title: "Secret" }),
        thread("b", { status: "running", archived: true }),
        thread("c", { status: "running", held: "plus tard" }),
        thread("q", { status: "running", inLine: true }),
      ],
      modelName: (_a, model) => (model === "opus" ? "Opus 5.5" : undefined),
    });
    expect({ waiting: data.waiting, running: data.running }).toEqual({ waiting: 1, running: 1 });
    expect(JSON.stringify(data)).not.toContain("Secret");
    expect(data.threads).toEqual([
      {
        title: "Fil t2",
        project: "MoonAgentic",
        by: "Hermes",
        state: "waiting",
        since: NOW - 4 * 60_000,
      },
      {
        title: "Fil t1",
        project: "MoonAgentic",
        by: "Opus 5.5",
        state: "running",
        since: NOW - 12 * 60_000,
      },
    ]);
  });

  it("reports Hermes lifecycle states (absent, off, rest, asks, waiting, acted, working, done, error) and hides locked projects", () => {
    expect(
      read({ agents: [agent("claude", "Claude Code")], hermes: hermes({ connected: false }) })
        .hermes,
    ).toBeUndefined();
    expect(read({ hermes: hermes({ connected: false, lastSeen: 5 }) }).hermes).toEqual({
      state: "off",
      at: 5,
      log: [],
    });
    expect(read({ hermes: hermes({ lastSeen: 7 }) }).hermes).toMatchObject({
      state: "rest",
      at: 7,
    });
    expect(
      read({
        requests: [
          {
            threadId: "h",
            itemId: "i",
            title: "Autoriser git push",
            options: [],
            at: NOW - 60_000,
          },
        ] as PendingRequest[],
        threads: [thread("h", { agentId: "hermes", status: "waiting" })],
      }).hermes,
    ).toMatchObject({
      state: "asks",
      title: "Autoriser git push",
      project: "MoonAgentic",
      at: NOW - 60_000,
    });

    const waitThreads = [thread("w", { status: "waiting" })];
    expect(read({ threads: waitThreads }).hermes!.state).toBe("rest");
    expect(read({ threads: waitThreads, hermes: hermes({ webhook: true }) }).hermes).toMatchObject({
      state: "waiting",
      title: "Fil w",
    });
    expect(
      read({
        threads: waitThreads,
        hermes: hermes({ webhook: true, notify: { ...DEFAULT_HERMES_NOTIFY, waiting: false } }),
      }).hermes!.state,
    ).toBe("rest");

    const log = [
      { what: "Message au coordinateur", project: "MoonAgentic", at: NOW - 2 * 60_000 },
      ...["a", "b", "c", "d"].map((w, i) => ({ what: w, at: 4 - i })),
    ];
    const acted = read({ hermes: hermes({ log }) }).hermes!;
    expect(acted).toMatchObject({
      state: "acted",
      title: "Message au coordinateur",
      project: "MoonAgentic",
    });
    expect(acted.log).toHaveLength(4);

    let now = NOW - 20 * 60_000;
    const clock = new ThreadClock(() => now);
    const h = thread("h", { agentId: "hermes" });
    clock.know([h]);
    clock.threadChanged({ ...h, status: "running" });
    expect(read({ clock, threads: [{ ...h, status: "running" }] }).hermes).toMatchObject({
      state: "working",
      title: "Fil h",
      at: now,
    });
    now = NOW - 60_000;
    clock.threadChanged(h);
    expect(read({ clock, threads: [h] }).hermes).toMatchObject({
      state: "done",
      title: "Fil h",
      at: now,
    });
    expect(read({ clock, threads: [h], now: now + RECENT_MS }).hermes).toMatchObject({
      state: "rest",
      at: now,
    });

    for (const prevStatus of ["running", "waiting"] as const) {
      const errClock = new ThreadClock(() => NOW - HOUR);
      const t = thread("h", { agentId: "hermes", status: prevStatus });
      errClock.know([t]);
      errClock.threadChanged({ ...t, status: "error" });
      expect(errClock.lastEnded("hermes")).toMatchObject({ threadId: "h", error: true });
      expect(read({ clock: errClock, threads: [{ ...t, status: "error" }] }).hermes).toMatchObject({
        state: "error",
        title: "Fil h",
        at: NOW - HOUR,
      });
    }

    // Locked projects are redacted even after rename or completed Hermes turns (PR 177).
    const lockClock = new ThreadClock(() => NOW - 3 * 60_000);
    const secret = thread("s", { projectId: "p2", agentId: "hermes", status: "running" });
    lockClock.know([secret]);
    lockClock.threadChanged({ ...secret, status: "idle" });
    const lockLog = [
      { what: "Message au fil · Fil caché", project: "Secret", at: NOW - 60_000 },
      { what: "Message au coordinateur", project: "MoonAgentic", at: NOW - HOUR },
    ];
    const hidden = read({
      clock: lockClock,
      locked: (id) => id === "p2",
      threads: [{ ...secret, status: "idle" }],
      hermes: hermes({ log: lockLog, lastSeen: NOW - 2 * HOUR }),
    });
    expect(JSON.stringify(hidden)).not.toMatch(/Secret|caché/);
    expect(hidden.hermes).toMatchObject({ state: "rest", at: NOW - 2 * HOUR, log: [lockLog[1]] });

    const renamedLog = [
      { what: "Message au fil · Offre à 2 M€", project: "Rachat Lune", projectId: "p2", at: NOW },
      { what: "Message au fil · Le prix", project: "Ancien nom", at: NOW - 60_000 },
      { what: "Message au coordinateur", project: "MoonAgentic", at: NOW - HOUR },
    ];
    const lockedRenamed = read({
      projects: [project("p1", "MoonAgentic"), project("p2", "Projet X")],
      locked: (id) => id === "p2",
      hermes: hermes({ log: renamedLog }),
    });
    expect(JSON.stringify(lockedRenamed)).not.toMatch(/Rachat|Offre|Ancien|prix/);
    expect(lockedRenamed.hermes!.log).toEqual([renamedLog[2]]);
    expect(read({ hermes: hermes({ log: renamedLog }) }).hermes!.log).toHaveLength(3);
  });
});

describe("GET /api/widget", () => {
  const data: WidgetData = { at: NOW, quotas: [], waiting: 2, running: 1, threads: [] };
  const devices = new Devices();
  let root: string;
  let url: string;
  let server: ReturnType<typeof createHttpServer>;

  beforeAll(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-widget-"));
    const webDir = path.join(root, "web");
    mkdirSync(webDir);
    writeFileSync(path.join(webDir, "index.html"), "<title>MoonAgentic</title>");
    writeFileSync(path.join(webDir, "hermes-avatar.jpg"), Buffer.from([0xff, 0xd8, 0xff]));
    writeFileSync(path.join(webDir, "widget-iphone.js"), 'const mot = "Relié";\n');
    server = createHttpServer({
      hub: { widget: async () => data } as unknown as Hub,
      token: "jeton-du-proprietaire",
      webDir,
      devices,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${WIDGET_PATH}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });

  it("answers a paired device, rejects unauthenticated/wrong-method/cross-origin requests, and serves assets", async () => {
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url, { headers: { authorization: "Bearer faux" } })).status).toBe(401);
    const paired = devices.pair(devices.startPairing().code, "Widget iPhone");
    const ok = await fetch(url, { headers: { authorization: `Bearer ${paired!.token}` } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(await ok.json()).toEqual(data);

    const headers = { authorization: "Bearer jeton-du-proprietaire" };
    expect((await fetch(url, { method: "POST", headers })).status).toBe(405);
    expect(
      (await fetch(url, { headers: { ...headers, origin: "https://ailleurs.example" } })).status,
    ).toBe(403);
    const img = await fetch(url.replace(WIDGET_PATH, "/hermes-avatar.jpg"));
    await img.body?.cancel();
    expect(img.headers.get("content-type")).toBe("image/jpeg");
    const script = await fetch(url.replace(WIDGET_PATH, "/widget-iphone.js"));
    expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await script.text()).toContain("Relié");
  });
});
