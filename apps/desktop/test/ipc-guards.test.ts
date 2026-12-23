import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import {
  isTrustedInterfaceIpc,
  MAX_NOTICE_TAG_LENGTH,
  parseServerIpcMessage,
  validateNoticeCloseTag,
} from "../src/ipc-guards.ts";

describe("desktop IPC guards", () => {
  it("accepts renderer->main IPC only from the main window's top-level frame on the live server origin", () => {
    const origin = "http://127.0.0.1:4747";
    const mainFrame = { url: "http://127.0.0.1:4747/t/123" };
    const base = {
      hasWindow: true,
      windowDestroyed: false,
      senderFrame: mainFrame,
      mainFrame,
      serverOrigin: origin,
    };
    expect(isTrustedInterfaceIpc(base)).toBe(true);

    // Ephemeral MOONAGENTIC_PORT=0 origin works once live, and rejects stale/fixed ports.
    const dynFrame = { url: "http://127.0.0.1:54321/" };
    expect(
      isTrustedInterfaceIpc({
        ...base,
        senderFrame: dynFrame,
        mainFrame: dynFrame,
        serverOrigin: "http://127.0.0.1:54321",
      }),
    ).toBe(true);
    expect(
      isTrustedInterfaceIpc({
        ...base,
        senderFrame: dynFrame,
        mainFrame: dynFrame,
        serverOrigin: undefined,
      }),
    ).toBe(false);

    // Subframes (e.g. sandboxed artifact iframes), destroyed windows, status pages, and other origins are rejected.
    const subframe = { url: "http://127.0.0.1:4747/t/123" };
    const statusFrame = { url: "data:text/html;charset=utf-8,<h1>MoonAgentic</h1>" };
    const evilFrame = { url: "https://evil.example/" };
    const wrongPortFrame = { url: "http://127.0.0.1:4748/" };
    const fileFrame = { url: "file:///C:/index.html" };

    expect(isTrustedInterfaceIpc({ ...base, hasWindow: false })).toBe(false);
    expect(isTrustedInterfaceIpc({ ...base, windowDestroyed: true })).toBe(false);
    expect(isTrustedInterfaceIpc({ ...base, senderFrame: null })).toBe(false);
    expect(isTrustedInterfaceIpc({ ...base, senderFrame: subframe })).toBe(false);
    expect(
      isTrustedInterfaceIpc({ ...base, senderFrame: statusFrame, mainFrame: statusFrame }),
    ).toBe(false);
    expect(isTrustedInterfaceIpc({ ...base, senderFrame: evilFrame, mainFrame: evilFrame })).toBe(
      false,
    );
    expect(
      isTrustedInterfaceIpc({ ...base, senderFrame: wrongPortFrame, mainFrame: wrongPortFrame }),
    ).toBe(false);
    expect(isTrustedInterfaceIpc({ ...base, senderFrame: fileFrame, mainFrame: fileFrame })).toBe(
      false,
    );
  });

  it("validates notice close tags and child-server IPC messages strictly", () => {
    expect(validateNoticeCloseTag("t1:wait")).toBe("t1:wait");
    expect(validateNoticeCloseTag("x".repeat(MAX_NOTICE_TAG_LENGTH))).toHaveLength(
      MAX_NOTICE_TAG_LENGTH,
    );
    for (const bad of ["", "x".repeat(MAX_NOTICE_TAG_LENGTH + 1), null, undefined, 42, {}]) {
      expect(validateNoticeCloseTag(bad)).toBeUndefined();
    }

    expect(parseServerIpcMessage({ moon: "hello" })).toEqual({ moon: "hello" });
    expect(parseServerIpcMessage({ moon: "check" })).toEqual({ moon: "check" });
    expect(parseServerIpcMessage({ moon: "install" })).toBeUndefined();
    expect(parseServerIpcMessage({ moon: "install", version: "0.1.4" })).toEqual({
      moon: "install",
      version: "0.1.4",
    });
    expect(parseServerIpcMessage({ moon: "settings", retrySave: true })).toEqual({
      moon: "settings",
      retrySave: true,
    });
    expect(parseServerIpcMessage({ moon: "settings", retrySave: "true" })).toEqual({
      moon: "settings",
    });
    expect(
      parseServerIpcMessage({ moon: "settings", openAtLogin: true, preventSleep: false }),
    ).toEqual({ moon: "settings", openAtLogin: true, preventSleep: false });
    expect(
      parseServerIpcMessage({ moon: "settings", openAtLogin: "yes", preventSleep: 1 }),
    ).toEqual({ moon: "settings" });
    expect(
      parseServerIpcMessage({
        moon: "notice.show",
        mutedAs: "p1",
        notice: { title: "Prêt", body: "Fini", tag: "t1:done", threadId: "t1" },
      }),
    ).toEqual({
      moon: "notice.show",
      mutedAs: "p1",
      notice: { title: "Prêt", body: "Fini", tag: "t1:done", threadId: "t1" },
    });
    expect(parseServerIpcMessage({ moon: "notice.close", tag: "t1:done" })).toEqual({
      moon: "notice.close",
      tag: "t1:done",
    });

    for (const bad of [
      null,
      undefined,
      "hello",
      [],
      {},
      { moon: "exec" },
      { moon: "notice.show", notice: { title: "", body: "", tag: "t", threadId: "" } },
      { moon: "notice.close", tag: "" },
      { moon: "notice.close", tag: "a".repeat(MAX_NOTICE_TAG_LENGTH + 1) },
      { moon: "notice.close", tag: 123 },
    ]) {
      expect(parseServerIpcMessage(bad)).toBeUndefined();
    }
  });

  it("preload exposes only the narrow moonDesktop bridge and filters inbound/outbound IPC", async () => {
    const preloadPath = fileURLToPath(new URL("../src/preload.ts", import.meta.url));
    const code = stripTypeScriptTypes(readFileSync(preloadPath, "utf8"), { mode: "strip" });

    const exposed = new Map<string, Record<string, unknown>>();
    const sent: [string, unknown][] = [];
    const handlers = new Map<string, ((event: unknown, payload: unknown) => void)[]>();

    const mockElectron = {
      contextBridge: {
        exposeInMainWorld: (name: string, api: Record<string, unknown>) => {
          exposed.set(name, api);
        },
      },
      ipcRenderer: {
        on: (channel: string, listener: (event: unknown, payload: unknown) => void) => {
          const list = handlers.get(channel) ?? [];
          list.push(listener);
          handlers.set(channel, list);
        },
        removeListener: (channel: string, listener: unknown) =>
          handlers.set(
            channel,
            (handlers.get(channel) ?? []).filter((fn) => fn !== listener),
          ),
        invoke: async (channel: string, payload: unknown) => {
          sent.push([channel, payload]);
          return "unsupported";
        },
        send: (channel: string, payload: unknown) => {
          sent.push([channel, payload]);
        },
      },
    };

    vm.runInNewContext(
      code,
      {
        require: (mod: string) => {
          if (mod !== "electron") throw new Error(`Unexpected require: ${mod}`);
          return mockElectron;
        },
      },
      { filename: path.basename(preloadPath) },
    );

    expect([...exposed.keys()]).toEqual(["moonDesktop"]);
    const api = exposed.get("moonDesktop") as {
      notify: (n: {
        title: string;
        body: string;
        tag: string;
        threadId: string;
      }) => Promise<string>;
      close: (tag: string) => void;
      onPower: (fn: (phase: string) => void) => () => void;
      locked: (locked: boolean) => void;
      syncNotifications: (p: { enabled: boolean; mutedProjects: string[] }) => void;
      onOpen: (fn: (id: string) => void) => () => void;
      onVisible: (fn: (v: boolean) => void) => () => void;
    };
    expect(Object.keys(api).sort()).toEqual([
      "close",
      "locked",
      "notify",
      "onOpen",
      "onPower",
      "onVisible",
      "saveView",
      "share",
      "syncNotifications",
      "takeView",
    ]);

    // The lock state can only update the privacy of the menu.
    const notice = { title: "Alerte", body: "Détail", tag: "t1", threadId: "t1" };
    await expect(api.notify(notice)).resolves.toBe("unsupported");
    api.close("t1");
    api.locked(true);
    api.syncNotifications({ enabled: true, mutedProjects: ["p1"] });
    expect(sent).toEqual([
      ["moonagentic.notice.show", notice],
      ["moonagentic.notice.close", "t1"],
      ["moonagentic.interface.locked", true],
      ["moonagentic.notice.prefs", { enabled: true, mutedProjects: ["p1"] }],
    ]);

    // Inbound channels ignore invalid payload types, replay lastVisible, and unsubscribe cleanly.
    const emit = (channel: string, payload: unknown) => {
      for (const fn of handlers.get(channel) ?? []) fn({}, payload);
    };
    const power: string[] = [];
    const offPower = api.onPower((phase) => power.push(phase));
    emit("moonagentic.power", "suspend");
    emit("moonagentic.power", "anything");
    emit("moonagentic.power", "resume");
    offPower();
    emit("moonagentic.power", "suspend");
    expect(power).toEqual(["suspend", "resume"]);
    const seenOpen: string[] = [];
    const offOpen = api.onOpen((id) => seenOpen.push(id));
    emit("moonagentic.open", 42);
    emit("moonagentic.open", "thread-1");
    offOpen();
    emit("moonagentic.open", "thread-2");
    expect(seenOpen).toEqual(["thread-1"]);

    emit("moonagentic.visible", "not-a-bool");
    emit("moonagentic.visible", false);
    const seenVis: boolean[] = [];
    const offVis = api.onVisible((v) => seenVis.push(v));
    emit("moonagentic.visible", true);
    offVis();
    emit("moonagentic.visible", false);
    expect(seenVis).toEqual([false, true]);
  });
});
