import { Sheet } from "../v2/Sheet.tsx";
import { ReadAloud } from "./ReadAloud.tsx";

export function ReaderDialog({
  body,
  threadId,
  onClose,
}: {
  body: string;
  threadId: string;
  itemId: string;
  onClose: () => void;
}) {
  return (
    <Sheet open title="Lecture de la réponse" onClose={onClose}>
      <div className="detail-page">
        <ReadAloud body={body} threadId={threadId} />
      </div>
    </Sheet>
  );
}
