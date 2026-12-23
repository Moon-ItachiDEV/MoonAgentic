import { settingsText } from "./i18n/messages/settings.ts";
/** A distinct random salt per encrypted local copy. No phrase or derived key is persisted. */
export async function phraseKey(phrase: string, salt: Uint8Array<ArrayBuffer>) {
  if (phrase.trim().length < 12 || phrase.length > 256)
    throw Error(settingsText("choosePassphrase12256Characters"));
  const encoder = new TextEncoder();
  const secret = await crypto.subtle.importKey("raw", encoder.encode(phrase), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt },
    secret,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
