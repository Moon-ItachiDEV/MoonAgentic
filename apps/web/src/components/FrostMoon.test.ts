import { describe, expect, it } from "vitest";
import { computeEyePose, type FrostMoonState, restLife } from "./FrostMoon.tsx";

const RESTING: FrostMoonState[] = ["repos", "termine", "erreur"];
const WORKING: FrostMoonState[] = [
  "pense",
  "cherche",
  "lit",
  "ecrit",
  "tests",
  "travaille",
  "file",
];

describe("une lune au repos", () => {
  it("spaces resting animations, distinguishes repos/termine/erreur, starts smoothly, and animates working states continuously", () => {
    for (const state of RESTING) {
      const life = restLife(state)!;
      expect(life.move[0]).toBeGreaterThanOrEqual(3000);
      expect(life.move[1]).toBeGreaterThan(life.move[0]);
      expect(life.burst * 1000).toBeLessThan(life.move[0] / 2);
      if (life.blink) expect(life.blink[0]).toBeGreaterThanOrEqual(2000);
    }
    expect(restLife("repos")).toMatchObject({ blink: [2400, 5500], burst: 0 });
    const done = restLife("termine")!;
    expect(done.blink).toBeNull();
    expect(done.burst).toBeGreaterThan(0);
    const err = restLife("erreur")!;
    expect(err.blink).not.toBeNull();
    expect(err.burst).toBeGreaterThan(0);

    for (const state of ["termine", "erreur"] as const) {
      expect(computeEyePose(state, 0)).toMatchObject({ gx: 0, tilt: 0, jitterX: 0 });
    }
    expect(Math.abs(computeEyePose("erreur", err.burst).jitterX)).toBeLessThan(1);
    for (const state of WORKING) expect(restLife(state)).toBeNull();
  });
});
