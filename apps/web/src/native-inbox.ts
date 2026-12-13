import type { DesktopDraft } from "./desktop.ts";
import { readDraft, MAX_DRAFT_CHARS } from "./drafts.ts";
import { MAX_IMAGES_PER_MESSAGE } from "@moonagentic/protocol";
interface Occupied {
  project?: string;
  thread?: string;
  length: number;
  images: number;
  busy: boolean;
}
const current = new Map<string, Occupied>();
export function trackEditor(key: string, value: Occupied) {
  current.set(key, value);
  return () => {
    current.delete(key);
  };
}
/** Never lose open media or carry the home composer to an unrelated project. */
export function conflict(d: DesktopDraft) {
  let length = d.threadId ? readDraft(d.threadId).length : 0;
  for (const entry of current.values()) {
    const same = entry.project === d.projectId && entry.thread === d.threadId;
    if (entry.busy) return "Attends la fin de l’envoi en cours.";
    if (!same && (entry.images || (!entry.thread && entry.length)))
      return "Conserve d’abord le brouillon ouvert avant de changer de destination.";
    if (same) {
      length = entry.length;
      if (entry.images + d.files.length > MAX_IMAGES_PER_MESSAGE)
        return "Le brouillon contiendrait trop d’images.";
    }
  }
  if (length + d.text.length + (length && d.text ? 2 : 0) > MAX_DRAFT_CHARS)
    return "Le brouillon dépasserait la limite de stockage. Réduis le texte.";
}
