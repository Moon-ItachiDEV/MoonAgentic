import { missionsText } from "../i18n/messages/missions.ts";
import { stamp } from "../i18n/locale.ts";
import type { ClientMessage, MissionFiles, Thread } from "@moonagentic/protocol";
import { useState } from "react";
import { newId, connection } from "../connection.ts";
import { compareFiles } from "./risk.ts";
import { useMissionData } from "./useMissionData.ts";

type Change = NonNullable<Extract<ClientMessage, { type: "thread.missionFiles" }>["change"]>;
type Props = { thread: Thread; threads: Thread[] };
export function Files({ thread, threads }: Props) {
  const choices = threads.filter((t) => t.id !== thread.id && !t.archived);
  const [selected, select] = useState("");
  const other = choices.find((t) => t.id === selected) ?? choices[0];
  if (thread.archived || !other) return <p>{missionsText("choose")}</p>;
  return (
    <>
      <label>
        {missionsText("compare")}
        <select value={other.id} onChange={(e) => select(e.target.value)}>
          {choices.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title} · {t.id.slice(-6)}
            </option>
          ))}
        </select>
      </label>
      <Pair key={other.id} left={thread} right={other} />
    </>
  );
}
type Draft = { expected: string; paths: string; readOnly: boolean; note: string };
function Pair({ left, right }: { left: Thread; right: Thread }) {
  const { data, busy, error, run } = useMissionData<MissionFiles, Change>(
    async (change) =>
      (
        await connection.ask({
          type: "thread.missionFiles",
          threadId: left.id,
          other: right.id,
          requestId: newId(),
          change,
        })
      ).comparison,
    left.id + "|" + right.id,
  );
  const [edited, edit] = useState<Record<string, Draft>>({});
  const [saved, mark] = useState(false);
  const [confirmed, review] = useState("");
  if (!data)
    return (
      <>
        <p role="status">{error || missionsText("reading")}</p>
        <button className="b2 soft press" type="button" disabled={busy} onClick={() => void run()}>
          {missionsText("refreshFiles")}
        </button>
      </>
    );
  const conflicts = data.sides.filter((s) => edited[s.id] && edited[s.id]!.expected !== s.expected);
  const snapshot = JSON.stringify(data.sides.map((s) => [s.id, s.expected]));
  const confirm = confirmed === snapshot && !conflicts.length;
  const sides = data.sides.map((s) => ({
    ...s,
    ...edited[s.id],
    paths:
      edited[s.id]?.paths
        .split("\n")
        .map((p) => p.trim().replaceAll("\\", "/"))
        .filter(Boolean) ?? s.paths,
  }));
  const risk = compareFiles({ ...data, sides });
  const write = async () => {
    if (busy || risk.invalid || conflicts.length) return;
    if (!confirm) {
      review(snapshot);
      return;
    }
    if (
      await run(
        sides.map(({ id, paths, readOnly, note, expected }) => ({
          id,
          paths,
          readOnly,
          note,
          expected,
        })),
      )
    ) {
      edit({});
      mark(true);
    }
    review("");
  };
  return (
    <>
      <section className="detail-card">
        <strong>
          {data.shared
            ? missionsText("shared")
            : sides.some((s) => s.unavailable)
              ? missionsText("isolation")
              : missionsText("separate")}
        </strong>
        <span>
          {missionsText("observation")} {stamp(data.at)}
        </span>
        <p role="status">{risk.reason}</p>
        {risk.partial && <p>{missionsText("partial")}</p>}
        {risk.common.length > 0 && (
          <p>
            {missionsText("common")} {risk.common.join(", ")}
          </p>
        )}
        {!!risk.close.length && !risk.common.length && (
          <p>
            {missionsText("nearby")} {risk.close.map((d) => d || missionsText("root")).join(", ")}
          </p>
        )}
        {data.shared && <p>{missionsText("origin")}</p>}
        <p>{missionsText("allocationHelp")}</p>
      </section>
      {sides.map((s, i) => {
        const t = i ? right : left;
        const d = edited[s.id] ?? {
          expected: s.expected,
          paths: s.paths.join("\n"),
          readOnly: s.readOnly,
          note: s.note,
        };
        const patch = (delta: Partial<Draft>) => {
          edit({ ...edited, [s.id]: { ...d, ...delta } });
          mark(false);
          review("");
        };
        return (
          <section className="detail-card" key={s.id}>
            <strong>
              {t.title} · {t.id.slice(-6)} · {s.branch || missionsText("directory")}
            </strong>
            {s.unavailable ? (
              <p>{missionsText("unavailableGit")}</p>
            ) : (
              <details>
                <summary>
                  {missionsText("changes")} {s.changes.length}
                </summary>
                {s.changes.map((p) => (
                  <div key={p}>{p}</div>
                ))}
              </details>
            )}
            {!!s.omitted && (
              <p>
                {s.omitted} {missionsText("omitted")}
              </p>
            )}
            <label>
              {missionsText("planned")}
              <textarea
                rows={3}
                disabled={busy}
                value={d.paths}
                onChange={(e) => patch({ paths: e.target.value })}
              />
            </label>
            <label className="check-line">
              <input
                type="checkbox"
                disabled={busy}
                checked={d.readOnly}
                onChange={(e) => patch({ readOnly: e.target.checked })}
              />
              {missionsText("readOnly")}
            </label>
            <label>
              {missionsText("split")}
              <input
                maxLength={400}
                disabled={busy}
                value={d.note}
                placeholder={missionsText("example")}
                onChange={(e) => patch({ note: e.target.value })}
              />
            </label>
          </section>
        );
      })}
      {risk.invalid && <p role="alert">{missionsText("invalidFiles")}</p>}
      {conflicts.map((current) => (
        <section className="detail-card" key={"conflict:" + current.id}>
          <p role="alert">{missionsText("changedAssignment")}</p>
          <strong>
            {current.id === left.id ? left.title : right.title} · {current.id.slice(-6)}
          </strong>
          <pre>{current.paths.join("\n") || missionsText("noFiles")}</pre>
          <p>
            {current.readOnly ? missionsText("readOnly") : missionsText("changesAllowed")} ·{" "}
            {current.note}
          </p>
          <div className="detail-actions">
            <button
              className="b2 soft press"
              type="button"
              disabled={busy}
              onClick={() => {
                const next = { ...edited };
                delete next[current.id];
                edit(next);
                review("");
              }}
            >
              {missionsText("takeLatest")}
            </button>
            <button
              className="b2 soft press"
              type="button"
              disabled={busy}
              onClick={() => {
                edit({
                  ...edited,
                  [current.id]: { ...edited[current.id]!, expected: current.expected },
                });
                review("");
              }}
            >
              {missionsText("keepDraft")}
            </button>
          </div>
        </section>
      ))}
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">{missionsText("assigned")}</p>}
      {confirm && (
        <p>
          {missionsText("both", left.title, left.id.slice(-6), right.title, right.id.slice(-6))}
        </p>
      )}
      <div className="detail-actions">
        <button
          type="button"
          className="b2 soft press"
          disabled={busy}
          onClick={() => {
            review("");
            void run();
          }}
        >
          {missionsText("refreshFiles")}
        </button>
        <button
          type="button"
          className="b2 ink press"
          disabled={busy || risk.invalid || !!conflicts.length || !Object.keys(edited).length}
          onClick={() => void write()}
        >
          {confirm ? missionsText("confirmAssignment") : missionsText("reviewAssignment")}
        </button>
      </div>
    </>
  );
}
