import { describe, expect, it } from "vitest";
import {
  isVoiceCancelGuarded,
  joinDictation,
  readResults,
  VOICE_CANCEL_GUARD_MS,
} from "./dictation.ts";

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

  it("guards against residual cancel clicks only within the cooldown window after dictation ends", () => {
    expect(isVoiceCancelGuarded(0, 1_000)).toBe(false);
    expect(isVoiceCancelGuarded(1_000, 1_000)).toBe(true);
    expect(isVoiceCancelGuarded(1_000, 1_000 + VOICE_CANCEL_GUARD_MS - 1)).toBe(true);
    expect(isVoiceCancelGuarded(1_000, 1_000 + VOICE_CANCEL_GUARD_MS)).toBe(false);
    expect(isVoiceCancelGuarded(1_000, 999)).toBe(false);
  });
});
