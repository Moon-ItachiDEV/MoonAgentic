import { randomUUID } from "node:crypto";
import type { Store } from "../store.ts";

type Section = "criteria" | "files" | "budget";
export function section<T>(store: Store, threadId: string, section: Section, initial: T) {
  const row = store.db
    .prepare("SELECT data FROM mission_notes WHERE thread_id=? AND section=?")
    .get(threadId, section) as { data: string } | undefined;
  const saved = row
    ? (JSON.parse(row.data) as { revision: string; value: T })
    : { revision: "empty", value: initial };
  const save = (value: T, expected: string) => {
    if (saved.revision !== expected)
      throw new Error("Un autre appareil a modifié la mission. Actualise avant de recommencer.");
    const revision = randomUUID();
    const data = JSON.stringify({ revision, value });
    if (Buffer.byteLength(data) > 512 * 1024)
      throw new Error("La limite d’espace de cette rubrique est atteinte.");
    // Also compare the stored document itself, in case another writer replaced it
    // while this client had a confirmation open.
    const wrote = row
      ? store.db
          .prepare("UPDATE mission_notes SET data=? WHERE thread_id=? AND section=? AND data=?")
          .run(data, threadId, section, row.data)
      : store.db
          .prepare("INSERT OR IGNORE INTO mission_notes(thread_id,section,data) VALUES(?,?,?)")
          .run(threadId, section, data);
    if (wrote.changes !== 1) throw new Error("La mission a changé. Actualise cette vue.");
    return revision;
  };
  return { ...saved, save };
}
