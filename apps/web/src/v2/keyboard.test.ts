import { describe, expect, it } from "vitest";
import { keyboardOf } from "./keyboard.ts";

// An iPhone 852 points tall, as in the recording the work started from.
const page = { height: 852, visible: 852, offsetTop: 0, scale: 1 };

describe("keyboardOf", () => {
  it.each([
    ["whole page", {}, null],
    ["browser bar only", { visible: 852 - 50 }, null],
    ["keyboard at bottom", { visible: 466 }, { height: 386, top: 0, inset: 386 }],
    ["page pushed up", { visible: 466, offsetTop: 200 }, { height: 386, top: 200, inset: 186 }],
    [
      "pushed past keyboard",
      { visible: 466, offsetTop: 430 },
      { height: 386, top: 430, inset: -44 },
    ],
    ["iOS 26 pushed flush", { visible: 428, offsetTop: 424 }, { height: 424, top: 424, inset: 0 }],
    ["pinch-zoomed", { visible: 426, offsetTop: 120, scale: 2 }, null],
    ["fractional display", { visible: 465.6, offsetTop: 0.4 }, { height: 386, top: 0, inset: 386 }],
  ] as const)("%s", (_label, patch, expected) => {
    expect(keyboardOf({ ...page, ...patch })).toEqual(expected);
  });
});
