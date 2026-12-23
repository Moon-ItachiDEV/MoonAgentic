import { readingText } from "../i18n/messages/reading.ts";
import { ShareReading } from "./ShareReading.tsx";
import { OfflineCopy } from "./OfflineCopy.tsx";
import { SaveNote } from "./Notebook.tsx";
import { useSyncExternalStore } from "react";
import { appLock } from "../app-lock.ts";
import { connection } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";
import { ReadAloud } from "./ReadAloud.tsx";

export function ReaderDialog({
  body,
  threadId,
  itemId,
  onClose,
}: {
  body: string;
  threadId: string;
  itemId: string;
  onClose: () => void;
}) {
  const state = useSyncExternalStore(connection.subscribe, connection.getState);
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const thread = state.threads.find((t) => t.id === threadId);
  if (
    locked ||
    !state.ready ||
    state.status === "unauthorized" ||
    !thread ||
    !state.projects.some((p) => p.id === thread.projectId && !p.locked)
  )
    return null;
  return (
    <Sheet open title={readingText("response")} onClose={onClose}>
      <div className="detail-page">
        <ReadAloud body={body} threadId={threadId} />
        <SaveNote body={body} threadId={threadId} itemId={itemId} />
        <ShareReading threadId={threadId} target={{ kind: "message", itemId }} body={body} />
        <OfflineCopy body={body} threadId={threadId} />
      </div>
    </Sheet>
  );
}
