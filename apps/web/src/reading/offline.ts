import { readingText } from "../i18n/messages/reading.ts";
import { phraseKey } from "../privacy-key.ts";
import { revision } from "./notes.ts";

export const offlinePrefix = "moonagentic.offline.";
export const shellName = "moonagentic-reader-v1";
export const shelf = "/lecture.html";
const encoder = new TextEncoder();
const encode = (buf: Uint8Array) => {
  let s = "";
  for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192));
  return btoa(s);
};
export async function sealReport(
  source: { projectId: string; title: string; body: string },
  phrase: string,
  minutes: number,
  at = Date.now(),
) {
  if (phrase.trim().length < 12 || phrase.length > 256)
    throw new Error(readingText("choosePassword"));
  if (![15, 60, 240, 480].includes(minutes)) throw new Error(readingText("invalidExpiry"));
  const bytes = encoder.encode(JSON.stringify({ title: source.title, body: source.body }));
  if (bytes.byteLength > 512 * 1024) throw new Error(readingText("tooLarge"));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await phraseKey(phrase, salt);
  const header = {
    v: 1,
    id: crypto.randomUUID(),
    scope: await revision(source.projectId),
    at,
    until: at + minutes * 60000,
  };
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(JSON.stringify(header)) },
    key,
    bytes,
  );
  bytes.fill(0);
  return { ...header, salt: encode(salt), iv: encode(iv), data: encode(new Uint8Array(data)) };
}
export function purgeReports(allowed?: ReadonlySet<string>, now = Date.now()) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (!k?.startsWith(offlinePrefix)) continue;
      try {
        const meta = JSON.parse(localStorage.getItem(k) ?? "null");
        if (
          meta.v === 1 &&
          k === offlinePrefix + meta.id &&
          meta.until > now &&
          meta.at <= now &&
          meta.until - meta.at <= 8 * 3600000 &&
          (!allowed || allowed.has(meta.scope))
        )
          continue;
      } catch {
        /* discard unusable copies */
      }
      localStorage.removeItem(k);
    }
  } catch {
    /* unavailable on devices without local storage */
  }
}
export async function retainReports(ids: string[], current: () => boolean) {
  const hashes = new Set(await Promise.all(ids.map(revision)));
  if (current()) purgeReports(hashes);
}
