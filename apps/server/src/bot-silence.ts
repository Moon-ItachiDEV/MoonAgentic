// When a routine chose to say nothing. Hermes holds such an answer back from Discord; it is held
// back from the bot's conversation by the same rule, Hermes's own for its routines
// (gateway/response_filters.py, `is_autonomous_silence_response`, as of Hermes 0.23.4): a marker
// that is the whole answer, its first or its last line, or « [SILENT] » opening it before a short
// note. A marker in the middle of a sentence is something said, and is brought.

/** What a model answers when it has nothing to say, as Hermes knows them. */
const MARKERS = new Set([
  "[SILENT]",
  "SILENT",
  "NO_REPLY",
  "NO REPLY",
  "[静默]",
  "静默",
  "[沉默]",
  "沉默",
  "[审核]",
  "审核",
]);
const BRACKETED = [...MARKERS].filter((marker) => marker.startsWith("["));
/** Longer than any marker, even with stray punctuation around it. */
const MARKER_MAX = 64;

/** Without what is not seen: zero-width spaces and joiners, marks of direction. */
const visible = (text: string) => text.replace(/\p{Cf}/gu, "");

/** In capitals, one space between its words, none inside its brackets. */
const canonical = (text: string) =>
  visible(text)
    .trim()
    .toUpperCase()
    .split(/\s+/)
    .join(" ")
    .replace(/\[\s+/g, "[")
    .replace(/\s+\]/g, "]");

/** Without the punctuation at its ends, the brackets kept: « *NO_REPLY*. ». */
const bare = (text: string) =>
  text
    .replace(/^[^\P{P}[\]]+/u, "")
    .replace(/[^\P{P}[\]]+$/u, "")
    .trim();

/** A short answer that is a marker and nothing else. */
function isMarker(answer: string): boolean {
  const text = answer.trim();
  if (!text || text.length > MARKER_MAX) return false;
  return [text, bare(text)].some((form) => MARKERS.has(canonical(form)));
}

/** Out of the code fence around the whole of it, then out of its backticks. */
function unwrapped(text: string): string {
  let t = text.trim();
  if (t.startsWith("```") && t.endsWith("```") && t.length >= 6) {
    let inner = t.slice(3, -3);
    const line = inner.indexOf("\n");
    if (line >= 0) inner = inner.slice(line + 1);
    t = inner.trim();
  }
  while (t.length >= 2 && t.startsWith("`") && t.endsWith("`")) {
    t = t.replace(/^`+|`+$/g, "").trim();
  }
  return t;
}

/** What the code span opening the answer holds, when it opens with one on its line. */
function opening(text: string): string {
  if (!text.startsWith("`")) return text;
  const run = text.length - text.replace(/^`+/, "").length;
  const close = text.indexOf("`".repeat(run), run);
  if (close === -1) return text;
  const held = text.slice(run, close);
  return held.includes("\n") ? text : held.trim();
}

/** One letter dropped, added, replaced or swapped with its neighbour, at most. */
function oneSlipFrom(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const differ = [...a].flatMap((letter, i) => (letter === b[i] ? [] : [i]));
    if (differ.length <= 1) return true;
    const [i, j] = differ as [number, number];
    return differ.length === 2 && j === i + 1 && a[i] === b[j] && a[j] === b[i];
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return [...long].some((_, i) => long.slice(0, i) + long.slice(i + 1) === short);
}

/**
 * The whole answer is « [SILENT] » damaged on its way or mistyped: « [SLENT] », « [ SILENT ] »,
 * or cut short (« [ », « [SIL »). « [URGENT] » is not, nor a damaged marker before other words.
 */
function damagedMarker(answer: string): boolean {
  const form = bare(unwrapped(visible(answer).normalize("NFKC").toLowerCase()));
  if (form.length > MARKER_MAX) return false;
  const shape = /^\[\s*([^\s[\]]*)\s*(\]?)$/.exec(form);
  if (!shape) return false;
  const letters = shape[1] ?? "";
  return (!shape[2] && "silent".startsWith(letters)) || oneSlipFrom(letters, "silent");
}

/** True when the answer of a routine says, as Hermes reads it, that there is nothing to say. */
export function saysNothing(answer: string): boolean {
  const text = visible(answer).trim();
  if (!text) return false;
  const lines = text.split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/).filter((l) => l.trim());
  const opens = canonical(opening(text));
  return (
    BRACKETED.some((marker) => opens.startsWith(marker)) ||
    damagedMarker(text) ||
    [text, lines[0]!, lines.at(-1)!].some((part) => isMarker(part) || isMarker(unwrapped(part)))
  );
}
