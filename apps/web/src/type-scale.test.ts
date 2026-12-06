// Audit M4: the type was spread over 19 sizes, then 26, from 8 to 44 px, in 6 weights.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dir = new URL("./v2/", import.meta.url);
const css = readdirSync(dir)
  .filter((name) => name.endsWith(".css"))
  .map((name) => readFileSync(new URL(name, dir), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""))
  .join("\n");

/** The sizes of the scale written down in tokens.css. */
const SCALE = [11, 12, 13, 14, 15, 16, 17, 18, 20, 22, 24, 28, 30, 40];
const WEIGHTS = [400, 500, 600];
const collect = (...res: RegExp[]) =>
  new Set(res.flatMap((re) => [...css.matchAll(re)].map((m) => Number(m[1]))));

describe("the type scale", () => {
  it("uses only the scale's sizes and three weights", () => {
    const sizes = collect(
      /font-size:\s*([\d.]+)px/g,
      /(?<![-\w])font:\s*(?:normal\s+)?(?:\d{3}\s+)?([\d.]+)px/g,
    );
    expect([...sizes].filter((s) => !SCALE.includes(s)).sort()).toEqual([]);
    expect(sizes.size).toBeLessThanOrEqual(SCALE.length);

    const weights = collect(/font-weight:\s*(\d+)/g, /(?<![-\w])font:\s*(?:normal\s+)?(\d{3})\s/g);
    expect([...weights].filter((w) => !WEIGHTS.includes(w))).toEqual([]);
  });
});
