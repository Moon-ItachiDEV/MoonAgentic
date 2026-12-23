import { tr, count as plural } from "../i18n/text.ts";
import { changesText } from "../i18n/messages/changes.ts";
import { stamp } from "../i18n/locale.ts";
import type { RestorePreview, RestoreSource, Thread } from "@moonagentic/protocol";
import { useEffect, useState } from "react";
import { connection, newId } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";
const short = (v: string | null) =>
  v ? `${v.split(":")[1]?.slice(0, 10)} (${v.split(":")[0]})` : changesText("absent");
const reason = (error: unknown) => (error instanceof Error ? error.message : changesText("failed"));

export function RestoreSheet({
  thread,
  itemId,
  onClose,
  onRestore,
  beforeMove,
}: {
  thread: Thread;
  itemId?: string;
  onClose: () => void;
  onRestore?: (expected: string) => Promise<void>;
  beforeMove?: boolean | undefined;
}) {
  const [preview, set] = useState<RestorePreview>();
  const [source, select] = useState<RestoreSource | undefined>(
    itemId ? { kind: "turn", itemId } : undefined,
  );
  const [round, reload] = useState(0);
  const [selected, pick] = useState<string[]>([]);
  const [busy, working] = useState(false);
  const [error, setError] = useState("");
  const [note, tell] = useState("");
  const id = thread.id;
  const active =
    !thread.archived && !!thread.workspace?.base && ["idle", "error"].includes(thread.status);
  useEffect(() => {
    let stale = false;
    set(undefined);
    pick([]);
    setError("");
    if (!active) return;
    void connection
      .ask({
        type: "thread.restorePreview",
        requestId: newId(),
        threadId: id,
        ...(source ? { source } : {}),
      })
      .then(
        (r) => {
          if (!stale) set(r.preview);
        },
        (e) => {
          if (!stale) setError(reason(e));
        },
      );
    return () => {
      stale = true;
    };
  }, [id, round, source, active]);
  const apply = async (full: boolean) => {
    const stamp = preview?.expected;
    if (!active || !preview?.source || !stamp || busy) return;
    setError("");
    working(true);
    tell("");
    try {
      if (full && preview.source.kind === "turn" && onRestore) {
        await onRestore(stamp);
        onClose();
      } else if (!full && selected.length) {
        await connection.ask({
          type: "thread.restoreFiles",
          requestId: newId(),
          threadId: id,
          source: preview.source,
          expected: stamp,
          paths: selected,
        });
        tell(changesText("restored"));
        reload((n) => n + 1);
      }
    } catch (e) {
      set(undefined);
      setError(reason(e));
    } finally {
      working(false);
    }
  };
  const files = preview?.files ?? [];
  const omitted = preview?.omitted ?? 0;
  const recovery = preview?.source?.kind === "copy";
  return (
    <Sheet
      open
      tall
      onClose={() => {
        if (!busy) onClose();
      }}
      title={itemId ? changesText("preview") : tr("recoveryCopies")}
      sub={thread.title}
    >
      <div className="detail-page">
        {!active ? (
          <p role="status">{changesText("blocked")}</p>
        ) : (
          <>
            <small>
              {changesText("isolated")} {thread.workspace?.branch}
            </small>
            <p>{changesText("warning")}</p>
            {note && <p role="status">{note}</p>}
            {error && <p role="alert">{error}</p>}
            <div className="detail-actions">
              <button
                className="b2 soft press"
                disabled={busy}
                onClick={() => reload((v) => v + 1)}
              >
                {changesText("refresh")}
              </button>
              <button className="b2 soft press" disabled={busy} onClick={onClose}>
                {tr("cancel")}
              </button>
            </div>
            {!preview ? (
              !error && <p role="status">{changesText("comparing")}</p>
            ) : (
              <>
                {preview.copies.length > 0 && (
                  <label>
                    {changesText("goal")}
                    <select
                      disabled={busy}
                      value={preview.source?.kind === "copy" ? String(preview.source.at) : "turn"}
                      onChange={(e) => {
                        set(undefined);
                        tell("");
                        select(
                          e.target.value === "turn" && itemId
                            ? { kind: "turn", itemId }
                            : { kind: "copy", at: Number(e.target.value) },
                        );
                      }}
                    >
                      {itemId && <option value="turn">{changesText("beforeMessage")}</option>}
                      {preview.copies.map((at) => (
                        <option key={at} value={at}>
                          {changesText("copy")} {stamp(at)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {!preview.source ? (
                  <p>{changesText("noCopies")}</p>
                ) : (
                  <>
                    <h3>{plural("affectedFiles", files.length + omitted)}</h3>
                    {files.length > 0 && (
                      <>
                        <small>
                          {changesText("identifiers")}{" "}
                          {recovery ? changesText("reinstate") : changesText("restoreHelp")}
                        </small>
                        {files.map((f) => (
                          <div key={f.path} className="detail-card">
                            <label className="check-line">
                              <input
                                type="checkbox"
                                checked={selected.includes(f.path)}
                                disabled={busy || (!recovery && f.current === f.proposed)}
                                onChange={(e) =>
                                  pick(
                                    e.target.checked
                                      ? [...selected, f.path]
                                      : selected.filter((p) => p !== f.path),
                                  )
                                }
                              />
                              {f.from ? f.from + " → " : ""}
                              {f.path}
                            </label>
                            <strong>
                              {[
                                f.inIndex && changesText("staged"),
                                f.local && changesText("local"),
                                f.binary && changesText("binary"),
                                f.current !== f.proposed
                                  ? !f.current
                                    ? changesText("recreate")
                                    : !f.proposed
                                      ? changesText("delete")
                                      : changesText("replace")
                                  : changesText("indexOnly"),
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </strong>
                            <small>
                              {changesText("now")} {short(f.current)}
                              <br />
                              {changesText("proposed")} {short(f.proposed)}
                              <br />
                              {changesText("index")} {short(f.staged)} → {short(f.nextIndex)}
                            </small>
                          </div>
                        ))}
                        {omitted > 0 && <p>{plural("unlistedFiles", omitted)}</p>}
                        <button
                          className="b2 soft press"
                          disabled={busy || !selected.length}
                          onClick={() => void apply(false)}
                        >
                          {changesText("restoreSelection", selected.length)}
                        </button>
                      </>
                    )}
                    {onRestore && !recovery && (
                      <div className="detail-card" role="group" aria-label={changesText("backTo")}>
                        <p>{beforeMove ? changesText("atMove") : changesText("rewind")}</p>
                        <small>{changesText("allFiles")}</small>
                        <button
                          className="b2 red press"
                          disabled={busy}
                          onClick={() => void apply(true)}
                        >
                          {tr("goBack")}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
