import { describe, expect, it } from "vitest";
import { modelLabel, modelNameOf } from "./model-label.ts";

const def = (description?: string) => ({
  id: "default",
  name: "Default (recommended)",
  ...(description ? { description } : {}),
});

describe("modelLabel", () => {
  it.each([
    [def("Opus 4.6 · Most capable for complex work"), "Opus 4.6 (par défaut)"],
    [def("Opus 4.6 (1M context) · Most capable for complex work"), "Opus 4.6 (par défaut)"],
    [
      def("Use the default model (currently Sonnet 4.6) · Best for everyday tasks"),
      "Sonnet 4.6 (par défaut)",
    ],
    [def(), "Par défaut"],
    [
      { id: "default", name: "Default", description: "Recommended for everyday coding" },
      "Par défaut",
    ],
    [{ id: "sonnet", name: "Sonnet 4.6 (recommended)" }, "Sonnet 4.6 (recommandé)"],
    [{ id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }, "Gemini 4 Hydrogen"],
    [{ id: "rapide", name: "Démo rapide" }, "Démo rapide"],
  ] as const)("formats %o as %s", (model, expected) => {
    expect(modelLabel(model)).toBe(expected);
  });

  it("looks up by id and falls back to the raw id when unknown", () => {
    const models = [def("Sonnet 5.5 · Everyday")];
    expect(modelNameOf(models, "default")).toBe("Sonnet 5.5 (par défaut)");
    expect(modelNameOf(models, "custom-1")).toBe("custom-1");
    expect(modelNameOf(models, undefined)).toBeUndefined();
  });
});
