import { mkdirSync, mkdtempSync, readdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_MUTED_PROJECTS as interfaceLimit } from "../../../packages/protocol/src/notification-settings.ts";
import { MAX_MUTED_PROJECTS, readNotificationPrefs } from "../src/notices.ts";
import { DEFAULTS, readSettings, writeSettings } from "../src/settings.ts";

describe("desktop settings on disk and over IPC", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "moon-settings-"));
    file = path.join(dir, "settings.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("uses the same project limit as the interface and Web Push", () => {
    expect(MAX_MUTED_PROJECTS).toBe(interfaceLimit);
  });

  it.each([499, 500, 501, 600, MAX_MUTED_PROJECTS])("keeps all %i muted projects", (count) => {
    const ids = Array.from({ length: count }, (_, n) => "project-" + n);
    const prefs = readNotificationPrefs({ enabled: true, mutedProjects: ids });
    expect(prefs).toEqual({ enabled: true, mutedProjects: ids });
    expect(
      writeSettings(file, {
        ...DEFAULTS,
        notificationsEnabled: true,
        mutedProjects: prefs?.mutedProjects,
      }),
    ).toBe(true);
    expect(readSettings(file).mutedProjects).toEqual(ids);
  });

  it("suspends background alerts on an oversized list from either source", () => {
    const ids = Array.from({ length: MAX_MUTED_PROJECTS + 1 }, (_, n) => "project-" + n);
    expect(readNotificationPrefs({ enabled: true, mutedProjects: ids })).toEqual({
      enabled: false,
      mutedProjects: [],
      mutedOverflow: true,
    });
    writeFileSync(
      file,
      JSON.stringify({ ...DEFAULTS, notificationsEnabled: true, mutedProjects: ids }),
    );
    const saved = readSettings(file);
    expect(saved).toEqual({
      ...DEFAULTS,
      notificationsEnabled: false,
      mutedProjects: [],
      mutedOverflow: true,
    });
    expect(writeSettings(file, saved)).toBe(true);
    expect(readSettings(file)).toEqual(saved);
  });

  it("reports failed replacement, removes temporary files and permits a retry", () => {
    mkdirSync(file);
    const settings = { ...DEFAULTS, preventSleep: false };
    expect(writeSettings(file, settings)).toBe(false);
    expect(readdirSync(dir)).toEqual(["settings.json"]);
    rmdirSync(file);
    expect(writeSettings(file, settings)).toBe(true);
    expect(readSettings(file)).toEqual(settings);
    expect(readdirSync(dir)).toEqual(["settings.json"]);
  });
});
