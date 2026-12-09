import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isVoiceCancelGuarded,
  joinDictation,
  readResults,
  startDictation,
  STOP_WAIT_MS,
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

/**
 * A recognizer as an iPhone's can be: it hears, then says nothing more, whatever it is asked.
 * `answers` makes it say « end » when stopped, as browsers usually do.
 */
function fakeRecognizer(answers: boolean) {
  const asked: string[] = [];
  const made: Recognizer[] = [];
  class Recognizer {
    lang = "";
    continuous = false;
    interimResults = false;
    onresult: ((event: unknown) => void) | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;
    constructor() {
      made.push(this);
    }
    start() {}
    stop() {
      asked.push("stop");
      if (answers) this.onend?.();
    }
    abort() {
      asked.push("abort");
      if (answers) this.onend?.();
    }
  }
  vi.stubGlobal("window", { SpeechRecognition: Recognizer });
  vi.stubGlobal("navigator", { language: "fr-FR", userAgent: "iPhone" });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  return {
    asked,
    hear: (words: string, isFinal: boolean) =>
      made.at(-1)?.onresult?.({ resultIndex: 0, results: [{ isFinal, 0: { transcript: words } }] }),
    end: () => made.at(-1)?.onend?.(),
  };
}

describe("a dictation the browser never says is over", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const listen = () => {
    const ends: [boolean, string, string | undefined][] = [];
    const dictation = startDictation({
      onHeard: () => undefined,
      onLevel: () => undefined,
      onEnd: (kept, heard, error) => ends.push([kept, joinDictation("", heard), error]),
    });
    return { dictation: dictation!, ends };
  };

  it("ends by itself once stopped, and keeps what was heard", () => {
    vi.useFakeTimers();
    const recognizer = fakeRecognizer(false);
    const { dictation, ends } = listen();
    recognizer.hear("relis tout le projet", false);
    dictation.stop();
    expect(recognizer.asked).toEqual(["stop"]);
    // The browser is given a moment to hand over its last words.
    expect(ends).toEqual([]);
    vi.advanceTimersByTime(STOP_WAIT_MS);
    expect(ends).toEqual([[true, "relis tout le projet", undefined]]);
    // A second press, or an « end » that comes at last, ends nothing twice.
    dictation.stop();
    recognizer.end();
    vi.advanceTimersByTime(STOP_WAIT_MS);
    expect(ends).toHaveLength(1);
  });

  it("is dropped at once when cancelled", () => {
    const recognizer = fakeRecognizer(false);
    const { dictation, ends } = listen();
    recognizer.hear("non rien", true);
    dictation.cancel();
    expect(recognizer.asked).toEqual(["abort"]);
    expect(ends).toEqual([[false, "non rien", undefined]]);
  });

  it("drops the words when cancelled, even after it was stopped", () => {
    vi.useFakeTimers();
    const recognizer = fakeRecognizer(false);
    const { dictation, ends } = listen();
    recognizer.hear("finalement non", false);
    dictation.stop();
    // « Annuler » or Escape while the tray still shows: the user gives the words up.
    vi.advanceTimersByTime(STOP_WAIT_MS / 2);
    dictation.cancel();
    expect(ends).toEqual([[false, "finalement non", undefined]]);
    vi.advanceTimersByTime(STOP_WAIT_MS);
    expect(ends).toHaveLength(1);
  });

  it("keeps the words of a stopped dictation whose composer goes away", () => {
    vi.useFakeTimers();
    const recognizer = fakeRecognizer(false);
    const { dictation, ends } = listen();
    recognizer.hear("garde ces mots", false);
    dictation.stop();
    // The thread is left before the recognizer answered: nobody gave the words up.
    vi.advanceTimersByTime(STOP_WAIT_MS / 2);
    dictation.dispose();
    expect(recognizer.asked).toEqual(["stop", "abort"]);
    expect(ends).toEqual([[true, "garde ces mots", undefined]]);
    vi.advanceTimersByTime(STOP_WAIT_MS);
    expect(ends).toHaveLength(1);
  });

  it("drops the words of a dictation still listening when its composer goes away", () => {
    const recognizer = fakeRecognizer(false);
    const { dictation, ends } = listen();
    recognizer.hear("pas fini", false);
    dictation.dispose();
    expect(ends).toEqual([[false, "pas fini", undefined]]);
  });

  it("still ends on the browser's word, before the wait is over", () => {
    vi.useFakeTimers();
    const recognizer = fakeRecognizer(true);
    const { dictation, ends } = listen();
    recognizer.hear("bonjour", true);
    dictation.stop();
    expect(ends).toEqual([[true, "bonjour", undefined]]);
    vi.advanceTimersByTime(STOP_WAIT_MS);
    expect(ends).toHaveLength(1);
  });

  it("ends when the recognizer refuses to be stopped", () => {
    const recognizer = fakeRecognizer(false);
    const { dictation, ends } = listen();
    const refuse = () => {
      throw new Error("InvalidStateError");
    };
    (
      window as unknown as { SpeechRecognition: { prototype: { stop: () => void } } }
    ).SpeechRecognition.prototype.stop = refuse;
    recognizer.hear("un mot", true);
    dictation.stop();
    expect(ends).toEqual([[true, "un mot", undefined]]);
  });
});
