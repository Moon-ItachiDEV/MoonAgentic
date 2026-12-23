import { appText } from "./i18n/messages/app.ts";
/** Dictation: the browser's own speech recognition, with the microphone's real level. */

/** The part of the Web Speech API the composer uses; not in TypeScript's DOM types yet. */
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
interface RecognitionEvent {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
}
type RecognitionClass = new () => Recognition;

function recognitionClass(): RecognitionClass | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as {
    SpeechRecognition?: RecognitionClass;
    webkitSpeechRecognition?: RecognitionClass;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

/** True when this browser can turn speech into text (Chrome, Edge, Safari). */
export function dictationSupported(): boolean {
  // Over plain HTTP on the network, Chrome lists the API but refuses the microphone.
  return typeof window !== "undefined" && window.isSecureContext && !!recognitionClass();
}

/** On a phone, a second hold on the microphone can cut speech recognition: no level there. */
function levelSafe(): boolean {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return !/Android|iPhone|iPad|Mobile/i.test(ua);
}

/** What was said so far: the sentences settled, then the words still being heard. */
export interface Heard {
  final: string;
  interim: string;
}

/**
 * Cooldown after voice dictation ends during which the turn-stop button (which takes the
 * same slot as « Terminer la dictée ») ignores residual clicks or late taps.
 */
export const VOICE_CANCEL_GUARD_MS = 650;

/** True when `now` is still within the post-dictation anti-click guard window. */
export function isVoiceCancelGuarded(endedAt: number, now = Date.now()): boolean {
  return endedAt > 0 && now >= endedAt && now - endedAt < VOICE_CANCEL_GUARD_MS;
}

/**
 * How long a recognizer asked to stop is given to hand over its last words and say it is over.
 * An iPhone's sometimes never says so: the dictation then ends without it, and the composer
 * is not left listening for ever with no way out.
 */
export const STOP_WAIT_MS = 1200;

/** Puts the dictated words after what was already typed, with one space between. */
export function joinDictation(typed: string, heard: Heard): string {
  const said = `${heard.final} ${heard.interim}`.replace(/\s+/g, " ").trim();
  if (!said) return typed;
  if (!typed.trim()) return said;
  return /\s$/.test(typed) ? typed + said : `${typed} ${said}`;
}

/** Reads every result the recognizer holds, settled ones first. */
export function readResults(results: RecognitionEvent["results"]): Heard {
  // Some browsers start a new segment without a space: segments are joined with one.
  const final: string[] = [];
  const interim: string[] = [];
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const said = r?.[0].transcript.trim();
    if (!r || !said) continue;
    (r.isFinal ? final : interim).push(said);
  }
  return { final: final.join(" "), interim: interim.join(" ") };
}

const ERRORS: Record<string, string> = {
  get "not-allowed"() {
    return appText("microphoneBlockedAllowPageBrowser");
  },
  get "service-not-allowed"() {
    return appText("microphoneBlockedAllowPageBrowser");
  },
  get "audio-capture"() {
    return appText("noMicrophoneFound");
  },
  get network() {
    return appText("dictationNeedsInternetBrowserTranscribes");
  },
};

export interface Dictation {
  /** Ends listening and keeps what was heard. */
  stop(): void;
  /** Ends listening and drops what was heard. */
  cancel(): void;
  /**
   * The composer goes away (its thread is left): listening ends now. What was heard is kept
   * only if the user had already asked to stop and keep it; else it is dropped, as cancelled.
   */
  dispose(): void;
}

/**
 * Starts listening. `onHeard` gets the whole text heard so far, `onLevel` the microphone's
 * loudness from 0 to 1 (when the browser lends the microphone twice), `onEnd` once it is over.
 */
export function startDictation(handlers: {
  onHeard: (heard: Heard) => void;
  onLevel: (level: number) => void;
  /** `heard` is the last text heard, read here so the last words before the end count. */
  onEnd: (kept: boolean, heard: Heard, error?: string) => void;
}): Dictation | undefined {
  const Class = recognitionClass();
  if (!Class) return undefined;
  const recognition = new Class();
  recognition.lang = navigator.language || "fr-FR";
  recognition.continuous = true;
  recognition.interimResults = true;

  let kept = true;
  let error: string | undefined;
  let ended = false;
  let stream: MediaStream | undefined;
  let audio: AudioContext | undefined;
  let frame = 0;
  let heard: Heard = { final: "", interim: "" };

  const release = () => {
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach((t) => t.stop());
    void audio?.close().catch(() => undefined);
  };

  let stopWait: ReturnType<typeof setTimeout> | undefined;
  /** Over, once: on the browser's word, or without it when it was asked and says nothing. */
  const finish = () => {
    if (ended) return;
    ended = true;
    clearTimeout(stopWait);
    release();
    handlers.onEnd(kept && !error, heard, error);
  };
  /** Asks the recognizer to end; one that refuses (it never started) is over all the same. */
  const ask = (how: "stop" | "abort") => {
    try {
      recognition[how]();
    } catch {
      finish();
    }
  };

  recognition.onresult = (event) => {
    // Words that come after the end are of no dictation any more.
    if (ended) return;
    heard = readResults(event.results);
    handlers.onHeard(heard);
  };
  recognition.onerror = (event) => {
    if (event.error === "aborted" || event.error === "no-speech") return;
    error = ERRORS[event.error] ?? appText("dictationStopped", event.error);
  };
  recognition.onend = finish;
  try {
    recognition.start();
  } catch {
    return undefined;
  }

  // The level only draws the waveform: dictation works without it.
  if (levelSafe())
    navigator.mediaDevices
      ?.getUserMedia({ audio: true })
      .then((s) => {
        if (ended) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        audio = new AudioContext();
        const analyser = audio.createAnalyser();
        analyser.fftSize = 512;
        audio.createMediaStreamSource(s).connect(analyser);
        const data = new Uint8Array(analyser.fftSize);
        const tick = () => {
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (const v of data) sum += ((v - 128) / 128) ** 2;
          handlers.onLevel(Math.min(1, Math.sqrt(sum / data.length) * 4));
          frame = requestAnimationFrame(tick);
        };
        tick();
      })
      .catch(() => undefined);

  return {
    stop: () => {
      if (ended) return;
      ask("stop");
      // Its last words may still come: it is waited for a moment, never for ever.
      if (!ended && stopWait === undefined) {
        stopWait = setTimeout(() => {
          finish();
          ask("abort");
        }, STOP_WAIT_MS);
      }
    },
    cancel: () => {
      if (ended) return;
      // Given up by the user, even in the moment a stop waits for the last words.
      kept = false;
      ask("abort");
      finish();
    },
    dispose: () => {
      if (ended) return;
      // Nobody gave up words already asked to be kept: only a dictation still listening is dropped.
      if (stopWait === undefined) kept = false;
      ask("abort");
      finish();
    },
  };
}
