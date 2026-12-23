import { queueRevision, queueTurns, type QueuedMessage, type Thread } from "@moonagentic/protocol";
import { useLayoutEffect, useRef, useState } from "react";
import { connection, newId } from "../connection.ts";
import { queueState } from "../queue.ts";
import { tr } from "../i18n/text.ts";
import { useLocale } from "../i18n/locale.ts";
import { q } from "../i18n/messages/queue.ts";
import { I } from "../v2/I.tsx";

interface Edit {
  id: string;
  expected: string;
  text: string;
  position: number;
}

/** All visible rows are confirmed server state. Only the editor holds an unconfirmed proposal. */
export function MessageQueue({ thread, agent }: { thread: Thread; agent: string }) {
  useLocale();
  const queue = thread.queue ?? [];
  const turns = queueTurns(queue);
  const expected = queueRevision(thread);
  const { count, paused, label } = queueState(thread);
  const [edit, setEdit] = useState<Edit>();
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(180, el.scrollHeight)}px`;
  }, [edit]);
  if (!count && !edit) return null;

  const begin = (message: QueuedMessage, position: number) => {
    setReceipt("");
    setEdit({ id: message.id, expected, text: message.text, position });
  };
  const edited = queue.find((row) => row.id === edit?.id);
  const stale = !!edit && edit.expected !== expected;
  const place = edited ? queue.indexOf(edited) : -1;
  const preview = queue.filter((row) => row !== edited);
  if (edited && edit?.text.trim()) preview.splice(edit.position, 0, { ...edited, text: edit.text });
  const newTurns = queueTurns(preview);
  const effect = (index: number) => {
    if (thread.suspension) return q("blocked");
    if (index > 0) return turns[index] === 1 ? q("together") : q("later");
    return paused ? q("resume") : q(thread.helper ? "assistant" : "active");
  };
  const change = async (action: "edit" | "remove" | "send", row: QueuedMessage) => {
    if (saving || stale) return;
    setSaving(true);
    setReceipt("");
    const ref = { threadId: thread.id, requestId: newId(), id: row.id, expected };
    try {
      if (action === "send") {
        await connection.request({ ...ref, type: "thread.queueSend" });
        connection.notify(q("accepted"));
      } else {
        await connection.request({
          ...ref,
          type: "thread.queueEdit",
          text: action === "remove" ? "" : edit!.text,
          ...(action === "edit" ? { position: edit!.position } : {}),
        });
        if (action === "remove" || !edit?.text.trim()) {
          if (count === 1) connection.notify(q("removed"));
          else setReceipt(q("removed"));
        } else setReceipt(q("confirmed"));
        setEdit(undefined);
      }
    } catch (error) {
      connection.notify(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };
  const source = (row: QueuedMessage) => (row.from ? q(row.from) : "");
  const editor = edit && (
    <div className="cqm ed" key={edit.id}>
      <textarea
        ref={field}
        className="cqe"
        autoFocus
        rows={2}
        aria-label={place >= 0 ? q("editing", place + 1) : q("recover")}
        value={edit.text}
        readOnly={saving}
        onChange={(e) => setEdit({ ...edit, text: e.target.value })}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (edited) void change("edit", edited);
          }
          if (e.key === "Escape" && !saving) {
            e.stopPropagation();
            setEdit(undefined);
          }
        }}
      />
      {stale ? (
        <div role="alert">
          {edited ? (
            <>
              {q("conflict")} <q>{edited.text}</q>{" "}
              <button
                className="b2 soft press"
                onClick={() => setEdit({ ...edit, expected, position: place })}
              >
                {q("review")}
              </button>
            </>
          ) : (
            q("left")
          )}
        </div>
      ) : (
        <>
          {count > 1 && edit.text.trim() && (
            <label>
              {q("position")}{" "}
              <select
                aria-label={q("position")}
                value={edit.position}
                disabled={saving}
                onChange={(e) => setEdit({ ...edit, position: Number(e.target.value) })}
              >
                {queue.map((row, i) => (
                  <option key={row.id} value={i}>
                    {i + 1}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="queue-preview">
            <strong>
              {agent} · {q(edit.text.trim() ? "preview" : "withdraw")}
            </strong>
            <ol>
              {preview.map((row, i) => (
                <li key={row.id}>
                  {q("turn", newTurns[i])}
                  {source(row)} · {row.text.trim()}
                </li>
              ))}
            </ol>
          </div>
        </>
      )}
      <div className="cqa">
        <button className="cqx press" disabled={saving} onClick={() => setEdit(undefined)}>
          {tr("cancel")}
        </button>
        {edited && (
          <button
            className="cqx ink press"
            disabled={stale || saving}
            onClick={() => void change("edit", edited)}
          >
            {q("save")}
          </button>
        )}
      </div>
    </div>
  );
  return (
    <section className="cq" aria-label={q("list")}>
      <div className="cqh">
        <span className="ppill" role="status">
          <I n="clock" s={13} />
          {label}
        </span>
        {receipt && <small aria-live="polite">{receipt}</small>}
      </div>
      {edit && !edited && editor}
      {queue.map((message, index) =>
        message === edited ? (
          editor
        ) : (
          <div key={message.id} className="cqm">
            <span className="cqn">{index + 1}</span>
            <div className="queue-content">
              <small>
                {agent} · {q("turn", turns[index])}
                {source(message)}
              </small>
              <button
                className="cqt"
                disabled={!!edit || saving}
                title={q("change")}
                aria-label={q("name", index + 1, source(message), message.text)}
                onClick={() => begin(message, index)}
              >
                {message.text}
              </button>
              <small>{effect(index)}</small>
            </div>
            <button
              className="cqb press"
              aria-label={tr("edit")}
              disabled={!!edit || saving}
              onClick={() => begin(message, index)}
            >
              <I n="edit" s={16} />
            </button>
            <button
              className="cqb press"
              aria-label={q("removeLabel", index + 1)}
              title={q("remove")}
              disabled={!!edit || saving}
              onClick={() => void change("remove", message)}
            >
              <I n="x" s={15} />
            </button>
            {index === 0 && !thread.suspension && (
              <button
                className="cqb ink press"
                disabled={!!edit || saving}
                aria-label={paused ? tr("send") : q("now")}
                title={q(paused ? "start" : "interrupt")}
                onClick={() => void change("send", message)}
              >
                <I n="up" s={15} />
              </button>
            )}
          </div>
        ),
      )}
    </section>
  );
}
