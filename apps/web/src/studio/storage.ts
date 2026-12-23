import { studioText } from "../i18n/messages/studio.ts";
import { STUDIO_DB as database } from "../local-databases.ts";
import { emptyBoard, type Board } from "./board.ts";

function access(key: string, next?: Board, allowed?: () => boolean) {
  return new Promise<Board>((resolve, reject) => {
    const db = indexedDB.open(database, 1);
    db.onupgradeneeded = () => db.result.createObjectStore("boards");
    db.onerror = () => reject(db.error);
    db.onblocked = () => reject(new Error(studioText("localStorageUse")));
    db.onsuccess = () => {
      const conn = db.result;
      const tx = conn.transaction("boards", next ? "readwrite" : "readonly");
      const store = tx.objectStore("boards");
      const get = store.get(key);
      let board: Board, error: unknown;
      tx.oncomplete = () => resolve(board);
      tx.onabort = () => reject(error ?? new Error(studioText("localStorageUnavailableFull")));
      get.onsuccess = () => {
        try {
          board = get.result ?? emptyBoard();
          if (!next) return;
          if (!allowed?.()) throw Error(studioText("projectLockedDeviceOffline"));
          if (next.revision !== board.revision)
            throw Error(studioText("anotherWindowChangedBoardOpen"));
          if (
            next.frames.reduce((n, f) => n + f.png.size, 0) > 64 * 1024 * 1024 ||
            next.frames.length > 60
          )
            throw Error(studioText("boardFull64Mib60"));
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
export const loadBoard = (key: string) => access(key);
export const saveBoard = (key: string, next: Board, valid: () => boolean) =>
  access(key, next, valid);
