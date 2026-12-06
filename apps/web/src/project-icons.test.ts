import { MAX_PROJECT_ICON } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as PI from "./project-icons.ts";

describe("project icons", () => {
  it("validates sprite/icon names, parses icon keys, and searches by French or raw name", () => {
    const names = Object.keys(PI.PROJECT_ICONS);
    expect(names.length).toBeGreaterThanOrEqual(100);
    for (const name of names) {
      expect((PI.PROJECT_ICON_PREFIX + name).length).toBeLessThanOrEqual(MAX_PROJECT_ICON);
      expect(name).toMatch(/^[a-z0-9]+$/);
    }
    expect(PI.PROJECT_SPRITE.match(/<symbol /g)).toHaveLength(names.length);

    expect(PI.projectIconName("i:rocket")).toBe("rocket");
    for (const bad of ["i:nothing", "i:toString", "🚀", "AB", undefined])
      expect(PI.projectIconName(bad)).toBeUndefined();

    expect(PI.findProjectIcons("cle")).toContain("key");
    expect(PI.findProjectIcons("Fusée")).toEqual(["rocket"]);
    expect(PI.findProjectIcons("database")).toContain("database");
    expect(PI.findProjectIcons("  ")).toHaveLength(names.length);
    expect(PI.findProjectIcons("zzz")).toEqual([]);
  });
});
