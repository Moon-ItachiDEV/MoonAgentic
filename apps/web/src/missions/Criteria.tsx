import { tr } from "../i18n/text.ts";
import { missionsText } from "../i18n/messages/missions.ts";
import { stamp } from "../i18n/locale.ts";
import type {
  ClientMessage,
  MissionEvidence,
  MissionChecklist,
  MissionVerdict,
  Artifact,
  Thread,
} from "@moonagentic/protocol";
import { useState } from "react";
import { connection, newId } from "../connection.ts";
import { ArtifactSheet } from "../components/Artifacts.tsx";
import { useMissionData } from "./useMissionData.ts";

type Change = NonNullable<Extract<ClientMessage, { type: "thread.missionCriteria" }>["change"]>;
const labels = {
  get missing() {
    return missionsText("evidence");
  },
  get changed() {
    return missionsText("revised");
  },
  get review() {
    return missionsText("review");
  },
  get refused() {
    return missionsText("rejected");
  },
  get accepted() {
    return missionsText("approved");
  },
};
const date = (v: number) => stamp(v);
function ref(e: MissionEvidence) {
  return JSON.stringify([e.kind, e.id, e.version]);
}
function title(e: MissionEvidence) {
  return [
    e.kind === "artifact"
      ? missionsText("artifact") + e.version
      : missionsText("answer") + e.version.slice(0, 7),
    e.label,
    date(e.at),
  ].join(" · ");
}

export function Criteria({
  thread,
  onOpen,
}: {
  thread: Thread;
  onOpen: (threadId: string, itemId: string) => void;
}) {
  const threadId = thread.id;
  const { data, run, busy, error, online } = useMissionData<MissionChecklist, Change>(
    async (change) =>
      (
        await connection.ask({
          type: "thread.missionCriteria",
          threadId,
          requestId: newId(),
          change,
        })
      ).checklist,
    threadId + ":" + thread.status + ":" + thread.updatedAt,
  );
  const [text, setText] = useState("");
  const [remove, setRemove] = useState("");
  const [choices, choose] = useState<Record<string, string>>({});
  const [view, setView] = useState<{ artifact: Artifact; version: number }>();
  function proof(e: MissionEvidence) {
    const artifact =
      e.kind === "artifact"
        ? data?.artifacts.find(
            (a) => a.id === e.id && a.versions?.some((v) => String(v.n) === e.version),
          )
        : undefined;
    const visible =
      !!artifact || (e.kind === "answer" && data?.choices.some((c) => ref(c) === ref(e)));
    return (
      <button
        type="button"
        className="detail-link"
        disabled={!visible || !online}
        onClick={() =>
          artifact ? setView({ artifact, version: Number(e.version) }) : onOpen(threadId, e.id)
        }
      >
        {title(e)}
        {!visible ? missionsText("unavailable") : ""}
      </button>
    );
  }
  const apply = (action: Change["action"]) =>
    data ? run({ expected: data.revision, action }) : Promise.resolve(false);
  return (
    <>
      <p>{missionsText("independent")}</p>
      <label>
        {missionsText("criterion")}
        <input value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="detail-actions">
        <button
          type="button"
          className="b2 ink press"
          disabled={busy || !data || !text.trim()}
          onClick={async () => {
            if (await apply({ type: "add", text })) setText((x) => (x === text ? "" : x));
          }}
        >
          {missionsText("add")}
        </button>
        <button type="button" className="b2 soft press" disabled={busy} onClick={() => void run()}>
          {missionsText("refreshEvidence")}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {data?.capped && <p>{missionsText("last")}</p>}
      {data?.criteria.map((c) => {
        const current = c.history[0];
        const selected = data.choices.find(
          (e) => ref(e) === (choices[c.id] ?? (current && ref(current.evidence))),
        );
        const vote = async (decision: MissionVerdict["decision"]) => {
          if (!selected) return;
          if (
            await apply({
              type: "verdict",
              criterion: c.id,
              kind: selected.kind,
              id: selected.id,
              version: selected.version,
              decision,
            })
          )
            choose((v) => ({ ...v, [c.id]: ref(selected) }));
        };
        return (
          <section className="detail-card" key={c.id}>
            <strong>{c.text}</strong>
            <span>
              {c.author} · {date(c.created)}
            </span>
            <strong role="status">{labels[c.state]}</strong>
            {current && (
              <>
                {proof(current.evidence)}
                <span>
                  {current.by} · {date(current.at)}
                </span>
              </>
            )}
            <label>
              {missionsText("reviewEvidence")}
              <select
                value={selected ? ref(selected) : ""}
                onChange={(e) => choose({ ...choices, [c.id]: e.target.value })}
              >
                <option value="">{missionsText("version")}</option>
                {data.choices.map((e) => (
                  <option key={ref(e)} value={ref(e)}>
                    {title(e)}
                  </option>
                ))}
              </select>
            </label>
            {selected && (!current || ref(selected) !== ref(current.evidence)) && proof(selected)}
            <div className="detail-actions">
              <button
                type="button"
                className="b2 soft press"
                disabled={busy || !selected}
                onClick={() => void vote("review")}
              >
                {missionsText("link")}
              </button>
              <button
                type="button"
                className="b2 soft press"
                disabled={busy || !selected}
                onClick={() => void vote("refused")}
              >
                {tr("decline")}
              </button>
              <button
                type="button"
                className="b2 ink press"
                disabled={busy || !selected}
                onClick={() => void vote("accepted")}
              >
                {missionsText("approve")}
              </button>
            </div>
            {c.history.length > 1 && (
              <details>
                <summary>{missionsText("history")}</summary>
                {c.history.slice(1).map((v, i) => (
                  <div key={i}>
                    <p>
                      {labels[v.decision]} · {v.by} · {date(v.at)}
                    </p>
                    {proof(v.evidence)}
                  </div>
                ))}
              </details>
            )}
            <div className="detail-actions">
              <button
                type="button"
                className="b2 soft press"
                disabled={busy}
                onClick={() => {
                  if (remove === c.id) void apply({ type: "remove", criterion: c.id });
                  else setRemove(c.id);
                }}
              >
                {remove === c.id ? missionsText("confirmDelete") : missionsText("removeCriterion")}
              </button>
              {remove === c.id && (
                <button type="button" className="b2 soft press" onClick={() => setRemove("")}>
                  {missionsText("keep")}
                </button>
              )}
            </div>
          </section>
        );
      })}
      {view && online && <ArtifactSheet {...view} online onClose={() => setView(undefined)} />}
    </>
  );
}
