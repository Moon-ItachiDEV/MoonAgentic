import { describe, expect, it } from "vitest";
import { keptUntil } from "./ArtifactThumb.tsx";
import { inlineNext } from "./Artifacts.tsx";

describe("inlineNext", () => {
  it("runs the page only once tapped, from the place it waits in", () => {
    expect(inlineNext("idle", "tap")).toBe("running");
    expect(inlineNext("folded", "tap")).toBe("folded");
    expect(inlineNext("running", "tap")).toBe("running");
  });

  it("unfolds to the place it waits in, not to the page running", () => {
    expect(inlineNext("folded", "unfold")).toBe("idle");
    expect(inlineNext("running", "fold")).toBe("folded");
    expect(inlineNext("idle", "fold")).toBe("folded");
  });

  it("stops a page gone far out of sight, and leaves the others as they are", () => {
    expect(inlineNext("running", "away")).toBe("idle");
    expect(inlineNext("idle", "away")).toBe("idle");
    expect(inlineNext("folded", "away")).toBe("folded");
  });
});

describe("keptUntil", () => {
  const minute = 60_000;

  it("keeps an address five minutes of the ten it works", () => {
    expect(keptUntil(1_000_000, 1_000_000 + 10 * minute)).toBe(1_000_000 + 5 * minute);
  });

  it("never keeps one past a minute before the end it was given", () => {
    expect(keptUntil(1_000_000, 1_000_000 + 3 * minute)).toBe(1_000_000 + 2 * minute);
  });

  it("keeps none when this device's clock is ahead of the computer's", () => {
    expect(keptUntil(1_000_000 + 20 * minute, 1_000_000 + 10 * minute)).toBe(
      1_000_000 + 20 * minute,
    );
  });
});
