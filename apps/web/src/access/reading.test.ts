import { it, expect } from "vitest";
import { scalableType } from "../../text-scale.ts";
import { defaults, parseDisplay, displayData, scales } from "./reading.ts";
it("scales typography exactly once, without scaling layout, relative lengths or embedded names", () => {
  for (const [key, value, wanted] of [
    ["font-size", "13.5px", "calc(13.5px * var(--reading-scale, 1))"],
    [
      "font",
      "italic 500 14px/1.35 var(--sans)",
      "italic 500 calc(14px * var(--reading-scale, 1))/1.35 var(--sans)",
    ],
    [
      "font",
      "400 16px/1.5 var(--sans)",
      "400 calc(16px * var(--reading-scale, 1))/1.5 var(--sans)",
    ],
    [
      "font",
      "400 16px/22px var(--sans)",
      "400 calc(16px * var(--reading-scale, 1))/calc(22px * var(--reading-scale, 1)) var(--sans)",
    ],
    [
      "font",
      "500 17.5px/22px var(--sans)",
      "500 calc(17.5px * var(--reading-scale, 1))/calc(22px * var(--reading-scale, 1)) var(--sans)",
    ],
    ["width", "20px", "20px"],
    ["font", "inherit", "inherit"],
    ["font-size", "1.2em", "1.2em"],
    ["line-height", "1.55", "1.55"],
  ] as const) {
    const next = scalableType(key, value);
    expect(next).toBe(wanted);
    expect(scalableType(key, next)).toBe(next);
  }
});
it("only applies known local settings and does not expose arbitrary stored attributes", () => {
  for (const bad of [
    null,
    "",
    "{",
    "[]",
    "false",
    '{"scale":2000,"motion":"allow","density":"none","contrast":"true","extra":9}',
  ])
    expect(parseDisplay(bad)).toEqual(defaults);
  for (const scale of scales) {
    const value = { scale, density: "roomy", motion: "reduce", contrast: true };
    expect(displayData(parseDisplay(JSON.stringify(value)))).toEqual({
      "data-reading": String(scale),
      "data-density": "roomy",
      "data-motion": "reduce",
      "data-contrast": "high",
    });
  }
});
