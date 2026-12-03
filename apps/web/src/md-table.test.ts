import { describe, expect, it } from "vitest";
import { isFigure } from "./md-table.ts";

describe("isFigure", () => {
  it("takes a figure with its unit", () => {
    for (const text of [
      "66,2 ms",
      "0,3 ms",
      "220×",
      "45,8×",
      "-18 %",
      "~1 800 ms",
      "12",
      "3,5 Mo/s",
      "+4",
      ".5 s",
    ]) {
      expect(isFigure(text), text).toBe(true);
    }
  });
  it("leaves words and sentences", () => {
    for (const text of [
      "",
      "ms",
      "le point d'entrée",
      "12 projets Git",
      "v0.1.28",
      "app.ts",
      "2 sur 5",
      "1 800 fichiers ignorés",
    ]) {
      expect(isFigure(text), text).toBe(false);
    }
  });
});
