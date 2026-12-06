import { describe, expect, it } from "vitest";
import { joinDictation, readResults } from "./dictation.ts";

const r = (transcript: string, isFinal: boolean) => ({ isFinal, 0: { transcript } });

describe("dictation", () => {
  it("splits final/interim results and joins heard words onto the composer text", () => {
    const split = readResults([r("Ajoute un test", true), r(" pour le bouton", false)]);
    expect(split).toEqual({ final: "Ajoute un test", interim: "pour le bouton" });
    const joined = readResults([r("Ajoute un test", true), r("pour le bouton", true)]);
    expect(joined).toEqual({ final: "Ajoute un test pour le bouton", interim: "" });

    expect(joinDictation("", { final: "Bonjour", interim: "à tous" })).toBe("Bonjour à tous");
    expect(joinDictation("Corrige", { final: "le bug", interim: "" })).toBe("Corrige le bug");
    expect(joinDictation("Corrige ", { final: "le bug", interim: "" })).toBe("Corrige le bug");
    expect(joinDictation("Corrige", { final: "", interim: " " })).toBe("Corrige");
  });
});
