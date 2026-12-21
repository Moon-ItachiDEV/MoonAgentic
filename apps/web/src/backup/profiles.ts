import type { Profile } from "./archive.ts";
import { phraseKey } from "../privacy-key.ts";

const database = "moonagentic.read-only-profiles",
  storeName = "profiles";
const encoder = new TextEncoder();
export interface Header {
  id: string;
  at: number;
}
interface Sealed extends Header {
  salt: Uint8Array<ArrayBuffer>;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}
function params({ id, at }: Header, iv: Uint8Array<ArrayBuffer>) {
  return {
    name: "AES-GCM",
    iv,
    additionalData: encoder.encode(JSON.stringify([database, 1, id, at])),
  };
}
export async function seal(profile: Profile, phrase: string, signal: AbortSignal): Promise<Sealed> {
  signal.throwIfAborted();
  const salt = crypto.getRandomValues(new Uint8Array(16)),
    iv = crypto.getRandomValues(new Uint8Array(12));
  const header = { id: crypto.randomUUID(), at: Date.now() };
  const key = await phraseKey(phrase, salt);
  signal.throwIfAborted();
  const plain = encoder.encode(JSON.stringify(profile));
  try {
    const data = await crypto.subtle.encrypt(params(header, iv), key, plain);
    signal.throwIfAborted();
    return { ...header, salt, iv, data };
  } finally {
    plain.fill(0);
  }
}
export async function unseal(row: Sealed, phrase: string): Promise<Profile> {
  try {
    const plain = new Uint8Array(
      await crypto.subtle.decrypt(params(row, row.iv), await phraseKey(phrase, row.salt), row.data),
    );
    try {
      return JSON.parse(new TextDecoder().decode(plain)) as Profile;
    } finally {
      plain.fill(0);
    }
  } catch {
    throw Error("Phrase incorrecte ou profil endommagé.");
  }
}
/** Add-only commits. An abort rolls back the one transaction including the list entry. */
function access<T>(
  write: boolean,
  action: (store: IDBObjectStore, done: (result: T) => void) => void,
  signal?: AbortSignal,
  allowed?: () => boolean,
) {
  return new Promise<T>((resolve, reject) => {
    const db = indexedDB.open(database, 1);
    let blocked = false;
    db.onerror = () => reject(Error("Stockage de cet appareil indisponible."));
    db.onblocked = () => {
      blocked = true;
      reject(Error("Stockage occupé dans une autre fenêtre."));
    };
    db.onupgradeneeded = () =>
      db.result.createObjectStore(storeName, { keyPath: "id" }).createIndex("time", "at");
    db.onsuccess = () => {
      const conn = db.result;
      try {
        if (blocked) return;
        signal?.throwIfAborted();
        if (allowed && !allowed()) throw Error("Profil indisponible. Recommence la simulation.");
        const tx = conn.transaction(storeName, write ? "readwrite" : "readonly");
        let result: T;
        const cancel = () => {
          try {
            tx.abort();
          } catch {
            /* A completed commit cannot be cancelled. */
          }
        };
        const clean = () => signal?.removeEventListener("abort", cancel);
        signal?.addEventListener("abort", cancel, { once: true });
        tx.oncomplete = () => {
          clean();
          resolve(result);
        };
        tx.onabort = () => {
          clean();
          reject(signal?.reason ?? Error("Import annulé ou stockage plein."));
        };
        action(tx.objectStore(storeName), (value) => {
          result = value;
        });
      } catch (e) {
        reject(e);
      } finally {
        conn.close();
      }
    };
  });
}
export function listProfiles() {
  return access<Header[]>(false, (store, done) => {
    const rows: Header[] = [];
    // Do not load encrypted payloads to build the list.
    const cursor = store.index("time").openKeyCursor();
    cursor.onsuccess = () => {
      const entry = cursor.result;
      if (!entry) {
        done(rows.sort((a, b) => b.at - a.at));
        return;
      }
      rows.push({ id: String(entry.primaryKey), at: Number(entry.key) });
      entry.continue();
    };
  });
}
export async function openProfile(id: string, phrase: string) {
  const row = await access<Sealed | undefined>(false, (store, done) => {
    const get = store.get(id);
    get.onsuccess = () => done(get.result);
  });
  if (!row) throw Error("Ce profil n’existe plus sur cet appareil.");
  return unseal(row, phrase);
}
export async function commitProfile(
  profile: Profile,
  phrase: string,
  signal: AbortSignal,
  allowed: () => boolean,
) {
  const sealed = await seal(profile, phrase, signal);
  return access<Header>(
    true,
    (store, done) => {
      store.add(sealed);
      done({ id: sealed.id, at: sealed.at });
    },
    signal,
    allowed,
  );
}
export function removeProfile(id: string, signal: AbortSignal) {
  return access<void>(
    true,
    (store, done) => {
      store.delete(id);
      done();
    },
    signal,
  );
}
export function purgeProfiles(): void {
  try {
    if (typeof indexedDB !== "undefined") indexedDB.deleteDatabase(database);
  } catch {
    /* Storage unavailable */
  }
}
