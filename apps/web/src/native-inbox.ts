import { sharingText } from "./i18n/messages/sharing.ts";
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
    if (entry.busy) return sharingText("waitCurrentUploadFinish");
    if (!same && (entry.images || (!entry.thread && entry.length)))
      return sharingText("firstKeepOpenDraftBefore");
    if (same) {
      length = entry.length;
      if (entry.images + d.files.length > MAX_IMAGES_PER_MESSAGE)
        return sharingText("draftWouldHoldTooMany");
    }
  }
  if (length + d.text.length + (length && d.text ? 2 : 0) > MAX_DRAFT_CHARS)
    return sharingText("draftWouldExceedStorageLimit");
}
