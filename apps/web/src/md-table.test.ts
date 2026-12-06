import { describe, expect, it } from "vitest";
import { isFigure } from "./md-table.ts";

const check = (want: boolean, ...cases: string[]) =>
  cases.forEach((t) => expect(isFigure(t), t).toBe(want));

describe("isFigure", () => {
  it("accepts figures with units and leaves words and sentences", () => {
    check(true, "66,2 ms", "0,3 ms", "220×", "45,8×", "-18 %", "~1 800 ms", "12", "3,5 Mo/s");
    check(true, "+4", ".5 s");
    check(false, "", "ms", "le point d'entrée", "12 projets Git", "v0.1.28", "app.ts", "2 sur 5");
    check(false, "1 800 fichiers ignorés");
  });
});
