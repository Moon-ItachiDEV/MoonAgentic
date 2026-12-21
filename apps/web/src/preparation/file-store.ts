// An opt-in IndexedDB outbox. Opening the app can expire local bytes but never starts a transfer.
const DB = "moonagentic.local-media";
const STORE = "pending";
const HAS_PENDING_KEY = "moonagentic.hasPendingMedia";
export const LOCAL_LIMIT = 100 * 1024 * 1024;
const TTL = 24 * 3600000;
export function hasPendingMedia(): boolean {
  try {
    return localStorage.getItem(HAS_PENDING_KEY) === "1";
  } catch {
    return false;
  }
}
const setPendingHint = (has: boolean) => {
  try {
    if (has) localStorage.setItem(HAS_PENDING_KEY, "1");
    else localStorage.removeItem(HAS_PENDING_KEY);
  } catch {
    /* Storage unavailable */
  }
};
export interface PendingFile {
  key: string;
  target: string;
  name: string;
  created: number;
  expires: number;
  digest: string;
  blob?: Blob;
}
export async function hash(bytes: ArrayBuffer) {
  if (!globalThis.crypto?.subtle)
    throw new Error("Cette file nécessite une connexion sécurisée ou localhost.");
  const output = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(output), (b) => b.toString(16).padStart(2, "0")).join("");
}
export function localTarget(token: string, projectId: string, threadId?: string) {
  return hash(new TextEncoder().encode(JSON.stringify([token, projectId, threadId])).buffer);
}

function transaction<T>(change: (rows: PendingFile[], store: IDBObjectStore) => T): Promise<T> {
  return new Promise((resolve, reject) => {
    const db = indexedDB.open(DB, 1);
    db.onupgradeneeded = () => db.result.createObjectStore(STORE, { keyPath: "key" });
    db.onerror = () => reject(db.error);
    db.onblocked = () => reject(new Error("Stockage occupé dans une autre fenêtre."));
    db.onsuccess = () => {
      const conn = db.result;
      let output: T;
      let error: unknown;
      try {
        const tx = conn.transaction(STORE, "readwrite");
        tx.oncomplete = () => resolve(output);
        tx.onabort = () => reject(error ?? new Error("Stockage local indisponible ou plein."));
        const store = tx.objectStore(STORE);
        const request = store.getAll();
        request.onsuccess = () => {
          try {
            const fresh: PendingFile[] = [];
            const now = Date.now();
            for (const row of request.result as PendingFile[]) {
              if (!Number.isFinite(row.expires) || row.expires + TTL <= now) {
                store.delete(row.key);
                continue;
              }
              if (row.expires <= now && row.blob) {
                delete row.blob;
                row.digest = "";
                row.name = "Pièce expirée";
                store.put(row);
              }
              fresh.push(row);
            }
            if (!fresh.length) setPendingHint(false);
            output = change(fresh, store);
          } catch (e) {
            error = e;
            tx.abort();
          }
        };
      } catch (e) {
        reject(e);
      } finally {
        conn.close();
      }
    };
  });
}
const used = (rows: PendingFile[]) => rows.reduce((n, row) => n + (row.blob?.size ?? 0), 0);

export function pendingFiles(target: string) {
  return transaction((rows) => ({
    bytes: used(rows),
    files: rows.filter((row) => row.target === target).sort((a, b) => a.created - b.created),
  }));
}

export async function keepFile(
  target: string,
  key: string,
  name: string,
  blob: Blob,
  signal: AbortSignal,
) {
  const digest = await hash(await blob.arrayBuffer());
  return transaction((rows, store) => {
    if (signal.aborted) throw new DOMException("Annulé", "AbortError");
    if (rows.some((row) => row.target === target && row.digest === digest))
      throw new Error("Doublon détecté. Cette pièce est déjà dans la file.");
    if (used(rows) + blob.size > LOCAL_LIMIT || rows.filter((r) => r.blob).length >= 50)
      throw new Error("File pleine. Libère des fichiers avant de continuer.");
    const created = Date.now();
    const row: PendingFile = { target, key, name, blob, created, expires: created + TTL, digest };
    store.add(row);
    setPendingHint(true);
    return row;
  });
}
export function deletePending(key: string) {
  return transaction((_, store) => {
    store.delete(key);
  });
}
export function purgePending() {
  setPendingHint(false);
  if (typeof indexedDB !== "undefined")
    void transaction((_, store) => {
      store.clear();
    }).catch(() => undefined);
}
export function expirePending() {
  if (typeof indexedDB !== "undefined") void transaction(() => undefined).catch(() => undefined);
}
