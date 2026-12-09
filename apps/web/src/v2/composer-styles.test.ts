import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const v2 = (name: string) =>
  readFileSync(new URL(name, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Counts class/attribute/pseudo-class selectors outside `:where(...)` (whose specificity is 0). */
function classSpecificity(selector: string): number {
  const withoutWhere = selector.replace(/:where\([^)]*\)/g, "");
  return (withoutWhere.match(/\.[a-zA-Z_-][\w-]*/g) ?? []).length;
}

describe("composer button cascade", () => {
  it("never overrides `.cmp.open .line .cb { display: none }` from real.css", () => {
    const appCss = v2("./app.css");
    const realCss = v2("./real.css");

    expect(appCss).toMatch(/\.cmp\.open\s+\.line\s+\.cb\s*\{[^}]*display:\s*none/);

    // Every rule in real.css that sets `display` on a `.cb` button must have lower specificity
    // than `.cmp.open .line .cb` (4 classes), otherwise folded-line buttons leak above `.bar`.
    const rules = realCss.matchAll(/([^{}]+)\{([^{}]+)\}/g);
    const offenders: string[] = [];
    for (const [, rawSelectors, body] of rules) {
      if (!rawSelectors || !body || !/(?:^|;)\s*display\s*:\s*(?!none\b)/i.test(body)) continue;
      for (const selector of rawSelectors.split(",").map((s) => s.trim())) {
        if (!/\.cb(?:\b|$)/.test(selector)) continue;
        if (classSpecificity(selector) >= 4) offenders.push(selector);
      }
    }
    expect(offenders).toEqual([]);
  });
});
