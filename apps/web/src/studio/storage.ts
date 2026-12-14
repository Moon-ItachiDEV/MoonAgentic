import { emptyBoard, type Board } from "./board.ts";

const database = "moonagentic.artifact-studio";
function access(key: string, next?: Board, allowed?: () => boolean) {
  return new Promise<Board>((resolve, reject) => {
    const db = indexedDB.open(database, 1);
    db.onupgradeneeded = () => db.result.createObjectStore("boards");
    db.onerror = () => reject(db.error);
    db.onblocked = () => reject(new Error("Stockage local occupé."));
    db.onsuccess = () => {
      const conn = db.result;
      const tx = conn.transaction("boards", next ? "readwrite" : "readonly");
      const store = tx.objectStore("boards");
      const get = store.get(key);
      let board: Board, error: unknown;
      tx.oncomplete = () => resolve(board);
      tx.onabort = () => reject(error ?? new Error("Stockage local indisponible ou plein."));
      get.onsuccess = () => {
        try {
          board = get.result ?? emptyBoard();
          if (!next) return;
          if (!allowed?.()) throw Error("Projet verrouillé ou appareil déconnecté.");
          if (next.revision !== board.revision)
            throw Error("Une autre fenêtre a modifié la planche. Rouvre l’atelier.");
          if (
            next.frames.reduce((n, f) => n + f.png.size, 0) > 64 * 1024 * 1024 ||
            next.frames.length > 60
          )
            throw Error("Planche pleine (64 Mio ou 60 captures).");
          board = { ...next, revision: next.revision + 1 };
          store.put(board, key);
        } catch (e) {
          error = e;
          tx.abort();
        }
      };
      conn.close();
    };
  });
}
export function purgeStudio() {
  try {
    if (typeof indexedDB !== "undefined") indexedDB.deleteDatabase(database);
  } catch {
    // Private mode can deny storage. Session removal must still continue.
  }
}
export const loadBoard = (key: string) => access(key);
export const saveBoard = (key: string, next: Board, valid: () => boolean) =>
  access(key, next, valid);
