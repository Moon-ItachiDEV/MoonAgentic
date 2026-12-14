import { tr } from "../i18n/text.ts";
import { missionsText } from "../i18n/messages/missions.ts";
import { stamp } from "../i18n/locale.ts";
import type { AttemptState, AttemptReport, Thread, MissionJournal } from "@moonagentic/protocol";
import { useEffect, useState } from "react";
import { connection, newId } from "../connection.ts";

const states: Record<AttemptState, string> = {
  get idle() {
    return missionsText("completed");
  },
  get running() {
    return tr("ongoing");
  },
  get waiting() {
    return tr("pending");
  },
  get failed() {
    return tr("failure");
  },
  get cancelled() {
    return missionsText("interrupted");
  },
  get unknown() {
    return missionsText("undocumented");
  },
};
const date = (v: number) => stamp(v);
export function Journal({
  thread,
  reportId,
  onOpen,
}: {
  thread: Thread;
  reportId?: string;
  onOpen: (threadId: string, itemId?: string) => void;
}) {
  const [journal, setJournal] = useState<MissionJournal>();
  const [error, setError] = useState("");
  const [before, setBefore] = useState<number>();
  const [focus, setFocus] = useState(reportId);
  const [version, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    setJournal(undefined);
    void connection
      .ask({
        type: "thread.missionJournal",
        threadId: thread.id,
        requestId: newId(),
        before,
        reportId: focus,
      })
      .then(
        (r) => {
          if (active) setJournal(r.journal);
        },
        () => {
          if (active) setError(missionsText("journalError"));
        },
      );
    return () => {
      active = false;
    };
  }, [thread.id, thread.status, before, focus, version]);
  function evidence(r: AttemptReport, unlinked = false) {
    return (
      <button
        type="button"
        className="detail-link"
        key={r.itemId}
        onClick={() => onOpen(r.threadId, r.itemId)}
      >
        {unlinked ? missionsText("unlinked") : ""}
        {r.failed ? missionsText("failure") : missionsText("report")} · {date(r.at)} · {r.summary}
      </button>
    );
  }
  return (
    <>
      <div className="detail-actions">
        <strong>{tr("attemptLog")}</strong>
        {focus && (
          <button className="b2 soft press" type="button" onClick={() => setFocus(undefined)}>
            {missionsText("all")}
          </button>
        )}
        <button
          type="button"
          className="b2 soft press"
          onClick={() => {
            setBefore(undefined);
            refresh((n) => n + 1);
          }}
        >
          {tr("refresh")}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {thread.held && <p>{missionsText("held")}</p>}
      {journal?.partial && <p role="status">{missionsText("excerpt")}</p>}
      {journal?.unlinked.map((r) => evidence(r, true))}
      {journal && !thread.held && !journal.attempts.length && !journal.unlinked.length && (
        <p>{missionsText("noStart")}</p>
      )}
      {journal?.attempts.map((a) => (
        <section className="detail-card" key={a.id}>
          <strong>
            {states[a.state]} · {a.agent ?? missionsText("noAgent")} {a.model && "· " + a.model}
          </strong>
          <button type="button" className="detail-link" onClick={() => onOpen(thread.id, a.id)}>
            {missionsText("start")} {date(a.start)} {a.end ? "→ " + date(a.end) : ""}
          </button>
          {a.error && <p>{a.error}</p>}
          {a.reports.map((r) => evidence(r))}
          {a.events.map((e) => (
            <button
              type="button"
              className="detail-link"
              key={e.itemId}
              onClick={() => onOpen(thread.id, e.itemId)}
            >
              {e.kind
                ? missionsText(e.kind === "artifact" ? "deliverable" : e.kind) +
                  (e.detail ? " · " + e.detail : "")
                : e.label}{" "}
              · {date(e.at)}
            </button>
          ))}
        </section>
      ))}
      {journal?.before && (
        <button type="button" className="b2 soft press" onClick={() => setBefore(journal.before)}>
          {missionsText("previous")}
        </button>
      )}
    </>
  );
}
