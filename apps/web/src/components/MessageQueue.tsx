import { queueRevision, queueTurns, type QueuedMessage, type Thread } from "@moonagentic/protocol";
import { useLayoutEffect, useRef, useState } from "react";
import { connection, newId } from "../connection.ts";
import { queueState } from "../queue.ts";
import { I } from "../v2/I.tsx";

interface Edit {
  id: string;
  expected: string;
  text: string;
  position: number;
}

/** All visible rows are confirmed server state. Only the editor holds an unconfirmed proposal. */
export function MessageQueue({ thread, agent }: { thread: Thread; agent: string }) {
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
  const change = async (action: "edit" | "remove" | "send", row: QueuedMessage) => {
    if (saving || stale) return;
    setSaving(true);
    setReceipt("");
    const ref = { threadId: thread.id, requestId: newId(), id: row.id, expected };
    try {
      if (action === "send") {
        await connection.request({ ...ref, type: "thread.queueSend" });
        connection.notify("Demande de départ acceptée. La réponse de l’agent reste à venir.");
      } else {
        await connection.request({
          ...ref,
          type: "thread.queueEdit",
          text: action === "remove" ? "" : edit!.text,
          ...(action === "edit" ? { position: edit!.position } : {}),
        });
        setReceipt(
          action === "remove" || !edit?.text.trim()
            ? "Retrait confirmé"
            : "Nouvel ordre confirmé par le serveur",
        );
        setEdit(undefined);
      }
    } catch (error) {
      connection.notify(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };
  const source = (row: QueuedMessage) =>
    row.from === "coordinator"
      ? " du coordinateur"
      : row.from === "hermes"
        ? " venu de Discord"
        : row.from === "bot"
          ? " du bot"
          : "";
  const editor = edit && (
    <div className="cqm ed" key={edit.id}>
      <textarea
        ref={field}
        className="cqe"
        autoFocus
        rows={2}
        aria-label={place >= 0 ? `Message ${place + 1} en file` : "Texte à récupérer"}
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
              La file a changé. Texte actuel de la consigne <q>{edited.text}</q>{" "}
              <button
                className="b2 soft press"
                onClick={() => setEdit({ ...edit, expected, position: place })}
              >
                Réexaminer avec mon texte
              </button>
            </>
          ) : (
            "Cette consigne a quitté la file. Copie ton texte avant de fermer."
          )}
        </div>
      ) : (
        <>
          {count > 1 && edit.text.trim() && (
            <label>
              Position prévue{" "}
              <select
                aria-label="Position prévue"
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
              {agent} ·{" "}
              {edit.text.trim() ? "Ordre après confirmation" : "Retrait après confirmation"}
            </strong>
            <ol>
              {preview.map((row) => (
                <li key={row.id}>{row.text}</li>
              ))}
            </ol>
          </div>
        </>
      )}
      <div className="cqa">
        <button className="cqx press" disabled={saving} onClick={() => setEdit(undefined)}>
          Annuler
        </button>
        {edited && (
          <button
            className="cqx ink press"
            disabled={stale || saving}
            onClick={() => void change("edit", edited)}
          >
            Enregistrer
          </button>
        )}
      </div>
    </div>
  );
  return (
    <section className="cq" aria-label="Messages en file">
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
                {agent} · Tour prévu {turns[index]}
                {source(message)}
              </small>
              <button
                className="cqt"
                disabled={!!edit || saving}
                title="Modifier ce message"
                aria-label={`Modifier le message ${index + 1}${source(message)} : ${message.text}`}
                onClick={() => begin(message, index)}
              >
                {message.text}
              </button>
              {index === 0 && (
                <small>
                  {paused
                    ? "En pause. Envoie pour reprendre."
                    : thread.helper
                      ? "Attend la délégation. Envoyer maintenant l’interrompt."
                      : "Attend la fin du tour. Envoyer maintenant l’interrompt."}
                </small>
              )}
            </div>
            <button
              className="cqb press"
              aria-label="Modifier"
              disabled={!!edit || saving}
              onClick={() => begin(message, index)}
            >
              <I n="edit" s={16} />
            </button>
            <button
              className="cqb press"
              aria-label={`Retirer le message ${index + 1} de la file`}
              title="Retirer de la file"
              disabled={!!edit || saving}
              onClick={() => void change("remove", message)}
            >
              <I n="x" s={15} />
            </button>
            {index === 0 && (
              <button
                className="cqb ink press"
                disabled={!!edit || saving}
                aria-label={paused ? "Envoyer" : "Envoyer maintenant"}
                title={
                  paused ? "Envoie ce message à l'agent" : "Arrête l'agent et envoie ce message"
                }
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
